import { useState } from 'preact/hooks';
import type { Copy, Detection, Photo, Shelf } from '../../db/types';
import { addCopy, copiesOfBook, deleteBook, deleteCopy, getBook, getPhoto, listLibraries, listShelves, moveCopy, updateBook, updateCopy } from '../../db/repo';
import { getDB } from '../../db/db';
import { loadSettings } from '../../services/settings';
import { Cover, Empty, Modal, Section, authorsText } from '../components/common';
import { PhotoOverlay, ZoomedOverlay } from '../components/PhotoOverlay';
import { go, invalidate, toast, useData } from '../hooks';
import { BookForm } from './BookPicker';
import { PricesPanel } from './Prices';

const SOURCE_NAMES: Record<string, string> = { local: 'můj katalog', manual: 'ručně zadáno', googlebooks: 'Google Books', openlibrary: 'Open Library', ctuapp: 'databáze ČtuApp' };

function CopyLocation({ copy, shelves, libs }: { copy: Copy; shelves: Shelf[]; libs: Map<string, string> }) {
  const { data } = useData(async (): Promise<{ photo: Photo; det?: Detection } | null> => {
    if (!copy.photoId || copy.movedFromShelfId) return null;
    const photo = await getPhoto(copy.photoId);
    const det = copy.detectionId ? await (await getDB()).get('detections', copy.detectionId) : undefined;
    return photo ? { photo, det } : null;
  }, [copy.id, copy.photoId]);
  const [moving, setMoving] = useState(false);
  const shelf = shelves.find((s) => s.id === copy.shelfId);
  return (
    <li class="copy">
      <div class="copy-head">
        <a href={`#/shelf/${copy.shelfId}`}>
          📍 {shelf ? `${libs.get(shelf.libraryId)} › ${shelf.name}` : 'neznámá police'}
        </a>
        {copy.position !== undefined && !copy.movedFromShelfId && <span class="muted">, {copy.position + 1}. zleva</span>}
        {copy.movedFromShelfId && <span class="badge">přesunuto {copy.movedAt ? new Date(copy.movedAt).toLocaleDateString('cs-CZ') : ''}</span>}
      </div>
      {data?.photo && (
        <>
          {data.det && <ZoomedOverlay blob={data.photo.blob} width={data.photo.width} height={data.photo.height} polygon={data.det.polygon} />}
          <details>
            <summary>Celá fotka police</summary>
            <PhotoOverlay blob={data.photo.blob} width={data.photo.width} height={data.photo.height}
              shapes={data.det ? [{ id: 'h', polygon: data.det.polygon, tone: 'highlight' }] : []} />
          </details>
        </>
      )}
      {copy.note && <p class="muted">Poznámka: {copy.note}</p>}
      <div class="row-actions">
        <button class="small" onClick={() => setMoving(true)}>Přesunout</button>
        <button class="small" onClick={async () => {
          const n = prompt('Poznámka k exempláři (stav, věnování…)', copy.note ?? '');
          if (n !== null) { await updateCopy(copy.id, { note: n || undefined }); invalidate(); }
        }}>Poznámka</button>
        <button class="small danger" onClick={async () => {
          if (confirm('Odebrat tento exemplář z police?')) { await deleteCopy(copy.id); invalidate(); }
        }}>Odebrat</button>
      </div>
      {moving && (
        <Modal title="Přesunout na polici" onClose={() => setMoving(false)}>
          <ul class="pick-list">
            {shelves.filter((s) => s.id !== copy.shelfId).map((s) => (
              <li key={s.id}>
                <button onClick={async () => {
                  await moveCopy(copy.id, s.id);
                  setMoving(false);
                  toast(`Přesunuto na ${s.name}`);
                  invalidate();
                }}>{libs.get(s.libraryId)} › {s.name}</button>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </li>
  );
}

export function BookDetailScreen({ id }: { id: string }) {
  const { data } = useData(async () => {
    const [book, copies, shelves, libs, settings] = await Promise.all([getBook(id), copiesOfBook(id), listShelves(), listLibraries(), loadSettings()]);
    return { book, copies, shelves, libs: new Map(libs.map((l) => [l.id, l.name])), settings };
  }, [id]);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  if (!data) return <p class="muted">Načítám…</p>;
  if (!data.book) return <Empty>Kniha není v katalogu.</Empty>;
  const b = data.book;
  return (
    <div>
      <nav class="crumbs"><a href="#/search">Hledat</a> › {b.title}</nav>
      <Section
        title={b.title}
        actions={
          <>
            <button onClick={() => setEditing(true)}>Upravit</button>
            <button class="danger" onClick={async () => {
              if (confirm('Smazat knihu z katalogu včetně všech exemplářů?')) { await deleteBook(b.id); invalidate(); go('search'); }
            }}>Smazat</button>
          </>
        }
      >
        <div class="book-head">
          <Cover book={b} size="l" />
          <dl>
            {b.subtitle && <><dt>Podnázev</dt><dd>{b.subtitle}</dd></>}
            <dt>Autor</dt><dd>{authorsText(b.authors)}</dd>
            {b.publisher && <><dt>Nakladatel</dt><dd>{b.publisher}</dd></>}
            {b.year && <><dt>Rok</dt><dd>{b.year}</dd></>}
            {(b.isbn13 || b.isbn10) && <><dt>ISBN</dt><dd>{b.isbn13 ?? b.isbn10}</dd></>}
            {b.language && <><dt>Jazyk</dt><dd>{b.language}</dd></>}
            {b.pages && <><dt>Stran</dt><dd>{b.pages}</dd></>}
            <dt>Zdroj údajů</dt>
            <dd>{b.sourceUrl ? <a href={b.sourceUrl} target="_blank" rel="noopener noreferrer">{SOURCE_NAMES[b.source] ?? b.source}</a> : SOURCE_NAMES[b.source] ?? b.source}</dd>
          </dl>
        </div>
        {b.description && <p class="desc">{b.description.length > 600 ? b.description.slice(0, 600) + '…' : b.description}</p>}
      </Section>

      <Section title={`Umístění (${data.copies.length} ${data.copies.length === 1 ? 'exemplář' : data.copies.length < 5 ? 'exempláře' : 'exemplářů'})`} actions={<button onClick={() => setAdding(true)}>+ Další exemplář</button>}>
        {!data.copies.length && <Empty>Kniha nemá žádné umístění.</Empty>}
        <ul class="copies">
          {data.copies.map((c) => <CopyLocation key={c.id} copy={c} shelves={data.shelves} libs={data.libs} />)}
        </ul>
      </Section>

      {data.settings.pricesEnabled && <PricesPanel book={b} />}

      {editing && (
        <Modal title="Upravit údaje" onClose={() => setEditing(false)}>
          <BookForm initial={b} onSubmit={async (patch) => { await updateBook(b.id, patch); setEditing(false); invalidate(); }} />
        </Modal>
      )}
      {adding && (
        <Modal title="Přidat exemplář na polici" onClose={() => setAdding(false)}>
          {!data.shelves.length && <p>Nejdřív vytvořte knihovnu a polici.</p>}
          <ul class="pick-list">
            {data.shelves.map((s) => (
              <li key={s.id}>
                <button onClick={async () => { await addCopy(b.id, s.id); setAdding(false); invalidate(); }}>{data.libs.get(s.libraryId)} › {s.name}</button>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </div>
  );
}
