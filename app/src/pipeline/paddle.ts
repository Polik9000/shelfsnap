/**
 * PP-OCR (PaddleOCR) text detection + recognition on onnxruntime-web.
 * Port of research/bench/paddle_onnx.py (same parameters).
 */
import type * as OrtNS from 'onnxruntime-web';
import { type Pt, type Quad, type RGBImage, cropQuad, minAreaRect, orderPoints, rectPoints, resize, rotate, type Rotation } from './geometry';

export interface TextBox {
  quad: Quad;
  score: number;
}

export interface RecResult {
  text: string;
  conf: number;
}

type Ort = typeof OrtNS;

export class PaddleDetector {
  constructor(
    private ort: Ort,
    private session: OrtNS.InferenceSession,
    public limitSideLen = 1600,
    public thresh = 0.3,
    public boxThresh = 0.5,
    public unclipRatio = 1.6,
  ) {}

  async detect(img: RGBImage): Promise<TextBox[]> {
    const { width: w, height: h } = img;
    const ratio = Math.min(1, this.limitSideLen / Math.max(w, h));
    const rh = Math.max(32, Math.round((h * ratio) / 32) * 32);
    const rw = Math.max(32, Math.round((w * ratio) / 32) * 32);
    const r = resize(img, rw, rh);
    const plane = rw * rh;
    const x = new Float32Array(3 * plane);
    // model expects BGR, (v/255 - 0.5) / 0.5
    for (let i = 0, p = 0; p < plane; i += 3, p++) {
      x[p] = r.data[i + 2] / 127.5 - 1;
      x[plane + p] = r.data[i + 1] / 127.5 - 1;
      x[2 * plane + p] = r.data[i] / 127.5 - 1;
    }
    const input = new this.ort.Tensor('float32', x, [1, 3, rh, rw]);
    const out = await this.session.run({ [this.session.inputNames[0]]: input });
    const t = out[this.session.outputNames[0]];
    const [, , ph, pw] = t.dims as number[];
    const prob = t.data as Float32Array;
    return dbPostprocess(prob, pw, ph, w, h, this.thresh, this.boxThresh, this.unclipRatio);
  }
}

/** DB post-processing: threshold, dilate, connected components, min-area boxes, unclip. */
export function dbPostprocess(
  prob: Float32Array,
  pw: number,
  ph: number,
  w: number,
  h: number,
  thresh = 0.3,
  boxThresh = 0.5,
  unclipRatio = 1.6,
): TextBox[] {
  const n = pw * ph;
  const bin = new Uint8Array(n);
  for (let i = 0; i < n; i++) bin[i] = prob[i] > thresh ? 1 : 0;
  // 2x2 dilation (cv2.dilate with ones((2,2)), anchor (1,1))
  const dil = new Uint8Array(n);
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const i = y * pw + x;
      dil[i] = bin[i] | (x > 0 ? bin[i - 1] : 0) | (y > 0 ? bin[i - pw] : 0) | (x > 0 && y > 0 ? bin[i - pw - 1] : 0);
    }
  }
  // connected components, 8-connectivity (two-pass with union-find)
  const labels = new Int32Array(n);
  const parent: number[] = [0];
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  let next = 1;
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const i = y * pw + x;
      if (!dil[i]) continue;
      const neigh: number[] = [];
      if (x > 0 && labels[i - 1]) neigh.push(labels[i - 1]);
      if (y > 0) {
        if (labels[i - pw]) neigh.push(labels[i - pw]);
        if (x > 0 && labels[i - pw - 1]) neigh.push(labels[i - pw - 1]);
        if (x < pw - 1 && labels[i - pw + 1]) neigh.push(labels[i - pw + 1]);
      }
      if (!neigh.length) {
        parent.push(next);
        labels[i] = next++;
      } else {
        let m = find(neigh[0]);
        for (const l of neigh) m = Math.min(m, find(l));
        labels[i] = m;
        for (const l of neigh) {
          const r = find(l);
          if (r !== m) parent[r] = m;
        }
      }
    }
  }
  // per component: per-row x-extent (for hull and filled-region score)
  interface Comp { rows: Map<number, [number, number]>; }
  const comps = new Map<number, Comp>();
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const i = y * pw + x;
      if (!labels[i]) continue;
      const l = find(labels[i]);
      let c = comps.get(l);
      if (!c) {
        c = { rows: new Map() };
        comps.set(l, c);
      }
      const r = c.rows.get(y);
      if (!r) c.rows.set(y, [x, x]);
      else {
        if (x < r[0]) r[0] = x;
        if (x > r[1]) r[1] = x;
      }
    }
  }
  const boxes: TextBox[] = [];
  let count = 0;
  for (const c of comps.values()) {
    if (count++ >= 1000) break;
    const pts: Pt[] = [];
    let sum = 0;
    let cnt = 0;
    for (const [y, [x0, x1]] of c.rows) {
      pts.push([x0, y], [x1, y]);
      for (let x = x0; x <= x1; x++) {
        sum += prob[y * pw + x];
        cnt++;
      }
    }
    const rect = minAreaRect(pts);
    // OpenCV measures contour extents between pixel centres; ours too
    if (Math.min(rect.w, rect.h) < 3) continue;
    const score = cnt ? sum / cnt : 0;
    if (score < boxThresh) continue;
    const area = rect.w * rect.h;
    const peri = 2 * (rect.w + rect.h);
    const d = (area * unclipRatio) / Math.max(peri, 1e-6);
    const r2 = { ...rect, w: rect.w + 2 * d, h: rect.h + 2 * d };
    if (Math.min(r2.w, r2.h) < 5) continue;
    const quad = rectPoints(r2).map(([x, y]) => [
      Math.min(Math.max((x * w) / pw, 0), w - 1),
      Math.min(Math.max((y * h) / ph, 0), h - 1),
    ]) as Pt[];
    boxes.push({ quad: orderPoints(quad), score });
  }
  return boxes;
}

