/**
 * Turns a schematic into pen strokes the way a hand draws them: wobbly lines,
 * corners that overshoot or stop short, uneven zigzags, boxes that do not
 * quite close, symbols of varying proportions, and sometimes junction dots.
 */

import { add, dist, lerp, perp, pt, resample, rotate, scale, sub, unit, type Point } from '../vision/geometry';
import { Random } from '../util/random';
import type { PlacedSymbol, Schematic } from './schematic';

export interface Stroke {
  points: Point[];
  /** Pen width multiplier for this stroke (1 = the pen's nominal width). */
  weight: number;
  /** Filled shape (a dot or a filled triangle) instead of a line. */
  fill?: boolean;
}

export interface HandStyle {
  /** Amplitude of slow wobble, mm. */
  wobble: number;
  /** Standard deviation of where a stroke starts and ends relative to where it should, mm. */
  sloppiness: number;
  /** Chance of drawing a dot at a T-junction. */
  dots: number;
  /** Chance that a resistor box or lamp circle is left with a small gap. */
  openShapes: number;
  /** Chance of drawing an LED's triangle filled in. */
  filledLed: number;
  /** Size multiplier for symbols. */
  symbolScale: number;
  /** Draw small circles at switch contacts. */
  switchContacts: boolean;
  /** Lamp style: a cross inside the circle (IEC), or a plain circle. */
  lampCross: number;
  /** Pen width, mm: people leave bigger gaps with a thicker pen. */
  penWidth: number;
}

export function randomHand(rng: Random): HandStyle {
  return {
    wobble: rng.range(0.15, 0.7),
    sloppiness: rng.range(0.1, 0.45),
    dots: rng.chance(0.6) ? rng.range(0.6, 1) : 0,
    openShapes: rng.range(0, 0.15),
    filledLed: rng.chance(0.25) ? 1 : 0,
    symbolScale: rng.range(1.05, 1.6),
    switchContacts: rng.chance(0.45),
    lampCross: rng.chance(0.75) ? 1 : 0,
    penWidth: 0.6,
  };
}

/** Adds slow wobble and slight end errors to an ideal polyline. */
export function handLine(rng: Random, line: Point[], hand: HandStyle, closed = false): Point[] {
  const pts = resample(line, 0.5);
  if (pts.length < 2) return pts;
  // Two or three slow sinusoids across the stroke, plus a tiny tremor.
  const waves = Array.from({ length: rng.int(2, 3) }, () => ({
    k: (2 * Math.PI) / rng.range(12, 60),
    phase: rng.range(0, 2 * Math.PI),
    amp: hand.wobble * rng.range(0.3, 1),
  }));
  let s = 0;
  const out: Point[] = [];
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) s += dist(pts[i - 1]!, pts[i]!);
    const prev = pts[Math.max(0, i - 1)]!;
    const next = pts[Math.min(pts.length - 1, i + 1)]!;
    const n = perp(unit(sub(next, prev)));
    let off = 0;
    for (const w of waves) off += w.amp * Math.sin(w.k * s + w.phase);
    out.push(add(pts[i]!, scale(n, off * 0.5 + rng.normal() * 0.03)));
  }
  if (!closed) {
    // Pull the wobble back to zero at both ends, then over- or undershoot a little.
    const first = out[0]!;
    const last = out[out.length - 1]!;
    const dFirst = sub(pts[0]!, first);
    const dLast = sub(pts[pts.length - 1]!, last);
    const L = out.length - 1;
    for (let i = 0; i <= L; i++) {
      const t = i / L;
      out[i] = add(out[i]!, add(scale(dFirst, (1 - t) * (1 - t)), scale(dLast, t * t)));
    }
    const startDir = unit(sub(out[0]!, out[1]!));
    const endDir = unit(sub(out[L]!, out[L - 1]!));
    out[0] = add(out[0]!, scale(startDir, rng.normal() * hand.sloppiness));
    out[L] = add(out[L]!, scale(endDir, rng.normal() * hand.sloppiness));
  }
  return out;
}

/** Maps symbol-local coordinates (terminal a at (0, 0), b at (L, 0), y to the left of a→b) to the page. */
function frame(sym: PlacedSymbol): { L: number; map: (p: Point) => Point } {
  const L = dist(sym.a, sym.b);
  const u = unit(sub(sym.b, sym.a));
  const v = perp(u);
  return { L, map: (p) => add(sym.a, add(scale(u, p.x), scale(v, p.y))) };
}

