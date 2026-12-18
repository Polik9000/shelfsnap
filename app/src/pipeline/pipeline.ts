import type * as OrtNS from 'onnxruntime-web';
import { cropQuad, rotate, type Pt, type Quad, type RGBImage, type Rotation } from './geometry';
import { PaddleDetector, PaddleRecognizer, type RecResult } from './paddle';
import { orderBoxesInSpine, segmentSpines } from './segment';

export interface SpineResult {
  /** polygon in normalised (0..1) image coordinates */
  polygon: Pt[];
  orientation: 'vertical' | 'horizontal';
  text: string;
  ocrConf: number;
  hasText: boolean;
  lines: { text: string; conf: number }[];
}

export interface PipelineResult {
  width: number;
  height: number;
  spines: SpineResult[];
  boxes: number;
  timings: { det: number; rec: number; seg: number; total: number };
}

export interface PipelineOptions {
  /** min OCR confidence of a text line to be used */
  minLineConf?: number;
  onProgress?: (stage: string, pct: number) => void;
}

export class ShelfPipeline {
  constructor(public det: PaddleDetector, public rec: PaddleRecognizer) {}

  static async create(ort: typeof OrtNS, base: string, opts: OrtNS.InferenceSession.SessionOptions = {}) {
    const so: OrtNS.InferenceSession.SessionOptions = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', ...opts };
    const [detSess, recSess, dict] = await Promise.all([
      ort.InferenceSession.create(`${base}models/ch_PP-OCRv5_det_mobile.onnx`, so),
      ort.InferenceSession.create(`${base}models/latin_PP-OCRv5_rec_mobile.onnx`, so),
      fetch(`${base}models/latin_PP-OCRv5_dict.txt`).then((r) => {
        if (!r.ok) throw new Error('Nelze načíst slovník OCR modelu');
        return r.text();
      }),
    ]);
    const chars = dict.replace(/\r/g, '').split('\n');
    if (chars.length && chars[chars.length - 1] === '') chars.pop();
    return new ShelfPipeline(new PaddleDetector(ort, detSess), new PaddleRecognizer(ort, recSess, chars));
  }

  /**
   * @param img   image used for detection and segmentation (max side ~1600 px)
   * @param recImg optional higher-resolution copy of the same photo for recognition
   */
  async run(img: RGBImage, recImg: RGBImage = img, opts: PipelineOptions = {}): Promise<PipelineResult> {
    const t0 = performance.now();
    const minConf = opts.minLineConf ?? 0.5;
    opts.onProgress?.('detekce textu', 0.05);
    const boxes = await this.det.detect(img);
    const t1 = performance.now();
    const sx = recImg.width / img.width;
    const sy = recImg.height / img.height;
    // Recognise every text line in its most likely orientation first (top-to-bottom
    // for vertical lines, as on most modern spines); only lines that are not read
    // confidently are tried in the opposite orientation. Same result as always
    // trying both, at roughly half the cost.
    const crops = boxes.map((b) => cropQuad(recImg, b.quad.map(([x, y]) => [x * sx, y * sy]) as Pt[]));
    const tall = crops.map((c) => c.height > 1.3 * c.width);
    const best: (RecResult | null)[] = boxes.map(() => null);
    const bestKey: number[] = boxes.map(() => -1);
    const consider = (i: number, r: RecResult) => {
      const key = r.conf * Math.min(1, r.text.length / 3);
      if (key > bestKey[i]) {
        bestKey[i] = key;
        best[i] = r;
      }
    };
    const runPass = async (idx: number[], rot: (i: number) => Rotation, p0: number, p1: number) => {
      const B = 16;
      for (let s = 0; s < idx.length; s += B) {
        const chunk = idx.slice(s, s + B);
        const res = await this.rec.recognize(chunk.map((i) => rotate(crops[i], rot(i))));
        res.forEach((r, k) => consider(chunk[k], r));
        opts.onProgress?.('čtení textu', p0 + ((p1 - p0) * Math.min(idx.length, s + B)) / Math.max(1, idx.length));
      }
    };
    const all = boxes.map((_, i) => i);
    await runPass(all, (i) => (tall[i] ? 'ccw' : 'none'), 0.1, 0.65);
    const unsure = all.filter((i) => !best[i] || best[i]!.conf < 0.9 || best[i]!.text.trim().length < 3);
    await runPass(unsure, (i) => (tall[i] ? 'cw' : '180'), 0.65, 0.9);
    const t2 = performance.now();
    const keepIdx = boxes.map((_, i) => i).filter((i) => best[i] && best[i]!.conf >= minConf && best[i]!.text.trim().length >= 2);
    opts.onProgress?.('rozdělení na knihy', 0.92);
    const { boxes: segBoxes, spines } = segmentSpines(img, keepIdx.map((i) => boxes[i].quad as Pt[]));
    const t3 = performance.now();
    const out: SpineResult[] = spines.map((s) => {
      const order = orderBoxesInSpine(s, segBoxes);
      const lines = order.map((k) => ({ text: best[keepIdx[k]]!.text.trim(), conf: best[keepIdx[k]]!.conf }));
      const text = lines.map((l) => l.text).filter(Boolean).join(' ');
      const conf = lines.length ? lines.reduce((a, l) => a + l.conf * l.text.length, 0) / Math.max(1, lines.reduce((a, l) => a + l.text.length, 0)) : 0;
      return {
        polygon: (s.polygon as Quad).map(([x, y]) => [x / img.width, y / img.height]) as Pt[],
        orientation: s.orientation,
        text,
        ocrConf: conf,
        hasText: s.hasText,
        lines,
      };
    });
    opts.onProgress?.('hotovo', 1);
    return {
      width: img.width,
      height: img.height,
      spines: out,
      boxes: boxes.length,
      timings: { det: t1 - t0, rec: t2 - t1, seg: t3 - t2, total: performance.now() - t0 },
    };
  }
}
