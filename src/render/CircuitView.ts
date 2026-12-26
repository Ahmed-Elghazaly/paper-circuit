/**
 * Draws the photo with the recognised circuit over it, live: wires tinted by
 * voltage, dots that move with the current, lamps and LEDs that glow, and a
 * label on every part. Also answers "what is under this point?" for taps.
 */

import { lampBrightness, ledModel } from '../circuit/models';
import { dist, polylineDistance, polylineLength, pointAlong, type Point } from '../vision/geometry';
import type { FoundPart } from '../vision/recognize';
import type { Session } from '../app/session';
import { amps, farads, ohms, volts } from '../app/units';

export type Hit =
  | { kind: 'part'; id: string }
  | { kind: 'wire'; id: string }
  | { kind: 'crossing'; node: number }
  | { kind: 'node'; node: number }
  | null;

export interface ViewOptions {
  showPhoto: boolean;
  /** Show the flow of electrons (− to +) instead of conventional current (+ to −). */
  electrons: boolean;
  labels: boolean;
}

/** Voltage colour scale, from 0 V (deep blue) to the highest voltage in the circuit (amber). */
const SCALE: [number, number, number][] = [
  [37, 99, 235],
  [14, 165, 233],
  [16, 185, 129],
  [234, 179, 8],
  [249, 115, 22],
];

