import { getSetting, setSetting } from '../db/repo';
import { CtuAppSource, GoogleBooksSource, OpenLibrarySource, type MetadataSource } from '../sources/adapters';

export interface AppSettings {
  onlineEnabled: boolean;
  onlineConsentAt?: string;
  gbEnabled: boolean;
  gbApiKey: string;
  gbPerDay: number;
  olEnabled: boolean;
  ctuEnabled: boolean;
  ctuBaseUrl: string;
  ctuMode: 'public-catalog' | 'books-search';
  ctuToken: string;
  pricesEnabled: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  onlineEnabled: false,
  gbEnabled: true,
  gbApiKey: '',
  gbPerDay: 900,
  olEnabled: true,
  ctuEnabled: false,
  ctuBaseUrl: 'https://cvm.vzdyonline.cz/api',
  ctuMode: 'public-catalog',
  ctuToken: '',
  pricesEnabled: false,
};

export async function loadSettings(): Promise<AppSettings> {
  return { ...DEFAULT_SETTINGS, ...(await getSetting<Partial<AppSettings>>('app', {})) };
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const next = { ...(await loadSettings()), ...patch };
  // keep the sensitive values in separate keys so that backups can skip them
  const { gbApiKey, ctuToken, ...rest } = next;
  await setSetting('app', rest);
  await setSetting('secret.gbApiKey', gbApiKey);
  await setSetting('secret.ctuToken', ctuToken);
  sourcesCache = null;
  return next;
}

export async function loadSettingsWithSecrets(): Promise<AppSettings> {
  const s = await loadSettings();
  return { ...s, gbApiKey: await getSetting('secret.gbApiKey', ''), ctuToken: await getSetting('secret.ctuToken', '') };
}

let sourcesCache: { key: string; sources: MetadataSource[]; gb?: GoogleBooksSource } | null = null;

/** Metadata sources in the preferred order: ČtuApp → Google Books → Open Library. */
export async function activeSources(): Promise<{ sources: MetadataSource[]; gb?: GoogleBooksSource }> {
  const s = await loadSettingsWithSecrets();
  const key = JSON.stringify(s);
  if (sourcesCache && sourcesCache.key === key) return sourcesCache;
  const sources: MetadataSource[] = [];
  let gb: GoogleBooksSource | undefined;
  if (s.onlineEnabled) {
    if (s.ctuEnabled && s.ctuBaseUrl) sources.push(new CtuAppSource({ baseUrl: s.ctuBaseUrl, mode: s.ctuMode, token: s.ctuToken || undefined }));
    if (s.gbEnabled) {
      gb = new GoogleBooksSource({ apiKey: s.gbApiKey || undefined, perDay: s.gbPerDay, country: 'CZ' });
      sources.push(gb);
    }
    if (s.olEnabled) sources.push(new OpenLibrarySource());
  }
  sourcesCache = { key, sources, gb };
  return sourcesCache;
}
