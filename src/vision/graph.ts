/**
 * The skeleton as a graph: nodes at line ends and junctions, edges along the
 * pixel paths between them, and the faces (enclosed regions) of the drawing
 * seen as a plane graph.
 */

import { add, polygonArea, polylineLength, pointAlong, pt, scale, sub, unit, type Point } from './geometry';
import type { Mask } from './raster';
import { RING, crossingNumber, neighbourCount } from './skeleton';

export interface GNode {
  id: number;
  p: Point;
  /** Skeleton pixels that make up this node (empty for nodes made later). */
  pixels: number[];
  /** True when a filled dot was drawn here (a deliberate junction). */
  dot: boolean;
}

export interface GEdge {
  id: number;
  a: number;
  b: number;
  /** Polyline from node a to node b. */
  pts: Point[];
}

export class Graph {
  readonly nodes = new Map<number, GNode>();
  readonly edges = new Map<number, GEdge>();
  private nextNode = 0;
  private nextEdge = 0;

  addNode(p: Point, pixels: number[] = []): GNode {
    const n: GNode = { id: this.nextNode++, p, pixels, dot: false };
    this.nodes.set(n.id, n);
    return n;
  }

  addEdge(a: number, b: number, pts: Point[]): GEdge {
    const e: GEdge = { id: this.nextEdge++, a, b, pts };
    this.edges.set(e.id, e);
    return e;
  }

  /** Edges at a node (a self-loop appears once). */
  edgesAt(n: number): GEdge[] {
    const out: GEdge[] = [];
    for (const e of this.edges.values()) if (e.a === n || e.b === n) out.push(e);
    return out;
  }

  degree(n: number): number {
    let d = 0;
    for (const e of this.edges.values()) {
      if (e.a === n) d++;
      if (e.b === n) d++;
    }
    return d;
  }

  other(e: GEdge, n: number): number {
    return e.a === n ? e.b : e.a;
  }

  /** The edge's polyline starting at node n. */
  from(e: GEdge, n: number): Point[] {
    return e.a === n ? e.pts : [...e.pts].reverse();
  }

  /** Direction in which an edge leaves a node, judged over `reach` pixels. */
  direction(e: GEdge, n: number, reach: number): Point {
    const line = this.from(e, n);
    const l = polylineLength(line);
    const q = pointAlong(line, Math.min(reach, l));
    return unit(sub(q, line[0]!));
  }

  length(e: GEdge): number {
    return polylineLength(e.pts);
  }

  removeEdge(id: number): void {
    this.edges.delete(id);
  }

  removeNode(id: number): void {
    this.nodes.delete(id);
  }

  /** Merges node b into node a: b's edges move to a, and a moves to the pair's average position. */
  mergeNodes(a: number, b: number): void {
    if (a === b) return;
    const na = this.nodes.get(a)!;
    const nb = this.nodes.get(b)!;
    const wa = Math.max(1, na.pixels.length);
    const wb = Math.max(1, nb.pixels.length);
    na.p = scale(add(scale(na.p, wa), scale(nb.p, wb)), 1 / (wa + wb));
    na.pixels = na.pixels.concat(nb.pixels);
    na.dot = na.dot || nb.dot;
    for (const e of this.edges.values()) {
      if (e.a === b) e.a = a;
      if (e.b === b) e.b = a;
    }
    this.nodes.delete(b);
    for (const e of this.edges.values()) {
      if (e.a === a) e.pts[0] = na.p;
      if (e.b === a) e.pts[e.pts.length - 1] = na.p;
    }
  }

  /** Joins the two edges at a degree-2 node into one and removes the node. */
  dissolve(n: number): boolean {
    const es = this.edgesAt(n);
    if (es.length !== 2 || this.degree(n) !== 2) return false;
    const [e1, e2] = es as [GEdge, GEdge];
    const p1 = this.from(e1, n).reverse(); // ends at n
    const p2 = this.from(e2, n); // starts at n
    const a = this.other(e1, n);
    const b = this.other(e2, n);
    this.removeEdge(e1.id);
    this.removeEdge(e2.id);
    this.addEdge(a, b, p1.concat(p2.slice(1)));
    this.nodes.delete(n);
    return true;
  }

  /** Splits an edge at index `at` of its polyline, returning the new node. */
  split(e: GEdge, at: number): GNode {
    const n = this.addNode(e.pts[at]!);
    const first = e.pts.slice(0, at + 1);
    const second = e.pts.slice(at);
    this.removeEdge(e.id);
    this.addEdge(e.a, n.id, first);
    this.addEdge(n.id, e.b, second);
    return n;
  }

