/**
 * Renders pen strokes as a phone photo of a sheet of paper: perspective,
 * paper colour and texture, uneven light, a soft shadow, ink colour, lens blur
 * and sensor noise. The result is RGBA pixels, plus the page-to-image mapping
 * so that ground truth can be moved into image coordinates.
 */

import { dist, pt, type Point } from '../vision/geometry';
import { Random } from '../util/random';
import type { Stroke } from './draw';

export type Homography = readonly number[];

/** The 3×3 homography (row-major, h[8] = 1) taking four source points to four destinations. */
export function homography(src: readonly Point[], dst: readonly Point[]): Homography {
  // Solve the 8×8 system by Gaussian elimination.
  const a: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i]!;
    const { x: u, y: v } = dst[i]!;
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[p]![c]!)) p = r;
    [a[c], a[p]] = [a[p]!, a[c]!];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = a[r]![c]! / a[c]![c]!;
      for (let k = c; k < 9; k++) a[r]![k]! -= f * a[c]![k]!;
    }
  }
  return [...a.map((row, i) => row[8]! / row[i]!), 1];
}

export function project(h: Homography, p: Point): Point {
  const w = h[6]! * p.x + h[7]! * p.y + h[8]!;
  return pt((h[0]! * p.x + h[1]! * p.y + h[2]!) / w, (h[3]! * p.x + h[4]! * p.y + h[5]!) / w);
}

export interface Ink {
  rgb: [number, number, number];
  /** Opacity of a fully covered pixel. */
  opacity: number;
  name: string;
}

export const INKS: readonly Ink[] = [
  { rgb: [28, 42, 120], opacity: 0.92, name: 'blue ballpoint' },
  { rgb: [22, 22, 26], opacity: 0.95, name: 'black pen' },
  { rgb: [70, 72, 78], opacity: 0.6, name: 'pencil' },
  { rgb: [150, 25, 30], opacity: 0.9, name: 'red pen' },
  { rgb: [20, 20, 24], opacity: 0.97, name: 'black marker' },
];

export interface PhotoOptions {
  width: number;
  height: number;
  /** Page size, mm. */
  pageWidth: number;
  pageHeight: number;
  /** Pen width, mm. */
  penWidth: number;
  ink: Ink;
  /** Fraction of the frame the page's width fills. */
  fill: number;
  /** How far the camera is from square-on (0 = straight down). */
  tilt: number;
  /** Rotation of the page in the frame, radians. */
  rotation: number;
  /** Strength of the uneven lighting (0–1). */
  lighting: number;
  /** Strength of a soft shadow across the page (0 = none). */
  shadow: number;
  /** Lens blur, pixels (Gaussian sigma). */
  blur: number;
  /** Sensor noise, 8-bit levels (standard deviation). */
  noise: number;
  /** Paper colour. */
  paper: [number, number, number];
  /** Colour of the table round the page. */
  table: [number, number, number];
  /** Faint printed grid lines, as on squared paper (0 = plain paper). */
  grid: number;
}

export function randomPhotoOptions(rng: Random): PhotoOptions {
  const ink = INKS[rng.int(0, INKS.length - 1)]!;
  const marker = ink.name === 'black marker';
  return {
    width: 1600,
    height: 1200,
    pageWidth: 210,
    pageHeight: 148,
    penWidth: marker ? rng.range(0.9, 1.4) : ink.name === 'pencil' ? rng.range(0.35, 0.55) : rng.range(0.4, 0.75),
    ink,
    fill: rng.range(0.82, 1.08),
    tilt: rng.range(0, 0.12),
    rotation: rng.chance(0.12)
      ? rng.pick([Math.PI / 2, Math.PI, -Math.PI / 2]) + rng.normal() * 0.05
      : rng.normal() * 0.06,
    lighting: rng.range(0.05, 0.4),
    shadow: rng.chance(0.35) ? rng.range(0.1, 0.35) : 0,
    blur: rng.range(0.4, 1.3),
    noise: rng.range(1.5, 5),
    paper: [rng.int(232, 250), rng.int(228, 246), rng.int(212, 238)],
    table: rng.pick([
      [120, 84, 56],
      [70, 70, 74],
      [160, 150, 140],
      [205, 200, 192],
    ] as [number, number, number][]),
    grid: rng.chance(0.15) ? rng.range(0.06, 0.14) : 0,
  };
}

