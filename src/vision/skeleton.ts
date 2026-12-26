/**
 * Thinning a binary image to one-pixel-wide centre lines (Zhang and Suen,
 * "A fast parallel algorithm for thinning digital patterns", CACM 1984), and
 * the neighbourhood measures used to find line ends and junctions.
 */

import type { Mask } from './raster';

/** Offsets of the 8 neighbours in order P2…P9 (N, NE, E, SE, S, SW, W, NW). */
export const RING: readonly [number, number][] = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
];

export function thin(m: Mask): Mask {
  const { width: W, height: H } = m;
  const img = Uint8Array.from(m.data);
  // Clear the border so neighbour lookups never leave the image.
  for (let x = 0; x < W; x++) {
    img[x] = 0;
    img[(H - 1) * W + x] = 0;
  }
  for (let y = 0; y < H; y++) {
    img[y * W] = 0;
    img[y * W + W - 1] = 0;
  }
  let candidates: number[] = [];
  for (let i = 0; i < W * H; i++) if (img[i]) candidates.push(i);
  const offsets = RING.map(([dx, dy]) => dy * W + dx);
  const remove: number[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (let step = 0; step < 2; step++) {
      remove.length = 0;
      for (const i of candidates) {
        if (!img[i]) continue;
        const p = offsets.map((o) => img[i + o]!);
        let b = 0;
        for (const v of p) b += v;
        if (b < 2 || b > 6) continue;
        let a = 0;
        for (let k = 0; k < 8; k++) if (!p[k] && p[(k + 1) % 8]) a++;
        if (a !== 1) continue;
        const [p2, , p4, , p6, , p8] = p as [number, number, number, number, number, number, number, number];
        if (step === 0) {
          if (p2 * p4 * p6 !== 0 || p4 * p6 * p8 !== 0) continue;
        } else if (p2 * p4 * p8 !== 0 || p2 * p6 * p8 !== 0) continue;
        remove.push(i);
      }
      for (const i of remove) img[i] = 0;
      if (remove.length) changed = true;
    }
    candidates = candidates.filter((i) => img[i]);
  }
  // Zhang–Suen can leave staircase pixels that make a line two pixels thick at
  // diagonal steps; remove a pixel whose removal keeps its neighbours connected
  // and which has a 4-neighbour in two perpendicular directions.
  for (const i of candidates) {
    if (!img[i]) continue;
    const n = img[i - W]!;
    const s = img[i + W]!;
    const e = img[i + 1]!;
    const w = img[i - 1]!;
    if (
      (n && e && !img[i - W + 1] && !s && !w) ||
      (e && s && !img[i + W + 1] && !n && !w) ||
      (s && w && !img[i + W - 1] && !n && !e) ||
      (w && n && !img[i - W - 1] && !s && !e)
    ) {
      // Removing a corner pixel of an L keeps the diagonal connection.
      const p = offsets.map((o) => img[i + o]!);
      let b = 0;
      for (const v of p) b += v;
      if (b === 2) img[i] = 0;
    }
  }
  return { width: W, height: H, data: img };
}

/** Number of separate runs of set pixels around a pixel (the crossing number): 1 at a line end, 2 along a line, 3+ at a junction. */
export function crossingNumber(img: Uint8Array, W: number, i: number): number {
  let runs = 0;
  let prev = img[i + RING[7]![1] * W + RING[7]![0]]!;
  for (const [dx, dy] of RING) {
    const v = img[i + dy * W + dx]!;
    if (v && !prev) runs++;
    prev = v;
  }
  // A full ring of set pixels has no 0 → 1 transition.
  return runs;
}

export function neighbourCount(img: Uint8Array, W: number, i: number): number {
  let n = 0;
  for (const [dx, dy] of RING) n += img[i + dy * W + dx]!;
  return n;
}
