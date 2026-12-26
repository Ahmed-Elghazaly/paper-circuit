/**
 * Scores a recognition against ground truth: which symbols were found, with
 * the right type and the right way round, and whether every terminal ended
 * up on the right net.
 */

import { UnionFind } from '../circuit/topology';
import { dist, mid, type Point } from '../vision/geometry';
import { buildLayout } from '../vision/netlist';
import type { FoundPart, Recognition } from '../vision/recognize';
import type { Schematic, SymbolKind } from './schematic';

export interface PartScore {
  kind: SymbolKind;
  found: boolean;
  /** Found with the right type. */
  typeRight: boolean;
  /** For cells, diodes and LEDs: found the right way round. */
  polarityRight: boolean;
  detectedKind?: string;
}

export interface Score {
  parts: PartScore[];
  /** Detected parts that match nothing in the drawing. */
  extra: FoundPart[];
  /** All terminals on the right nets (only meaningful when every part was found). */
  netsRight: boolean;
  /** The whole circuit recognised exactly: every part, type, polarity and connection, nothing extra. */
  exact: boolean;
}

const polarised = new Set<SymbolKind>(['cell', 'led', 'diode']);

export function score(r: Recognition, s: Schematic, toImage: (p: Point) => Point): Score {
  const parts: PartScore[] = [];
  const used = new Set<FoundPart>();
  const matchOf = new Map<string, FoundPart>();
  for (const sym of s.symbols) {
    const a = toImage(sym.a);
    const b = toImage(sym.b);
    const c = mid(a, b);
    const L = dist(a, b);
    let best: FoundPart | null = null;
    for (const p of r.parts) {
      if (used.has(p)) continue;
      const d = dist(p.center, c);
      if (d < 0.6 * L && (!best || d < dist(best.center, c))) best = p;
    }
    const ps: PartScore = { kind: sym.kind, found: !!best, typeRight: false, polarityRight: false };
    if (best) {
      used.add(best);
      matchOf.set(sym.id, best);
      ps.detectedKind = best.kind;
      // A battery of several cells counts as a cell.
      ps.typeRight = best.kind === sym.kind;
      const forward =
        dist(best.terminals[0], a) + dist(best.terminals[1], b) <
        dist(best.terminals[0], b) + dist(best.terminals[1], a);
      ps.polarityRight = !polarised.has(sym.kind) || forward;
    }
    parts.push(ps);
  }
  const extra = r.parts.filter((p) => !used.has(p));
  let netsRight = false;
  if (parts.every((p) => p.found)) {
    const layout = buildLayout(r);
    const uf = new UnionFind(layout.circuit.pointCount);
    for (const w of layout.circuit.wires) uf.union(w.a, w.b);
    const netOf = (sid: string, t: 'a' | 'b'): number => {
      const part = matchOf.get(sid)!;
      const pts = layout.partPoints.get(part.id)!;
      const sym = s.symbols.find((y) => y.id === sid)!;
      // Use the detected terminal nearest the true one, so a reversed cell is judged on polarity only.
      const target = toImage(t === 'a' ? sym.a : sym.b);
      const k = dist(part.terminals[0], target) <= dist(part.terminals[1], target) ? 0 : 1;
      return uf.find(pts[k]);
    };
    const keys = s.symbols.flatMap((y) => [`${y.id}:a`, `${y.id}:b`]);
    netsRight = true;
    for (let i = 0; i < keys.length && netsRight; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        const [si, ti] = keys[i]!.split(':') as [string, 'a' | 'b'];
        const [sj, tj] = keys[j]!.split(':') as [string, 'a' | 'b'];
        const truth = s.terminalNet.get(keys[i]!) === s.terminalNet.get(keys[j]!);
        const seen = netOf(si, ti) === netOf(sj, tj);
        if (truth !== seen) {
          netsRight = false;
          break;
        }
      }
    }
  }
  const exact = netsRight && extra.length === 0 && parts.every((p) => p.typeRight && p.polarityRight);
  return { parts, extra, netsRight, exact };
}
