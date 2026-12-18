import type { Book, Price } from '../db/types';
import { addPrice, pricesOfBook } from '../db/repo';
import { activeSources } from './settings';

/**
 * Indicative prices. Kept strictly separate from recognition so that it can
 * never block the core workflow. Every price has a source and a retrieval date.
 *  - e-book: Google Books saleInfo (Google Play Books, country CZ) when available
 *  - new / used: entered by the user (from a shop / second-hand marketplace);
 *    the used-copy estimate is the median of the user's own recent observations.
 */
export async function fetchEbookPrice(book: Book): Promise<Price | null> {
  const { gb } = await activeSources();
  if (!gb) throw new Error('Google Books je vypnuté nebo je vypnuté online vyhledávání.');
  let volumeId = book.source === 'googlebooks' ? book.sourceId : undefined;
  if (!volumeId && book.isbn13) volumeId = (await gb.byIsbn(book.isbn13))[0]?.sourceId;
  if (!volumeId) return null;
  const sale = await gb.saleInfo(volumeId);
  const p = sale?.retailPrice ?? sale?.listPrice;
  if (!sale || !p || !sale.isEbook) return null;
  return addPrice({
    bookId: book.id,
    kind: 'ebook',
    amount: p.amount,
    currency: p.currencyCode,
    source: 'Google Play Knihy (Google Books API)',
    url: sale.buyLink,
    retrievedAt: new Date().toISOString(),
  });
}

export interface PriceSummary {
  latest: Partial<Record<Price['kind'], Price>>;
  usedEstimate?: { median: number; currency: string; n: number; from: string; to: string };
}

export function summarize(prices: Price[], now = new Date()): PriceSummary {
  const latest: PriceSummary['latest'] = {};
  for (const p of prices) {
    const cur = latest[p.kind];
    if (!cur || p.retrievedAt > cur.retrievedAt) latest[p.kind] = p;
  }
  const yearAgo = new Date(now.getTime() - 365 * 24 * 3600 * 1000).toISOString();
  const used = prices.filter((p) => p.kind === 'used' && p.retrievedAt >= yearAgo);
  let usedEstimate: PriceSummary['usedEstimate'];
  if (used.length) {
    const cur = used[0].currency;
    const vals = used.filter((p) => p.currency === cur).map((p) => p.amount).sort((a, b) => a - b);
    const m = vals.length >> 1;
    const median = vals.length % 2 ? vals[m] : (vals[m - 1] + vals[m]) / 2;
    const dates = used.map((p) => p.retrievedAt).sort();
    usedEstimate = { median, currency: cur, n: vals.length, from: dates[0], to: dates[dates.length - 1] };
  }
  return { latest, usedEstimate };
}

export async function priceSummary(bookId: string) {
  const prices = await pricesOfBook(bookId);
  return { prices, summary: summarize(prices) };
}

export function searchLinks(book: Book) {
  const q = `"${book.title}" ${book.authors[0] ?? ''}`.trim();
  const g = (s: string) => `https://www.google.com/search?q=${encodeURIComponent(s)}`;
  return [
    { label: 'Použité výtisky (antikvariáty, bazary)', url: g(`${q} antikvariát OR bazar`) },
    { label: 'Nové vydání (knihkupectví)', url: g(`${q} kniha koupit`) },
    { label: 'E-kniha', url: g(`${q} e-kniha`) },
  ];
}
