import { getDB, nowIso, uid } from './db';
import type { Book, CandidateRef, Copy, Detection, Library, Photo, Price, Shelf } from './types';
import { normalize, workKey } from '../match/matcher';

// ------------------------------------------------------------ libraries ---

export async function listLibraries(): Promise<Library[]> {
  const db = await getDB();
  return (await db.getAll('libraries')).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function createLibrary(name: string): Promise<Library> {
  const lib: Library = { id: uid('lib_'), name: name.trim() || 'Moje knihovna', createdAt: nowIso() };
  await (await getDB()).put('libraries', lib);
  return lib;
}

export async function renameLibrary(id: string, name: string) {
  const db = await getDB();
  const lib = await db.get('libraries', id);
  if (lib) await db.put('libraries', { ...lib, name: name.trim() || lib.name });
}

/** Delete a library with its shelves, photos and copies (books stay in the catalogue). */
export async function deleteLibrary(id: string) {
  const db = await getDB();
  for (const s of await db.getAllFromIndex('shelves', 'byLibrary', id)) await deleteShelf(s.id, true);
  await db.delete('libraries', id);
}

// -------------------------------------------------------------- shelves ---

export async function listShelves(libraryId?: string): Promise<Shelf[]> {
  const db = await getDB();
  const all = libraryId ? await db.getAllFromIndex('shelves', 'byLibrary', libraryId) : await db.getAll('shelves');
  return all.sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));
}

export async function createShelf(libraryId: string, name: string, note?: string): Promise<Shelf> {
  const existing = await listShelves(libraryId);
  const shelf: Shelf = {
    id: uid('sh_'),
    libraryId,
    name: name.trim() || `Police ${existing.length + 1}`,
    order: existing.length ? Math.max(...existing.map((s) => s.order)) + 1 : 1,
    note,
    createdAt: nowIso(),
  };
  await (await getDB()).put('shelves', shelf);
  return shelf;
}

export async function updateShelf(id: string, patch: Partial<Pick<Shelf, 'name' | 'note' | 'order'>>) {
  const db = await getDB();
  const s = await db.get('shelves', id);
  if (s) await db.put('shelves', { ...s, ...patch });
}

export async function deleteShelf(id: string, force = false) {
  const db = await getDB();
  const copies = await db.getAllFromIndex('copies', 'byShelf', id);
  if (copies.length && !force) throw new Error('Police není prázdná. Nejdřív knihy přesuňte nebo smažte.');
  const tx = db.transaction(['shelves', 'copies', 'photos', 'detections'], 'readwrite');
  for (const c of copies) await tx.objectStore('copies').delete(c.id);
  for (const p of await tx.objectStore('photos').index('byShelf').getAll(id)) {
    for (const d of await tx.objectStore('detections').index('byPhoto').getAll(p.id)) await tx.objectStore('detections').delete(d.id);
    await tx.objectStore('photos').delete(p.id);
  }
  await tx.objectStore('shelves').delete(id);
  await tx.done;
}

// --------------------------------------------------------------- photos ---

export async function addPhoto(shelfId: string, blob: Blob, width: number, height: number): Promise<Photo> {
  const p: Photo = { id: uid('ph_'), shelfId, blob, width, height, takenAt: nowIso(), status: 'new' };
  await (await getDB()).put('photos', p);
  return p;
}

export async function getPhoto(id: string) {
  return (await getDB()).get('photos', id);
}

export async function listPhotos(shelfId: string): Promise<Photo[]> {
  const db = await getDB();
  return (await db.getAllFromIndex('photos', 'byShelf', shelfId)).sort((a, b) => b.takenAt.localeCompare(a.takenAt));
}

export async function updatePhoto(id: string, patch: Partial<Photo>) {
  const db = await getDB();
  const p = await db.get('photos', id);
  if (p) await db.put('photos', { ...p, ...patch });
}

