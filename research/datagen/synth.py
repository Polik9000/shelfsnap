#!/usr/bin/env python3
"""Synthetic bookshelf generator with exact ground truth.

Every generated image comes with a JSON file listing every book: its exact
polygon, which catalog record it shows (or that it is outside the catalog /
has no visible title), orientation, reading direction, legibility and how much
of the title is hidden behind an occluding object.

The images are deterministic for a given seed *and* set of system fonts. The
generated images are committed to the repository, so the benchmark does not
depend on fonts installed on another machine.

Usage:
    python research/datagen/synth.py --out dataset/synthetic --split dev --count 12 --seed 1000
    python research/datagen/synth.py --out dataset/synthetic --split test --count 36 --seed 2000
"""
from __future__ import annotations

import argparse
import json
import math
import os
import random
import sys
from dataclasses import dataclass, field

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, os.path.dirname(__file__))
from books import CATALOG, OFF_CATALOG, PUBLISHERS  # noqa: E402

FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf",
    "/usr/share/fonts/truetype/freefont/FreeSansBold.ttf",
    "/usr/share/fonts/truetype/freefont/FreeSerifBold.ttf",
    "/usr/share/fonts/truetype/freefont/FreeSerif.ttf",
    "/usr/share/fonts/truetype/crosextra/Carlito-Bold.ttf",
    "/usr/share/fonts/truetype/crosextra/Caladea-Bold.ttf",
    "/usr/share/fonts/truetype/crosextra/Caladea-Regular.ttf",
    "/usr/share/fonts/opentype/inter/Inter-Black.otf",
    "/usr/share/fonts/opentype/inter/Inter-SemiBold.otf",
    "/usr/share/fonts/opentype/inter/Inter-Light.otf",
    "/usr/share/fonts/opentype/inter/InterDisplay-ExtraBold.otf",
]
FONTS = [f for f in FONT_CANDIDATES if os.path.exists(f)]

CONDITION_PROFILES = ["good", "dim", "sidelight", "blur", "perspective", "glare_warm"]

_font_cache: dict = {}


def font(path: str, size: int) -> ImageFont.FreeTypeFont:
    key = (path, size)
    if key not in _font_cache:
        _font_cache[key] = ImageFont.truetype(path, size)
    return _font_cache[key]


def text_size(path: str, size: int, text: str) -> tuple[int, int, tuple]:
    bb = font(path, size).getbbox(text)
    return bb[2] - bb[0], bb[3] - bb[1], bb


def fit_size(path: str, text: str, max_w: float, max_h: float, lo=5, hi=160) -> int:
    """Largest font size whose rendered text fits into max_w x max_h (0 if none)."""
    best = 0
    while lo <= hi:
        mid = (lo + hi) // 2
        w, h, _ = text_size(path, mid, text)
        if w <= max_w and h <= max_h:
            best = mid
            lo = mid + 1
        else:
            hi = mid - 1
    return best


def render_line(path: str, size: int, text: str, color) -> Image.Image:
    w, h, bb = text_size(path, size, text)
    img = Image.new("RGBA", (max(1, w + 4), max(1, h + 4)), (0, 0, 0, 0))
    ImageDraw.Draw(img).text((2 - bb[0], 2 - bb[1]), text, font=font(path, size), fill=color)
    return img


