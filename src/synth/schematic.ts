/**
 * Random schematics laid out the way people sketch them: a rectangle of
 * wires, a battery on one side, parts on the others, and sometimes parallel
 * rungs. Everything is in millimetres on the page, with the ground truth the
 * recogniser is scored against.
 */

import { add, dist, pt, scale, sub, unit, type Point } from '../vision/geometry';
import { Random } from '../util/random';

export type SymbolKind = 'cell' | 'resistor' | 'lamp' | 'led' | 'diode' | 'switch' | 'capacitor';

export interface PlacedSymbol {
  id: string;
  kind: SymbolKind;
  /** Terminal positions on the page, mm. For a cell `a` is +; for a diode or LED `a` is the anode. */
  a: Point;
  b: Point;
  /** Number of cells in a battery. */
  cells?: number;
  /** Resistor style. */
  style?: 'zigzag' | 'box';
}

export interface WireRun {
  a: Point;
  b: Point;
  /** Named node at each end, or a component terminal. */
  from: string;
  to: string;
}

export interface Schematic {
  symbols: PlacedSymbol[];
  /** Straight wire segments between nodes and terminals. */
  wires: WireRun[];
  /** Positions of named nodes (corners and junctions). */
  nodes: Map<string, Point>;
  /** Junctions where three or more wires meet (dots may be drawn there). */
  junctions: string[];
  /** Ground truth: the net each terminal belongs to, keyed `${symbol.id}:a` / `:b`. */
  terminalNet: Map<string, number>;
}

/** A symbol to place along a run, with optional fixed choices. */
export type RunItem = SymbolKind | { kind: SymbolKind; forward?: boolean; cells?: number; style?: 'zigzag' | 'box' };

export interface Run {
  from: string;
  to: string;
  kinds: RunItem[];
}

const SYMBOL_LENGTH: Record<SymbolKind, [number, number]> = {
  cell: [15, 24],
  resistor: [18, 28],
  lamp: [16, 24],
  led: [16, 24],
  diode: [15, 22],
  switch: [17, 26],
  capacitor: [13, 20],
};

export interface SchematicOptions {
  /** Which parts may appear besides the battery. */
  kinds?: readonly SymbolKind[];
}

/** A random schematic. */
export function randomSchematic(rng: Random, options: SchematicOptions = {}): Schematic {
  const kinds = options.kinds ?? (['resistor', 'lamp', 'led', 'diode', 'switch', 'capacitor'] as const);
  const pick = (): SymbolKind => {
    // Resistors, lamps and LEDs are by far the most common in hand-drawn circuits.
    const weights: Partial<Record<SymbolKind, number>> = {
      resistor: 3,
      lamp: 2.5,
      led: 2.5,
      switch: 2,
      diode: 1,
      capacitor: 1,
    };
    const pool = kinds.filter((k) => k !== 'cell');
    const total = pool.reduce((s, k) => s + (weights[k] ?? 1), 0);
    let r = rng.range(0, total);
    for (const k of pool) {
      r -= weights[k] ?? 1;
      if (r <= 0) return k;
    }
    return pool[pool.length - 1]!;
  };

  const w = rng.range(110, 165);
  const h = rng.range(70, 105);
  const x0 = (210 - w) / 2 + rng.range(-8, 8);
  const y0 = (148 - h) / 2 + rng.range(-6, 6);
  const nodes = new Map<string, Point>();
  const runs: Run[] = [];
  const junctions: string[] = [];
  const topology = rng.next();

  if (topology < 0.45) {
    // A single loop.
    nodes.set('TL', pt(x0, y0));
    nodes.set('TR', pt(x0 + w, y0));
    nodes.set('BR', pt(x0 + w, y0 + h));
    nodes.set('BL', pt(x0, y0 + h));
    const sides: Run[] = [
      { from: 'BL', to: 'TL', kinds: [] },
      { from: 'TL', to: 'TR', kinds: [] },
      { from: 'TR', to: 'BR', kinds: [] },
      { from: 'BR', to: 'BL', kinds: [] },
    ];
    const batterySide = rng.int(0, 3);
    sides[batterySide]!.kinds.push('cell');
    const count = rng.int(1, 3);
    for (let k = 0; k < count; k++) {
      const s = sides[(batterySide + 1 + rng.int(0, 2)) % 4]!;
      const room = s.from === 'TL' || s.from === 'BR' ? w : h;
      if (s.kinds.length < (room > 125 ? 3 : 2)) s.kinds.push(pick());
    }
    runs.push(...sides);
  } else {
    // A ladder: the battery on the left, one or two rungs and the right side in parallel.
    const rungs = topology < 0.8 ? 1 : 2;
    const xs = [x0];
    for (let r = 1; r <= rungs; r++) xs.push(x0 + (w * r) / (rungs + 1) + rng.range(-5, 5));
    xs.push(x0 + w);
    xs.forEach((x, i) => {
      nodes.set(`T${i}`, pt(x, y0));
      nodes.set(`B${i}`, pt(x, y0 + h));
    });
    const last = xs.length - 1;
    runs.push({ from: `B0`, to: `T0`, kinds: ['cell'] });
    for (let i = 0; i < last; i++) {
      const top: Run = { from: `T${i}`, to: `T${i + 1}`, kinds: [] };
      if (i === 0 && rng.chance(0.4)) top.kinds.push(rng.chance(0.6) ? 'switch' : pick());
      runs.push(top);
      runs.push({ from: `B${i + 1}`, to: `B${i}`, kinds: [] });
    }
    for (let i = 1; i <= last; i++) {
      const branch: Run = { from: `T${i}`, to: `B${i}`, kinds: [pick()] };
      if (rng.chance(0.3) && h > 85) branch.kinds.push(pick());
      runs.push(branch);
      if (i < last) junctions.push(`T${i}`, `B${i}`);
    }
  }

  return layOut(rng, nodes, runs, junctions);
}

