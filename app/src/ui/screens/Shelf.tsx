import { useRef, useState } from 'preact/hooks';
import { addPhoto, copiesOnShelf, deletePhoto, listBooks, listLibraries, listPhotos, listShelves } from '../../db/repo';
import { preparePhoto } from '../../lib/image';
import { recognizePhoto } from '../../services/recognize';
import { Cover, Empty, Progress, Section, authorsText } from '../components/common';
import { go, invalidate, toast, useData, useObjectUrl } from '../hooks';
import type { Photo } from '../../db/types';

function Thumb({ photo }: { photo: Photo }) {
  const url = useObjectUrl(photo.blob);
  return (
    <figure class="thumb clickable" onClick={() => go('photo', photo.id)}>
      {url && <img src={url} alt="" />}
      <figcaption>
        {new Date(photo.takenAt).toLocaleDateString('cs-CZ')} ·{' '}
        {photo.status === 'done' ? `${photo.stats?.spines ?? 0} hřbetů` : photo.status === 'error' ? 'chyba' : 'zpracovává se'}
      </figcaption>
    </figure>
  );
}

export function ShelfScreen({ id }: { id: string }) {
  const { data } = useData(async () => {
    const [shelves, libs, photos, copies, books] = await Promise.all([listShelves(), listLibraries(), listPhotos(id), copiesOnShelf(id), listBooks()]);
    const shelf = shelves.find((s) => s.id === id);
    return { shelf, lib: libs.find((l) => l.id === shelf?.libraryId), photos, copies, books: new Map(books.map((b) => [b.id, b])) };
  }, [id]);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<{ stage: string; pct: number } | null>(null);
  if (!data) return <p class="muted">Načítám…</p>;
  if (!data.shelf) return <Empty>Police neexistuje.</Empty>;
  const shelf = data.shelf;

  const onFile = async (e: Event) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      setBusy({ stage: 'ukládám fotku', pct: 0.02 });
      const prepared = await preparePhoto(file);
      const photo = await addPhoto(id, prepared.blob, prepared.width, prepared.height);
      invalidate();
      await recognizePhoto(photo.id, (stage, pct) => setBusy({ stage, pct }));
      setBusy(null);
      invalidate();
      go('photo', photo.id);
    } catch (err) {
      setBusy(null);
      toast(`Rozpoznání selhalo: ${(err as Error).message}`, 'error');
      invalidate();
    }
  };

  return (
    <div>
      <nav class="crumbs">
        <a href="#/">Knihovny</a> › <a href={`#/library/${shelf.libraryId}`}>{data.lib?.name}</a> › {shelf.name}
      </nav>
      <Section title={shelf.name}>
        <div class="capture">
          <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={onFile} />
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={onFile} data-testid="upload-input" />
          <button class="primary big" disabled={!!busy} onClick={() => camRef.current?.click()}>📷 Vyfotit polici</button>
          <button class="big" disabled={!!busy} onClick={() => fileRef.current?.click()}>Nahrát fotku</button>
        </div>
        <p class="hint">Tip: foťte jednu polici zepředu, hřbety ostré a celé v záběru. Rozpoznávání běží přímo v zařízení; fotka se nikam neodesílá.</p>
        {busy && <Progress pct={busy.pct} label={busy.stage} />}
      </Section>

      <Section title={`Knihy na polici (${data.copies.length})`}>
        {data.copies.length === 0 && <Empty>Zatím žádné potvrzené knihy. Vyfoťte polici a potvrďte rozpoznané hřbety.</Empty>}
        <ol class="book-list">
          {data.copies.map((c) => {
            const b = data.books.get(c.bookId);
            if (!b) return null;
            return (
              <li key={c.id} class="clickable" onClick={() => go('book', b.id)}>
                <Cover book={b} size="s" />
                <div>
                  <strong>{b.title}</strong>
                  <span class="muted">{authorsText(b.authors)}</span>
                  {c.movedFromShelfId && <span class="badge">přesunuto sem</span>}
                </div>
              </li>
            );
          })}
        </ol>
      </Section>

      <Section title={`Fotky police (${data.photos.length})`}>
        <div class="thumbs">
          {data.photos.map((p) => (
            <div key={p.id} class="thumb-wrap">
              <Thumb photo={p} />
              <button class="small danger" onClick={async () => {
                if (confirm('Smazat fotku? Potvrzené knihy zůstanou v katalogu.')) { await deletePhoto(p.id); invalidate(); }
              }}>Smazat</button>
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}
