/** Recognition in a Web Worker, falling back to the main thread where workers are unavailable. */
import { recognise, type Recognition } from './recognize';
import type { RGBAImage } from './raster';

let worker: Worker | null | undefined;

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
  }
  return worker;
}

export function recogniseAsync(img: RGBAImage): Promise<Recognition> {
  const w = getWorker();
  if (!w) return Promise.resolve(recognise(img));
  return new Promise((resolve, reject) => {
    const onMessage = (e: MessageEvent<{ ok: boolean; recognition?: Recognition; error?: string }>): void => {
      w.removeEventListener('message', onMessage);
      w.removeEventListener('error', onError);
      if (e.data.ok && e.data.recognition) resolve(e.data.recognition);
      else reject(new Error(e.data.error ?? 'Recognition failed'));
    };
    const onError = (): void => {
      w.removeEventListener('message', onMessage);
      w.removeEventListener('error', onError);
      // A worker that cannot start (for example in a locked-down frame): do it here instead.
      worker = null;
      try {
        resolve(recognise(img));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    w.addEventListener('message', onMessage);
    w.addEventListener('error', onError);
    const copy = new Uint8ClampedArray(img.data);
    w.postMessage({ width: img.width, height: img.height, data: copy }, [copy.buffer]);
  });
}
