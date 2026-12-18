import type { Book, CandidateRef, SourceId } from '../db/types';
import { cached } from './cache';
import { CTUAPP_DEFAULT, GOOGLE_BOOKS_DEFAULT, OPEN_LIBRARY_DEFAULT, QuotaGuard } from './quota';

export interface SearchOptions {
  signal?: AbortSignal;
}

export interface MetadataSource {
  id: SourceId;
  label: string;
  /** free-text search (title / author words) */
  search(query: string, opts?: SearchOptions): Promise<CandidateRef[]>;
  /** exact ISBN lookup */
  byIsbn?(isbn: string, opts?: SearchOptions): Promise<CandidateRef[]>;
  /** number of real network requests made (cache hits are not counted) */
  requests: number;
}

type FetchFn = typeof fetch;

function isbnFrom(ids: { type?: string; identifier?: string }[] | undefined, type: string) {
  return ids?.find((i) => i.type === type)?.identifier;
}

// ------------------------------------------------------------ Google Books

export interface GoogleBooksConfig {
  /** optional API key – stored only in this browser, never in the repository */
  apiKey?: string;
  perDay?: number;
  country?: string;
  fetchFn?: FetchFn;
}

export interface GoogleSaleInfo {
  country?: string;
  saleability?: string;
  isEbook?: boolean;
  listPrice?: { amount: number; currencyCode: string };
  retailPrice?: { amount: number; currencyCode: string };
  buyLink?: string;
}

export class GoogleBooksSource implements MetadataSource {
  id: SourceId = 'googlebooks';
  label = 'Google Books';
  requests = 0;
  guard: QuotaGuard;
  constructor(private cfg: GoogleBooksConfig = {}) {
    this.guard = new QuotaGuard({ ...GOOGLE_BOOKS_DEFAULT, perDay: Math.min(cfg.perDay ?? GOOGLE_BOOKS_DEFAULT.perDay, GOOGLE_BOOKS_DEFAULT.perDay) });
  }

  private async query(q: string, opts?: SearchOptions): Promise<{ items?: GBItem[] }> {
    const params = new URLSearchParams({
      q,
      maxResults: '10',
      printType: 'books',
      fields: 'items(id,volumeInfo(title,subtitle,authors,publisher,publishedDate,industryIdentifiers,imageLinks/thumbnail,language,pageCount,description,categories,canonicalVolumeLink),saleInfo)',
    });
    if (this.cfg.country) params.set('country', this.cfg.country);
    if (this.cfg.apiKey) params.set('key', this.cfg.apiKey);
    const cacheKey = `gb:${this.cfg.country ?? ''}:${q}`;
    const { value } = await cached(cacheKey, async () => {
      await this.guard.acquire(); // counts the request before it is sent
      this.requests++;
      const res = await (this.cfg.fetchFn ?? fetch)(`https://www.googleapis.com/books/v1/volumes?${params}`, { signal: opts?.signal });
      if (res.status === 429) throw new Error('Google Books: kvóta vyčerpána (HTTP 429).');
      if (!res.ok) throw new Error(`Google Books: HTTP ${res.status}`);
      return (await res.json()) as { items?: GBItem[] };
    });
    return value;
  }

  async search(query: string, opts?: SearchOptions) {
    const data = await this.query(query, opts);
    return (data.items ?? []).map(gbToCandidate);
  }

  async byIsbn(isbn: string, opts?: SearchOptions) {
    const data = await this.query(`isbn:${isbn.replace(/[^0-9Xx]/g, '')}`, opts);
    return (data.items ?? []).map(gbToCandidate);
  }

  /** Sale information (e-book price in Google Play Books) for one volume; counts against the quota. */
  async saleInfo(volumeId: string, opts?: SearchOptions): Promise<GoogleSaleInfo | undefined> {
    const params = new URLSearchParams({ fields: 'saleInfo', country: this.cfg.country ?? 'CZ' });
    if (this.cfg.apiKey) params.set('key', this.cfg.apiKey);
    const { value } = await cached(`gbsale:${volumeId}:${params.get('country')}`, async () => {
      await this.guard.acquire();
      this.requests++;
      const res = await (this.cfg.fetchFn ?? fetch)(`https://www.googleapis.com/books/v1/volumes/${encodeURIComponent(volumeId)}?${params}`, { signal: opts?.signal });
      if (!res.ok) throw new Error(`Google Books: HTTP ${res.status}`);
      return (await res.json()) as { saleInfo?: GoogleSaleInfo };
    }, 7 * 24 * 3600 * 1000);
    return value.saleInfo;
  }
}

