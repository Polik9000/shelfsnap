/**
 * Typo-tolerant matching of noisy spine OCR text to book records.
 *
 * Port of research/bench/matcher.py (the benchmark reference implementation).
 * tests/matcher.parity.test.ts checks both implementations give the same
 * results on tests/fixtures/matcher_cases.json.
 */

export interface MatchableRecord {
  id: string;
  title: string;
  authors?: string[];
}

export interface MatchCandidate<R extends MatchableRecord = MatchableRecord> {
  record: R;
  score: number;
  title_cov: number;
  author_cov: number;
  precision: number;
}

export interface MatchResult<R extends MatchableRecord = MatchableRecord> {
  candidates: MatchCandidate<R>[];
  confidence: number;
  margin?: number;
}

const STOPWORDS = new Set([
  // cs
  'a', 'i', 'v', 've', 'z', 'ze', 's', 'se', 'na', 'do', 'o', 'u', 'k', 'ke', 'po', 'pro', 'aneb', 'od',
  'za', 'pod', 'nad', 'pri', 'ci', 'cili',
  // en
  'the', 'of', 'and', 'in', 'to', 'an', 'on', 'for', 'at', 'by', 'with',
  // de / fr / es
  'der', 'die', 'das', 'und', 'im', 'von', 'le', 'la', 'les', 'de', 'du', 'des', 'et', 'l', 'el', 'los', 'y',
]);

export const PUBLISHER_TOKENS = new Set([
  'argo', 'albatros', 'odeon', 'host', 'euromedia', 'paseka', 'mlada', 'fronta', 'academia', 'penguin',
  'vintage', 'fischer', 'folio', 'ikar', 'plus', 'labyrint', 'kniha', 'zlin', 'books', 'verlag', 'edition',
  'classics', 'vydavatelstvi', 'nakladatelstvi', 'knihy', 'dobrovsky', 'jota', 'motto', 'kalibr', 'baobab',
]);

const EXTRA_FOLD: Record<string, string> = { 'ß': 'ss', 'ø': 'o', 'æ': 'ae', 'œ': 'oe', 'ł': 'l', 'đ': 'd', 'ð': 'd', 'þ': 'th' };

export function normalize(s: string | null | undefined): string {
  let t = (s ?? '').toLowerCase();
  t = t.replace(/[ßøæœłđðþ]/g, (c) => EXTRA_FOLD[c] ?? c);
  t = t.normalize('NFKD').replace(/\p{M}/gu, '');
  t = t.replace(/[^a-z0-9]+/g, ' ');
  return t.trim();
}

/** Normalised tokens; runs of single letters are merged (R.U.R. -> rur, J. K. -> jk). */
export function tokenize(s: string | null | undefined): string[] {
  const out: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length) out.push(run.length > 1 ? run.join('') : run[0]);
    run = [];
  };
  const n = normalize(s);
  if (!n) return out;
  for (const t of n.split(' ')) {
    if (t.length === 1 && /[a-z]/.test(t)) {
      run.push(t);
      continue;
    }
    flush();
    out.push(t);
  }
  flush();
  return out;
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (la === 0) return lb;
  if (lb === 0) return la;
  let prev = new Array<number>(lb + 1);
  let cur = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[lb];
}

export function similarity(a: string, b: string): number {
  const m = Math.max(a.length, b.length);
  if (m === 0) return 1;
  return 1 - levenshtein(a, b) / m;
}

function partial(t: string, c: string): number {
  const n = t.length;
  let best = 0;
  for (let i = 0; i <= c.length - n; i++) {
    const s = similarity(t, c.slice(i, i + n));
    if (s > best) best = s;
  }
  return best;
}

function minSim(token: string): number {
  const n = token.length;
  if (n <= 2) return 1.0;
  if (n <= 4) return 0.74;
  if (n <= 7) return 0.7;
  return 0.62;
}

export function tokenSimilarity(t: string, candidates: string[]): number {
  let best = 0;
  const need = minSim(t);
  for (const c of candidates) {
    if (c === t) return 1;
    let s = similarity(t, c);
    if (t.length >= 5 && c.length >= t.length + 2) s = Math.max(s, partial(t, c));
    if (s > best) best = s;
  }
  return best >= need ? best : 0;
}

export function ocrCandidates(tokens: string[]): string[] {
  const c = tokens.slice();
  for (let i = 0; i < tokens.length - 1; i++) c.push(tokens[i] + tokens[i + 1]);
  return c;
}

type Weighted = [string, number];

function coverage(ref: Weighted[], cands: string[]): number {
  let total = 0;
  let got = 0;
  for (const [t, w] of ref) {
    total += w;
    got += w * tokenSimilarity(t, cands);
  }
  return total > 0 ? got / total : 0;
}

function titleWeights(title: string): Weighted[] {
  return tokenize(title).map((t) => [t, t.length * (STOPWORDS.has(t) ? 0.25 : 1)]);
}

function authorWeights(name: string): Weighted[] {
  const toks = tokenize(name);
  return toks.map((t, i) => [t, t.length * (i === toks.length - 1 ? 1 : 0.35)]);
}

export function workKey(title: string, authors?: string[]): string {
  const at = authors && authors.length ? tokenize(authors[0]) : [];
  const surname = at.length ? at[at.length - 1] : '';
  return normalize(title).replace(/ /g, '') + '|' + surname;
}

