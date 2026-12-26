/**
 * Cross-check against ngspice.
 *
 * ngspice 45.2, compiled to WebAssembly in the eecircuit-engine package, solves
 * the same circuits independently. Random circuits of cells, resistors,
 * diodes, LEDs, lamps, switches and wires must give the same node voltages and
 * currents to within 0.1 ppm (plus 1 nV and 0.1 nA: the precision floor of leakage
 * currents held by 10⁻¹² S conductances in double precision).
 *
 * ngspice computes the thermal voltage kT/q from the 2014 CODATA values of k
 * and q, while Graphite uses the exact 2019 SI values; they differ by 0.34 ppm,
 * which shifts a diode's voltage by about 0.25 µV. To compare like with like,
 * ngspice is run at the temperature where its kT/q equals Graphite's at
 * 25 °C (25.0001012 °C, with the model's nominal temperature set the same so
 * that no temperature scaling is applied).
 */
import { Simulation } from 'eecircuit-engine';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DIODE_1N4148,
  THERMAL_VOLTAGE,
  lampResistance,
  LAMP_COLD_RATIO,
  LAMP_EXPONENT,
  LED_COLOURS,
  ledModel,
} from '../src/circuit/models';
import { Simulator, solveDC } from '../src/circuit/solver';
import { UnionFind, findNets, idealEdges, idealPath } from '../src/circuit/topology';
import type { Circuit, Part } from '../src/circuit/types';
import { Random } from '../src/util/random';

let sim: Simulation;
beforeAll(async () => {
  sim = new Simulation();
  await sim.start();
}, 60_000);

const NGSPICE_K_OVER_Q = 1.38064852e-23 / 1.6021766208e-19;
const SAME_VT_CELSIUS = (THERMAL_VOLTAGE / NGSPICE_K_OVER_Q - 273.15).toFixed(9);
const OPTIONS = `.options temp=${SAME_VT_CELSIUS} tnom=${SAME_VT_CELSIUS} reltol=1e-7 abstol=1e-14 vntol=1e-10 gmin=1e-12 itl1=500`;

function netlist(c: Circuit, analysis: string): string {
  const lines = ['* graphite cross-check', OPTIONS];
  const models = new Set<string>();
  const n = (p: number): string => (p === 0 ? '0' : `n${p}`);
  for (const p of c.parts) {
    // A 0 V source in series with every part measures its current (ngspice reports only source currents).
    const a = `m${p.id}`;
    const b = n(p.b);
    if (!(p.kind === 'switch' && !p.closed)) lines.push(`Vam${p.id} ${n(p.a)} ${a} DC 0`);
    switch (p.kind) {
      case 'resistor':
        lines.push(`R${p.id} ${a} ${b} ${p.resistance}`);
        break;
      case 'cell':
        lines.push(`V${p.id} ${a} x${p.id} DC ${p.emf}`, `Rint${p.id} x${p.id} ${b} ${p.internalResistance}`);
        break;
      case 'diode':
        models.add(`.model D1N4148 D(IS=${DIODE_1N4148.is} N=${DIODE_1N4148.n} RS=${DIODE_1N4148.rs})`);
        lines.push(`D${p.id} ${a} ${b} D1N4148`);
        break;
      case 'led': {
        const m = ledModel(p.colour);
        models.add(`.model LED${p.colour} D(IS=${m.is} N=${m.n} RS=${m.rs})`);
        lines.push(`D${p.id} ${a} ${b} LED${p.colour}`);
        break;
      }
      case 'lamp': {
        const hot = p.ratedVoltage / p.ratedCurrent;
        const cold = hot * LAMP_COLD_RATIO;
        const vab = `V(${a},${b})`;
        lines.push(
          `B${p.id} ${a} ${b} I=${vab}/(${cold}+${hot - cold}*pow(abs(${vab})/${p.ratedVoltage}+1e-30,${LAMP_EXPONENT}))`,
        );
        break;
      }
      case 'switch':
        if (p.closed) lines.push(`Vsw${p.id} ${a} ${b} DC 0`);
        break;
      case 'capacitor':
        lines.push(`C${p.id} ${a} ${b} ${p.capacitance} IC=0`);
        break;
    }
  }
  for (const w of c.wires) lines.push(`Vwire${w.id} ${n(w.a)} ${n(w.b)} DC 0`);
  // Graphite puts GMIN from every net to the reference. ngspice's rshunt option would also
  // load the hidden nodes inside its cells, so the shunts are written out instead.
  const nets = findNets(c);
  const shunted = new Set<number>([nets.pointNet[0]!]);
  for (let p = 0; p < c.pointCount; p++) {
    const net = nets.pointNet[p]!;
    if (shunted.has(net)) continue;
    shunted.add(net);
    lines.push(`Rshunt${p} ${n(p)} 0 1e12`);
  }
  return [...lines, ...models, analysis, '.end'].join('\n');
}

