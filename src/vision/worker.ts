/// <reference lib="webworker" />
/** Runs recognition off the main thread so the page stays responsive. */
import { recognise } from './recognize';

self.onmessage = (event: MessageEvent<{ width: number; height: number; data: Uint8ClampedArray }>) => {
  try {
    const r = recognise(event.data);
    // The working image goes back separately and is transferred, not copied.
    const image = r.image;
    const pixels = image.data instanceof Uint8ClampedArray ? image.data : new Uint8ClampedArray(image.data);
    (self as unknown as Worker).postMessage(
      { ok: true, recognition: { ...r, image: { width: image.width, height: image.height, data: pixels } } },
      [pixels.buffer],
    );
  } catch (e) {
    (self as unknown as Worker).postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
