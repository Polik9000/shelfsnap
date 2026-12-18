"""Shared helpers for the ShelfSnap benchmark."""
from __future__ import annotations

import glob
import json
import os
import sys

import cv2
import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DATASET = os.path.join(ROOT, "dataset")
MODELS = os.environ.get("SHELFSNAP_MODELS", "/home/user/models")

sys.path.insert(0, os.path.join(ROOT, "research", "datagen"))
from books import CATALOG, OFF_CATALOG  # noqa: E402


def load_split(split: str) -> list[dict]:
    items = []
    for path in sorted(glob.glob(os.path.join(DATASET, "synthetic", split, "*.json"))):
        gt = json.load(open(path, encoding="utf-8"))
        gt["path"] = os.path.join(os.path.dirname(path), gt["image"])
        items.append(gt)
    return items


def load_catalog() -> list[dict]:
    path = os.path.join(DATASET, "catalog", "test_catalog.json")
    return json.load(open(path, encoding="utf-8"))["records"]


def record_by_id() -> dict:
    recs = {r["id"]: r for r in load_catalog()}
    for i, t, a, l in OFF_CATALOG:
        recs[i] = dict(id=i, title=t, authors=a, lang=l)
    return recs


def poly_area(p: np.ndarray) -> float:
    return float(cv2.contourArea(np.float32(p)))


def poly_iou(a, b) -> float:
    a = np.float32(a)
    b = np.float32(b)
    # convex polygons: make sure they are convex hulls
    a = cv2.convexHull(a).reshape(-1, 2)
    b = cv2.convexHull(b).reshape(-1, 2)
    inter, _ = cv2.intersectConvexConvex(a, b)
    if inter <= 0:
        return 0.0
    union = poly_area(a) + poly_area(b) - inter
    return float(inter / union) if union > 0 else 0.0


def point_in_poly(pt, poly) -> bool:
    return cv2.pointPolygonTest(np.float32(poly).reshape(-1, 1, 2), (float(pt[0]), float(pt[1])), False) >= 0


def crop_polygon(img: np.ndarray, poly, vertical: bool) -> np.ndarray:
    """Perspective-crop a book polygon (tl,tr,br,bl order) to an upright rectangle."""
    p = np.float32(poly)
    w = int(max(np.linalg.norm(p[0] - p[1]), np.linalg.norm(p[3] - p[2])))
    h = int(max(np.linalg.norm(p[0] - p[3]), np.linalg.norm(p[1] - p[2])))
    w, h = max(w, 4), max(h, 4)
    M = cv2.getPerspectiveTransform(p, np.float32([[0, 0], [w, 0], [w, h], [0, h]]))
    return cv2.warpPerspective(img, M, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)


def greedy_match(gt_polys: list, pred_polys: list, thr: float = 0.5, mode: str = "iou"):
    """Return list of (gt_idx, pred_idx) matches.

    mode="iou": IoU >= thr; mode="center": centre of the prediction lies in the GT
    polygon and the GT centre lies in the prediction (one-to-one)."""
    pairs = []
    for gi, g in enumerate(gt_polys):
        gc = np.mean(np.float32(g), axis=0)
        for pi, p in enumerate(pred_polys):
            if mode == "iou":
                s = poly_iou(g, p)
                if s >= thr:
                    pairs.append((s, gi, pi))
            else:
                pc = np.mean(np.float32(p), axis=0)
                if point_in_poly(pc, g) and point_in_poly(gc, p):
                    pairs.append((poly_iou(g, p) + 1e-3, gi, pi))
    pairs.sort(reverse=True)
    used_g, used_p, out = set(), set(), []
    for s, gi, pi in pairs:
        if gi in used_g or pi in used_p:
            continue
        used_g.add(gi)
        used_p.add(pi)
        out.append((gi, pi))
    return out