export function voltageColour(t: number): string {
  const x = Math.max(0, Math.min(1, t)) * (SCALE.length - 1);
  const i = Math.min(SCALE.length - 2, Math.floor(x));
  const f = x - i;
  const a = SCALE[i]!;
  const b = SCALE[i + 1]!;
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * f)}, ${Math.round(a[1] + (b[1] - a[1]) * f)}, ${Math.round(a[2] + (b[2] - a[2]) * f)})`;
}

/** Dot speed in working pixels per second for a current: logarithmic, so 1 µA to 10 A all read. */
export function flowSpeed(current: number): number {
  const a = Math.abs(current);
  if (a < 1e-7) return 0;
  return Math.min(260, 22 * Math.log10(a / 1e-7));
}

interface Track {
  pts: Point[];
  length: number;
  current: number;
  phase: number;
}

export class CircuitView {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private photo: CanvasImageSource | null = null;
  private session: Session | null = null;
  private scale = 1;
  private ox = 0;
  private oy = 0;
  private tracks = new Map<string, Track>();
  selected: Hit = null;
  hover: Hit = null;
  /** Node picked as the first end of a wire being added. */
  pendingNode: number | null = null;
  options: ViewOptions = { showPhoto: true, electrons: false, labels: true };
  private time = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not available');
    this.ctx = ctx;
  }

  setScene(session: Session, photo: CanvasImageSource | null): void {
    this.session = session;
    this.photo = photo;
    this.tracks.clear();
    this.refreshTracks();
  }

  /** Call after the solution changes. */
  refreshTracks(): void {
    const s = this.session;
    if (!s) return;
    const sol = s.solution;
    const seen = new Set<string>();
    for (const [id, pts] of s.layout.wirePaths) {
      seen.add(id);
      const t = this.tracks.get(id) ?? { pts, length: polylineLength(pts), current: 0, phase: 0 };
      t.pts = pts;
      t.length = Math.max(1, polylineLength(pts));
      t.current = sol.wireCurrent.get(id) ?? 0;
      this.tracks.set(id, t);
    }
    for (const p of s.circuit.parts) {
      const key = `part:${p.id}`;
      seen.add(key);
      const [a, b] = s.layout.partPoints.get(p.id)!;
      const pa = s.layout.pointPosition[a]!;
      const pb = s.layout.pointPosition[b]!;
      const t = this.tracks.get(key) ?? { pts: [pa, pb], length: 1, current: 0, phase: 0 };
      t.pts = [pa, pb];
      t.length = Math.max(1, dist(pa, pb));
      t.current = sol.parts.get(p.id)?.current ?? 0;
      this.tracks.set(key, t);
    }
    for (const k of [...this.tracks.keys()]) if (!seen.has(k)) this.tracks.delete(k);
  }

  resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width * dpr));
    const h = Math.max(1, Math.round(r.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  /** Region of the image to show: the drawing with a margin, or the whole image if nothing was found. */
  private bounds(): { x0: number; y0: number; x1: number; y1: number } {
    const s = this.session!;
    const { width, height } = s.recognition;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const take = (q: Point): void => {
      x0 = Math.min(x0, q.x);
      y0 = Math.min(y0, q.y);
      x1 = Math.max(x1, q.x);
      y1 = Math.max(y1, q.y);
    };
    for (const pts of s.layout.wirePaths.values()) pts.forEach(take);
    for (const p of s.recognition.parts)
      p.strokes.forEach((st) => {
        st.forEach(take);
      });
    if (!Number.isFinite(x0) || x1 - x0 < 20 || y1 - y0 < 20) return { x0: 0, y0: 0, x1: width, y1: height };
    const m = 0.1 * Math.max(x1 - x0, y1 - y0) + 30;
    return {
      x0: Math.max(0, x0 - m),
      y0: Math.max(0, y0 - m),
      x1: Math.min(width, x1 + m),
      y1: Math.min(height, y1 + m),
    };
  }

  private fit(): void {
    const s = this.session;
    if (!s) return;
    const b = this.bounds();
    const pad = 8 * Math.min(2, window.devicePixelRatio || 1);
    this.scale = Math.min(
      (this.canvas.width - 2 * pad) / (b.x1 - b.x0),
      (this.canvas.height - 2 * pad) / (b.y1 - b.y0),
    );
    this.ox = (this.canvas.width - (b.x1 + b.x0) * this.scale) / 2;
    this.oy = (this.canvas.height - (b.y1 + b.y0) * this.scale) / 2;
  }

  /** Canvas client coordinates → working-image coordinates. */
  toImage(clientX: number, clientY: number): Point {
    const r = this.canvas.getBoundingClientRect();
    const dpr = this.canvas.width / Math.max(1, r.width);
    return {
      x: ((clientX - r.left) * dpr - this.ox) / this.scale,
      y: ((clientY - r.top) * dpr - this.oy) / this.scale,
    };
  }

  /** What is under a point (working-image coordinates), within a finger's reach. */
  hitTest(p: Point, reach: number): Hit {
    const s = this.session;
    if (!s) return null;
    let best: { hit: Hit; d: number } = { hit: null, d: reach };
    for (const part of s.recognition.parts) {
      for (const st of part.strokes) {
        const d = polylineDistance(p, st).d;
        if (d < best.d) best = { hit: { kind: 'part', id: part.id }, d };
      }
      if (dist(p, part.center) < Math.min(best.d, part.size * 0.4))
        best = { hit: { kind: 'part', id: part.id }, d: dist(p, part.center) };
    }
    for (const c of s.recognition.crossings) {
      const d = dist(p, c.p);
      if (d < best.d * 0.8) best = { hit: { kind: 'crossing', node: c.node }, d };
    }
    if (best.hit) return best.hit;
    for (const [id, pts] of s.layout.wirePaths) {
      const d = polylineDistance(p, pts).d;
      if (d < best.d) best = { hit: { kind: 'wire', id }, d };
    }
    return best.hit;
  }

  /** Nearest node (wire end, junction or terminal) for drawing a new wire. */
  nearestNode(p: Point, reach: number): number | null {
    const s = this.session;
    if (!s) return null;
    const used = new Set<number>();
    for (const w of [...s.recognition.wires, ...s.edits.addedWires]) {
      used.add(w.a);
      used.add(w.b);
    }
    for (const part of s.recognition.parts) part.nodes.forEach((n) => used.add(n));
    let best: number | null = null;
    let bestD = reach;
    for (const n of used) {
      const d = dist(s.recognition.nodes.get(n)!.p, p);
      if (d < bestD) [best, bestD] = [n, d];
    }
    return best;
  }

  /** Reach for taps, in working-image pixels (about 22 CSS pixels). */
  tapReach(): number {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    return (22 * dpr) / Math.max(this.scale, 1e-6);
  }

  draw(dt: number, playing: boolean): void {
    const s = this.session;
    const ctx = this.ctx;
    this.resize();
    this.fit();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!s) return;
    if (playing) this.time += dt;
    const { width, height } = s.recognition;
    ctx.setTransform(this.scale, 0, 0, this.scale, this.ox, this.oy);
    // The photo, faded so the overlay reads; or a clean sheet.
    ctx.save();
    if (this.options.showPhoto && this.photo) {
      ctx.drawImage(this.photo, 0, 0, width, height);
      ctx.fillStyle = 'rgba(250, 249, 245, 0.62)';
      ctx.fillRect(0, 0, width, height);
    } else {
      ctx.fillStyle = '#fbfaf6';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.restore();
    const w = s.recognition.strokeWidth;
    const lineW = Math.max(2.4, w * 1.1, 2.2 / this.scale);
    const sol = s.solution;
    let vmax = 0;
    for (const v of sol.pointVoltage) vmax = Math.max(vmax, v);
    const warned = new Set<string>();
    for (const wn of s.warnings) for (const id of [...wn.partIds, ...wn.wireIds]) warned.add(id);
    const pulse = 0.5 + 0.5 * Math.sin(this.time * 6);

    // Wires.
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const wire of s.circuit.wires) {
      const pts = s.layout.wirePaths.get(wire.id)!;
      const v = sol.pointVoltage[wire.a]!;
      const isSelected = this.selected?.kind === 'wire' && this.selected.id === wire.id;
      if (warned.has(wire.id)) {
        ctx.strokeStyle = `rgba(220, 38, 38, ${0.25 + 0.35 * pulse})`;
        ctx.lineWidth = lineW * 3.2;
        this.path(pts);
        ctx.stroke();
      }
      ctx.strokeStyle = vmax > 1e-6 ? voltageColour(v / vmax) : '#64748b';
      ctx.lineWidth = isSelected ? lineW * 1.9 : lineW;
      const bridged = s.recognition.wires.find((x) => x.id === wire.id)?.bridged || wire.id.startsWith('user');
      ctx.setLineDash(bridged ? [lineW * 1.6, lineW * 1.4] : []);
      this.path(pts);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Parts.
    for (const part of s.recognition.parts) {
      const settings = s.settings(part.id);
      if (settings.removed) continue;
      const r = sol.parts.get(part.id);
      const selected = this.selected?.kind === 'part' && this.selected.id === part.id;
      this.drawGlow(part, settings, r?.current ?? 0, r?.voltage ?? 0);
      if (warned.has(part.id)) {
        ctx.strokeStyle = `rgba(220, 38, 38, ${0.3 + 0.4 * pulse})`;
        ctx.lineWidth = lineW * 3.5;
        for (const st of part.strokes) {
          this.path(st);
          ctx.stroke();
        }
      }
      ctx.strokeStyle = selected ? '#0f172a' : '#1e293b';
      ctx.lineWidth = selected ? lineW * 1.8 : lineW * 1.25;
      for (const st of part.strokes) {
        this.path(st);
        ctx.stroke();
      }
      if (part.confidence < 0.6) {
        ctx.setLineDash([lineW * 2, lineW * 2]);
        ctx.strokeStyle = '#b45309';
        ctx.lineWidth = lineW * 0.8;
        ctx.beginPath();
        ctx.arc(part.center.x, part.center.y, part.size * 0.7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (selected) {
        ctx.strokeStyle = 'rgba(37, 99, 235, 0.55)';
        ctx.lineWidth = lineW * 0.9;
        ctx.beginPath();
        ctx.arc(part.center.x, part.center.y, part.size * 0.75, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Moving charge.
    const dotR = Math.max(lineW * 0.85, 2.2 / this.scale);
    const spacing = Math.max(16, w * 7);
    ctx.fillStyle = '#fde047';
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
    ctx.lineWidth = Math.max(1, lineW * 0.35);
    for (const t of this.tracks.values()) {
      const speed = flowSpeed(t.current) * (this.options.electrons ? -1 : 1) * Math.sign(t.current);
      if (playing) t.phase = (((t.phase + speed * dt) % spacing) + spacing) % spacing;
      if (speed === 0) continue;
      for (let d = t.phase; d < t.length; d += spacing) {
        const q = pointAlong(t.pts, d);
        ctx.beginPath();
        ctx.arc(q.x, q.y, dotR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    // Dangling ends and crossings.
    for (const d of s.recognition.dangling) {
      ctx.strokeStyle = '#ea580c';
      ctx.lineWidth = lineW * 0.8;
      ctx.beginPath();
      ctx.arc(d.x, d.y, lineW * 2.4, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (const c of s.recognition.crossings) {
      const joined = s.edits.joinedCrossings.has(c.node);
      ctx.fillStyle = joined ? '#1e293b' : '#fbfaf6';
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = lineW * 0.7;
      ctx.beginPath();
      ctx.arc(c.p.x, c.p.y, lineW * 1.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    if (this.pendingNode !== null) {
      const p = s.recognition.nodes.get(this.pendingNode)!.p;
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = lineW;
      ctx.beginPath();
      ctx.arc(p.x, p.y, lineW * 3, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (this.options.labels) this.drawLabels(lineW);
  }

  private path(pts: readonly Point[]): void {
    const ctx = this.ctx;
    ctx.beginPath();
    pts.forEach((q, i) => {
      if (i) ctx.lineTo(q.x, q.y);
      else ctx.moveTo(q.x, q.y);
    });
  }

  private drawGlow(part: FoundPart, settings: ReturnType<Session['settings']>, current: number, voltage: number): void {
    const ctx = this.ctx;
    let strength: number;
    let rgb: readonly [number, number, number];
    if (settings.kind === 'lamp') {
      strength = Math.min(1.4, lampBrightness(voltage, settings.ratedVoltage ?? 2.5));
      rgb = [255, 214, 120];
    } else if (settings.kind === 'led') {
      strength = Math.min(1.5, Math.max(0, current) / 0.02);
      rgb = ledModel(settings.colour ?? 'red').rgb;
    } else return;
    if (strength < 0.02) return;
    const r = part.size * (0.8 + 0.9 * Math.sqrt(strength));
    const g = ctx.createRadialGradient(part.center.x, part.center.y, 0, part.center.x, part.center.y, r);
    const a = Math.min(0.85, 0.25 + 0.5 * strength);
    g.addColorStop(0, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`);
    g.addColorStop(0.45, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a * 0.45})`);
    g.addColorStop(1, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(part.center.x, part.center.y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawLabels(lineW: number): void {
    const s = this.session!;
    const ctx = this.ctx;
    const size = Math.max(11 / this.scale, lineW * 4.2);
    ctx.font = `600 ${size}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    for (const part of s.recognition.parts) {
      const settings = s.settings(part.id);
      if (settings.removed) continue;
      const r = s.solution.parts.get(part.id);
      const text = labelFor(settings, r?.current ?? 0);
      if (!text) continue;
      // Put the label beside the part, away from the line through its terminals.
      const ax = part.terminals[1].x - part.terminals[0].x;
      const ay = part.terminals[1].y - part.terminals[0].y;
      const l = Math.hypot(ax, ay) || 1;
      let nx = -ay / l;
      let ny = ax / l;
      if (nx < -0.2 || (Math.abs(nx) <= 0.2 && ny < 0)) {
        nx = -nx;
        ny = -ny;
      }
      const off = part.size * 0.75 + size;
      const x = part.center.x + nx * off;
      const y = part.center.y + ny * off;
      const wText = ctx.measureText(text).width;
      let bx = Math.abs(nx) > 0.5 ? (nx > 0 ? x : x - wText) : x - wText / 2;
      // Keep the label on screen.
      const left = -this.ox / this.scale + size * 0.5;
      const right = (this.canvas.width - this.ox) / this.scale - size * 0.5;
      if (bx + wText > right) bx = Math.abs(nx) > 0.5 && nx > 0 ? part.center.x - off - wText : right - wText;
      bx = Math.max(left, bx);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.fillRect(bx - size * 0.35, y - size * 0.7, wText + size * 0.7, size * 1.4);
      ctx.fillStyle = '#0f172a';
      ctx.fillText(text, bx, y);
    }
  }
}

function labelFor(s: ReturnType<Session['settings']>, current: number): string {
  switch (s.kind) {
    case 'cell':
      return volts(s.emf ?? 1.5);
    case 'resistor':
      return `${ohms(s.resistance ?? 0)} · ${amps(Math.abs(current))}`;
    case 'lamp':
      return amps(Math.abs(current));
    case 'led':
      return `${s.colour ?? 'red'} · ${amps(Math.max(0, current))}`;
    case 'diode':
      return amps(Math.max(0, current));
    case 'capacitor':
      return farads(s.capacitance ?? 0);
    case 'switch':
      return s.closed ? 'closed' : 'open';
  }
}
