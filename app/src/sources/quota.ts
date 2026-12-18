import { getDB } from '../db/db';

export class QuotaExceededError extends Error {
  constructor(public source: string, public scope: 'day' | 'minute', public limit: number) {
    super(scope === 'day'
      ? `Denní limit dotazů pro ${source} (${limit}) je vyčerpán. Zkuste to zítra nebo použijte jiný zdroj.`
      : `Minutový limit dotazů pro ${source} (${limit}/min) je vyčerpán, chvíli počkejte.`);
    this.name = 'QuotaExceededError';
  }
}

export interface QuotaConfig {
  source: string;
  /** hard cap per day (counted on this device) */
  perDay: number;
  /** hard cap per rolling minute */
  perMinute: number;
  /** minimum delay between two requests in ms */
  minIntervalMs?: number;
  /** time zone in which the provider resets its daily quota */
  resetTimeZone?: string;
}

/** Day key (YYYY-MM-DD) in the provider's reset time zone. */
export function dayKey(date: Date, timeZone = 'UTC'): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

/**
 * Client-side hard limit for paid/limited APIs. Every request is counted
 * BEFORE it is sent, so a crash or a failed response can never cause more
 * requests than the limit. Counts are persisted in IndexedDB.
 */
export class QuotaGuard {
  private recent: number[] = [];
  private lastAt = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(public cfg: QuotaConfig, private now: () => number = () => Date.now()) {}

  private key(t = this.now()) {
    return `${this.cfg.source}:${dayKey(new Date(t), this.cfg.resetTimeZone)}`;
  }

  async usedToday(): Promise<number> {
    const e = await (await getDB()).get('usage', this.key());
    return e?.count ?? 0;
  }

  async remainingToday(): Promise<number> {
    return Math.max(0, this.cfg.perDay - (await this.usedToday()));
  }

  /** Reserve one request. Throws QuotaExceededError when a limit would be exceeded. */
  acquire(): Promise<void> {
    const run = this.chain.then(() => this._acquire());
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async _acquire() {
    const t = this.now();
    this.recent = this.recent.filter((x) => t - x < 60_000);
    if (this.recent.length >= this.cfg.perMinute) throw new QuotaExceededError(this.cfg.source, 'minute', this.cfg.perMinute);
    const db = await getDB();
    const key = this.key(t);
    const tx = db.transaction('usage', 'readwrite');
    const e = await tx.store.get(key);
    const count = e?.count ?? 0;
    if (count >= this.cfg.perDay) {
      await tx.done;
      throw new QuotaExceededError(this.cfg.source, 'day', this.cfg.perDay);
    }
    await tx.store.put({ key, count: count + 1 });
    await tx.done;
    const wait = (this.cfg.minIntervalMs ?? 0) - (t - this.lastAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastAt = this.now();
    this.recent.push(this.lastAt);
  }
}

/**
 * Google Books quota of the user's project is 1000 queries/day and 100/minute/user.
 * We stop at 900/day and 90/minute (10 % reserve), and the quota resets at
 * midnight Pacific Time.
 */
export const GOOGLE_BOOKS_DEFAULT: QuotaConfig = {
  source: 'Google Books',
  perDay: 900,
  perMinute: 90,
  minIntervalMs: 250,
  resetTimeZone: 'America/Los_Angeles',
};

/** Open Library asks clients to be gentle; we keep ~1 request per second. */
export const OPEN_LIBRARY_DEFAULT: QuotaConfig = {
  source: 'Open Library',
  perDay: 1000,
  perMinute: 50,
  minIntervalMs: 1100,
};

/** ČtuApp backend has a global limit of 100 requests/min per IP; stay well below. */
export const CTUAPP_DEFAULT: QuotaConfig = {
  source: 'ČtuApp',
  perDay: 2000,
  perMinute: 30,
  minIntervalMs: 300,
};