def hstack(images: list[Image.Image], gap: int) -> Image.Image:
    w = sum(i.width for i in images) + gap * (len(images) - 1)
    h = max(i.height for i in images)
    out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    x = 0
    for im in images:
        out.alpha_composite(im, (x, (h - im.height) // 2))
        x += im.width + gap
    return out


def vstack(images: list[Image.Image], gap: int, align="center") -> Image.Image:
    w = max(i.width for i in images)
    h = sum(i.height for i in images) + gap * (len(images) - 1)
    out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    y = 0
    for im in images:
        x = (w - im.width) // 2 if align == "center" else 0
        out.alpha_composite(im, (x, y))
        y += im.height + gap
    return out


def luminance(c) -> float:
    return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]


def random_spine_color(rng: random.Random):
    palettes = [
        (rng.randint(150, 250), rng.randint(20, 80), rng.randint(20, 70)),     # reds
        (rng.randint(10, 60), rng.randint(40, 110), rng.randint(100, 200)),    # blues
        (rng.randint(20, 70), rng.randint(90, 160), rng.randint(40, 90)),      # greens
        (rng.randint(220, 250), rng.randint(220, 245), rng.randint(200, 235)), # white/cream
        (rng.randint(15, 45), rng.randint(15, 45), rng.randint(15, 45)),       # black
        (rng.randint(200, 250), rng.randint(150, 210), rng.randint(20, 80)),   # yellow/orange
        (rng.randint(90, 150), rng.randint(60, 100), rng.randint(40, 70)),     # brown
        (rng.randint(120, 200), rng.randint(120, 200), rng.randint(120, 200)), # grey
        (rng.randint(100, 160), rng.randint(40, 90), rng.randint(110, 170)),   # purple
        (rng.randint(30, 80), rng.randint(140, 190), rng.randint(170, 220)),   # teal
    ]
    return rng.choice(palettes)


def contrast_color(rng: random.Random, base, low_contrast=False):
    lum = luminance(base)
    if low_contrast:
        delta = rng.randint(18, 35)
        sign = 1 if lum < 128 else -1
        return tuple(int(np.clip(c + sign * delta, 0, 255)) for c in base) + (255,)
    if lum > 140:
        choices = [(20, 20, 25), (110, 20, 25), (20, 40, 100), (30, 70, 40)]
    else:
        choices = [(245, 245, 240), (240, 215, 120), (250, 250, 250), (235, 200, 70)]
    return rng.choice(choices) + (255,)


@dataclass
class BookGT:
    polygon: list
    orientation: str
    text_direction: str | None
    book_id: str | None
    in_catalog: bool
    title_text: str | None
    author_text: str | None
    has_title: bool
    legibility: str
    font: str | None
    row: int
    tilt_deg: float
    layout: str
    occluded_text_fraction: float = 0.0
    duplicate_of_previous: bool = False
    title_mask: tuple | None = field(default=None, repr=False)  # (x0, y0, ndarray) in canvas coords


def make_spine(rng, length: int, thick: int, book: dict | None, standing: bool):
    """Render a spine in *reading* coordinates.

    The canvas is length x thick (long axis horizontal). For standing books it is
    later rotated so that the long axis becomes vertical. Returns RGBA image,
    title mask (L), and metadata."""
    base = random_spine_color(rng)
    arr = np.zeros((thick, length, 3), np.float32)
    arr[:, :] = base
    # cylindrical shading across the spine thickness + paper texture
    t = np.linspace(-1, 1, thick)[:, None]
    shade = 1.0 - 0.28 * (np.abs(t) ** 2.2) + rng.uniform(-0.04, 0.04) * t
    arr *= shade[:, :, None]
    arr += np.random.default_rng(rng.randint(0, 10**9)).normal(0, 3.5, arr.shape)
    img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8)).convert("RGBA")
    draw = ImageDraw.Draw(img)
    meta = dict(layout="blank", font=None, legibility="ok", has_title=False,
                title_text=None, author_text=None)
    title_mask = Image.new("L", img.size, 0)

    # decorative bands at both ends
    end_margin = int(length * rng.uniform(0.04, 0.09))
    if rng.random() < 0.45:
        band_c = contrast_color(rng, base)[:3] if rng.random() < 0.5 else random_spine_color(rng)
        bw = max(3, int(length * rng.uniform(0.03, 0.08)))
        off = int(length * rng.uniform(0.0, 0.05))
        draw.rectangle([off, 0, off + bw, thick], fill=band_c)
        draw.rectangle([length - off - bw, 0, length - off, thick], fill=band_c)
        end_margin = max(end_margin, off + bw + 4)

    if book is None:
        # book without any visible title: maybe a small decorative mark only
        if rng.random() < 0.5:
            c = contrast_color(rng, base)
            r = max(2, thick // 5)
            cx = length // 2
            draw.ellipse([cx - r, thick // 2 - r, cx + r, thick // 2 + r], fill=c)
        return img, title_mask, meta

    low_contrast = rng.random() < 0.07
    color = contrast_color(rng, base, low_contrast)
    title = book["title"]
    author = book["authors"][0]
    if rng.random() < 0.35:
        title = title.upper()
    if rng.random() < 0.3:
        author = author.upper()
    title_font = rng.choice(FONTS)
    author_font = title_font if rng.random() < 0.6 else rng.choice(FONTS)
    publisher = rng.choice(PUBLISHERS)

    avail_len = length - 2 * end_margin
    if standing:
        layout = rng.choices(["inline", "segments", "two_line", "stacked"],
                             weights=[0.38, 0.37, 0.15 if thick >= 46 else 0.0, 0.10 if thick >= 70 else 0.0])[0]
    else:
        layout = rng.choices(["inline", "segments"], weights=[0.5, 0.5])[0]
    meta.update(layout=layout, font=os.path.basename(title_font), has_title=True,
                title_text=book["title"], author_text=book["authors"][0])

    title_img = author_img = None
    if layout == "inline":
        th = thick * rng.uniform(0.45, 0.72)
        ts = max(5, fit_size(title_font, title, avail_len * 0.62, th))
        as_ = min(fit_size(author_font, author, avail_len * 0.34, th * 0.8), max(5, int(ts * 0.85)))
        title_img = render_line(title_font, ts, title, color)
        author_img = render_line(author_font, as_, author, color) if as_ >= 5 else None
        parts = [author_img, title_img] if (author_img and rng.random() < 0.5) else [title_img] + ([author_img] if author_img else [])
        block = hstack(parts, gap=max(8, int(avail_len * 0.05)))
        bx = end_margin + (avail_len - block.width) // 2
        by = (thick - block.height) // 2
        _paste_text(img, title_mask, block, (bx, by), title_img, parts)
        min_size = ts
    elif layout == "segments":
        th = thick * rng.uniform(0.42, 0.68)
        ts = max(5, fit_size(title_font, title, avail_len * 0.55, th))
        as_ = min(fit_size(author_font, author, avail_len * 0.28, th * 0.75), max(5, int(ts * 0.8)))
        title_img = render_line(title_font, ts, title, color)
        tx = end_margin + int(avail_len * 0.33) + (int(avail_len * 0.55) - title_img.width) // 2
        _paste_single(img, title_mask, title_img, (tx, (thick - title_img.height) // 2), is_title=True)
        if as_ >= 5:
            author_img = render_line(author_font, as_, author, color)
            _paste_single(img, title_mask, author_img, (end_margin, (thick - author_img.height) // 2), is_title=False)
        ps = min(fit_size(author_font, publisher, avail_len * 0.10, thick * 0.35), 30)
        if ps >= 5:
            pub = render_line(author_font, ps, publisher, color)
            img.alpha_composite(pub, (max(0, length - end_margin - pub.width), (thick - pub.height) // 2))
        min_size = ts
    elif layout == "two_line":
        th = thick * rng.uniform(0.32, 0.4)
        ts = max(5, fit_size(title_font, title, avail_len * 0.9, th))
        as_ = min(fit_size(author_font, author, avail_len * 0.6, th * 0.8), ts)
        title_img = render_line(title_font, ts, title, color)
        author_img = render_line(author_font, max(as_, 5), author, color)
        block = vstack([title_img, author_img], gap=max(2, int(thick * 0.06)))
        bx = end_margin + (avail_len - block.width) // 2
        by = (thick - block.height) // 2
        img.alpha_composite(block, (bx, by))
        title_mask.paste(255, (bx, by), title_img.getchannel("A").point(lambda v: 255 if v > 60 else 0))
        min_size = ts
    else:  # stacked horizontal words on a standing spine (rotated back later)
        words = title.split()
        if len(words) > 4:
            words = words[:4]
        # words are horizontal in the final (standing) image: in reading coords
        # (long axis horizontal) we render them rotated by +90.
        size = min(fit_size(title_font, w, thick * 0.82, avail_len / (len(words) + 2)) for w in words)
        size = max(size, 5)
        lines = [render_line(title_font, size, w, color) for w in words]
        block = vstack(lines, gap=max(2, size // 4))
        block = block.rotate(90, expand=True)
        bx = end_margin + int(avail_len * 0.1)
        by = (thick - block.height) // 2
        if by < 0:
            by = 0
        img.alpha_composite(block, (bx, by))
        title_mask.paste(255, (bx, by), block.getchannel("A").point(lambda v: 255 if v > 60 else 0))
        title_img = block
        min_size = size
        meta["layout"] = "stacked"

    # cap height in pixels of the title text decides basic legibility
    if low_contrast:
        meta["legibility"] = "low_contrast"
    elif min_size < 11:
        meta["legibility"] = "small"
    return img, title_mask, meta


def _paste_single(img, mask, piece, pos, is_title):
    img.alpha_composite(piece, pos)
    if is_title:
        mask.paste(255, pos, piece.getchannel("A").point(lambda v: 255 if v > 60 else 0))


def _paste_text(img, mask, block, pos, title_img, parts):
    img.alpha_composite(block, pos)
    # locate title piece inside block
    x = pos[0]
    gap = (block.width - sum(p.width for p in parts)) // max(1, len(parts) - 1) if len(parts) > 1 else 0
    for p in parts:
        if p is title_img:
            y = pos[1] + (block.height - p.height) // 2
            mask.paste(255, (x, y), p.getchannel("A").point(lambda v: 255 if v > 60 else 0))
        x += p.width + gap


def wood_texture(rng, w, h, base=None):
    base = base or rng.choice([(150, 105, 65), (110, 75, 45), (200, 170, 130), (235, 230, 220), (60, 45, 35)])
    g = np.random.default_rng(rng.randint(0, 10**9))
    arr = np.zeros((h, w, 3), np.float32) + base
    y = np.arange(h)[:, None]
    grain = np.sin(y / rng.uniform(2.5, 6.0) + g.normal(0, 0.6, (1, w)).cumsum(axis=1) * 0.02) * 9
    arr += grain[:, :, None]
    arr += g.normal(0, 4, arr.shape)
    return np.clip(arr, 0, 255).astype(np.uint8)


def pick_book(rng, recent: list):
    r = rng.random()
    if recent and r < 0.03 and not recent[-1].get("_copy"):
        copy = dict(recent[-1])
        copy["_copy"] = True
        return copy, True  # second copy of the same book
    if r < 0.80:
        i, t, a, l = rng.choice(CATALOG)
        return dict(id=i, title=t, authors=a, lang=l, in_catalog=True), False
    if r < 0.90:
        i, t, a, l = rng.choice(OFF_CATALOG)
        return dict(id=i, title=t, authors=a, lang=l, in_catalog=False), False
    return None, False  # no visible title


def rotate_points(pts, angle_deg, origin):
    a = math.radians(angle_deg)
    ca, sa = math.cos(a), math.sin(a)
    ox, oy = origin
    return [(ox + (x - ox) * ca - (y - oy) * sa, oy + (x - ox) * sa + (y - oy) * ca) for x, y in pts]


def place_standing(canvas: Image.Image, rng, x_left, y_bottom, w, h, book, row, books_out, dup):
    spine, tmask, meta = make_spine(rng, h, w, book, standing=True)
    direction = "ttb" if rng.random() < 0.65 else "btt"
    # reading coords -> standing: ttb = rotate clockwise
    if direction == "ttb":
        spine = spine.rotate(-90, expand=True)
        tmask = tmask.rotate(-90, expand=True)
    else:
        spine = spine.rotate(90, expand=True)
        tmask = tmask.rotate(90, expand=True)
    if meta["layout"] == "stacked":
        direction = "ltr"
    tilt = rng.uniform(-1.2, 1.2)
    # rotate around the bottom centre; PIL rotates counter-clockwise for positive angles
    rot = spine.rotate(-tilt, expand=True, resample=Image.BICUBIC)
    rmask = tmask.rotate(-tilt, expand=True, resample=Image.NEAREST)
    cx = x_left + w / 2
    rect = [(x_left, y_bottom - h), (x_left + w, y_bottom - h), (x_left + w, y_bottom), (x_left, y_bottom)]
    poly = rotate_points(rect, tilt, (cx, y_bottom))
    centre = rotate_points([(cx, y_bottom - h / 2)], tilt, (cx, y_bottom))[0]
    px, py = int(round(centre[0] - rot.width / 2)), int(round(centre[1] - rot.height / 2))
    canvas.alpha_composite(rot, (px, py)) if px >= 0 and py >= 0 else canvas.paste(rot, (px, py), rot)
    books_out.append(BookGT(
        polygon=[list(map(float, p)) for p in poly], orientation="vertical",
        text_direction=direction if meta["has_title"] else None,
        book_id=book["id"] if book else None, in_catalog=bool(book and book.get("in_catalog")),
        title_text=meta["title_text"], author_text=meta["author_text"], has_title=meta["has_title"],
        legibility=meta["legibility"], font=meta["font"], row=row, tilt_deg=round(tilt, 2),
        layout=meta["layout"], duplicate_of_previous=dup,
        title_mask=(px, py, np.array(rmask) > 0)))


def place_lying(canvas, rng, x_left, y_bottom, L, t, book, row, books_out, dup):
    spine, tmask, meta = make_spine(rng, L, t, book, standing=False)
    rect = [(x_left, y_bottom - t), (x_left + L, y_bottom - t), (x_left + L, y_bottom), (x_left, y_bottom)]
    canvas.alpha_composite(spine, (int(x_left), int(y_bottom - t)))
    books_out.append(BookGT(
        polygon=[list(map(float, p)) for p in rect], orientation="horizontal",
        text_direction="ltr" if meta["has_title"] else None,
        book_id=book["id"] if book else None, in_catalog=bool(book and book.get("in_catalog")),
        title_text=meta["title_text"], author_text=meta["author_text"], has_title=meta["has_title"],
        legibility=meta["legibility"], font=meta["font"], row=row, tilt_deg=0.0, layout=meta["layout"],
        duplicate_of_previous=dup, title_mask=(int(x_left), int(y_bottom - t), np.array(tmask) > 0)))


def build_row(canvas, rng, row, x0, x1, y_top, y_bottom, scale, books_out, recent):
    row_h = y_bottom - y_top
    x = x0 + rng.randint(0, 25)
    while x < x1 - 20:
        r = rng.random()
        if r < 0.06 and x1 - x > row_h * 0.9:
            # a stack of lying books (horizontal spines)
            L = int(rng.uniform(0.55, 0.85) * row_h)
            if x + L > x1:
                break
            yb = y_bottom
            for _ in range(rng.randint(2, 5)):
                t = int(rng.uniform(22, 55) * scale)
                if yb - t < y_top + 10:
                    break
                b, dup = pick_book(rng, recent)
                Lb = int(L * rng.uniform(0.88, 1.0))
                place_lying(canvas, rng, x + (L - Lb) // 2, yb, Lb, t, b, row, books_out, dup)
                if b:
                    recent.append(b)
                yb -= t
            x += L + rng.randint(2, 10)
            continue
        if r < 0.09:
            x += rng.randint(8, 40)  # gap
            continue
        w = int(rng.choice([rng.uniform(18, 34), rng.uniform(30, 52), rng.uniform(48, 85)]) * scale)
        h = int(rng.uniform(0.58, 0.96) * row_h)
        if x + w > x1:
            break
        b, dup = pick_book(rng, recent)
        place_standing(canvas, rng, x, y_bottom, w, h, b, row, books_out, dup)
        if b:
            recent.append(b)
        x += w + rng.randint(0, 3)


def add_occluders(canvas: Image.Image, rng, rows, books):
    """Draw 1-2 objects in front of the books (plant pot, frame, mug)."""
    occ = Image.new("L", canvas.size, 0)
    d = ImageDraw.Draw(canvas)
    dm = ImageDraw.Draw(occ)
    for _ in range(rng.randint(1, 2)):
        (y_top, y_bottom) = rng.choice(rows)
        row_h = y_bottom - y_top
        w = int(rng.uniform(0.08, 0.2) * canvas.width)
        h = int(rng.uniform(0.25, 0.6) * row_h)
        x = rng.randint(0, canvas.width - w)
        kind = rng.choice(["pot", "frame", "box"])
        c = random_spine_color(rng)
        if kind == "pot":
            poly = [(x, y_bottom - h), (x + w, y_bottom - h), (x + int(w * 0.85), y_bottom), (x + int(w * 0.15), y_bottom)]
            d.polygon(poly, fill=c)
            dm.polygon(poly, fill=255)
            # leaves
            for _ in range(6):
                lx = x + rng.randint(0, w)
                ly = y_bottom - h - rng.randint(5, int(row_h * 0.35))
                rr = rng.randint(8, 22)
                d.ellipse([lx - rr, ly - rr // 2, lx + rr, ly + rr // 2], fill=(40, rng.randint(100, 150), 50))
                dm.ellipse([lx - rr, ly - rr // 2, lx + rr, ly + rr // 2], fill=255)
        elif kind == "frame":
            d.rectangle([x, y_bottom - h, x + w, y_bottom], fill=(30, 30, 30))
            d.rectangle([x + 8, y_bottom - h + 8, x + w - 8, y_bottom - 8], fill=(200, 190, 170))
            dm.rectangle([x, y_bottom - h, x + w, y_bottom], fill=255)
        else:
            d.rectangle([x, y_bottom - h, x + w, y_bottom], fill=c)
            dm.rectangle([x, y_bottom - h, x + w, y_bottom], fill=255)
    occ_arr = np.array(occ) > 0
    for b in books:
        if not b.title_mask:
            continue
        px, py, m = b.title_mask
        H, W = occ_arr.shape
        ys, xs = np.nonzero(m)
        if len(xs) == 0:
            continue
        gx, gy = xs + px, ys + py
        ok = (gx >= 0) & (gx < W) & (gy >= 0) & (gy < H)
        hidden = occ_arr[gy[ok], gx[ok]].sum()
        b.occluded_text_fraction = round(float(hidden) / max(1, len(xs)), 3)


def apply_conditions(img: np.ndarray, rng, profile: str, books):
    H, W = img.shape[:2]
    out = img.astype(np.float32)
    tags = [profile]
    if profile == "dim":
        out *= rng.uniform(0.3, 0.45)
        out += np.random.default_rng(rng.randint(0, 10**9)).normal(0, 4.5, out.shape)
    elif profile == "sidelight":
        g = np.linspace(rng.uniform(0.25, 0.4), rng.uniform(1.0, 1.15), W)[None, :, None]
        if rng.random() < 0.5:
            g = g[:, ::-1]
        out *= g
    elif profile == "blur":
        k = rng.choice([5, 7, 9])
        if rng.random() < 0.5:
            out = cv2.GaussianBlur(out, (k, k), 0)
            tags.append("gaussian_blur")
        else:
            kern = np.zeros((k, k), np.float32)
            kern[k // 2, :] = 1.0 / k
            out = cv2.filter2D(out, -1, kern)
            tags.append("motion_blur")
    elif profile == "glare_warm":
        yy, xx = np.mgrid[0:H, 0:W]
        cx, cy = rng.uniform(0.2, 0.8) * W, rng.uniform(0.2, 0.6) * H
        r = rng.uniform(0.15, 0.3) * W
        glare = np.exp(-(((xx - cx) ** 2 + (yy - cy) ** 2) / (2 * r * r)))[:, :, None]
        out = out * (1 - 0.55 * glare) + 255 * 0.55 * glare
        out *= np.array([1.08, 1.0, 0.82])[None, None, :]
        vign = 1 - 0.35 * (((xx - W / 2) / (W / 2)) ** 2 + ((yy - H / 2) / (H / 2)) ** 2)[:, :, None] / 2
        out *= vign
    out = np.clip(out, 0, 255).astype(np.uint8)

    H_mat = None
    if profile == "perspective" or rng.random() < 0.25:
        j = 0.07 if profile == "perspective" else 0.03
        src = np.float32([[0, 0], [W, 0], [W, H], [0, H]])
        dst = src + np.float32([[rng.uniform(-j, j) * W, rng.uniform(-j, j) * H] for _ in range(4)])
        H_mat = cv2.getPerspectiveTransform(src, dst)
        out = cv2.warpPerspective(out, H_mat, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        if profile != "perspective":
            tags.append("mild_perspective")
        for b in books:
            p = np.float32(b.polygon).reshape(-1, 1, 2)
            b.polygon = cv2.perspectiveTransform(p, H_mat).reshape(-1, 2).tolist()
    # sensor noise always
    noise = np.random.default_rng(rng.randint(0, 10**9)).normal(0, rng.uniform(1.5, 4), out.shape)
    out = np.clip(out.astype(np.float32) + noise, 0, 255).astype(np.uint8)
    return out, tags


def generate(seed: int, profile: str, idx: int, split: str):
    rng = random.Random(seed)
    np.random.seed(seed % (2**32))
    portrait = rng.random() < 0.35
    W, H = (1200, 1600) if portrait else (1600, 1200)
    n_rows = rng.choice([2, 3]) if portrait else rng.choice([1, 2, 2])
    scale = rng.uniform(0.75, 1.25) * (0.85 if n_rows == 3 else 1.0)
    back = wood_texture(rng, W, H)
    canvas = Image.fromarray(back).convert("RGBA")
    board_h = int(rng.uniform(26, 42))
    margin_top = int(H * rng.uniform(0.03, 0.08))
    usable = H - margin_top - board_h * n_rows - int(H * 0.03)
    row_h = usable // n_rows
    rows = []
    books: list[BookGT] = []
    recent: list = []
    board_base = rng.choice([(150, 105, 65), (110, 75, 45), (205, 175, 135), (238, 234, 226)])
    y = margin_top
    for r in range(n_rows):
        y_top, y_bottom = y, y + row_h
        rows.append((y_top, y_bottom))
        side = int(W * rng.uniform(0.0, 0.05))
        build_row(canvas, rng, r, side, W - side, y_top, y_bottom, scale, books, recent)
        board = wood_texture(rng, W, board_h, board_base)
        canvas.alpha_composite(Image.fromarray(board).convert("RGBA"), (0, y_bottom))
        ImageDraw.Draw(canvas).line([(0, y_bottom), (W, y_bottom)], fill=(240, 230, 210), width=2)
        y = y_bottom + board_h
    if rng.random() < 0.4:
        add_occluders(canvas, rng, rows, books)
    img = np.array(canvas.convert("RGB"))
    img, tags = apply_conditions(img, rng, profile, books)
    name = f"synth_{split}_{idx:03d}"
    gt_books = []
    for i, b in enumerate(books):
        poly = np.array(b.polygon)
        gt_books.append(dict(
            idx=i, polygon=[[round(x, 1), round(y, 1)] for x, y in poly.tolist()],
            bbox=[round(float(poly[:, 0].min()), 1), round(float(poly[:, 1].min()), 1),
                  round(float(poly[:, 0].max()), 1), round(float(poly[:, 1].max()), 1)],
            orientation=b.orientation, text_direction=b.text_direction, row=b.row,
            book_id=b.book_id, in_catalog=b.in_catalog, has_title=b.has_title,
            title_text=b.title_text, author_text=b.author_text, legibility=b.legibility,
            occluded_text_fraction=b.occluded_text_fraction, layout=b.layout, font=b.font,
            tilt_deg=b.tilt_deg, duplicate_of_previous=b.duplicate_of_previous,
        ))
    gt = dict(image=f"{name}.jpg", width=W, height=H, seed=seed, split=split, conditions=tags,
              n_rows=n_rows, rows=[dict(y_top=a, y_bottom=b) for a, b in rows], books=gt_books,
              generator="research/datagen/synth.py")
    return name, img, gt, rng.randint(60, 92)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--split", required=True)
    ap.add_argument("--count", type=int, required=True)
    ap.add_argument("--seed", type=int, required=True)
    args = ap.parse_args()
    out_dir = os.path.join(args.out, args.split)
    os.makedirs(out_dir, exist_ok=True)
    for i in range(args.count):
        profile = CONDITION_PROFILES[i % len(CONDITION_PROFILES)]
        name, img, gt, quality = generate(args.seed + i, profile, i, args.split)
        cv2.imwrite(os.path.join(out_dir, name + ".jpg"), cv2.cvtColor(img, cv2.COLOR_RGB2BGR),
                    [cv2.IMWRITE_JPEG_QUALITY, quality])
        gt["jpeg_quality"] = quality
        with open(os.path.join(out_dir, name + ".json"), "w", encoding="utf-8") as f:
            json.dump(gt, f, ensure_ascii=False, indent=1)
        print(name, profile, len(gt["books"]), "books")


if __name__ == "__main__":
    main()
