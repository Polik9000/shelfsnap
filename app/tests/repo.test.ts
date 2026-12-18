import { describe, expect, it } from 'vitest';
import {
  acceptDetection, addCopy, addPhoto, copiesOfBook, copiesOnShelf, createLibrary, createManualBook, createShelf, deleteShelf,
  getSetting, listBooks, listDetections, moveCopy, saveDetections, setSetting,
} from '../src/db/repo';
import { searchBooks } from '../src/db/search';
import { catalogRows, createBackup, exportCSV, exportCatalogJSON, restoreBackup } from '../src/db/exportImport';
import { saveSettings } from '../src/services/settings';
import type { Detection } from '../src/db/types';
import { getDB } from '../src/db/db';

const blob = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3])], { type: 'image/jpeg' });

async function setup() {
  const lib = await createLibrary('Obývák');
  const s1 = await createShelf(lib.id, 'Horní police');
  const s2 = await createShelf(lib.id, '');
  const photo = await addPhoto(s1.id, blob(), 1600, 1200);
  const det = (id: string, position: number, text: string): Detection => ({
    id, photoId: photo.id, polygon: [[0.1, 0.1], [0.2, 0.1], [0.2, 0.9], [0.1, 0.9]], orientation: 'vertical', row: 0, position,
    ocrText: text, ocrConf: 0.95, candidates: [], confidence: 0, status: 'pending',
  });
  await saveDetections(photo.id, [det('d1', 0, 'Babička'), det('d2', 1, 'Babička'), det('d3', 2, 'Saturnin')]);
  return { lib, s1, s2, photo };
}

describe('catalogue', () => {
  it('names shelves automatically and keeps their order', async () => {
    const { s1, s2 } = await setup();
    expect(s1.order).toBe(1);
    expect(s2.name).toBe('Police 2');
  });

  it('accepting detections creates books and copies; same book twice = two copies of one record', async () => {
    const { s1, photo } = await setup();
    const cand = { source: 'googlebooks' as const, sourceId: 'gb1', title: 'Babička', authors: ['Božena Němcová'], isbn13: '9788000000001', score: 1, record: { publisher: 'Albatros', year: '2010' } };
    const c1 = await acceptDetection('d1', cand);
    const c2 = await acceptDetection('d2', { ...cand, sourceId: 'gb1' });
    expect(c1.bookId).toBe(c2.bookId);
    expect(c1.shelfId).toBe(s1.id);
    expect(c1.position).toBe(0);
    expect(c1.photoId).toBe(photo.id);
    const books = await listBooks();
    expect(books).toHaveLength(1);
    expect(books[0].publisher).toBe('Albatros');
    expect(await copiesOfBook(c1.bookId)).toHaveLength(2);
    const dets = await listDetections(photo.id);
    expect(dets.filter((d) => d.status === 'accepted')).toHaveLength(2);
    // the accepted book is shown first in the review list
    expect(dets.find((d) => d.id === 'd1')!.candidates[0]).toMatchObject({ title: 'Babička', bookId: c1.bookId });
  });

  it('merges by title+author when no ISBN is known (manual entry of an existing book)', async () => {
    await setup();
    const a = await acceptDetection('d3', { source: 'manual', title: 'Saturnin', authors: ['Zdeněk Jirotka'], score: 1 });
    const b = await acceptDetection('d1', { source: 'openlibrary', title: 'SATURNIN', authors: ['Zdenek Jirotka'], score: 1 });
    expect(a.bookId).toBe(b.bookId);
  });

  it('moves copies between shelves and remembers where they came from', async () => {
    const { s1, s2 } = await setup();
    const book = await createManualBook({ title: 'Krakatit', authors: ['Karel Čapek'] });
    const c = await addCopy(book.id, s1.id);
    await moveCopy(c.id, s2.id);
    expect(await copiesOnShelf(s1.id)).toHaveLength(0);
    const moved = (await copiesOnShelf(s2.id))[0];
    expect(moved.movedFromShelfId).toBe(s1.id);
    await expect(deleteShelf(s2.id)).rejects.toThrow(/není prázdná/);
  });

  it('searches by title, author, ISBN and tolerates typos and missing diacritics', async () => {
    await createManualBook({ title: 'Válka s mloky', authors: ['Karel Čapek'], isbn13: '9788025702220', publisher: 'Academia', year: '2003' });
    await createManualBook({ title: 'Babička', authors: ['Božena Němcová'] });
    await createManualBook({ title: 'The Hobbit', authors: ['J. R. R. Tolkien'] });
    const books = await listBooks();
    const t = (q: string) => searchBooks(books, q).map((h) => h.book.title);
    expect(t('valka mloky')).toEqual(['Válka s mloky']);
    expect(t('capek')).toEqual(['Válka s mloky']);
    expect(t('Nemcova')).toEqual(['Babička']);
    expect(t('Babicak')).toEqual(['Babička']); // typo
    expect(t('978-80-257-0222-0')).toEqual(['Válka s mloky']);
    expect(t('academia 2003')).toEqual(['Válka s mloky']);
    expect(t('tolkien hobbit')).toEqual(['The Hobbit']);
    expect(t('zzzz')).toEqual([]);
  });
});