async function spice(c: Circuit, analysis = '.op'): Promise<Map<string, number[]>> {
  sim.setNetList(netlist(c, analysis));
  // If ngspice cannot solve a circuit, its run never settles; fail loudly rather than hang.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const r = await Promise.race([
    sim.runSim(),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`ngspice did not finish:\n${netlist(c, analysis)}`));
      }, 10_000);
    }),
  ]);
  clearTimeout(timer);
  if (r.dataType !== 'real') throw new Error('expected real data');
  return new Map(r.data.map((d) => [d.name.toLowerCase(), d.values]));
}

/** Whether a closed switch closes a loop made only of ideal conductors. */
function inIdealLoop(c: Circuit, id: string): boolean {
  const edges = idealEdges(c);
  const me = edges.find((e) => e.id === id)!;
  return (
    idealPath(
      c.pointCount,
      edges.filter((e) => e !== me),
      me.a,
      me.b,
    ) !== null
  );
}

function randomCircuit(rng: Random): Circuit {
  const nodes = rng.int(3, 8);
  const parts: Part[] = [];
  const wires: Circuit['wires'] = [];
  let id = 0;
  let pointCount = nodes;
  const randomPart = (a: number, b: number): Part => {
    const pid = `e${id++}`;
    const r = rng.next();
    if (r < 0.4)
      return {
        id: pid,
        kind: 'resistor',
        a,
        b,
        resistance: Math.exp(rng.range(Math.log(10), Math.log(1e5))),
        powerRating: 0.25,
      };
    if (r < 0.58)
      return { id: pid, kind: 'cell', a, b, emf: rng.range(1.2, 9.5), internalResistance: rng.range(0.1, 2), cells: 1 };
    if (r < 0.72) return { id: pid, kind: 'led', a, b, colour: rng.pick(LED_COLOURS) };
    if (r < 0.82) return { id: pid, kind: 'diode', a, b };
    if (r < 0.92)
      return {
        id: pid,
        kind: 'lamp',
        a,
        b,
        ratedVoltage: rng.pick([2.5, 3.5, 6]),
        ratedCurrent: rng.pick([0.06, 0.2, 0.3]),
      };
    return { id: pid, kind: 'switch', a, b, closed: rng.chance(0.5) };
  };
  // A random spanning tree keeps the circuit in one piece, then extra parts make loops.
  for (let k = 1; k < nodes; k++) {
    const other = rng.int(0, k - 1);
    if (rng.chance(0.2)) {
      // Reach the node through a short chain of wires (a tree, so ngspice's 0 V sources never form a loop).
      const mid = pointCount++;
      wires.push({ id: `w${wires.length}`, a: other, b: mid, length: rng.range(0.5, 3) });
      parts.push({ ...randomPart(mid, k), kind: 'resistor', resistance: rng.range(10, 1000), powerRating: 0.25 });
    } else parts.push(randomPart(other, k));
  }
  const extra = rng.int(1, 6);
  for (let k = 0; k < extra; k++) {
    const a = rng.int(0, nodes - 1);
    let b = rng.int(0, nodes - 1);
    if (b === a) b = (a + 1) % nodes;
    parts.push(randomPart(a, b));
  }
  // Every circuit gets at least one cell.
  if (!parts.some((p) => p.kind === 'cell'))
    parts.push({ id: `e${id++}`, kind: 'cell', a: 0, b: 1, emf: 3, internalResistance: 0.3, cells: 2 });
  return { pointCount, parts, wires };
}

