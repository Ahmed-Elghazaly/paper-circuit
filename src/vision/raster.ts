/**
 * Pixel-level image processing for the recogniser: resizing, separating ink
 * from paper under uneven light, connected components and the Euclidean
 * distance transform.
 */

export interface RGBAImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export interface Mask {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface FloatImage {
  width: number;
  height: number;
  data: Float32Array;
}

/** Downscales by area averaging so that the longer side is at most `maxSide` (never upscales). */
export function resizeRGBA(img: RGBAImage, maxSide: number): RGBAImage {
  const s = Math.min(1, maxSide / Math.max(img.width, img.height));
  if (s >= 1) return img;
  const W = Math.max(1, Math.round(img.width * s));
  const H = Math.max(1, Math.round(img.height * s));
  const out = new Uint8ClampedArray(W * H * 4);
  const fx = img.width / W;
  const fy = img.height / H;
  for (let y = 0; y < H; y++) {
    const sy0 = y * fy;
    const sy1 = sy0 + fy;
    for (let x = 0; x < W; x++) {
      const sx0 = x * fx;
      const sx1 = sx0 + fx;
      const acc = [0, 0, 0, 0];
      let wsum = 0;
      for (let yy = Math.floor(sy0); yy < Math.ceil(sy1); yy++) {
        const wy = Math.min(yy + 1, sy1) - Math.max(yy, sy0);
        for (let xx = Math.floor(sx0); xx < Math.ceil(sx1); xx++) {
          const wx = Math.min(xx + 1, sx1) - Math.max(xx, sx0);
          const wgt = wx * wy;
          const i = (Math.min(yy, img.height - 1) * img.width + Math.min(xx, img.width - 1)) * 4;
          for (let c = 0; c < 4; c++) acc[c]! += img.data[i + c]! * wgt;
          wsum += wgt;
        }
      }
      for (let c = 0; c < 4; c++) out[(y * W + x) * 4 + c] = acc[c]! / wsum;
    }
  }
  return { width: W, height: H, data: out };
}

/**
 * Running maximum (or minimum) over a window of `k` samples along rows or
 * columns, in O(1) per sample (van Herk / Gil–Werman).
 */
function runningExtreme(
  src: Float32Array,
  W: number,
  H: number,
  k: number,
  horizontal: boolean,
  max: boolean,
): Float32Array {
  const out = new Float32Array(src.length);
  const n = horizontal ? W : H;
  const lines = horizontal ? H : W;
  const r = Math.floor(k / 2);
  const g = new Float32Array(n + k);
  const h = new Float32Array(n + k);
  const line = new Float32Array(n + 2 * r + k);
  const pick = max ? Math.max : Math.min;
  const pad = max ? -Infinity : Infinity;
  for (let l = 0; l < lines; l++) {
    const at = (i: number): number => (horizontal ? l * W + i : i * W + l);
    const m = n + 2 * r;
    for (let i = 0; i < m + k; i++) {
      const j = i - r;
      line[i] = j >= 0 && j < n ? src[at(j)]! : pad;
    }
    const len = m + k;
    for (let i = 0; i < len; i++) g[i] = i % k === 0 ? line[i]! : pick(g[i - 1]!, line[i]!);
    for (let i = len - 1; i >= 0; i--) h[i] = i % k === k - 1 || i === len - 1 ? line[i]! : pick(h[i + 1]!, line[i]!);
    for (let i = 0; i < n; i++) {
      // Window [i, i + 2r] in padded coordinates.
      const a = i;
      const b = i + 2 * r;
      out[at(i)] = pick(h[a]!, g[b]!);
    }
  }
  return out;
}

/** Grey-level closing (a maximum filter, then a minimum filter) with a k × k square. */
export function closing(src: Float32Array, W: number, H: number, k: number): Float32Array {
  const d = runningExtreme(runningExtreme(src, W, H, k, true, true), W, H, k, false, true);
  return runningExtreme(runningExtreme(d, W, H, k, true, false), W, H, k, false, false);
}

/**
 * How much darker than the paper each pixel is, 0 (paper) to 1 (black).
 *
 * The darkest of the three channels catches blue, red and black ink alike.
 * The paper's own brightness is estimated by a grey-level closing with a
 * window wider than any pen stroke: it fills in thin dark lines but follows
 * the light across the page, shadows, and the edge of the sheet against the
 * table, so none of those turn into ink. Each pixel is divided by it.
 */
export function inkDarkness(img: RGBAImage, window: number): { ink: FloatImage; background: FloatImage } {
  const { width: W, height: H, data } = img;
  const lum = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) lum[i] = Math.min(data[4 * i]!, data[4 * i + 1]!, data[4 * i + 2]!);
  const paper = closing(lum, W, H, window | 1);
  const ink = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) ink[i] = Math.max(0, Math.min(1, 1 - lum[i]! / Math.max(paper[i]!, 1)));
  return { ink: { width: W, height: H, data: ink }, background: { width: W, height: H, data: paper } };
}

