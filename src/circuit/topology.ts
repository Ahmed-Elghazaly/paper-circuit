/**
 * Graph bookkeeping for the solver: which points ideal wires join into one
 * net, which nets belong to one connected part of the circuit, and how current
 * shares itself among the wires of a net.
 */

import { Matrix, solve } from './linalg';
import type { Circuit, Part } from './types';

export class UnionFind {
  private readonly parent: Int32Array;
  constructor(n: number) {
    this.parent = new Int32Array(n);
    for (let i = 0; i < n; i++) this.parent[i] = i;
  }
  find(x: number): number {
    let r = x;
    while (this.parent[r] !== r) r = this.parent[r]!;
    while (this.parent[x] !== r) {
      const next = this.parent[x]!;
      this.parent[x] = r;
      x = next;
    }
    return r;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
}

/** An ideal connection: a wire, or a closed switch. */
export interface IdealEdge {
  id: string;
  a: number;
  b: number;
  length: number;
}

export function idealEdges(circuit: Circuit): IdealEdge[] {
  const edges: IdealEdge[] = circuit.wires.map((w) => ({ id: w.id, a: w.a, b: w.b, length: w.length }));
  for (const p of circuit.parts) {
    if (p.kind === 'switch' && p.closed) edges.push({ id: p.id, a: p.a, b: p.b, length: 1 });
  }
  return edges;
}

/** Whether a part connects its two nets electrically (an open switch does not). */
export function conducts(p: Part): boolean {
  return !(p.kind === 'switch' && !p.closed);
}

export interface Nets {
  /** Net of each point, numbered 0 … count − 1 in order of first point. */
  pointNet: Int32Array;
  count: number;
}

export function findNets(circuit: Circuit, edges: IdealEdge[] = idealEdges(circuit)): Nets {
  const uf = new UnionFind(circuit.pointCount);
  for (const e of edges) uf.union(e.a, e.b);
  const pointNet = new Int32Array(circuit.pointCount);
  const ids = new Map<number, number>();
  for (let p = 0; p < circuit.pointCount; p++) {
    const r = uf.find(p);
    let id = ids.get(r);
    if (id === undefined) {
      id = ids.size;
      ids.set(r, id);
    }
    pointNet[p] = id;
  }
  return { pointNet, count: ids.size };
}

/**
 * Shares the current entering and leaving a net among its wires.
 *
 * Ideal wires fix every point of a net at one voltage, which leaves the
 * current in a loop of wires undetermined. Real wires have a little
 * resistance in proportion to their length, and current then takes the
 * pattern of least dissipation (Thomson's principle). So each wire gets
 * conductance 1/length and the potentials of that resistor network give the
 * currents. In a net with no loops the result is simply Kirchhoff's current
 * law and does not depend on the lengths.
 *
 * `injection[p]` is the current flowing into point p from parts. Returns the
 * current along each edge from its `a` end to its `b` end.
 */
export function distributeWireCurrents(
  pointCount: number,
  edges: IdealEdge[],
  injection: Float64Array,
): Map<string, number> {
  const result = new Map<string, number>();
  if (edges.length === 0) return result;
  const uf = new UnionFind(pointCount);
  for (const e of edges) uf.union(e.a, e.b);
  const groups = new Map<number, number[]>();
  for (const e of edges) {
    for (const p of [e.a, e.b]) {
      const r = uf.find(p);
      let g = groups.get(r);
      if (!g) {
        g = [];
        groups.set(r, g);
      }
      if (!g.includes(p)) g.push(p);
    }
  }
  for (const points of groups.values()) {
    const local = new Map<number, number>();
    points.forEach((p, i) => local.set(p, i));
    const n = points.length;
    // Fix the first point's potential at 0 and solve for the rest.
    const m = new Matrix(n - 1);
    const rhs = new Float64Array(n - 1);
    const mine = edges.filter((e) => local.has(e.a));
    for (const e of mine) {
      if (e.a === e.b) continue;
      const c = 1 / Math.max(e.length, 1e-9);
      const i = local.get(e.a)! - 1;
      const j = local.get(e.b)! - 1;
      m.add(i, i, c);
      m.add(j, j, c);
      m.add(i, j, -c);
      m.add(j, i, -c);
    }
    for (let k = 1; k < n; k++) rhs[k - 1] = injection[points[k]!]!;
    const phi = n > 1 ? solve(m, rhs) : new Float64Array(0);
    const pot = (p: number): number => {
      const i = local.get(p)!;
      return i === 0 || !phi ? 0 : phi[i - 1]!;
    };
    for (const e of mine) {
      result.set(e.id, e.a === e.b ? 0 : (pot(e.a) - pot(e.b)) / Math.max(e.length, 1e-9));
    }
  }
  return result;
}

/**
 * Finds, for every point, a path of ideal edges to `target`, or null when
 * there is none. Used to show the wires a short circuit runs along.
 */
export function idealPath(pointCount: number, edges: IdealEdge[], from: number, to: number): IdealEdge[] | null {
  const adj: IdealEdge[][] = Array.from({ length: pointCount }, () => []);
  for (const e of edges) {
    adj[e.a]!.push(e);
    adj[e.b]!.push(e);
  }
  const via = new Map<number, IdealEdge | null>([[from, null]]);
  const queue = [from];
  while (queue.length) {
    const p = queue.shift()!;
    if (p === to) break;
    for (const e of adj[p]!) {
      const q = e.a === p ? e.b : e.a;
      if (!via.has(q)) {
        via.set(q, e);
        queue.push(q);
      }
    }
  }
  if (!via.has(to)) return null;
  const path: IdealEdge[] = [];
  let p = to;
  while (p !== from) {
    const e = via.get(p)!;
    path.push(e);
    p = e.a === p ? e.b : e.a;
  }
  return path.reverse();
}
