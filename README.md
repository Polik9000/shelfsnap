# ShelfSnap – domácí knihovna z fotek polic

Vyfoťte polici s knihami. Aplikace najde jednotlivé hřbety, přečte názvy a autory, porovná je
s katalogem a uloží knihy do vašeho katalogu i s polohou v knihovně (knihovna › police › pořadí
zleva). Hledanou knihu pak ukáže přímo na původní fotce.

- **Fotky neopouštějí zařízení.** OCR (PaddleOCR PP-OCRv5) běží v prohlížeči přes WebAssembly.
- **Žádná placená AI API, žádný server.** Statická PWA, hostování zdarma, funguje offline.
- **Online dohledání je volitelné.** Odesílá jen přečtený text, nikdy fotku. Google Books má
  tvrdý strop 900 dotazů/den (90 % kvóty).

## Výsledky v kostce

Detailní čísla jsou v [docs/BENCHMARK_RESULTS.md](docs/BENCHMARK_RESULTS.md), metodika
v [docs/BENCHMARK.md](docs/BENCHMARK.md).

| | |
|---|---|
| Nejlepší OCR (ideální ořez hřbetu, 1 354 knih z katalogu) | PaddleOCR v5 latin: **75,9 %** správně identifikováno, 0 % chybně (88,9 % u čitelných hřbetů); Tesseract 5: 52,5 % |
| Celá fotka, Python (36 fotek, 1 707 knih) | 80,4 % hřbetů nalezeno; **69,9 %** knih z katalogu správně, **0,4 % chybně**, 29,7 % k ručnímu doplnění |
| Celá fotka, **skutečná aplikace v prohlížeči** (WASM, 1 vlákno) | 80,7 % hřbetů nalezeno; **70,5 %** správně, **0,2 % chybně**; průměrně 9,0 s na fotku (90 % fotek do 11,9 s) |
| Reálné fotky (8 fotek CC, většinou celé místnosti) | aplikace: 17 z 50 čitelných titulů identifikováno, 0 jistých shod mimo referenci (reference zatím neověřená člověkem) |
| Online dohledání (58–60 hřbětů z testovací sady, odesílá se jen text) | Google Books: 26 jistých shod, všechny správně (u knih mimo katalog 11 z 20); Open Library: 17 správně, 2× španělské vydání správného díla |
| Externí požadavky při rozpoznání | **0** (ověřuje E2E test) |

Testovací data jsou hlavně syntetická. Než budete výsledky brát jako slib, přečtěte si
[docs/OMEZENI.md](docs/OMEZENI.md).

## Funkce

- knihovny a pojmenované police (řazení, přejmenování, mazání),
- focení (`capture`) nebo nahrání fotky, rozpoznání v zařízení s průběhem,
- rozpoznané hřbety barevně na fotce (vysoká jistota / ověřte / nejisté / potvrzeno),
  potvrzení jedním tlačítkem („Potvrdit jisté“), oprava (kandidáti, hledání v katalogu
  i online, ruční zadání), odmítnutí,
- hledání podle názvu, autora, ISBN, nakladatele a roku, s tolerancí překlepů i chybějící diakritiky,
- detail knihy s obálkou a metadaty, umístění všech exemplářů a **zvýraznění knihy na původní fotce**,
- více exemplářů stejné knihy, přesun mezi policemi, poznámky k exempláři,
- export CSV (UTF-8 s BOM pro Excel) a JSON, záloha s fotkami nebo bez nich, obnova
  (sloučit/nahradit). API klíče se do záloh nikdy neukládají,
- zdroje metadat v pořadí: můj katalog → databáze ČtuApp (adaptér připraven) → Google Books →
  Open Library → ruční doplnění, s mezipamětí a limity dotazů,
- orientační ceny (beta, ve výchozím stavu vypnuto): e-kniha z Google Books, nové a použité
  ceny se zdrojem a datem, odhad použitého výtisku jako medián vlastních záznamů.

## Spuštění

Potřebujete Node.js 20+ (testováno s 22).

```bash
cd app
npm ci                 # závislosti
npm run dev            # vývojový server: http://localhost:5173 (z mobilu v síti: vite --host)
npm test               # unit testy (Vitest)
npm run build          # produkční build do app/dist (ověří i kontrolní součty modelů)
npm run preview        # náhled buildu na http://localhost:4173
```

Modely OCR jsou v repozitáři (`app/public/models`, ≈ 12,7 MB, SHA-256 v `SHA256SUMS`).
Kdyby chyběly, stáhne je `npm run models`.

