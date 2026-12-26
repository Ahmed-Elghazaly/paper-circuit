/**
 * Circuit solver: modified nodal analysis with Newton's method.
 *
 * Unknowns are the voltage of every net (one net in each connected part of the
 * circuit is the 0 V reference), the internal node of every diode or LED (the
 * point between its series resistance and its junction), and the current of
 * every cell. Each Newton iteration linearises the diodes and lamps about the
 * last guess, stamps every part into one matrix, and solves it.
 *
 * The method is the one SPICE uses, including its safeguards: junction voltage
 * limiting (pnjlim), a tiny conductance GMIN across junctions and to the
 * reference so that no node is ever left floating, and source stepping when
 * plain Newton does not converge. Capacitors use the trapezoidal rule, with a
 * backward-Euler step after any change of topology.
 */

import { Matrix, solve } from './linalg';
import { DIODE_1N4148, GMIN, THERMAL_VOLTAGE, lampCurrent, ledModel, type JunctionModel } from './models';
import { UnionFind, conducts, distributeWireCurrents, findNets, idealEdges, type IdealEdge } from './topology';
import type { Circuit, Part, PartResult, Solution } from './types';

const MAX_ITERATIONS = 200;
const RELTOL = 1e-9;
const VNTOL = 1e-12;
const ABSTOL = 1e-15;

interface Junction {
  part: Part;
  model: JunctionModel;
  nvt: number;
  vcrit: number;
  /** Unknown index of the anode side of the junction (the internal node). */
  anode: number;
  /** Unknown index of the cathode. */
  cathode: number;
  /** Unknown index of the anode terminal. */
  terminal: number;
  /** Last (limited) junction voltage. */
  vj: number;
}

interface Capacitor {
  id: string;
  c: number;
  a: number;
  b: number;
}

/** Saved state of a capacitor between time steps. */
export interface CapacitorState {
  v: number;
  i: number;
}

/** SPICE's pnjlim: keeps an exponential junction from jumping so far that exp() overflows. */
export function pnjlim(vnew: number, vold: number, vt: number, vcrit: number): { v: number; limited: boolean } {
  if (vnew > vcrit && Math.abs(vnew - vold) > 2 * vt) {
    if (vold > 0) {
      const arg = 1 + (vnew - vold) / vt;
      return { v: arg > 0 ? vold + vt * Math.log(arg) : vcrit, limited: true };
    }
    return { v: vt * Math.log(vnew / vt), limited: true };
  }
  return { v: vnew, limited: false };
}

/** Junction current and conductance, with GMIN in parallel as SPICE adds it. */
export function junction(vj: number, is: number, nvt: number): { i: number; g: number } {
  // exp() is continued linearly past an argument of 80 (about 1e35), which
  // limiting keeps the iteration from reaching in practice.
  const x = vj / nvt;
  if (x > 80) {
    const e = Math.exp(80);
    return { i: is * (e * (1 + x - 80) - 1) + GMIN * vj, g: (is * e) / nvt + GMIN };
  }
  const e = Math.exp(x);
  return { i: is * (e - 1) + GMIN * vj, g: (is * e) / nvt + GMIN };
}

function junctionModel(p: Part): JunctionModel | null {
  if (p.kind === 'led') return ledModel(p.colour);
  if (p.kind === 'diode') return DIODE_1N4148;
  return null;
}

/** The circuit's structure, fixed for as long as its topology (switch positions) does not change. */
class Structure {
  readonly edges: IdealEdge[];
  readonly pointNet: Int32Array;
  readonly netCount: number;
  /** Unknown index of each net, or −1 for a reference net. */
  readonly netIndex: Int32Array;
  /** Group (connected part of the circuit) of each net. */
  readonly netGroup: Int32Array;
  readonly size: number;
  /** Unknowns below this index are voltages; the rest are cell currents. */
  readonly voltageCount: number;
  readonly junctions: Junction[] = [];
  readonly cellIndex = new Map<string, number>();
  readonly capacitors: Capacitor[] = [];

