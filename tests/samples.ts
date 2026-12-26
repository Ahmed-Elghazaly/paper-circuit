/** Loads the bundled sample photos the way the app does, and caches what is read from them. */

import jpeg from 'jpeg-js';
import { readFileSync } from 'node:fs';
import samples from '../src/demo/samples.json';
import { pt } from '../src/vision/geometry';
import { recognise, type Recognition } from '../src/vision/recognize';

export type SampleMeta = (typeof samples)[number];

const cache = new Map<string, Recognition>();

export function sampleMeta(id: string): SampleMeta {
  const m = samples.find((s) => s.id === id);
  if (!m) throw new Error(`no sample ${id}`);
  return m;
}

export function samplePixels(id: string): { width: number; height: number; data: Uint8ClampedArray } {
  const d = jpeg.decode(readFileSync(`public/${sampleMeta(id).file}`), { useTArray: true, formatAsRGBA: true });
  return {
    width: d.width,
    height: d.height,
    data: new Uint8ClampedArray(d.data.buffer, d.data.byteOffset, d.data.byteLength),
  };
}

export function recogniseSample(id: string): Recognition {
  let r = cache.get(id);
  if (!r) {
    r = recognise(samplePixels(id));
    cache.set(id, r);
  }
  return r;
}

export const SAMPLE_IDS = samples.map((s) => s.id);

/** Two loops drawn so that their wires cross twice without a dot. */
export const CROSSING_LAYOUT = {
  nodes: {
    A: pt(30, 40),
    B: pt(150, 40),
    C: pt(150, 110),
    D: pt(30, 110),
    E: pt(90, 15),
    F: pt(90, 135),
    G: pt(190, 135),
    H: pt(190, 15),
  },
  runs: [
    { from: 'A', to: 'B', kinds: [] },
    { from: 'B', to: 'C', kinds: ['lamp' as const] },
    { from: 'C', to: 'D', kinds: [] },
    { from: 'D', to: 'A', kinds: [{ kind: 'cell' as const, forward: true }] },
    { from: 'E', to: 'F', kinds: ['resistor' as const] },
    { from: 'F', to: 'G', kinds: [] },
    { from: 'G', to: 'H', kinds: [{ kind: 'cell' as const, forward: true }] },
    { from: 'H', to: 'E', kinds: [] },
  ],
  junctions: [],
};
