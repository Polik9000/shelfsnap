#!/usr/bin/env python3
"""Experiment D: identification through online catalogues (Open Library, Google Books).

Takes the OCR text of detected spines from the committed end-to-end results
(test split, method hybrid_mm) and from the real photos, sends ONLY the
compact text query (never an image) to the chosen source, re-ranks the
returned candidates with the same matcher as the app and checks the best
candidate against the ground-truth title/author.

Hard limits: --max-requests (default 60, never more than 100 per run) and a
local cache, so the same query is never sent twice. The Google Books key is
read from the GOOGLE_BOOKS_API environment variable and never printed.

    python research/bench/online_check.py --source openlibrary --max-requests 60
    GOOGLE_BOOKS_API=... python research/bench/online_check.py --source googlebooks --max-requests 80
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import random
import time
import urllib.parse
import urllib.request

from rapidfuzz import fuzz

from common import ROOT, load_split, record_by_id
from matcher import fallback_query, match, normalize, query_from_ocr, title_is_other_candidates_author, tokenize

HARD_CAP = 100
CACHE_DIR = os.path.join(ROOT, "research", "results", "cache", "online")
UA = "ShelfSnapBenchmark/0.1 (+https://github.com/Polik9000/shelfsnap)"


class Source:
    def __init__(self, name, max_requests):
        self.name = name
        self.max_requests = min(max_requests, HARD_CAP)
        self.requests = 0
        self.cache_hits = 0
        os.makedirs(CACHE_DIR, exist_ok=True)

    def search(self, q: str) -> list[dict]:
        path = os.path.join(CACHE_DIR, f"{self.name}_{hashlib.sha1(q.encode()).hexdigest()[:16]}.json")
        if os.path.exists(path):
            cached = json.load(open(path, encoding="utf-8"))
            if cached.get("q") == q:
                self.cache_hits += 1
                return cached["candidates"]
        if self.requests >= self.max_requests:
            raise RuntimeError("request cap reached")
        self.requests += 1  # counted before sending
        cands = self._fetch(q)
        json.dump(dict(q=q, candidates=cands), open(path, "w", encoding="utf-8"), ensure_ascii=False)
        return cands

    def _get(self, url):
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read().decode("utf-8"))


class OpenLibrary(Source):
    def _fetch(self, q):
        time.sleep(1.1)  # be polite: ~1 request per second
        url = "https://openlibrary.org/search.json?" + urllib.parse.urlencode(
            dict(q=q, limit=10, fields="key,title,author_name,first_publish_year,isbn"))
        data = self._get(url)
        return [dict(id=d["key"], title=d.get("title", ""), authors=d.get("author_name", [])) for d in data.get("docs", [])]


class GoogleBooks(Source):
    def __init__(self, name, max_requests):
        super().__init__(name, max_requests)
        self.key = os.environ.get("GOOGLE_BOOKS_API", "")
        if not self.key:
            raise SystemExit("GOOGLE_BOOKS_API is not set")

    def _fetch(self, q):
        time.sleep(0.7)  # far below 100 requests/minute
        url = "https://www.googleapis.com/books/v1/volumes?" + urllib.parse.urlencode(
            dict(q=q, maxResults=10, printType="books", fields="items(id,volumeInfo(title,subtitle,authors))", key=self.key))
        try:
            data = self._get(url)
        except urllib.error.HTTPError as e:  # never echo the URL (it contains the key)
            raise RuntimeError(f"Google Books HTTP {e.code}") from None
        return [dict(id=it["id"], title=it["volumeInfo"].get("title", ""), authors=it["volumeInfo"].get("authors", []))
                for it in data.get("items", [])]


def correct(rec: dict, title: str, author: str | None) -> bool:
    t_ok = fuzz.token_set_ratio(normalize(rec["title"]), normalize(title)) >= 85
    if not author:
        return t_ok
    sur = tokenize(author)[-1] if tokenize(author) else ""
    a_ok = any(sur and sur in tokenize(a) for a in rec.get("authors", [])) or \
        any(fuzz.ratio(sur, t) >= 80 for a in rec.get("authors", []) for t in tokenize(a))
    return t_ok and a_ok


def samples(n_synth: int, seed: int = 11):
    """Spines (OCR text + ground truth) from the committed test-split results and real photos."""
    recs = record_by_id()
    data = {g["image"]: g for g in load_split("test")}
    from common import greedy_match
    rows = [json.loads(l) for l in open(os.path.join(ROOT, "research/results/raw/e2e_test_ch_PP-OCRv5-1600_latin_PP-OCRv5.jsonl"), encoding="utf-8")]
    pool = []
    for r in rows:
        gt = data[r["image"]]
        preds = r["methods"]["hybrid_mm"]
        pairs = greedy_match([b["polygon"] for b in gt["books"]], [p["polygon"] for p in preds], 0.5, "center")
        for gi, pi in pairs:
            b, p = gt["books"][gi], preds[pi]
            if not p["text"] or not b["has_title"] or len(query_from_ocr(p["text"]).replace(" ", "")) < 4:
                continue
            rec = recs[b["book_id"]]
            pool.append(dict(kind="synthetic-" + ("in-catalog" if b["in_catalog"] else "off-catalog"),
                             text=p["text"], title=rec["title"], author=(rec["authors"] or [None])[0]))
    rnd = random.Random(seed)
    rnd.shuffle(pool)
    # keep the share of off-catalogue books (the interesting case for online lookup) visible
    off = [x for x in pool if x["kind"].endswith("off-catalog")][: n_synth // 3]
    inc = [x for x in pool if x["kind"].endswith("in-catalog")][: n_synth - len(off)]
    out = off + inc
    real = json.load(open(os.path.join(ROOT, "research/results/real_python.json"), encoding="utf-8")) if os.path.exists(
        os.path.join(ROOT, "research/results/real_python.json")) else None
    return out, real


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", choices=["openlibrary", "googlebooks"], required=True)
    ap.add_argument("--max-requests", type=int, default=60)
    ap.add_argument("--samples", type=int, default=60)
    args = ap.parse_args()
    src = OpenLibrary("openlibrary", args.max_requests) if args.source == "openlibrary" else GoogleBooks("googlebooks", args.max_requests)
    items, _ = samples(args.samples)
    results = []
    for it in items:
        q = query_from_ocr(it["text"])
        try:
            cands = src.search(q)
            if not cands and fallback_query(q):
                cands = src.search(fallback_query(q))  # at most one extra request per spine
        except RuntimeError as e:
            print("stop:", e)
            break
        m = match(it["text"], cands)
        best = m["candidates"][0]["record"] if m["candidates"] else None
        if best and not best.get("authors"):
            m["confidence"] = min(m["confidence"], 0.7)  # online record without author: needs review
        if best and title_is_other_candidates_author(best, cands):
            m["confidence"] = min(m["confidence"], 0.6)  # only the author's name was read
        ok = bool(best and correct(best, it["title"], it["author"]))
        results.append(dict(kind=it["kind"], query=q, gt=f'{it["title"]} / {it["author"]}', best=f'{best["title"]} / {best["authors"][:1]}' if best else None,
                            conf=m["confidence"], correct_any_conf=ok, ocr=it["text"], gt_title=it["title"], gt_author=it["author"],
                            candidates=[dict(title=c["title"], authors=c.get("authors", [])[:3]) for c in cands[:10]]))
    summary = dict(source=args.source, requests_sent=src.requests, cache_hits=src.cache_hits, n=len(results))
    for t in (0.5, 0.75):
        acc = [r for r in results if r["conf"] >= t]
        summary[f"t{t}"] = dict(accepted=len(acc), correct=sum(r["correct_any_conf"] for r in acc),
                                wrong=sum(not r["correct_any_conf"] for r in acc))
    for kind in sorted({r["kind"] for r in results}):
        rs = [r for r in results if r["kind"] == kind]
        acc = [r for r in rs if r["conf"] >= 0.75]
        summary[kind] = dict(n=len(rs), correct_at_0_75=sum(r["correct_any_conf"] for r in acc), wrong_at_0_75=sum(not r["correct_any_conf"] for r in acc))
    out = os.path.join(ROOT, "research", "results", f"online_{args.source}.json")
    json.dump(dict(summary=summary, results=results), open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    step = os.environ.get("GITHUB_STEP_SUMMARY")
    if step:
        with open(step, "a", encoding="utf-8") as f:
            f.write(f"## Online identification check – {args.source}\n\n```json\n{json.dumps(summary, ensure_ascii=False, indent=1)}\n```\n")


if __name__ == "__main__":
    main()
