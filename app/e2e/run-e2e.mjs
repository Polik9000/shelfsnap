// End-to-end test of the main user flow in Chromium (no network access needed).
//   npm run build && node e2e/run-e2e.mjs [--screenshots ../docs/screenshots]
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadChromium } from './pw.mjs';
import { startServer } from './server.mjs';

const args = process.argv.slice(2);
const shotDir = args.includes('--screenshots') ? args[args.indexOf('--screenshots') + 1] : null;
const repo = join(import.meta.dirname, '..', '..');
const { server, url } = await startServer({ dist: join(import.meta.dirname, '..', 'dist'), dataset: join(repo, 'dataset') });

// A backup file with the test catalogue (simulates "my existing book database" imported locally)
const records = JSON.parse(readFileSync(join(repo, 'dataset/catalog/test_catalog.json'), 'utf8')).records;
const now = new Date().toISOString();
const backup = {
  format: 'shelfsnap-backup', version: 1, createdAt: now, includePhotos: false,
  stores: {
    books: records.map((r) => ({ id: 'bk_' + r.id, title: r.title, authors: r.authors, language: r.lang ?? undefined, source: 'local', createdAt: now, updatedAt: now })),
  },
};
const backupPath = join(tmpdir(), 'shelfsnap-e2e-catalog.json');
writeFileSync(backupPath, JSON.stringify(backup));

const browser = await (await loadChromium()).launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shotDir ? 2 : 1, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
const external = [];
page.on('pageerror', (e) => errors.push(e.message));
ctx.on('request', (r) => {
  const u = r.url();
  if (!u.startsWith(url) && !u.startsWith('data:') && !u.startsWith('blob:')) external.push(u);
});
page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? d.defaultValue() : undefined));
const shot = async (name) => {
  if (!shotDir) return;
  mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: join(shotDir, name), fullPage: false });
};
const step = (s) => console.log('•', s);

