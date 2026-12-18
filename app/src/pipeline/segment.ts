/**
 * Spine segmentation ("hybrid" method from research/bench/segment.py):
 *   1. group recognised text boxes into books (collinear boxes merge unless a
 *      strong straight edge separates them; parallel boxes = different books),
 *   2. refine every book's boundaries along 1-D gradient profiles,
 *   3. add untitled spines found between titled ones from long vertical edges.
 */
import { minAreaRect, type Pt, type Quad, type RGBImage } from './geometry';

export interface Vec { x: number; y: number }

export interface SegBox {
  pts: Pt[];
  cx: number;
  cy: number;
  u: Vec; // along the text line
  length: number;
  thick: number;
  vertical: boolean;
}

export interface SpineSeg {
  polygon: Quad;
  boxes: number[];
  orientation: 'vertical' | 'horizontal';
  hasText: boolean;
  /** spine axis (for ordering text) */
  u: Vec;
  v: Vec;
  cx: number;
  cy: number;
}

const dot = (ax: number, ay: number, b: Vec) => ax * b.x + ay * b.y;

export function makeBox(pts: Pt[]): SegBox {
  const r = minAreaRect(pts);
  const ex = { x: Math.cos(r.angle), y: Math.sin(r.angle) };
  const ey = { x: -Math.sin(r.angle), y: Math.cos(r.angle) };
  let u: Vec, length: number, thick: number;
  if (r.w >= r.h) {
    u = ex; length = r.w; thick = r.h;
  } else {
    u = ey; length = r.h; thick = r.w;
  }
  if (u.y < 0 || (Math.abs(u.y) < 1e-6 && u.x < 0)) u = { x: -u.x, y: -u.y };
  const vertical = Math.abs(u.y) > Math.abs(u.x);
  if (!vertical && u.x < 0) u = { x: -u.x, y: -u.y };
  return { pts, cx: r.cx, cy: r.cy, u, length, thick, vertical };
}

// ------------------------------------------------------------ gradients ---

export interface Gradients { gx: Float32Array; gy: Float32Array; w: number; h: number }

function srgbToLinear(c: number) {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
const LIN = new Float32Array(256).map((_, i) => srgbToLinear(i));
const fLab = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

/** 8-bit Lab like cv2.COLOR_RGB2LAB (L*255/100, a+128, b+128). */
export function toLab(img: RGBImage): [Float32Array, Float32Array, Float32Array] {
  const n = img.width * img.height;
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  const d = img.data;
  for (let i = 0, p = 0; p < n; i += 3, p++) {
    const r = LIN[d[i]], g = LIN[d[i + 1]], b = LIN[d[i + 2]];
    const X = (0.412453 * r + 0.35758 * g + 0.180423 * b) / 0.950456;
    const Y = 0.212671 * r + 0.71516 * g + 0.072169 * b;
    const Z = (0.019334 * r + 0.119193 * g + 0.950227 * b) / 1.088754;
    const fx = fLab(X), fy = fLab(Y), fz = fLab(Z);
    const l = Y > 0.008856 ? 116 * fy - 16 : 903.3 * Y;
    L[p] = (l * 255) / 100;
    A[p] = 500 * (fx - fy) + 128;
    B[p] = 200 * (fy - fz) + 128;
  }
  return [L, A, B];
}

const refl = (i: number, n: number) => (i < 0 ? -i : i >= n ? 2 * n - 2 - i : i); // BORDER_REFLECT_101

function blur3(src: Float32Array, w: number, h: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      tmp[row + x] = 0.25 * src[row + refl(x - 1, w)] + 0.5 * src[row + x] + 0.25 * src[row + refl(x + 1, w)];
    }
  }
  for (let y = 0; y < h; y++) {
    const r0 = refl(y - 1, h) * w, r1 = y * w, r2 = refl(y + 1, h) * w;
    for (let x = 0; x < w; x++) out[r1 + x] = 0.25 * tmp[r0 + x] + 0.5 * tmp[r1 + x] + 0.25 * tmp[r2 + x];
  }
  return out;
}

