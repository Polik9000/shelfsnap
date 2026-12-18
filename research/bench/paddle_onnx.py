"""Minimal PaddleOCR (PP-OCR) inference on ONNX Runtime.

This is a deliberately small re-implementation (DB text detection + CTC
recognition) so that exactly the same algorithm can be ported to the browser
(onnxruntime-web) in app/src/pipeline/paddle.ts. Parameters follow the
PaddleOCR / RapidOCR defaults unless noted.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import cv2
import numpy as np
import onnxruntime as ort


@dataclass
class TextBox:
    points: np.ndarray  # 4x2 float32, original image coordinates
    score: float


@dataclass
class RecResult:
    text: str
    conf: float


def order_points(pts: np.ndarray) -> np.ndarray:
    """Order 4 points as in PaddleOCR get_mini_boxes: tl, tr, br, bl."""
    pts = sorted(pts.tolist(), key=lambda p: p[0])
    left = sorted(pts[:2], key=lambda p: p[1])
    right = sorted(pts[2:], key=lambda p: p[1])
    return np.float32([left[0], right[0], right[1], left[1]])


class PaddleDetector:
    def __init__(self, model_path: str, limit_side_len: int = 960, thresh: float = 0.3,
                 box_thresh: float = 0.5, unclip_ratio: float = 1.6, threads: int = 0):
        so = ort.SessionOptions()
        if threads:
            so.intra_op_num_threads = threads
        self.sess = ort.InferenceSession(model_path, so, providers=["CPUExecutionProvider"])
        self.limit_side_len = limit_side_len
        self.thresh = thresh
        self.box_thresh = box_thresh
        self.unclip_ratio = unclip_ratio

    def preprocess(self, img_bgr: np.ndarray):
        h, w = img_bgr.shape[:2]
        ratio = min(1.0, self.limit_side_len / max(h, w))
        rh = max(32, int(round(h * ratio / 32)) * 32)
        rw = max(32, int(round(w * ratio / 32)) * 32)
        resized = cv2.resize(img_bgr, (rw, rh))
        x = (resized.astype(np.float32) / 255.0 - 0.5) / 0.5
        return x.transpose(2, 0, 1)[None], (h, w), (rh, rw)

    def __call__(self, img_bgr: np.ndarray) -> list[TextBox]:
        x, (h, w), (rh, rw) = self.preprocess(img_bgr)
        prob = self.sess.run(None, {self.sess.get_inputs()[0].name: x})[0][0, 0]
        return self.postprocess(prob, h, w)

    def postprocess(self, prob: np.ndarray, h: int, w: int) -> list[TextBox]:
        ph, pw = prob.shape
        bitmap = (prob > self.thresh).astype(np.uint8)
        bitmap = cv2.dilate(bitmap, np.ones((2, 2), np.uint8))
        contours, _ = cv2.findContours(bitmap, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        boxes = []
        for c in contours[:1000]:
            rect = cv2.minAreaRect(c)
            if min(rect[1]) < 3:
                continue
            score = self.box_score(prob, c)
            if score < self.box_thresh:
                continue
            (cx, cy), (rw_, rh_), ang = rect
            area = rw_ * rh_
            peri = 2 * (rw_ + rh_)
            d = area * self.unclip_ratio / max(peri, 1e-6)
            rect2 = ((cx, cy), (rw_ + 2 * d, rh_ + 2 * d), ang)
            if min(rect2[1]) < 5:
                continue
            pts = cv2.boxPoints(rect2)
            pts[:, 0] = np.clip(pts[:, 0] * w / pw, 0, w - 1)
            pts[:, 1] = np.clip(pts[:, 1] * h / ph, 0, h - 1)
            boxes.append(TextBox(order_points(pts), float(score)))
        return boxes

    @staticmethod
    def box_score(prob: np.ndarray, contour: np.ndarray) -> float:
        x, y, bw, bh = cv2.boundingRect(contour)
        mask = np.zeros((bh, bw), np.uint8)
        cv2.fillPoly(mask, [contour.reshape(-1, 2) - [x, y]], 1)
        return float(cv2.mean(prob[y:y + bh, x:x + bw], mask)[0])


def crop_box(img: np.ndarray, pts: np.ndarray) -> np.ndarray:
    w = int(max(np.linalg.norm(pts[0] - pts[1]), np.linalg.norm(pts[2] - pts[3])))
    h = int(max(np.linalg.norm(pts[0] - pts[3]), np.linalg.norm(pts[1] - pts[2])))
    w, h = max(w, 2), max(h, 2)
    dst = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
    M = cv2.getPerspectiveTransform(pts.astype(np.float32), dst)
    return cv2.warpPerspective(img, M, (w, h), borderMode=cv2.BORDER_REPLICATE, flags=cv2.INTER_CUBIC)


class PaddleRecognizer:
    def __init__(self, model_path: str, img_h: int = 48, threads: int = 0):
        so = ort.SessionOptions()
        if threads:
            so.intra_op_num_threads = threads
        self.sess = ort.InferenceSession(model_path, so, providers=["CPUExecutionProvider"])
        meta = self.sess.get_modelmeta().custom_metadata_map
        chars = meta["character"].splitlines()
        self.chars = ["<blank>"] + chars + [" "]
        self.img_h = img_h

    def prep(self, img: np.ndarray, width: int) -> np.ndarray:
        h, w = img.shape[:2]
        rw = min(width, max(1, int(math.ceil(self.img_h * w / max(h, 1)))))
        r = cv2.resize(img, (rw, self.img_h)).astype(np.float32)
        r = (r / 255.0 - 0.5) / 0.5
        out = np.zeros((3, self.img_h, width), np.float32)
        out[:, :, :rw] = r.transpose(2, 0, 1)
        return out

    def __call__(self, crops: list[np.ndarray], batch: int = 8) -> list[RecResult]:
        """Recognise horizontal text-line crops (BGR)."""
        results: list[RecResult | None] = [None] * len(crops)
        order = sorted(range(len(crops)), key=lambda i: crops[i].shape[1] / max(1, crops[i].shape[0]))
        for s in range(0, len(order), batch):
            idx = order[s:s + batch]
            max_ratio = max(320 / 48, max(crops[i].shape[1] / max(1, crops[i].shape[0]) for i in idx))
            width = min(int(math.ceil(self.img_h * max_ratio)), 3200)
            x = np.stack([self.prep(crops[i], width) for i in idx])
            out = self.sess.run(None, {self.sess.get_inputs()[0].name: x})[0]
            for j, i in enumerate(idx):
                results[i] = self.decode(out[j])
        return results  # type: ignore[return-value]

    def decode(self, probs: np.ndarray) -> RecResult:
        ids = probs.argmax(axis=1)
        mx = probs.max(axis=1)
        text, confs, prev = [], [], -1
        for t, k in enumerate(ids):
            if k != prev and k != 0:
                text.append(self.chars[k] if k < len(self.chars) else "")
                confs.append(float(mx[t]))
            prev = k
        return RecResult("".join(text), float(np.mean(confs)) if confs else 0.0)

    def best_orientation(self, crop: np.ndarray, candidates=("cw", "ccw")) -> tuple[RecResult, str]:
        """Try several 90-degree rotations of a crop, keep the most confident reading."""
        imgs, names = [], []
        for c in candidates:
            if c == "none":
                imgs.append(crop)
            elif c == "cw":
                imgs.append(cv2.rotate(crop, cv2.ROTATE_90_CLOCKWISE))
            elif c == "ccw":
                imgs.append(cv2.rotate(crop, cv2.ROTATE_90_COUNTERCLOCKWISE))
            elif c == "180":
                imgs.append(cv2.rotate(crop, cv2.ROTATE_180))
            names.append(c)
        res = self(imgs)
        best = max(range(len(res)), key=lambda i: res[i].conf * min(1.0, len(res[i].text) / 3))
        return res[best], names[best]
