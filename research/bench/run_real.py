#!/usr/bin/env python3
"""Experiment C: real CC-licensed photos (title-level reference data).

For every readable title listed in dataset/real/annotations.json we check
  * read:       the title appears in the OCR text of some detected spine
                (fuzzy partial similarity >= 0.8 after normalisation)
  * identified: some spine was matched to that book in the test catalogue
                with confidence >= 0.75
Confident matches to books that are not in the image's reference list are
reported separately ("unverified") so a human can check them.

    python research/bench/run_real.py                 # Python pipeline (hybrid)
    python research/bench/run_real.py --browser       # evaluate app/e2e/bench-browser.mjs --real output
"""
from __future__ import annotations

import argparse
import json
import os
import time

import cv2
import numpy as np
from rapidfuzz import fuzz

from common import DATASET, MODELS, ROOT, load_catalog
from matcher import match, normalize, work_key
from paddle_onnx import PaddleDetector, PaddleRecognizer
import run_e2e
import segment as seg

METHOD = os.environ.get("REAL_METHOD", "hybrid_mm")


def python_predictions(det_side=1600):
    args = argparse.Namespace(det="ch_PP-OCRv5_det_mobile.onnx", det_side=det_side, rec="latin_PP-OCRv5_rec_mobile.onnx")
    run_e2e._det = PaddleDetector(os.path.join(MODELS, args.det), limit_side_len=det_side, box_thresh=0.5)
    run_e2e._rec = PaddleRecognizer(os.path.join(MODELS, args.rec))
    run_e2e._cat = load_catalog()
    run_e2e._args = args
    ann = json.load(open(os.path.join(DATASET, "real", "annotations.json"), encoding="utf-8"))
    out = {}
    for im in ann["images"]:
        path = os.path.join(DATASET, "real", im["image"])
        img = cv2.imread(path)
        # same pre-processing as the app: longest side 1600 px
        s = min(1.0, 1600 / max(img.shape[:2]))
        if s < 1:
            img = cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
        tmp = os.path.join(ROOT, "research", "results", "cache", "real_" + os.path.basename(path))
        os.makedirs(os.path.dirname(tmp), exist_ok=True)
        cv2.imwrite(tmp, img)
        t0 = time.perf_counter()
        ocr = run_e2e.ocr_image(tmp, f"{args.det}-{det_side}-{args.rec}")
        res, _ = run_e2e.run_methods(img, ocr)
        out[im["image"]] = dict(spines=res[METHOD], seconds=time.perf_counter() - t0)
    return out


def evaluate(preds):
    ann = json.load(open(os.path.join(DATASET, "real", "annotations.json"), encoding="utf-8"))
    rows, tot = [], dict(titles=0, read=0, identified=0, unverified=0)
    for im in ann["images"]:
        p = preds.get(im["image"])
        if p is None:
            continue
        spines = p["spines"]
        texts = [normalize(s["text"]) for s in spines if s["text"]]
        keys = {}
        for s in spines:
            if s.get("best_key") and s["conf"] >= 0.75:
                keys[s["best_key"]] = keys.get(s["best_key"], 0) + 1
        # several reference entries can describe the same work (e.g. volumes in two piles):
        # spines are shared between them, never counted twice
        gt_keys = set()
        res = []
        left_read, left_ident = {}, dict(keys)
        for b in im["readable_books"]:
            copies = b.get("copies", 1)
            nt = normalize(b["title"])
            k = work_key(b["title"], [b["author"]] if b.get("author") else [])
            if k not in left_read:
                left_read[k] = sum(1 for t in texts if fuzz.partial_ratio(nt, t) >= 80)
            gt_keys.add(k)
            read = min(left_read[k], copies)
            ident = min(left_ident.get(k, 0), copies)
            left_read[k] -= read
            left_ident[k] = left_ident.get(k, 0) - ident
            res.append(dict(title=b["title"], copies=copies, read=read, identified=ident))
            tot["titles"] += copies
            tot["read"] += read
            tot["identified"] += ident
        unverified = [s["text"] + " -> " + s["best_id"] for s in spines
                      if s.get("best_key") and s["conf"] >= 0.75 and s["best_key"] not in gt_keys]
        tot["unverified"] += len(unverified)
        rows.append(dict(image=im["image"], spines=len(spines), books=res, unverified=unverified,
                         seconds=round(p.get("seconds", 0), 2)))
    return dict(total=tot, images=rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--browser", action="store_true")
    args = ap.parse_args()
    if args.browser:
        preds = {}
        for l in open(os.path.join(ROOT, "research/results/raw/browser_real.jsonl"), encoding="utf-8"):
            d = json.loads(l)
            preds[d["image"]] = dict(spines=d["spines"], seconds=d["timings"]["total"] / 1000)
        tag = "browser"
    else:
        preds = python_predictions()
        tag = "python"
    r = evaluate(preds)
    out = os.path.join(ROOT, "research", "results", f"real_{tag}.json")
    json.dump(r, open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    t = r["total"]
    print(f"[{tag}] readable titles: {t['titles']} | read by OCR: {t['read']} | identified (conf>=0.75): {t['identified']} | "
          f"unverified confident matches: {t['unverified']}")
    for im in r["images"]:
        print(f"  {im['image']:20s} spines={im['spines']:3d} " +
              "; ".join(f"{b['title'][:22]}: read {b['read']}/{b['copies']} id {b['identified']}" for b in im["books"]))
        for u in im["unverified"]:
            print("     unverified:", u)


if __name__ == "__main__":
    main()
