/** Small geometry / image helpers used by the in-browser OCR pipeline. */

export type Pt = [number, number];
export type Quad = [Pt, Pt, Pt, Pt];

export interface RotRect {
  cx: number;
  cy: number;
  w: number;
  h: number;
  /** angle of the w-side in radians */
  angle: number;
}

/** Simple RGB image (3 bytes / pixel, row-major). */
export interface RGBImage {
  width: number;
  height: number;
  data: Uint8ClampedArray; // length = w*h*3
}

export function rgbFromRGBA(rgba: Uint8ClampedArray, width: number, height: number): RGBImage {
  const out = new Uint8ClampedArray(width * height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    out[j] = rgba[i];
    out[j + 1] = rgba[i + 1];
    out[j + 2] = rgba[i + 2];
  }
  return { width, height, data: out };
}

export function cross(o: Pt, a: Pt, b: Pt): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

/** Andrew's monotone chain convex hull. */
export function convexHull(points: Pt[]): Pt[] {
  if (points.length <= 2) return points.slice();
  const pts = points.slice().sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  const lower: Pt[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** Minimum-area enclosing rectangle (rotating calipers over hull edges). */
export function minAreaRect(points: Pt[]): RotRect {
  const hull = convexHull(points);
  if (hull.length === 0) return { cx: 0, cy: 0, w: 0, h: 0, angle: 0 };
  if (hull.length === 1) return { cx: hull[0][0], cy: hull[0][1], w: 0, h: 0, angle: 0 };
  let best: RotRect | null = null;
  let bestArea = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const p = hull[i];
    const q = hull[(i + 1) % hull.length];
    const ang = Math.atan2(q[1] - p[1], q[0] - p[0]);
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const r of hull) {
      const u = r[0] * c + r[1] * s;
      const v = -r[0] * s + r[1] * c;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea) {
      bestArea = area;
      const cu = (minU + maxU) / 2;
      const cv = (minV + maxV) / 2;
      best = { cx: cu * c - cv * s, cy: cu * s + cv * c, w: maxU - minU, h: maxV - minV, angle: ang };
    }
  }
  return best!;
}

export function rectPoints(r: RotRect): Pt[] {
  const c = Math.cos(r.angle);
  const s = Math.sin(r.angle);
  const hw = r.w / 2;
  const hh = r.h / 2;
  const pts: Pt[] = [];
  for (const [a, b] of [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] as const) {
    pts.push([r.cx + a * c - b * s, r.cy + a * s + b * c]);
  }
  return pts;
}

/** Order 4 points as tl, tr, br, bl (same rule as PaddleOCR get_mini_boxes). */
export function orderPoints(pts: Pt[]): Quad {
  const s = pts.slice().sort((a, b) => a[0] - b[0]);
  const left = [s[0], s[1]].sort((a, b) => a[1] - b[1]);
  const right = [s[2], s[3]].sort((a, b) => a[1] - b[1]);
  return [left[0], right[0], right[1], left[1]];
}

export function dist(a: Pt, b: Pt): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** Solve the 8x8 linear system of a homography mapping src quad -> dst quad. */
export function homography(src: Pt[], dst: Pt[]): number[] {
  const A: number[][] = [];
  const bvec: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    bvec.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    bvec.push(v);
  }
  // Gaussian elimination with partial pivoting
  const n = 8;
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    [A[col], A[piv]] = [A[piv], A[col]];
    [bvec[col], bvec[piv]] = [bvec[piv], bvec[col]];
    const d = A[col][col] || 1e-12;
    for (let r = col + 1; r < n; r++) {
      const f = A[r][col] / d;
      if (!f) continue;
      for (let k = col; k < n; k++) A[r][k] -= f * A[col][k];
      bvec[r] -= f * bvec[col];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = bvec[r];
    for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k];
    x[r] = s / (A[r][r] || 1e-12);
  }
  return [...x, 1];
}

