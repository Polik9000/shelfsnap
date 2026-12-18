#!/usr/bin/env python3
"""Evaluate predictions produced by the in-browser pipeline (app/e2e/bench-browser.mjs)
with exactly the same metrics as run_e2e.py.

    python research/bench/eval_browser.py --split test
"""
from __future__ import annotations

import argparse
import json
import os

import numpy as np

from common import ROOT, load_split, record_by_id
from run_e2e import evaluate


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--split", default="test")
    args = ap.parse_args()
    data = load_split(args.split)
    path = os.path.join(ROOT, "research", "results", "raw", f"browser_{args.split}.jsonl")
    preds = {json.loads(l)["image"]: json.loads(l) for l in open(path, encoding="utf-8")}
    data = [g for g in data if g["image"] in preds]
    runs = [dict(image=g["image"], methods={"browser": preds[g["image"]]["spines"]}) for g in data]
    s = evaluate(data, runs, record_by_id(), methods=["browser"])
    t = [preds[g["image"]]["timings"] for g in data]
    s["browser_time_ms"] = {k: float(np.mean([x[k] for x in t])) for k in ("det", "rec", "seg", "total", "match")}
    s["browser_time_ms"]["p90_total"] = float(np.percentile([x["total"] for x in t], 90))
    s["config"] = dict(split=args.split, images=len(data), books=sum(len(g["books"]) for g in data),
                       userAgent=next(iter(preds.values())).get("userAgent"))
    out = os.path.join(ROOT, "research", "results", f"browser_{args.split}.json")
    json.dump(s, open(out, "w"), indent=1)
    d = s["browser"]["detection"]
    for th in ("0.5", "0.65", "0.75", "0.85"):
        i = s["browser"]["identification"][th]
        print(f"t={th}: correct={i['correct_rate']:.3f} wrong={i['wrong_rate']:.3f} unrec={i['unrecognized_rate']:.3f} "
              f"offcatFP={i['offcatalog_false_rate']:.3f} spurious={i['spurious']}")
    print(f"detection R@iou={d['recall_iou50']:.3f} P@iou={d['precision_iou50']:.3f} R@ctr={d['recall_center']:.3f} P@ctr={d['precision_center']:.3f}")
    print("time ms", {k: round(v) for k, v in s["browser_time_ms"].items()})


if __name__ == "__main__":
    main()