interface GBItem {
  id: string;
  volumeInfo: {
    title?: string;
    subtitle?: string;
    authors?: string[];
    publisher?: string;
    publishedDate?: string;
    industryIdentifiers?: { type: string; identifier: string }[];
    imageLinks?: { thumbnail?: string };
    language?: string;
    pageCount?: number;
    description?: string;
    categories?: string[];
    canonicalVolumeLink?: string;
  };
  saleInfo?: GoogleSaleInfo;
}

function gbToCandidate(it: GBItem): CandidateRef {
  const v = it.volumeInfo ?? {};
  const isbn13 = isbnFrom(v.industryIdentifiers, 'ISBN_13');
  const record: Partial<Book> = {
    title: v.title ?? '',
    subtitle: v.subtitle,
    authors: v.authors ?? [],
    publisher: v.publisher,
    year: v.publishedDate?.slice(0, 4),
    isbn13,
    isbn10: isbnFrom(v.industryIdentifiers, 'ISBN_10'),
    language: v.language,
    pages: v.pageCount,
    description: v.description,
    categories: v.categories,
    coverUrl: v.imageLinks?.thumbnail?.replace(/^http:/, 'https:'),
    source: 'googlebooks',
    sourceId: it.id,
    sourceUrl: v.canonicalVolumeLink,
    fetchedAt: new Date().toISOString(),
  };
  return {
    source: 'googlebooks',
    sourceId: it.id,
    title: record.title!,
    authors: record.authors!,
    isbn13,
    publisher: record.publisher,
    year: record.year,
    coverUrl: record.coverUrl,
    score: 0,
    record,
    ...(it.saleInfo ? { saleInfo: it.saleInfo } : {}),
  } as CandidateRef;
}

// ------------------------------------------------------------ Open Library

export class OpenLibrarySource implements MetadataSource {
  id: SourceId = 'openlibrary';
  label = 'Open Library';
  requests = 0;
  guard = new QuotaGuard(OPEN_LIBRARY_DEFAULT);
  constructor(private fetchFn?: FetchFn) {}

  private async get<T>(url: string, opts?: SearchOptions): Promise<T> {
    const { value } = await cached(`ol:${url}`, async () => {
      await this.guard.acquire();
      this.requests++;
      const res = await (this.fetchFn ?? fetch)(url, { signal: opts?.signal });
      if (!res.ok) throw new Error(`Open Library: HTTP ${res.status}`);
      return (await res.json()) as T;
    });
    return value;
  }

  async search(query: string, opts?: SearchOptions) {
    const params = new URLSearchParams({
      q: query,
      limit: '10',
      fields: 'key,title,subtitle,author_name,first_publish_year,isbn,publisher,language,cover_i,number_of_pages_median',
    });
    const data = await this.get<{ docs?: OLDoc[] }>(`https://openlibrary.org/search.json?${params}`, opts);
    return (data.docs ?? []).map(olToCandidate);
  }

  async byIsbn(isbn: string, opts?: SearchOptions) {
    const params = new URLSearchParams({
      isbn: isbn.replace(/[^0-9Xx]/g, ''),
      limit: '5',
      fields: 'key,title,subtitle,author_name,first_publish_year,isbn,publisher,language,cover_i,number_of_pages_median',
    });
    const data = await this.get<{ docs?: OLDoc[] }>(`https://openlibrary.org/search.json?${params}`, opts);
    return (data.docs ?? []).map(olToCandidate);
  }
}

interface OLDoc {
  key: string;
  title?: string;
  subtitle?: string;
  author_name?: string[];
  first_publish_year?: number;
  isbn?: string[];
  publisher?: string[];
  language?: string[];
  cover_i?: number;
  number_of_pages_median?: number;
}

