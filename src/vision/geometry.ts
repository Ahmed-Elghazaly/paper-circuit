/** Small 2-D geometry helpers for the recogniser and the drawing generator. */

export interface Point {
  x: number;
  y: number;
}

export const pt = (x: number, y: number): Point => ({ x, y });
export const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Point, k: number): Point => ({ x: a.x * k, y: a.y * k });
export const dot = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;
export const cross = (a: Point, b: Point): number => a.x * b.y - a.y * b.x;
export const len = (a: Point): number => Math.hypot(a.x, a.y);
export const dist = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);
export const lerp = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const mid = (a: Point, b: Point): Point => lerp(a, b, 0.5);

export function unit(a: Point): Point {
  const l = len(a);
  return l > 0 ? { x: a.x / l, y: a.y / l } : { x: 1, y: 0 };
}

export function rotate(a: Point, angle: number): Point {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: a.x * c - a.y * s, y: a.x * s + a.y * c };
}

export const perp = (a: Point): Point => ({ x: -a.y, y: a.x });

/** Angle between two directions in [0, π]. */
export function angleBetween(a: Point, b: Point): number {
  return Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b)))));
}

/** Angle between two lines (directions without sign) in [0, π/2]. */
export function lineAngle(a: Point, b: Point): number {
  const t = angleBetween(a, b);
  return Math.min(t, Math.PI - t);
}

/** Signed turn from direction a to direction b, in (−π, π]. */
export function turn(a: Point, b: Point): number {
  return Math.atan2(cross(a, b), dot(a, b));
}

export function polylineLength(p: readonly Point[]): number {
  let s = 0;
  for (let i = 1; i < p.length; i++) s += dist(p[i - 1]!, p[i]!);
  return s;
}

/** Distance from p to the segment ab, and the parameter t ∈ [0, 1] of the closest point. */
export function segmentDistance(p: Point, a: Point, b: Point): { d: number; t: number } {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0;
  return { d: dist(p, lerp(a, b, t)), t };
}

/** Closest point on a polyline to p: distance, index of the segment and its parameter. */
export function polylineDistance(p: Point, line: readonly Point[]): { d: number; i: number; t: number } {
  let best = { d: Infinity, i: 0, t: 0 };
  for (let i = 1; i < line.length; i++) {
    const s = segmentDistance(p, line[i - 1]!, line[i]!);
    if (s.d < best.d) best = { d: s.d, i: i - 1, t: s.t };
  }
  if (line.length === 1) best = { d: dist(p, line[0]!), i: 0, t: 0 };
  return best;
}

