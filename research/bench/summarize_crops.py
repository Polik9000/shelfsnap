#!/usr/bin/env python3
"""Summarise experiment A (OCR on ground-truth crops).

    python research/bench/summarize_crops.py research/results/raw/crops_dev_*.jsonl
"""
from __future__ import annotations

import collections
import json
import sys

from rapidfuzz import fuzz

from common import record_by_id
from matcher import normalize, work_key

THRESHOLDS = (0.5, 0.65, 0.75, 0.85)


def load(paths):
    rows = []
    for p in paths:
        rows += [json.loads(l) for l in open(p, encoding="utf-8")]
    # de-duplicate (engine, image, idx)
    seen = {}
    for r in rows:
        seen[(r["engine"], r["image"], r["idx"])] = r
    return list(seen.values())


def summarize(rows, recs):
    out = {}
    by_engine = collections.defaultdict(list)
    for r in rows:
        by_engine[r["engine"]].append(r)
    for eng, rs in sorted(by_engine.items()):
        res = dict(n_books=len(rs))
        legible = [r for r in rs if r["gt"]["in_catalog"] and r["gt"]["legibility"] == "ok"
                   and r["gt"]["occluded_text_fraction"] < 0.3]
        # title read-out: best partial similarity of the normalised GT title within the OCR text
        sims = [fuzz.partial_ratio(normalize(r["gt"]["title_text"]), normalize(r["text"])) / 100 for r in legible]
        res["title_partial_similarity_mean"] = sum(sims) / max(1, len(sims))
        res["title_exact_share"] = sum(1 for s in sims if s >= 0.999) / max(1, len(sims))
        res["ocr_ms_per_spine"] = 1000 * sum(r["t_ocr"] for r in rs) / len(rs)
        res["match_ms_per_spine"] = 1000 * sum(r["t_match"] for r in rs) / len(rs)
        for t in THRESHOLDS:
            c = collections.Counter()
            for r in rs:
                g = r["gt"]
                acc = r["best_id"] is not None and r["match_conf"] >= t
                if g["in_catalog"]:
                    gr = recs[g["book_id"]]
                    br = recs.get(r["best_id"]) if r["best_id"] else None
                    ok = acc and br is not None and work_key(br["title"], br["authors"]) == work_key(gr["title"], gr["authors"])
                    c["n"] += 1
                    c["correct" if ok else ("wrong" if acc else "unrecognized")] += 1
                    if g["legibility"] == "ok" and g["occluded_text_fraction"] < 0.3:
                        c["n_legible"] += 1
                        c["correct_legible"] += ok
                else:
                    c["n_off"] += 1
                    c["false_off"] += acc
            res[f"t{t}"] = dict(
                correct=c["correct"] / c["n"], wrong=c["wrong"] / c["n"], unrecognized=c["unrecognized"] / c["n"],
                correct_legible=c["correct_legible"] / max(1, c["n_legible"]),
                offcatalog_or_untitled_false=c["false_off"] / max(1, c["n_off"]), n=c["n"], n_off=c["n_off"])
        # per-condition breakdown at 0.75
        cond = collections.defaultdict(collections.Counter)
        for r in rs:
            g = r["gt"]
            if not g["in_catalog"]:
                continue
            gr = recs[g["book_id"]]
            br = recs.get(r["best_id"]) if r["best_id"] else None
            acc = r["best_id"] is not None and r["match_conf"] >= 0.75
            ok = acc and br is not None and work_key(br["title"], br["authors"]) == work_key(gr["title"], gr["authors"])
            keys = ["profile:" + r["conditions"][0], "orientation:" + g["orientation"], "legibility:" + g["legibility"],
                    "layout:" + g["layout"], "direction:" + str(g["text_direction"])]
            if g["occluded_text_fraction"] > 0.3:
                keys.append("occluded>30%")
            for k in keys:
                cond[k]["n"] += 1
                cond[k]["correct"] += ok
                cond[k]["wrong"] += acc and not ok
        res["by_condition_t0.75"] = {k: dict(n=v["n"], correct=v["correct"] / v["n"], wrong=v["wrong"] / v["n"])
                                     for k, v in sorted(cond.items())}
        out[eng] = res
    return out


def main():
    rows = load(sys.argv[1:])
    s = summarize(rows, record_by_id())
    print(f"{'engine':34s} {'titleSim':>8s} {'exact':>6s} {'ms/sp':>7s} | t=0.75 correct wrong unrec | correct(legible) | off-cat FP")
    for eng, r in s.items():
        t = r["t0.75"]
        print(f"{eng:34s} {r['title_partial_similarity_mean']:8.3f} {r['title_exact_share']:6.3f} {r['ocr_ms_per_spine']:7.1f} |"
              f" {t['correct']:.3f} {t['wrong']:.3f} {t['unrecognized']:.3f} | {t['correct_legible']:.3f} | {t['offcatalog_or_untitled_false']:.3f}")
    json.dump(s, sys.stdout if False else open("/dev/null", "w"))
    return s


if __name__ == "__main__":
    main()
