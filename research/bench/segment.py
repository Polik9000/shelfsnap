"""Spine segmentation methods compared in the benchmark.

* hough      - classical OpenCV baseline: shelf rows from long horizontal
               lines, spine boundaries from near-vertical Hough lines.
* textgroup  - group PP-OCR text boxes into books (union-find with geometric
               rules); spine polygon = padded hull of the text.
* hybrid     - textgroup + edge-separation test (a strong edge between two
               text boxes means two different books) + boundary refinement
               along 1-D gradient profiles + untitled spines from edges.

All methods return a list of Spine objects with a 4-point polygon (tl, tr,
br, bl in the spine's own frame) and the indices of the text boxes it owns.
Only numpy-level operations are used for textgroup/hybrid so that they can be
ported to TypeScript (app/src/pipeline/segment.ts).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import cv2
import numpy as np


@dataclass
class Box:
    pts: np.ndarray            # 4x2
    center: np.ndarray
    u: np.ndarray              # unit vector along the text line (reading axis)
    length: float              # extent along u
    thick: float               # extent across u
    vertical: bool             # text line runs vertically in the image


@dataclass
class Spine:
    polygon: np.ndarray        # 4x2 float32
    boxes: list = field(default_factory=list)
    orientation: str = "vertical"  # book standing (vertical spine) or lying
    has_text: bool = True


def make_box(pts) -> Box:
    pts = np.float32(pts)
    rect = cv2.minAreaRect(pts)
    (cx, cy), (w, h), ang = rect
    a = math.radians(ang)
    ex = np.array([math.cos(a), math.sin(a)], np.float32)
    ey = np.array([-math.sin(a), math.cos(a)], np.float32)
    if w >= h:
        u, length, thick = ex, w, h
    else:
        u, length, thick = ey, h, w
    if u[1] < 0 or (abs(u[1]) < 1e-6 and u[0] < 0):
        u = -u
    vertical = abs(u[1]) > abs(u[0])
    if not vertical and u[0] < 0:
        u = -u
    return Box(pts, np.array([cx, cy], np.float32), u, float(length), float(thick), vertical)


def gradient_maps(img: np.ndarray):
    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB).astype(np.float32)
    gx = np.zeros(img.shape[:2], np.float32)
    gy = np.zeros(img.shape[:2], np.float32)
    for c, w in ((0, 1.0), (1, 0.7), (2, 0.7)):
        ch = cv2.GaussianBlur(lab[:, :, c], (3, 3), 0)
        gx = np.maximum(gx, w * np.abs(cv2.Sobel(ch, cv2.CV_32F, 1, 0, ksize=3)) / 4)
        gy = np.maximum(gy, w * np.abs(cv2.Sobel(ch, cv2.CV_32F, 0, 1, ksize=3)) / 4)
    return gx, gy


def sample_strip(gmap: np.ndarray, origin, u, v, len_u: int, len_v: int):
    """Sample gmap on a grid origin + i*u + j*v (i<len_u rows, j<len_v cols)."""
    ii, jj = np.mgrid[0:max(1, len_u), 0:max(1, len_v)].astype(np.float32)
    xs = origin[0] + ii * u[0] + jj * v[0]
    ys = origin[1] + ii * u[1] + jj * v[1]
    return cv2.remap(gmap, xs, ys, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)


def directional_gradient(gx, gy, direction):
    """Magnitude of the gradient component along `direction` (unit vector)."""
    return np.abs(gx * direction[0]) + np.abs(gy * direction[1])


class UnionFind:
    def __init__(self, n):
        self.p = list(range(n))

    def find(self, a):
        while self.p[a] != a:
            self.p[a] = self.p[self.p[a]]
            a = self.p[a]
        return a

    def union(self, a, b):
        self.p[self.find(a)] = self.find(b)


def frame_extents(pts: np.ndarray, origin, u, v):
    d = pts - origin
    pu = d @ u
    pv = d @ v
    return float(pu.min()), float(pu.max()), float(pv.min()), float(pv.max())


def edge_between(gx, gy, b1: Box, b2: Box, thr: float, collinear: bool) -> float:
    """Strength of the most continuous straight edge between two text boxes
    (0..1 = share of the separator length lying on a strong edge).

    collinear=True: boxes follow each other along the text direction (e.g.
    author and title on one spine, or two books in different rows); the
    separator is perpendicular to the text. Otherwise the boxes are parallel
    neighbours and the separator runs parallel to the text. Book boundaries are
    long continuous edges, letters only produce short ones."""
    u = b1.u
    v = np.array([-u[1], u[0]], np.float32)
    d = b2.center - b1.center
    n = u if collinear else v
    if float(d @ n) < 0:
        n = -n
    t = np.array([-n[1], n[0]], np.float32)
    dist = float(d @ n)
    if dist < 1:
        return 0.0
    p1 = (b1.pts - b1.center) @ t
    p2 = (b2.pts - b1.center) @ t
    h1 = float(((b1.pts - b1.center) @ n).max())
    h2 = float(dist - ((b2.pts - b1.center) @ n).min())
    if collinear:
        # the separator must reach beyond the text on both sides: strokes of the
        # first/last letter only span the text height
        th = max(b1.thick, b2.thick)
        lo, hi = min(p1.min(), p2.min()) - 0.3 * th, max(p1.max(), p2.max()) + 0.3 * th
        s0, s1 = h1, dist - h2
    else:
        lo, hi = max(p1.min(), p2.min()), min(p1.max(), p2.max())
        if hi - lo < 6:
            return 0.0  # no common extent: cannot judge
        # unclipped boxes are ~0.3*thick larger than the text core on each side
        s0 = h1 - 0.3 * b1.thick
        s1 = dist - (h2 - 0.3 * b2.thick)
    if s1 - s0 < 2:
        return 0.0
    gmag = directional_gradient(gx, gy, n)
    strip = sample_strip(gmag, b1.center + n * s0 + t * lo, t, n, int(hi - lo), int(s1 - s0))
    if strip.size == 0:
        return 0.0
    strip = cv2.dilate(strip, np.ones((1, 3), np.uint8))  # tolerate 1 px wobble of a tilted edge
    colfrac = (strip > thr).mean(axis=0)
    return float(colfrac.max())


def group_text_boxes(img, raw_boxes, use_edges=True, edge_thr=18.0, merge_stacked=False):
    boxes = [make_box(b) for b in raw_boxes]
    n = len(boxes)
    uf = UnionFind(n)
    gx = gy = None
    if use_edges:
        gx, gy = gradient_maps(img)
    for i in range(n):
        bi = boxes[i]
        for j in range(i + 1, n):
            bj = boxes[j]
            if bi.vertical != bj.vertical:
                continue
            th = max(bi.thick, bj.thick)
            d = bj.center - bi.center
            along = abs(float(d @ bi.u))
            across = abs(float(d @ np.array([-bi.u[1], bi.u[0]])))
            same_line = across < 0.6 * th and along < (bi.length + bj.length) / 2 + 4.0 * th
            stacked = (along < 0.6 * max(bi.length, bj.length) and
                       across < (bi.thick + bj.thick) / 2 + 1.2 * th)
            if not (same_line or stacked):
                continue
            if stacked and not same_line and not (merge_stacked and use_edges):
                # parallel text lines are assumed to be two books unless we are
                # allowed to merge them when no edge separates them
                continue
            if use_edges and edge_between(gx, gy, bi, bj, edge_thr, same_line) > 0.6:
                continue
            uf.union(i, j)
    groups = {}
    for i in range(n):
        groups.setdefault(uf.find(i), []).append(i)
    return boxes, list(groups.values())


def group_frame(boxes: list[Box], idx: list[int]):
    pts = np.concatenate([boxes[i].pts for i in idx])
    rect = cv2.minAreaRect(pts)
    (cx, cy), (w, h), ang = rect
    a = math.radians(ang)
    ex = np.array([math.cos(a), math.sin(a)], np.float32)
    ey = np.array([-math.sin(a), math.cos(a)], np.float32)
    # the spine axis: for one-line groups the text direction, for stacked
    # horizontal words (narrow, tall group) the long axis of the group
    text_u = boxes[idx[0]].u
    u = ex if w >= h else ey
    if len(idx) == 1:
        u = text_u
    if u[1] < 0 or (abs(u[1]) < 1e-6 and u[0] < 0):
        u = -u
    if abs(u[1]) <= abs(u[0]) and u[0] < 0:
        u = -u
    v = np.array([-u[1], u[0]], np.float32)
    if v[0] < 0 or (abs(v[0]) < 1e-6 and v[1] < 0):
        v = -v
    return pts, np.array([cx, cy], np.float32), u, v


def refine_spines(img, boxes, groups, gx=None, gy=None):
    if gx is None:
        gx, gy = gradient_maps(img)
    H, W = img.shape[:2]
    spines = []
    frames = [group_frame(boxes, g) for g in groups]
    for gi, g in enumerate(groups):
        pts, c, u, v = frames[gi]
        a0, a1, b0, b1 = frame_extents(pts, c, u, v)
        thick = b1 - b0
        length = a1 - a0
        # neighbours limit the across-axis search
        lim_lo, lim_hi = b0 - max(14.0, 1.2 * thick), b1 + max(14.0, 1.2 * thick)
        for gj, (pts2, c2, u2, v2) in enumerate(frames):
            if gj == gi:
                continue
            d = pts2 - c
            pu, pv = d @ u, d @ v
            if pu.max() < a0 - 0.2 * length or pu.min() > a1 + 0.2 * length:
                continue
            if pv.min() >= b1:
                lim_hi = min(lim_hi, (b1 + pv.min()) / 2 + 0.5)
            elif pv.max() <= b0:
                lim_lo = max(lim_lo, (b0 + pv.max()) / 2 - 0.5)
        # across-axis boundaries: profile of the gradient along v, averaged along u
        gv = directional_gradient(gx, gy, v)
        n_v = int(lim_hi - lim_lo) + 1
        n_u = max(2, int(length))
        strip = sample_strip(gv, c + u * a0 + v * lim_lo, u, v, n_u, n_v)
        prof = np.median(strip, axis=0) * 0.5 + strip.mean(axis=0) * 0.5
        left_rng = prof[: max(1, int(b0 - lim_lo))]
        right_off = int(b1 - lim_lo) + 1
        right_rng = prof[right_off:]
        left = lim_lo + (int(np.argmax(left_rng)) if left_rng.size else 0)
        right = lim_lo + right_off + (int(np.argmax(right_rng)) if right_rng.size else 0)
        if left_rng.size and left_rng.max() < 6:
            left = b0 - 0.35 * thick
        if right_rng.size and right_rng.max() < 6:
            right = b1 + 0.35 * thick
        # along-axis boundaries (book top / bottom or ends of a lying book)
        gu = directional_gradient(gx, gy, u)
        ext = max(20.0, 0.6 * length)
        n_a = int(length + 2 * ext)
        strip2 = sample_strip(gu, c + u * (a0 - ext) + v * left, u, v, n_a, max(2, int(right - left)))
        prof2 = strip2.mean(axis=1)  # along u
        top_rng = prof2[: int(ext)]
        bot_rng = prof2[int(ext + length):]
        # choose the edge closest to the text among strong ones
        top = a0 - ext + _strong_closest(top_rng, from_end=True)
        bottom = a0 + length + _strong_closest(bot_rng, from_end=False)
        corners = [c + u * top + v * left, c + u * top + v * right,
                   c + u * bottom + v * right, c + u * bottom + v * left]
        poly = np.float32(corners)
        poly[:, 0] = np.clip(poly[:, 0], 0, W - 1)
        poly[:, 1] = np.clip(poly[:, 1], 0, H - 1)
        orient = "vertical" if abs(u[1]) > abs(u[0]) else "horizontal"
        spines.append(Spine(_order_tl(poly), list(g), orient, True))
    return spines


def _strong_closest(profile: np.ndarray, from_end: bool) -> float:
    """Position of a strong edge closest to the text (profile is ordered away
    from or towards the text)."""
    if profile.size == 0:
        return 0.0
    p = cv2.GaussianBlur(profile.reshape(-1, 1).astype(np.float32), (1, 5), 0).ravel()
    thr = max(8.0, 0.55 * float(p.max()))
    idx = np.nonzero(p >= thr)[0]
    if idx.size == 0:
        return float(len(p) - 1) if not from_end else 0.0
    return float(idx.max() if from_end else idx.min())


def _order_tl(poly: np.ndarray) -> np.ndarray:
    # keep tl,tr,br,bl ordering relative to the image for evaluation/cropping
    s = poly.sum(axis=1)
    d = np.diff(poly, axis=1).ravel()
    tl = poly[np.argmin(s)]
    br = poly[np.argmax(s)]
    tr = poly[np.argmin(d)]
    bl = poly[np.argmax(d)]
    out = np.float32([tl, tr, br, bl])
    if len({tuple(p) for p in out.tolist()}) < 4:
        return poly
    return out


def textgroup_polygons(boxes, groups, pad=0.25):
    spines = []
    for g in groups:
        pts, c, u, v = group_frame(boxes, g)
        a0, a1, b0, b1 = frame_extents(pts, c, u, v)
        t = (b1 - b0) * pad
        l = (a1 - a0) * 0.08
        corners = np.float32([c + u * (a0 - l) + v * (b0 - t), c + u * (a0 - l) + v * (b1 + t),
                              c + u * (a1 + l) + v * (b1 + t), c + u * (a1 + l) + v * (b0 - t)])
        orient = "vertical" if abs(u[1]) > abs(u[0]) else "horizontal"
        spines.append(Spine(_order_tl(corners), list(g), orient, True))
    return spines


def untitled_spines(img, spines, gx, gy, min_w=14, max_w=110):
    """Find book spines without any text between/next to text spines in the same
    row using long vertical edges. Returns additional Spine objects."""
    vert = [s for s in spines if s.orientation == "vertical"]
    if len(vert) < 3:
        return []
    extra = []
    H, W = img.shape[:2]
    # cluster spines into rows by their bottom y
    bottoms = np.array([max(p[1] for p in s.polygon) for s in vert])
    tops = np.array([min(p[1] for p in s.polygon) for s in vert])
    order = np.argsort(bottoms)
    rows, cur = [], [order[0]]
    for k in order[1:]:
        if bottoms[k] - bottoms[cur[-1]] < 0.08 * H:
            cur.append(k)
        else:
            rows.append(cur)
            cur = [k]
    rows.append(cur)
    for row in rows:
        if len(row) < 3:
            continue
        yb = float(np.median(bottoms[row]))
        yt = float(np.percentile(tops[row], 30))
        band_h = yb - yt
        if band_h < 40:
            continue
        xs = sorted(row, key=lambda k: min(p[0] for p in vert[k].polygon))
        intervals = []
        for a, b in zip(xs, xs[1:]):
            x0 = max(p[0] for p in vert[a].polygon)
            x1 = min(p[0] for p in vert[b].polygon)
            if x1 - x0 >= min_w:
                intervals.append((x0, x1))
        for x0, x1 in intervals:
            y0, y1 = int(yt + 0.25 * band_h), int(yb - 0.1 * band_h)
            seg = gx[y0:y1, int(x0):int(x1)]
            if seg.size == 0:
                continue
            col = (seg > 14).mean(axis=0)
            cuts = [0] + [i for i in range(1, len(col) - 1)
                          if col[i] > 0.5 and col[i] >= col[i - 1] and col[i] >= col[i + 1]] + [len(col) - 1]
            merged = [cuts[0]]
            for cpos in cuts[1:]:
                if cpos - merged[-1] >= min_w:
                    merged.append(cpos)
            for a, b in zip(merged, merged[1:]):
                w = b - a
                if not (min_w <= w <= max_w):
                    continue
                inner = gx[y0:y1, int(x0) + a + 3:int(x0) + b - 3]
                # a spine is fairly uniform inside; background gaps have no long edges at both sides
                if inner.size and (inner > 14).mean() > 0.35:
                    continue
                if col[a] < 0.5 and col[b] < 0.5:
                    continue
                xa, xb = x0 + a, x0 + b
                ytop = _column_top(gy, int(xa), int(xb), int(yt - 0.6 * band_h), int(yt + 0.4 * band_h))
                poly = np.float32([[xa, ytop], [xb, ytop], [xb, yb], [xa, yb]])
                extra.append(Spine(poly, [], "vertical", False))
    return extra


def _column_top(gy, x0, x1, y_lo, y_hi):
    H = gy.shape[0]
    y_lo, y_hi = max(0, y_lo), min(H - 1, y_hi)
    if x1 - x0 < 3 or y_hi <= y_lo:
        return y_lo
    prof = gy[y_lo:y_hi, x0 + 2:x1 - 2].mean(axis=1)
    return y_lo + int(np.argmax(prof))


# --------------------------------------------------------------- hough ---

def segment_hough(img: np.ndarray):
    """Classical OpenCV baseline (no OCR information)."""
    H, W = img.shape[:2]
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    gray = cv2.createCLAHE(2.0, (8, 8)).apply(gray)
    edges = cv2.Canny(gray, 50, 150)
    lines = cv2.HoughLinesP(edges, 1, np.pi / 180, 120, minLineLength=int(0.35 * W), maxLineGap=25)
    ys = []
    if lines is not None:
        for x1, y1, x2, y2 in lines.reshape(-1, 4):
            if abs(y2 - y1) < 0.15 * abs(x2 - x1):
                ys.append((y1 + y2) / 2)
    ys = sorted(ys)
    seps = []
    for y in ys:
        if not seps or y - seps[-1][-1] > 0.04 * H:
            seps.append([y])
        else:
            seps[-1].append(y)
    cut = [0.0] + [float(np.mean(s)) for s in seps] + [float(H)]
    bands = [(a, b) for a, b in zip(cut, cut[1:]) if b - a > 0.12 * H]
    spines = []
    for (ya, yb) in bands:
        band = gray[int(ya):int(yb)]
        e = cv2.Canny(band, 40, 120)
        bh = band.shape[0]
        vl = cv2.HoughLinesP(e, 1, np.pi / 180, 40, minLineLength=int(0.3 * bh), maxLineGap=int(0.05 * bh) + 2)
        xs = []
        if vl is not None:
            for x1, y1, x2, y2 in vl.reshape(-1, 4):
                if abs(x2 - x1) < 0.12 * abs(y2 - y1):
                    xs.append(((x1 + x2) / 2, abs(y2 - y1)))
        if not xs:
            continue
        xs.sort()
        clusters = []
        for x, l in xs:
            if clusters and x - clusters[-1][0][-1] < 7:
                clusters[-1][0].append(x)
                clusters[-1][1] += l
            else:
                clusters.append([[x], l])
        bx = [float(np.mean(c[0])) for c in clusters if c[1] > 0.35 * bh]
        gyb = np.abs(cv2.Sobel(band.astype(np.float32), cv2.CV_32F, 0, 1, ksize=3))
        for a, b in zip(bx, bx[1:]):
            if 12 <= b - a <= 0.25 * W:
                prof = gyb[: int(0.6 * bh), int(a) + 2:int(b) - 2].mean(axis=1) if b - a > 6 else None
                top = int(np.argmax(prof)) if prof is not None and prof.size else 0
                poly = np.float32([[a, ya + top], [b, ya + top], [b, yb], [a, yb]])
                spines.append(Spine(poly, [], "vertical", False))
    return spines


def assign_boxes(spines, boxes):
    """Assign text boxes to spines by centre containment (used for hough)."""
    for i, b in enumerate(boxes):
        c = (float(b.center[0]), float(b.center[1]))
        for s in spines:
            if cv2.pointPolygonTest(s.polygon.reshape(-1, 1, 2), c, False) >= 0:
                s.boxes.append(i)
                s.has_text = True
                break
    return spines


def merge_by_match(spines_out: list[dict], match_fn, gain: float = 0.1, min_conf: float = 0.45):
    """Catalogue-driven merging: parallel neighbouring spines whose combined text
    gives a clearly more confident match than each part are merged into one book
    (e.g. "BEILAGEN" / "Haus der" / "Abgeordneten" stacked on one hard-cover spine).

    spines_out: dicts with polygon (4x2), text, conf, best_id, best_key, has_text."""
    def geom(p):
        p = np.float32(p)
        (cx, cy), (w, h), ang = cv2.minAreaRect(p)
        a = math.radians(ang)
        ex = np.array([math.cos(a), math.sin(a)], np.float32)
        ey = np.array([-math.sin(a), math.cos(a)], np.float32)
        return np.array([cx, cy], np.float32), (ex, w, h) if w >= h else (ey, h, w)

    cache = {}

    def m_cached(t):
        if t not in cache:
            cache[t] = match_fn(t)
        return cache[t]

    changed = True
    items = [dict(s) for s in spines_out]
    while changed:
        changed = False
        best = None
        for i in range(len(items)):
            a = items[i]
            if not a["text"] or a["conf"] >= 0.75:
                continue
            ca, (ua, la, wa) = geom(a["polygon"])
            va = np.array([-ua[1], ua[0]], np.float32)
            for j in range(i + 1, len(items)):
                b = items[j]
                if not b["text"] or b["conf"] >= 0.75:
                    continue
                cb, (ub, lb, wb) = geom(b["polygon"])
                if abs(float(ua @ ub)) < 0.95:
                    continue
                d = cb - ca
                if abs(float(d @ va)) > 1.8 * max(wa, wb) or abs(float(d @ ua)) > 0.5 * max(la, lb):
                    continue
                first, second = (a, b) if float(d @ va) >= 0 else (b, a)
                text = first["text"] + " " + second["text"]
                m = m_cached(text)
                if m["confidence"] >= min_conf and m["confidence"] > max(a["conf"], b["conf"]) + gain:
                    if best is None or m["confidence"] > best[0]:
                        best = (m["confidence"], i, j, text, m)
        if best:
            conf, i, j, text, m = best
            pts = np.concatenate([np.float32(items[i]["polygon"]), np.float32(items[j]["polygon"])])
            poly = cv2.boxPoints(cv2.minAreaRect(pts))
            rec = m["candidates"][0]["record"]
            merged = dict(items[i], polygon=_order_tl(np.float32(poly)).tolist(), text=text, conf=conf, best_id=rec["id"],
                          best_key=m.get("best_key"), merged=True)
            merged["best_key"] = __import__("matcher").work_key(rec["title"], rec.get("authors", []))
            items = [x for k, x in enumerate(items) if k not in (i, j)] + [merged]
            changed = True
    return items