**Na telefonu:** service worker (offline režim, instalace na plochu) funguje jen přes HTTPS
nebo na `localhost`. Nejjednodušší je nasadit build (statické soubory z `app/dist`) na
Cloudflare Pages / Netlify (zdarma), případně GitHub Pages přes ruční workflow
`.github/workflows/deploy-pages.yml` (pro soukromý repozitář vyžaduje placený plán GitHubu).
Focení přes `<input capture>` funguje i bez HTTPS.

**První použití:** Knihovny → vytvořit knihovnu → přidat polici → „Vyfotit polici“ → zkontrolovat
→ „Potvrdit jisté“ → zbytek opravit nebo doplnit. Bez místního katalogu se na začátku nic
nespáruje. Buď zapněte v Nastavení online dohledání, nebo naimportujte svůj katalog
(Nastavení → Obnovit ze zálohy, formát JSON viz `app/src/db/exportImport.ts`).

## Testy

| Co | Příkaz |
|---|---|
| Unit testy aplikace (238): porovnávač vč. shody s Pythonem na 192 případech, geometrie, post-processing OCR, segmentace, DB, hledání, export/záloha, kvóty, adaptéry, ceny | `cd app && npm test` |
| E2E v Chromiu: knihovna → police → nahrání fotky → rozpoznání v prohlížeči → potvrzení → oprava → hledání → zvýraznění na fotce → další exemplář → přesun → export → záloha; selže, pokud stránka kontaktuje cizí server | `cd app && npm run build && node e2e/run-e2e.mjs` |
| Benchmark skutečné aplikace v prohlížeči | `node e2e/bench-browser.mjs --split test` a `python research/bench/eval_browser.py --split test` |
| Python výzkum (unit testy) | `python -m pytest research/tests` |

CI (`.github/workflows/ci.yml`) spouští typovou kontrolu, unit testy, build, E2E, krátký benchmark
v prohlížeči a ověří, že TypeScriptový porovnávač dává stejné výsledky jako referenční Python.

## Struktura

```
app/                 PWA (Preact + Vite + TypeScript)
  src/pipeline/      OCR v prohlížeči: PaddleOCR det/rec (onnxruntime-web), segmentace hřbetů, Web Worker
  src/match/         tolerantní párování OCR textu s katalogem
  src/db/            IndexedDB: knihovny, police, fotky, detekce, knihy, exempláře, ceny; hledání; export/záloha
  src/sources/       Google Books, Open Library, ČtuApp + limity dotazů a mezipaměť
  src/services/      rozpoznání fotky, online dohledání, nastavení, ceny
  src/ui/            obrazovky
  e2e/               Playwright E2E a benchmark v prohlížeči
  public/models/     modely PaddleOCR (Apache-2.0)
research/            Python: generátor dat, benchmark (OpenCV, Tesseract, PaddleOCR), výsledky
dataset/             syntetické police s referencí, reálné CC fotky s přepisem titulů, testovací katalog
docs/                benchmark, integrace ČtuApp, náklady, omezení, snímky obrazovky
```

## Dokumentace

- [docs/BENCHMARK.md](docs/BENCHMARK.md): metodika, porovnání přístupů, zdůvodnění volby technologie
- [docs/BENCHMARK_RESULTS.md](docs/BENCHMARK_RESULTS.md): všechny tabulky (generované)
- [docs/CTUAPP_INTEGRACE.md](docs/CTUAPP_INTEGRACE.md): co umí databáze ČtuApp a **co přesně zpřístupnit**
- [docs/NAKLADY_ZAVISLOSTI.md](docs/NAKLADY_ZAVISLOSTI.md): náklady, kvóty, licence a závislosti
- [docs/OMEZENI.md](docs/OMEZENI.md): známá omezení a další kroky
- [dataset/README.md](dataset/README.md): testovací data a jejich licence

## Soukromí a bezpečnost

- Fotky, katalog a nastavení jsou jen v IndexedDB prohlížeče. Žádný backend.
- OCR a párování proti místnímu katalogu nevytvářejí žádný síťový požadavek.
- Online dohledání je vypnuté, dokud ho uživatel nezapne a neodsouhlasí. Odesílá jen slova
  z hřbetu (např. „babička božena němcová“).
- API klíče: v repozitáři ani ve frontendu nejsou. Vlastní klíč Google Books si může uživatel
  vložit v Nastavení (uloží se jen v zařízení a nejde do zálohy). Repozitářový secret
  `GOOGLE_BOOKS_API` používá jen ručně spouštěný workflow s limitem 100 dotazů na běh.

Licence: MIT (kód). Modely PaddleOCR Apache-2.0. Testovací fotky mají vlastní licence,
viz `dataset/real/ATTRIBUTION.md`.
