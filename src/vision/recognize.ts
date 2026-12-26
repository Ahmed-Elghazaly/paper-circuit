/**
 * Recognises a hand-drawn circuit: finds the symbols in the skeleton graph,
 * works out which wires join which terminals, and reports what it found.
 *
 * The method is classical computer vision, with no trained model:
 *  1. ink → skeleton → graph (preprocess.ts, graph.ts);
 *  2. tidy the graph: thinning spurs, split junctions, dots and tiny gaps;
 *  3. closed shapes (faces of the plane graph) → lamps, box resistors, and
 *     diode triangles (with a bar → diode; with arrows nearby → LED);
 *  4. sharp alternating turns along a line → zigzag resistors;
 *  5. parallel plates across a gap in a wire → cells, batteries, capacitors;
 *  6. a raised lever near a wire end → an open switch;
 *  7. close the small gaps hands leave at corners, tell crossings from
 *     junctions, and drop marks that touch nothing (labels, scribbles).
 *
 * Every threshold is expressed in units of the measured pen width `w` or of
 * the symbol's own size, so the recogniser does not depend on the photo's
 * resolution or the pen.
 */

import {
  angleBetween,
  centroid,
  convexHull,
  dist,
  dot,
  fitLine,
  largestTriangle,
  lerp,
  lineAngle,
  minAreaRect,
  mid,
  perp,
  polygonArea,
  polygonPerimeter,
  polylineDistance,
  scale,
  segmentDistance,
  simplify,
  sub,
  turn,
  unit,
  type Point,
} from './geometry';
import { Graph, faces, skeletonGraph, type Face, type GEdge } from './graph';
import { extractInk, type Ink } from './preprocess';
import type { RGBAImage } from './raster';

export type PartKind = 'cell' | 'resistor' | 'lamp' | 'led' | 'diode' | 'switch' | 'capacitor';

export interface FoundPart {
  id: string;
  kind: PartKind;
  /** Graph nodes of the two terminals: a then b (a is + of a cell, the anode of a diode or LED). */
  nodes: [number, number];
  terminals: [Point, Point];
  /** The symbol's own strokes, in working-image pixels. */
  strokes: Point[][];
  center: Point;
  /** Size of the symbol along its longest dimension, pixels. */
  size: number;
  /** 0–1: how clearly the drawing matched the symbol. */
  confidence: number;
  cells?: number;
  style?: 'zigzag' | 'box';
}

export interface FoundWire {
  id: string;
  a: number;
  b: number;
  pts: Point[];
  /** True when the recogniser added this wire to close a gap in the drawing. */
  bridged: boolean;
}

export interface Crossing {
  node: number;
  /** The two pairs of wire ids that pass straight through each other. */
  pairs: [[string, string], [string, string]];
  p: Point;
}

export interface Recognition {
  /** Working-image size, pixels. */
  width: number;
  height: number;
  /** Working pixels per photo pixel. */
  scale: number;
  strokeWidth: number;
  nodes: Map<number, { p: Point; dot: boolean }>;
  wires: FoundWire[];
  parts: FoundPart[];
  crossings: Crossing[];
  /** Wire ends that touch nothing. */
  dangling: Point[];
  /** Marks ignored because they touch no part of the circuit (labels, scribbles). */
  ignoredMarks: Point[][];
  /** The working image, for display. */
  image: RGBAImage;
  milliseconds: number;
}

interface State {
  g: Graph;
  w: number;
  ink: Ink;
  consumed: Set<number>;
  parts: FoundPart[];
  bridged: Set<number>;
}

/** A stroke is straight when no point strays from the line between its ends by more than a little. */
function isStraight(pts: Point[], w: number): boolean {
  const a = pts[0]!;
  const b = pts[pts.length - 1]!;
  const chord = dist(a, b);
  const limit = Math.max(0.8 * w, 0.1 * chord);
  for (const q of pts) if (segmentDistance(q, a, b).d > limit) return false;
  return chord > 0;
}

/** Removes skeleton artefacts: short spurs, junctions split in two, dots and very short gaps. */
export function tidy(g: Graph, w: number): void {
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    // Short spurs from thinning at corners and stroke ends.
    for (const e of [...g.edges.values()]) {
      if (!g.edges.has(e.id) || e.a === e.b) continue;
      const da = g.degree(e.a);
      const db = g.degree(e.b);
      if (((da === 1 && db >= 3) || (db === 1 && da >= 3)) && g.length(e) < 1.2 * w) {
        g.removeEdge(e.id);
        g.removeNode(da === 1 ? e.a : e.b);
        changed = true;
      }
    }
    // Junctions joined by a very short edge (an X thins to two Ys).
    for (const e of [...g.edges.values()]) {
      if (!g.edges.has(e.id) || e.a === e.b) continue;
      if (g.degree(e.a) >= 3 && g.degree(e.b) >= 3 && g.length(e) < 1.5 * w) {
        g.removeEdge(e.id);
        g.mergeNodes(e.a, e.b);
        changed = true;
      }
    }
    // Tiny loops: a junction dot, a switch contact or a pinhole.
    for (const f of faces(g, 2 * w)) {
      const perim = polygonPerimeter(f.polygon);
      if (perim > 10 * w) continue;
      const ids = new Set(f.half.map((h) => h.edge));
      const nodes = new Set<number>();
      for (const id of ids) {
        const e = g.edges.get(id);
        if (!e) continue;
        nodes.add(e.a);
        nodes.add(e.b);
      }
      if (![...ids].every((id) => g.edges.has(id))) continue;
      for (const id of ids) g.removeEdge(id);
      const [first, ...rest] = [...nodes];
      if (first === undefined) continue;
      for (const n of rest) if (g.nodes.has(n)) g.mergeNodes(first, n);
      const node = g.nodes.get(first)!;
      node.p = centroid(f.polygon);
      for (const e of g.edgesAt(first)) {
        if (e.a === first) e.pts[0] = node.p;
        if (e.b === first) e.pts[e.pts.length - 1] = node.p;
      }
      node.dot = true;
      changed = true;
    }
    // A loop too small to hold a face: a pinhole where two strokes cross.
    for (const e of [...g.edges.values()]) {
      if (e.a === e.b && g.length(e) < 4 * w) {
        g.removeEdge(e.id);
        changed = true;
      }
    }
    for (const n of [...g.nodes.keys()])
      if (g.nodes.has(n) && g.degree(n) === 0 && !g.nodes.get(n)!.dot) g.removeNode(n);
    // A dot only means something where three or more wires meet; elsewhere it was a pinhole.
    for (const n of [...g.nodes.keys()]) if (g.nodes.has(n) && g.dissolve(n)) changed = true;
    if (!changed) break;
  }
}

