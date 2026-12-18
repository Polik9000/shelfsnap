#!/usr/bin/env python3
"""Experiment B: end-to-end pipeline on whole shelf photos.

Text detection + recognition run once per image (cached), then every
segmentation method groups the recognised text into books, each book is
matched against the test catalog and evaluated against ground truth.

    python research/bench/run_e2e.py --split dev --rec latin_PP-OCRv5_rec_mobile.onnx
"""
from __future__ import annotations

import argparse
import json
import multiprocessing as mp
import os
import time

import cv2
import numpy as np

from common import MODELS, ROOT, load_catalog, load_split, greedy_match
from matcher import match, work_key
from paddle_onnx import PaddleDetector, PaddleRecognizer, crop_box
import segment as seg

CACHE = os.path.join(ROOT, "research", "results", "cache")
METHODS = ["hough", "textgroup", "textgroup_edges", "hybrid", "hybrid_stacked", "hybrid_mm"]

_det = _rec = None
_cat = None
_args = None


def _init(args):
    global _det, _rec, _cat, _args
    _args = args
    _det = PaddleDetector(os.path.join(MODELS, args.det), limit_side_len=args.det_side, box_thresh=0.5)
    _rec = PaddleRecognizer(os.path.join(MODELS, args.rec))
    _cat = load_catalog()


def ocr_image(path, tag):
    os.makedirs(CACHE, exist_ok=True)
    cpath = os.path.join(CACHE, f"{os.path.basename(path)}.{tag}.json")
    if os.path.exists(cpath):
        return json.load(open(cpath, encoding="utf-8"))
    img = cv2.imread(path)
    t0 = time.perf_counter()
    boxes = _det(img)
    t_det = time.perf_counter() - t0
    t0 = time.perf_counter()
    out = []
    for b in boxes:
        c = crop_box(img, b.points)
        h, w = c.shape[:2]
        cands = ("cw", "ccw") if h > 1.3 * w else ("none", "180")
        r, o = _rec.best_orientation(c, cands)
        out.append(dict(pts=b.points.tolist(), det_score=b.score, text=r.text, conf=r.conf, rot=o))
    t_rec = time.perf_counter() - t0
    res = dict(boxes=out, t_det=t_det, t_rec=t_rec, n_boxes=len(out))
    json.dump(res, open(cpath, "w", encoding="utf-8"), ensure_ascii=False)
    return res


def spine_text(spine, boxes, texts):
    if not spine.boxes:
        return ""
    # order boxes along the spine axis, then across
    pts = np.concatenate([boxes[i].pts for i in spine.boxes])
    _, c, u, v = seg.group_frame(boxes, spine.boxes)
    order = sorted(spine.boxes, key=lambda i: (round(float((boxes[i].center - c) @ v) / 25), float((boxes[i].center - c) @ u)))
    return " ".join(texts[i] for i in order if texts[i])


def run_methods(img, ocr):
    keep = [b for b in ocr["boxes"] if b["conf"] >= 0.5 and len(b["text"].strip()) >= 2]
    raw = [np.float32(b["pts"]) for b in keep]
    texts = [b["text"].strip() for b in keep]
    results = {}
    timings = {}
    gx = gy = None
    for m in METHODS:
        t0 = time.perf_counter()
        if m == "hybrid_mm":
            # catalogue-driven merge on top of the hybrid result
            results[m] = seg.merge_by_match(results["hybrid"], lambda t: match(t, _cat))
            timings[m] = timings["hybrid"] + time.perf_counter() - t0
            continue
        if m == "hough":
            boxes = [seg.make_box(p) for p in raw]
            spines = seg.assign_boxes(seg.segment_hough(img), boxes)
        elif m == "textgroup":
            boxes, groups = seg.group_text_boxes(img, raw, use_edges=False)
            spines = seg.textgroup_polygons(boxes, groups)
        elif m == "textgroup_edges":
            boxes, groups = seg.group_text_boxes(img, raw, use_edges=True)
            spines = seg.textgroup_polygons(boxes, groups)
        else:
            boxes, groups = seg.group_text_boxes(img, raw, use_edges=True, merge_stacked=(m == "hybrid_stacked"))
            gx, gy = seg.gradient_maps(img)
            spines = seg.refine_spines(img, boxes, groups, gx, gy)
            spines += seg.untitled_spines(img, spines, gx, gy)
        timings[m] = time.perf_counter() - t0
        out = []
        for s in spines:
            text = spine_text(s, boxes, texts) if s.boxes else ""
            t0 = time.perf_counter()
            mres = match(text, _cat) if text else dict(candidates=[], confidence=0.0)
            best = mres["candidates"][0]["record"] if mres["candidates"] else None
            out.append(dict(polygon=s.polygon.tolist(), text=text, has_text=bool(s.boxes),
                            best_id=best["id"] if best else None,
                            best_key=work_key(best["title"], best.get("authors", [])) if best else None,
                            conf=mres["confidence"], t_match=time.perf_counter() - t0))
        results[m] = out
    return results, timings


def _work(gt):
    img = cv2.imread(gt["path"])
    tag = f"{_args.det}-{_args.det_side}-{_args.rec}"
    ocr = ocr_image(gt["path"], tag)
    res, timings = run_methods(img, ocr)
    return dict(image=gt["image"], ocr_time=dict(det=ocr["t_det"], rec=ocr["t_rec"], n_boxes=ocr["n_boxes"]),
                seg_time=timings, methods=res)


