import { useState } from 'preact/hooks';
import type { Book, CandidateRef } from '../../db/types';
import { listBooks } from '../../db/repo';
import { searchBooks } from '../../db/search';
import { bookToCandidate } from '../../services/recognize';
import { activeSources } from '../../services/settings';
import { Cover, Modal, authorsText } from '../components/common';
import { toast } from '../hooks';

const SOURCE_LABEL: Record<string, string> = {
  local: 'můj katalog', manual: 'ručně', googlebooks: 'Google Books', openlibrary: 'Open Library', ctuapp: 'ČtuApp',
};

export function sourceLabel(c: Pick<CandidateRef, 'source' | 'bookId'>) {
  return c.bookId ? 'můj katalog' : SOURCE_LABEL[c.source] ?? c.source;
}

export function CandidateRow({ c, onPick, actionLabel = 'Vybrat' }: { c: CandidateRef; onPick: () => void; actionLabel?: string }) {
  return (
    <li class="cand">
      <Cover book={{ title: c.title, coverUrl: c.coverUrl }} size="s" />
      <div class="cand-text">
        <strong>{c.title}</strong>
        <span class="muted">
          {authorsText(c.authors)}
          {c.year ? ` · ${c.year}` : ''}
          {c.publisher ? ` · ${c.publisher}` : ''}
        </span>
        <span class="muted small">{sourceLabel(c)}{c.isbn13 ? ` · ISBN ${c.isbn13}` : ''}</span>
      </div>
      <button class="small primary" onClick={onPick}>{actionLabel}</button>
    </li>
  );
}

export function BookForm({ initial, onSubmit, submitLabel = 'Uložit' }: { initial?: Partial<Book>; onSubmit: (b: Partial<Book> & { title: string }) => void; submitLabel?: string }) {
  const [f, setF] = useState({
    title: initial?.title ?? '',
    subtitle: initial?.subtitle ?? '',
    authors: (initial?.authors ?? []).join('; '),
    isbn13: initial?.isbn13 ?? '',
    publisher: initial?.publisher ?? '',
    year: initial?.year ?? '',
    language: initial?.language ?? '',
  });
  const set = (k: keyof typeof f) => (e: Event) => setF({ ...f, [k]: (e.target as HTMLInputElement).value });
  return (
    <form
      class="form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!f.title.trim()) return toast('Vyplňte název knihy', 'error');
        const isbn = f.isbn13.replace(/[^0-9Xx]/g, '');
        onSubmit({
          title: f.title.trim(),
          subtitle: f.subtitle.trim() || undefined,
          authors: f.authors.split(/[;\n]/).map((a) => a.trim()).filter(Boolean),
          isbn13: isbn.length === 13 ? isbn : undefined,
          isbn10: isbn.length === 10 ? isbn : undefined,
          publisher: f.publisher.trim() || undefined,
          year: f.year.trim() || undefined,
          language: f.language.trim() || undefined,
        });
      }}
    >
      <label>Název<input value={f.title} onInput={set('title')} required /></label>
      <label>Podnázev<input value={f.subtitle} onInput={set('subtitle')} /></label>
      <label>Autoři (oddělte středníkem)<input value={f.authors} onInput={set('authors')} /></label>
      <label>ISBN<input value={f.isbn13} onInput={set('isbn13')} inputMode="numeric" /></label>
      <div class="two">
        <label>Nakladatel<input value={f.publisher} onInput={set('publisher')} /></label>
        <label>Rok<input value={f.year} onInput={set('year')} inputMode="numeric" /></label>
      </div>
      <label>Jazyk<input value={f.language} onInput={set('language')} placeholder="cs, en, de…" /></label>
      <button class="primary" type="submit">{submitLabel}</button>
    </form>
  );
}

/** Choose the right book for a spine: other candidates, local search, online search or manual entry. */
export function BookPicker({ ocrText, candidates, onPick, onClose }: {
  ocrText?: string;
  candidates: CandidateRef[];
  onPick: (c: CandidateRef) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState(ocrText ?? '');
  const [local, setLocal] = useState<CandidateRef[] | null>(null);
  const [online, setOnline] = useState<CandidateRef[] | null>(null);
  const [manual, setManual] = useState(false);
  const [busy, setBusy] = useState(false);
  const searchLocal = async () => {
    const books = await listBooks();
    setLocal(searchBooks(books, q, 20).map((h) => bookToCandidate(h.book, h.score)));
  };
  const searchOnline = async () => {
    const { sources } = await activeSources();
    if (!sources.length) return toast('Online vyhledávání je vypnuté (Nastavení).', 'error');
    setBusy(true);
    const out: CandidateRef[] = [];
    for (const s of sources) {
      try {
        const isbn = q.replace(/[^0-9Xx]/g, '');
        const res = isbn.length >= 10 && s.byIsbn ? await s.byIsbn(isbn) : await s.search(q);
        out.push(...res.slice(0, 8));
        if (out.length >= 8) break;
      } catch (e) {
        toast((e as Error).message, 'error');
      }
    }
    setOnline(out);
    setBusy(false);
  };
  return (
    <Modal title="Vyberte správnou knihu" onClose={onClose}>
      {ocrText && <p class="muted">Přečtený text: <em>{ocrText || '—'}</em></p>}
      {candidates.length > 0 && (
        <>
          <h4>Návrhy</h4>
          <ul class="cand-list">{candidates.map((c, i) => <CandidateRow key={i} c={c} onPick={() => onPick(c)} />)}</ul>
        </>
      )}
      <h4>Hledat</h4>
      <div class="inline-form">
        <input value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} placeholder="název, autor nebo ISBN" aria-label="Hledat knihu" />
        <button onClick={searchLocal}>V mém katalogu</button>
        <button onClick={searchOnline} disabled={busy}>{busy ? 'Hledám…' : 'Online'}</button>
      </div>
      {local && <ul class="cand-list">{local.length ? local.map((c, i) => <CandidateRow key={i} c={c} onPick={() => onPick(c)} />) : <li class="muted">V katalogu nic nenalezeno.</li>}</ul>}
      {online && <ul class="cand-list">{online.length ? online.map((c, i) => <CandidateRow key={i} c={c} onPick={() => onPick(c)} />) : <li class="muted">Online nic nenalezeno.</li>}</ul>}
      <h4>Ruční doplnění</h4>
      {!manual ? (
        <button onClick={() => setManual(true)}>Zadat knihu ručně</button>
      ) : (
        <BookForm
          initial={{ title: '' }}
          submitLabel="Použít"
          onSubmit={(b) => onPick({ source: 'manual', title: b.title, authors: b.authors ?? [], isbn13: b.isbn13, publisher: b.publisher, year: b.year, score: 1, record: { ...b, source: 'manual' } })}
        />
      )}
    </Modal>
  );
}
