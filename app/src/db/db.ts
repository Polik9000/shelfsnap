import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Book, Copy, Detection, Library, MetaCacheEntry, Photo, Price, SettingEntry, Shelf, UsageEntry } from './types';

export interface ShelfSnapDB extends DBSchema {
  libraries: { key: string; value: Library };
  shelves: { key: string; value: Shelf; indexes: { byLibrary: string } };
  books: { key: string; value: Book; indexes: { byIsbn: string } };
  copies: { key: string; value: Copy; indexes: { byBook: string; byShelf: string; byPhoto: string } };
  photos: { key: string; value: Photo; indexes: { byShelf: string } };
  detections: { key: string; value: Detection; indexes: { byPhoto: string } };
  prices: { key: string; value: Price; indexes: { byBook: string } };
  metaCache: { key: string; value: MetaCacheEntry };
  usage: { key: string; value: UsageEntry };
  settings: { key: string; value: SettingEntry };
}

export const DB_NAME = 'shelfsnap';
export const DB_VERSION = 1;
export const STORES = ['libraries', 'shelves', 'books', 'copies', 'photos', 'detections', 'prices', 'metaCache', 'usage', 'settings'] as const;
export type StoreName = (typeof STORES)[number];

let dbp: Promise<IDBPDatabase<ShelfSnapDB>> | null = null;

export function getDB(name = DB_NAME): Promise<IDBPDatabase<ShelfSnapDB>> {
  if (!dbp) {
    dbp = openDB<ShelfSnapDB>(name, DB_VERSION, {
      upgrade(db) {
        db.createObjectStore('libraries', { keyPath: 'id' });
        db.createObjectStore('shelves', { keyPath: 'id' }).createIndex('byLibrary', 'libraryId');
        db.createObjectStore('books', { keyPath: 'id' }).createIndex('byIsbn', 'isbn13');
        const copies = db.createObjectStore('copies', { keyPath: 'id' });
        copies.createIndex('byBook', 'bookId');
        copies.createIndex('byShelf', 'shelfId');
        copies.createIndex('byPhoto', 'photoId');
        db.createObjectStore('photos', { keyPath: 'id' }).createIndex('byShelf', 'shelfId');
        db.createObjectStore('detections', { keyPath: 'id' }).createIndex('byPhoto', 'photoId');
        db.createObjectStore('prices', { keyPath: 'id' }).createIndex('byBook', 'bookId');
        db.createObjectStore('metaCache', { keyPath: 'key' });
        db.createObjectStore('usage', { keyPath: 'key' });
        db.createObjectStore('settings', { keyPath: 'key' });
      },
    });
  }
  return dbp;
}

/** For tests: forget the cached connection. */
export async function resetDBConnection() {
  if (dbp) (await dbp).close();
  dbp = null;
}

export function uid(prefix = ''): string {
  const r = crypto.getRandomValues(new Uint8Array(10));
  return prefix + Array.from(r, (b) => b.toString(16).padStart(2, '0')).join('');
}

export const nowIso = () => new Date().toISOString();
