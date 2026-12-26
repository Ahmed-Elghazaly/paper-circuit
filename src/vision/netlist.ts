/**
 * From what the recogniser found to the solver's circuit: connection points,
 * ideal wires with their drawn lengths, and parts with default values.
 */

import {
  DEFAULT_CAPACITANCE,
  DEFAULT_LAMP,
  DEFAULT_POWER_RATING,
  CELL_INTERNAL_RESISTANCE,
  CELL_VOLTAGE,
} from '../circuit/models';
import type { Circuit, LedColour, Part, Wire } from '../circuit/types';
import { polylineLength, type Point } from './geometry';
import type { FoundPart, Recognition } from './recognize';

export interface Layout {
  circuit: Circuit;
  /** Drawn shape of every wire, from its a point to its b point. */
  wirePaths: Map<string, Point[]>;
  /** Where each point sits in the image. */
  pointPosition: Point[];
  /** Point of each terminal of each part. */
  partPoints: Map<string, [number, number]>;
}

/** Values a user can edit, kept apart from the recognised drawing. */
export interface PartSettings {
  kind: FoundPart['kind'];
  /** Swap terminals a and b (turn a cell or diode round). */
  flipped: boolean;
  emf?: number;
  internalResistance?: number;
  resistance?: number;
  colour?: LedColour;
  ratedVoltage?: number;
  ratedCurrent?: number;
  capacitance?: number;
  closed?: boolean;
  /** Removed by the user. */
  removed?: boolean;
}

export function defaultSettings(p: FoundPart, all: readonly FoundPart[]): PartSettings {
  const hasLed = all.some((q) => q.kind === 'led');
  switch (p.kind) {
    case 'cell':
      return {
        kind: 'cell',
        flipped: false,
        emf: CELL_VOLTAGE * (p.cells ?? 1),
        internalResistance: CELL_INTERNAL_RESISTANCE * (p.cells ?? 1),
      };
    case 'resistor':
      // An LED circuit wants a current-limiting resistor; a lamp circuit a small one.
      return { kind: 'resistor', flipped: false, resistance: hasLed ? 220 : 10 };
    case 'lamp':
      return {
        kind: 'lamp',
        flipped: false,
        ratedVoltage: DEFAULT_LAMP.ratedVoltage,
        ratedCurrent: DEFAULT_LAMP.ratedCurrent,
      };
    case 'led':
      return { kind: 'led', flipped: false, colour: 'red' };
    case 'diode':
      return { kind: 'diode', flipped: false };
    case 'switch':
      return { kind: 'switch', flipped: false, closed: false };
    case 'capacitor':
      return { kind: 'capacitor', flipped: false, capacitance: DEFAULT_CAPACITANCE };
  }
}

export function partFromSettings(id: string, a: number, b: number, s: PartSettings, cells = 1): Part {
  const [pa, pb] = s.flipped ? [b, a] : [a, b];
  switch (s.kind) {
    case 'cell':
      return {
        id,
        kind: 'cell',
        a: pa,
        b: pb,
        emf: s.emf ?? CELL_VOLTAGE,
        internalResistance: s.internalResistance ?? CELL_INTERNAL_RESISTANCE,
        cells,
      };
    case 'resistor':
      return { id, kind: 'resistor', a: pa, b: pb, resistance: s.resistance ?? 220, powerRating: DEFAULT_POWER_RATING };
    case 'lamp':
      return {
        id,
        kind: 'lamp',
        a: pa,
        b: pb,
        ratedVoltage: s.ratedVoltage ?? DEFAULT_LAMP.ratedVoltage,
        ratedCurrent: s.ratedCurrent ?? DEFAULT_LAMP.ratedCurrent,
      };
    case 'led':
      return { id, kind: 'led', a: pa, b: pb, colour: s.colour ?? 'red' };
    case 'diode':
      return { id, kind: 'diode', a: pa, b: pb };
    case 'switch':
      return { id, kind: 'switch', a: pa, b: pb, closed: s.closed ?? false };
    case 'capacitor':
      return { id, kind: 'capacitor', a: pa, b: pb, capacitance: s.capacitance ?? DEFAULT_CAPACITANCE };
  }
}

export interface Edits {
  settings: Map<string, PartSettings>;
  /** Crossings the user says are joined after all. */
  joinedCrossings: Set<number>;
  /** Wires the user deleted. */
  removedWires: Set<string>;
  /** Wires the user drew. */
  addedWires: { id: string; a: number; b: number; pts: Point[] }[];
}

export function emptyEdits(): Edits {
  return { settings: new Map(), joinedCrossings: new Set(), removedWires: new Set(), addedWires: [] };
}

export function buildLayout(r: Recognition, edits: Edits = emptyEdits()): Layout {
  const pointOfNode = new Map<number, number>();
  const pointPosition: Point[] = [];
  const pointFor = (node: number): number => {
    let p = pointOfNode.get(node);
    if (p === undefined) {
      p = pointPosition.length;
      pointOfNode.set(node, p);
      pointPosition.push(r.nodes.get(node)!.p);
    }
    return p;
  };
  // A crossing (not joined by the user) gets a second point for the second line through it.
  const secondPoint = new Map<string, number>();
  for (const c of r.crossings) {
    if (edits.joinedCrossings.has(c.node)) continue;
    pointFor(c.node);
    const p2 = pointPosition.length;
    pointPosition.push(c.p);
    for (const id of c.pairs[1]) secondPoint.set(`${id}@${c.node}`, p2);
  }
  const end = (wireId: string, node: number): number => secondPoint.get(`${wireId}@${node}`) ?? pointFor(node);
  const wires: Wire[] = [];
  const wirePaths = new Map<string, Point[]>();
  for (const w of [...r.wires, ...edits.addedWires.map((a) => ({ ...a, bridged: false }))]) {
    if (edits.removedWires.has(w.id)) continue;
    wires.push({ id: w.id, a: end(w.id, w.a), b: end(w.id, w.b), length: Math.max(1, polylineLength(w.pts)) });
    wirePaths.set(w.id, w.pts);
  }
  const parts: Part[] = [];
  const partPoints = new Map<string, [number, number]>();
  for (const p of r.parts) {
    const s = edits.settings.get(p.id) ?? defaultSettings(p, r.parts);
    if (s.removed) continue;
    const a = pointFor(p.nodes[0]);
    const b = pointFor(p.nodes[1]);
    partPoints.set(p.id, [a, b]);
    parts.push(partFromSettings(p.id, a, b, s, p.cells ?? 1));
  }
  return { circuit: { pointCount: pointPosition.length, wires, parts }, wirePaths, pointPosition, partPoints };
}