function sampleRGB(img: RGBImage, x: number, y: number, out: Uint8ClampedArray, o: number) {
  const W = img.width;
  const H = img.height;
  // replicate border
  x = Math.min(Math.max(x, 0), W - 1);
  y = Math.min(Math.max(y, 0), H - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, W - 1);
  const y1 = Math.min(y0 + 1, H - 1);
  const fx = x - x0;
  const fy = y - y0;
  const d = img.data;
  const i00 = (y0 * W + x0) * 3;
  const i10 = (y0 * W + x1) * 3;
  const i01 = (y1 * W + x0) * 3;
  const i11 = (y1 * W + x1) * 3;
  for (let c = 0; c < 3; c++) {
    const top = d[i00 + c] * (1 - fx) + d[i10 + c] * fx;
    const bot = d[i01 + c] * (1 - fx) + d[i11 + c] * fx;
    out[o + c] = top * (1 - fy) + bot * fy;
  }
}

/** Perspective-crop a quad (tl,tr,br,bl) into an upright w x h image. */
export function cropQuad(img: RGBImage, quad: Pt[], outW?: number, outH?: number): RGBImage {
  const w = Math.max(2, Math.round(outW ?? Math.max(dist(quad[0], quad[1]), dist(quad[3], quad[2]))));
  const h = Math.max(2, Math.round(outH ?? Math.max(dist(quad[0], quad[3]), dist(quad[1], quad[2]))));
  // map destination -> source
  const Hm = homography([[0, 0], [w, 0], [w, h], [0, h]], quad);
  const out = new Uint8ClampedArray(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const den = Hm[6] * px + Hm[7] * py + Hm[8];
      const sx = (Hm[0] * px + Hm[1] * py + Hm[2]) / den - 0.5;
      const sy = (Hm[3] * px + Hm[4] * py + Hm[5]) / den - 0.5;
      sampleRGB(img, sx, sy, out, (y * w + x) * 3);
    }
  }
  return { width: w, height: h, data: out };
}

export type Rotation = 'none' | 'cw' | 'ccw' | '180';

export function rotate(img: RGBImage, r: Rotation): RGBImage {
  if (r === 'none') return img;
  const { width: W, height: H, data } = img;
  const outW = r === '180' ? W : H;
  const outH = r === '180' ? H : W;
  const out = new Uint8ClampedArray(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let nx: number, ny: number;
      if (r === 'cw') {
        nx = H - 1 - y;
        ny = x;
      } else if (r === 'ccw') {
        nx = y;
        ny = W - 1 - x;
      } else {
        nx = W - 1 - x;
        ny = H - 1 - y;
      }
      const si = (y * W + x) * 3;
      const di = (ny * outW + nx) * 3;
      out[di] = data[si];
      out[di + 1] = data[si + 1];
      out[di + 2] = data[si + 2];
    }
  }
  return { width: outW, height: outH, data: out };
}

/** Bilinear resize (like cv2.INTER_LINEAR with half-pixel centres). */
export function resize(img: RGBImage, outW: number, outH: number): RGBImage {
  const out = new Uint8ClampedArray(outW * outH * 3);
  const sx = img.width / outW;
  const sy = img.height / outH;
  for (let y = 0; y < outH; y++) {
    const fy = (y + 0.5) * sy - 0.5;
    for (let x = 0; x < outW; x++) {
      const fx = (x + 0.5) * sx - 0.5;
      sampleRGB(img, fx, fy, out, (y * outW + x) * 3);
    }
  }
  return { width: outW, height: outH, data: out };
}

export function padReplicate(img: RGBImage, p: number): RGBImage {
  const W = img.width + 2 * p;
  const H = img.height + 2 * p;
  const out = new Uint8ClampedArray(W * H * 3);
  for (let y = 0; y < H; y++) {
    const sy = Math.min(Math.max(y - p, 0), img.height - 1);
    for (let x = 0; x < W; x++) {
      const sx = Math.min(Math.max(x - p, 0), img.width - 1);
      const si = (sy * img.width + sx) * 3;
      const di = (y * W + x) * 3;
      out[di] = img.data[si];
      out[di + 1] = img.data[si + 1];
      out[di + 2] = img.data[si + 2];
    }
  }
  return { width: W, height: H, data: out };
}

export function polygonArea(p: Pt[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    a += p[i][0] * q[1] - q[0] * p[i][1];
  }
  return Math.abs(a) / 2;
}

export function pointInPolygon(pt: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi + 1e-12) + xi) inside = !inside;
  }
  return inside;
}
