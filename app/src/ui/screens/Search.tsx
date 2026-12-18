import { useState } from 'preact/hooks';
import { listBooks, listCopies, listLibraries, listShelves } from '../../db/repo';
import { searchBooks } from '../../db/search';
import { Cover, Empty, Section, authorsText } from '../components/common';
import { go, useData } from '../hooks';

export function SearchScreen({ initial = '' }: { initial?: string }) {
  const [q, setQ] = useState(initial);
  const { data } = useData(async () => {
    const [books, copies, shelves, libs] = await Promise.all([listBooks(), listCopies(), listShelves(), listLibraries()]);
    return { books, copies, shelves: new Map(shelves.map((s) => [s.id, s])), libs: new Map(libs.map((l) => [l.id, l])) };
  });
  if (!data) return <p class="muted">Načítám…</p>;
  const hits = searchBooks(data.books, q, 300);
  return (
    <Section title="Hledat v knihovně">
      <input
        class="search"
        type="search"
        value={q}
        autoFocus
        placeholder="Název, autor, ISBN, nakladatel, rok…"
        aria-label="Hledat"
        onInput={(e) => setQ((e.target as HTMLInputElement).value)}
      />
      <p class="muted">{q ? `${hits.length} nalezeno` : `${data.books.length} knih v katalogu`} · toleruje překlepy a chybějící diakritiku</p>
      {!hits.length && <Empty>Nic nenalezeno.</Empty>}
      <ul class="book-list">
        {hits.map(({ book }) => {
          const copies = data.copies.filter((c) => c.bookId === book.id);
          return (
            <li key={book.id} class="clickable" onClick={() => go('book', book.id)}>
              <Cover book={book} size="s" />
              <div>
                <strong>{book.title}</strong>
                <span class="muted">{authorsText(book.authors)}{book.year ? ` · ${book.year}` : ''}</span>
                <span class="small">
                  {copies.length === 0 && <span class="muted">bez umístění</span>}
                  {copies.map((c, i) => {
                    const s = data.shelves.get(c.shelfId);
                    const l = s ? data.libs.get(s.libraryId) : undefined;
                    return (
                      <span key={c.id} class="loc">
                        📍 {l?.name} › {s?.name}{c.position !== undefined ? `, ${c.position + 1}. zleva` : ''}
                        {i < copies.length - 1 ? ' · ' : ''}
                      </span>
                    );
                  })}
                  {copies.length > 1 && <span class="badge">{copies.length} exempláře</span>}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