/** Places the symbols of each run along it and works out the ground-truth nets. */
export function layOut(rng: Random, nodes: Map<string, Point>, runs: Run[], junctions: string[]): Schematic {
  const symbols: PlacedSymbol[] = [];
  const wires: WireRun[] = [];
  let id = 0;
  for (const run of runs) {
    const a = nodes.get(run.from)!;
    const b = nodes.get(run.to)!;
    const total = dist(a, b);
    const items = run.kinds.map((k) => (typeof k === 'string' ? { kind: k } : k));
    const lengths = items.map((k) => rng.range(...SYMBOL_LENGTH[k.kind]));
    const used = lengths.reduce((s, l) => s + l, 0);
    const gap = (total - used) / (items.length + 1);
    const dir = unit(sub(b, a));
    let s = 0;
    let prev = run.from;
    let prevPoint = a;
    items.forEach((item, k) => {
      const kind = item.kind;
      s += gap * rng.range(0.75, 1.25);
      s = Math.min(s, total - lengths.slice(k).reduce((x, l) => x + l, 0) - 4);
      const start = add(a, scale(dir, s));
      const end = add(a, scale(dir, s + lengths[k]!));
      s += lengths[k]!;
      const sid = `s${id++}`;
      const forward = item.forward ?? rng.chance(0.5);
      const sym: PlacedSymbol = { id: sid, kind, a: forward ? start : end, b: forward ? end : start };
      if (kind === 'cell') sym.cells = item.cells ?? (rng.chance(0.75) ? 1 : rng.chance(0.7) ? 2 : 3);
      if (kind === 'resistor') sym.style = item.style ?? (rng.chance(0.5) ? 'zigzag' : 'box');
      symbols.push(sym);
      wires.push({ a: prevPoint, b: start, from: prev, to: `${sid}:${forward ? 'a' : 'b'}` });
      prev = `${sid}:${forward ? 'b' : 'a'}`;
      prevPoint = end;
    });
    wires.push({ a: prevPoint, b, from: prev, to: run.to });
  }

  // Ground-truth nets: union named nodes and terminals joined by wires.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  for (const wr of wires) {
    const ra = find(wr.from);
    const rb = find(wr.to);
    if (ra !== rb) parent.set(ra, rb);
  }
  const netIds = new Map<string, number>();
  const terminalNet = new Map<string, number>();
  for (const sym of symbols) {
    for (const t of ['a', 'b'] as const) {
      const r = find(`${sym.id}:${t}`);
      if (!netIds.has(r)) netIds.set(r, netIds.size);
      terminalNet.set(`${sym.id}:${t}`, netIds.get(r)!);
    }
  }
  return { symbols, wires, nodes, junctions, terminalNet };
}