/**
 * The sheet of paper, found by growing a region from the brightest part of
 * the middle of the photo across the background estimate. Light falls off
 * gradually across a page (and across a soft shadow), but changes in a step
 * at the paper's edge, so the growth stops there. Returns null when the
 * region would cover nearly the whole frame (no table in view) or too little
 * of it to trust.
 */
export function paperRegion(background: FloatImage, block: number): Mask | null {
  const { width: W, height: H, data } = background;
  const gw = Math.ceil(W / block);
  const gh = Math.ceil(H / block);
  const g = new Float32Array(gw * gh);
  for (let by = 0; by < gh; by++)
    for (let bx = 0; bx < gw; bx++) {
      const x = Math.min(W - 1, Math.floor((bx + 0.5) * block));
      const y = Math.min(H - 1, Math.floor((by + 0.5) * block));
      g[by * gw + bx] = data[y * W + x]!;
    }
  // Seed: the brightest block in the middle third of the frame.
  let seed = -1;
  for (let by = Math.floor(gh / 3); by < Math.ceil((2 * gh) / 3); by++)
    for (let bx = Math.floor(gw / 3); bx < Math.ceil((2 * gw) / 3); bx++) {
      const i = by * gw + bx;
      if (seed < 0 || g[i]! > g[seed]!) seed = i;
    }
  if (seed < 0) return null;
  const inside = new Uint8Array(gw * gh);
  inside[seed] = 1;
  const stack = [seed];
  let count = 1;
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % gw;
    const y = (i - x) / gw;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue;
        const j = yy * gw + xx;
        if (inside[j]) continue;
        if (Math.abs(g[j]! - g[i]!) < 0.06 * Math.max(g[i]!, 1) && g[j]! > 0.45 * g[seed]!) {
          inside[j] = 1;
          count++;
          stack.push(j);
        }
      }
  }
  if (count > 0.985 * gw * gh || count < 0.2 * gw * gh) return null;
  const filled = fillHoles({ width: gw, height: gh, data: inside });
  // Keep one block clear of the edge.
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const bx = Math.min(gw - 1, Math.floor(x / block));
      const by = Math.min(gh - 1, Math.floor(y / block));
      let ok = 1;
      for (let dy = -1; dy <= 1 && ok; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = bx + dx;
          const yy = by + dy;
          if (xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue;
          if (!filled.data[yy * gw + xx]) {
            ok = 0;
            break;
          }
        }
      out[y * W + x] = ok;
    }
  return { width: W, height: H, data: out };
}

/** Median and a robust spread (1.4826 × median absolute deviation) of the darkness values in a mask. */
export function robustStats(ink: FloatImage, mask: Mask | null, step = 3): { median: number; sigma: number } {
  const vals: number[] = [];
  for (let i = 0; i < ink.data.length; i += step) if (!mask || mask.data[i]) vals.push(ink.data[i]!);
  vals.sort((a, b) => a - b);
  const median = vals[Math.floor(vals.length / 2)] ?? 0;
  const dev = vals.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  return { median, sigma: 1.4826 * (dev[Math.floor(dev.length / 2)] ?? 0) };
}

/** Hysteresis threshold: pixels above `lo` that are connected to a pixel above `hi`. */
export function hysteresis(ink: FloatImage, lo: number, hi: number, mask: Mask | null): Mask {
  const { width: W, height: H, data } = ink;
  const out = new Uint8Array(W * H);
  const stack: number[] = [];
  for (let i = 0; i < W * H; i++) {
    if (data[i]! >= hi && (!mask || mask.data[i]) && !out[i]) {
      out[i] = 1;
      stack.push(i);
      while (stack.length) {
        const p = stack.pop()!;
        const x = p % W;
        const y = (p - x) / W;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            const yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
            const q = yy * W + xx;
            if (!out[q] && data[q]! >= lo && (!mask || mask.data[q])) {
              out[q] = 1;
              stack.push(q);
            }
          }
      }
    }
  }
  return { width: W, height: H, data: out };
}

