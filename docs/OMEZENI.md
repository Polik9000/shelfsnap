# Známá omezení a další kroky

## Rozpoznávání

- **Testovací data jsou hlavně syntetická.** Syntetické police mají přesné reference, ale jsou
  čistší než skutečné hřbety (méně grafiky, jednodušší písma). Na 8 reálných fotkách z Wikimedia
  Commons byly výsledky výrazně horší. Jsou to ale většinou celé místnosti či knihkupectví
  v nízkém rozlišení, ne jedna police zblízka. **Nejcennější další krok: nafotit 10–20 vlastních
  polic** (jedna police na fotku) a přepsat názvy. Benchmark (`research/bench`) je na to připravený.
- **Referenční data reálných fotek přepsal AI asistent** a nejsou ověřená člověkem
  (`verified_by_human: false`). Před citováním čísel je zkontrolujte.
- Knihy se jménem autora, ale **nečitelným názvem**, se online mohou spárovat s knihou *o* tom
  autorovi (např. „Jan Werich“ jako biografie). Pokud výsledky obsahují i knihy od téhož autora,
  jistota se sníží na „ověřte“. Bez nich k chybě dojít může, proto se shody vždy potvrzují
  ručně (jedním tlačítkem).
- Online zdroje občas vrátí **jiné jazykové vydání** správného díla (Open Library: „Mesías de
  Dune“ místo „Mesiáš Duny“). Vydání a ISBN je potřeba při potvrzení zkontrolovat.
- **Rozmazané fotky** jsou nejtěžší podmínka (≈ 49 % identifikace na syntetických datech oproti
  ≈ 84 % při dobrém světle). Aplikace zatím neupozorní, že je fotka neostrá.
- **Hřbety bez textu** se hledají jen mezi hřbety s textem ve stejné řadě. Samostatně stojící
  knihy bez nápisu se často nenajdou. Nijak to ale nepoškodí katalog, jen je nelze identifikovat.
- **Řádky textu vedle sebe** (dva řádky na tlustém hřbetu) se berou jako dvě knihy, pokud je
  nespojí katalog. Pro neznámou knihu pak online hledání dostane jen část textu.
- **Rychlost:** asi 8–11 s na fotku police v jednom vlákně WASM na 4jádrovém serverovém CPU.
  Na telefonu počítejte se 10–30 s. Vícevláknové WASM by vyžadovalo hlavičky COOP/COEP, které
  GitHub Pages neumí (Cloudflare Pages ano). WebGPU zatím není zapnuté.
- Velmi dlouhé police (> 80 hřbetů na fotce) jsou pomalé. Lepší je fotit po částech.

## Metadata

- **Databáze ČtuApp zatím není připojená:** chybí veřejný katalogový endpoint a CORS, viz
  [CTUAPP_INTEGRACE.md](CTUAPP_INTEGRACE.md). Adaptér je hotový a otestovaný na mocku.
- Open Library má slabé pokrytí českých knih a hledá jen přesná slova. Bez diakritiky nebo
  s překlepem často nenajde nic. Aplikace proto posílá slova s diakritikou a jeden záložní dotaz.
- **Google Books bez vlastního klíče** sdílí anonymní kvótu, která bývá vyčerpaná (HTTP 429).
  Vlastní klíč se ukládá jen v zařízení. Doporučuji vytvořit **zvláštní klíč pro prohlížeč**
  s omezením na doménu aplikace (HTTP referrer) a jen na Books API, ne klíč z CI.
- **Denní strop Google Books se počítá na zařízení.** Kvóta Googlu je ale společná pro celý projekt.
  Kdo používá stejný klíč na více zařízeních, má snížit strop v Nastavení (např. 400 + 400).
- Obálky z Google/Open Library se načítají přímo z jejich serverů (IP adresa a User-Agent
  zařízení). Fotky se nikam neposílají.

## Aplikace

- Data jsou jen v prohlížeči (IndexedDB). Smazáním dat prohlížeče zmizí. **Pravidelně
  zálohujte** (Nastavení → Záloha). Synchronizace mezi zařízeními není.
- Záloha s fotkami může mít desítky MB (fotky v JSON jako base64).
- Ceny jsou orientační: automaticky se zjišťuje jen cena e-knihy z Google Books (`saleInfo`,
  pokud ji Google pro CZ uvádí). Nové a použité ceny zadává uživatel ze zdroje, který sám ověřil.
  Odhad použitého výtisku je medián vlastních záznamů za posledních 12 měsíců.
  Automatické stahování cen z obchodů a antikvariátů (scraping) záměrně chybí kvůli podmínkám
  služeb.
- Na iOS Safari je potřeba verze s `OffscreenCanvas` (iOS 16.4+).

## Doporučené další kroky

1. Vlastní reálná testovací sada (viz výše) a doladění prahů na ní.
2. Katalogový endpoint ČtuApp (varianta A) nebo export (varianta B).
3. Upozornění na neostrou fotku (Laplacian variance) a průvodce focením.
4. Lehký klasifikátor orientace řádku (PP-LCNet, 0,6 MB) místo čtení ve dvou orientacích (≈ −40 % času).
5. Index pro velké místní katalogy (desítky tisíc záznamů).