/** Joins a line end to a line it almost touches (gaps under about two pen widths). */
export function closeTinyGaps(g: Graph, w: number): void {
  for (const n of [...g.nodes.values()]) {
    if (!g.nodes.has(n.id) || g.degree(n.id) !== 1) continue;
    const own = g.edgesAt(n.id)[0]!;
    // A stub this short is a thinning artefact where strokes meet, not the end of a line.
    if (g.length(own) < 2.5 * w && g.degree(g.other(own, n.id)) >= 3) continue;
    const out = scale(g.direction(own, n.id, 3 * w), -1);
    let best: { e: GEdge; i: number; d: number } | null = null;
    for (const e of g.edges.values()) {
      if (e.id === own.id) continue;
      const near = polylineDistance(n.p, e.pts);
      if (near.d > 3 * w || (best && near.d >= best.d)) continue;
      const q = lerp(e.pts[near.i]!, e.pts[near.i + 1] ?? e.pts[near.i]!, near.t);
      const towards = near.d < 0.8 * w || angleBetween(out, sub(q, n.p)) < 1.0;
      if (towards) best = { e, i: near.t > 0.5 ? near.i + 1 : near.i, d: near.d };
    }
    if (!best) continue;
    const e = best.e;
    let target: number;
    if (best.i <= 0) target = e.a;
    else if (best.i >= e.pts.length - 1) target = e.b;
    else target = g.split(e, best.i).id;
    if (target === n.id) continue;
    g.addEdge(n.id, target, [n.p, g.nodes.get(target)!.p]);
  }
}

interface Region {
  faces: Face[];
  edges: Set<number>;
  boundary: Set<number>;
  nodes: Set<number>;
  hull: Point[];
  area: number;
  perimeter: number;
  center: Point;
  diameter: number;
}

function regionsOf(g: Graph, w: number, maxPerimeter: number): Region[][] {
  const candidates = faces(g, 2 * w).filter((f) => {
    const p = polygonPerimeter(f.polygon);
    return p > 10 * w && p < maxPerimeter;
  });
  // Faces that share an edge belong to one symbol (a lamp's cross, a line through a triangle).
  const parent = candidates.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const byEdge = new Map<number, number[]>();
  candidates.forEach((f, i) => {
    for (const h of f.half) {
      const list = byEdge.get(h.edge) ?? [];
      if (!list.includes(i)) list.push(i);
      byEdge.set(h.edge, list);
    }
  });
  for (const list of byEdge.values()) for (let k = 1; k < list.length; k++) parent[find(list[k]!)] = find(list[0]!);
  const groups = new Map<number, Face[]>();
  candidates.forEach((f, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(f);
  });
  // Try the whole group first (a lamp's cross splits it into four faces), then each face alone
  // (a stray stroke can close a second face against a symbol).
  return [...groups.values()].map((fs) => [
    makeRegion(g, fs),
    ...(fs.length > 1 ? fs.map((f) => makeRegion(g, [f])) : []),
  ]);
}

function makeRegion(g: Graph, fs: Face[]): Region {
  const count = new Map<number, number>();
  for (const f of fs) for (const h of f.half) count.set(h.edge, (count.get(h.edge) ?? 0) + 1);
  const edges = new Set(count.keys());
  const boundary = new Set([...count].filter(([, c]) => c === 1).map(([id]) => id));
  const nodes = new Set<number>();
  const pts: Point[] = [];
  for (const id of edges) {
    const e = g.edges.get(id)!;
    nodes.add(e.a);
    nodes.add(e.b);
    if (boundary.has(id)) pts.push(...e.pts);
  }
  const hull = convexHull(pts.length ? pts : fs.flatMap((f) => f.polygon));
  const area = Math.abs(polygonArea(hull));
  let diameter = 0;
  for (const a of hull) for (const b of hull) diameter = Math.max(diameter, dist(a, b));
  return {
    faces: fs,
    edges,
    boundary,
    nodes,
    hull,
    area,
    perimeter: polygonPerimeter(hull),
    center: centroid(hull),
    diameter,
  };
}

interface Attachment {
  edge: GEdge;
  node: number;
  /** For a decoration: every edge of the little tree it leads into. */
  tree: number[];
}

/**
 * Edges leaving a region, sorted into wires (which lead on into the circuit)
 * and decorations: small trees of strokes that lead nowhere, such as a
 * diode's bar or an LED's arrows touching the symbol.
 */
function attachments(s: State, r: Region): { wires: Attachment[]; spurs: Attachment[] } {
  const { g } = s;
  const wires: Attachment[] = [];
  const spurs: Attachment[] = [];
  const limit = 1.6 * r.diameter;
  for (const n of r.nodes) {
    for (const e of g.edgesAt(n)) {
      if (r.edges.has(e.id) || s.consumed.has(e.id)) continue;
      if (wires.some((a) => a.edge === e) || spurs.some((a) => a.edge === e)) continue;
      // Walk the strokes beyond this edge; a decoration runs out before `limit`.
      const tree = [e.id];
      let total = g.length(e);
      const seen = new Set<number>([n]);
      const stack = [g.other(e, n)];
      let escapes = r.nodes.has(stack[0]!) || total > limit;
      while (stack.length && !escapes) {
        const m = stack.pop()!;
        if (seen.has(m)) continue;
        seen.add(m);
        // Reaching another symbol means this is a wire.
        if (g.edgesAt(m).some((f) => s.consumed.has(f.id))) {
          escapes = true;
          break;
        }
        for (const f of g.edgesAt(m)) {
          if (tree.includes(f.id)) continue;
          const o = g.other(f, m);
          if (r.nodes.has(o) && o !== n) {
            escapes = true;
            break;
          }
          tree.push(f.id);
          total += g.length(f);
          if (total > limit) {
            escapes = true;
            break;
          }
          stack.push(o);
        }
      }
      (escapes ? wires : spurs).push({ edge: e, node: n, tree: escapes ? [e.id] : tree });
    }
  }
  return { wires, spurs };
}

let partCounter = 0;
const newId = (): string => `part${++partCounter}`;

function addPart(
  s: State,
  p: Omit<FoundPart, 'id' | 'center' | 'size'> & { center?: Point; size?: number },
  consumed: number[],
): FoundPart {
  const center = p.center ?? mid(p.terminals[0], p.terminals[1]);
  let size = p.size ?? 0;
  if (!p.size) for (const st of p.strokes) for (const q of st) size = Math.max(size, 2 * dist(q, center));
  const part: FoundPart = { ...p, id: newId(), center, size };
  s.parts.push(part);
  for (const id of consumed) s.consumed.add(id);
  return part;
}

function detectShapes(
  s: State,
  maxPerimeter: number,
  pieces: Map<number, number>,
  pieceLength: Map<number, number>,
): void {
  const { g, w } = s;
  for (const group of regionsOf(g, w, maxPerimeter)) {
    for (const r of group) {
      if (r.diameter < 3 * w || [...r.edges].some((id) => s.consumed.has(id))) continue;
      if (shapeOf(s, r, pieces, pieceLength)) break;
    }
  }
}