export async function deletePhoto(id: string) {
  const db = await getDB();
  const tx = db.transaction(['photos', 'detections', 'copies'], 'readwrite');
  for (const d of await tx.objectStore('detections').index('byPhoto').getAll(id)) await tx.objectStore('detections').delete(d.id);
  // copies keep existing; they just lose the photo reference
  for (const c of await tx.objectStore('copies').index('byPhoto').getAll(id)) {
    await tx.objectStore('copies').put({ ...c, photoId: undefined, detectionId: undefined });
  }
  await tx.objectStore('photos').delete(id);
  await tx.done;
}

// ----------------------------------------------------------- detections ---

export async function saveDetections(photoId: string, dets: Detection[]) {
  const db = await getDB();
  const tx = db.transaction('detections', 'readwrite');
  for (const old of await tx.store.index('byPhoto').getAll(photoId)) {
    if (old.status === 'pending') await tx.store.delete(old.id);
  }
  for (const d of dets) await tx.store.put(d);
  await tx.done;
}

export async function listDetections(photoId: string): Promise<Detection[]> {
  const db = await getDB();
  return (await db.getAllFromIndex('detections', 'byPhoto', photoId)).sort((a, b) => a.row - b.row || a.position - b.position);
}

export async function updateDetection(id: string, patch: Partial<Detection>) {
  const db = await getDB();
  const d = await db.get('detections', id);
  if (d) await db.put('detections', { ...d, ...patch });
}

export async function rejectDetection(id: string) {
  await updateDetection(id, { status: 'rejected' });
}

/** Accept a detection: store/merge the book record and create a copy on the photo's shelf. */
export async function acceptDetection(detId: string, cand: CandidateRef): Promise<Copy> {
  const db = await getDB();
  const det = await db.get('detections', detId);
  if (!det) throw new Error('Detekce nenalezena');
  const photo = await db.get('photos', det.photoId);
  if (!photo) throw new Error('Fotka nenalezena');
  const book = await upsertBookFromCandidate(cand);
  let copy: Copy | undefined;
  if (det.copyId) copy = await db.get('copies', det.copyId);
  if (copy) {
    copy = { ...copy, bookId: book.id };
  } else {
    copy = {
      id: uid('cp_'),
      bookId: book.id,
      shelfId: photo.shelfId,
      position: det.position,
      photoId: photo.id,
      detectionId: det.id,
      addedAt: nowIso(),
    };
  }
  await db.put('copies', copy);
  // the chosen book becomes the first candidate so the review list shows what was accepted
  const others = det.candidates.filter((c) => !(c.title === cand.title && c.source === cand.source && c.sourceId === cand.sourceId));
  await db.put('detections', { ...det, status: 'accepted', copyId: copy.id, candidates: [{ ...cand, bookId: book.id }, ...others].slice(0, 6) });
  return copy;
}

export async function upsertBookFromCandidate(cand: CandidateRef): Promise<Book> {
  const db = await getDB();
  if (cand.bookId) {
    const b = await db.get('books', cand.bookId);
    if (b) return b;
  }
  const all = await db.getAll('books');
  const isbn = cand.isbn13 ?? cand.record?.isbn13;
  let existing = isbn ? all.find((b) => b.isbn13 === isbn) : undefined;
  if (!existing) {
    const key = workKey(cand.title, cand.authors);
    existing = all.find((b) => workKey(b.title, b.authors) === key && (!isbn || !b.isbn13));
  }
  if (existing) {
    // enrich missing fields from the candidate
    const merged: Book = { ...existing };
    const rec = cand.record ?? {};
    for (const k of ['isbn13', 'isbn10', 'publisher', 'year', 'coverUrl', 'description', 'language', 'pages', 'subtitle'] as const) {
      if (merged[k] === undefined && rec[k] !== undefined) (merged as unknown as Record<string, unknown>)[k] = rec[k];
    }
    merged.updatedAt = nowIso();
    await db.put('books', merged);
    return merged;
  }
  const now = nowIso();
  const book: Book = {
    ...(cand.record ?? {}),
    id: uid('bk_'),
    title: cand.title,
    authors: cand.authors ?? [],
    isbn13: isbn,
    publisher: cand.publisher ?? cand.record?.publisher,
    year: cand.year ?? cand.record?.year,
    coverUrl: cand.coverUrl ?? cand.record?.coverUrl,
    source: cand.source,
    sourceId: cand.sourceId,
    createdAt: now,
    updatedAt: now,
  };
  await db.put('books', book);
  return book;
}