def evaluate(data, runs, rec_by_id, thresholds=(0.5, 0.65, 0.75, 0.85), methods=None):
    summary = {}
    for m in (methods or METHODS):
        det = dict(gt=0, pred=0, tp_iou=0, tp_center=0)
        ident = {t: dict(correct=0, wrong=0, unrecognized=0, n=0, fp_offcat=0, n_offcat=0,
                         spurious=0) for t in thresholds}
        per_cond = {}
        for gt, run in zip(data, runs):
            preds = run["methods"][m]
            gpolys = [b["polygon"] for b in gt["books"]]
            ppolys = [p["polygon"] for p in preds]
            det["gt"] += len(gpolys)
            det["pred"] += len(ppolys)
            m_iou = greedy_match(gpolys, ppolys, 0.5, "iou")
            m_cen = greedy_match(gpolys, ppolys, 0.5, "center")
            det["tp_iou"] += len(m_iou)
            det["tp_center"] += len(m_cen)
            g2p = dict(m_cen)
            matched_p = set(g2p.values())
            for t in thresholds:
                st = ident[t]
                for gi, b in enumerate(gt["books"]):
                    p = preds[g2p[gi]] if gi in g2p else None
                    accepted = p is not None and p["conf"] >= t and p["best_id"]
                    if b["in_catalog"]:
                        st["n"] += 1
                        gr = rec_by_id[b["book_id"]]
                        gkey = work_key(gr["title"], gr["authors"])
                        if accepted and p["best_key"] == gkey:
                            st["correct"] += 1
                            outcome = "correct"
                        elif accepted:
                            st["wrong"] += 1
                            outcome = "wrong"
                        else:
                            st["unrecognized"] += 1
                            outcome = "unrecognized"
                        if t == 0.75:
                            for cond in _conds(gt, b):
                                pc = per_cond.setdefault(cond, dict(correct=0, wrong=0, unrecognized=0, n=0))
                                pc["n"] += 1
                                pc[outcome] += 1
                    else:
                        st["n_offcat"] += 1
                        if accepted:
                            st["fp_offcat"] += 1
                for pi, p in enumerate(preds):
                    if pi not in matched_p and p["conf"] >= t and p["best_id"]:
                        st["spurious"] += 1
        summary[m] = dict(
            detection=dict(**det,
                           recall_iou50=det["tp_iou"] / det["gt"], precision_iou50=det["tp_iou"] / max(1, det["pred"]),
                           recall_center=det["tp_center"] / det["gt"],
                           precision_center=det["tp_center"] / max(1, det["pred"])),
            identification={str(t): dict(**v, correct_rate=v["correct"] / max(1, v["n"]),
                                         wrong_rate=v["wrong"] / max(1, v["n"]),
                                         unrecognized_rate=v["unrecognized"] / max(1, v["n"]),
                                         offcatalog_false_rate=v["fp_offcat"] / max(1, v["n_offcat"]))
                            for t, v in ident.items()},
            by_condition_at_0_75={k: dict(**v, correct_rate=v["correct"] / v["n"], wrong_rate=v["wrong"] / v["n"])
                                  for k, v in sorted(per_cond.items())},
            seg_time_ms=1000 * float(np.mean([r["seg_time"][m] for r in runs])) if all("seg_time" in r for r in runs) else None,
        )
    if all("ocr_time" in r for r in runs):
        summary["ocr_time_ms"] = dict(det=1000 * float(np.mean([r["ocr_time"]["det"] for r in runs])),
                                      rec=1000 * float(np.mean([r["ocr_time"]["rec"] for r in runs])),
                                      boxes=float(np.mean([r["ocr_time"]["n_boxes"] for r in runs])))
    return summary


def _conds(gt, b):
    out = ["profile:" + gt["conditions"][0], "orientation:" + b["orientation"], "legibility:" + b["legibility"]]
    if b["occluded_text_fraction"] > 0.3:
        out.append("occluded>30%")
    out.append("layout:" + b["layout"])
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--split", default="dev")
    ap.add_argument("--det", default="ch_PP-OCRv5_det_mobile.onnx")
    ap.add_argument("--det-side", type=int, default=1600)
    ap.add_argument("--rec", default="latin_PP-OCRv5_rec_mobile.onnx")
    ap.add_argument("--workers", type=int, default=4)
    args = ap.parse_args()
    from common import record_by_id
    data = load_split(args.split)
    t0 = time.time()
    with mp.Pool(args.workers, initializer=_init, initargs=(args,)) as pool:
        runs = pool.map(_work, data, chunksize=1)
    summary = evaluate(data, runs, record_by_id())
    summary["config"] = dict(split=args.split, det=args.det, det_side=args.det_side, rec=args.rec,
                             images=len(data), books=sum(len(g["books"]) for g in data))
    out_dir = os.path.join(ROOT, "research", "results")
    os.makedirs(os.path.join(out_dir, "raw"), exist_ok=True)
    tag = f"e2e_{args.split}_{args.det.split('_det')[0]}-{args.det_side}_{args.rec.split('_rec')[0]}"
    json.dump(summary, open(os.path.join(out_dir, tag + ".json"), "w"), indent=1)
    with open(os.path.join(out_dir, "raw", tag + ".jsonl"), "w", encoding="utf-8") as f:
        for r in runs:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    for m in METHODS:
        d = summary[m]["detection"]
        i = summary[m]["identification"]["0.75"]
        print(f"{m:16s} det R@iou={d['recall_iou50']:.3f} P@iou={d['precision_iou50']:.3f} "
              f"R@ctr={d['recall_center']:.3f} P@ctr={d['precision_center']:.3f} | id@0.75 correct={i['correct_rate']:.3f} "
              f"wrong={i['wrong_rate']:.3f} unrec={i['unrecognized_rate']:.3f} offcatFP={i['offcatalog_false_rate']:.3f} "
              f"spurious={i['spurious']} | seg {summary[m]['seg_time_ms']:.0f} ms")
    print("ocr", summary["ocr_time_ms"], f"total {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