describe('export, backup and restore', () => {
  it('exports CSV with diacritics, locations and copy counts', async () => {
    const { s1 } = await setup();
    const b = await createManualBook({ title: 'Babička, "nové" vydání', authors: ['Božena Němcová'] });
    await addCopy(b.id, s1.id);
    await addCopy(b.id, s1.id);
    await createManualBook({ title: 'Bez umístění', authors: [] });
    const csv = await exportCSV();
    expect(csv.startsWith('\ufefftitle,')).toBe(true);
    expect(csv).toContain('"Babička, ""nové"" vydání",,Božena Němcová');
    expect(csv).toContain('Obývák,Horní police');
    const rows = await catalogRows();
    expect(rows.filter((r) => r.title.startsWith('Babička')).every((r) => r.copies_of_this_book === 2)).toBe(true);
    expect(rows.find((r) => r.title === 'Bez umístění')?.copies_of_this_book).toBe(0);
    const json = JSON.parse(await exportCatalogJSON());
    expect(json.books).toHaveLength(2);
    expect(json.copies).toHaveLength(2);
  });

  it('backup round-trips all data including photos, without API keys', async () => {
    const { photo } = await setup();
    await createManualBook({ title: 'Krakatit', authors: ['Karel Čapek'] });
    await saveSettings({ gbApiKey: 'SECRET-KEY-123', ctuToken: 'TOKEN-XYZ', pricesEnabled: true });
    const backup = await createBackup(true);
    expect(backup).not.toContain('SECRET-KEY-123');
    expect(backup).not.toContain('TOKEN-XYZ');
    // wipe and restore
    const db = await getDB();
    for (const s of ['books', 'photos', 'detections', 'libraries', 'shelves'] as const) await db.clear(s);
    const rep = await restoreBackup(backup, 'replace');
    expect(rep.counts.books).toBe(1);
    expect(rep.counts.photos).toBe(1);
    const p = await db.get('photos', photo.id);
    expect(p?.blob.size).toBe(6);
    expect((await getSetting<{ pricesEnabled: boolean }>('app', { pricesEnabled: false })).pricesEnabled).toBe(true);
    // secrets stay on the device that has them (not restored from a backup)
    expect(await getSetting('secret.gbApiKey', '')).toBe('SECRET-KEY-123');
  });

  it('rejects foreign files', async () => {
    await expect(restoreBackup('{"hello":1}')).rejects.toThrow(/není záloha/);
  });

  it('merge mode keeps existing data', async () => {
    await createManualBook({ title: 'A', authors: [] });
    const backup = await createBackup(false);
    await createManualBook({ title: 'B', authors: [] });
    await restoreBackup(backup, 'merge');
    expect((await listBooks()).map((b) => b.title).sort()).toEqual(['A', 'B']);
    await setSetting('x', 1);
  });
});