  clone(): Graph {
    const g = new Graph();
    for (const n of this.nodes.values()) g.nodes.set(n.id, { ...n, p: { ...n.p }, pixels: [...n.pixels] });
    for (const e of this.edges.values()) g.edges.set(e.id, { ...e, pts: e.pts.map((q) => ({ ...q })) });
    g.nextNode = this.nextNode;
    g.nextEdge = this.nextEdge;
    return g;
  }
}

const center = (i: number, W: number): Point => pt((i % W) + 0.5, Math.floor(i / W) + 0.5);

/** Builds the graph of a one-pixel-wide skeleton. */
export function skeletonGraph(skel: Mask): Graph {
  const { width: W, height: H, data } = skel;
  const g = new Graph();
  const nodeOf = new Int32Array(W * H).fill(-1);
  const kind = new Uint8Array(W * H); // 0 none, 1 line, 2 end, 3 junction
  for (let y = 1; y < H - 1; y++)
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (!data[i]) continue;
      const nb = neighbourCount(data, W, i);
      if (nb === 0) continue;
      const cn = crossingNumber(data, W, i);
      // A crossing can thin to a 2×2 block of pixels none of which has three branches.
      const block =
        (data[i + 1]! && data[i + W]! && data[i + W + 1]!) ||
        (data[i - 1]! && data[i + W]! && data[i + W - 1]!) ||
        (data[i + 1]! && data[i - W]! && data[i - W + 1]!) ||
        (data[i - 1]! && data[i - W]! && data[i - W - 1]!);
      kind[i] = cn >= 3 || (block && nb >= 3) ? 3 : cn === 1 || nb === 1 ? 2 : 1;
    }
  // Junction pixels that touch form one node.
  for (let i = 0; i < W * H; i++) {
    if (kind[i] !== 3 || nodeOf[i]! >= 0) continue;
    const pixels: number[] = [];
    const stack = [i];
    nodeOf[i] = -2;
    while (stack.length) {
      const p = stack.pop()!;
      pixels.push(p);
      for (const [dx, dy] of RING) {
        const q = p + dy * W + dx;
        if (kind[q] === 3 && nodeOf[q] === -1) {
          nodeOf[q] = -2;
          stack.push(q);
        }
      }
    }
    let sx = 0;
    let sy = 0;
    for (const p of pixels) {
      const c = center(p, W);
      sx += c.x;
      sy += c.y;
    }
    const n = g.addNode(pt(sx / pixels.length, sy / pixels.length), pixels);
    for (const p of pixels) nodeOf[p] = n.id;
  }
  for (let i = 0; i < W * H; i++) {
    if (kind[i] === 2) nodeOf[i] = g.addNode(center(i, W), [i]).id;
  }
  const visited = new Uint8Array(W * H);
  const direct = new Set<string>();
  const trace = (startNode: number, startPixel: number, first: number): void => {
    const path = [startPixel, first];
    visited[first] = 1;
    let prev = startPixel;
    let cur = first;
    for (;;) {
      let nextNode = -1;
      let nextNodePixel = -1;
      let next = -1;
      let nextIsDiagonal = true;
      for (const [dx, dy] of RING) {
        const q = cur + dy * W + dx;
        if (q === prev || !kind[q]) continue;
        const nq = nodeOf[q]!;
        if (nq >= 0) {
          // Do not step straight back into the node we left.
          if (nq === startNode && path.length < 4) continue;
          nextNode = nq;
          nextNodePixel = q;
          break;
        }
        if (visited[q]) continue;
        const diagonal = dx !== 0 && dy !== 0;
        if (next < 0 || (nextIsDiagonal && !diagonal)) {
          next = q;
          nextIsDiagonal = diagonal;
        }
      }
      if (nextNode >= 0) {
        path.push(nextNodePixel);
        const pts = path.map((p) => center(p, W));
        pts[0] = g.nodes.get(startNode)!.p;
        pts[pts.length - 1] = g.nodes.get(nextNode)!.p;
        g.addEdge(startNode, nextNode, pts);
        return;
      }
      if (next < 0) {
        // A dead end the end-point test missed: end the edge at a new node.
        const n = g.addNode(center(cur, W), [cur]);
        nodeOf[cur] = n.id;
        const pts = path.map((p) => center(p, W));
        pts[0] = g.nodes.get(startNode)!.p;
        g.addEdge(startNode, n.id, pts);
        return;
      }
      visited[next] = 1;
      path.push(next);
      prev = cur;
      cur = next;
    }
  };
  for (const n of [...g.nodes.values()]) {
    for (const p of n.pixels) {
      for (const [dx, dy] of RING) {
        const q = p + dy * W + dx;
        if (!kind[q]) continue;
        const nq = nodeOf[q]!;
        if (nq === n.id) continue;
        if (nq >= 0) {
          const key = `${Math.min(n.id, nq)}-${Math.max(n.id, nq)}`;
          if (!direct.has(key)) {
            direct.add(key);
            g.addEdge(n.id, nq, [n.p, g.nodes.get(nq)!.p]);
          }
          continue;
        }
        if (!visited[q]) trace(n.id, p, q);
      }
    }
  }
  // Closed loops with no junction or end: break each at one pixel.
  for (let i = 0; i < W * H; i++) {
    if (kind[i] !== 1 || visited[i] || nodeOf[i]! >= 0) continue;
    const n = g.addNode(center(i, W), [i]);
    nodeOf[i] = n.id;
    visited[i] = 1;
    for (const [dx, dy] of RING) {
      const q = i + dy * W + dx;
      if (kind[q] === 1 && !visited[q]) {
        trace(n.id, i, q);
        break;
      }
    }
  }
  return g;
}