/** Where the page's corners land in the image. */
export function pageToImage(rng: Random, o: PhotoOptions): Homography {
  const aspect = o.pageWidth / o.pageHeight;
  const sideways = Math.abs(Math.sin(o.rotation)) > 0.7;
  const fitW = sideways ? o.height : o.width;
  const pw = fitW * o.fill;
  const ph = pw / aspect;
  const corners = [pt(-pw / 2, -ph / 2), pt(pw / 2, -ph / 2), pt(pw / 2, ph / 2), pt(-pw / 2, ph / 2)].map((c) => {
    const cos = Math.cos(o.rotation);
    const sin = Math.sin(o.rotation);
    const r = pt(c.x * cos - c.y * sin, c.x * sin + c.y * cos);
    return pt(o.width / 2 + r.x + rng.normal() * o.tilt * 60, o.height / 2 + r.y + rng.normal() * o.tilt * 60);
  });
  return homography([pt(0, 0), pt(o.pageWidth, 0), pt(o.pageWidth, o.pageHeight), pt(0, o.pageHeight)], corners);
}

function pointInQuad(p: Point, q: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
    const a = q[i]!;
    const b = q[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Renders the strokes; returns RGBA pixels. */
export function renderPhoto(
  rng: Random,
  strokes: readonly Stroke[],
  o: PhotoOptions,
  h: Homography,
): Uint8ClampedArray {
  const W = o.width;
  const H = o.height;
  const ink = new Float32Array(W * H);
  // Pixels per mm near the page centre, for the pen width.
  const c0 = project(h, pt(o.pageWidth / 2, o.pageHeight / 2));
  const c1 = project(h, pt(o.pageWidth / 2 + 1, o.pageHeight / 2));
  const pxPerMm = dist(c0, c1);
  for (const s of strokes) {
    const pts = s.points.map((p) => project(h, p));
    if (s.fill) {
      fillPolygon(ink, W, H, pts);
      continue;
    }
    const base = (o.penWidth * s.weight * pxPerMm) / 2;
    let phase = rng.range(0, 6);
    for (let i = 1; i < pts.length; i++) {
      phase += 0.15;
      // The pen's width drifts a little along the stroke (pressure).
      const r = Math.max(0.55, base * (1 + 0.12 * Math.sin(phase)));
      stampSegment(ink, W, H, pts[i - 1]!, pts[i]!, r);
    }
  }
  const quad = [pt(0, 0), pt(o.pageWidth, 0), pt(o.pageWidth, o.pageHeight), pt(0, o.pageHeight)].map((p) =>
    project(h, p),
  );
  // Light: a smooth gradient and vignette, and maybe a soft shadow.
  const gx = rng.normal();
  const gy = rng.normal();
  const shadowCenter = pt(rng.range(0, W), rng.range(0, H));
  const shadowRadius = rng.range(0.25, 0.6) * W;
  const out = new Uint8ClampedArray(W * H * 4);
  const fibre = new Float32Array(((W >> 2) + 2) * ((H >> 2) + 2));
  for (let i = 0; i < fibre.length; i++) fibre[i] = rng.normal();
  const fw = (W >> 2) + 2;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const onPage = pointInQuad(pt(x + 0.5, y + 0.5), quad);
      const nx = x / W - 0.5;
      const ny = y / H - 0.5;
      let light = 1 - o.lighting * (0.5 + 0.5 * (gx * nx + gy * ny)) - 0.25 * o.lighting * (nx * nx + ny * ny) * 4;
      if (o.shadow > 0) {
        const d = dist(pt(x, y), shadowCenter) / shadowRadius;
        light *= 1 - o.shadow * Math.max(0, Math.min(1, 1.5 - d));
      }
      let r: number;
      let g: number;
      let b: number;
      if (onPage) {
        const tex = 1 + 0.012 * fibre[(y >> 2) * fw + (x >> 2)]!;
        r = o.paper[0] * tex;
        g = o.paper[1] * tex;
        b = o.paper[2] * tex;
        if (o.grid > 0) {
          // Squared paper: faint blue lines every 5 mm (approximately, ignoring perspective).
          const step = 5 * pxPerMm;
          const lx = Math.abs(((x % step) + step) % step);
          const ly = Math.abs(((y % step) + step) % step);
          if (lx < 1 || ly < 1) {
            r *= 1 - o.grid;
            g *= 1 - o.grid * 0.6;
          }
        }
        const a = Math.min(1, ink[i]!) * o.ink.opacity;
        r = r * (1 - a) + o.ink.rgb[0] * a;
        g = g * (1 - a) + o.ink.rgb[1] * a;
        b = b * (1 - a) + o.ink.rgb[2] * a;
      } else {
        const grain = 1 + 0.05 * fibre[(y >> 2) * fw + (x >> 2)]!;
        r = o.table[0] * grain;
        g = o.table[1] * grain;
        b = o.table[2] * grain;
      }
      out[4 * i] = r * light;
      out[4 * i + 1] = g * light;
      out[4 * i + 2] = b * light;
      out[4 * i + 3] = 255;
    }
  }
  gaussianBlurRGBA(out, W, H, o.blur);
  for (let i = 0; i < W * H; i++) {
    for (let c = 0; c < 3; c++) out[4 * i + c] = out[4 * i + c]! + rng.normal() * o.noise;
  }
  return out;
}

