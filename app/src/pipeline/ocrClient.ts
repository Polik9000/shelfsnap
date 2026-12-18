import type { PipelineResult } from './pipeline';

type Pending = {
  resolve: (r: PipelineResult) => void;
  reject: (e: Error) => void;
  onProgress?: (stage: string, pct: number) => void;
};

/** Main-thread wrapper around the OCR Web Worker. Photos never leave the device. */
export class OcrClient {
  private worker: Worker | null = null;
  private pending = new Map<number, Pending>();
  private seq = 0;
  private ready: Promise<number> | null = null;

  /** absolute base URL of the app (the worker resolves model URLs against it) */
  constructor(private base = new URL(import.meta.env.BASE_URL, document.baseURI).href) {}

  private ensure(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (ev) => {
        const m = ev.data;
        const p = this.pending.get(m.id);
        if (m.type === 'progress') p?.onProgress?.(m.stage, m.pct);
        else if (m.type === 'result') {
          this.pending.delete(m.id);
          p?.resolve(m.result);
        } else if (m.type === 'error') {
          this.pending.delete(m.id);
          p?.reject(new Error(m.error));
        }
      };
    }
    return this.worker;
  }

  /** Load the models (downloads ~13 MB once, then cached by the service worker). */
  warmUp(): Promise<number> {
    if (!this.ready) {
      const w = this.ensure();
      this.ready = new Promise((resolve, reject) => {
        const onMsg = (ev: MessageEvent) => {
          if (ev.data.type === 'ready') {
            w.removeEventListener('message', onMsg);
            resolve(ev.data.threads);
          } else if (ev.data.type === 'error' && ev.data.id === undefined) {
            w.removeEventListener('message', onMsg);
            reject(new Error(ev.data.error));
          }
        };
        w.addEventListener('message', onMsg);
        w.postMessage({ type: 'init', base: this.base });
      });
    }
    return this.ready;
  }

  async process(image: Blob | ImageBitmap, onProgress?: (stage: string, pct: number) => void): Promise<PipelineResult> {
    const w = this.ensure();
    const bitmap = image instanceof Blob ? await createImageBitmap(image, { imageOrientation: 'from-image' }) : image;
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      w.postMessage({ type: 'process', id, base: this.base, bitmap }, [bitmap]);
    });
  }
}

let client: OcrClient | null = null;
export function ocrClient(): OcrClient {
  if (!client) client = new OcrClient();
  return client;
}