try {
  await page.goto(url + '/');
  await page.getByText('Začněte vytvořením knihovny').waitFor();

  step('import catalogue (restore backup, merge)');
  await page.getByRole('link', { name: /Nastavení/ }).click();
  await page.getByTestId('restore-input').setInputFiles(backupPath);
  await page.getByText(/Obnoveno: 177 knih/).waitFor();

  step('create library and shelf');
  await page.getByRole('link', { name: /Knihovny/ }).click();
  await page.getByLabel('Název knihovny').fill('Obývák');
  await page.getByRole('button', { name: 'Vytvořit knihovnu' }).click();
  await page.getByLabel('Název police').fill('Knihovna vlevo – police 2');
  await page.getByRole('button', { name: 'Přidat polici' }).click();
  await page.getByRole('heading', { name: 'Knihovna vlevo – police 2' }).waitFor();
  await shot('01-police.png');

  step('upload a shelf photo and recognise it in the browser');
  const t0 = Date.now();
  await page.getByTestId('upload-input').setInputFiles(join(repo, 'dataset/synthetic/test/synth_test_000.jpg'));
  await page.getByRole('heading', { name: 'Rozpoznané knihy' }).waitFor({ timeout: 180_000 });
  console.log(`  recognised in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const confirmBtn = page.getByRole('button', { name: /Potvrdit jisté \((\d+)\)/ });
  const label = await confirmBtn.textContent();
  const nHigh = Number(/\((\d+)\)/.exec(label)[1]);
  console.log(`  high-confidence matches: ${nHigh}`);
  assert.ok(nHigh >= 10, 'expected at least 10 confident matches on synth_test_000');
  await shot('02-rozpoznani.png');

  step('accept all confident matches');
  await confirmBtn.click();
  await page.getByText(new RegExp(`Potvrzeno ${nHigh} knih`)).waitFor();

  step('correct one unresolved spine manually via local search');
  const fixBtn = page.getByRole('button', { name: /Doplnit|Opravit/ }).first();
  await fixBtn.click();
  await page.getByLabel('Hledat knihu').fill('Krakatit');
  await page.getByRole('button', { name: 'V mém katalogu' }).click();
  await page.locator('.modal .cand-list .cand').first().getByRole('button', { name: 'Vybrat' }).click();
  await page.locator('.modal').waitFor({ state: 'detached' });
  await shot('03-kontrola.png');

  step('search (typo, no diacritics) and show location on the photo');
  await page.getByRole('link', { name: /Hledat/ }).click();
  const firstAccepted = await page.evaluate(async () => {
    const req = indexedDB.open('shelfsnap');
    const db = await new Promise((r) => (req.onsuccess = () => r(req.result)));
    const tx = db.transaction(['copies', 'books']);
    const copies = await new Promise((r) => { const q = tx.objectStore('copies').getAll(); q.onsuccess = () => r(q.result); });
    const book = await new Promise((r) => { const q = tx.objectStore('books').get(copies.find((c) => c.detectionId).bookId); q.onsuccess = () => r(q.result); });
    return book.title;
  });
  const query = firstAccepted.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/\s+/).filter((w) => w.length > 3).slice(0, 2).join(' ') || firstAccepted;
  await page.getByLabel('Hledat').fill(query);
  await page.locator('.book-list li').filter({ hasText: firstAccepted }).first().click();
  await page.getByText(/Umístění \(/).waitFor();
  await page.locator('.tone-highlight').first().waitFor();
  await page.locator('.tone-highlight').first().scrollIntoViewIfNeeded();
  await shot('04-poloha-knihy.png');

  step('add a second copy and move it to another shelf');
  await page.getByRole('link', { name: /Knihovny/ }).click();
  await page.locator('.card', { hasText: 'Obývák' }).click();
  await page.getByLabel('Název police').fill('Ložnice');
  await page.getByRole('button', { name: 'Přidat polici' }).click();
  await page.getByRole('link', { name: /Hledat/ }).click();
  await page.getByLabel('Hledat').fill(query);
  await page.locator('.book-list li').filter({ hasText: firstAccepted }).first().click();
  await page.getByText(/Umístění \(/).waitFor();
  const before = await page.locator('.copy').count(); // the same book can stand on the photo several times
  await page.getByRole('button', { name: '+ Další exemplář' }).click();
  await page.locator('.modal .pick-list button', { hasText: 'Ložnice' }).click();
  await page.waitForFunction((n) => document.querySelectorAll('.copy').length === n + 1, before);
  await page.locator('.copy', { hasText: 'Ložnice' }).getByRole('button', { name: 'Přesunout' }).click();
  await page.locator('.modal .pick-list button', { hasText: 'Knihovna vlevo' }).click();
  await page.getByText(/Přesunuto na/).waitFor();

  step('export CSV and JSON, backup');
  await page.getByRole('link', { name: /Nastavení/ }).click();
  const [csvDl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
  const csv = readFileSync(await csvDl.path(), 'utf8');
  assert.ok(csv.includes('Knihovna vlevo – police 2'), 'CSV contains shelf names');
  assert.ok(csv.split('\n').length > nHigh, 'CSV has a row per copy');
  const [jsonDl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export JSON' }).click()]);
  const exported = JSON.parse(readFileSync(await jsonDl.path(), 'utf8'));
  assert.ok(exported.copies.length >= nHigh + 2, 'JSON export contains all copies');
  const [bkDl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Záloha s fotkami' }).click()]);
  const bk = JSON.parse(readFileSync(await bkDl.path(), 'utf8'));
  assert.equal(bk.stores.photos.length, 1);
  assert.ok(bk.stores.photos[0].blob.startsWith('data:image/jpeg;base64,'));
  await shot('05-nastaveni.png');

  step('privacy: no request left the origin during the whole flow');
  assert.deepEqual(external, [], 'photos and data stay local: no request to other hosts');
  assert.deepEqual(errors, [], 'no page errors');
  console.log('E2E OK');
} catch (e) {
  await page.screenshot({ path: join(tmpdir(), 'shelfsnap-e2e-failure.png'), fullPage: true });
  console.error('E2E FAILED – screenshot:', join(tmpdir(), 'shelfsnap-e2e-failure.png'));
  throw e;
} finally {
  await browser.close();
  server.close();
}