  constructor(readonly circuit: Circuit) {
    this.edges = idealEdges(circuit);
    const nets = findNets(circuit, this.edges);
    this.pointNet = nets.pointNet;
    this.netCount = nets.count;
    const groups = new UnionFind(nets.count);
    for (const p of circuit.parts) {
      if (conducts(p)) groups.union(this.pointNet[p.a]!, this.pointNet[p.b]!);
    }
    this.netGroup = new Int32Array(nets.count);
    this.netIndex = new Int32Array(nets.count);
    let size = 0;
    for (let n = 0; n < nets.count; n++) {
      const g = groups.find(n);
      this.netGroup[n] = g;
      // The lowest-numbered net of each group is its reference.
      this.netIndex[n] = g === n ? -1 : size++;
    }
    for (const p of circuit.parts) {
      const model = junctionModel(p);
      if (!model) continue;
      const nvt = model.n * THERMAL_VOLTAGE;
      const terminal = this.node(p.a);
      const anode = model.rs > 0 ? size++ : terminal;
      this.junctions.push({
        part: p,
        model,
        nvt,
        vcrit: nvt * Math.log(nvt / (Math.SQRT2 * model.is)),
        anode,
        cathode: this.node(p.b),
        terminal,
        vj: 0,
      });
    }
    this.voltageCount = size;
    for (const p of circuit.parts) {
      if (p.kind === 'cell') this.cellIndex.set(p.id, size++);
      if (p.kind === 'capacitor')
        this.capacitors.push({ id: p.id, c: p.capacitance, a: this.node(p.a), b: this.node(p.b) });
    }
    this.size = size;
  }

  /** Unknown index of a point's net, or −1 if it is a reference. */
  node(point: number): number {
    return this.netIndex[this.pointNet[point]!]!;
  }
}

function v(x: Float64Array, i: number): number {
  return i < 0 ? 0 : x[i]!;
}

function stampConductance(m: Matrix, a: number, b: number, g: number): void {
  m.add(a, a, g);
  m.add(b, b, g);
  m.add(a, b, -g);
  m.add(b, a, -g);
}

/** Adds a current source pushing `i` amps out of `a` (through the source) into `b`. */
function stampCurrent(rhs: Float64Array, a: number, b: number, i: number): void {
  if (a >= 0) rhs[a]! -= i;
  if (b >= 0) rhs[b]! += i;
}

export interface SolveOptions {
  /** Time step for capacitors; omit for a DC operating point (capacitors open). */
  dt?: number;
  /** Use backward Euler instead of the trapezoidal rule for this step. */
  backwardEuler?: boolean;
}

export class Simulator {
  private structure: Structure;
  private x: Float64Array;
  private readonly capState = new Map<string, CapacitorState>();
  private needsEulerStep = true;
  time = 0;

  constructor(private circuit: Circuit) {
    this.structure = new Structure(circuit);
    this.x = new Float64Array(this.structure.size);
  }

  /** Replaces the circuit (for example after a switch moves), keeping capacitor charge and the last solution as a guess. */
  setCircuit(circuit: Circuit): void {
    this.circuit = circuit;
    this.structure = new Structure(circuit);
    this.x = new Float64Array(this.structure.size);
    this.needsEulerStep = true;
  }

  capacitorVoltage(id: string): number {
    return this.capState.get(id)?.v ?? 0;
  }

  setCapacitorVoltage(id: string, voltage: number): void {
    this.capState.set(id, { v: voltage, i: 0 });
    this.needsEulerStep = true;
  }

  /** DC operating point: capacitors are open circuits. */
  solveDC(): Solution {
    return this.solve({});
  }

  /** Advances time by `dt` seconds in `steps` equal steps and returns the final solution. */
  step(dt: number, steps = 1): Solution {
    let last: Solution | null = null;
    let iterations = 0;
    const h = dt / steps;
    for (let k = 0; k < steps; k++) {
      const backwardEuler = this.needsEulerStep;
      last = this.solve({ dt: h, backwardEuler });
      iterations += last.iterations;
      if (!last.converged) {
        // Retry the step with ten smaller backward-Euler steps.
        const saved = new Map(this.capState);
        let ok = true;
        for (let j = 0; j < 10 && ok; j++) {
          last = this.solve({ dt: h / 10, backwardEuler: true });
          iterations += last.iterations;
          ok = last.converged;
          if (ok) this.commitCapacitors(h / 10, true);
        }
        if (!ok) {
          this.capState.clear();
          for (const [id, s] of saved) this.capState.set(id, s);
          break;
        }
        this.needsEulerStep = false;
        this.time += h;
        continue;
      }
      this.commitCapacitors(h, backwardEuler);
      this.needsEulerStep = false;
      this.time += h;
    }
    const result = last ?? this.solveDC();
    return { ...result, time: this.time, iterations };
  }

