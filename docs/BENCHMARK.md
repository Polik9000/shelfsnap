# Benchmark rozpoznávání: metodika a závěry

Všechna čísla jsou v [BENCHMARK_RESULTS.md](BENCHMARK_RESULTS.md). Ten soubor generuje skript
z naměřených výsledků (`research/results/`), takže čísla v něm nejsou opisovaná ručně.

## Testovací data

| Sada | Obsah | Reference |
|---|---|---|
| `dataset/synthetic/dev` | 12 fotek, 592 knih | přesná (generátor zná polohu a text každého hřbetu); slouží jen k ladění prahů a parametrů |
| `dataset/synthetic/test` | 36 fotek, 1 707 knih | přesná; slouží k vyhodnocení, při ladění se nepoužívala |
| `dataset/real` | 8 fotek z Wikimedia Commons (CC0 / CC BY / CC BY-SA) | ručně přepsané čitelné tituly (50 exemplářů), **zatím neověřeno člověkem** |
| `dataset/catalog/test_catalog.json` | 177 záznamů | simulace „mojí databáze“: české originály, překlady, anglické, německé, francouzské, španělské a polské knihy a schválně podobné tituly (1984 × 1Q84, díly Harryho Pottera, Saturnin × Saturnin se vrací, Duna × Dune …) |

**Syntetické police** (`research/datagen/synth.py`) obsahují:
- české i zahraniční knihy (≈ 80 % z katalogu, ≈ 10 % mimo katalog, ≈ 10 % bez názvu),
- svislé hřbety (text shora dolů i zdola nahoru) a ležící knihy v komínku (vodorovný text),
- různé rozvržení hřbetu: název+autor v řádku, autor nahoře a název uprostřed, dva řádky vedle
  sebe, slova pod sebou,
- 18 písem s českou diakritikou, různé velikosti knih, drobné písmo a nízký kontrast (nečitelné),
- šest profilů fotografie: dobré světlo, šero se šumem, boční světlo, rozmazání (Gauss i pohyb),
  silná perspektiva, odlesk s teplým světlem; navíc náhodně mírná perspektiva a JPEG 60–92 %,
- předměty před knihami (květináč, rámeček, krabice), které zakrývají názvy, a druhé
  exempláře stejné knihy.

Každý obrázek má JSON s polygonem, `book_id`, orientací, směrem čtení, čitelností a podílem
zakrytého názvu. Referenci lze zkontrolovat vizuálně: `python research/datagen/overlay.py <json> <výstup.jpg>`.

**Reálné fotky** jsou většinou záběry celých místností či knihkupectví v rozlišení 960–1 920 px,
nejde o jednu polici zblízka, jak se bude fotit v aplikaci. Jsou to tedy záměrně těžké
zátěžové testy. Reference obsahuje jen tituly, které jsou na zvětšeném výřezu čitelné pro
člověka. Polygony hřbetů u reálných fotek nejsou, proto se na nich měří jen přečtení titulu
a identifikace.

## Metriky

- **Detekce hřbetu:** odhadnutý polygon se páruje s referenčním 1:1 a zároveň platí IoU ≥ 0,5,
  nebo kritérium středu (střed odhadu leží v referenci a naopak). Z toho úplnost (recall)
  a přesnost (precision).
- **Identifikace** (knihy z katalogu, práh jistoty 0,75, pokud není uvedeno jinak):
  - *správně*: nejlepší kandidát je stejné dílo (stejný normalizovaný název + příjmení autora),
  - *chybně*: kandidát s jistotou ≥ práh je jiné dílo (**nesprávné přiřazení**),
  - *neidentifikováno*: hřbet nenalezen nebo jistota < práh.
- **Falešná shoda mimo katalog:** kniha mimo katalog nebo hřbet bez názvu dostal kandidáta
  s jistotou ≥ práh.
- **Rychlost:** milisekundy na hřbet / sekundy na fotku. Python benchmark běžel na 4 jádrech CPU
  serveru (ONNX Runtime), aplikace v headless Chromiu (WASM, 1 vlákno).
- **Externí API požadavky:** OCR a párování s místním katalogem posílají **0 požadavků**. To
  ověřuje i E2E test, který selže, pokud stránka kontaktuje jiný server. Online dohledání se měří
  zvlášť (oddíl E) a počítá skutečně odeslané dotazy i odpovědi z mezipaměti.

## Porovnávané přístupy