/** A bounded face of the plane graph. */
export interface Face {
  /** Half-edges around the face: edge id and the node it leaves. */
  half: { edge: number; from: number }[];
  polygon: Point[];
  area: number;
}

/**
 * The faces of the drawing, from the angular order of edges round every node.
 * Returns the bounded faces only (the outer face of each connected piece is
 * dropped).
 */
export function faces(g: Graph, reach: number): Face[] {
  interface Half {
    edge: GEdge;
    from: number;
    to: number;
    angle: number;
    /** Runs against the edge's own direction (needed to tell a self-loop's two halves apart). */
    reversed: boolean;
  }
  const out = new Map<number, Half[]>();
  const halves: Half[] = [];
  for (const e of g.edges.values()) {
    const fwd: Half = { edge: e, from: e.a, to: e.b, angle: 0, reversed: false };
    const back: Half = { edge: e, from: e.b, to: e.a, angle: 0, reversed: true };
    const d1 = g.direction(e, e.a, reach);
    // For a self-loop the two ends leave the node in different directions.
    const d2 =
      e.a === e.b
        ? unit(sub(e.pts[e.pts.length - 2] ?? e.pts[0]!, e.pts[e.pts.length - 1]!))
        : g.direction(e, e.b, reach);
    fwd.angle = Math.atan2(d1.y, d1.x);
    back.angle = Math.atan2(d2.y, d2.x);
    for (const h of [fwd, back]) {
      halves.push(h);
      if (!out.has(h.from)) out.set(h.from, []);
      out.get(h.from)!.push(h);
    }
  }
  for (const list of out.values()) list.sort((p, q) => p.angle - q.angle);
  const twin = new Map<Half, Half>();
  for (let i = 0; i < halves.length; i += 2) {
    twin.set(halves[i]!, halves[i + 1]!);
    twin.set(halves[i + 1]!, halves[i]!);
  }
  const used = new Set<Half>();
  const result: Face[] = [];
  const pieces = new Map<number, Face[]>();
  // Connected pieces, so the outer face of each can be found.
  const piece = new Map<number, number>();
  for (const n of g.nodes.keys()) {
    if (piece.has(n)) continue;
    const stack = [n];
    piece.set(n, n);
    while (stack.length) {
      const m = stack.pop()!;
      for (const h of out.get(m) ?? []) {
        if (!piece.has(h.to)) {
          piece.set(h.to, n);
          stack.push(h.to);
        }
      }
    }
  }
  for (const start of halves) {
    if (used.has(start)) continue;
    const face: Face = { half: [], polygon: [], area: 0 };
    let h = start;
    let guard = 0;
    do {
      used.add(h);
      face.half.push({ edge: h.edge.id, from: h.from });
      const line = h.reversed ? [...h.edge.pts].reverse() : h.edge.pts;
      face.polygon.push(...line.slice(0, -1));
      // Next: at h.to, the outgoing half-edge just before h's twin in angular order.
      const list = out.get(h.to)!;
      const k = list.indexOf(twin.get(h)!);
      h = list[(k - 1 + list.length) % list.length]!;
    } while (h !== start && ++guard < 100000);
    face.area = polygonArea(face.polygon);
    const p = piece.get(start.from)!;
    if (!pieces.has(p)) pieces.set(p, []);
    pieces.get(p)!.push(face);
  }
  for (const list of pieces.values()) {
    // The outer face is the one with the opposite sign and the largest magnitude.
    let outer = list[0]!;
    for (const f of list) if (f.area < outer.area) outer = f;
    for (const f of list) if (f !== outer && f.area > 0) result.push(f);
  }
  return result;
}