export function gradientMaps(img: RGBImage): Gradients {
  const { width: w, height: h } = img;
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const chans = toLab(img);
  const weights = [1, 0.7, 0.7];
  chans.forEach((raw, ci) => {
    const c = blur3(raw, w, h);
    const wt = weights[ci] / 4;
    for (let y = 0; y < h; y++) {
      const ym = refl(y - 1, h) * w, y0 = y * w, yp = refl(y + 1, h) * w;
      for (let x = 0; x < w; x++) {
        const xm = refl(x - 1, w), xp = refl(x + 1, w);
        const sx = (c[ym + xp] - c[ym + xm]) + 2 * (c[y0 + xp] - c[y0 + xm]) + (c[yp + xp] - c[yp + xm]);
        const sy = (c[yp + xm] - c[ym + xm]) + 2 * (c[yp + x] - c[ym + x]) + (c[yp + xp] - c[ym + xp]);
        const ax = Math.abs(sx) * wt, ay = Math.abs(sy) * wt;
        if (ax > gx[y0 + x]) gx[y0 + x] = ax;
        if (ay > gy[y0 + x]) gy[y0 + x] = ay;
      }
    }
  });
  return { gx, gy, w, h };
}

function sampleBilinear(g: Float32Array, w: number, h: number, x: number, y: number): number {
  if (x < -1 || y < -1 || x > w || y > h) return 0;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const at = (xx: number, yy: number) => (xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : g[yy * w + xx]);
  return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
}

/** strip[i][j] = |gradient along dir| at origin + i*a + j*b (rows i < nA, cols j < nB). */
function sampleStrip(G: Gradients, dir: Vec, ox: number, oy: number, a: Vec, b: Vec, nA: number, nB: number): Float32Array[] {
  nA = Math.max(1, Math.floor(nA));
  nB = Math.max(1, Math.floor(nB));
  const rows: Float32Array[] = [];
  const dx = Math.abs(dir.x), dy = Math.abs(dir.y);
  for (let i = 0; i < nA; i++) {
    const r = new Float32Array(nB);
    for (let j = 0; j < nB; j++) {
      const x = ox + i * a.x + j * b.x;
      const y = oy + i * a.y + j * b.y;
      r[j] = sampleBilinear(G.gx, G.w, G.h, x, y) * dx + sampleBilinear(G.gy, G.w, G.h, x, y) * dy;
    }
    rows.push(r);
  }
  return rows;
}

// ------------------------------------------------------------- grouping ---

function extentAlong(pts: Pt[], ox: number, oy: number, d: Vec): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const [x, y] of pts) {
    const p = dot(x - ox, y - oy, d);
    if (p < lo) lo = p;
    if (p > hi) hi = p;
  }
  return [lo, hi];
}

export function edgeBetween(G: Gradients, b1: SegBox, b2: SegBox, thr: number, collinear: boolean): number {
  const u = b1.u;
  const v = { x: -u.y, y: u.x };
  const dx = b2.cx - b1.cx, dy = b2.cy - b1.cy;
  let n = collinear ? u : v;
  if (dot(dx, dy, n) < 0) n = { x: -n.x, y: -n.y };
  const t = { x: -n.y, y: n.x };
  const dist = dot(dx, dy, n);
  if (dist < 1) return 0;
  const [p1lo, p1hi] = extentAlong(b1.pts, b1.cx, b1.cy, t);
  const [p2lo, p2hi] = extentAlong(b2.pts, b1.cx, b1.cy, t);
  const h1 = extentAlong(b1.pts, b1.cx, b1.cy, n)[1];
  const h2 = dist - extentAlong(b2.pts, b1.cx, b1.cy, n)[0];
  let lo: number, hi: number, s0: number, s1: number;
  if (collinear) {
    const th = Math.max(b1.thick, b2.thick);
    lo = Math.min(p1lo, p2lo) - 0.3 * th;
    hi = Math.max(p1hi, p2hi) + 0.3 * th;
    s0 = h1;
    s1 = dist - h2;
  } else {
    lo = Math.max(p1lo, p2lo);
    hi = Math.min(p1hi, p2hi);
    if (hi - lo < 6) return 0;
    s0 = h1 - 0.3 * b1.thick;
    s1 = dist - (h2 - 0.3 * b2.thick);
  }
  if (s1 - s0 < 2) return 0;
  const ox = b1.cx + n.x * s0 + t.x * lo;
  const oy = b1.cy + n.y * s0 + t.y * lo;
  const strip = sampleStrip(G, n, ox, oy, t, n, hi - lo, s1 - s0);
  const nCols = strip[0].length;
  let best = 0;
  for (let j = 0; j < nCols; j++) {
    let cnt = 0;
    for (const row of strip) {
      // 1x3 dilation: tolerate 1px wobble of a tilted edge
      const m = Math.max(row[j], j > 0 ? row[j - 1] : -Infinity, j < nCols - 1 ? row[j + 1] : -Infinity);
      if (m > thr) cnt++;
    }
    best = Math.max(best, cnt / strip.length);
  }
  return best;
}

