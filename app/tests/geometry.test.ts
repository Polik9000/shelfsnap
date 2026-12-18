import { describe, expect, it } from 'vitest';
import { convexHull, cropQuad, homography, minAreaRect, orderPoints, pointInPolygon, polygonArea, rectPoints, rotate, type Pt, type RGBImage } from '../src/pipeline/geometry';
import { dbPostprocess, PaddleRecognizer } from '../src/pipeline/paddle';

function img(w: number, h: number, f: (x: number, y: number) => [number, number, number]): RGBImage {
  const d = new Uint8ClampedArray(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(f(x, y), (y * w + x) * 3);
  return { width: w, height: h, data: d };
}

describe('geometry', () => {
  it('convex hull drops interior points', () => {
    const h = convexHull([[0, 0], [10, 0], [10, 10], [0, 10], [5, 5], [2, 7]]);
    expect(h).toHaveLength(4);
  });
  it('min-area rect of a rotated rectangle recovers its size', () => {
    const r0 = { cx: 50, cy: 40, w: 60, h: 12, angle: 0.4 };
    const r = minAreaRect(rectPoints(r0));
    expect(Math.max(r.w, r.h)).toBeCloseTo(60, 3);
    expect(Math.min(r.w, r.h)).toBeCloseTo(12, 3);
    expect(r.cx).toBeCloseTo(50, 3);
    expect(r.cy).toBeCloseTo(40, 3);
  });
  it('orders points tl, tr, br, bl', () => {
    expect(orderPoints([[10, 10], [0, 0], [10, 0], [0, 10]])).toEqual([[0, 0], [10, 0], [10, 10], [0, 10]]);
  });
  it('homography maps the corners', () => {
    const src: Pt[] = [[0, 0], [100, 0], [100, 50], [0, 50]];
    const dst: Pt[] = [[10, 5], [90, 12], [95, 60], [5, 55]];
    const H = homography(src, dst);
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i];
      const w = H[6] * x + H[7] * y + H[8];
      expect((H[0] * x + H[1] * y + H[2]) / w).toBeCloseTo(dst[i][0], 6);
      expect((H[3] * x + H[4] * y + H[5]) / w).toBeCloseTo(dst[i][1], 6);
    }
  });
  it('crops an axis-aligned quad exactly', () => {
    const im = img(20, 10, (x, y) => [x * 10, y * 20, 0]);
    const c = cropQuad(im, [[5, 2], [15, 2], [15, 8], [5, 8]]);
    expect(c.width).toBe(10);
    expect(c.height).toBe(6);
    expect(c.data[0]).toBe(50);
    expect(c.data[1]).toBe(40);
  });
  it('rotates by 90 degrees both ways', () => {
    const im = img(3, 2, (x, y) => [x, y, 0]);
    const cw = rotate(im, 'cw');
    expect([cw.width, cw.height]).toEqual([2, 3]);
    // top-left of cw-rotated image comes from bottom-left of the source
    expect([cw.data[0], cw.data[1]]).toEqual([0, 1]);
    const back = rotate(cw, 'ccw');
    expect(Array.from(back.data)).toEqual(Array.from(im.data));
  });
  it('polygon helpers', () => {
    const sq: Pt[] = [[0, 0], [4, 0], [4, 4], [0, 4]];
    expect(polygonArea(sq)).toBe(16);
    expect(pointInPolygon([2, 2], sq)).toBe(true);
    expect(pointInPolygon([5, 2], sq)).toBe(false);
  });
});

describe('PaddleOCR post-processing', () => {
  it('DB post-processing turns a probability blob into an unclipped box', () => {
    const W = 64, H = 32;
    const prob = new Float32Array(W * H);
    for (let y = 12; y < 20; y++) for (let x = 10; x < 50; x++) prob[y * W + x] = 0.9;
    const boxes = dbPostprocess(prob, W, H, W * 2, H * 2);
    expect(boxes).toHaveLength(1);
    const [tl, , br] = boxes[0].quad;
    // original blob spans x 20..98, y 24..38 at 2x scale; unclip enlarges it
    expect(tl[0]).toBeLessThan(20);
    expect(br[0]).toBeGreaterThan(98);
    // score is the mean probability inside the dilated region (as in PaddleOCR)
    expect(boxes[0].score).toBeGreaterThan(0.7);
  });
  it('ignores weak and tiny blobs', () => {
    const W = 32, H = 32;
    const prob = new Float32Array(W * H);
    prob[5 * W + 5] = 0.9; // 1 px
    for (let y = 10; y < 20; y++) for (let x = 10; x < 20; x++) prob[y * W + x] = 0.35; // above thresh, weak score
    expect(dbPostprocess(prob, W, H, W, H)).toHaveLength(0);
  });
  it('CTC decoding collapses repeats and blanks', () => {
    const rec = new PaddleRecognizer({} as never, {} as never, ['a', 'b', 'č']);
    // classes: 0 blank, 1 a, 2 b, 3 č, 4 space
    const seq = [1, 1, 0, 1, 4, 3, 3, 0, 2];
    const C = 5;
    const data = new Float32Array(seq.length * C);
    seq.forEach((c, t) => (data[t * C + c] = 0.9));
    const r = rec.decode(data, 0, seq.length, C);
    expect(r.text).toBe('aa čb');
    expect(r.conf).toBeCloseTo(0.9, 5);
  });
});
