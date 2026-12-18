// Run the real in-browser OCR pipeline (onnxruntime-web WASM in Chromium) on a
// dataset split and write predictions for research/bench/eval_browser.py.
//
//   npm run build && node e2e/bench-browser.mjs --split test
//   node e2e/bench-browser.mjs --real          (real photos)
import { loadChromium } from './pw.mjs';
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startServer } from './server.mjs';

const args = process.argv.slice(2);
const split = args.includes('--split') ? args[args.indexOf('--split') + 1] : 'test';
const real = args.includes('--real');
const limit = args.includes('--limit') ? Number(args[args.indexOf('--limit') + 1]) : 0;
const repo = join(import.meta.dirname, '..', '..');
const dataset = join(repo, 'dataset');
const { server, url } = await startServer({ dist: join(import.meta.dirname, '..', 'dist'), dataset });

const catalog = JSON.parse(readFileSync(join(dataset, 'catalog', 'test_catalog.json'), 'utf8')).records;
let items;
if (real) {
  items = JSON.parse(readFileSync(join(dataset, 'real', 'annotations.json'), 'utf8')).images.map((i) => ({ image: i.image, url: `/dataset/real/${i.image}` }));
} else {
  items = readdirSync(join(dataset, 'synthetic', split)).filter((f) => f.endsWith('.jpg')).sort().map((f) => ({ image: f, url: `/dataset/synthetic/${split}/${f}` }));
}
if (limit) items = items.slice(0, limit);

const browser = await (await loadChromium()).launch();
const page = await browser.newPage();
page.on('console', (m) => m.type() === 'error' && console.error('[browser]', m.text()));
await page.goto(`${url}/bench.html`);
const t0 = Date.now();
const threads = await page.evaluate(() => window.benchReady);
console.log(`models loaded in ${Date.now() - t0} ms, threads=${threads}`);
await page.evaluate((c) => window.setCatalog(c), catalog);
const out = [];
for (const it of items) {
  const t = Date.now();
  const res = await page.evaluate((u) => window.runPipeline(u), url + it.url);
  out.push({ image: it.image, ...res });
  console.log(`${it.image}: ${res.spines.length} spines, ${Date.now() - t} ms (det ${res.timings.det.toFixed(0)}, rec ${res.timings.rec.toFixed(0)}, seg ${res.timings.seg.toFixed(0)})`);
}
const ua = await page.evaluate(() => navigator.userAgent);
await browser.close();
server.close();
const dir = join(repo, 'research', 'results', 'raw');
mkdirSync(dir, { recursive: true });
const file = join(dir, real ? 'browser_real.jsonl' : `browser_${split}.jsonl`);
writeFileSync(file, out.map((o) => JSON.stringify({ ...o, userAgent: ua })).join('\n') + '\n');
console.log('wrote', file);
