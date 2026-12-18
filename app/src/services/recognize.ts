import type { Book, CandidateRef, Detection } from '../db/types';
import { uid } from '../db/db';
import { getPhoto, listBooks, listDetections, saveDetections, updateDetection, updatePhoto } from '../db/repo';
import { fallbackQuery, match, queryFromOcr, titleIsOtherCandidatesAuthor, type MatchResult } from '../match/matcher';
import { minAreaRect, rectPoints, type Pt } from '../pipeline/geometry';
import { orderTL } from '../pipeline/segment';
import type { PipelineResult, SpineResult } from '../pipeline/pipeline';
import { ocrClient } from '../pipeline/ocrClient';
import type { MetadataSource } from '../sources/adapters';
import { QuotaExceededError } from '../sources/quota';

/** Confidence at which a match is pre-selected for one-tap confirmation. */
export const AUTO_ACCEPT = 0.75;
/** Below this a candidate is only shown as a weak suggestion. */
export const SUGGEST = 0.45;

export function bookToCandidate(b: Book, score: number): CandidateRef {
  return {
    bookId: b.id, source: b.source, sourceId: b.sourceId, title: b.title, authors: b.authors, isbn13: b.isbn13,
    publisher: b.publisher, year: b.year, coverUrl: b.coverUrl, score,
  };
}

/** Assign shelf rows and left-to-right positions to the detected spines. */
export function assignRowsAndPositions(spines: SpineResult[]): { row: number; position: number }[] {
  const n = spines.length;
  const box = spines.map((s) => {
    const xs = s.polygon.map((p) => p[0]);
    const ys = s.polygon.map((p) => p[1]);
    return { cx: xs.reduce((a, b) => a + b, 0) / xs.length, top: Math.min(...ys), bottom: Math.max(...ys), cy: ys.reduce((a, b) => a + b, 0) / ys.length };
  });
  const vert = spines.map((s, i) => (s.orientation === 'vertical' ? i : -1)).filter((i) => i >= 0);
  const order = (vert.length ? vert : spines.map((_, i) => i)).slice().sort((a, b) => box[a].bottom - box[b].bottom);
  const rows: { members: number[]; top: number; bottom: number }[] = [];
  for (const i of order) {
    const last = rows[rows.length - 1];
    if (last && box[i].bottom - last.bottom < 0.08) {
      last.members.push(i);
      last.top = Math.min(last.top, box[i].top);
      last.bottom = Math.max(last.bottom, box[i].bottom);
    } else rows.push({ members: [i], top: box[i].top, bottom: box[i].bottom });
  }
  const rowOf = new Array<number>(n).fill(-1);
  rows.forEach((r, ri) => r.members.forEach((i) => (rowOf[i] = ri)));
  for (let i = 0; i < n; i++) {
    if (rowOf[i] >= 0) continue;
    let best = 0;
    let bd = Infinity;
    rows.forEach((r, ri) => {
      const d = box[i].cy >= r.top && box[i].cy <= r.bottom ? 0 : Math.min(Math.abs(box[i].cy - r.top), Math.abs(box[i].cy - r.bottom));
      if (d < bd) {
        bd = d;
        best = ri;
      }
    });
    rowOf[i] = rows.length ? best : 0;
  }
  const out = spines.map((_, i) => ({ row: rowOf[i], position: 0 }));
  const byRow = new Map<number, number[]>();
  out.forEach((o, i) => {
    if (!byRow.has(o.row)) byRow.set(o.row, []);
    byRow.get(o.row)!.push(i);
  });
  for (const idx of byRow.values()) {
    idx.sort((a, b) => box[a].cx - box[b].cx).forEach((i, k) => (out[i].position = k));
  }
  return out;
}

/**
 * Catalogue-driven merging (port of segment.merge_by_match): neighbouring parallel
 * spines whose combined text gives a clearly more confident match than each part are
 * one book (e.g. words stacked on a hard-cover spine that OCR split into lines).
 */
