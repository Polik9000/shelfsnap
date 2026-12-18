import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { Book } from '../../db/types';
import { AUTO_ACCEPT, SUGGEST } from '../../services/recognize';

export function Cover({ book, size = 'm' }: { book: Pick<Book, 'title' | 'coverUrl'>; size?: 's' | 'm' | 'l' }) {
  const [failed, setFailed] = useState(false);
  const initials = book.title.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  return (
    <div class={`cover cover-${size}`}>
      {book.coverUrl && !failed ? (
        <img src={book.coverUrl} alt="" loading="lazy" referrerpolicy="no-referrer" onError={() => setFailed(true)} />
      ) : (
        <span>{initials}</span>
      )}
    </div>
  );
}

export function Confidence({ value }: { value: number }) {
  const cls = value >= AUTO_ACCEPT ? 'high' : value >= SUGGEST ? 'mid' : 'low';
  const label = value >= AUTO_ACCEPT ? 'vysoká jistota' : value >= SUGGEST ? 'ověřte' : 'nejisté';
  return (
    <span class={`badge conf-${cls}`} title={`jistota ${(value * 100).toFixed(0)} %`}>
      {label} {(value * 100).toFixed(0)} %
    </span>
  );
}

export function Empty({ children }: { children: ComponentChildren }) {
  return <div class="empty">{children}</div>;
}

export function Section({ title, actions, children }: { title: string; actions?: ComponentChildren; children: ComponentChildren }) {
  return (
    <section class="section">
      <header class="section-head">
        <h2>{title}</h2>
        <div class="actions">{actions}</div>
      </header>
      {children}
    </section>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ComponentChildren }) {
  return (
    <div class="modal-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="modal" role="dialog" aria-label={title}>
        <header>
          <h3>{title}</h3>
          <button class="icon" aria-label="Zavřít" onClick={onClose}>
            ✕
          </button>
        </header>
        <div class="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Progress({ pct, label }: { pct: number; label?: string }) {
  return (
    <div class="progress" role="progressbar" aria-valuenow={Math.round(pct * 100)}>
      <div style={{ width: `${Math.round(pct * 100)}%` }} />
      {label && <span>{label}</span>}
    </div>
  );
}

export const authorsText = (a?: string[]) => (a && a.length ? a.join(', ') : 'neznámý autor');