**OCR (oddíl A, ideální ořez hřbetů):** Tesseract 5 LSTM (`ces+eng`, celý hřbet ve třech
orientacích), PaddleOCR (PP-OCRv4 a v5 detektor; rozpoznávače Latin v3, Latin v5, English v5;
jen rozpoznávač bez detektoru) a kombinace detektor PaddleOCR + Tesseract jako čtečka řádků.
PaddleOCR běží přes ONNX Runtime; modely jsou převody RapidOCR, licence Apache-2.0.

**Segmentace hřbetů (oddíl B, celá fotka, stejné OCR):**
1. *OpenCV Hough*: klasický postup bez OCR. Řady polic z dlouhých vodorovných čar, hranice
   knih ze svislých Houghových čar.
2. *Seskupení textu*: řádky z detektoru PaddleOCR, které leží za sebou na stejné ose, patří
   jedné knize.
3. *+ test hran*: dva řádky za sebou se rozdělí, pokud mezi nimi vede souvislá hrana přesahující
   text (např. deska police).
4. *Hybrid*: jako 3, navíc dohledání skutečných hranic knihy z 1D gradientních profilů a
   doplnění hřbetů bez textu ze dlouhých svislých hran.
5. *Hybrid + slučování podle katalogu* (**zvoleno**): sousední rovnoběžné nejisté hřbety
   se spojí, pokud jejich společný text dá v katalogu výrazně jistější shodu (např.
   „BEILAGEN / Haus der / Abgeordneten“ pod sebou na vázané knize).

**Tolerantní párování** (`research/bench/matcher.py` = `app/src/match/matcher.ts`,
shodu ověřuje 192 testovacích případů):
normalizace (malá písmena, bez diakritiky, slučování „R.U.R.“), Levenshtein po slovech s prahem
podle délky slova (krátká slova musí sedět přesně), slova slepená i rozdělená chybou OCR,
váhy (příjmení autora > křestní jméno, předložky téměř nulové), krátké názvy („Máj“, „1984“)
vyžadují i autora. Penalizace za nevysvětlený text na hřbetu (nakladatelé jsou v seznamu).
Jistota zohledňuje odstup od nejbližšího jiného díla.

## Závěry a volba technologie

1. **PaddleOCR PP-OCRv5 (detektor + latinkový rozpoznávač) je jasně nejlepší.** Vyhrál
   v každé měřené podmínce a je i rychlejší než Tesseract. Latinkový model čte českou diakritiku.
2. **Rozhoduje detektor textu.** Tesseract za detektorem PaddleOCR se výrazně zlepší, ale
   rozpoznávač PaddleOCR je pořád lepší a rychlejší.
3. **Klasická segmentace OpenCV (Hough) na hřbety nestačí.** Hrany písmen, vzory obálek
   a stíny ruší, proto je výsledek nejhorší. Hranice knih se proto odvozují od textu.
4. **Párování je konzervativní.** Při prahu 0,75 je podíl chybných přiřazení pod 1 %, zbytek
   končí jako „neidentifikováno“ k ručnímu doplnění.
5. **Volba platformy: PWA.** Model PaddleOCR (≈ 12,7 MB) běží v prohlížeči přes WebAssembly
   se stejnou přesností jako v Pythonu (oddíl C). Fotky tak neopouštějí zařízení, není potřeba
   server ani instalace z obchodu a aplikace funguje na Androidu, iOS i počítači. Nativní
   ML Kit by vyžadoval dvě nativní aplikace. Tesseract.js by byl stejně lokální, ale podle
   oddílu A výrazně méně přesný.

## Reprodukce

```bash
# Python prostředí
python3 -m venv .venv && . .venv/bin/activate && pip install -r research/requirements.txt
sudo apt-get install tesseract-ocr tesseract-ocr-ces tesseract-ocr-eng   # pro srovnání s Tesseractem
export SHELFSNAP_MODELS=$PWD/models && python research/bench/fetch_models.py   # modely PaddleOCR (ověří SHA-256)

python research/datagen/synth.py --out dataset/synthetic --split test --count 36 --seed 2000   # obrázky jsou v repu
python research/bench/run_crops.py --split test --engines ppv5-latin ppv5-en ppv4-latinv3 ppv5-reconly tesseract ppdet-tess
python research/bench/run_e2e.py --split test
python research/bench/run_real.py
python research/bench/online_check.py --source openlibrary --max-requests 60
(cd app && npm ci && npm run build && node e2e/bench-browser.mjs --split test && node e2e/bench-browser.mjs --real)
python research/bench/eval_browser.py --split test && python research/bench/run_real.py --browser
python research/bench/report.py
```

Test Google Books běží jen ručně v GitHub Actions (workflow „Google Books check (manual)“)
s klíčem z repozitářového secretu `GOOGLE_BOOKS_API` a tvrdým limitem 100 dotazů na běh.
