#!/usr/bin/env python3
"""Build dataset/catalog/test_catalog.json (the simulated "my book database").

It contains every CATALOG record from books.py plus the readable books from the
real photos (so that identification can also be measured on real photos).
OFF_CATALOG books are intentionally left out.
"""
import json
import os
import re
import sys
import unicodedata

sys.path.insert(0, os.path.dirname(__file__))
from books import CATALOG  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


def slug(s):
    s = unicodedata.normalize("NFKD", s.lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")


def main():
    records = [dict(id=i, title=t, authors=a, lang=l, source="synthetic-catalog") for i, t, a, l in CATALOG]
    real = json.load(open(os.path.join(ROOT, "dataset", "real", "annotations.json"), encoding="utf-8"))
    seen = {r["id"] for r in records}
    for img in real["images"]:
        for b in img["readable_books"]:
            rid = "real-" + slug(b["title"] + "-" + (b.get("author") or ""))
            if rid in seen or rid == "real-en-catch-22":
                continue
            if b["title"] == "Catch-22":
                continue  # already in CATALOG as en-catch-22
            seen.add(rid)
            records.append(dict(id=rid, title=b["title"], authors=[b["author"]] if b.get("author") else [],
                                lang=None, source="real-photo-annotation"))
    out = dict(description="Test catalog simulating the user's own book database. Bibliographic data only.",
               records=records)
    os.makedirs(os.path.join(ROOT, "dataset", "catalog"), exist_ok=True)
    with open(os.path.join(ROOT, "dataset", "catalog", "test_catalog.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print(len(records), "records")


if __name__ == "__main__":
    main()