// ---------------------------------------------------------- books/copies ---

export async function listBooks(): Promise<Book[]> {
  return (await getDB()).getAll('books');
}

export async function getBook(id: string) {
  return (await getDB()).get('books', id);
}

export async function updateBook(id: string, patch: Partial<Book>) {
  const db = await getDB();
  const b = await db.get('books', id);
  if (b) await db.put('books', { ...b, ...patch, id, updatedAt: nowIso() });
}

export async function createManualBook(data: Partial<Book> & { title: string }): Promise<Book> {
  const now = nowIso();
  const b: Book = { authors: [], ...data, id: uid('bk_'), source: data.source ?? 'manual', createdAt: now, updatedAt: now };
  await (await getDB()).put('books', b);
  return b;
}

export async function deleteBook(id: string) {
  const db = await getDB();
  const copies = await db.getAllFromIndex('copies', 'byBook', id);
  const tx = db.transaction(['books', 'copies', 'prices'], 'readwrite');
  for (const c of copies) await tx.objectStore('copies').delete(c.id);
  for (const p of await tx.objectStore('prices').index('byBook').getAll(id)) await tx.objectStore('prices').delete(p.id);
  await tx.objectStore('books').delete(id);
  await tx.done;
}

export async function listCopies(): Promise<Copy[]> {
  return (await getDB()).getAll('copies');
}

export async function copiesOfBook(bookId: string): Promise<Copy[]> {
  return (await getDB()).getAllFromIndex('copies', 'byBook', bookId);
}

export async function copiesOnShelf(shelfId: string): Promise<Copy[]> {
  const list = await (await getDB()).getAllFromIndex('copies', 'byShelf', shelfId);
  return list.sort((a, b) => (a.position ?? 1e9) - (b.position ?? 1e9) || a.addedAt.localeCompare(b.addedAt));
}

export async function addCopy(bookId: string, shelfId: string, note?: string): Promise<Copy> {
  const c: Copy = { id: uid('cp_'), bookId, shelfId, note, addedAt: nowIso() };
  await (await getDB()).put('copies', c);
  return c;
}

export async function updateCopy(id: string, patch: Partial<Copy>) {
  const db = await getDB();
  const c = await db.get('copies', id);
  if (c) await db.put('copies', { ...c, ...patch, id });
}

/** Move a copy to another shelf. The original photo no longer shows its location. */
export async function moveCopy(id: string, shelfId: string) {
  const db = await getDB();
  const c = await db.get('copies', id);
  if (!c || c.shelfId === shelfId) return;
  await db.put('copies', { ...c, movedFromShelfId: c.shelfId, shelfId, movedAt: nowIso(), position: undefined });
}

export async function deleteCopy(id: string) {
  const db = await getDB();
  const c = await db.get('copies', id);
  if (!c) return;
  await db.delete('copies', id);
  if (c.detectionId) {
    const d = await db.get('detections', c.detectionId);
    if (d) await db.put('detections', { ...d, status: 'pending', copyId: undefined });
  }
}

// --------------------------------------------------------------- prices ---

export async function addPrice(p: Omit<Price, 'id'>): Promise<Price> {
  const price: Price = { ...p, id: uid('pr_') };
  await (await getDB()).put('prices', price);
  return price;
}

export async function pricesOfBook(bookId: string): Promise<Price[]> {
  return (await (await getDB()).getAllFromIndex('prices', 'byBook', bookId)).sort((a, b) => b.retrievedAt.localeCompare(a.retrievedAt));
}

export async function deletePrice(id: string) {
  await (await getDB()).delete('prices', id);
}

// ------------------------------------------------------------- settings ---

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const e = await (await getDB()).get('settings', key);
  return e ? (e.value as T) : fallback;
}

export async function setSetting(key: string, value: unknown) {
  await (await getDB()).put('settings', { key, value });
}

export function bookSearchText(b: Book): string {
  return normalize([b.title, b.subtitle, ...(b.authors ?? []), b.isbn13, b.isbn10, b.publisher, b.year, ...(b.categories ?? [])].filter(Boolean).join(' '));
}