/** Classifies one region as a symbol and adds it; returns whether it did. */
function shapeOf(s: State, r: Region, pieces: Map<number, number>, pieceLength: Map<number, number>): boolean {
  const { g, w } = s;
  const rect = minAreaRect(r.hull);
  const fill = rect.area > 0 ? r.area / rect.area : 0;
  const aspect = rect.height > 0 ? Math.max(rect.width, rect.height) / Math.min(rect.width, rect.height) : 99;
  const circ = (4 * Math.PI * r.area) / (r.perimeter * r.perimeter);
  const tri = largestTriangle(r.hull);
  const triFill = r.area > 0 ? tri.area / r.area : 0;
  const { wires, spurs } = attachments(s, r);
  const strokes = [...r.edges].map((id) => g.edges.get(id)!.pts);
  const internal = r.edges.size - r.boundary.size;
  const pos = (n: number): Point => g.nodes.get(n)!.p;

  if (triFill > 0.66 && aspect < 2.2 && r.diameter > 4 * w)
    return triangleOf(s, r, tri.corners, wires, spurs, strokes, pieces, pieceLength);

  if (wires.length !== 2) return false;
  const [t1, t2] = wires as [Attachment, Attachment];
  if (t1.node === t2.node) return false;
  const p1 = pos(t1.node);
  const p2 = pos(t2.node);
  // The two wires should meet the shape on opposite sides.
  if (dist(p1, p2) < 0.6 * Math.min(rect.width, rect.height)) return false;
  const decorations = spurs.flatMap((sp) => sp.tree);
  if ((circ > 0.84 && aspect < 1.5) || (internal >= 2 && circ > 0.75 && aspect < 1.5)) {
    if (r.diameter < 5 * w) return false;
    addPart(
      s,
      {
        kind: 'lamp',
        nodes: [t1.node, t2.node],
        terminals: [p1, p2],
        strokes: [...strokes, ...decorations.map((id) => g.edges.get(id)!.pts)],
        center: r.center,
        size: r.diameter,
        confidence: Math.min(1, 0.5 + (circ - 0.75) * 2 + (internal >= 2 ? 0.25 : 0)),
      },
      [...r.edges, ...decorations],
    );
    return true;
  }
  if (fill > 0.8 && aspect > 1.35 && triFill < 0.7) {
    // A box resistor: the wires should enter at the middles of the short sides.
    const along = { x: Math.cos(rect.angle), y: Math.sin(rect.angle) };
    const long = rect.width >= rect.height ? along : perp(along);
    if (lineAngle(sub(p2, p1), long) > 0.45 || Math.max(rect.width, rect.height) < 5 * w) return false;
    addPart(
      s,
      {
        kind: 'resistor',
        style: 'box',
        nodes: [t1.node, t2.node],
        terminals: [p1, p2],
        strokes,
        center: r.center,
        size: Math.max(rect.width, rect.height),
        confidence: Math.min(1, 0.4 + fill * 0.6),
      },
      [...r.edges],
    );
    return true;
  }
  return false;
}

/**
 * A diode or LED: a triangle pointing at a bar. The anode wire meets the
 * middle of the triangle's base; the cathode wire leaves the bar at the apex.
 * Arrows near the symbol (touching it or not) make it an LED.
 */
function triangleOf(
  s: State,
  r: Region,
  corners: [Point, Point, Point],
  wires: Attachment[],
  spurs: Attachment[],
  strokes: Point[][],
  pieces: Map<number, number>,
  pieceLength: Map<number, number>,
): boolean {
  const { g, w } = s;
  const pos = (n: number): Point => g.nodes.get(n)!.p;
  const near = 0.3 * r.diameter;
  // The apex: the corner a wire or a bar-like decoration leaves from.
  let apex = -1;
  let cathode: Attachment | null = null;
  for (const att of wires) {
    for (let k = 0; k < 3; k++) {
      const d = dist(pos(att.node), corners[k]!);
      if (d < near && (!cathode || d < dist(pos(cathode.node), corners[apex]!))) {
        apex = k;
        cathode = att;
      }
    }
  }
  const isBar = (sp: Attachment, axis: Point | null): boolean => {
    const first = sp.edge;
    if (!isStraight(first.pts, w)) return false;
    return axis ? lineAngle(g.direction(first, sp.node, 2 * w), axis) > 0.9 : true;
  };
  if (apex < 0) {
    const barish = spurs.find((sp) => corners.some((c) => dist(pos(sp.node), c) < near) && isBar(sp, null));
    if (barish) apex = corners.findIndex((c) => dist(pos(barish.node), c) < near);
  }
  if (apex < 0) {
    // No wire at a corner: the apex is the corner farthest from the one wire there is.
    const only = wires[0];
    if (!only) return false;
    let far = 0;
    corners.forEach((c, k) => {
      if (dist(pos(only.node), c) > dist(pos(only.node), corners[far]!)) far = k;
    });
    apex = far;
  }
  const apexPoint = corners[apex]!;
  const base = mid(corners[(apex + 1) % 3]!, corners[(apex + 2) % 3]!);
  const axis = unit(sub(apexPoint, base));
  const anode = wires.filter((a) => a !== cathode).sort((a, b) => dist(pos(a.node), base) - dist(pos(b.node), base))[0];
  if (!anode) return false;
  // The anode wire should meet the base side, not the apex.
  if (dist(pos(anode.node), apexPoint) < near) return false;
  const bars = spurs.filter((sp) => dist(pos(sp.node), apexPoint) < near && isBar(sp, axis));
  let cathodeNode = cathode ? cathode.node : -1;
  let barEdges = bars.flatMap((b) => b.tree);
  let confidence = 0.6 + (bars.length ? 0.3 : 0) + 0.1;
  if (cathodeNode < 0) {
    const t = findBarNear(s, apexPoint, axis, r.diameter);
    if (!t) return false;
    cathodeNode = t.node;
    barEdges = t.edges;
    confidence = 0.85;
  }
  if (wires.length > 2) confidence -= 0.2;
  // Arrows: decorations that are not the bar, and small separate marks close by.
  const arrows = spurs.filter((sp) => !bars.includes(sp)).flatMap((sp) => sp.tree);
  const marks: number[] = [];
  for (const [pieceId, length] of pieceLength) {
    if (length > 2.5 * r.diameter) continue;
    const edgesOfPiece = [...g.edges.values()].filter((e) => pieces.get(e.a) === pieceId);
    if (
      !edgesOfPiece.length ||
      edgesOfPiece.some((e) => s.consumed.has(e.id) || r.edges.has(e.id) || barEdges.includes(e.id))
    )
      continue;
    if (edgesOfPiece.some((e) => r.nodes.has(e.a) || r.nodes.has(e.b))) continue;
    const c = centroid(edgesOfPiece.flatMap((e) => e.pts));
    if (dist(c, r.center) < 1.9 * r.diameter) marks.push(...edgesOfPiece.map((e) => e.id));
  }
  const decorations = [...new Set([...barEdges, ...arrows, ...marks])];
  addPart(
    s,
    {
      kind: arrows.length + marks.length > 0 ? 'led' : 'diode',
      nodes: [anode.node, cathodeNode],
      terminals: [pos(anode.node), pos(cathodeNode)],
      strokes: [...strokes, ...decorations.map((id) => g.edges.get(id)!.pts)],
      center: r.center,
      size: r.diameter * 1.2,
      confidence: Math.max(0.3, confidence),
    },
    [...r.edges, ...decorations],
  );
  return true;
}

