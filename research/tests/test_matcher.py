import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "bench"))

from common import load_catalog  # noqa: E402
from matcher import match, normalize, query_from_ocr, tokenize  # noqa: E402

CAT = load_catalog()


def top(t):
    m = match(t, CAT)
    return m["candidates"][0]["record"]["id"] if m["candidates"] else None


def test_normalize_and_tokenize():
    assert normalize("Žluťoučký kůň!") == "zlutoucky kun"
    assert tokenize("R.U.R.") == ["rur"]


def test_typo_tolerance_and_lookalikes():
    assert top("BABICKA NEMCOVA") == "cz-babicka"
    assert top("1984 George Orwell") == "tr-1984"
    assert top("1Q84 Haruki Murakami") == "tr-1q84"
    assert top("Harry Potter a Kámen mudreù J.K. Rowlingová") == "tr-hp1"


def test_short_title_needs_author():
    assert match("MAJ", CAT)["confidence"] < 0.5
    assert match("Máj Karel Hynek Mácha", CAT)["confidence"] > 0.9


def test_query_keeps_diacritics_and_drops_noise():
    assert query_from_ocr("Babička Božena Němcová Argo") == "babička božena němcová"