function olToCandidate(d: OLDoc): CandidateRef {
  const isbn13 = d.isbn?.find((i) => i.length === 13);
  const record: Partial<Book> = {
    title: d.title ?? '',
    subtitle: d.subtitle,
    authors: d.author_name ?? [],
    year: d.first_publish_year ? String(d.first_publish_year) : undefined,
    isbn13,
    isbn10: d.isbn?.find((i) => i.length === 10),
    publisher: d.publisher?.[0],
    language: d.language?.[0],
    pages: d.number_of_pages_median,
    coverUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : undefined,
    source: 'openlibrary',
    sourceId: d.key,
    sourceUrl: `https://openlibrary.org${d.key}`,
    fetchedAt: new Date().toISOString(),
  };
  return {
    source: 'openlibrary', sourceId: d.key, title: record.title!, authors: record.authors!, isbn13,
    publisher: record.publisher, year: record.year, coverUrl: record.coverUrl, score: 0, record,
  };
}

// ----------------------------------------------------------------- ČtuApp

export interface CtuAppConfig {
  /** e.g. https://cvm.vzdyonline.cz/api */
  baseUrl: string;
  /**
   * "public-catalog": proposed read-only endpoint GET {base}/catalog/search?q=… without auth
   * "books-search":   existing endpoint GET {base}/books/search?query=… (requires a Bearer token)
   */
  mode: 'public-catalog' | 'books-search';
  /** read-only service token (kept only in this browser); never a token from someone else's account */
  token?: string;
  fetchFn?: FetchFn;
}

interface CtuBookDto {
  id: number;
  ean?: string | null;
  title: string;
  description?: string | null;
  imageUrl?: string | null;
  publisher?: string | null;
  series?: string | null;
  authors?: { id: number; name: string }[];
}

export class CtuAppSource implements MetadataSource {
  id: SourceId = 'ctuapp';
  label = 'Databáze ČtuApp';
  requests = 0;
  guard = new QuotaGuard(CTUAPP_DEFAULT);
  constructor(private cfg: CtuAppConfig) {}

  async search(query: string, opts?: SearchOptions) {
    const base = this.cfg.baseUrl.replace(/\/+$/, '');
    // the existing endpoint rejects queries longer than 100 characters
    const q = query.slice(0, 100);
    const url = this.cfg.mode === 'public-catalog'
      ? `${base}/catalog/search?q=${encodeURIComponent(q)}`
      : `${base}/books/search?query=${encodeURIComponent(q)}`;
    const { value } = await cached(`ctu:${url}`, async () => {
      await this.guard.acquire();
      this.requests++;
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (this.cfg.token) headers.Authorization = `Bearer ${this.cfg.token}`;
      const res = await (this.cfg.fetchFn ?? fetch)(url, { headers, signal: opts?.signal });
      if (res.status === 401 || res.status === 403) throw new Error('ČtuApp: endpoint vyžaduje autorizaci (viz README – připojení databáze).');
      if (!res.ok) throw new Error(`ČtuApp: HTTP ${res.status}`);
      return (await res.json()) as CtuBookDto[];
    }, 7 * 24 * 3600 * 1000);
    return value.map((b) => this.toCandidate(b));
  }

  byIsbn(isbn: string, opts?: SearchOptions) {
    // the backend matches EAN exactly in the same search endpoint
    return this.search(isbn.replace(/[^0-9Xx]/g, ''), opts);
  }

  private toCandidate(b: CtuBookDto): CandidateRef {
    const base = this.cfg.baseUrl.replace(/\/+$/, '');
    const isbn13 = b.ean && /^97[89]\d{10}$/.test(b.ean) ? b.ean : undefined;
    const record: Partial<Book> = {
      title: b.title,
      authors: (b.authors ?? []).map((a) => a.name),
      isbn13,
      publisher: b.publisher ?? undefined,
      description: b.description ?? undefined,
      categories: b.series ? [b.series] : undefined,
      coverUrl: b.ean ? `${base}/books/cover/${encodeURIComponent(b.ean)}` : undefined,
      source: 'ctuapp',
      sourceId: String(b.id),
      fetchedAt: new Date().toISOString(),
    };
    return { source: 'ctuapp', sourceId: String(b.id), title: b.title, authors: record.authors!, isbn13, publisher: record.publisher, coverUrl: record.coverUrl, score: 0, record };
  }
}
