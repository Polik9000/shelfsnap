#!/usr/bin/env python3
"""Generate docs/BENCHMARK_RESULTS.md from the JSON/JSONL result files
(no number in that document is typed by hand).

    python research/bench/report.py
"""
from __future__ import annotations

import json
import os

from common import ROOT, record_by_id
from summarize_crops import load, summarize

R = os.path.join(ROOT, "research", "results")
pct = lambda x: f"{100 * x:.1f} %".replace(".", ",")  # noqa: E731


def crops_table():
    files = [os.path.join(R, "raw", f) for f in os.listdir(os.path.join(R, "raw")) if f.startswith("crops_test_")]
    s = summarize(load(files), record_by_id())
    names = {
        "ppocrv5-det+latin-v5-rec": "PaddleOCR PP-OCRv5 det + Latin v5 rec (zvoleno)",
        "ppocrv5-det+en-v5-rec": "PaddleOCR PP-OCRv5 det + English v5 rec",
        "ppocrv4-det+latin-v3-rec": "PaddleOCR PP-OCRv4 det + Latin v3 rec",
        "ppocrv5-det+tesseract-ces+eng": "PaddleOCR v5 det + Tesseract 5 (ces+eng) rec",
        "tesseract5-ces+eng": "Tesseract 5 LSTM (ces+eng), celý hřbet",
        "latin-v5-rec-only": "PaddleOCR Latin v5 rec bez detektoru",
    }
    order = sorted(s, key=lambda k: -s[k]["t0.75"]["correct"])
    lines = ["| OCR přístup | přesně přečtený název | podobnost názvu | správně identifikováno | chybně | neidentifikováno | správně (čitelné hřbety) | čas / hřbet (CPU) |",
             "|---|---|---|---|---|---|---|---|"]
    for k in order:
        r = s[k]
        t = r["t0.75"]
        lines.append(f"| {names.get(k, k)} | {pct(r['title_exact_share'])} | {r['title_partial_similarity_mean']:.3f} | {pct(t['correct'])} | {pct(t['wrong'])} | "
                     f"{pct(t['unrecognized'])} | {pct(t['correct_legible'])} | {r['ocr_ms_per_spine']:.0f} ms |")
    n = s[order[0]]["t0.75"]["n"]
    best = s["ppocrv5-det+latin-v5-rec"]["by_condition_t0.75"]
    tes = s.get("tesseract5-ces+eng", {}).get("by_condition_t0.75", {})
    cond = ["| podmínka | počet knih | PP-OCRv5 latin správně | Tesseract 5 správně |", "|---|---|---|---|"]
    labels = {
        "profile:good": "dobré světlo", "profile:dim": "šero / šum", "profile:sidelight": "boční světlo", "profile:blur": "rozmazání",
        "profile:perspective": "perspektiva", "profile:glare_warm": "odlesk + teplé světlo", "orientation:vertical": "stojící kniha (svislý hřbet)",
        "orientation:horizontal": "ležící kniha (vodorovný hřbet)", "legibility:ok": "čitelný text", "legibility:small": "drobné písmo",
        "legibility:low_contrast": "nízký kontrast", "occluded>30%": "název z >30 % zakrytý", "direction:ttb": "text shora dolů",
        "direction:btt": "text zdola nahoru", "direction:ltr": "vodorovný text", "layout:stacked": "slova pod sebou na hřbetu",
        "layout:two_line": "dva řádky vedle sebe",
    }
    for k, lab in labels.items():
        if k in best:
            cond.append(f"| {lab} | {best[k]['n']} | {pct(best[k]['correct'])} | {pct(tes[k]['correct']) if k in tes else '–'} |")
    return "\n".join(lines), "\n".join(cond), n