function stampSegment(buf: Float32Array, W: number, H: number, a: Point, b: Point, r: number): void {
  const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - r - 1));
  const x1 = Math.min(W - 1, Math.ceil(Math.max(a.x, b.x) + r + 1));
  const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - r - 1));
  const y1 = Math.min(H - 1, Math.ceil(Math.max(a.y, b.y) + r + 1));
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5 - a.x;
      const py = y + 0.5 - a.y;
      const t = l2 > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / l2)) : 0;
      const ex = px - t * dx;
      const ey = py - t * dy;
      const d = Math.sqrt(ex * ex + ey * ey);
      // Anti-aliased edge one pixel wide.
      const cov = Math.max(0, Math.min(1, r + 0.5 - d));
      const i = y * W + x;
      if (cov > buf[i]!) buf[i] = cov;
    }
  }
}

function fillPolygon(buf: Float32Array, W: number, H: number, poly: readonly Point[]): void {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const p of poly) {
    x0 = Math.min(x0, p.x);
    x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y);
    y1 = Math.max(y1, p.y);
  }
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(H - 1, Math.ceil(y1)); y++) {
    for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(W - 1, Math.ceil(x1)); x++) {
      // 2×2 supersampling for a soft edge.
      let n = 0;
      for (const [sx, sy] of [
        [0.25, 0.25],
        [0.75, 0.25],
        [0.25, 0.75],
        [0.75, 0.75],
      ] as const)
        if (pointInQuad(pt(x + sx, y + sy), poly)) n++;
      const i = y * W + x;
      buf[i] = Math.max(buf[i]!, n / 4);
    }
  }
}

/** In-place Gaussian blur approximated by three box blurs per axis. */
export function gaussianBlurRGBA(px: Uint8ClampedArray, W: number, H: number, sigma: number): void {
  if (sigma < 0.3) return;
  // Box radius giving the right variance over three passes.
  const r = Math.max(1, Math.round(Math.sqrt((12 * sigma * sigma) / 3 + 1) / 2 - 0.5));
  const tmp = new Float32Array(Math.max(W, H));
  for (let c = 0; c < 3; c++) {
    for (let pass = 0; pass < 3; pass++) {
      for (let y = 0; y < H; y++) boxLine(px, y * W * 4 + c, 4, W, r, tmp);
      for (let x = 0; x < W; x++) boxLine(px, x * 4 + c, W * 4, H, r, tmp);
    }
  }
}

function boxLine(px: Uint8ClampedArray, start: number, stride: number, n: number, r: number, tmp: Float32Array): void {
  let acc = 0;
  const at = (k: number): number => px[start + Math.max(0, Math.min(n - 1, k)) * stride]!;
  for (let k = -r; k <= r; k++) acc += at(k);
  for (let k = 0; k < n; k++) {
    tmp[k] = acc / (2 * r + 1);
    acc += at(k + r + 1) - at(k - r);
  }
  for (let k = 0; k < n; k++) px[start + k * stride] = tmp[k]!;
}