export function mergeByMatch<R extends Book>(
  spines: SpineResult[],
  W: number,
  H: number,
  matchFn: (text: string) => MatchResult<R>,
  gain = 0.1,
  minConf = SUGGEST,
): { spines: SpineResult[]; matches: MatchResult<R>[] } {
  const cache = new Map<string, MatchResult<R>>();
  const m = (t: string) => {
    if (!cache.has(t)) cache.set(t, t ? matchFn(t) : { candidates: [], confidence: 0 });
    return cache.get(t)!;
  };
  let items = spines.map((s) => ({ s, m: m(s.text) }));
  const geom = (s: SpineResult) => {
    const r = minAreaRect(s.polygon.map(([x, y]) => [x * W, y * H] as Pt));
    const ex = { x: Math.cos(r.angle), y: Math.sin(r.angle) };
    const ey = { x: -Math.sin(r.angle), y: Math.cos(r.angle) };
    return r.w >= r.h ? { cx: r.cx, cy: r.cy, u: ex, len: r.w, wid: r.h } : { cx: r.cx, cy: r.cy, u: ey, len: r.h, wid: r.w };
  };
  for (;;) {
    let best: { conf: number; i: number; j: number; text: string; m: MatchResult<R> } | null = null;
    for (let i = 0; i < items.length; i++) {
      const a = items[i];
      if (!a.s.text || a.m.confidence >= AUTO_ACCEPT) continue;
      const ga = geom(a.s);
      const va = { x: -ga.u.y, y: ga.u.x };
      for (let j = i + 1; j < items.length; j++) {
        const b = items[j];
        if (!b.s.text || b.m.confidence >= AUTO_ACCEPT) continue;
        const gb = geom(b.s);
        if (Math.abs(ga.u.x * gb.u.x + ga.u.y * gb.u.y) < 0.95) continue;
        const dx = gb.cx - ga.cx;
        const dy = gb.cy - ga.cy;
        const across = dx * va.x + dy * va.y;
        const along = dx * ga.u.x + dy * ga.u.y;
        if (Math.abs(across) > 1.8 * Math.max(ga.wid, gb.wid) || Math.abs(along) > 0.5 * Math.max(ga.len, gb.len)) continue;
        const text = across >= 0 ? `${a.s.text} ${b.s.text}` : `${b.s.text} ${a.s.text}`;
        const mm = m(text);
        if (mm.confidence >= minConf && mm.confidence > Math.max(a.m.confidence, b.m.confidence) + gain && (!best || mm.confidence > best.conf)) {
          best = { conf: mm.confidence, i, j, text, m: mm };
        }
      }
    }
    if (!best) break;
    const a = items[best.i].s;
    const b = items[best.j].s;
    const pts = [...a.polygon, ...b.polygon].map(([x, y]) => [x * W, y * H] as Pt);
    const poly = orderTL(rectPoints(minAreaRect(pts))).map(([x, y]) => [x / W, y / H] as Pt);
    const merged: SpineResult = {
      polygon: poly,
      orientation: a.orientation,
      text: best.text,
      ocrConf: (a.ocrConf + b.ocrConf) / 2,
      hasText: true,
      lines: [...a.lines, ...b.lines],
    };
    items = items.filter((_, k) => k !== best!.i && k !== best!.j).concat([{ s: merged, m: best.m }]);
  }
  return { spines: items.map((x) => x.s), matches: items.map((x) => x.m) };
}

export function detectionsFromResult(photoId: string, res: PipelineResult, books: Book[]): Detection[] {
  const { spines, matches } = mergeByMatch(res.spines, res.width, res.height, (t) => match(t, books));
  const rp = assignRowsAndPositions(spines);
  return spines.map((s, i) => {
    const m = matches[i];
    return {
      id: uid('dt_'),
      photoId,
      polygon: s.polygon as Pt[],
      orientation: s.orientation,
      row: rp[i].row,
      position: rp[i].position,
      ocrText: s.text,
      ocrConf: s.ocrConf,
      candidates: m.candidates.map((c) => bookToCandidate(c.record, c.score)),
      confidence: m.confidence,
      status: 'pending',
    } satisfies Detection;
  });
}

