# Náklady a závislosti

## Provozní náklady

| Položka | Cena | Poznámka |
|---|---|---|
| Rozpoznávání (OCR) | **0 Kč** | Běží v prohlížeči uživatele (onnxruntime-web, WebAssembly). Žádné AI API, žádný server. |
| Hosting aplikace | **0 Kč** | Statický web (≈ 30 MB včetně modelů, gzip ≈ 15 MB). Zdarma na Cloudflare Pages, Netlify nebo GitHub Pages (veřejný repozitář; pro soukromý repozitář vyžaduje Pages placený plán GitHubu). |
| Úložiště dat | **0 Kč** | IndexedDB v zařízení uživatele. Zálohu (JSON) si uživatel ukládá sám. |
| Google Books API | **0 Kč** | API nemá placenou úroveň. Kvóta projektu je 1 000 dotazů/den a 100/min/uživatele. Aplikace se zastaví na 900/den a 90/min (rezerva 10 %) a dotaz započítá ještě před odesláním. Po vyčerpání kvóty vrací Google HTTP 429, nic se neúčtuje. |
| Open Library | **0 Kč** | Bez klíče. Aplikace drží ~1 dotaz/s a max. 1 000/den. |
| Databáze ČtuApp | 0 Kč navíc | Po doplnění katalogového endpointu jde jen o malé dotazy (limit 30/min). Viz [CTUAPP_INTEGRACE.md](CTUAPP_INTEGRACE.md). |
| GitHub Actions | 0 Kč v rámci free minut | CI ≈ 5–8 min na push. Test Google Books se spouští jen ručně, max. 100 dotazů na běh. Během vývoje proběhly 2 běhy po 60 dotazech, tj. 120 z 1 000 dotazů za den. |

Data, která aplikace stahuje: při prvním spuštění modely OCR (≈ 12,7 MB) a runtime WASM
(≈ 14,8 MB, gzip ≈ 3,8 MB). Pak je ukládá service worker a funguje offline. Do internetu
odcházejí jen dotazy na metadata (slova z hřbetu) a jen po zapnutí v Nastavení.

## Závislosti aplikace (`app/`)

| Balíček | Verze | Licence | Účel |
|---|---|---|---|
| preact | 10.x | MIT | UI (≈ 4 kB) |
| idb | 8.x | ISC | IndexedDB |
| onnxruntime-web | 1.31 | MIT | běh modelů PaddleOCR ve WASM |
| PaddleOCR PP-OCRv5 mobile det + Latin rec (ONNX, RapidOCR) | v3.10 | Apache-2.0 | detekce a čtení textu (`app/public/models`, SHA-256 v `SHA256SUMS`) |
| vite, @preact/preset-vite, typescript | dev | MIT / Apache-2.0 | build |
| vitest, fake-indexeddb, jsdom | dev | MIT / Apache-2.0 | testy |
| playwright (jen CI/testy, neinstaluje se do aplikace) | 1.x | Apache-2.0 | E2E a benchmark v Chromiu |

## Závislosti výzkumu a benchmarku (`research/`)

Python 3.12+: numpy, opencv-python-headless, pillow, onnxruntime, rapidfuzz, pytesseract
(+ systémový `tesseract-ocr` s jazyky `ces` a `eng`), volitelně rapidocr (stažení modelů), pytest.
Viz `research/requirements.txt`.

## Hodnocené, ale nepoužité nástroje

| Nástroj | Proč ne |
|---|---|
| Tesseract 5 (i tesseract.js) | Ve stejném testu výrazně horší na hřbetech (viz [BENCHMARK_RESULTS.md](BENCHMARK_RESULTS.md)) a pomalejší. Jako čtečka řádků za detektorem PaddleOCR je o něco horší než rozpoznávač PaddleOCR. |
| OpenCV.js | ≈ 8–10 MB navíc. Potřebné operace (gradienty, min. obdélník, perspektivní ořez) mají v `app/src/pipeline` vlastní implementaci v pár stech řádcích. Klasická segmentace OpenCV (Hough) vyšla v benchmarku nejhůř. |
| Google ML Kit (Text Recognition v2) | Běží jen nativně na Androidu/iOS. V tomto prostředí (Linux kontejner bez emulátoru) ho nešlo poctivě změřit, proto chybí v tabulkách. Pro PWA není dostupný. Kdyby vznikla nativní aplikace (Capacitor), byl by kandidátem na srovnání. |
| EasyOCR, docTR | Modely se stahují z GitHub Releases, které jsou v tomto prostředí blokované. Navíc by vyžadovaly PyTorch na serveru, což je proti požadavku na lokální zpracování v zařízení. |
| Placená AI API (Google Vision, OpenAI…) | Proti zadání (náklady, soukromí fotek). |
