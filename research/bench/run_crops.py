#!/usr/bin/env python3
"""Experiment A: OCR engines on ground-truth spine crops (perfect segmentation).

Isolates OCR quality from spine detection. For every book in the split the
ground-truth polygon is cropped, read by each engine and matched against the
test catalog.

    python research/bench/run_crops.py --split dev --engines tesseract ppv5-latin
"""
from __future__ import annotations

import argparse
import json
import multiprocessing as mp
import os
import time

import cv2

from common import ROOT, crop_polygon, load_catalog, load_split
from engines import build_engines
from matcher import match

_ENGINES = None
_CATALOG = None


def _init(names):
    global _ENGINES, _CATALOG
    os.environ.setdefault("OMP_NUM_THREADS", "1")
    _ENGINES = build_engines(names)
    _CATALOG = load_catalog()


def _work(gt):
    img = cv2.imread(gt["path"])
    rows = []
    for b in gt["books"]:
        crop = crop_polygon(img, b["polygon"], b["orientation"] == "vertical")
        for eng in _ENGINES:
            t0 = time.perf_counter()
            text, conf = eng.read(crop, b["orientation"])
            t_ocr = time.perf_counter() - t0
            t0 = time.perf_counter()
            m = match(text, _CATALOG)
            t_match = time.perf_counter() - t0
            best = m["candidates"][0]["record"]["id"] if m["candidates"] else None
            rows.append(dict(image=gt["image"], idx=b["idx"], engine=eng.name, text=text, ocr_conf=round(conf, 3),
                             best_id=best, match_conf=m["confidence"], t_ocr=round(t_ocr, 4),
                             t_match=round(t_match, 4), conditions=gt["conditions"], gt={
                                 k: b[k] for k in ("book_id", "in_catalog", "has_title", "title_text", "author_text",
                                                   "legibility", "occluded_text_fraction", "orientation",
                                                   "text_direction", "layout")}))
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--split", default="dev")
    ap.add_argument("--engines", nargs="+", required=True)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()
    data = load_split(args.split)
    if args.limit:
        data = data[:args.limit]
    out_dir = os.path.join(ROOT, "research", "results", "raw")
    os.makedirs(out_dir, exist_ok=True)
    t0 = time.time()
    with mp.Pool(args.workers, initializer=_init, initargs=(args.engines,)) as pool:
        results = pool.map(_work, data, chunksize=1)
    rows = [r for rs in results for r in rs]
    tag = "-".join(args.engines)
    path = os.path.join(out_dir, f"crops_{args.split}_{tag}.jsonl")
    with open(path, "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    print(f"wrote {len(rows)} rows to {path} in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
