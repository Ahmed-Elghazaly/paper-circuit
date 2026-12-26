/**
 * One recognised drawing being simulated: the recognition, the user's
 * corrections, the circuit built from both, and the solver running it.
 */

import { diagnose, type Warning } from '../circuit/diagnose';
import { Simulator } from '../circuit/solver';
import type { Circuit, Solution } from '../circuit/types';
import { dist, type Point } from '../vision/geometry';
import {
  buildLayout,
  defaultSettings,
  emptyEdits,
  type Edits,
  type Layout,
  type PartSettings,
} from '../vision/netlist';
import type { FoundPart, PartKind, Recognition } from '../vision/recognize';

export interface SampleSymbol {
  kind: string;
  a: Point;
  b: Point;
  settings: Partial<PartSettings>;
}

export class Session {
  readonly edits: Edits = emptyEdits();
  layout!: Layout;
  solution!: Solution;
  warnings: Warning[] = [];
  private sim!: Simulator;
  /** Whether the circuit has parts that change with time (capacitors). */
  dynamic = false;
  private wireCounter = 0;

  constructor(readonly recognition: Recognition) {
    this.rebuild(true);
  }

  get circuit(): Circuit {
    return this.layout.circuit;
  }

  settings(id: string): PartSettings {
    const p = this.part(id);
    return this.edits.settings.get(id) ?? defaultSettings(p, this.recognition.parts);
  }

  part(id: string): FoundPart {
    const p = this.recognition.parts.find((q) => q.id === id);
    if (!p) throw new Error(`no part ${id}`);
    return p;
  }

  /** Applies the values a bundled sample was drawn with, matching parts by position. */
  applySample(symbols: SampleSymbol[], toWorking: (p: Point) => Point): void {
    const free = new Set(this.recognition.parts);
    for (const sym of symbols) {
      const a = toWorking(sym.a);
      const b = toWorking(sym.b);
      const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      let best: FoundPart | null = null;
      for (const p of free) if (!best || dist(p.center, c) < dist(best.center, c)) best = p;
      if (!best || dist(best.center, c) > dist(a, b)) continue;
      free.delete(best);
      const base = this.settings(best.id);
      this.edits.settings.set(best.id, { ...base, ...sym.settings, kind: base.kind, flipped: base.flipped });
    }
    this.rebuild(true);
  }

  update(id: string, patch: Partial<PartSettings>): void {
    this.edits.settings.set(id, { ...this.settings(id), ...patch });
    this.rebuild(false);
  }

  changeKind(id: string, kind: PartKind): void {
    const p = this.part(id);
    const fresh = defaultSettings({ ...p, kind }, this.recognition.parts);
    this.edits.settings.set(id, { ...fresh, flipped: this.settings(id).flipped });
    this.rebuild(false);
  }

  toggleSwitch(id: string): void {
    const s = this.settings(id);
    if (s.kind === 'switch') this.update(id, { closed: !s.closed });
  }

  removeWire(id: string): void {
    this.edits.removedWires.add(id);
    this.edits.addedWires = this.edits.addedWires.filter((w) => w.id !== id);
    this.rebuild(false);
  }

  addWire(a: number, b: number): void {
    if (a === b) return;
    const pa = this.recognition.nodes.get(a)!.p;
    const pb = this.recognition.nodes.get(b)!.p;
    this.edits.addedWires.push({ id: `user${++this.wireCounter}`, a, b, pts: [pa, pb] });
    this.rebuild(false);
  }

  toggleCrossing(node: number): void {
    if (this.edits.joinedCrossings.has(node)) this.edits.joinedCrossings.delete(node);
    else this.edits.joinedCrossings.add(node);
    this.rebuild(false);
  }

  /** Rebuilds the circuit after an edit, keeping capacitor charge where the part survives. */
  rebuild(fresh: boolean): void {
    this.layout = buildLayout(this.recognition, this.edits);
    this.dynamic = this.layout.circuit.parts.some((p) => p.kind === 'capacitor');
    // The constructor builds fresh, so the simulator exists for every later edit.
    if (fresh) this.sim = new Simulator(this.layout.circuit);
    else this.sim.setCircuit(this.layout.circuit);
    // Capacitors start charged to their steady state, as if the circuit had been on a while.
    if (fresh && this.dynamic) {
      const dc = this.sim.solveDC();
      for (const p of this.layout.circuit.parts)
        if (p.kind === 'capacitor') this.sim.setCapacitorVoltage(p.id, dc.parts.get(p.id)!.voltage);
    }
    this.solution = this.dynamic ? this.sim.step(1e-4) : this.sim.solveDC();
    this.warnings = diagnose(this.layout.circuit, this.solution);
  }

  /** Advances simulated time (only matters with capacitors). Returns whether anything changed. */
  advance(seconds: number): boolean {
    if (!this.dynamic || seconds <= 0) return false;
    const steps = Math.max(1, Math.ceil(seconds / 5e-4));
    this.solution = this.sim.step(seconds, Math.min(steps, 400));
    this.warnings = diagnose(this.layout.circuit, this.solution);
    return true;
  }

  get time(): number {
    return this.sim.time;
  }
}
