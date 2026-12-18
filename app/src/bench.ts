/** Harness used by e2e/bench-browser.mjs: runs the real in-browser pipeline on an image URL. */
import { ocrClient } from './pipeline/ocrClient';
import { match, workKey, type MatchableRecord } from './match/matcher';
import { mergeByMatch } from './services/recognize';
import type { Book } from './db/types';

let catalog: MatchableRecord[] = [];

declare global {
  interface Window {
    benchReady: Promise<number>;
    setCatalog(records: MatchableRecord[]): void;
    runPipeline(url: string): Promise<unknown>;
  }
}

window.benchReady = ocrClient().warmUp();
window.setCatalog = (records) => {
  catalog = records;
};
window.runPipeline = async (url: string) => {
  const blob = await (await fetch(url)).blob();
  const t0 = performance.now();
  const res = await ocrClient().process(blob);
  const tOcr = performance.now() - t0;
  const t1 = performance.now();
  const merged = mergeByMatch(res.spines, res.width, res.height, (t) => match(t, catalog as unknown as Book[]));
  const spines = merged.spines.map((s, i) => {
    const m = merged.matches[i];
    const best = m.candidates[0]?.record;
    return {
      polygon: s.polygon.map(([x, y]) => [x * res.width, y * res.height]),
      text: s.text,
      has_text: s.hasText,
      best_id: best?.id ?? null,
      best_key: best ? workKey(best.title, best.authors) : null,
      conf: m.confidence,
    };
  });
  return { width: res.width, height: res.height, spines, timings: { ...res.timings, wallOcr: tOcr, match: performance.now() - t1 }, boxes: res.boxes };
};
