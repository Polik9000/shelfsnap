# Testovací data

## `synthetic/` – syntetické police s přesnou referencí

Vytváří je `research/datagen/synth.py` (deterministicky podle seedu; obrázky jsou v repozitáři,
aby výsledky nezávisely na písmech nainstalovaných v systému).

- `dev/` – 12 fotek (seed 1000+), jen pro ladění.
- `test/` – 36 fotek (seed 2000+), jen pro vyhodnocení.

Ke každému `synth_*.jpg` patří `synth_*.json` s položkou za každou knihu:

| pole | význam |
|---|---|
| `polygon` | 4 body hřbetu v pixelech (tl, tr, br, bl) |
| `book_id` | id z `catalog/test_catalog.json` (`off-*` = kniha mimo katalog, `null` = hřbet bez názvu) |
| `in_catalog`, `has_title` | zda je kniha v katalogu / má viditelný název |
| `orientation`, `text_direction` | `vertical`/`horizontal`; `ttb`, `btt`, `ltr` |
| `layout` | `inline`, `segments`, `two_line`, `stacked`, `blank` |
| `legibility` | `ok`, `small` (výška písma < 11 px), `low_contrast` |
| `occluded_text_fraction` | podíl pixelů názvu zakrytých předmětem |
| `duplicate_of_previous` | druhý exemplář stejné knihy hned vedle |

Kontrola reference okem: `python research/datagen/overlay.py dataset/synthetic/test/synth_test_000.json /tmp/kontrola.jpg`
(zelená = v katalogu, oranžová = mimo katalog, šedá = bez názvu).

## `real/` – reálné fotografie

8 fotek z Wikimedia Commons (CC0, CC BY 2.0, CC BY-SA 2.0/3.0/4.0). Autoři a licence jsou
v `real/ATTRIBUTION.md`. Fotky jsou zmenšené náhledy z Wikimedia, jinak neupravené.
`real/annotations.json` obsahuje čitelné tituly (50 exemplářů), které **přepsal AI asistent ze
zvětšených výřezů a člověk je zatím neověřil** (`verified_by_human: false`). Před citováním
výsledků je zkontrolujte.

## `catalog/test_catalog.json`

177 bibliografických záznamů (jen název, autoři, jazyk), které simulují „moji databázi“.
Obsahuje schválně zaměnitelné tituly. Vytváří ho `research/datagen/build_catalog.py`
z `research/datagen/books.py` a čitelných titulů z reálných fotek.