/** A plate across `axis` near `near`, with a wire leaving its middle (a T-bar), for a diode's bar. */
function findBarNear(s: State, near: Point, axis: Point, size: number): { node: number; edges: number[] } | null {
  for (const plate of plates(s)) {
    if (!plate.node && plate.node !== 0) continue;
    if (lineAngle(plate.dir, axis) < 1.1) continue;
    if (dist(plate.center, near) > 0.6 * size) continue;
    return { node: plate.node, edges: plate.edges };
  }
  return null;
}

interface Plate {
  center: Point;
  /** Unit vector along the plate. */
  dir: Point;
  length: number;
  /** Mean pen width along the plate, pixels. */
  thickness: number;
  /** Junction where the wire meets a T-bar (null for a free bar). */
  node: number | null;
  /** Direction the wire leaves a T-bar. */
  stem: Point | null;
  /** The plate's own edges. */
  edges: number[];
  ends: [Point, Point];
}

function thicknessAlong(s: State, pts: Point[]): number {
  const { distance } = s.ink;
  let sum = 0;
  let n = 0;
  for (const q of pts) {
    const x = Math.floor(q.x);
    const y = Math.floor(q.y);
    if (x < 0 || y < 0 || x >= distance.width || y >= distance.height) continue;
    // Thickest point within a pixel of the centre line.
    let best = 0;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const xx = Math.min(distance.width - 1, Math.max(0, x + dx));
        const yy = Math.min(distance.height - 1, Math.max(0, y + dy));
        best = Math.max(best, distance.data[yy * distance.width + xx]!);
      }
    sum += 2 * best;
    n++;
  }
  return n ? sum / n : s.w;
}

/** Straight plates: T-bars (a wire into the middle of a short straight stroke) and free bars. */
function plates(s: State): Plate[] {
  const { g, w } = s;
  const out: Plate[] = [];
  for (const n of g.nodes.values()) {
    const es = g.edgesAt(n.id).filter((e) => !s.consumed.has(e.id));
    if (es.length !== 3 || g.degree(n.id) !== 3 || es.some((e) => e.a === e.b)) continue;
    for (let k = 0; k < 3; k++) {
      const stem = es[k]!;
      const [e1, e2] = es.filter((_, j) => j !== k) as [GEdge, GEdge];
      const o1 = g.other(e1, n.id);
      const o2 = g.other(e2, n.id);
      if (g.degree(o1) !== 1 || g.degree(o2) !== 1) continue;
      if (!isStraight(e1.pts, w) || !isStraight(e2.pts, w)) continue;
      const d1 = g.direction(e1, n.id, 1e9);
      const d2 = g.direction(e2, n.id, 1e9);
      if (angleBetween(d1, d2) < 2.4) continue;
      const end1 = g.nodes.get(o1)!.p;
      const end2 = g.nodes.get(o2)!.p;
      const length = dist(end1, end2);
      const l1 = dist(end1, n.p);
      const l2 = dist(end2, n.p);
      if (Math.min(l1, l2) < 0.12 * length || length < 2.2 * w) continue;
      const dir = unit(sub(end2, end1));
      const stemDir = g.direction(stem, n.id, 3 * w);
      if (lineAngle(stemDir, dir) < 0.95) continue;
      out.push({
        center: mid(end1, end2),
        dir,
        // A skeleton stops about half a pen width short of each end of the stroke.
        length: length + w,
        thickness: thicknessAlong(s, [...e1.pts, ...e2.pts]),
        node: n.id,
        stem: stemDir,
        edges: [e1.id, e2.id],
        ends: [end1, end2],
      });
      break;
    }
  }
  for (const e of g.edges.values()) {
    if (s.consumed.has(e.id) || e.a === e.b) continue;
    if (g.degree(e.a) !== 1 || g.degree(e.b) !== 1) continue;
    if (!isStraight(e.pts, w) || g.length(e) < 2.2 * w) continue;
    const end1 = e.pts[0]!;
    const end2 = e.pts[e.pts.length - 1]!;
    out.push({
      center: mid(end1, end2),
      dir: unit(sub(end2, end1)),
      length: dist(end1, end2) + w,
      thickness: thicknessAlong(s, e.pts),
      node: null,
      stem: null,
      edges: [e.id],
      ends: [end1, end2],
    });
  }
  return out;
}

/** A wire end pointing at the middle of a free plate, within a few pen widths: the plate's terminal. */
function wireEndAt(s: State, plate: Plate, inward: Point): number | null {
  const { g, w } = s;
  let best: { node: number; d: number } | null = null;
  for (const n of g.nodes.values()) {
    if (g.degree(n.id) !== 1) continue;
    const e = g.edgesAt(n.id)[0]!;
    if (s.consumed.has(e.id) || plate.edges.includes(e.id)) continue;
    const d = dist(n.p, plate.center);
    if (d > Math.max(5 * w, 0.5 * plate.length)) continue;
    // The wire comes from outside the battery…
    if (dot(sub(n.p, plate.center), inward) > 0.5 * w) continue;
    // …and arrives heading for the plate.
    const out = scale(g.direction(e, n.id, 3 * w), -1);
    if (angleBetween(out, inward) > 0.7) continue;
    if (!best || d < best.d) best = { node: n.id, d };
  }
  return best ? best.node : null;
}

/**
 * A wire drawn into a plate often pokes through it: as a short stub past the
 * plate, or, with a thick pen, far enough to touch the next plate. Either way
 * the plate's junction gains a fourth edge. Remove such stubs and links so
 * the plates read as T-bars.
 */
