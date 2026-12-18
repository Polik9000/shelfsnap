import { useState } from 'preact/hooks';
import { createLibrary, createShelf, deleteLibrary, deleteShelf, listCopies, listLibraries, listShelves, renameLibrary, updateShelf } from '../../db/repo';
import { Empty, Section } from '../components/common';
import { go, invalidate, toast, useData } from '../hooks';

export function LibrariesScreen() {
  const { data } = useData(async () => {
    const [libs, shelves, copies] = await Promise.all([listLibraries(), listShelves(), listCopies()]);
    return { libs, shelves, copies };
  });
  const [name, setName] = useState('');
  if (!data) return <p class="muted">Načítám…</p>;
  const add = async (e: Event) => {
    e.preventDefault();
    const lib = await createLibrary(name || 'Moje knihovna');
    setName('');
    invalidate();
    go('library', lib.id);
  };
  return (
    <div>
      <Section title="Moje knihovny">
        {data.libs.length === 0 && (
          <Empty>
            <p><strong>Začněte vytvořením knihovny.</strong></p>
            <p>Pak přidejte police, vyfoťte je a aplikace rozpozná knihy. Fotky zůstávají ve vašem zařízení.</p>
          </Empty>
        )}
        <ul class="cards">
          {data.libs.map((l) => {
            const shelves = data.shelves.filter((s) => s.libraryId === l.id);
            const count = data.copies.filter((c) => shelves.some((s) => s.id === c.shelfId)).length;
            return (
              <li key={l.id} class="card clickable" onClick={() => go('library', l.id)}>
                <h3>{l.name}</h3>
                <p class="muted">{shelves.length} polic · {count} knih</p>
              </li>
            );
          })}
        </ul>
        <form class="inline-form" onSubmit={add}>
          <input value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} placeholder="Název nové knihovny (např. Obývák)" aria-label="Název knihovny" />
          <button class="primary" type="submit">Vytvořit knihovnu</button>
        </form>
      </Section>
    </div>
  );
}

export function LibraryScreen({ id }: { id: string }) {
  const { data } = useData(async () => {
    const [libs, shelves, copies] = await Promise.all([listLibraries(), listShelves(id), listCopies()]);
    return { lib: libs.find((l) => l.id === id), shelves, copies };
  }, [id]);
  const [name, setName] = useState('');
  if (!data) return <p class="muted">Načítám…</p>;
  if (!data.lib) return <Empty>Knihovna neexistuje.</Empty>;
  const lib = data.lib;
  const add = async (e: Event) => {
    e.preventDefault();
    const sh = await createShelf(id, name);
    setName('');
    invalidate();
    go('shelf', sh.id);
  };
  return (
    <div>
      <nav class="crumbs"><a href="#/">Knihovny</a> › {lib.name}</nav>
      <Section
        title={lib.name}
        actions={
          <>
            <button onClick={async () => {
              const n = prompt('Nový název knihovny', lib.name);
              if (n) { await renameLibrary(id, n); invalidate(); }
            }}>Přejmenovat</button>
            <button class="danger" onClick={async () => {
              if (confirm(`Smazat knihovnu „${lib.name}“ včetně polic, fotek a umístění knih? Záznamy knih v katalogu zůstanou.`)) {
                await deleteLibrary(id);
                invalidate();
                go();
              }
            }}>Smazat</button>
          </>
        }
      >
        {data.shelves.length === 0 && <Empty>Zatím žádné police. Pojmenujte první polici (např. „Obývák – horní police“).</Empty>}
        <ul class="cards">
          {data.shelves.map((s, i) => (
            <li key={s.id} class="card clickable" onClick={() => go('shelf', s.id)}>
              <h3>{s.name}</h3>
              <p class="muted">{data.copies.filter((c) => c.shelfId === s.id).length} knih{s.note ? ` · ${s.note}` : ''}</p>
              <div class="row-actions" onClick={(e) => e.stopPropagation()}>
                <button class="small" disabled={i === 0} onClick={async () => {
                  const prev = data.shelves[i - 1];
                  await updateShelf(s.id, { order: prev.order });
                  await updateShelf(prev.id, { order: s.order });
                  invalidate();
                }} aria-label="Posunout nahoru">↑</button>
                <button class="small" onClick={async () => {
                  const n = prompt('Název police', s.name);
                  if (n) { await updateShelf(s.id, { name: n }); invalidate(); }
                }}>Přejmenovat</button>
                <button class="small danger" onClick={async () => {
                  try {
                    if (confirm(`Smazat polici „${s.name}“?`)) { await deleteShelf(s.id); invalidate(); }
                  } catch (e) {
                    toast((e as Error).message, 'error');
                  }
                }}>Smazat</button>
              </div>
            </li>
          ))}
        </ul>
        <form class="inline-form" onSubmit={add}>
          <input value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} placeholder={`Název police (např. Police ${data.shelves.length + 1})`} aria-label="Název police" />
          <button class="primary" type="submit">Přidat polici</button>
        </form>
      </Section>
    </div>
  );
}
