import type { Pt } from '../pipeline/geometry';

export type SourceId = 'local' | 'ctuapp' | 'googlebooks' | 'openlibrary' | 'manual';

export interface Library {
  id: string;
  name: string;
  createdAt: string;
}

export interface Shelf {
  id: string;
  libraryId: string;
  name: string;
  /** order of the shelf inside the library (for sorting) */
  order: number;
  note?: string;
  createdAt: string;
}

/** Bibliographic record (one edition / work). Copies point to it. */
export interface Book {
  id: string;
  title: string;
  subtitle?: string;
  authors: string[];
  isbn13?: string;
  isbn10?: string;
  publisher?: string;
  year?: string;
  language?: string;
  pages?: number;
  description?: string;
  coverUrl?: string;
  categories?: string[];
  source: SourceId;
  sourceId?: string;
  sourceUrl?: string;
  fetchedAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** A physical copy (exemplář) of a book standing on a shelf. */
export interface Copy {
  id: string;
  bookId: string;
  shelfId: string;
  /** order from the left inside the shelf photo / shelf */
  position?: number;
  photoId?: string;
  detectionId?: string;
  note?: string;
  condition?: string;
  addedAt: string;
  movedAt?: string;
  /** set when the copy was moved: the photo no longer shows its current location */
  movedFromShelfId?: string;
}

export interface Photo {
  id: string;
  shelfId: string;
  blob: Blob;
  width: number;
  height: number;
  takenAt: string;
  processedAt?: string;
  status: 'new' | 'processing' | 'done' | 'error';
  error?: string;
  stats?: { spines: number; ms: number; engine: string };
}

export type DetectionStatus = 'pending' | 'accepted' | 'rejected';

export interface CandidateRef {
  /** a Book id when the candidate is already in the local catalogue, otherwise undefined */
  bookId?: string;
  source: SourceId;
  sourceId?: string;
  title: string;
  authors: string[];
  isbn13?: string;
  publisher?: string;
  year?: string;
  coverUrl?: string;
  score: number;
  /** full record to store when accepted (for online sources) */
  record?: Partial<Book>;
}

export interface Detection {
  id: string;
  photoId: string;
  /** polygon in normalised image coordinates (0..1) */
  polygon: Pt[];
  orientation: 'vertical' | 'horizontal';
  row: number;
  position: number;
  ocrText: string;
  ocrConf: number;
  candidates: CandidateRef[];
  confidence: number;
  status: DetectionStatus;
  copyId?: string;
  lookedUpOnline?: boolean;
}

export interface Price {
  id: string;
  bookId: string;
  kind: 'new' | 'ebook' | 'used';
  amount: number;
  currency: string;
  source: string;
  url?: string;
  retrievedAt: string;
  note?: string;
}

export interface MetaCacheEntry {
  key: string;
  value: unknown;
  fetchedAt: number;
}

export interface UsageEntry {
  key: string; // `${source}:${day}`
  count: number;
}

export interface SettingEntry {
  key: string;
  value: unknown;
}
