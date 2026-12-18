/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/wasm';
import { rgbFromRGBA, type RGBImage } from './geometry';
import { ShelfPipeline } from './pipeline';

declare const self: DedicatedWorkerGlobalScope;

let pipeline: Promise<ShelfPipeline> | null = null;

function init(base: string) {
  if (!pipeline) {
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    pipeline = ShelfPipeline.create(ort, base);
  }
  return pipeline;
}

function draw(bitmap: ImageBitmap, maxSide: number): RGBImage {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  return rgbFromRGBA(ctx.getImageData(0, 0, w, h).data, w, h);
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data;
  try {
    if (msg.type === 'init') {
      await init(msg.base);
      self.postMessage({ type: 'ready', threads: ort.env.wasm.numThreads });
    } else if (msg.type === 'process') {
      const p = await init(msg.base);
      const bitmap: ImageBitmap = msg.bitmap;
      const detImg = draw(bitmap, msg.detSide ?? 1600);
      const recImg = Math.max(bitmap.width, bitmap.height) > (msg.detSide ?? 1600) ? draw(bitmap, msg.recSide ?? 2400) : detImg;
      bitmap.close();
      const result = await p.run(detImg, recImg, {
        onProgress: (stage, pct) => self.postMessage({ type: 'progress', id: msg.id, stage, pct }),
      });
      self.postMessage({ type: 'result', id: msg.id, result });
    }
  } catch (e) {
    self.postMessage({ type: 'error', id: msg.id, error: e instanceof Error ? e.message : String(e) });
  }
};