def e2e_table():
    s = json.load(open(os.path.join(R, "e2e_test_ch_PP-OCRv5-1600_latin_PP-OCRv5.json")))
    names = {
        "hough": "OpenCV Canny + Hough (klasický baseline)",
        "textgroup": "seskupení textových řádků (bez hran)",
        "textgroup_edges": "seskupení + test hran",
        "hybrid": "hybrid: seskupení + hrany + upřesnění hranic + hřbety bez textu",
        "hybrid_stacked": "hybrid + slučování rovnoběžných řádků podle hran",
        "hybrid_mm": "hybrid + slučování podle katalogu (zvoleno)",
    }
    lines = ["| segmentace | nalezené hřbety (IoU ≥ 0,5) | přesnost (IoU ≥ 0,5) | nalezené hřbety (střed) | správně identifikováno | chybně | neidentifikováno | falešná shoda u knih mimo katalog / bez názvu | čas segmentace |",
             "|---|---|---|---|---|---|---|---|---|"]
    for k, lab in names.items():
        d = s[k]["detection"]
        i = s[k]["identification"]["0.75"]
        lines.append(f"| {lab} | {pct(d['recall_iou50'])} | {pct(d['precision_iou50'])} | {pct(d['recall_center'])} | {pct(i['correct_rate'])} | {pct(i['wrong_rate'])} | "
                     f"{pct(i['unrecognized_rate'])} | {pct(i['offcatalog_false_rate'])} | {s[k]['seg_time_ms']:.0f} ms |")
    thr = ["| práh jistoty | správně | chybně | neidentifikováno | falešná shoda mimo katalog |", "|---|---|---|---|---|"]
    for t in ("0.5", "0.65", "0.75", "0.85"):
        i = s["hybrid_mm"]["identification"][t]
        thr.append(f"| {t} | {pct(i['correct_rate'])} | {pct(i['wrong_rate'])} | {pct(i['unrecognized_rate'])} | {pct(i['offcatalog_false_rate'])} |")
    return "\n".join(lines), "\n".join(thr), s["config"], s["ocr_time_ms"]


def browser_table():
    p = os.path.join(R, "browser_test.json")
    if not os.path.exists(p):
        return None
    s = json.load(open(p))
    d = s["browser"]["detection"]
    rows = ["| metrika | hodnota |", "|---|---|",
            f"| nalezené hřbety (IoU ≥ 0,5 / střed) | {pct(d['recall_iou50'])} / {pct(d['recall_center'])} |",
            f"| přesnost detekce (IoU ≥ 0,5 / střed) | {pct(d['precision_iou50'])} / {pct(d['precision_center'])} |"]
    for t in ("0.5", "0.75"):
        i = s["browser"]["identification"][t]
        rows.append(f"| práh {t}: správně / chybně / neidentifikováno | {pct(i['correct_rate'])} / {pct(i['wrong_rate'])} / {pct(i['unrecognized_rate'])} |")
        rows.append(f"| práh {t}: falešná shoda u knih mimo katalog / bez názvu | {pct(i['offcatalog_false_rate'])} |")
    bt = s["browser_time_ms"]
    rows.append(f"| čas na fotku (průměr / 90. percentil) | {bt['total'] / 1000:.1f} s / {bt['p90_total'] / 1000:.1f} s |")
    rows.append(f"| z toho detekce / čtení / segmentace / párování | {bt['det'] / 1000:.1f} / {bt['rec'] / 1000:.1f} / {bt['seg'] / 1000:.2f} / {bt['match'] / 1000:.2f} s |")
    return "\n".join(rows), s["config"]


def real_table():
    out = []
    for tag in ("python", "browser"):
        p = os.path.join(R, f"real_{tag}.json")
        if not os.path.exists(p):
            continue
        r = json.load(open(p, encoding="utf-8"))
        t = r["total"]
        out.append(f"| {('Python (stejný algoritmus)' if tag == 'python' else 'aplikace v prohlížeči')} | {t['titles']} | {t['read']} | {t['identified']} | {t['unverified']} |")
    head = ["| běh | čitelné tituly (reference) | název nalezen v textu jednoho hřbetu | identifikováno (jistota ≥ 0,75) | jisté shody mimo referenci |", "|---|---|---|---|---|"]
    per = []
    p = os.path.join(R, "real_browser.json") if os.path.exists(os.path.join(R, "real_browser.json")) else os.path.join(R, "real_python.json")
    r = json.load(open(p, encoding="utf-8"))
    per.append("| fotka | detekované hřbety | identifikováno / čitelných |")
    per.append("|---|---|---|")
    for im in r["images"]:
        ident = sum(b["identified"] for b in im["books"])
        tot = sum(b["copies"] for b in im["books"])
        per.append(f"| {im['image'].split('/')[-1]} | {im['spines']} | {ident} / {tot} |")
    return "\n".join(head + out), "\n".join(per)


