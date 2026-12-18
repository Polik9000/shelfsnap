"""Typo-tolerant matching of noisy spine OCR text to book records.

The same algorithm is implemented in TypeScript (app/src/match/matcher.ts);
tests/fixtures/matcher_cases.json is evaluated by both implementations to keep
them in sync.
"""
from __future__ import annotations

import re
import unicodedata

from rapidfuzz.distance import Levenshtein

STOPWORDS = {
    # cs
    "a", "i", "v", "ve", "z", "ze", "s", "se", "na", "do", "o", "u", "k", "ke", "po", "pro", "aneb", "od",
    "za", "pod", "nad", "pri", "ci", "cili",
    # en
    "the", "of", "and", "in", "to", "an", "on", "for", "at", "by", "with",
    # de / fr / es
    "der", "die", "das", "und", "im", "von", "le", "la", "les", "de", "du", "des", "et", "l", "el", "los", "y",
}

_EXTRA_FOLD = str.maketrans({"ß": "ss", "ø": "o", "æ": "ae", "œ": "oe", "ł": "l", "đ": "d", "ð": "d", "þ": "th"})


def normalize(s: str) -> str:
    s = (s or "").lower().translate(_EXTRA_FOLD)
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return s.strip()


def tokenize(s: str) -> list[str]:
    """Normalised tokens; runs of single letters are merged (R.U.R. -> rur, J. K. -> jk)."""
    out, run = [], []
    for t in normalize(s).split():
        if len(t) == 1 and t.isalpha():
            run.append(t)
            continue
        if run:
            out.append("".join(run) if len(run) > 1 else run[0])
            run = []
        out.append(t)
    if run:
        out.append("".join(run) if len(run) > 1 else run[0])
    return out


def _min_sim(token: str) -> float:
    n = len(token)
    if n <= 2:
        return 1.0
    if n <= 4:
        return 0.74
    if n <= 7:
        return 0.7
    return 0.62


def token_similarity(t: str, candidates: list[str]) -> float:
    """Best similarity of a reference token against OCR token candidates."""
    best = 0.0
    need = _min_sim(t)
    for c in candidates:
        if c == t:
            return 1.0
        s = Levenshtein.normalized_similarity(t, c)
        if len(t) >= 5 and len(c) >= len(t) + 2:
            # OCR merged several words ("harukimurakami"): best alignment of t inside c
            s = max(s, _partial(t, c))
        if s > best:
            best = s
    return best if best >= need else 0.0


def _partial(t: str, c: str) -> float:
    n = len(t)
    best = 0.0
    for i in range(0, len(c) - n + 1):
        s = Levenshtein.normalized_similarity(t, c[i:i + n])
        if s > best:
            best = s
    return best


def ocr_candidates(ocr_tokens: list[str]) -> list[str]:
    cands = list(ocr_tokens)
    for i in range(len(ocr_tokens) - 1):
        cands.append(ocr_tokens[i] + ocr_tokens[i + 1])  # OCR split one word into two
    return cands


def coverage(ref_tokens: list[tuple[str, float]], cands: list[str]) -> float:
    total = sum(w for _, w in ref_tokens)
    if total <= 0:
        return 0.0
    got = sum(w * token_similarity(t, cands) for t, w in ref_tokens)
    return got / total


def title_weights(title: str) -> list[tuple[str, float]]:
    return [(t, len(t) * (0.25 if t in STOPWORDS else 1.0)) for t in tokenize(title)]


def author_weights(name: str) -> list[tuple[str, float]]:
    toks = tokenize(name)
    if not toks:
        return []
    out = []
    for i, t in enumerate(toks):
        w = len(t) * (1.0 if i == len(toks) - 1 else 0.35)
        out.append((t, w))
    return out


def work_key(title: str, authors: list[str]) -> str:
    surname = tokenize(authors[0])[-1] if authors and tokenize(authors[0]) else ""
    return normalize(title).replace(" ", "") + "|" + surname


PUBLISHER_TOKENS = {
    "argo", "albatros", "odeon", "host", "euromedia", "paseka", "mlada", "fronta", "academia", "penguin",
    "vintage", "fischer", "folio", "ikar", "plus", "labyrint", "kniha", "zlin", "books", "verlag", "edition",
    "classics", "vydavatelstvi", "nakladatelstvi", "knihy", "dobrovsky", "jota", "motto", "kalibr", "baobab",
}


def precision(ocr_tokens: list[str], ref_tokens: list[str]) -> float:
    """Share of OCR text (tokens of 3+ chars) explained by the record or by publisher names."""
    total = got = 0
    for o in ocr_tokens:
        if len(o) < 3:
            continue
        total += len(o)
        if o in PUBLISHER_TOKENS:
            got += len(o)
            continue
        best = 0.0
        for r in ref_tokens:
            if o == r:
                best = 1.0
                break
            s = Levenshtein.normalized_similarity(o, r)
            if len(o) >= len(r) + 2 and len(r) >= 4:
                s = max(s, _partial(r, o))
            if len(r) >= len(o) + 2 and len(o) >= 4:
                s = max(s, _partial(o, r))
            best = max(best, s)
        if best >= 0.7:
            got += len(o) * best
    return got / total if total else 1.0


