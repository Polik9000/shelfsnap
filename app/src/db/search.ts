import type { Book } from './types';
import { normalize, tokenize } from '../match/matcher';

export interface SearchHit {
  book: Book;
  score: number;
}

const digits = (s: string) => s.replace(/[^0-9xX]/g, '').toUpperCase();

/** Optimal-string-alignment distance: like Levenshtein, but a swap of two neighbours costs 1. */
export function osaDistance(a: string, b: string): number {
  const la = a.length, lb = b.length;
  const d: number[][] = Array.from({ length: la + 1 }, (_, i) => [i, ...new Array(lb).fill(0)]);
  for (let j = 0; j <= lb; j++) d[0][j] = j;
  for (let i = 1; i <= la; i++) {
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[la][lb];
}

const typoSim = (q: string, t: string) => 1 - osaDistance(q, t) / Math.max(q.length, t.length, 1);

/**
 * Typo-tolerant search over the local catalogue: title, subtitle, authors,
 * ISBN, publisher, year and categories. Every query word must be found
 * (exactly, as a prefix, or with a small edit distance).
 */
export function searchBooks(books: Book[], query: string, limit = 200): SearchHit[] {
  const q = query.trim();
  if (!q) return books.map((book) => ({ book, score: 0 })).sort((a, b) => a.book.title.localeCompare(b.book.title, 'cs'));
  const qd = digits(q);
  const hits: SearchHit[] = [];
  const isbnLike = qd.length >= 6 && qd.length >= q.replace(/[\s-]/g, '').length - 1;
  const qTokens = tokenize(q);
  for (const book of books) {
    if (isbnLike) {
      const ids = [book.isbn13, book.isbn10].filter(Boolean).map((s) => digits(s!));
      if (ids.some((i) => i.includes(qd))) hits.push({ book, score: 2 });
      continue;
    }
    const fields: [string, number][] = [
      [normalize(book.title), 1.0],
      [normalize(book.subtitle), 0.6],
      [normalize((book.authors ?? []).join(' ')), 0.9],
      [normalize(book.publisher), 0.4],
      [normalize(book.year), 0.4],
      [normalize((book.categories ?? []).join(' ')), 0.3],
    ];
    const words = fields.flatMap(([f, w]) => (f ? f.split(' ').map((t) => [t, w] as [string, number]) : []));
    let total = 0;
    let ok = true;
    for (const qt of qTokens) {
      let best = 0;
      for (const [t, w] of words) {
        let s = 0;
        if (t === qt) s = 1;
        else if (t.startsWith(qt) && qt.length >= 2) s = 0.9;
        else if (qt.length >= 4) {
          // whole word or the beginning of a longer word, with typos
          const sim = Math.max(typoSim(qt, t), typoSim(qt, t.slice(0, qt.length)));
          if (sim >= (qt.length >= 6 ? 0.7 : 0.75)) s = sim * 0.8;
        }
        best = Math.max(best, s * w);
      }
      if (best <= 0) {
        ok = false;
        break;
      }
      total += best;
    }
    if (ok) hits.push({ book, score: total / Math.max(1, qTokens.length) });
  }
  hits.sort((a, b) => b.score - a.score || a.book.title.localeCompare(b.book.title, 'cs'));
  return hits.slice(0, limit);
}
