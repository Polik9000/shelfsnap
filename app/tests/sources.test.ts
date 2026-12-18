import { describe, expect, it, vi } from 'vitest';
import { QuotaExceededError, QuotaGuard, dayKey, GOOGLE_BOOKS_DEFAULT } from '../src/sources/quota';
import { CtuAppSource, GoogleBooksSource, OpenLibrarySource, type MetadataSource } from '../src/sources/adapters';
import { addPhoto, createLibrary, createShelf, listDetections, saveDetections } from '../src/db/repo';
import { lookupOnline } from '../src/services/recognize';
import { summarize } from '../src/services/prices';
import type { CandidateRef, Detection } from '../src/db/types';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('quota guard', () => {
  it('uses the Google defaults with a 10 % reserve', () => {
    expect(GOOGLE_BOOKS_DEFAULT.perDay).toBe(900);
    expect(GOOGLE_BOOKS_DEFAULT.perMinute).toBe(90);
    expect(GOOGLE_BOOKS_DEFAULT.resetTimeZone).toBe('America/Los_Angeles');
  });
  it('day key follows the provider time zone (Google resets at midnight Pacific time)', () => {
    // 2026-12-18 07:30 UTC is still 2026-12-17 in California
    expect(dayKey(new Date('2026-12-18T07:30:00Z'), 'America/Los_Angeles')).toBe('2026-12-17');
    expect(dayKey(new Date('2026-12-18T08:30:00Z'), 'America/Los_Angeles')).toBe('2026-12-18');
  });
  it('stops at the daily limit and persists the count', async () => {
    let now = Date.parse('2026-12-18T12:00:00Z');
    const g = new QuotaGuard({ source: 'T', perDay: 3, perMinute: 100 }, () => (now += 61_000));
    await g.acquire();
    await g.acquire();
    await g.acquire();
    await expect(g.acquire()).rejects.toBeInstanceOf(QuotaExceededError);
    // a new guard (e.g. after reload) still sees the stored count
    const g2 = new QuotaGuard({ source: 'T', perDay: 3, perMinute: 100 }, () => now);
    expect(await g2.usedToday()).toBe(3);
    await expect(g2.acquire()).rejects.toThrow(/Denní limit/);
  });
  it('enforces the per-minute cap', async () => {
    const now = Date.parse('2026-12-18T12:00:00Z');
    const g = new QuotaGuard({ source: 'M', perDay: 100, perMinute: 2 }, () => now);
    await g.acquire();
    await g.acquire();
    await expect(g.acquire()).rejects.toThrow(/Minutový limit/);
  });
});