  private companion(c: Capacitor, dt: number, backwardEuler: boolean): { g: number; ieq: number } {
    const s = this.capState.get(c.id) ?? { v: 0, i: 0 };
    if (backwardEuler) {
      const g = c.c / dt;
      return { g, ieq: g * s.v };
    }
    const g = (2 * c.c) / dt;
    return { g, ieq: g * s.v + s.i };
  }

  private commitCapacitors(dt: number, backwardEuler: boolean): void {
    for (const c of this.structure.capacitors) {
      const { g, ieq } = this.companion(c, dt, backwardEuler);
      const vNew = v(this.x, c.a) - v(this.x, c.b);
      this.capState.set(c.id, { v: vNew, i: g * vNew - ieq });
    }
  }

  private assemble(m: Matrix, rhs: Float64Array, x: Float64Array, opts: SolveOptions, sourceScale: number): void {
    const s = this.structure;
    m.clear();
    rhs.fill(0);
    for (let n = 0; n < s.netCount; n++) {
      const i = s.netIndex[n]!;
      if (i >= 0) m.add(i, i, GMIN);
    }
    for (const p of this.circuit.parts) {
      const a = s.node(p.a);
      const b = s.node(p.b);
      switch (p.kind) {
        case 'resistor':
          stampConductance(m, a, b, 1 / p.resistance);
          break;
        case 'lamp': {
          const vab = v(x, a) - v(x, b);
          const { i, g } = lampCurrent(vab, p.ratedVoltage, p.ratedCurrent);
          stampConductance(m, a, b, g);
          stampCurrent(rhs, a, b, i - g * vab);
          break;
        }
        case 'cell': {
          const k = s.cellIndex.get(p.id)!;
          // Branch equation: V(a) − V(b) − r·i = emf, with i flowing a → b inside the cell.
          m.add(a, k, 1);
          m.add(b, k, -1);
          m.add(k, a, 1);
          m.add(k, b, -1);
          m.add(k, k, -p.internalResistance);
          rhs[k] = p.emf * sourceScale;
          break;
        }
        default:
          break;
      }
    }
    for (const j of s.junctions) {
      if (j.model.rs > 0) stampConductance(m, j.terminal, j.anode, 1 / j.model.rs);
      const { i, g } = junction(j.vj, j.model.is, j.nvt);
      stampConductance(m, j.anode, j.cathode, g);
      stampCurrent(rhs, j.anode, j.cathode, i - g * j.vj);
    }
    if (opts.dt !== undefined) {
      for (const c of s.capacitors) {
        const { g, ieq } = this.companion(c, opts.dt, opts.backwardEuler ?? false);
        stampConductance(m, c.a, c.b, g);
        // i = g·v − ieq, so the source pushes ieq into a.
        stampCurrent(rhs, c.a, c.b, -ieq);
      }
    }
  }

  /** Newton's method from the current guess. Returns the iterations used, or −1 if it did not converge. */
  private newton(opts: SolveOptions, sourceScale: number): number {
    const s = this.structure;
    const m = new Matrix(s.size);
    const rhs = new Float64Array(s.size);
    const history: number[] = [];
    for (let it = 1; it <= MAX_ITERATIONS; it++) {
      this.assemble(m, rhs, this.x, opts, sourceScale);
      const next = s.size ? solve(m, rhs) : new Float64Array(0);
      if (!next) return -1;
      let limited = false;
      for (const j of s.junctions) {
        const raw = v(next, j.anode) - v(next, j.cathode);
        const r = pnjlim(raw, j.vj, j.nvt, j.vcrit);
        if (r.limited) limited = true;
        j.vj = r.v;
      }
      let converged = !limited;
      let worst = 0;
      for (let i = 0; i < s.size; i++) {
        const d = Math.abs(next[i]! - this.x[i]!);
        const tol = RELTOL * Math.max(Math.abs(next[i]!), Math.abs(this.x[i]!)) + (i < s.voltageCount ? VNTOL : ABSTOL);
        if (d > tol) converged = false;
        if (i < s.voltageCount) worst = Math.max(worst, d);
      }
      this.x = next;
      if (converged && it > 1) return it;
      // A part of the circuit held to the rest only by leakage (10⁻¹² S) has a voltage that
      // rounding in amp-sized currents moves by up to ~10⁻⁴ V. Once the changes stop
      // shrinking at that level, the answer is as good as floating point allows.
      history.push(limited ? Infinity : worst);
      if (it >= 12 && !limited && worst < 1e-4) {
        const recent = history.slice(-6, -1);
        if (Math.min(...recent) < 2 * worst) return it;
      }
    }
    return -1;
  }