export class PaddleRecognizer {
  constructor(
    private ort: Ort,
    private session: OrtNS.InferenceSession,
    private chars: string[], // dictionary WITHOUT blank / trailing space
    public imgH = 48,
  ) {
    this.chars = ['<blank>', ...chars, ' '];
  }

  private prep(img: RGBImage, width: number, out: Float32Array, offset: number) {
    const rw = Math.min(width, Math.max(1, Math.ceil((this.imgH * img.width) / Math.max(img.height, 1))));
    const r = resize(img, rw, this.imgH);
    const plane = this.imgH * width;
    for (let y = 0; y < this.imgH; y++) {
      for (let x = 0; x < rw; x++) {
        const si = (y * rw + x) * 3;
        const di = offset + y * width + x;
        out[di] = r.data[si + 2] / 127.5 - 1; // B
        out[di + plane] = r.data[si + 1] / 127.5 - 1; // G
        out[di + 2 * plane] = r.data[si] / 127.5 - 1; // R
      }
    }
  }

  async recognize(crops: RGBImage[], batch = 8): Promise<RecResult[]> {
    const results: RecResult[] = new Array(crops.length);
    const order = crops.map((_, i) => i).sort((a, b) => crops[a].width / crops[a].height - crops[b].width / crops[b].height);
    for (let s = 0; s < order.length; s += batch) {
      const idx = order.slice(s, s + batch);
      let maxRatio = 320 / 48;
      for (const i of idx) maxRatio = Math.max(maxRatio, crops[i].width / Math.max(1, crops[i].height));
      const width = Math.min(Math.ceil(this.imgH * maxRatio), 3200);
      const per = 3 * this.imgH * width;
      const x = new Float32Array(per * idx.length); // zero padded
      idx.forEach((ci, k) => this.prep(crops[ci], width, x, k * per));
      const input = new this.ort.Tensor('float32', x, [idx.length, 3, this.imgH, width]);
      const out = await this.session.run({ [this.session.inputNames[0]]: input });
      const t = out[this.session.outputNames[0]];
      const [, T, C] = t.dims as number[];
      const data = t.data as Float32Array;
      idx.forEach((ci, k) => {
        results[ci] = this.decode(data, k * T * C, T, C);
      });
    }
    return results;
  }

  decode(data: Float32Array, off: number, T: number, C: number): RecResult {
    let prev = -1;
    let text = '';
    let confSum = 0;
    let confN = 0;
    for (let t = 0; t < T; t++) {
      let best = 0;
      let bestV = -Infinity;
      const base = off + t * C;
      for (let c = 0; c < C; c++) {
        const v = data[base + c];
        if (v > bestV) {
          bestV = v;
          best = c;
        }
      }
      if (best !== prev && best !== 0) {
        text += best < this.chars.length ? this.chars[best] : '';
        confSum += bestV;
        confN++;
      }
      prev = best;
    }
    return { text, conf: confN ? confSum / confN : 0 };
  }

  /** Try several rotations of a text-line crop and keep the most confident reading. */
  async bestOrientation(crop: RGBImage, candidates: Rotation[]): Promise<{ res: RecResult; rot: Rotation }> {
    const imgs = candidates.map((c) => rotate(crop, c));
    const res = await this.recognize(imgs);
    let bi = 0;
    let bk = -1;
    res.forEach((r, i) => {
      const k = r.conf * Math.min(1, r.text.length / 3);
      if (k > bk) {
        bk = k;
        bi = i;
      }
    });
    return { res: res[bi], rot: candidates[bi] };
  }
}

export function cropBox(img: RGBImage, quad: Pt[]): RGBImage {
  return cropQuad(img, quad);
}
