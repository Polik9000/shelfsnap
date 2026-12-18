// Verify (and if missing download) the OCR models listed in public/models/SHA256SUMS.
//   node scripts/fetch-models.mjs          -> download missing files, verify all
//   node scripts/fetch-models.mjs --check  -> only verify
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(import.meta.dirname, '..', 'public', 'models');
const BASE = 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx';
const SOURCES = {
  'ch_PP-OCRv5_det_mobile.onnx': `${BASE}/PP-OCRv5/det/ch_PP-OCRv5_det_mobile.onnx`,
  'latin_PP-OCRv5_rec_mobile.onnx': `${BASE}/PP-OCRv5/rec/latin_PP-OCRv5_rec_mobile.onnx`,
};
const checkOnly = process.argv.includes('--check');
let ok = true;
for (const line of readFileSync(join(dir, 'SHA256SUMS'), 'utf8').trim().split('\n')) {
  const [sum, name] = line.trim().split(/\s+/);
  const path = join(dir, name);
  if (!existsSync(path)) {
    if (checkOnly || !SOURCES[name]) {
      console.error('missing', name);
      ok = false;
      continue;
    }
    console.log('downloading', name);
    const res = await fetch(SOURCES[name]);
    if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
    writeFileSync(path, Buffer.from(await res.arrayBuffer()));
  }
  const got = createHash('sha256').update(readFileSync(path)).digest('hex');
  if (got !== sum) {
    console.error('checksum mismatch', name);
    ok = false;
  } else console.log('ok', name);
}
process.exit(ok ? 0 : 1);
