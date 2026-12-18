# Výsledky benchmarků (generováno)

Tento soubor generuje `python research/bench/report.py` z výsledků v `research/results/`. Metodika a interpretace jsou v [BENCHMARK.md](BENCHMARK.md).

## A. OCR na hřbetech (ideální ořez podle referenčních polygonů), testovací sada: 1354 knih z katalogu

Identifikace = nejlepší kandidát z testovacího katalogu (177 záznamů) s jistotou ≥ 0,75 je správné dílo.

| OCR přístup | přesně přečtený název | podobnost názvu | správně identifikováno | chybně | neidentifikováno | správně (čitelné hřbety) | čas / hřbet (CPU) |
|---|---|---|---|---|---|---|---|
| PaddleOCR PP-OCRv5 det + Latin v5 rec (zvoleno) | 88,0 % | 0.972 | 75,9 % | 0,0 % | 24,1 % | 88,9 % | 404 ms |
| PaddleOCR PP-OCRv5 det + English v5 rec | 75,4 % | 0.965 | 73,6 % | 0,0 % | 26,4 % | 85,9 % | 402 ms |
| PaddleOCR v5 det + Tesseract 5 (ces+eng) rec | 86,4 % | 0.932 | 73,0 % | 0,0 % | 27,0 % | 85,7 % | 615 ms |
| PaddleOCR PP-OCRv4 det + Latin v3 rec | 73,1 % | 0.945 | 66,9 % | 0,0 % | 33,1 % | 80,3 % | 501 ms |
| Tesseract 5 LSTM (ces+eng), celý hřbet | 61,5 % | 0.799 | 52,5 % | 0,1 % | 47,4 % | 62,7 % | 642 ms |
| PaddleOCR Latin v5 rec bez detektoru | 53,7 % | 0.898 | 41,1 % | 0,0 % | 58,9 % | 48,3 % | 340 ms |

### Podle podmínek (PP-OCRv5 latin vs. Tesseract 5, jistota ≥ 0,75)

| podmínka | počet knih | PP-OCRv5 latin správně | Tesseract 5 správně |
|---|---|---|---|
| dobré světlo | 217 | 83,9 % | 61,3 % |
| šero / šum | 180 | 80,6 % | 62,8 % |
| boční světlo | 244 | 75,0 % | 56,6 % |
| rozmazání | 218 | 48,6 % | 24,3 % |
| perspektiva | 277 | 84,5 % | 55,6 % |
| odlesk + teplé světlo | 218 | 81,7 % | 55,0 % |
| stojící kniha (svislý hřbet) | 1173 | 76,1 % | 51,7 % |
| ležící kniha (vodorovný hřbet) | 181 | 74,6 % | 58,0 % |
| čitelný text | 1117 | 85,1 % | 60,1 % |
| drobné písmo | 135 | 43,7 % | 23,7 % |
| nízký kontrast | 102 | 17,6 % | 7,8 % |
| název z >30 % zakrytý | 55 | 0,0 % | 0,0 % |
| text shora dolů | 758 | 76,6 % | 52,1 % |
| text zdola nahoru | 400 | 76,8 % | 52,0 % |
| vodorovný text | 196 | 71,4 % | 55,1 % |
| slova pod sebou na hřbetu | 15 | 33,3 % | 20,0 % |
| dva řádky vedle sebe | 62 | 90,3 % | 69,4 % |

## B. Celá fotka: detekce hřbetů + OCR + identifikace (Python, 36 syntetických fotek, 1707 knih)

| segmentace | nalezené hřbety (IoU ≥ 0,5) | přesnost (IoU ≥ 0,5) | nalezené hřbety (střed) | správně identifikováno | chybně | neidentifikováno | falešná shoda u knih mimo katalog / bez názvu | čas segmentace |
|---|---|---|---|---|---|---|---|---|
| OpenCV Canny + Hough (klasický baseline) | 18,8 % | 26,9 % | 41,5 % | 23,1 % | 0,8 % | 76,1 % | 1,1 % | 229 ms |
| seskupení textových řádků (bez hran) | 49,9 % | 56,7 % | 70,8 % | 68,8 % | 0,0 % | 31,2 % | 0,6 % | 14 ms |
| seskupení + test hran | 50,9 % | 57,4 % | 71,8 % | 69,7 % | 0,0 % | 30,3 % | 0,6 % | 234 ms |
| hybrid: seskupení + hrany + upřesnění hranic + hřbety bez textu | 68,5 % | 66,8 % | 80,5 % | 69,6 % | 0,4 % | 30,1 % | 0,6 % | 738 ms |
| hybrid + slučování rovnoběžných řádků podle hran | 58,2 % | 63,2 % | 72,6 % | 58,2 % | 1,2 % | 40,6 % | 2,3 % | 790 ms |
| hybrid + slučování podle katalogu (zvoleno) | 68,5 % | 67,2 % | 80,4 % | 69,9 % | 0,4 % | 29,7 % | 0,6 % | 818 ms |

