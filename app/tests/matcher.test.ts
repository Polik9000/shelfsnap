import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { match, normalize, queryFromOcr, similarity, titleIsOtherCandidatesAuthor, tokenize, workKey } from '../src/match/matcher';

const root = join(__dirname, '..', '..');
const catalog = JSON.parse(readFileSync(join(root, 'dataset/catalog/test_catalog.json'), 'utf8')).records;

describe('normalisation', () => {
  it('strips diacritics and punctuation', () => {
    expect(normalize('Žluťoučký kůň úpěl ďábelské ódy!')).toBe('zlutoucky kun upel dabelske ody');
    expect(normalize('Straße – Œuvre, Łódź')).toBe('strasse oeuvre lodz');
  });
  it('merges runs of single letters', () => {
    expect(tokenize('R.U.R.')).toEqual(['rur']);
    expect(tokenize('J. K. Rowlingová')).toEqual(['jk', 'rowlingova']);
    expect(tokenize('Harry Potter a Kámen')).toEqual(['harry', 'potter', 'a', 'kamen']);
  });
  it('computes normalised Levenshtein similarity', () => {
    expect(similarity('kitten', 'sitting')).toBeCloseTo(1 - 3 / 7);
    expect(similarity('', '')).toBe(1);
  });
  it('builds a compact online query without publisher noise', () => {
    expect(queryFromOcr('Babička Božena Němcová Argo')).toBe('babička božena němcová');
  });
});

describe('matching OCR text to the catalogue', () => {
  const top = (t: string) => match(t, catalog).candidates[0]?.record.id;
  it('tolerates OCR typos and missing diacritics', () => {
    expect(top('Harry Potter a Kámen mudreù J.K. Rowlingová')).toBe('tr-hp1');
    expect(top('BABICKA NEMCOVA')).toBe('cz-babicka');
    expect(top('Valka s mloky Karel Capek')).toBe('cz-valka-s-mloky');
  });
  it('distinguishes look-alike titles', () => {
    expect(top('1984 George Orwell')).toBe('tr-1984');
    expect(top('1Q84 Haruki Murakami')).toBe('tr-1q84');
    expect(top('Harry Potter a Ohnivý pohár')).toBe('tr-hp4');
  });
  it('gives low confidence for short titles without author', () => {
    const m = match('MAJ', catalog);
    expect(m.candidates[0].record.id).toBe('cz-maj');
    expect(m.confidence).toBeLessThan(0.5);
    expect(match('Máj Karel Hynek Mácha', catalog).confidence).toBeGreaterThan(0.9);
  });
  it('returns nothing for books that are not in the catalogue', () => {
    const m = match('ULYSSES James Joyce', catalog);
    expect(m.confidence).toBeLessThan(0.45);
  });
  it('work key ignores edition differences', () => {
    expect(workKey('Solaris', ['Stanisław Lem'])).toBe(workKey('SOLARIS', ['Stanislaw Lem']));
  });
});

describe('author-only reads', () => {
  it('detects a title that is the author of another candidate (biography vs. books by the author)', () => {
    const bio = { id: '1', title: 'Jan Werich', authors: ['Pavel Chrastil'] };
    const book = { id: '2', title: 'Fimfárum', authors: ['Jan Werich'] };
    expect(titleIsOtherCandidatesAuthor(bio, [bio, book])).toBe(true);
    expect(titleIsOtherCandidatesAuthor(book, [bio, book])).toBe(false);
  });
});

describe('parity with the Python reference implementation', () => {
  const fx = JSON.parse(readFileSync(join(__dirname, 'fixtures/matcher_cases.json'), 'utf8'));
  for (const c of fx.cases as { ocr: string; normalized: string; tokens: string[]; confidence: number; top: { id: string; score: number }[] }[]) {
    it(`"${c.ocr.slice(0, 40)}"`, () => {
      expect(normalize(c.ocr)).toBe(c.normalized);
      expect(tokenize(c.ocr)).toEqual(c.tokens);
      const m = match(c.ocr, catalog);
      expect(m.confidence).toBeCloseTo(c.confidence, 3);
      expect(m.candidates.slice(0, 3).map((x) => x.record.id)).toEqual(c.top.map((x) => x.id));
      m.candidates.slice(0, 3).forEach((x, i) => expect(x.score).toBeCloseTo(c.top[i].score, 3));
    });
  }
});