function trimOvershoots(s: State): void {
  const { g, w } = s;
  /** The two straight spur halves of a plate through node n, if it has them. */
  const plateAt = (n: number): { dir: Point; length: number; spurs: GEdge[] } | null => {
    const es = g.edgesAt(n).filter((e) => !s.consumed.has(e.id) && e.a !== e.b);
    const spurs = es.filter((e) => g.degree(g.other(e, n)) === 1 && isStraight(e.pts, w));
    for (let i = 0; i < spurs.length; i++)
      for (let j = i + 1; j < spurs.length; j++) {
        const d1 = g.direction(spurs[i]!, n, 1e9);
        const d2 = g.direction(spurs[j]!, n, 1e9);
        if (angleBetween(d1, d2) < 2.4) continue;
        const e1 = g.nodes.get(g.other(spurs[i]!, n))!.p;
        const e2 = g.nodes.get(g.other(spurs[j]!, n))!.p;
        return { dir: unit(sub(e2, e1)), length: dist(e1, e2) + w, spurs: [spurs[i]!, spurs[j]!] };
      }
    return null;
  };
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const n of [...g.nodes.keys()]) {
      if (!g.nodes.has(n) || g.degree(n) !== 4) continue;
      const plate = plateAt(n);
      if (!plate) continue;
      const rest = g.edgesAt(n).filter((e) => !plate.spurs.includes(e) && !s.consumed.has(e.id));
      if (rest.length !== 2) continue;
      if (rest.some((e) => lineAngle(g.direction(e, n, 3 * w), plate.dir) < 0.9)) continue;
      for (const e of rest) {
        const o = g.other(e, n);
        const len = g.length(e);
        const stub = g.degree(o) === 1 && len < 0.7 * plate.length;
        const other = !stub && len < 1.3 * plate.length ? plateAt(o) : null;
        const link = other && lineAngle(other.dir, plate.dir) < 0.45;
        if (stub || link) {
          g.removeEdge(e.id);
          if (stub) g.removeNode(o);
          changed = true;
          break;
        }
      }
    }
    if (!changed) break;
  }
}

function detectPlates(s: State): void {
  const { g, w } = s;
  const all = plates(s);
  const used = new Set<Plate>();
  const chains: { list: Plate[]; startNode: number; endNode: number; inward: Point }[] = [];
  const startCandidates = all.filter((p) => p.node !== null);
  // Free bars can start a chain too when a wire end points at them.
  for (const start of [...startCandidates, ...all.filter((p) => p.node === null)]) {
    if (used.has(start)) continue;
    const normal = perp(start.dir);
    const inwardOptions = start.stem
      ? [dot(normal, start.stem) < 0 ? normal : scale(normal, -1)]
      : [normal, scale(normal, -1)];
    for (const inward of inwardOptions) {
      const startNode = start.node ?? wireEndAt(s, start, inward);
      if (startNode === null) continue;
      const list = [start];
      let cur = start;
      let endNode: number | null = null;
      for (let step = 0; step < 9; step++) {
        let next: Plate | null = null;
        let nextAlong = Infinity;
        for (const q of all) {
          if (list.includes(q) || used.has(q)) continue;
          if (lineAngle(q.dir, cur.dir) > 0.45) continue;
          const d = sub(q.center, cur.center);
          const along = dot(d, inward);
          const lateral = Math.abs(dot(d, cur.dir));
          const span = Math.max(cur.length, q.length);
          if (along < 0.8 * w || along > 1.15 * span || lateral > 0.45 * span) continue;
          if (along < nextAlong) {
            next = q;
            nextAlong = along;
          }
        }
        if (!next) break;
        list.push(next);
        cur = next;
        if (next.stem) {
          if (dot(next.stem, inward) > 0.5) {
            endNode = next.node;
            break;
          }
          // A stem pointing back or sideways: not a battery.
          break;
        }
        const end = wireEndAt(s, next, scale(inward, -1));
        if (end !== null && list.length >= 2) {
          // A free last plate with a wire pointing at it; keep looking in case more plates follow.
          const more = all.some(
            (q) =>
              !list.includes(q) &&
              lineAngle(q.dir, cur.dir) < 0.45 &&
              dot(sub(q.center, cur.center), inward) > 0.8 * w &&
              dot(sub(q.center, cur.center), inward) < 1.15 * Math.max(cur.length, q.length) &&
              Math.abs(dot(sub(q.center, cur.center), cur.dir)) < 0.45 * Math.max(cur.length, q.length),
          );
          if (!more) {
            endNode = end;
            break;
          }
        }
      }
      if (endNode === null || list.length < 2 || endNode === startNode) continue;
      chains.push({ list, startNode, endNode, inward });
      list.forEach((p) => used.add(p));
      break;
    }
  }
  for (const { list, startNode, endNode } of chains) {
    const lengths = list.map((p) => p.length);
    const first = list[0]!;
    const last = list[list.length - 1]!;
    let kind: PartKind = 'cell';
    let positiveFirst: boolean;
    let confidence: number;
    const thick = (p: Plate): number => p.thickness / s.w;
    if (list.length === 2) {
      const ratio = Math.min(lengths[0]!, lengths[1]!) / Math.max(lengths[0]!, lengths[1]!);
      const thickRatio = thick(first) / thick(last);
      const thicknessSays = thickRatio > 1.35 ? 'firstShort' : thickRatio < 1 / 1.35 ? 'lastShort' : null;
      if (ratio > 0.75 && !thicknessSays) {
        kind = 'capacitor';
        positiveFirst = true;
        confidence = Math.min(1, 0.5 + (ratio - 0.75) * 2);
      } else {
        positiveFirst = ratio <= 0.75 ? lengths[0]! > lengths[1]! : thicknessSays === 'lastShort';
        confidence = Math.min(1, 0.55 + (0.75 - ratio) * 1.5);
      }
    } else {
      // Plates alternate long, short; the + end is the long one.
      positiveFirst = lengths[0]! >= lengths[lengths.length - 1]!;
      confidence = list.length % 2 === 0 ? 0.8 : 0.5;
    }
    const strokes = list.flatMap((p) => p.edges.map((id) => g.edges.get(id)!.pts));
    const cells = kind === 'cell' ? Math.max(1, Math.round(list.length / 2)) : undefined;
    const [aNode, bNode] = positiveFirst ? [startNode, endNode] : [endNode, startNode];
    addPart(
      s,
      {
        kind,
        cells,
        nodes: [aNode, bNode],
        terminals: [g.nodes.get(aNode)!.p, g.nodes.get(bNode)!.p],
        strokes,
        center: centroid(list.map((p) => p.center)),
        size: Math.max(...lengths, dist(first.center, last.center)),
        confidence,
      },
      list.flatMap((p) => p.edges),
    );
  }
}