Detekce textu 1551 ms a čtení 8375 ms na fotku (průměr, 76 textových řádků, Python + ONNX Runtime na 4 jádrech CPU; čtení zkouší obě orientace).

### Volba prahu jistoty (zvolená metoda)

| práh jistoty | správně | chybně | neidentifikováno | falešná shoda mimo katalog |
|---|---|---|---|---|
| 0.5 | 76,1 % | 0,4 % | 23,6 % | 0,6 % |
| 0.65 | 73,9 % | 0,4 % | 25,7 % | 0,6 % |
| 0.75 | 69,9 % | 0,4 % | 29,7 % | 0,6 % |
| 0.85 | 55,7 % | 0,3 % | 44,0 % | 0,0 % |

## C. Skutečná aplikace v prohlížeči (onnxruntime-web WASM, 1 vlákno, headless Chromium), 36 fotek, 1707 knih

| metrika | hodnota |
|---|---|
| nalezené hřbety (IoU ≥ 0,5 / střed) | 68,5 % / 80,7 % |
| přesnost detekce (IoU ≥ 0,5 / střed) | 66,9 % / 78,8 % |
| práh 0.5: správně / chybně / neidentifikováno | 76,1 % / 0,3 % / 23,6 % |
| práh 0.5: falešná shoda u knih mimo katalog / bez názvu | 0,8 % |
| práh 0.75: správně / chybně / neidentifikováno | 70,5 % / 0,2 % / 29,3 % |
| práh 0.75: falešná shoda u knih mimo katalog / bez názvu | 0,3 % |
| čas na fotku (průměr / 90. percentil) | 9.0 s / 11.9 s |
| z toho detekce / čtení / segmentace / párování | 1.5 / 7.1 / 0.42 / 0.19 s |

Prohlížeč: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/158.0.8127.88 Safari/537.36`

## D. Reálné fotografie (CC licence, Wikimedia Commons)

Reference = ručně přepsané čitelné tituly (přepis provedl AI asistent, zatím neověřeno člověkem, viz `dataset/real/annotations.json`).

| běh | čitelné tituly (reference) | název nalezen v textu jednoho hřbetu | identifikováno (jistota ≥ 0,75) | jisté shody mimo referenci |
|---|---|---|---|---|
| Python (stejný algoritmus) | 50 | 16 | 16 | 0 |
| aplikace v prohlížeči | 50 | 21 | 17 | 0 |

| fotka | detekované hřbety | identifikováno / čitelných |
|---|---|---|
| catch22.jpg | 1 | 0 / 1 |
| parl.jpg | 53 | 8 / 9 |
| libros.jpg | 14 | 2 / 6 |
| heaps.jpg | 6 | 2 / 6 |
| chamblin.jpg | 5 | 0 / 10 |
| nowicki.jpg | 23 | 3 / 9 |
| disorganised.jpg | 4 | 0 / 5 |
| pila.jpg | 14 | 2 / 4 |

## E. Online dohledání (jen text hřbetu, bez fotky)

| zdroj | dotazů odesláno | z mezipaměti | vzorek hřbetů | přijato (≥ 0,75) | z toho správně | z toho chybně |
|---|---|---|---|---|---|---|
| openlibrary | 0 | 85 | 60 | 19 | 17 | 2 |
| googlebooks | 60 | 2 | 58 | 26 | 26 | 0 |

Vzorek: náhodné hřbety z testovací sady (2/3 knihy z katalogu, 1/3 mimo katalog) – měří, zda online zdroj dokáže knihu najít i bez místního katalogu.
Open Library: poslední vyhodnocení běželo jen z mezipaměti předchozích běhů (dohromady 107 skutečně odeslaných dotazů). Google Books: běh v GitHub Actions s tvrdým limitem 60 dotazů (2 běhy po 60 dotazech, 120 z denní kvóty 1 000). Do vzorku se nedostaly hřbety bez textu a hřbety s textem kratším než 4 znaky; po vyčerpání limitu dotazů se další hřbety už nehledaly.