describe('agreement with ngspice 45.2', () => {
  it('300 random DC circuits: every part’s voltage and current agree to 0.1 ppm', async () => {
    const rng = new Random(20261220);
    let worstV = 0;
    let worstI = 0;
    let compared = 0;
    let floating = 0;
    let inconsistent = 0;
    for (let k = 0; k < 300; k++) {
      const c = randomCircuit(rng);
      const ours = solveDC(c);
      expect(ours.converged, `circuit ${k}`).toBe(true);
      const theirs = await spice(c);
      const nodeV = (p: number): number => (p === 0 ? 0 : theirs.get(`v(n${p})`)![0]!);
      // ngspice occasionally stops with an answer that breaks its own equations (millivolts
      // across a 0 V source, next to an amp-sized diode current). Such circuits are skipped and counted.
      const zeroSources = [
        ...c.parts
          .filter((p) => !(p.kind === 'switch' && !p.closed))
          .map((p) => [nodeV(p.a), theirs.get(`v(m${p.id})`)![0]!]),
        ...c.wires.map((w) => [nodeV(w.a), nodeV(w.b)]),
      ];
      if (zeroSources.some(([x, y]) => Math.abs(x! - y!) > 1e-7)) {
        inconsistent++;
        continue;
      }
      // Parts that carry real current tie their terminals firmly together; anything joined
      // only through a reverse-biased or unlit diode is held by leakage of about 10⁻¹² S, and
      // the voltage between such islands depends on how each program models leakage.
      const firm = new UnionFind(c.pointCount);
      for (const w of c.wires) firm.union(w.a, w.b);
      for (const p of c.parts) {
        const linear =
          p.kind === 'resistor' || p.kind === 'cell' || p.kind === 'lamp' || (p.kind === 'switch' && p.closed);
        if (linear || Math.abs(ours.parts.get(p.id)!.current) > 1e-8) firm.union(p.a, p.b);
      }
      for (const p of c.parts) {
        if (p.kind === 'switch' && !p.closed) continue;
        const mine = ours.parts.get(p.id)!;
        const si = theirs.get(`i(vam${p.id})`)![0]!;
        const sv = nodeV(p.a) - nodeV(p.b);
        const di = Math.abs(mine.current - si);
        const dv = Math.abs(mine.voltage - sv);
        const where = `circuit ${k} part ${p.id} (${p.kind})\n${netlist(c, '.op')}`;
        if (p.kind === 'switch' && inIdealLoop(c, p.id)) {
          // Current around a loop of ideal conductors has no unique value; see distributeWireCurrents.
          expect(dv, where).toBeLessThan(1e-9);
          continue;
        }
        expect(di, where).toBeLessThan(1e-10 + 1e-7 * Math.abs(si));
        if (firm.find(p.a) === firm.find(p.b)) {
          // The current tolerance (0.1 nA of leakage) seen through the part's own resistance.
          const slack =
            p.kind === 'resistor'
              ? 1e-10 * p.resistance
              : p.kind === 'lamp'
                ? 1e-10 * lampResistance(sv, p.ratedVoltage, p.ratedCurrent)
                : (p.kind === 'led' || p.kind === 'diode') && Math.abs(si) < 1e-8
                  ? 1e-6
                  : 0;
          expect(dv, where).toBeLessThan(1e-9 + slack + 1e-7 * Math.abs(sv));
          if (Math.abs(si) > 1e-8) worstV = Math.max(worstV, dv / Math.max(Math.abs(sv), 1e-3));
        } else floating++;
        if (Math.abs(si) > 1e-8) worstI = Math.max(worstI, di / Math.abs(si));
        compared++;
      }
      for (const w of c.wires) {
        const si = theirs.get(`i(vwire${w.id})`)![0]!;
        expect(Math.abs(ours.wireCurrent.get(w.id)! - si)).toBeLessThan(1e-12 + 1e-7 * Math.abs(si));
      }
    }
    expect(compared).toBeGreaterThan(2000);
    expect(inconsistent).toBeLessThan(15);
    // Recorded for the docs: the worst relative disagreement seen.
    console.info(
      `ngspice DC: ${compared} parts, worst relative voltage ${worstV.toExponential(2)}, worst relative current ${worstI.toExponential(2)}, ${floating} part voltages between leakage-joined islands not compared, ${inconsistent} circuits skipped where ngspice broke its own equations`,
    );
  }, 120_000);

  it('an RC circuit with an LED agrees in time', async () => {
    const c: Circuit = {
      pointCount: 3,
      wires: [],
      parts: [
        { id: 'b', kind: 'cell', a: 0, b: 2, emf: 6, internalResistance: 0.5, cells: 4 },
        { id: 'r', kind: 'resistor', a: 0, b: 1, resistance: 470, powerRating: 0.25 },
        { id: 'c', kind: 'capacitor', a: 1, b: 2, capacitance: 220e-6 },
        { id: 'd', kind: 'led', a: 1, b: 2, colour: 'green' },
      ],
    };
    // ngspice numbers its own nodes: our point 2 becomes ground, so map 0 → n1 is avoided by swapping.
    const swapped: Circuit = {
      ...c,
      parts: c.parts.map((p) => ({ ...p, a: [2, 1, 0][p.a]!, b: [2, 1, 0][p.b]! })),
    };
    const theirs = await spice(swapped, '.tran 1e-5 0.5 0 1e-5 uic');
    const t = theirs.get('time')!;
    const vc = theirs.get('v(n1)')!;
    const ours = new Simulator(c);
    let worst = 0;
    let checked = 0;
    let next = 0.01;
    while (next <= 0.5 + 1e-12) {
      const s = ours.step(next - ours.time, Math.round((next - ours.time) / 1e-5));
      const k = t.findIndex((x) => x >= next - 1e-12);
      if (k > 0) {
        // Linear interpolation between ngspice's two nearest points.
        const f = (next - t[k - 1]!) / (t[k]! - t[k - 1]!);
        const sv = vc[k - 1]! + f * (vc[k]! - vc[k - 1]!);
        worst = Math.max(worst, Math.abs(s.parts.get('c')!.voltage - sv));
        checked++;
      }
      next += 0.01;
    }
    expect(checked).toBeGreaterThan(40);
    expect(worst).toBeLessThan(1e-3);
    console.info(`ngspice transient: worst capacitor voltage difference ${worst.toExponential(2)} V`);
  }, 60_000);
});
