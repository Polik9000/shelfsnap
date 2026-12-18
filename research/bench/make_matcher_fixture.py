#!/usr/bin/env python3
"""Create app/tests/fixtures/matcher_cases.json: OCR strings (real outputs of the
pipeline on the test split + hand-written edge cases) with the Python matcher's
results, so the TypeScript port can be checked for identical behaviour."""
import json
import os
import random

from common import ROOT, load_catalog
from matcher import match, normalize, tokenize

HAND = [
    "", "Babička Božena Němcová", "BABICKA NEMCOVA", "Babicka", "Valka s mloky Karel Capek", "VÁLKA SVĚTŮ H.G. WELLS",
    "R.U.R. Karel Čapek", "RUR", "1984 George Orwell", "1Q84 Haruki Murakami", "MAJ", "Máj Karel Hynek Mácha",
    "DUNA FRANK HERBERT", "Dune Frank Herbert", "Harry Potter a Kámen mudreù J.K. Rowlingová", "HARRYPOTTERA OHNIVY POHAR",
    "Saturnin vri Mrov", "Saturnin Zdeněk Jirotka Argo", "Catch-2 Joseph Heller VINTAGE", "ULYSSES James Joyce",
    "Der Prozess FRANZ KAFKA Fischer", "Le Petit Prince", "L'Étranger Albert Camus", "Cien años de soledad",
    "Solaris Stanisław Lem", "Mistr a Markétka Bulgakov", "Il cacciatore del buio Donato Carrisi",
    "Guía Viajera 2010", "SHONINKI", "Pán prstenů Dvě věže Tolkien", "Pan prstenu navrat krale", "zlocin a trest",
]


def main():
    cat = load_catalog()
    rows = [json.loads(l) for l in open(os.path.join(ROOT, "research/results/raw/e2e_test_ch_PP-OCRv5-1600_latin_PP-OCRv5.jsonl"), encoding="utf-8")]
    texts = sorted({s["text"] for r in rows for s in r["methods"]["hybrid"] if s["text"]})
    random.Random(7).shuffle(texts)
    cases = []
    for t in HAND + texts[:160]:
        m = match(t, cat)
        cases.append(dict(ocr=t, normalized=normalize(t), tokens=tokenize(t), confidence=m["confidence"],
                          top=[dict(id=c["record"]["id"], score=c["score"]) for c in m["candidates"][:3]]))
    out = os.path.join(ROOT, "app/tests/fixtures/matcher_cases.json")
    json.dump(dict(generated_by="research/bench/make_matcher_fixture.py", catalog="dataset/catalog/test_catalog.json", cases=cases),
              open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(len(cases), "cases ->", out)


if __name__ == "__main__":
    main()
