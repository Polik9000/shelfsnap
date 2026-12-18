"""OCR engines compared on single-spine crops.

Each engine takes an upright spine crop (BGR) plus its orientation
("vertical" = standing book, "horizontal" = lying book) and returns
(text, confidence 0..1). Engines try the plausible rotations themselves and
keep the most confident reading, because the reading direction of a spine
(top-to-bottom / bottom-to-top / horizontal) is unknown in practice.
"""
from __future__ import annotations

import os

import cv2
import numpy as np
import pytesseract

from common import MODELS
from paddle_onnx import PaddleDetector, PaddleRecognizer, crop_box

ROT = {
    "none": lambda im: im,
    "cw": lambda im: cv2.rotate(im, cv2.ROTATE_90_CLOCKWISE),
    "ccw": lambda im: cv2.rotate(im, cv2.ROTATE_90_COUNTERCLOCKWISE),
    "180": lambda im: cv2.rotate(im, cv2.ROTATE_180),
}


def prepare_for_det(crop: np.ndarray, orientation: str) -> np.ndarray:
    """Turn a spine crop so that the spine axis is horizontal, pad it and make
    sure text is large enough for the detector."""
    if orientation == "vertical":
        crop = cv2.rotate(crop, cv2.ROTATE_90_CLOCKWISE)
    short = min(crop.shape[:2])
    scale = max(1.0, 48.0 / short)
    if scale > 1:
        crop = cv2.resize(crop, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    p = 24
    return cv2.copyMakeBorder(crop, p, p, p, p, cv2.BORDER_REPLICATE)


def rotations_for(orientation: str):
    return ("cw", "ccw", "none") if orientation == "vertical" else ("none", "180")


class TesseractEngine:
    """Tesseract 5 LSTM on the whole spine crop (no learned text detector)."""

    def __init__(self, lang="ces+eng", psm=6, name=None):
        self.lang = lang
        self.psm = psm
        self.name = name or f"tesseract-{lang}-psm{psm}"

    def read(self, crop: np.ndarray, orientation: str):
        best = ("", 0.0, -1.0)
        for r in rotations_for(orientation):
            im = ROT[r](crop)
            h = im.shape[0]
            scale = max(1.0, 90.0 / max(h, 1))
            if scale > 1:
                im = cv2.resize(im, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
            gray = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
            gray = cv2.copyMakeBorder(gray, 10, 10, 10, 10, cv2.BORDER_REPLICATE)
            data = pytesseract.image_to_data(gray, lang=self.lang, config=f"--psm {self.psm}",
                                             output_type=pytesseract.Output.DICT)
            words, confs = [], []
            for w, c in zip(data["text"], data["conf"]):
                c = float(c)
                if w.strip() and c >= 0:
                    words.append(w.strip())
                    confs.append(c / 100.0)
            text = " ".join(words)
            if not words:
                continue
            nchar = sum(len(w) for w in words)
            conf = float(np.average(confs, weights=[len(w) for w in words]))
            key = conf * min(1.0, nchar / 4)
            if key > best[2]:
                best = (text, conf, key)
        return best[0], best[1]


class PaddleCropEngine:
    """PP-OCR text detection inside the crop + recognition of each text line."""

    def __init__(self, det_model, rec_model, name):
        self.det = PaddleDetector(os.path.join(MODELS, det_model), limit_side_len=960, box_thresh=0.5)
        self.rec = PaddleRecognizer(os.path.join(MODELS, rec_model))
        self.name = name

    def read(self, crop: np.ndarray, orientation: str):
        pad = prepare_for_det(crop, orientation)
        boxes = self.det(pad)
        texts, confs, weights = [], [], []
        # spine axis is horizontal after prepare_for_det: order boxes along x
        boxes.sort(key=lambda b: (float(np.mean(b.points[:, 0])), float(np.mean(b.points[:, 1]))))
        for b in boxes:
            c = crop_box(pad, b.points)
            h, w = c.shape[:2]
            cands = ("cw", "ccw") if h > 1.3 * w else ("none", "180")
            r, _ = self.rec.best_orientation(c, cands)
            if r.conf < 0.5 or not r.text.strip():
                continue
            texts.append(r.text.strip())
            confs.append(r.conf)
            weights.append(len(r.text))
        if not texts:
            return "", 0.0
        return " ".join(texts), float(np.average(confs, weights=weights))


class PaddleRecOnlyEngine:
    """Recognition model applied to the whole spine strip (no detector)."""

    def __init__(self, rec_model, name):
        self.rec = PaddleRecognizer(os.path.join(MODELS, rec_model))
        self.name = name

    def read(self, crop: np.ndarray, orientation: str):
        cands = ("cw", "ccw") if orientation == "vertical" else ("none", "180")
        r, _ = self.rec.best_orientation(crop, cands)
        return r.text.strip(), r.conf


class PaddleDetTesseractEngine:
    """PP-OCR detector to find text lines, Tesseract to read each line."""

    def __init__(self, det_model="ch_PP-OCRv5_det_mobile.onnx", lang="ces+eng"):
        self.det = PaddleDetector(os.path.join(MODELS, det_model), limit_side_len=960)
        self.lang = lang
        self.name = f"ppocrv5-det+tesseract-{lang}"

    def read(self, crop, orientation):
        pad = prepare_for_det(crop, orientation)
        boxes = self.det(pad)
        boxes.sort(key=lambda b: float(np.mean(b.points[:, 0])))
        texts, confs = [], []
        for b in boxes:
            c = crop_box(pad, b.points)
            h, w = c.shape[:2]
            cands = ("cw", "ccw") if h > 1.3 * w else ("none", "180")
            best = ("", 0.0, -1)
            for r in cands:
                im = ROT[r](c)
                s = max(1.0, 48.0 / im.shape[0])
                im = cv2.resize(im, None, fx=s, fy=s, interpolation=cv2.INTER_CUBIC)
                gray = cv2.copyMakeBorder(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY), 8, 8, 8, 8, cv2.BORDER_REPLICATE)
                d = pytesseract.image_to_data(gray, lang=self.lang, config="--psm 7",
                                              output_type=pytesseract.Output.DICT)
                ws = [(w.strip(), float(cf)) for w, cf in zip(d["text"], d["conf"]) if w.strip() and float(cf) >= 0]
                if not ws:
                    continue
                conf = float(np.mean([cf for _, cf in ws])) / 100
                if conf > best[2]:
                    best = (" ".join(w for w, _ in ws), conf, conf)
            if best[1] >= 0.4:
                texts.append(best[0])
                confs.append(best[1])
        if not texts:
            return "", 0.0
        return " ".join(texts), float(np.mean(confs))


def build_engines(names: list[str]):
    out = []
    for n in names:
        if n == "tesseract":
            out.append(TesseractEngine("ces+eng", 6, "tesseract5-ces+eng"))
        elif n == "tesseract-eng":
            out.append(TesseractEngine("eng", 6, "tesseract5-eng"))
        elif n == "ppv5-latin":
            out.append(PaddleCropEngine("ch_PP-OCRv5_det_mobile.onnx", "latin_PP-OCRv5_rec_mobile.onnx",
                                        "ppocrv5-det+latin-v5-rec"))
        elif n == "ppv5-en":
            out.append(PaddleCropEngine("ch_PP-OCRv5_det_mobile.onnx", "en_PP-OCRv5_rec_mobile.onnx",
                                        "ppocrv5-det+en-v5-rec"))
        elif n == "ppv4-latinv3":
            out.append(PaddleCropEngine("ch_PP-OCRv4_det_mobile.onnx", "latin_PP-OCRv3_rec_mobile.onnx",
                                        "ppocrv4-det+latin-v3-rec"))
        elif n == "ppv5-reconly":
            out.append(PaddleRecOnlyEngine("latin_PP-OCRv5_rec_mobile.onnx", "latin-v5-rec-only"))
        elif n == "ppdet-tess":
            out.append(PaddleDetTesseractEngine())
        else:
            raise ValueError(n)
    return out
