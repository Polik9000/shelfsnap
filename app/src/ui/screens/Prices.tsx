import { useState } from 'preact/hooks';
import type { Book, Price } from '../../db/types';
import { addPrice, deletePrice } from '../../db/repo';
import { fetchEbookPrice, priceSummary, searchLinks } from '../../services/prices';
import { Section } from '../components/common';
import { invalidate, toast, useData } from '../hooks';

const KIND: Record<Price['kind'], string> = { new: 'nové vydání', ebook: 'e-kniha', used: 'použitý výtisk' };
const fmt = (p: { amount: number; currency: string }) => new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: p.currency }).format(p.amount);
const date = (s: string) => new Date(s).toLocaleDateString('cs-CZ');

export function PricesPanel({ book }: { book: Book }) {
  const { data } = useData(() => priceSummary(book.id), [book.id]);
  const [form, setForm] = useState({ kind: 'used' as Price['kind'], amount: '', currency: 'CZK', source: '', url: '' });
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const { prices, summary } = data;
  return (
    <Section title="Orientační ceny" actions={<button disabled={busy} onClick={async () => {
      setBusy(true);
      try {
        const p = await fetchEbookPrice(book);
        toast(p ? `E-kniha: ${fmt(p)}` : 'Google Books pro tuto knihu cenu e-knihy neuvádí.');
        invalidate();
      } catch (e) {
        toast((e as Error).message, 'error');
      } finally {
        setBusy(false);
      }
    }}>Zjistit cenu e-knihy</button>}>
      <p class="hint">Ceny jsou pouze orientační. U každé je uveden zdroj a datum zjištění. Cenu použitého výtisku odhadujeme jen z cen, které sami zaznamenáte.</p>
      <ul class="prices">
        {(['new', 'ebook'] as const).map((k) => summary.latest[k] && (
          <li key={k}><strong>{KIND[k]}:</strong> {fmt(summary.latest[k]!)} <span class="muted">({summary.latest[k]!.source}, {date(summary.latest[k]!.retrievedAt)})</span></li>
        ))}
        {summary.usedEstimate && (
          <li><strong>odhad použitého výtisku:</strong> {fmt({ amount: summary.usedEstimate.median, currency: summary.usedEstimate.currency })}{' '}
            <span class="muted">(medián {summary.usedEstimate.n} vlastních záznamů, {date(summary.usedEstimate.from)} – {date(summary.usedEstimate.to)})</span></li>
        )}
      </ul>
      {prices.length > 0 && (
        <details>
          <summary>Všechny záznamy ({prices.length})</summary>
          <ul class="prices">
            {prices.map((p) => (
              <li key={p.id}>{KIND[p.kind]} {fmt(p)} · {p.source} · {date(p.retrievedAt)} {p.url && <a href={p.url} target="_blank" rel="noopener noreferrer">odkaz</a>}{' '}
                <button class="small" onClick={async () => { await deletePrice(p.id); invalidate(); }}>smazat</button></li>
            ))}
          </ul>
        </details>
      )}
      <form class="form price-form" onSubmit={async (e) => {
        e.preventDefault();
        const amount = Number(form.amount.replace(',', '.'));
        if (!(amount > 0) || !form.source.trim()) return toast('Vyplňte cenu a zdroj', 'error');
        await addPrice({ bookId: book.id, kind: form.kind, amount, currency: form.currency, source: form.source.trim(), url: form.url || undefined, retrievedAt: new Date().toISOString() });
        setForm({ ...form, amount: '', url: '' });
        invalidate();
      }}>
        <div class="two">
          <label>Typ<select value={form.kind} onChange={(e) => setForm({ ...form, kind: (e.target as HTMLSelectElement).value as Price['kind'] })}>
            <option value="used">použitý výtisk</option><option value="new">nové vydání</option><option value="ebook">e-kniha</option>
          </select></label>
          <label>Cena<input value={form.amount} inputMode="decimal" onInput={(e) => setForm({ ...form, amount: (e.target as HTMLInputElement).value })} /></label>
        </div>
        <div class="two">
          <label>Zdroj<input value={form.source} placeholder="např. antikvariát, e-shop" onInput={(e) => setForm({ ...form, source: (e.target as HTMLInputElement).value })} /></label>
          <label>Odkaz<input value={form.url} onInput={(e) => setForm({ ...form, url: (e.target as HTMLInputElement).value })} /></label>
        </div>
        <button type="submit">Zaznamenat cenu</button>
      </form>
      <p class="small">Hledat ručně: {searchLinks(book).map((l) => <a key={l.url} href={l.url} target="_blank" rel="noopener noreferrer" class="link-chip">{l.label}</a>)}</p>
    </Section>
  );
}