  /** One solve: plain Newton, then source stepping if that fails. */
  solve(opts: SolveOptions): Solution {
    const s = this.structure;
    const saved = Float64Array.from(this.x);
    const savedVj = s.junctions.map((j) => j.vj);
    let iterations = this.newton(opts, 1);
    let converged = iterations > 0;
    if (!converged) {
      // Source stepping: ramp every EMF up from zero, each solve starting from the last.
      this.x = new Float64Array(s.size);
      for (const j of s.junctions) j.vj = 0;
      iterations = 0;
      converged = true;
      for (let k = 1; k <= 40 && converged; k++) {
        const it = this.newton(opts, k / 40);
        if (it < 0) converged = false;
        else iterations += it;
      }
      if (!converged) {
        this.x = saved;
        s.junctions.forEach((j, i) => (j.vj = savedVj[i]!));
      }
    }
    return this.result(opts, Math.max(iterations, 0), converged);
  }

  private result(opts: SolveOptions, iterations: number, converged: boolean): Solution {
    const s = this.structure;
    const x = this.x;
    const c = this.circuit;
    const netVoltage = new Float64Array(s.netCount);
    for (let n = 0; n < s.netCount; n++) netVoltage[n] = v(x, s.netIndex[n]!);
    // Show voltages relative to the lowest net of each connected part.
    const lowest = new Map<number, number>();
    for (let n = 0; n < s.netCount; n++) {
      const g = s.netGroup[n]!;
      lowest.set(g, Math.min(lowest.get(g) ?? Infinity, netVoltage[n]!));
    }
    const pointVoltage = new Float64Array(c.pointCount);
    for (let p = 0; p < c.pointCount; p++) {
      const n = s.pointNet[p]!;
      pointVoltage[p] = netVoltage[n]! - lowest.get(s.netGroup[n]!)!;
    }
    const parts = new Map<string, PartResult>();
    const junctionOf = new Map(s.junctions.map((j) => [j.part.id, j]));
    const capOf = new Map(s.capacitors.map((cap) => [cap.id, cap]));
    for (const p of c.parts) {
      const a = s.node(p.a);
      const b = s.node(p.b);
      const vab = v(x, a) - v(x, b);
      let i = 0;
      switch (p.kind) {
        case 'resistor':
          i = vab / p.resistance;
          break;
        case 'lamp':
          i = lampCurrent(vab, p.ratedVoltage, p.ratedCurrent).i;
          break;
        case 'cell':
          i = x[s.cellIndex.get(p.id)!]!;
          break;
        case 'led':
        case 'diode': {
          const j = junctionOf.get(p.id)!;
          i = junction(v(x, j.anode) - v(x, j.cathode), j.model.is, j.nvt).i;
          break;
        }
        case 'capacitor': {
          if (opts.dt !== undefined) {
            const { g, ieq } = this.companion(capOf.get(p.id)!, opts.dt, opts.backwardEuler ?? false);
            i = g * vab - ieq;
          }
          break;
        }
        case 'switch':
          break;
      }
      parts.set(p.id, { id: p.id, voltage: vab, current: i, power: vab * i });
    }
    // Current into each point from the parts attached to it, then shared among the wires.
    const injection = new Float64Array(c.pointCount);
    for (const p of c.parts) {
      if (p.kind === 'switch') continue;
      const i = parts.get(p.id)!.current;
      injection[p.a]! -= i;
      injection[p.b]! += i;
    }
    const wireCurrent = distributeWireCurrents(c.pointCount, s.edges, injection);
    for (const p of c.parts) {
      if (p.kind === 'switch') {
        const i = p.closed ? (wireCurrent.get(p.id) ?? 0) : 0;
        parts.set(p.id, { id: p.id, voltage: p.closed ? 0 : parts.get(p.id)!.voltage, current: i, power: 0 });
      }
    }
    return { pointVoltage, pointNet: s.pointNet, parts, wireCurrent, time: this.time, iterations, converged };
  }
}

/** Convenience: the DC operating point of a circuit. */
export function solveDC(circuit: Circuit): Solution {
  return new Simulator(circuit).solveDC();
}