/** Sharp turns that alternate left and right along one stroke: a zigzag resistor. */
function detectZigzags(s: State): void {
  const { g, w } = s;
  for (const e of [...g.edges.values()]) {
    if (s.consumed.has(e.id) || !g.edges.has(e.id)) continue;
    const keep = simplify(e.pts, 0.6 * w);
    if (keep.length < 6) continue;
    const v = keep.map((i) => e.pts[i]!);
    // Turning at each vertex; a rounded corner spreads one turn over several vertices, so
    // consecutive turns of the same sign are summed into one corner.
    const corners: { turn: number; at: number }[] = [];
    for (let i = 1; i < v.length - 1; i++) {
      const t = turn(sub(v[i]!, v[i - 1]!), sub(v[i + 1]!, v[i]!));
      const last = corners[corners.length - 1];
      if (last && Math.sign(last.turn) === Math.sign(t) && dist(v[last.at]!, v[i]!) < 3 * w) {
        last.turn += t;
        if (Math.abs(t) > Math.abs(last.turn - t)) last.at = i;
      } else corners.push({ turn: t, at: i });
    }
    let best: [number, number] | null = null;
    let i = 0;
    while (i < corners.length) {
      if (Math.abs(corners[i]!.turn) < 0.9) {
        i++;
        continue;
      }
      let j = i;
      while (
        j + 1 < corners.length &&
        Math.abs(corners[j + 1]!.turn) > 0.9 &&
        Math.sign(corners[j + 1]!.turn) !== Math.sign(corners[j]!.turn) &&
        dist(v[corners[j]!.at]!, v[corners[j + 1]!.at]!) < 14 * w
      )
        j++;
      if (j - i + 1 >= 5 && (!best || j - i > best[1] - best[0])) best = [i, j];
      i = j + 1;
    }
    if (!best) continue;
    const [c0, c1] = best;
    const i0 = corners[c0]!.at;
    const i1 = corners[c1]!.at;
    const start = v[i0]!;
    const end = v[i1]!;
    const length = dist(start, end);
    // The zigzag's centre line runs through the middle of its peaks, which then alternate
    // either side of it by a clear amount, but less than the length.
    const peaks = corners.slice(c0, c1 + 1).map((c) => v[c.at]!);
    const centre = fitLine(peaks);
    const axis = dot(centre.dir, sub(end, start)) >= 0 ? centre.dir : scale(centre.dir, -1);
    const offsets = peaks.map((q) => dot(sub(q, centre.center), perp(axis)));
    const amp = offsets.reduce((a, o) => a + Math.abs(o), 0) / Math.max(1, offsets.length);
    if (amp < 0.9 * w || amp > 0.7 * length) continue;
    const alternating = offsets.every((o, k) => k === 0 || Math.sign(o) !== Math.sign(offsets[k - 1]!));
    if (!alternating) continue;
    // Split the stroke at the zigzag's two ends.
    const a = keep[i0]!;
    const b = keep[i1]!;
    let edge: GEdge = e;
    let nodeA: number;
    let nodeB: number;
    if (a === 0) nodeA = edge.a;
    else {
      nodeA = g.split(edge, a).id;
      edge = [...g.edges.values()].find((x) => x.a === nodeA && x.b === e.b)!;
    }
    const bIndex = b - a;
    let body: GEdge;
    if (b === e.pts.length - 1) {
      nodeB = e.b;
      body = edge;
    } else {
      const n = g.split(edge, bIndex);
      nodeB = n.id;
      body = [...g.edges.values()].find((x) => x.a === nodeA && x.b === nodeB)!;
    }
    addPart(
      s,
      {
        kind: 'resistor',
        style: 'zigzag',
        nodes: [nodeA, nodeB],
        terminals: [g.nodes.get(nodeA)!.p, g.nodes.get(nodeB)!.p],
        strokes: [body.pts],
        size: length,
        confidence: Math.min(1, 0.5 + 0.08 * (c1 - c0)),
      },
      [body.id],
    );
  }
}

/**
 * A zigzag drawn so tightly that its strokes run together thins to a spine
 * with short spurs alternating either side, like a comb. Find chains of such
 * junctions.
 */
function detectCombs(s: State): void {
  const { g, w } = s;
  const spurOf = (n: number): GEdge | null => {
    const es = g.edgesAt(n).filter((e) => !s.consumed.has(e.id) && e.a !== e.b);
    if (es.length !== 3 || g.degree(n) !== 3) return null;
    const spurs = es.filter((e) => g.degree(g.other(e, n)) === 1 && g.length(e) < 8 * w);
    return spurs.length === 1 ? spurs[0]! : null;
  };
  const visited = new Set<number>();
  for (const start of [...g.nodes.keys()]) {
    if (visited.has(start) || !g.nodes.has(start) || !spurOf(start)) continue;
    // Grow the chain both ways along short spine edges between comb nodes.
    const chain = [start];
    visited.add(start);
    for (const forward of [true, false]) {
      for (;;) {
        const end = forward ? chain[chain.length - 1]! : chain[0]!;
        const spur = spurOf(end)!;
        const next = g
          .edgesAt(end)
          .filter((e) => e !== spur && !s.consumed.has(e.id))
          .map((e) => ({ e, o: g.other(e, end) }))
          .find(({ e, o }) => !visited.has(o) && spurOf(o) && g.length(e) < 8 * w);
        if (!next) break;
        visited.add(next.o);
        if (forward) chain.push(next.o);
        else chain.unshift(next.o);
      }
    }
    if (chain.length < 3) continue;
    const pts = chain.map((n) => g.nodes.get(n)!.p);
    const axis = unit(sub(pts[pts.length - 1]!, pts[0]!));
    const sides = chain.map((n) => {
      const sp = spurOf(n)!;
      return Math.sign(dot(perp(axis), g.direction(sp, n, 1e9)));
    });
    let alternations = 0;
    for (let k = 1; k < sides.length; k++) if (sides[k] !== sides[k - 1]) alternations++;
    if (alternations < chain.length - 2) continue;
    // The resistor's ends: where the spine leaves the first and last comb node.
    const first = chain[0]!;
    const last = chain[chain.length - 1]!;
    const exitOf = (n: number, inner: number): GEdge | undefined =>
      g.edgesAt(n).find((e) => e !== spurOf(n) && g.other(e, n) !== inner && !s.consumed.has(e.id));
    const inEdges: number[] = [];
    for (let k = 0; k < chain.length; k++) {
      inEdges.push(spurOf(chain[k]!)!.id);
      if (k > 0) {
        const between = g.edgesAt(chain[k]!).find((e) => g.other(e, chain[k]!) === chain[k - 1]);
        if (between) inEdges.push(between.id);
      }
    }
    if (!exitOf(first, chain[1]!) || !exitOf(last, chain[chain.length - 2]!)) continue;
    addPart(
      s,
      {
        kind: 'resistor',
        style: 'zigzag',
        nodes: [first, last],
        terminals: [g.nodes.get(first)!.p, g.nodes.get(last)!.p],
        strokes: inEdges.map((id) => g.edges.get(id)!.pts),
        size: dist(pts[0]!, pts[pts.length - 1]!),
        confidence: 0.6,
      },
      inEdges,
    );
  }
}