function precisionOf(ocrTokens: string[], refTokens: string[]): number {
  let total = 0;
  let got = 0;
  for (const o of ocrTokens) {
    if (o.length < 3) continue;
    total += o.length;
    if (PUBLISHER_TOKENS.has(o)) {
      got += o.length;
      continue;
    }
    let best = 0;
    for (const r of refTokens) {
      if (o === r) {
        best = 1;
        break;
      }
      let s = similarity(o, r);
      if (o.length >= r.length + 2 && r.length >= 4) s = Math.max(s, partial(r, o));
      if (r.length >= o.length + 2 && o.length >= 4) s = Math.max(s, partial(o, r));
      if (s > best) best = s;
    }
    if (best >= 0.7) got += o.length * best;
  }
  return total ? got / total : 1;
}

export function scoreRecord(
  ocrText: string,
  title: string,
  authors: string[] = [],
  cands?: string[],
  ocrTokens?: string[],
): { score: number; title_cov: number; author_cov: number; precision: number } {
  const toks = ocrTokens ?? tokenize(ocrText);
  const cs = cands ?? ocrCandidates(toks);
  const tw = titleWeights(title);
  const tcov = coverage(tw, cs);
  let acov = 0;
  for (const a of authors) acov = Math.max(acov, coverage(authorWeights(a), cs));
  const titleLen = tw.reduce((s, [t]) => s + t.length, 0);
  // short titles ("Máj", "1984") need the author; a record without author has only its title as evidence
  let score = titleLen <= 4 ? tcov * (0.45 + 0.55 * acov) : !authors.length ? tcov * 0.9 : tcov * (0.8 + 0.2 * acov);
  let prec = 1;
  if (score > 0.15) {
    const ref = tw.map(([t]) => t).concat(authors.flatMap((a) => tokenize(a)));
    prec = precisionOf(toks, ref);
    score *= 0.75 + 0.25 * prec;
  }
  // A title that is just a person's name (biographies, collected works) is matched
  // perfectly whenever only the author's name was read: weak evidence.
  const titleSet = new Set(tw.map(([t]) => t).filter((t) => !STOPWORDS.has(t)));
  if (titleSet.size >= 2 && looksLikeName(titleSet, authors)) score *= 0.7;
  return { score, title_cov: tcov, author_cov: acov, precision: prec };
}

function looksLikeName(titleSet: Set<string>, authors: string[]): boolean {
  for (const a of authors) {
    const at = new Set(tokenize(a));
    const titleInAuthor = [...titleSet].every((t) => at.has(t));
    const authorInTitle = at.size >= 2 && [...at].every((t) => titleSet.has(t));
    if (titleInAuthor || authorInTitle) return true;
  }
  return false;
}

const round4 = (x: number) => Math.round(x * 10000) / 10000;

/** Rank records for one spine. Returns best candidates and a confidence 0..1. */
export function match<R extends MatchableRecord>(ocrText: string, records: R[], topK = 5): MatchResult<R> {
  const toks = tokenize(ocrText);
  if (!toks.length) return { candidates: [], confidence: 0 };
  const cands = ocrCandidates(toks);
  const scored: { score: number; rec: R; d: ReturnType<typeof scoreRecord> }[] = [];
  for (const r of records) {
    const d = scoreRecord(ocrText, r.title, r.authors ?? [], cands, toks);
    if (d.score > 0.15) scored.push({ score: d.score, rec: r, d });
  }
  scored.sort((a, b) => b.score - a.score);
  if (!scored.length) return { candidates: [], confidence: 0 };
  const best = scored[0];
  const bestKey = workKey(best.rec.title, best.rec.authors);
  let second = 0;
  for (const s of scored.slice(1)) {
    if (workKey(s.rec.title, s.rec.authors) !== bestKey) {
      second = s.score;
      break;
    }
  }
  const margin = best.score - second;
  const confidence = best.score * Math.min(1, 0.55 + 3 * margin);
  return {
    candidates: scored.slice(0, topK).map((s) => ({
      record: s.rec,
      score: round4(s.score),
      title_cov: round4(s.d.title_cov),
      author_cov: round4(s.d.author_cov),
      precision: round4(s.d.precision),
    })),
    confidence: round4(confidence),
    margin: round4(margin),
  };
}

/**
 * Build a compact query for online catalogues from noisy OCR text. Words keep
 * their diacritics (Open Library does not fold accents); noise, publisher names
 * and stop words are dropped.
 */
export function queryFromOcr(ocrText: string, maxTokens = 6): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of (ocrText ?? '').toLowerCase().split(/[^\p{L}\p{N}_]+/u)) {
    const n = normalize(w).replace(/ /g, '');
    if (n.length < 3 || PUBLISHER_TOKENS.has(n) || STOPWORDS.has(n) || seen.has(n) || !/^[a-z0-9]+$/.test(n)) continue;
    seen.add(n);
    out.push(w);
    if (out.length >= maxTokens) break;
  }
  return out.join(' ');
}

/** Second, looser query when the first one found nothing: the longest words only. */
export function fallbackQuery(query: string, keep = 3): string {
  const words = query.split(' ').filter(Boolean);
  if (words.length <= 2) return '';
  const longest = new Set(words.slice().sort((a, b) => b.length - a.length).slice(0, keep));
  return words.filter((w) => longest.has(w)).join(' ');
}

/**
 * The best match's title is the name of an author of another candidate, e.g. OCR
 * read only "Jan Werich" and the catalogue returned both his books and a
 * biography titled "Jan Werich": the spine text cannot tell them apart.
 */
export function titleIsOtherCandidatesAuthor(best: MatchableRecord, candidates: MatchableRecord[]): boolean {
  const title = new Set(tokenize(best.title).filter((t) => !STOPWORDS.has(t)));
  if (title.size < 2) return false;
  for (const c of candidates) {
    if (c === best) continue;
    for (const a of c.authors ?? []) {
      const at = new Set(tokenize(a));
      if (!at.size) continue;
      if ([...title].every((t) => at.has(t)) || (at.size >= 2 && [...at].every((t) => title.has(t)))) return true;
    }
  }
  return false;
}