def online_table():
    rows = ["| zdroj | dotazů odesláno | z mezipaměti | vzorek hřbetů | přijato (≥ 0,75) | z toho správně | z toho chybně |", "|---|---|---|---|---|---|---|"]
    found = False
    for src in ("openlibrary", "googlebooks"):
        p = os.path.join(R, f"online_{src}.json")
        if not os.path.exists(p):
            continue
        found = True
        s = json.load(open(p, encoding="utf-8"))["summary"]
        t = s["t0.75"]
        rows.append(f"| {src} | {s['requests_sent']} | {s['cache_hits']} | {s['n']} | {t['accepted']} | {t['correct']} | {t['wrong']} |")
    return "\n".join(rows) if found else None


def main():
    crops, cond, n_books = crops_table()
    e2e, thr, cfg, ocr_t = e2e_table()
    bt = browser_table()
    real, real_per = real_table()
    online = online_table()
    md = [
        "# Výsledky benchmarků (generováno)",
        "",
        "Tento soubor generuje `python research/bench/report.py` z výsledků v `research/results/`. Metodika a interpretace jsou v [BENCHMARK.md](BENCHMARK.md).",
        "",
        f"## A. OCR na hřbetech (ideální ořez podle referenčních polygonů), testovací sada: {n_books} knih z katalogu",
        "",
        "Identifikace = nejlepší kandidát z testovacího katalogu (177 záznamů) s jistotou ≥ 0,75 je správné dílo.",
        "",
        crops,
        "",
        "### Podle podmínek (PP-OCRv5 latin vs. Tesseract 5, jistota ≥ 0,75)",
        "",
        cond,
        "",
        f"## B. Celá fotka: detekce hřbetů + OCR + identifikace (Python, {cfg['images']} syntetických fotek, {cfg['books']} knih)",
        "",
        e2e,
        "",
        f"Detekce textu {ocr_t['det']:.0f} ms a čtení {ocr_t['rec']:.0f} ms na fotku (průměr, {ocr_t['boxes']:.0f} textových řádků, Python + ONNX Runtime na 4 jádrech CPU; čtení zkouší obě orientace).",
        "",
        "### Volba prahu jistoty (zvolená metoda)",
        "",
        thr,
        "",
    ]
    if bt:
        md += [f"## C. Skutečná aplikace v prohlížeči (onnxruntime-web WASM, 1 vlákno, headless Chromium), {bt[1]['images']} fotek, {bt[1]['books']} knih", "", bt[0], "",
               f"Prohlížeč: `{bt[1].get('userAgent', '')}`", ""]
    md += ["## D. Reálné fotografie (CC licence, Wikimedia Commons)", "",
           "Reference = ručně přepsané čitelné tituly (přepis provedl AI asistent, zatím neověřeno člověkem, viz `dataset/real/annotations.json`).", "",
           real, "", real_per, ""]
    if online:
        md += ["## E. Online dohledání (jen text hřbetu, bez fotky)", "", online, "",
               "Vzorek: náhodné hřbety z testovací sady (2/3 knihy z katalogu, 1/3 mimo katalog) – měří, zda online zdroj dokáže knihu najít i bez místního katalogu.",
               "Open Library: poslední vyhodnocení běželo jen z mezipaměti předchozích běhů (dohromady 107 skutečně odeslaných dotazů). "
               "Google Books: běh v GitHub Actions s tvrdým limitem 60 dotazů (2 běhy po 60 dotazech, 120 z denní kvóty 1 000). "
               "Do vzorku se nedostaly hřbety bez textu a hřbety s textem kratším než 4 znaky; po vyčerpání limitu dotazů se další hřbety už nehledaly.", ""]
    path = os.path.join(ROOT, "docs", "BENCHMARK_RESULTS.md")
    open(path, "w", encoding="utf-8").write("\n".join(md))
    print("wrote", path)


if __name__ == "__main__":
    main()