/** A raised lever ending near the other contact: an open switch. */
function detectSwitches(s: State): void {
  const { g, w } = s;
  const ends = [...g.nodes.values()].filter((n) => g.degree(n.id) === 1 && !s.consumed.has(g.edgesAt(n.id)[0]!.id));
  const taken = new Set<number>();
  type Cand = { lever: number; contact: number; pivotIndex: number; edge: GEdge; score: number };
  const cands: Cand[] = [];
  for (const tip of ends) {
    const e = g.edgesAt(tip.id)[0]!;
    const line = g.from(e, tip.id); // from the tip back along the stroke
    const keep = simplify(line, 0.8 * w);
    if (keep.length < 2) continue;
    const pivotIdx = keep[1]!;
    const pivot = line[pivotIdx]!;
    const leverLen = dist(tip.p, pivot);
    if (leverLen < 4 * w) continue;
    // The wire's direction arriving at the pivot (from further back).
    let wireDir: Point;
    if (keep.length >= 3) wireDir = unit(sub(pivot, line[keep[2]!]!));
    else {
      const pivotNode = g.other(e, tip.id);
      const others = g.edgesAt(pivotNode).filter((x) => x.id !== e.id);
      if (others.length !== 1) continue;
      wireDir = scale(g.direction(others[0]!, pivotNode, 4 * w), -1);
    }
    const lever = unit(sub(tip.p, pivot));
    const angle = angleBetween(wireDir, lever);
    if (angle < 0.2 || angle > 1.25) continue;
    for (const other of ends) {
      if (other.id === tip.id) continue;
      const oe = g.edgesAt(other.id)[0]!;
      if (oe.id === e.id) continue;
      const d = sub(other.p, pivot);
      const t = dot(d, wireDir);
      const side = Math.abs(dot(d, perp(wireDir)));
      if (t < 0.5 * leverLen || t > 1.35 * leverLen || side > 0.35 * leverLen) continue;
      // The tip is lifted clear of the line through the contacts.
      const lift = Math.abs(dot(sub(tip.p, pivot), perp(unit(d))));
      if (lift < 0.15 * leverLen) continue;
      // The other wire arrives heading back towards the pivot.
      const arriving = scale(g.direction(oe, other.id, 3 * w), -1);
      if (dot(arriving, scale(wireDir, -1)) < 0.6) continue;
      cands.push({
        lever: tip.id,
        contact: other.id,
        pivotIndex: pivotIdx,
        edge: e,
        score: Math.abs(t - leverLen) / leverLen + side / leverLen,
      });
    }
  }
  cands.sort((a, b) => a.score - b.score);
  for (const c of cands) {
    if (taken.has(c.lever) || taken.has(c.contact) || !g.edges.has(c.edge.id)) continue;
    taken.add(c.lever);
    taken.add(c.contact);
    // Split off the lever from the wire at the pivot.
    const e = c.edge;
    const fromTip = e.a === c.lever;
    const n = e.pts.length;
    const idx = fromTip ? c.pivotIndex : n - 1 - c.pivotIndex;
    let pivotNode: number;
    let leverEdge: GEdge;
    if (idx <= 0 || idx >= n - 1) {
      pivotNode = g.other(e, c.lever);
      leverEdge = e;
    } else {
      pivotNode = g.split(e, idx).id;
      leverEdge = [...g.edges.values()].find(
        (x) => (x.a === c.lever && x.b === pivotNode) || (x.b === c.lever && x.a === pivotNode),
      )!;
    }
    const contactPoint = g.nodes.get(c.contact)!.p;
    addPart(
      s,
      {
        kind: 'switch',
        nodes: [pivotNode, c.contact],
        terminals: [g.nodes.get(pivotNode)!.p, contactPoint],
        strokes: [leverEdge.pts],
        confidence: 0.8,
      },
      [leverEdge.id],
    );
  }
}

/** Closes the gaps hands leave between a wire end and the wire it was meant to meet. */
function bridgeGaps(s: State): void {
  const { g, w } = s;
  const terminalNodes = new Set(s.parts.flatMap((p) => p.nodes));
  const reach = 7 * w;
  for (const n of [...g.nodes.values()]) {
    if (!g.nodes.has(n.id) || terminalNodes.has(n.id)) continue;
    const live = g.edgesAt(n.id).filter((e) => !s.consumed.has(e.id));
    if (live.length !== 1 || g.degree(n.id) !== 1) continue;
    const own = live[0]!;
    const out = scale(g.direction(own, n.id, 3 * w), -1);
    let best: { target: () => number; d: number; score: number } | null = null;
    // Other wire ends and part terminals.
    for (const m of g.nodes.values()) {
      if (m.id === n.id) continue;
      const isEnd = g.degree(m.id) === 1 && !s.consumed.has(g.edgesAt(m.id)[0]!.id);
      if (!isEnd && !terminalNodes.has(m.id)) continue;
      if (m.id === g.other(own, n.id)) continue;
      const d = dist(n.p, m.p);
      if (d > reach) continue;
      const ang = angleBetween(out, sub(m.p, n.p));
      if (d > 1.5 * w && ang > 1.0) continue;
      const score = d * (1 + ang);
      if (!best || score < best.score) best = { target: () => m.id, d, score };
    }
    // Any point along a live wire (a T-junction that does not quite touch).
    for (const e of g.edges.values()) {
      if (e.id === own.id || s.consumed.has(e.id)) continue;
      const near = polylineDistance(n.p, e.pts);
      if (near.d > reach) continue;
      const q = lerp(e.pts[near.i]!, e.pts[near.i + 1] ?? e.pts[near.i]!, near.t);
      const ang = angleBetween(out, sub(q, n.p));
      if (near.d > 1.5 * w && ang > 0.8) continue;
      const score = near.d * (1 + ang) * 1.1;
      if (!best || score < best.score) {
        const at = near.t > 0.5 ? near.i + 1 : near.i;
        best = {
          target: () => (at <= 0 ? e.a : at >= e.pts.length - 1 ? e.b : g.split(e, at).id),
          d: near.d,
          score,
        };
      }
    }
    if (!best) continue;
    const t = best.target();
    if (t === n.id) continue;
    const bridge = g.addEdge(n.id, t, [n.p, g.nodes.get(t)!.p]);
    s.bridged.add(bridge.id);
  }
}

function connectedPieces(g: Graph): { pieces: Map<number, number>; length: Map<number, number> } {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  for (const n of g.nodes.keys()) parent.set(n, n);
  for (const e of g.edges.values()) {
    const a = find(e.a);
    const b = find(e.b);
    if (a !== b) parent.set(a, b);
  }
  const pieces = new Map<number, number>();
  const length = new Map<number, number>();
  for (const n of g.nodes.keys()) pieces.set(n, find(n));
  for (const e of g.edges.values()) {
    const p = pieces.get(e.a)!;
    length.set(p, (length.get(p) ?? 0) + g.length(e));
  }
  return { pieces, length };
}