def score_record(ocr_text: str, title: str, authors: list[str], cands: list[str] | None = None,
                 ocr_tokens: list[str] | None = None) -> dict:
    if ocr_tokens is None:
        ocr_tokens = tokenize(ocr_text)
    if cands is None:
        cands = ocr_candidates(ocr_tokens)
    tw = title_weights(title)
    tcov = coverage(tw, cands)
    acov = 0.0
    for a in authors or []:
        acov = max(acov, coverage(author_weights(a), cands))
    title_len = sum(len(t) for t, _ in tw)
    if title_len <= 4:
        score = tcov * (0.45 + 0.55 * acov)  # short titles ("Máj", "1984") need the author
    elif not authors:
        score = tcov * 0.9  # record without author: the title is all the evidence there can be
    else:
        score = tcov * (0.8 + 0.2 * acov)
    prec = 1.0
    if score > 0.15:
        ref = [t for t, _ in tw] + [t for a in (authors or []) for t in tokenize(a)]
        prec = precision(ocr_tokens, ref)
        score *= 0.75 + 0.25 * prec
    # A title that is just a person's name (biographies, collected works) is matched
    # perfectly whenever only the author's name was read: weak evidence.
    title_set = {t for t, _ in tw if t not in STOPWORDS}
    if len(title_set) >= 2 and looks_like_name(title_set, authors):
        score *= 0.7
    return dict(score=score, title_cov=tcov, author_cov=acov, precision=prec)


def looks_like_name(title_set: set, authors: list[str]) -> bool:
    """True when the title consists of the author's name (or the other way round)."""
    for a in authors or []:
        at = set(tokenize(a))
        if title_set <= at or (len(at) >= 2 and at <= title_set):
            return True
    return False


def match(ocr_text: str, records: list[dict], top_k: int = 5) -> dict:
    """Rank records for one spine. Returns best candidates and a confidence 0..1."""
    toks = tokenize(ocr_text)
    cands = ocr_candidates(toks)
    if not toks:
        return dict(candidates=[], confidence=0.0)
    scored = []
    for r in records:
        s = score_record(ocr_text, r["title"], r.get("authors", []), cands, toks)
        if s["score"] > 0.15:
            scored.append((s["score"], r, s))
    scored.sort(key=lambda x: -x[0])
    if not scored:
        return dict(candidates=[], confidence=0.0)
    best_score, best_rec, _ = scored[0]
    best_key = work_key(best_rec["title"], best_rec.get("authors", []))
    second = 0.0
    for sc, r, _ in scored[1:]:
        if work_key(r["title"], r.get("authors", [])) != best_key:
            second = sc
            break
    margin = best_score - second
    confidence = best_score * min(1.0, 0.55 + 3.0 * margin)
    return dict(
        candidates=[dict(record=r, score=round(sc, 4), **{k: round(v, 4) for k, v in d.items() if k != "score"})
                    for sc, r, d in scored[:top_k]],
        confidence=round(confidence, 4), margin=round(margin, 4))


def query_from_ocr(ocr_text: str, max_tokens: int = 6) -> str:
    """Compact query for online catalogues (same as queryFromOcr in the app).

    Words keep their diacritics (Open Library does not fold accents); noise,
    publisher names and stop words are dropped."""
    out, seen = [], set()
    for w in re.split(r"[^\w]+", (ocr_text or "").lower()):
        n = normalize(w).replace(" ", "")
        if len(n) < 3 or n in PUBLISHER_TOKENS or n in STOPWORDS or n in seen or not n.isalnum():
            continue
        seen.add(n)
        out.append(w)
        if len(out) >= max_tokens:
            break
    return " ".join(out)


def fallback_query(query: str, keep: int = 3) -> str:
    """Second, looser query when the first one found nothing: the longest words only."""
    words = query.split()
    if len(words) <= 2:
        return ""
    longest = sorted(words, key=len, reverse=True)[:keep]
    return " ".join(w for w in words if w in longest)


def title_is_other_candidates_author(best: dict, candidates: list[dict]) -> bool:
    """The best match's title is the name of an author of another candidate, e.g.
    OCR read only "Jan Werich" and the catalogue returned both his books and a
    biography titled "Jan Werich". Then the spine evidence cannot tell them apart."""
    title = set(t for t in tokenize(best.get("title", "")) if t not in STOPWORDS)
    if len(title) < 2:
        return False
    for c in candidates:
        if c is best:
            continue
        for a in c.get("authors", []) or []:
            at = set(tokenize(a))
            if at and (title <= at or (len(at) >= 2 and at <= title)):
                return True
    return False