describe('Google Books adapter', () => {
  const item = {
    id: 'vol1',
    volumeInfo: { title: 'Babička', authors: ['Božena Němcová'], publisher: 'Albatros', publishedDate: '2015-03-01', industryIdentifiers: [{ type: 'ISBN_13', identifier: '9788000000001' }], imageLinks: { thumbnail: 'http://books.google.com/x.jpg' } },
  };
  it('maps volumes, uses the key only in the request, caches results', async () => {
    const fetchFn = vi.fn(async (_url: string) => json({ items: [item] }));
    const gb = new GoogleBooksSource({ apiKey: 'K', fetchFn: fetchFn as unknown as typeof fetch });
    const r = await gb.search('babicka nemcova');
    expect(r[0]).toMatchObject({ source: 'googlebooks', title: 'Babička', isbn13: '9788000000001', year: '2015', coverUrl: 'https://books.google.com/x.jpg' });
    expect(String(fetchFn.mock.calls[0][0])).toContain('key=K');
    await gb.search('babicka nemcova');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(gb.requests).toBe(1);
  });
  it('never sends a request once the daily cap is reached', async () => {
    const fetchFn = vi.fn(async () => json({ items: [] }));
    const gb = new GoogleBooksSource({ fetchFn: fetchFn as unknown as typeof fetch, perDay: 2 });
    await gb.search('a1');
    await gb.search('a2');
    await expect(gb.search('a3')).rejects.toBeInstanceOf(QuotaExceededError);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
  it('the configurable cap can never exceed 900/day', () => {
    const gb = new GoogleBooksSource({ perDay: 5000 });
    expect(gb.guard.cfg.perDay).toBe(900);
  });
});

describe('Open Library and ČtuApp adapters', () => {
  it('maps Open Library search results', async () => {
    const fetchFn = vi.fn(async () => json({ docs: [{ key: '/works/OL1W', title: 'Válka s mloky', author_name: ['Karel Čapek'], first_publish_year: 1936, isbn: ['8000000000', '9788000000002'], cover_i: 42 }] }));
    const ol = new OpenLibrarySource(fetchFn as unknown as typeof fetch);
    ol.guard.cfg.minIntervalMs = 0;
    const r = await ol.search('valka mloky');
    expect(r[0]).toMatchObject({ title: 'Válka s mloky', authors: ['Karel Čapek'], isbn13: '9788000000002', year: '1936', coverUrl: 'https://covers.openlibrary.org/b/id/42-M.jpg' });
  });
  it('maps ČtuApp BookDto and reports missing authorisation clearly', async () => {
    const dto = [{ id: 7, ean: '9788025702220', title: 'Válka s mloky', publisher: 'Academia', series: 'Spisy', authors: [{ id: 1, name: 'Karel Čapek' }] }];
    const ok = new CtuAppSource({ baseUrl: 'https://example.test/api/', mode: 'public-catalog', fetchFn: (async () => json(dto)) as unknown as typeof fetch });
    const r = await ok.search('valka s mloky');
    expect(r[0]).toMatchObject({ source: 'ctuapp', sourceId: '7', isbn13: '9788025702220', authors: ['Karel Čapek'], coverUrl: 'https://example.test/api/books/cover/9788025702220' });
    const denied = new CtuAppSource({ baseUrl: 'https://example.test/api', mode: 'books-search', fetchFn: (async () => new Response('', { status: 401 })) as unknown as typeof fetch });
    await expect(denied.search('x')).rejects.toThrow(/autorizaci/);
  });
});

describe('online lookup order and request economy', () => {
  function fakeSource(id: 'ctuapp' | 'googlebooks' | 'openlibrary', results: Record<string, CandidateRef[]>, opts: { throwQuota?: boolean } = {}): MetadataSource & { calls: string[] } {
    const calls: string[] = [];
    return {
      id, label: id, requests: 0, calls,
      async search(q: string) {
        calls.push(q);
        if (opts.throwQuota) throw new QuotaExceededError(id, 'day', 0);
        this.requests++;
        return results[q] ?? [];
      },
    };
  }
  const cand = (title: string, authors: string[], source: CandidateRef['source']): CandidateRef => ({ title, authors, source, sourceId: title, score: 0 });

  it('stops at the first confident source and skips spines with too little text', async () => {
    const lib = await createLibrary('L');
    const sh = await createShelf(lib.id, 'P');
    const photo = await addPhoto(sh.id, new Blob([new Uint8Array(4)]), 10, 10);
    const det = (id: string, text: string): Detection => ({ id, photoId: photo.id, polygon: [[0, 0], [1, 0], [1, 1], [0, 1]], orientation: 'vertical', row: 0, position: 0, ocrText: text, ocrConf: 0.9, candidates: [], confidence: 0, status: 'pending' });
    await saveDetections(photo.id, [det('a', 'Hordubal Karel Čapek'), det('b', 'Xy'), det('c', 'Rozmarné léto Vančura')]);
    const ctu = fakeSource('ctuapp', { 'hordubal karel capek': [cand('Hordubal', ['Karel Čapek'], 'ctuapp')] });
    const gb = fakeSource('googlebooks', { 'rozmarne leto vancura': [cand('Rozmarné léto', ['Vladislav Vančura'], 'googlebooks')] });
    const ol = fakeSource('openlibrary', {});
    const rep = await lookupOnline(photo.id, [ctu, gb, ol]);
    expect(rep.looked).toBe(2); // "Xy" is not worth a request
    expect(rep.improved).toBe(2);
    expect(gb.calls).toEqual(['rozmarne leto vancura']); // Hordubal was resolved by ČtuApp already
    expect(ol.calls).toEqual([]);
    const dets = await listDetections(photo.id);
    expect(dets.find((d) => d.id === 'a')!.candidates[0].title).toBe('Hordubal');
    expect(dets.find((d) => d.id === 'a')!.confidence).toBeGreaterThan(0.75);
    // already looked up -> second run sends nothing
    const rep2 = await lookupOnline(photo.id, [ctu, gb, ol]);
    expect(rep2.looked).toBe(0);
  });

  it('a source whose quota is exhausted is skipped for the rest of the run', async () => {
    const lib = await createLibrary('L');
    const sh = await createShelf(lib.id, 'P');
    const photo = await addPhoto(sh.id, new Blob([new Uint8Array(4)]), 10, 10);
    const mk = (id: string, text: string): Detection => ({ id, photoId: photo.id, polygon: [[0, 0], [1, 0], [1, 1], [0, 1]], orientation: 'vertical', row: 0, position: 0, ocrText: text, ocrConf: 0.9, candidates: [], confidence: 0, status: 'pending' });
    await saveDetections(photo.id, [mk('a', 'Kniha jedna autor'), mk('b', 'Kniha druha autor'), mk('c', 'Kniha treti autor')]);
    const gb = fakeSource('googlebooks', {}, { throwQuota: true });
    const ol = fakeSource('openlibrary', {});
    const rep = await lookupOnline(photo.id, [gb, ol]);
    expect(gb.calls).toHaveLength(1);
    expect(ol.calls).toHaveLength(3);
    expect(rep.errors[0]).toMatch(/limit/);
  });
});

describe('prices', () => {
  it('summarises latest prices and estimates used-copy price as the median of own records', () => {
    const p = (kind: 'new' | 'ebook' | 'used', amount: number, date: string) => ({ id: date + amount, bookId: 'b', kind, amount, currency: 'CZK', source: 's', retrievedAt: date });
    const s = summarize([p('used', 100, '2026-10-01'), p('used', 300, '2026-11-01'), p('used', 150, '2026-12-01'), p('used', 999, '2024-01-01'), p('new', 399, '2026-12-10'), p('new', 349, '2026-06-10')], new Date('2026-12-18'));
    expect(s.latest.new?.amount).toBe(399);
    expect(s.usedEstimate).toMatchObject({ median: 150, n: 3 });
  });
});