function circle(c: Point, r: number, start: number, sweep: number, n = 40): Point[] {
  const out: Point[] = [];
  for (let k = 0; k <= n; k++) {
    const t = start + (sweep * k) / n;
    out.push(pt(c.x + r * Math.cos(t), c.y + r * Math.sin(t)));
  }
  return out;
}

function symbolStrokes(rng: Random, sym: PlacedSymbol, hand: HandStyle): Stroke[] {
  const { L, map } = frame(sym);
  const k = hand.symbolScale;
  const strokes: Stroke[] = [];
  const line = (pts: Point[], weight = 1, closed = false): void => {
    strokes.push({ points: handLine(rng, pts.map(map), { ...hand, wobble: hand.wobble * 0.35 }, closed), weight });
  };
  const mid = L / 2;
  switch (sym.kind) {
    case 'resistor': {
      if (sym.style === 'box') {
        const bw = Math.min(L - 4, rng.range(9, 12) * k);
        const bh = rng.range(3.4, 5) * k;
        const x1 = mid - bw / 2;
        const x2 = mid + bw / 2;
        line([pt(0, 0), pt(x1, 0)]);
        line([pt(x2, 0), pt(L, 0)]);
        const corners = [pt(x1, -bh / 2), pt(x2, -bh / 2), pt(x2, bh / 2), pt(x1, bh / 2)];
        const startAt = rng.int(0, 3);
        const ring = [0, 1, 2, 3, 4].map((i) => corners[(startAt + i) % 4]!);
        const r = rng.next();
        if (r < hand.openShapes) ring[4] = lerp(ring[3]!, ring[4]!, 0.9);
        else if (r < 0.6) ring.push(lerp(ring[4]!, ring[1]!, rng.range(0.05, 0.2)));
        line(ring, 1, true);
      } else {
        const peaks = rng.int(3, 5);
        const amp = rng.range(1.6, 2.6) * k;
        const zl = Math.min(L - 3, rng.range(9, 12) * k);
        const x1 = mid - zl / 2;
        const pts = [pt(0, 0), pt(x1, 0)];
        for (let i = 0; i < peaks * 2; i++) {
          const x = x1 + (zl * (i + 0.5)) / (peaks * 2);
          pts.push(pt(x + rng.normal() * 0.15, (i % 2 ? -1 : 1) * amp * rng.range(0.8, 1.15)));
        }
        pts.push(pt(x1 + zl, 0), pt(L, 0));
        // Often one stroke for leads and zigzag together.
        line(pts);
      }
      break;
    }
    case 'lamp': {
      const r = Math.min(L / 2 - 1.5, rng.range(3.5, 4.8) * k);
      line([pt(0, 0), pt(mid - r, 0)]);
      line([pt(mid + r, 0), pt(L, 0)]);
      const start = rng.range(0, 2 * Math.PI);
      const sweep = rng.chance(hand.openShapes) ? 2 * Math.PI * 0.9 : 2 * Math.PI * rng.range(1.0, 1.08);
      const ring = circle(pt(mid, 0), r * rng.range(0.95, 1.05), start, sweep);
      line(
        ring.map((p, i) => (i % 2 ? p : pt(mid + (p.x - mid) * rng.range(0.97, 1.03), p.y))),
        1,
        true,
      );
      if (rng.chance(hand.lampCross)) {
        const d = r * 0.707;
        line([pt(mid - d, -d), pt(mid + d, d)]);
        line([pt(mid - d, d), pt(mid + d, -d)]);
      }
      break;
    }
    case 'led':
    case 'diode': {
      const th = rng.range(4.2, 6) * k; // triangle height (along the axis)
      const tb = th * rng.range(0.95, 1.25); // base width
      const x1 = mid - th / 2;
      const x2 = mid + th / 2;
      line([pt(0, 0), pt(x1, 0)]);
      line([pt(x2, 0), pt(L, 0)]);
      if (rng.chance(0.25)) line([pt(x1, 0), pt(x2, 0)]); // a line through the triangle
      const tri = [pt(x1, -tb / 2), pt(x2, 0), pt(x1, tb / 2), pt(x1, -tb / 2)];
      if (sym.kind === 'led' && rng.chance(hand.filledLed)) {
        strokes.push({ points: tri.map(map), weight: 1, fill: true });
      } else line(rng.chance(0.4) ? [...tri, lerp(tri[0]!, tri[1]!, 0.15)] : tri, 1, true);
      const bar = tb * rng.range(0.85, 1.1);
      line([pt(x2, -bar / 2), pt(x2, bar / 2)]);
      if (sym.kind === 'led') {
        // Two arrows pointing away, on the left of the a→b axis.
        const side = rng.chance(0.85) ? 1 : -1;
        for (const off of [-1.6, 1.2]) {
          const base = pt(mid + off * k, side * (tb / 2 + Math.max(rng.range(0.8, 1.8), 2.2 * hand.penWidth)));
          const dir = unit(pt(rng.range(0.5, 1.2), side));
          const tip = add(base, scale(dir, rng.range(3.5, 5) * k));
          line([base, tip]);
          const head = rng.range(1.1, 1.6) * k;
          const back = scale(dir, -head);
          line([add(tip, rotate(back, 0.5)), tip, add(tip, rotate(back, -0.5))]);
        }
      }
      break;
    }
    case 'cell':
    case 'capacitor': {
      const cells = sym.kind === 'cell' ? (sym.cells ?? 1) : 1;
      const gap = Math.max(rng.range(1.6, 2.6) * k, 2.6 * hand.penWidth);
      const pitch = gap * rng.range(1.8, 2.4);
      const span = (cells - 1) * pitch + gap;
      const xStart = mid - span / 2;
      const long = rng.range(7, 9.5) * k;
      const short = sym.kind === 'capacitor' ? long * rng.range(0.92, 1.05) : long * rng.range(0.38, 0.55);
      const plates: { x: number; h: number; w: number }[] = [];
      for (let c = 0; c < cells; c++) {
        const x = xStart + c * pitch;
        // Terminal a is +, the long plate, nearest a.
        plates.push({ x, h: long * rng.range(0.94, 1.06), w: 1 });
        plates.push({
          x: x + gap,
          h: short * rng.range(0.94, 1.06),
          w: sym.kind === 'cell' && rng.chance(0.4) ? (hand.penWidth < 0.8 ? 1.8 : 1.3) : 1,
        });
      }
      line([pt(0, 0), pt(plates[0]!.x, 0)]);
      line([pt(plates[plates.length - 1]!.x, 0), pt(L, 0)]);
      for (const p of plates) line([pt(p.x, -p.h / 2), pt(p.x, p.h / 2)], p.w);
      // Between cells some people draw a short link, others leave a gap or a dashed line.
      if (cells > 1 && rng.chance(0.4)) {
        for (let c = 0; c < cells - 1; c++) line([pt(plates[2 * c + 1]!.x, 0), pt(plates[2 * c + 2]!.x, 0)]);
      }
      break;
    }
    case 'switch': {
      const s1 = mid - rng.range(3.5, 5) * k;
      const s2 = mid + rng.range(3.5, 5) * k;
      line([pt(0, 0), pt(s1, 0)]);
      line([pt(s2, 0), pt(L, 0)]);
      const angle = rng.range(0.32, 0.6);
      const leverLen = (s2 - s1) * rng.range(1.0, 1.12);
      const up = rng.chance(0.85) ? 1 : -1;
      const hinge = rng.chance(0.5) ? pt(s1, 0) : pt(s2, 0);
      const dirX = hinge.x === s1 ? 1 : -1;
      line([hinge, add(hinge, pt(dirX * leverLen * Math.cos(angle), up * leverLen * Math.sin(angle)))]);
      if (hand.switchContacts) {
        const r = rng.range(0.6, 0.9);
        line(circle(pt(s1, 0), r, 0, 2 * Math.PI, 14), 1, true);
        line(circle(pt(s2, 0), r, 0, 2 * Math.PI, 14), 1, true);
      }
      break;
    }
  }
  return strokes;
}

/** All the strokes of a hand-drawn schematic. */
export function drawSchematic(rng: Random, s: Schematic, hand: HandStyle): Stroke[] {
  const strokes: Stroke[] = [];
  for (const sym of s.symbols) strokes.push(...symbolStrokes(rng, sym, hand));
  // Wires: join a run of wires that meet at a corner into one stroke half of the time.
  const pending = [...s.wires];
  while (pending.length) {
    const first = pending.shift()!;
    const chain = [first.a, first.b];
    let end = first.to;
    while (rng.chance(0.55)) {
      const i = pending.findIndex((w) => w.from === end && !end.includes(':') && !s.junctions.includes(end));
      if (i < 0) break;
      const w = pending.splice(i, 1)[0]!;
      chain.push(w.b);
      end = w.to;
    }
    strokes.push({ points: handLine(rng, chain, hand), weight: 1 });
  }
  for (const j of s.junctions) {
    if (rng.chance(hand.dots)) {
      const c = s.nodes.get(j)!;
      strokes.push({ points: circle(c, rng.range(0.7, 1.1), 0, 2 * Math.PI, 16), weight: 1, fill: true });
    }
  }
  return strokes;
}
