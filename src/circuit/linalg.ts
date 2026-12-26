/**
 * Dense linear solve: LU decomposition with partial pivoting, then iterative
 * refinement with residuals computed in double-double precision.
 *
 * Hand-drawn circuits give systems of a few dozen unknowns at most, so a dense
 * O(n³) factorisation is both the simplest and the fastest choice here. The
 * refinement matters for one awkward but common case: part of a circuit that
 * is joined to the rest only through a reverse-biased diode or an open path is
 * held in place by conductances of 10⁻¹² S next to ordinary ones of 1 S. The
 * matrix then has a condition number near 10¹², and a plain solve leaves that
 * part's voltage wandering by tens of microvolts from one Newton iteration to
 * the next. Residuals accurate to about 32 digits bring the answer back to
 * full double precision (as long as the condition number is below about 10¹⁵).
 */

export class Matrix {
  readonly data: Float64Array;
  constructor(readonly n: number) {
    this.data = new Float64Array(n * n);
  }
  get(r: number, c: number): number {
    return this.data[r * this.n + c]!;
  }
  /** Adds v at (r, c); stamps into a reference row or column (index −1) are dropped. */
  add(r: number, c: number, v: number): void {
    if (r < 0 || c < 0) return;
    this.data[r * this.n + c]! += v;
  }
  clear(): void {
    this.data.fill(0);
  }
}

interface Factors {
  lu: Float64Array;
  perm: Int32Array;
}

function factor(a: Matrix): Factors | null {
  const n = a.n;
  const m = Float64Array.from(a.data);
  const perm = new Int32Array(n);
  for (let i = 0; i < n; i++) perm[i] = i;
  let scale = 0;
  for (const v of m) scale = Math.max(scale, Math.abs(v));
  const tiny = Math.max(1e-300, scale * 1e-18);
  for (let k = 0; k < n; k++) {
    let p = k;
    let best = Math.abs(m[k * n + k]!);
    for (let r = k + 1; r < n; r++) {
      const v = Math.abs(m[r * n + k]!);
      if (v > best) {
        best = v;
        p = r;
      }
    }
    if (best <= tiny) return null;
    if (p !== k) {
      for (let c = 0; c < n; c++) {
        const t = m[k * n + c]!;
        m[k * n + c] = m[p * n + c]!;
        m[p * n + c] = t;
      }
      const t = perm[k]!;
      perm[k] = perm[p]!;
      perm[p] = t;
    }
    const pivot = m[k * n + k]!;
    for (let r = k + 1; r < n; r++) {
      const f = m[r * n + k]! / pivot;
      m[r * n + k] = f;
      if (f === 0) continue;
      for (let c = k + 1; c < n; c++) m[r * n + c]! -= f * m[k * n + c]!;
    }
  }
  return { lu: m, perm };
}

function substitute({ lu, perm }: Factors, b: Float64Array): Float64Array {
  const n = perm.length;
  const x = new Float64Array(n);
  for (let r = 0; r < n; r++) {
    let s = b[perm[r]!]!;
    for (let c = 0; c < r; c++) s -= lu[r * n + c]! * x[c]!;
    x[r] = s;
  }
  for (let r = n - 1; r >= 0; r--) {
    let s = x[r]!;
    for (let c = r + 1; c < n; c++) s -= lu[r * n + c]! * x[c]!;
    x[r] = s / lu[r * n + r]!;
  }
  return x;
}

const SPLITTER = 134217729; // 2^27 + 1, for Dekker's exact product

/** b − A·x for each row, accurate to about 32 significant digits (Dekker's TwoProduct and Knuth's TwoSum). */
export function residual(a: Matrix, x: Float64Array, b: Float64Array): Float64Array {
  const n = a.n;
  const out = new Float64Array(n);
  const xs = new Float64Array(n * 2);
  for (let j = 0; j < n; j++) {
    const t = SPLITTER * x[j]!;
    const hi = t - (t - x[j]!);
    xs[2 * j] = hi;
    xs[2 * j + 1] = x[j]! - hi;
  }
  for (let i = 0; i < n; i++) {
    let s = b[i]!;
    let e = 0;
    for (let j = 0; j < n; j++) {
      const av = a.data[i * n + j]!;
      if (av === 0) continue;
      const xv = x[j]!;
      // prod + err = av·xv exactly.
      const prod = av * xv;
      const t = SPLITTER * av;
      const ah = t - (t - av);
      const al = av - ah;
      const xh = xs[2 * j]!;
      const xl = xs[2 * j + 1]!;
      const perr = ah * xh - prod + ah * xl + al * xh + al * xl;
      const p = -prod;
      const q = -perr;
      // s + p with its rounding error.
      const sum = s + p;
      const bb = sum - s;
      const err = s - (sum - bb) + (p - bb);
      s = sum;
      e += err + q;
    }
    out[i] = s + e;
  }
  return out;
}

/** Solves A·x = b. Returns null when A is singular to working precision. */
export function solve(a: Matrix, b: Float64Array): Float64Array | null {
  const f = factor(a);
  if (!f) return null;
  const x = substitute(f, b);
  for (let k = 0; k < 3; k++) {
    const r = residual(a, x, b);
    const d = substitute(f, r);
    let change = 0;
    let size = 0;
    for (let i = 0; i < x.length; i++) {
      x[i]! += d[i]!;
      change = Math.max(change, Math.abs(d[i]!));
      size = Math.max(size, Math.abs(x[i]!));
    }
    if (change <= 1e-17 * size) break;
  }
  return x;
}
