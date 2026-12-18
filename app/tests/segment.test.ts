import { describe, expect, it } from 'vitest';
import type { Pt } from '../src/pipeline/geometry';
import { gradientMaps, groupTextBoxes, makeBox, orderTL } from '../src/pipeline/segment';
import { assignRowsAndPositions } from '../src/services/recognize';
import type { SpineResult } from '../src/pipeline/pipeline';

const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

describe('text box geometry', () => {
  it('detects vertical text lines', () => {
    const b = makeBox(rect(10, 10, 30, 210));
    expect(b.vertical).toBe(true);
    expect(b.length).toBeCloseTo(200);
    expect(b.thick).toBeCloseTo(20);
    expect(Math.abs(b.u.y)).toBeCloseTo(1);
  });
  it('orders polygons tl, tr, br, bl', () => {
    expect(orderTL([[10, 0], [10, 10], [0, 10], [0, 0]])).toEqual([[0, 0], [10, 0], [10, 10], [0, 10]]);
  });
});

describe('grouping text into books', () => {
  // flat grey image: no edges anywhere
  const W = 200, H = 300;
  const flat = { width: W, height: H, data: new Uint8ClampedArray(W * H * 3).fill(128) };
  it('merges collinear lines (author + title on one spine) but not parallel neighbours', () => {
    const boxes = [rect(20, 20, 40, 100), rect(20, 130, 40, 260), rect(60, 30, 80, 250)].map(makeBox);
    const groups = groupTextBoxes(gradientMaps(flat), boxes).map((g) => g.sort()).sort();
    expect(groups).toEqual([[0, 1], [2]]);
  });
  it('splits collinear lines separated by a strong edge (e.g. a shelf board)', () => {
    const data = new Uint8ClampedArray(W * H * 3).fill(200);
    for (let y = 110; y < 120; y++) for (let x = 0; x < W; x++) data.fill(20, (y * W + x) * 3, (y * W + x) * 3 + 3);
    const img = { width: W, height: H, data };
    const boxes = [rect(20, 20, 40, 100), rect(20, 130, 40, 260)].map(makeBox);
    expect(groupTextBoxes(gradientMaps(img), boxes)).toHaveLength(2);
  });
});

describe('shelf rows and positions', () => {
  const sp = (x0: number, y0: number, x1: number, y1: number, orientation: 'vertical' | 'horizontal' = 'vertical'): SpineResult => ({
    polygon: rect(x0, y0, x1, y1), orientation, text: 'x', ocrConf: 1, hasText: true, lines: [],
  });
  it('numbers books left to right per row', () => {
    const spines = [sp(0.5, 0.1, 0.55, 0.45), sp(0.1, 0.12, 0.15, 0.46), sp(0.3, 0.6, 0.35, 0.95), sp(0.2, 0.55, 0.25, 0.96), sp(0.7, 0.4, 0.9, 0.45, 'horizontal')];
    const rp = assignRowsAndPositions(spines);
    expect(rp.map((r) => r.row)).toEqual([0, 0, 1, 1, 0]);
    expect(rp[1].position).toBe(0);
    expect(rp[0].position).toBe(1);
    expect(rp[4].position).toBe(2);
    expect(rp[3].position).toBe(0);
  });
});

describe('catalogue-driven merging of split spines', () => {
  it('merges words stacked on one hard-cover spine when the combined text matches confidently', async () => {
    const { mergeByMatch } = await import('../src/services/recognize');
    const { match } = await import('../src/match/matcher');
    const books = [{ id: 'b1', title: 'Beilagen Haus der Abgeordneten', authors: [] as string[], source: 'local', createdAt: '', updatedAt: '' }];
    // three horizontal lines stacked on one standing volume (normalised coords, 1000x1000 image)
    const line = (y: number, text: string): SpineResult => ({ polygon: rect(0.45, y, 0.55, y + 0.03), orientation: 'horizontal', text, ocrConf: 0.9, hasText: true, lines: [] });
    const other: SpineResult = { polygon: rect(0.8, 0.1, 0.83, 0.6), orientation: 'vertical', text: 'Something else entirely', ocrConf: 0.9, hasText: true, lines: [] };
    const res = mergeByMatch([line(0.40, 'BEICAGEN'), line(0.44, 'Haus der'), line(0.48, 'Abgeordneten'), other], 1000, 1000, (t) => match(t, books as never) as never);
    expect(res.spines).toHaveLength(2);
    const merged = res.spines.find((s) => s.text.includes('Haus'))!;
    expect(merged.text).toBe('BEICAGEN Haus der Abgeordneten');
    expect(res.matches[res.spines.indexOf(merged)].confidence).toBeGreaterThan(0.75);
  });
});