export function groupTextBoxes(G: Gradients | null, boxes: SegBox[], edgeThr = 18): number[][] {
  const n = boxes.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  for (let i = 0; i < n; i++) {
    const bi = boxes[i];
    for (let j = i + 1; j < n; j++) {
      const bj = boxes[j];
      if (bi.vertical !== bj.vertical) continue;
      const th = Math.max(bi.thick, bj.thick);
      const dx = bj.cx - bi.cx, dy = bj.cy - bi.cy;
      const along = Math.abs(dot(dx, dy, bi.u));
      const across = Math.abs(dot(dx, dy, { x: -bi.u.y, y: bi.u.x }));
      const sameLine = across < 0.6 * th && along < (bi.length + bj.length) / 2 + 4 * th;
      if (!sameLine) continue; // parallel lines are treated as different books
      if (G && edgeBetween(G, bi, bj, edgeThr, true) > 0.6) continue;
      parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(i);
  }
  return [...groups.values()];
}

interface Frame { pts: Pt[]; cx: number; cy: number; u: Vec; v: Vec }

export function groupFrame(boxes: SegBox[], idx: number[]): Frame {
  const pts = idx.flatMap((i) => boxes[i].pts);
  const r = minAreaRect(pts);
  const ex = { x: Math.cos(r.angle), y: Math.sin(r.angle) };
  const ey = { x: -Math.sin(r.angle), y: Math.cos(r.angle) };
  let u = r.w >= r.h ? ex : ey;
  if (idx.length === 1) u = boxes[idx[0]].u;
  if (u.y < 0 || (Math.abs(u.y) < 1e-6 && u.x < 0)) u = { x: -u.x, y: -u.y };
  if (Math.abs(u.y) <= Math.abs(u.x) && u.x < 0) u = { x: -u.x, y: -u.y };
  let v = { x: -u.y, y: u.x };
  if (v.x < 0 || (Math.abs(v.x) < 1e-6 && v.y < 0)) v = { x: -v.x, y: -v.y };
  return { pts, cx: r.cx, cy: r.cy, u, v };
}

function frameExtents(f: Frame, pts: Pt[] = f.pts): [number, number, number, number] {
  const [a0, a1] = extentAlong(pts, f.cx, f.cy, f.u);
  const [b0, b1] = extentAlong(pts, f.cx, f.cy, f.v);
  return [a0, a1, b0, b1];
}

function argmax(a: ArrayLike<number>, from = 0, to = a.length): number {
  let bi = from, bv = -Infinity;
  for (let i = from; i < to; i++) if (a[i] > bv) { bv = a[i]; bi = i; }
  return bi;
}

function median(values: number[]): number {
  const s = values.slice().sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function strongClosest(p0: number[], fromEnd: boolean): number {
  if (!p0.length) return 0;
  // GaussianBlur (1,5) -> fixed kernel [1,4,6,4,1]/16 with reflect-101 border
  const k = [1, 4, 6, 4, 1].map((x) => x / 16);
  const n = p0.length;
  const p = p0.map((_, i) => {
    let s = 0;
    for (let t = -2; t <= 2; t++) s += k[t + 2] * p0[n === 1 ? 0 : refl(i + t, n)];
    return s;
  });
  const thr = Math.max(8, 0.55 * Math.max(...p));
  const idx: number[] = [];
  p.forEach((x, i) => { if (x >= thr) idx.push(i); });
  if (!idx.length) return fromEnd ? 0 : n - 1;
  return fromEnd ? idx[idx.length - 1] : idx[0];
}

export function orderTL(poly: Pt[]): Quad {
  const s = poly.map(([x, y]) => x + y);
  const d = poly.map(([x, y]) => y - x);
  const im = (a: number[], f: (x: number, y: number) => boolean) => a.reduce((bi, x, i) => (f(x, a[bi]) ? i : bi), 0);
  const tl = poly[im(s, (x, y) => x < y)];
  const br = poly[im(s, (x, y) => x > y)];
  const tr = poly[im(d, (x, y) => x < y)];
  const bl = poly[im(d, (x, y) => x > y)];
  const out: Quad = [tl, tr, br, bl];
  if (new Set(out.map((p) => p.join(','))).size < 4) return poly as Quad;
  return out;
}

export function refineSpines(G: Gradients, boxes: SegBox[], groups: number[][], W: number, H: number): SpineSeg[] {
  const frames = groups.map((g) => groupFrame(boxes, g));
  const spines: SpineSeg[] = [];
  groups.forEach((g, gi) => {
    const f = frames[gi];
    const { cx, cy, u, v } = f;
    const [a0, a1, b0, b1] = frameExtents(f);
    const thick = b1 - b0;
    const length = a1 - a0;
    let limLo = b0 - Math.max(14, 1.2 * thick);
    let limHi = b1 + Math.max(14, 1.2 * thick);
    frames.forEach((f2, gj) => {
      if (gj === gi) return;
      const [pu0, pu1] = extentAlong(f2.pts, cx, cy, u);
      const [pv0, pv1] = extentAlong(f2.pts, cx, cy, v);
      if (pu1 < a0 - 0.2 * length || pu0 > a1 + 0.2 * length) return;
      if (pv0 >= b1) limHi = Math.min(limHi, (b1 + pv0) / 2 + 0.5);
      else if (pv1 <= b0) limLo = Math.max(limLo, (b0 + pv1) / 2 - 0.5);
    });
    // across-axis boundaries
    const nV = Math.floor(limHi - limLo) + 1;
    const nU = Math.max(2, Math.floor(length));
    const strip = sampleStrip(G, v, cx + u.x * a0 + v.x * limLo, cy + u.y * a0 + v.y * limLo, u, v, nU, nV);
    const prof: number[] = [];
    for (let j = 0; j < nV; j++) {
      const col = strip.map((r) => r[j]);
      prof.push(0.5 * median(col) + 0.5 * (col.reduce((s, x) => s + x, 0) / col.length));
    }
    const leftEnd = Math.max(1, Math.floor(b0 - limLo));
    const rightOff = Math.floor(b1 - limLo) + 1;
    let left = limLo + argmax(prof, 0, Math.min(leftEnd, prof.length));
    let right = limLo + (rightOff < prof.length ? argmax(prof, rightOff) : rightOff);
    const leftMax = Math.max(...prof.slice(0, Math.min(leftEnd, prof.length)));
    const rightMax = rightOff < prof.length ? Math.max(...prof.slice(rightOff)) : Infinity;
    if (leftMax < 6) left = b0 - 0.35 * thick;
    if (rightMax < 6) right = b1 + 0.35 * thick;
    // along-axis boundaries
    const ext = Math.max(20, 0.6 * length);
    const nA = Math.floor(length + 2 * ext);
    const strip2 = sampleStrip(G, u, cx + u.x * (a0 - ext) + v.x * left, cy + u.y * (a0 - ext) + v.y * left, u, v, nA, Math.max(2, Math.floor(right - left)));
    const prof2 = strip2.map((r) => r.reduce((s, x) => s + x, 0) / r.length);
    const top = a0 - ext + strongClosest(prof2.slice(0, Math.floor(ext)), true);
    const bottom = a0 + length + strongClosest(prof2.slice(Math.floor(ext + length)), false);
    const corner = (a: number, b: number): Pt => [
      Math.min(Math.max(cx + u.x * a + v.x * b, 0), W - 1),
      Math.min(Math.max(cy + u.y * a + v.y * b, 0), H - 1),
    ];
    const poly = orderTL([corner(top, left), corner(top, right), corner(bottom, right), corner(bottom, left)]);
    spines.push({ polygon: poly, boxes: g.slice(), orientation: Math.abs(u.y) > Math.abs(u.x) ? 'vertical' : 'horizontal', hasText: true, u, v, cx, cy });
  });
  return spines;
}

function percentile(values: number[], p: number): number {
  const s = values.slice().sort((a, b) => a - b);
  const idx = (s.length - 1) * (p / 100);
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
}

export function untitledSpines(G: Gradients, spines: SpineSeg[], _W: number, H: number, minW = 14, maxW = 110): SpineSeg[] {
  const vert = spines.filter((s) => s.orientation === 'vertical');
  if (vert.length < 3) return [];
  const bottoms = vert.map((s) => Math.max(...s.polygon.map((p) => p[1])));
  const tops = vert.map((s) => Math.min(...s.polygon.map((p) => p[1])));
  const order = bottoms.map((_, i) => i).sort((a, b) => bottoms[a] - bottoms[b]);
  const rows: number[][] = [];
  let cur = [order[0]];
  for (const k of order.slice(1)) {
    if (bottoms[k] - bottoms[cur[cur.length - 1]] < 0.08 * H) cur.push(k);
    else {
      rows.push(cur);
      cur = [k];
    }
  }
  rows.push(cur);
  const extra: SpineSeg[] = [];
  const gxAt = (x: number, y: number) => G.gx[y * G.w + x];
  for (const row of rows) {
    if (row.length < 3) continue;
    const yb = median(row.map((k) => bottoms[k]));
    const yt = percentile(row.map((k) => tops[k]), 30);
    const bandH = yb - yt;
    if (bandH < 40) continue;
    const xs = row.slice().sort((a, b) => Math.min(...vert[a].polygon.map((p) => p[0])) - Math.min(...vert[b].polygon.map((p) => p[0])));
    for (let q = 0; q + 1 < xs.length; q++) {
      const x0 = Math.max(...vert[xs[q]].polygon.map((p) => p[0]));
      const x1 = Math.min(...vert[xs[q + 1]].polygon.map((p) => p[0]));
      if (x1 - x0 < minW) continue;
      const y0 = Math.floor(yt + 0.25 * bandH), y1 = Math.floor(yb - 0.1 * bandH);
      const ix0 = Math.floor(x0), ix1 = Math.floor(x1);
      if (y1 <= y0 || ix1 <= ix0) continue;
      const col: number[] = [];
      for (let x = ix0; x < ix1; x++) {
        let c = 0;
        for (let y = y0; y < y1; y++) if (gxAt(x, y) > 14) c++;
        col.push(c / (y1 - y0));
      }
      const cuts = [0];
      for (let i = 1; i < col.length - 1; i++) if (col[i] > 0.5 && col[i] >= col[i - 1] && col[i] >= col[i + 1]) cuts.push(i);
      cuts.push(col.length - 1);
      const merged = [cuts[0]];
      for (const c of cuts.slice(1)) if (c - merged[merged.length - 1] >= minW) merged.push(c);
      for (let m = 0; m + 1 < merged.length; m++) {
        const a = merged[m], b = merged[m + 1];
        const w = b - a;
        if (w < minW || w > maxW) continue;
        let inner = 0, innerN = 0;
        for (let x = ix0 + a + 3; x < ix0 + b - 3; x++) for (let y = y0; y < y1; y++) {
          innerN++;
          if (gxAt(x, y) > 14) inner++;
        }
        if (innerN && inner / innerN > 0.35) continue;
        if (col[a] < 0.5 && col[b] < 0.5) continue;
        const xa = x0 + a, xb = x0 + b;
        const ytop = columnTop(G, Math.floor(xa), Math.floor(xb), Math.floor(yt - 0.6 * bandH), Math.floor(yt + 0.4 * bandH));
        extra.push({ polygon: [[xa, ytop], [xb, ytop], [xb, yb], [xa, yb]], boxes: [], orientation: 'vertical', hasText: false, u: { x: 0, y: 1 }, v: { x: 1, y: 0 }, cx: (xa + xb) / 2, cy: (ytop + yb) / 2 });
      }
    }
  }
  return extra;
}

function columnTop(G: Gradients, x0: number, x1: number, yLo: number, yHi: number): number {
  yLo = Math.max(0, yLo);
  yHi = Math.min(G.h - 1, yHi);
  if (x1 - x0 < 3 || yHi <= yLo) return yLo;
  let best = yLo, bv = -Infinity;
  for (let y = yLo; y < yHi; y++) {
    let s = 0;
    for (let x = x0 + 2; x < x1 - 2; x++) s += G.gy[y * G.w + x];
    const m = s / Math.max(1, x1 - 4 - x0);
    if (m > bv) { bv = m; best = y; }
  }
  return best;
}

/** Order the text boxes of a spine along its axis (like spine_text in run_e2e.py). */
export function orderBoxesInSpine(spine: SpineSeg, boxes: SegBox[]): number[] {
  if (!spine.boxes.length) return [];
  const f = groupFrame(boxes, spine.boxes);
  return spine.boxes.slice().sort((a, b) => {
    const ka = Math.round(dot(boxes[a].cx - f.cx, boxes[a].cy - f.cy, f.v) / 25);
    const kb = Math.round(dot(boxes[b].cx - f.cx, boxes[b].cy - f.cy, f.v) / 25);
    if (ka !== kb) return ka - kb;
    return dot(boxes[a].cx - f.cx, boxes[a].cy - f.cy, f.u) - dot(boxes[b].cx - f.cx, boxes[b].cy - f.cy, f.u);
  });
}

export function segmentSpines(img: RGBImage, boxPts: Pt[][]): { boxes: SegBox[]; spines: SpineSeg[] } {
  const boxes = boxPts.map(makeBox);
  const G = gradientMaps(img);
  const groups = groupTextBoxes(G, boxes);
  const spines = refineSpines(G, boxes, groups, img.width, img.height);
  return { boxes, spines: spines.concat(untitledSpines(G, spines, img.width, img.height)) };
}