/** Run OCR for a stored photo (locally, in a Web Worker) and match against the local catalogue. */
export async function recognizePhoto(photoId: string, onProgress?: (stage: string, pct: number) => void): Promise<Detection[]> {
  const photo = await getPhoto(photoId);
  if (!photo) throw new Error('Fotka nenalezena');
  await updatePhoto(photoId, { status: 'processing', error: undefined });
  try {
    const t0 = performance.now();
    const res = await ocrClient().process(photo.blob, onProgress);
    const books = await listBooks();
    const dets = detectionsFromResult(photoId, res, books);
    await saveDetections(photoId, dets);
    await updatePhoto(photoId, {
      status: 'done',
      processedAt: new Date().toISOString(),
      stats: { spines: dets.length, ms: Math.round(performance.now() - t0), engine: 'PP-OCRv5 (onnxruntime-web)' },
    });
    return listDetections(photoId);
  } catch (e) {
    await updatePhoto(photoId, { status: 'error', error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

export interface OnlineLookupReport {
  looked: number;
  improved: number;
  requests: Record<string, number>;
  errors: string[];
}

/**
 * Look up unresolved spines in online catalogues in the preferred order
 * (ČtuApp → Google Books → Open Library). Only the recognised words are sent,
 * never the photo. Stops at the first confident match; results are cached.
 */
export async function lookupOnline(
  photoId: string,
  sources: MetadataSource[],
  opts: { maxSpines?: number; onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {},
): Promise<OnlineLookupReport> {
  const dets = (await listDetections(photoId)).filter((d) => d.status === 'pending' && d.confidence < AUTO_ACCEPT && !d.lookedUpOnline);
  const report: OnlineLookupReport = { looked: 0, improved: 0, requests: {}, errors: [] };
  const todo = dets.filter((d) => queryFromOcr(d.ocrText).replace(/\s/g, '').length >= 4).slice(0, opts.maxSpines ?? 40);
  const before = new Map(sources.map((s) => [s.id, s.requests]));
  const disabled = new Set<string>();
  for (let k = 0; k < todo.length; k++) {
    if (opts.signal?.aborted) break;
    const d = todo[k];
    const q = queryFromOcr(d.ocrText);
    let best = { conf: d.confidence, cands: d.candidates };
    for (const src of sources) {
      if (disabled.has(src.id)) continue;
      try {
        let found = await src.search(q, { signal: opts.signal });
        const fq = fallbackQuery(q);
        if (!found.length && fq) found = await src.search(fq, { signal: opts.signal }); // at most one extra request
        const recs = found.map((c, i) => ({ ...c, id: `${c.source}:${c.sourceId ?? i}` }));
        const m = match(d.ocrText, recs);
        // an online record without author cannot be confirmed from the title alone
        let conf = m.candidates[0] && !m.candidates[0].record.authors?.length ? Math.min(m.confidence, 0.7) : m.confidence;
        // only the author's name was read and the results contain books about that person
        if (m.candidates[0] && titleIsOtherCandidatesAuthor(m.candidates[0].record, recs)) conf = Math.min(conf, 0.6);
        if (m.candidates.length && conf > best.conf) {
          best = { conf, cands: m.candidates.map((c) => ({ ...(c.record as CandidateRef), score: c.score })) };
        }
        if (best.conf >= AUTO_ACCEPT) break;
      } catch (e) {
        if (e instanceof QuotaExceededError) disabled.add(src.id);
        const msg = e instanceof Error ? e.message : String(e);
        if (!report.errors.includes(msg)) report.errors.push(msg);
      }
    }
    report.looked++;
    const improved = best.conf > d.confidence;
    if (improved) report.improved++;
    const merged = improved ? [...best.cands, ...d.candidates].slice(0, 6) : d.candidates;
    await updateDetection(d.id, { candidates: merged, confidence: improved ? best.conf : d.confidence, lookedUpOnline: true });
    opts.onProgress?.(k + 1, todo.length);
  }
  for (const s of sources) report.requests[s.label] = s.requests - (before.get(s.id) ?? 0);
  return report;
}
