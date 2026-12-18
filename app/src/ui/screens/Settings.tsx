import { useEffect, useRef, useState } from 'preact/hooks';
import { createBackup, exportCatalogJSON, exportCSV, restoreBackup } from '../../db/exportImport';
import { clearCache } from '../../sources/cache';
import { GOOGLE_BOOKS_DEFAULT, QuotaGuard } from '../../sources/quota';
import { type AppSettings, loadSettingsWithSecrets, saveSettings } from '../../services/settings';
import { download } from '../../lib/image';
import { Section } from '../components/common';
import { invalidate, toast } from '../hooks';

const stamp = () => new Date().toISOString().slice(0, 10);

export function SettingsScreen() {
  const [s, setS] = useState<AppSettings | null>(null);
  const [gbUsed, setGbUsed] = useState<number | null>(null);
  const restoreRef = useRef<HTMLInputElement>(null);
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');
  useEffect(() => {
    loadSettingsWithSecrets().then(setS);
    new QuotaGuard(GOOGLE_BOOKS_DEFAULT).usedToday().then(setGbUsed);
  }, []);
  if (!s) return <p class="muted">Načítám…</p>;
  const save = async (patch: Partial<AppSettings>) => {
    const next = await saveSettings(patch);
    setS({ ...next });
    invalidate();
  };
  const bind = (k: keyof AppSettings) => ({
    value: String(s[k] ?? ''),
    onChange: (e: Event) => save({ [k]: (e.target as HTMLInputElement).value } as Partial<AppSettings>),
  });
  const check = (k: keyof AppSettings) => ({
    checked: Boolean(s[k]),
    onChange: (e: Event) => save({ [k]: (e.target as HTMLInputElement).checked } as Partial<AppSettings>),
  });

  return (
    <div>
      <Section title="Soukromí a online vyhledávání">
        <p>Fotky se zpracovávají <strong>pouze ve vašem zařízení</strong> (OCR běží v prohlížeči) a nikam se neodesílají.</p>
        <label class="check">
          <input type="checkbox" checked={s.onlineEnabled} onChange={async (e) => {
            const on = (e.target as HTMLInputElement).checked;
            if (on && !confirm('Pro dohledání nejasných knih se do zapnutých katalogů (níže) odešle jen přečtený text z hřbetu (např. „Babička Němcová“). Fotka se neodesílá nikdy. Souhlasíte?')) return;
            await save({ onlineEnabled: on, onlineConsentAt: on ? new Date().toISOString() : undefined });
          }} />
          Povolit online dohledání metadat (jen přečtený text, ne fotky)
        </label>
        <p class="muted small">Pořadí zdrojů: 1. můj katalog v zařízení → 2. databáze ČtuApp → 3. Google Books → 4. Open Library → 5. ruční doplnění. Výsledky se ukládají do mezipaměti, stejný dotaz se znovu neposílá.</p>
      </Section>

      <Section title="Zdroje metadat">
        <fieldset disabled={!s.onlineEnabled}>
          <legend>Databáze ČtuApp (knižní seznamka)</legend>
          <label class="check"><input type="checkbox" {...check('ctuEnabled')} /> Používat</label>
          <label>Adresa API<input {...bind('ctuBaseUrl')} placeholder="https://…/api" /></label>
          <label>Režim
            <select value={s.ctuMode} onChange={(e) => save({ ctuMode: (e.target as HTMLSelectElement).value as AppSettings['ctuMode'] })}>
              <option value="public-catalog">veřejný katalogový endpoint /catalog/search (navrženo, bez přihlášení)</option>
              <option value="books-search">stávající /books/search (vyžaduje servisní token)</option>
            </select>
          </label>
          <label>Servisní token (jen pro čtení, uložen pouze v tomto zařízení)<input type="password" {...bind('ctuToken')} autocomplete="off" /></label>
          <p class="muted small">Stávající endpoint vyžaduje přihlášení (JWT) a CORS povoluje jen ctuvemeste.cz. Postup připojení je v README (sekce „Připojení databáze ČtuApp“).</p>
        </fieldset>
        <fieldset disabled={!s.onlineEnabled}>
          <legend>Google Books</legend>
          <label class="check"><input type="checkbox" {...check('gbEnabled')} /> Používat</label>
          <label>Vlastní API klíč (volitelné, uložen jen v tomto zařízení, není součástí zálohy)<input type="password" {...bind('gbApiKey')} autocomplete="off" /></label>
          <label>Denní strop dotazů z tohoto zařízení (max. 900 = 90 % kvóty 1000/den)
            <input type="number" min={0} max={900} value={s.gbPerDay} onChange={(e) => save({ gbPerDay: Math.min(900, Math.max(0, Number((e.target as HTMLInputElement).value) || 0)) })} />
          </label>
          <p class="muted small">Dnes použito: {gbUsed ?? '…'} / {Math.min(s.gbPerDay, 900)} (počítá se před odesláním dotazu; nuluje se o půlnoci pacifického času). Minutový strop 90. Bez klíče sdílíte anonymní kvótu Googlu, která bývá vyčerpaná.</p>
        </fieldset>
        <fieldset disabled={!s.onlineEnabled}>
          <legend>Open Library</legend>
          <label class="check"><input type="checkbox" {...check('olEnabled')} /> Používat (zdarma, max. ~1 dotaz za sekundu)</label>
        </fieldset>
        <button onClick={async () => { await clearCache(); toast('Mezipaměť metadat vymazána'); }}>Vymazat mezipaměť metadat</button>
      </Section>

      <Section title="Doplňkové funkce">
        <label class="check"><input type="checkbox" {...check('pricesEnabled')} /> Zobrazovat orientační ceny (beta)</label>
      </Section>

      <Section title="Export a záloha">
        <div class="toolbar">
          <button onClick={async () => download(`shelfsnap-katalog-${stamp()}.csv`, await exportCSV(), 'text/csv;charset=utf-8')}>Export CSV</button>
          <button onClick={async () => download(`shelfsnap-katalog-${stamp()}.json`, await exportCatalogJSON(), 'application/json')}>Export JSON</button>
          <button onClick={async () => download(`shelfsnap-zaloha-${stamp()}.json`, await createBackup(true), 'application/json')}>Záloha s fotkami</button>
          <button onClick={async () => download(`shelfsnap-zaloha-bez-fotek-${stamp()}.json`, await createBackup(false), 'application/json')}>Záloha bez fotek</button>
        </div>
        <p class="muted small">Záloha neobsahuje API klíče ani tokeny.</p>
        <div class="toolbar">
          <select value={restoreMode} onChange={(e) => setRestoreMode((e.target as HTMLSelectElement).value as 'merge' | 'replace')} aria-label="Režim obnovy">
            <option value="merge">sloučit se současnými daty</option>
            <option value="replace">nahradit současná data</option>
          </select>
          <input ref={restoreRef} type="file" accept="application/json,.json" hidden data-testid="restore-input" onChange={async (e) => {
            const f = (e.target as HTMLInputElement).files?.[0];
            (e.target as HTMLInputElement).value = '';
            if (!f) return;
            if (restoreMode === 'replace' && !confirm('Nahradit všechna současná data obsahem zálohy?')) return;
            try {
              const rep = await restoreBackup(await f.text(), restoreMode);
              toast(`Obnoveno: ${rep.counts.books ?? 0} knih, ${rep.counts.copies ?? 0} exemplářů, ${rep.counts.photos ?? 0} fotek`);
              invalidate();
            } catch (err) {
              toast((err as Error).message, 'error');
            }
          }} />
          <button onClick={() => restoreRef.current?.click()}>Obnovit ze zálohy…</button>
        </div>
      </Section>

      <Section title="O aplikaci">
        <p class="small">ShelfSnap {__APP_VERSION__} · OCR: PaddleOCR PP-OCRv5 (Apache-2.0) přes onnxruntime-web · data jen v tomto prohlížeči (IndexedDB). Pravidelně zálohujte.</p>
      </Section>
    </div>
  );
}
