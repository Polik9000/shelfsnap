import { getDB, STORES, type StoreName } from './db';
import type { Book, Copy, Library, Shelf } from './types';

export const BACKUP_FORMAT = 'shelfsnap-backup';
export const BACKUP_VERSION = 1;

function csvCell(v: unknown): string {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",;\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export interface CatalogRow {
  copy_id: string;
  book_id: string;
  title: string;
  subtitle: string;
  authors: string;
  isbn13: string;
  isbn10: string;
  publisher: string;
  year: string;
  language: string;
  library: string;
  shelf: string;
  position: string;
  copies_of_this_book: number;
  source: string;
  added_at: string;
  note: string;
}

export async function catalogRows(): Promise<CatalogRow[]> {
  const db = await getDB();
  const [books, copies, shelves, libs] = await Promise.all([db.getAll('books'), db.getAll('copies'), db.getAll('shelves'), db.getAll('libraries')]);
  const bookMap = new Map(books.map((b) => [b.id, b] as [string, Book]));
  const shelfMap = new Map(shelves.map((s) => [s.id, s] as [string, Shelf]));
  const libMap = new Map(libs.map((l) => [l.id, l] as [string, Library]));
  const counts = new Map<string, number>();
  for (const c of copies) counts.set(c.bookId, (counts.get(c.bookId) ?? 0) + 1);
  const rows: CatalogRow[] = copies.map((c: Copy) => {
    const b = bookMap.get(c.bookId);
    const s = shelfMap.get(c.shelfId);
    const l = s ? libMap.get(s.libraryId) : undefined;
    return {
      copy_id: c.id,
      book_id: c.bookId,
      title: b?.title ?? '',
      subtitle: b?.subtitle ?? '',
      authors: (b?.authors ?? []).join('; '),
      isbn13: b?.isbn13 ?? '',
      isbn10: b?.isbn10 ?? '',
      publisher: b?.publisher ?? '',
      year: b?.year ?? '',
      language: b?.language ?? '',
      library: l?.name ?? '',
      shelf: s?.name ?? '',
      position: c.position !== undefined ? String(c.position + 1) : '',
      copies_of_this_book: counts.get(c.bookId) ?? 1,
      source: b?.source ?? '',
      added_at: c.addedAt,
      note: c.note ?? '',
    };
  });
  // books without any copy are exported too (catalogue entries without location)
  for (const b of books) {
    if (counts.has(b.id)) continue;
    rows.push({
      copy_id: '', book_id: b.id, title: b.title, subtitle: b.subtitle ?? '', authors: b.authors.join('; '),
      isbn13: b.isbn13 ?? '', isbn10: b.isbn10 ?? '', publisher: b.publisher ?? '', year: b.year ?? '', language: b.language ?? '',
      library: '', shelf: '', position: '', copies_of_this_book: 0, source: b.source, added_at: b.createdAt, note: '',
    });
  }
  rows.sort((a, b) => a.library.localeCompare(b.library, 'cs') || a.shelf.localeCompare(b.shelf, 'cs') || (Number(a.position) || 1e9) - (Number(b.position) || 1e9));
  return rows;
}

export async function exportCSV(): Promise<string> {
  const rows = await catalogRows();
  const header: (keyof CatalogRow)[] = ['title', 'subtitle', 'authors', 'isbn13', 'isbn10', 'publisher', 'year', 'language', 'library', 'shelf', 'position', 'copies_of_this_book', 'source', 'added_at', 'note', 'book_id', 'copy_id'];
  const lines = [header.join(',')];
  for (const r of rows) lines.push(header.map((h) => csvCell(r[h])).join(','));
  // BOM so that Excel opens UTF-8 (Czech diacritics) correctly
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

export async function exportCatalogJSON(): Promise<string> {
  const db = await getDB();
  const data = {
    format: 'shelfsnap-catalog',
    version: 1,
    exportedAt: new Date().toISOString(),
    libraries: await db.getAll('libraries'),
    shelves: await db.getAll('shelves'),
    books: await db.getAll('books'),
    copies: await db.getAll('copies'),
    prices: await db.getAll('prices'),
  };
  return JSON.stringify(data, null, 2);
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return `data:${blob.type || 'image/jpeg'};base64,${btoa(bin)}`;
}

function dataUrlToBlob(url: string): Blob {
  const [head, b64] = url.split(',', 2);
  const mime = /data:([^;]+)/.exec(head)?.[1] ?? 'application/octet-stream';
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

/** Full backup of all stores. Photos are included as data URLs when includePhotos is set. */
export async function createBackup(includePhotos = true): Promise<string> {
  const db = await getDB();
  const stores: Record<string, unknown[]> = {};
  for (const s of STORES) {
    if (s === 'metaCache' || s === 'usage') continue; // caches, not user data
    const all = (await db.getAll(s as StoreName)) as unknown[];
    if (s === 'photos') {
      stores[s] = includePhotos
        ? await Promise.all((all as { blob: Blob }[]).map(async (p) => ({ ...p, blob: await blobToDataUrl(p.blob) })))
        : [];
      continue;
    }
    if (s === 'settings') {
      // never put API keys into a backup file
      stores[s] = (all as { key: string }[]).filter((e) => !/key|token|secret/i.test(e.key));
      continue;
    }
    stores[s] = all;
  }
  return JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, createdAt: new Date().toISOString(), includePhotos, stores });
}

export interface RestoreReport {
  counts: Record<string, number>;
}

/** Restore a backup. mode "replace" clears user data first, "merge" adds/overwrites by id. */
export async function restoreBackup(json: string, mode: 'replace' | 'merge' = 'merge'): Promise<RestoreReport> {
  const data = JSON.parse(json);
  if (data?.format !== BACKUP_FORMAT) throw new Error('Soubor není záloha ShelfSnap.');
  if (data.version > BACKUP_VERSION) throw new Error('Záloha je z novější verze aplikace.');
  const db = await getDB();
  const counts: Record<string, number> = {};
  const userStores = STORES.filter((s) => s !== 'metaCache' && s !== 'usage');
  const tx = db.transaction(userStores as unknown as StoreName[], 'readwrite');
  if (mode === 'replace') {
    for (const s of userStores) {
      if (s === 'settings') continue;
      await tx.objectStore(s).clear();
    }
  }
  for (const s of userStores) {
    const items = (data.stores?.[s] ?? []) as Record<string, unknown>[];
    counts[s] = 0;
    for (const it of items) {
      const v = s === 'photos' && typeof it.blob === 'string' ? { ...it, blob: dataUrlToBlob(it.blob as string) } : it;
      await tx.objectStore(s).put(v as never);
      counts[s]++;
    }
  }
  await tx.done;
  return { counts };
}
