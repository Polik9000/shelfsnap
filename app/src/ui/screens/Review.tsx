import { useEffect, useRef, useState } from 'preact/hooks';
import type { CandidateRef, Detection } from '../../db/types';
import { acceptDetection, deleteCopy, getPhoto, listDetections, listLibraries, listShelves, rejectDetection, updateDetection } from '../../db/repo';
import { AUTO_ACCEPT, SUGGEST, lookupOnline, recognizePhoto } from '../../services/recognize';
import { activeSources, loadSettings } from '../../services/settings';
import { Confidence, Cover, Empty, Progress, Section, authorsText } from '../components/common';
import { PhotoOverlay, type OverlayShape } from '../components/PhotoOverlay';
import { go, invalidate, toast, useData } from '../hooks';
import { BookPicker, sourceLabel } from './BookPicker';

function tone(d: Detection): OverlayShape['tone'] {
  if (d.status === 'accepted') return 'accepted';
  if (d.status === 'rejected') return 'rejected';
  if (!d.ocrText) return 'none';
  return d.confidence >= AUTO_ACCEPT ? 'high' : d.confidence >= SUGGEST ? 'mid' : 'low';
}

export function ReviewScreen({ photoId }: { photoId: string }) {
  const { data } = useData(async () => {
    const photo = await getPhoto(photoId);
    const [dets, shelves, libs, settings] = await Promise.all([listDetections(photoId), listShelves(), listLibraries(), loadSettings()]);
    const shelf = shelves.find((s) => s.id === photo?.shelfId);
    return { photo, dets, shelf, lib: libs.find((l) => l.id === shelf?.libraryId), settings };
  }, [photoId]);
  const [sel, setSel] = useState<string>();
  const [picker, setPicker] = useState<Detection | null>(null);
  const [busy, setBusy] = useState<{ stage: string; pct: number } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    if (sel) listRef.current?.querySelector(`[data-id="${sel}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [sel]);

  if (!data) return <p class="muted">Načítám…</p>;
  const { photo, dets, shelf } = data;
  if (!photo) return <Empty>Fotka neexistuje.</Empty>;

  const pending = dets.filter((d) => d.status === 'pending');
  const high = pending.filter((d) => d.confidence >= AUTO_ACCEPT && d.candidates.length);
  const unresolved = pending.filter((d) => d.confidence < AUTO_ACCEPT && d.ocrText);
  const visible = showAll ? dets : dets.filter((d) => d.ocrText || d.status !== 'pending');

  const accept = async (d: Detection, c: CandidateRef) => {
    await acceptDetection(d.id, c);
    invalidate();
  };
  const acceptAllHigh = async () => {
    for (const d of high) await acceptDetection(d.id, d.candidates[0]);
    toast(`Potvrzeno ${high.length} knih.`);
    invalidate();
  };
  const runOnline = async () => {
    const { sources } = await activeSources();
    if (!sources.length) {
      toast('Online vyhledávání je vypnuté. Zapněte ho v Nastavení.', 'error');
      return;
    }
    setBusy({ stage: 'hledám online', pct: 0 });
    try {
      const rep = await lookupOnline(photoId, sources, { onProgress: (a, b) => setBusy({ stage: `hledám online ${a}/${b}`, pct: a / Math.max(1, b) }) });
      const req = Object.entries(rep.requests).filter(([, n]) => n > 0).map(([k, n]) => `${k}: ${n}`).join(', ');
      toast(`Dohledáno: zlepšeno ${rep.improved} z ${rep.looked}. Dotazy: ${req || 'jen z mezipaměti'}.`);
      if (rep.errors.length) toast(rep.errors.join(' · '), 'error');
    } finally {
      setBusy(null);
      invalidate();
    }
  };
  const rerun = async () => {
    setBusy({ stage: 'rozpoznávám', pct: 0 });
    try {
      await recognizePhoto(photoId, (stage, pct) => setBusy({ stage, pct }));
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(null);
      invalidate();
    }
  };

  const shapes: OverlayShape[] = visible.map((d) => ({ id: d.id, polygon: d.polygon, tone: tone(d), label: `${d.row + 1}.${d.position + 1}` }));

  return (
    <div>
      <nav class="crumbs">
        <a href="#/">Knihovny</a> › <a href={`#/library/${shelf?.libraryId}`}>{data.lib?.name}</a> › <a href={`#/shelf/${shelf?.id}`}>{shelf?.name}</a> › fotka
      </nav>
      <Section title="Rozpoznané knihy">
        {photo.status === 'processing' && !busy && <p class="muted">Fotka se zpracovává… <button class="small" onClick={rerun}>Spustit znovu</button></p>}
        {photo.status === 'error' && <p class="error">Chyba: {photo.error} <button class="small" onClick={rerun}>Zkusit znovu</button></p>}
        <PhotoOverlay blob={photo.blob} width={photo.width} height={photo.height} shapes={shapes} selected={sel} onSelect={setSel} />
        <p class="legend">
          <span class="dot tone-high" /> vysoká jistota <span class="dot tone-mid" /> ověřte <span class="dot tone-low" /> nejisté <span class="dot tone-accepted" /> potvrzeno
        </p>
        <p class="muted">
          {dets.length} hřbetů · {dets.filter((d) => d.status === 'accepted').length} potvrzeno · {pending.length} čeká
          {photo.stats ? ` · zpracováno za ${(photo.stats.ms / 1000).toFixed(1)} s v zařízení` : ''}
        </p>
        {busy && <Progress pct={busy.pct} label={busy.stage} />}
        <div class="toolbar">
          <button class="primary" disabled={!high.length || !!busy} onClick={acceptAllHigh}>Potvrdit jisté ({high.length})</button>
          <button disabled={!unresolved.length || !!busy} onClick={runOnline} title={data.settings.onlineEnabled ? '' : 'Zapněte online vyhledávání v Nastavení'}>
            Dohledat online ({unresolved.length})
          </button>
          <button disabled={!!busy} onClick={rerun}>Znovu rozpoznat</button>
          <label class="check"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll((e.target as HTMLInputElement).checked)} /> i hřbety bez textu</label>
        </div>
        {!data.settings.onlineEnabled && unresolved.length > 0 && (
          <p class="hint">Nejasné hřbety lze dohledat v Google Books / Open Library. Odesílá se jen přečtený text, nikdy fotka. <a href="#/settings">Zapnout v Nastavení</a></p>
        )}
      </Section>

      <ol class="det-list" ref={listRef}>
        {visible.map((d) => {
          const c = d.candidates[0];
          return (
            <li key={d.id} data-id={d.id} class={`det ${sel === d.id ? 'sel' : ''} st-${d.status}`} onClick={() => setSel(d.id)}>
              <div class="det-head">
                <span class="pos">řada {d.row + 1}, pozice {d.position + 1}</span>
                {d.status === 'pending' && c && <Confidence value={d.confidence} />}
                {d.status === 'accepted' && <span class="badge conf-high">v katalogu</span>}
                {d.status === 'rejected' && <span class="badge">odmítnuto</span>}
              </div>
              <p class="ocr">{d.ocrText ? <>„{d.ocrText}“</> : <em class="muted">bez čitelného textu</em>}</p>
              {c && d.status !== 'rejected' && (
                <div class="best">
                  <Cover book={{ title: c.title, coverUrl: c.coverUrl }} size="s" />
                  <div>
                    <strong>{c.title}</strong>
                    <span class="muted">{authorsText(c.authors)}</span>
                    <span class="muted small">{sourceLabel(c)}</span>
                  </div>
                </div>
              )}
              <div class="det-actions">
                {d.status === 'pending' && c && <button class="primary small" onClick={() => accept(d, c)}>✓ Potvrdit</button>}
                {d.status !== 'accepted' && <button class="small" onClick={() => setPicker(d)}>✎ {c ? 'Opravit' : 'Doplnit'}</button>}
                {d.status === 'pending' && <button class="small" onClick={async () => { await rejectDetection(d.id); invalidate(); }}>✗ Odmítnout</button>}
                {d.status === 'rejected' && <button class="small" onClick={async () => { await updateDetection(d.id, { status: 'pending' }); invalidate(); }}>Vrátit</button>}
                {d.status === 'accepted' && d.copyId && (
                  <button class="small" onClick={async () => { await deleteCopy(d.copyId!); invalidate(); }}>Zrušit potvrzení</button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {picker && (
        <BookPicker
          ocrText={picker.ocrText}
          candidates={picker.candidates}
          onClose={() => setPicker(null)}
          onPick={async (c) => {
            await accept(picker, c);
            setPicker(null);
          }}
        />
      )}
      <p><button onClick={() => go('shelf', shelf!.id)}>← Zpět na polici</button></p>
    </div>
  );
}