/** Ramer–Douglas–Peucker simplification; returns the indices kept. */
export function simplify(points: readonly Point[], epsilon: number): number[] {
  const n = points.length;
  if (n <= 2) return points.map((_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segmentDistance(points[i]!, points[a]!, points[b]!).d;
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > epsilon && at > 0) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  const out: number[] = [];
  keep.forEach((k, i) => {
    if (k) out.push(i);
  });
  return out;
}

/** Signed area by the shoelace formula (positive for counter-clockwise in y-up axes). */
export function polygonArea(p: readonly Point[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!;
    const b = p[(i + 1) % p.length]!;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

export function polygonPerimeter(p: readonly Point[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) s += dist(p[i]!, p[(i + 1) % p.length]!);
  return s;
}

export function centroid(p: readonly Point[]): Point {
  let x = 0;
  let y = 0;
  for (const q of p) {
    x += q.x;
    y += q.y;
  }
  return { x: x / Math.max(1, p.length), y: y / Math.max(1, p.length) };
}

/** Convex hull by Andrew's monotone chain, counter-clockwise (in y-up axes). */
export function convexHull(points: readonly Point[]): Point[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length <= 2) return p;
  const lower: Point[] = [];
  for (const q of p) {
    while (
      lower.length >= 2 &&
      cross(sub(lower[lower.length - 1]!, lower[lower.length - 2]!), sub(q, lower[lower.length - 1]!)) <= 0
    )
      lower.pop();
    lower.push(q);
  }
  const upper: Point[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]!;
    while (
      upper.length >= 2 &&
      cross(sub(upper[upper.length - 1]!, upper[upper.length - 2]!), sub(q, upper[upper.length - 1]!)) <= 0
    )
      upper.pop();
    upper.push(q);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** Minimum-area enclosing rectangle of a convex polygon (rotating calipers over its edges). */
export function minAreaRect(hull: readonly Point[]): {
  area: number;
  width: number;
  height: number;
  angle: number;
  center: Point;
} {
  let best = { area: Infinity, width: 0, height: 0, angle: 0, center: pt(0, 0) };
  const n = hull.length;
  if (n < 3) return best;
  for (let i = 0; i < n; i++) {
    const e = unit(sub(hull[(i + 1) % n]!, hull[i]!));
    const nrm = perp(e);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const q of hull) {
      const u = dot(q, e);
      const v = dot(q, nrm);
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < best.area) {
      const cu = (minU + maxU) / 2;
      const cv = (minV + maxV) / 2;
      best = {
        area,
        width: maxU - minU,
        height: maxV - minV,
        angle: Math.atan2(e.y, e.x),
        center: add(scale(e, cu), scale(nrm, cv)),
      };
    }
  }
  return best;
}

/** Area of the largest triangle with corners on the hull's vertices (exhaustive; hulls here are small). */
export function largestTriangle(hull: readonly Point[]): { area: number; corners: [Point, Point, Point] } {
  const n = hull.length;
  let best = { area: 0, corners: [pt(0, 0), pt(0, 0), pt(0, 0)] as [Point, Point, Point] };
  // Thin the hull for speed: at most 48 evenly spaced vertices.
  const step = Math.max(1, Math.floor(n / 48));
  const h = hull.filter((_, i) => i % step === 0);
  for (let i = 0; i < h.length; i++)
    for (let j = i + 1; j < h.length; j++)
      for (let k = j + 1; k < h.length; k++) {
        const area = Math.abs(cross(sub(h[j]!, h[i]!), sub(h[k]!, h[i]!))) / 2;
        if (area > best.area) best = { area, corners: [h[i]!, h[j]!, h[k]!] };
      }
  return best;
}

/** Least-squares line through points: centre, unit direction, and RMS distance from it. */
export function fitLine(points: readonly Point[]): { center: Point; dir: Point; rms: number; length: number } {
  const c = centroid(points);
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const q of points) {
    const dx = q.x - c.x;
    const dy = q.y - c.y;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const dir = pt(Math.cos(angle), Math.sin(angle));
  const nrm = perp(dir);
  let rms = 0;
  let lo = Infinity;
  let hi = -Infinity;
  for (const q of points) {
    const r = dot(sub(q, c), nrm);
    rms += r * r;
    const u = dot(sub(q, c), dir);
    lo = Math.min(lo, u);
    hi = Math.max(hi, u);
  }
  return { center: c, dir, rms: Math.sqrt(rms / Math.max(1, points.length)), length: Math.max(0, hi - lo) };
}

/** Point at arc length s along a polyline (clamped). */
export function pointAlong(line: readonly Point[], s: number): Point {
  if (s <= 0 || line.length < 2) return line[0]!;
  let acc = 0;
  for (let i = 1; i < line.length; i++) {
    const d = dist(line[i - 1]!, line[i]!);
    if (acc + d >= s) return lerp(line[i - 1]!, line[i]!, d > 0 ? (s - acc) / d : 0);
    acc += d;
  }
  return line[line.length - 1]!;
}

/** Resamples a polyline at (about) equal spacing. */
export function resample(line: readonly Point[], spacing: number): Point[] {
  const total = polylineLength(line);
  const n = Math.max(1, Math.round(total / spacing));
  const out: Point[] = [];
  for (let k = 0; k <= n; k++) out.push(pointAlong(line, (total * k) / n));
  return out;
}