/** Recognises the circuit in a photo. */
export function recognise(photo: RGBAImage): Recognition {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const ink = extractInk(photo);
  const w = ink.strokeWidth;
  const g = skeletonGraph(ink.skeleton);
  tidy(g, w);
  closeTinyGaps(g, w);
  tidy(g, w);
  const s: State = { g, w, ink, consumed: new Set(), parts: [], bridged: new Set() };

  // The drawing's size bounds how big a symbol can be.
  const { pieces, length } = connectedPieces(g);
  let bx0 = Infinity;
  let by0 = Infinity;
  let bx1 = -Infinity;
  let by1 = -Infinity;
  let biggest = -1;
  let biggestLength = 0;
  for (const [p, l] of length) if (l > biggestLength) [biggest, biggestLength] = [p, l];
  for (const e of g.edges.values()) {
    if (pieces.get(e.a) !== biggest) continue;
    for (const q of e.pts) {
      bx0 = Math.min(bx0, q.x);
      by0 = Math.min(by0, q.y);
      bx1 = Math.max(bx1, q.x);
      by1 = Math.max(by1, q.y);
    }
  }
  const extent = Number.isFinite(bx0) ? bx1 - bx0 + (by1 - by0) : ink.image.width + ink.image.height;
  const maxPerimeter = Math.max(40 * w, 0.32 * extent);

  detectShapes(s, maxPerimeter, pieces, length);
  detectZigzags(s);
  detectCombs(s);
  trimOvershoots(s);
  detectPlates(s);
  detectSwitches(s);
  bridgeGaps(s);
  mergeSeriesCells(s);

  // Crossings: four wires meeting as two straight lines, with no dot.
  const crossings: Crossing[] = [];
  for (const n of g.nodes.values()) {
    const es = g.edgesAt(n.id).filter((e) => !s.consumed.has(e.id));
    if (es.length !== 4 || n.dot || g.degree(n.id) !== 4) continue;
    if (s.parts.some((p) => p.nodes.includes(n.id))) continue;
    const dirs = es.map((e) => g.direction(e, n.id, 4 * w));
    const partner = (i: number): number => {
      let best = -1;
      let bestAngle = 0;
      dirs.forEach((d, j) => {
        if (j === i) return;
        const a = angleBetween(dirs[i]!, d);
        if (a > bestAngle) [best, bestAngle] = [j, a];
      });
      return bestAngle > 2.5 ? best : -1;
    };
    const p0 = partner(0);
    if (p0 < 0) continue;
    const rest = [1, 2, 3].filter((k) => k !== p0) as [number, number];
    if (partner(rest[0]) !== rest[1]) continue;
    crossings.push({
      node: n.id,
      p: n.p,
      pairs: [
        [`w${es[0]!.id}`, `w${es[p0]!.id}`],
        [`w${es[rest[0]]!.id}`, `w${es[rest[1]]!.id}`],
      ],
    });
  }

  // Keep only wires in pieces that reach a part terminal; the rest are labels and scribbles.
  const parent = new Map<number, number>();
  const root = (x: number): number => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const join = (a: number, b: number): void => {
    const ra = root(a);
    const rb = root(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const e of g.edges.values()) if (!s.consumed.has(e.id)) join(e.a, e.b);
  for (const p of s.parts) join(p.nodes[0], p.nodes[1]);
  const reach = { get: (n: number): number => root(n) };
  const withParts = new Set(s.parts.flatMap((p) => p.nodes.map((n) => reach.get(n))));
  const wires: FoundWire[] = [];
  const ignoredMarks: Point[][] = [];
  for (const e of g.edges.values()) {
    if (s.consumed.has(e.id)) continue;
    if (withParts.has(reach.get(e.a)))
      wires.push({ id: `w${e.id}`, a: e.a, b: e.b, pts: e.pts, bridged: s.bridged.has(e.id) });
    else ignoredMarks.push(e.pts);
  }
  const terminalNodes = new Set(s.parts.flatMap((p) => p.nodes));
  const wireDegree = new Map<number, number>();
  for (const wr of wires) {
    wireDegree.set(wr.a, (wireDegree.get(wr.a) ?? 0) + 1);
    wireDegree.set(wr.b, (wireDegree.get(wr.b) ?? 0) + 1);
  }
  const dangling: Point[] = [];
  for (const [n, d] of wireDegree) if (d === 1 && !terminalNodes.has(n)) dangling.push(g.nodes.get(n)!.p);
  const nodes = new Map<number, { p: Point; dot: boolean }>();
  for (const n of g.nodes.values()) nodes.set(n.id, { p: n.p, dot: n.dot });
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    width: ink.image.width,
    height: ink.image.height,
    scale: ink.scale,
    strokeWidth: w,
    nodes,
    wires,
    parts: s.parts,
    crossings,
    dangling,
    ignoredMarks,
    image: ink.image,
    milliseconds: t1 - t0,
  };
}

/** Cells drawn one after another with a short link between them become one battery. */
function mergeSeriesCells(s: State): void {
  const { g } = s;
  for (;;) {
    let merged = false;
    const cells = s.parts.filter((p) => p.kind === 'cell');
    outer: for (const c1 of cells) {
      for (const c2 of cells) {
        if (c1 === c2) continue;
        // c1's − terminal joined straight to c2's + terminal by one short wire, with nothing else there.
        const link = [...g.edges.values()].filter(
          (e) =>
            !s.consumed.has(e.id) &&
            ((e.a === c1.nodes[1] && e.b === c2.nodes[0]) || (e.b === c1.nodes[1] && e.a === c2.nodes[0])),
        );
        if (link.length !== 1) continue;
        const l = link[0]!;
        if (
          g.degree(c1.nodes[1]) !== 1 + countOwn(s, c1.nodes[1]) ||
          g.degree(c2.nodes[0]) !== 1 + countOwn(s, c2.nodes[0])
        )
          continue;
        if (g.length(l) > 1.5 * Math.max(c1.size, c2.size)) continue;
        if (lineAngle(sub(c1.terminals[1], c1.terminals[0]), sub(c2.terminals[1], c2.terminals[0])) > 0.4) continue;
        s.consumed.add(l.id);
        s.parts.splice(s.parts.indexOf(c2), 1);
        c1.nodes = [c1.nodes[0], c2.nodes[1]];
        c1.terminals = [c1.terminals[0], c2.terminals[1]];
        c1.cells = (c1.cells ?? 1) + (c2.cells ?? 1);
        c1.strokes = [...c1.strokes, l.pts, ...c2.strokes];
        c1.center = mid(c1.terminals[0], c1.terminals[1]);
        c1.size = Math.max(c1.size, dist(c1.terminals[0], c1.terminals[1]));
        merged = true;
        break outer;
      }
    }
    if (!merged) return;
  }
}

/** Number of a node's edges that belong to parts (consumed). */
function countOwn(s: State, n: number): number {
  return s.g.edgesAt(n).filter((e) => s.consumed.has(e.id)).length;
}
