/** Helpers for writing small circuits by hand in tests. */

import type { Circuit, Part, Wire } from '../src/circuit/types';

type PartSpec = Part extends infer P ? (P extends Part ? Omit<P, 'id'> & { id?: string } : never) : never;

export function circuit(pointCount: number, parts: PartSpec[], wires: [number, number, number?][] = []): Circuit {
  return {
    pointCount,
    parts: parts.map((p, i) => ({ ...p, id: p.id ?? `p${i}` })),
    wires: wires.map(([a, b, length], i): Wire => ({ id: `w${i}`, a, b, length: length ?? 1 })),
  };
}

export const cell = (a: number, b: number, emf: number, internalResistance = 0.15): PartSpec => ({
  kind: 'cell',
  a,
  b,
  emf,
  internalResistance,
  cells: 1,
});

export const resistor = (a: number, b: number, resistance: number): PartSpec => ({
  kind: 'resistor',
  a,
  b,
  resistance,
  powerRating: 0.25,
});

/**
 * The principal branch of the Lambert W function of e^y, that is the w with
 * w + ln w = y. Working in logs lets y be in the hundreds, as it is for a
 * diode on a 9 V battery.
 */
export function lambertWOfExp(y: number): number {
  let w = y > 1 ? y - Math.log(y) : Math.exp(y) / (1 + Math.exp(y));
  for (let k = 0; k < 100; k++) {
    const f = w + Math.log(w) - y;
    const step = f / (1 + 1 / w);
    w -= step;
    if (Math.abs(step) <= 1e-15 * Math.abs(w)) break;
  }
  return w;
}

/**
 * Exact current of a source E in series with total resistance R and a diode
 * I = Is·(exp(Vd/nVt) − 1): I = (nVt/R)·W((Is·R/nVt)·exp((E + Is·R)/nVt)) − Is.
 */
export function diodeSeriesCurrent(e: number, r: number, is: number, nvt: number): number {
  const y = Math.log((is * r) / nvt) + (e + is * r) / nvt;
  return (nvt / r) * lambertWOfExp(y) - is;
}
