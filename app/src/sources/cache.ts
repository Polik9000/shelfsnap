import { getDB } from '../db/db';

const DEFAULT_TTL = 30 * 24 * 3600 * 1000;

/** Read-through cache for metadata lookups (avoids repeated API requests). */
export async function cached<T>(key: string, fn: () => Promise<T>, ttlMs = DEFAULT_TTL): Promise<{ value: T; fromCache: boolean }> {
  const db = await getDB();
  const hit = await db.get('metaCache', key);
  if (hit && Date.now() - hit.fetchedAt < ttlMs) return { value: hit.value as T, fromCache: true };
  const value = await fn();
  await db.put('metaCache', { key, value, fetchedAt: Date.now() });
  return { value, fromCache: false };
}

export async function clearCache() {
  await (await getDB()).clear('metaCache');
}