export interface Components {
  labels: Int32Array;
  sizes: number[];
  /** Bounding boxes [x0, y0, x1, y1] (inclusive). */
  boxes: [number, number, number, number][];
}

/** Connected components of the set pixels (8-connected, or 4-connected when `eight` is false). */
export function components(m: Mask, eight = true): Components {
  const { width: W, height: H, data } = m;
  const labels = new Int32Array(W * H).fill(-1);
  const sizes: number[] = [];
  const boxes: [number, number, number, number][] = [];
  const stack: number[] = [];
  for (let i = 0; i < W * H; i++) {
    if (!data[i] || labels[i]! >= 0) continue;
    const id = sizes.length;
    let size = 0;
    const box: [number, number, number, number] = [W, H, -1, -1];
    labels[i] = id;
    stack.push(i);
    while (stack.length) {
      const p = stack.pop()!;
      size++;
      const x = p % W;
      const y = (p - x) / W;
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (!eight && dx !== 0 && dy !== 0) continue;
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          const q = yy * W + xx;
          if (data[q] && labels[q]! < 0) {
            labels[q] = id;
            stack.push(q);
          }
        }
    }
    sizes.push(size);
    boxes.push(box);
  }
  return { labels, sizes, boxes };
}

/** Fills enclosed background regions (4-connected background not reaching the border). */
export function fillHoles(m: Mask): Mask {
  const { width: W, height: H } = m;
  const inv = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) inv[i] = m.data[i] ? 0 : 1;
  const c = components({ width: W, height: H, data: inv }, false);
  const touches = new Set<number>();
  for (let x = 0; x < W; x++) {
    touches.add(c.labels[x]!);
    touches.add(c.labels[(H - 1) * W + x]!);
  }
  for (let y = 0; y < H; y++) {
    touches.add(c.labels[y * W]!);
    touches.add(c.labels[y * W + W - 1]!);
  }
  const out = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) out[i] = m.data[i] || !touches.has(c.labels[i]!) ? 1 : 0;
  return { width: W, height: H, data: out };
}

/** Removes connected components smaller than `minSize` pixels. */
export function removeSmall(m: Mask, minSize: number): Mask {
  const c = components(m);
  const out = new Uint8Array(m.data.length);
  for (let i = 0; i < out.length; i++) out[i] = m.data[i] && c.sizes[c.labels[i]!]! >= minSize ? 1 : 0;
  return { width: m.width, height: m.height, data: out };
}

/**
 * Exact Euclidean distance from every set pixel to the nearest unset one
 * (Felzenszwalb and Huttenlocher's lower-envelope algorithm).
 */
export function distanceTransform(m: Mask): FloatImage {
  const { width: W, height: H, data } = m;
  const INF = 1e20;
  const f = new Float64Array(Math.max(W, H));
  const d = new Float64Array(Math.max(W, H));
  const v = new Int32Array(Math.max(W, H));
  const z = new Float64Array(Math.max(W, H) + 1);
  const grid = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) grid[i] = data[i] ? INF : 0;
  const pass = (n: number, get: (k: number) => number, set: (k: number, val: number) => void): void => {
    for (let k = 0; k < n; k++) f[k] = get(k);
    let j = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s = (f[q]! + q * q - (f[v[j]!]! + v[j]! * v[j]!)) / (2 * q - 2 * v[j]!);
      while (s <= z[j]!) {
        j--;
        s = (f[q]! + q * q - (f[v[j]!]! + v[j]! * v[j]!)) / (2 * q - 2 * v[j]!);
      }
      j++;
      v[j] = q;
      z[j] = s;
      z[j + 1] = INF;
    }
    j = 0;
    for (let q = 0; q < n; q++) {
      while (z[j + 1]! < q) j++;
      d[q] = (q - v[j]!) * (q - v[j]!) + f[v[j]!]!;
    }
    for (let k = 0; k < n; k++) set(k, d[k]!);
  };
  for (let x = 0; x < W; x++)
    pass(
      H,
      (k) => grid[k * W + x]!,
      (k, val) => (grid[k * W + x] = val),
    );
  for (let y = 0; y < H; y++)
    pass(
      W,
      (k) => grid[y * W + k]!,
      (k, val) => (grid[y * W + k] = val),
    );
  const out = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) out[i] = Math.sqrt(grid[i]!);
  return { width: W, height: H, data: out };
}
