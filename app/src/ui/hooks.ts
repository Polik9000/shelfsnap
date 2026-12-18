import { useCallback, useEffect, useState } from 'preact/hooks';

// --- tiny hash router ---------------------------------------------------

export function useRoute(): string[] {
  const parse = () => (location.hash.replace(/^#\/?/, '') || '').split('/').filter(Boolean).map(decodeURIComponent);
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => setRoute(parse());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function go(...parts: string[]) {
  location.hash = '#/' + parts.map(encodeURIComponent).join('/');
}

// --- data refresh bus ---------------------------------------------------

let version = 0;
const listeners = new Set<() => void>();
export function invalidate() {
  version++;
  listeners.forEach((l) => l());
}

/** Load async data; reloads whenever invalidate() is called or deps change. */
export function useData<T>(fn: () => Promise<T>, deps: unknown[] = []): { data: T | undefined; loading: boolean; error?: string; reload: () => void } {
  const [state, setState] = useState<{ data?: T; loading: boolean; error?: string }>({ loading: true });
  const [v, setV] = useState(version);
  useEffect(() => {
    const l = () => setV(version);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  const load = useCallback(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    fn()
      .then((data) => alive && setState({ data, loading: false }))
      .catch((e) => alive && setState({ loading: false, error: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, v]);
  useEffect(load, [load]);
  return { data: state.data, loading: state.loading, error: state.error, reload: invalidate };
}

export function useObjectUrl(blob: Blob | undefined): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) return;
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}

// --- toasts -------------------------------------------------------------

type Toast = { id: number; text: string; kind: 'info' | 'error' };
const toastListeners = new Set<(t: Toast[]) => void>();
let toasts: Toast[] = [];
let tid = 0;
export function toast(text: string, kind: 'info' | 'error' = 'info') {
  const t = { id: ++tid, text, kind };
  toasts = [...toasts, t];
  toastListeners.forEach((l) => l(toasts));
  setTimeout(() => {
    toasts = toasts.filter((x) => x.id !== t.id);
    toastListeners.forEach((l) => l(toasts));
  }, kind === 'error' ? 7000 : 3500);
}
export function useToasts() {
  const [t, setT] = useState<Toast[]>(toasts);
  useEffect(() => {
    toastListeners.add(setT);
    return () => {
      toastListeners.delete(setT);
    };
  }, []);
  return t;
}
