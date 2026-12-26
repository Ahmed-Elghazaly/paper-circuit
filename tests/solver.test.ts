import { describe, expect, it } from 'vitest';
import {
  DIODE_1N4148,
  GMIN,
  THERMAL_VOLTAGE,
  lampBrightness,
  lampCurrent,
  lampResistance,
  ledModel,
  saturationCurrentFor,
} from '../src/circuit/models';
import { Simulator, junction, pnjlim, solveDC } from '../src/circuit/solver';
import { Matrix, solve } from '../src/circuit/linalg';
import { distributeWireCurrents, idealPath } from '../src/circuit/topology';
import { cell, circuit, diodeSeriesCurrent, lambertWOfExp, resistor } from './circuits';

const close = (actual: number, expected: number, rel = 1e-9, abs = 1e-12): void => {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(abs + rel * Math.abs(expected));
};

describe('linear algebra', () => {
  it('solves a system that needs pivoting', () => {
    const m = new Matrix(3);
    [
      [0, 2, 1],
      [1, 1, 1],
      [2, 1, 3],
    ].forEach((row, r) => {
      row.forEach((v, c) => {
        m.add(r, c, v);
      });
    });
    const x = solve(m, Float64Array.from([7, 6, 13]))!;
    close(x[0]!, 1);
    close(x[1]!, 2);
    close(x[2]!, 3);
  });
  it('reports a singular matrix', () => {
    const m = new Matrix(2);
    m.add(0, 0, 1);
    m.add(0, 1, 2);
    m.add(1, 0, 2);
    m.add(1, 1, 4);
    expect(solve(m, Float64Array.from([1, 2]))).toBeNull();
  });
  it('ignores stamps into the reference row', () => {
    const m = new Matrix(1);
    m.add(-1, 0, 5);
    m.add(0, 0, 2);
    expect(m.get(0, 0)).toBe(2);
  });
});

describe('resistor networks against hand calculation', () => {
  it('one resistor on a cell: I = E/(R + r)', () => {
    const s = solveDC(circuit(2, [cell(0, 1, 9, 1.5), resistor(0, 1, 100)]));
    const i = 9 / 101.5;
    close(s.parts.get('p1')!.current, i);
    close(s.parts.get('p0')!.current, -i);
    close(s.parts.get('p1')!.voltage, 100 * i);
    close(s.parts.get('p0')!.power, -(9 * i - 1.5 * i * i));
  });

  it('series and parallel: 100 Ω + (300 Ω ∥ 600 Ω)', () => {
    // Points: 0 = +, 1 = middle, 2 = −.
    const s = solveDC(circuit(3, [cell(0, 2, 6, 0.1), resistor(0, 1, 100), resistor(1, 2, 300), resistor(1, 2, 600)]));
    const total = 100 + 200 + 0.1;
    const i = 6 / total;
    close(s.parts.get('p1')!.current, i);
    close(s.parts.get('p2')!.current, (i * 600) / 900);
    close(s.parts.get('p3')!.current, (i * 300) / 900);
    close(s.pointVoltage[1]!, i * 200);
    close(s.pointVoltage[2]!, 0);
  });

  it('an unbalanced Wheatstone bridge matches nodal analysis by hand', () => {
    // 10 V (r = 0.5 Ω) across a bridge: top 1 → left 2 (100), 1 → right 3 (220),
    // 2 → bottom 0 (330), 3 → 0 (150), galvanometer 2–3 (1000).
    const s = solveDC(
      circuit(4, [
        cell(1, 0, 10, 0.5),
        resistor(1, 2, 100),
        resistor(1, 3, 220),
        resistor(2, 0, 330),
        resistor(3, 0, 150),
        resistor(2, 3, 1000),
      ]),
    );
    // Hand: unknowns V1, V2, V3 (V0 = 0), cell current i into node 1 = (10 − V1)/0.5.
    // KCL at 1: (10 − V1)/0.5 = (V1 − V2)/100 + (V1 − V3)/220
    // KCL at 2: (V1 − V2)/100 = V2/330 + (V2 − V3)/1000
    // KCL at 3: (V1 − V3)/220 = V3/150 + (V3 − V2)/1000
    const a = [
      [2 + 1 / 100 + 1 / 220, -1 / 100, -1 / 220],
      [-1 / 100, 1 / 100 + 1 / 330 + 1 / 1000, -1 / 1000],
      [-1 / 220, -1 / 1000, 1 / 220 + 1 / 150 + 1 / 1000],
    ];
    const b = [20, 0, 0];
    // Cramer's rule, written out independently of the solver's LU.
    const det = (m: number[][]): number =>
      m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) -
      m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) +
      m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!);
    const d = det(a);
    const col = (k: number): number[][] => a.map((row, r) => row.map((v, c) => (c === k ? b[r]! : v)));
    const [v1, v2, v3] = [det(col(0)) / d, det(col(1)) / d, det(col(2)) / d];
    close(s.pointVoltage[1]!, v1, 1e-9);
    close(s.pointVoltage[2]!, v2, 1e-9);
    close(s.pointVoltage[3]!, v3, 1e-9);
    close(s.parts.get('p5')!.current, (v2 - v3) / 1000, 1e-8);
  });

  it('two cells in parallel share the load by Millman’s theorem', () => {
    const s = solveDC(circuit(2, [cell(0, 1, 1.6, 0.2), cell(0, 1, 1.4, 0.3), resistor(0, 1, 10)]));
    const v = (1.6 / 0.2 + 1.4 / 0.3) / (1 / 0.2 + 1 / 0.3 + 1 / 10);
    close(s.parts.get('p2')!.voltage, v);
    close(s.parts.get('p0')!.current, -(1.6 - v) / 0.2);
    // The weaker cell is being charged.
    expect(s.parts.get('p1')!.current).toBeGreaterThan(0);
  });

  it('cells in series add, and a reversed cell subtracts', () => {
    const add = solveDC(circuit(3, [cell(0, 1, 1.5, 0.15), cell(1, 2, 1.5, 0.15), resistor(0, 2, 10)]));
    close(add.parts.get('p2')!.current, 3 / 10.3);
    const opposed = solveDC(circuit(3, [cell(0, 1, 1.5, 0.15), cell(2, 1, 1.5, 0.15), resistor(0, 2, 10)]));
    close(opposed.parts.get('p2')!.current, 0, 0, 1e-11);
  });

  it('conserves energy: the power of every part sums to zero', () => {
    const s = solveDC(
      circuit(5, [
        cell(0, 4, 9, 1.5),
        resistor(0, 1, 47),
        resistor(1, 2, 100),
        resistor(1, 3, 68),
        resistor(2, 4, 220),
        resistor(3, 4, 33),
        resistor(2, 3, 10),
      ]),
    );
    const total = [...s.parts.values()].reduce((sum, p) => sum + p.power, 0);
    close(total, 0, 0, 1e-9);
  });
});

describe('ideal wires and switches', () => {
  it('a wire straight across a cell is a short circuit limited by its internal resistance', () => {
    const s = solveDC(circuit(2, [cell(0, 1, 1.5, 0.15)], [[0, 1]]));
    close(s.parts.get('p0')!.current, -10);
    close(s.wireCurrent.get('w0')!, 10);
    close(s.parts.get('p0')!.voltage, 0);
  });

  it('an open switch stops the current and a closed one passes it', () => {
    const parts = [cell(0, 2, 3, 0.1), resistor(0, 1, 30)];
    const open = solveDC(circuit(3, [...parts, { kind: 'switch', a: 1, b: 2, closed: false }]));
    close(open.parts.get('p1')!.current, 0, 0, 1e-10);
    close(open.parts.get('p2')!.voltage, 3, 1e-9);
    const shut = solveDC(circuit(3, [...parts, { kind: 'switch', a: 1, b: 2, closed: true }]));
    close(shut.parts.get('p2')!.current, 3 / 30.1);
    close(shut.parts.get('p2')!.voltage, 0);
  });

  it('wire currents obey Kirchhoff’s current law at every junction', () => {
    // A cell feeding two resistors through a little tree of wires.
    const c = circuit(
      7,
      [cell(0, 6, 6, 0.1), resistor(2, 3, 100), resistor(4, 5, 200)],
      [
        [0, 1],
        [1, 2],
        [1, 4],
        [3, 6],
        [5, 6],
      ],
    );
    const s = solveDC(c);
    const i1 = s.parts.get('p1')!.current;
    const i2 = s.parts.get('p2')!.current;
    close(s.wireCurrent.get('w0')!, i1 + i2);
    close(s.wireCurrent.get('w1')!, i1);
    close(s.wireCurrent.get('w2')!, i2);
    close(s.wireCurrent.get('w3')!, i1);
    close(s.wireCurrent.get('w4')!, i2);
  });

  it('parallel wires share current in inverse proportion to length', () => {
    const inj = Float64Array.from([1, -1]);
    const share = distributeWireCurrents(
      2,
      [
        { id: 'short', a: 0, b: 1, length: 1 },
        { id: 'long', a: 0, b: 1, length: 3 },
      ],
      inj,
    );
    close(share.get('short')!, 0.75);
    close(share.get('long')!, 0.25);
  });

  it('finds the path a short runs along', () => {
    const edges = [
      { id: 'x', a: 0, b: 1, length: 1 },
      { id: 'y', a: 1, b: 2, length: 1 },
      { id: 'z', a: 3, b: 4, length: 1 },
    ];
    expect(idealPath(5, edges, 0, 2)!.map((e) => e.id)).toEqual(['x', 'y']);
    expect(idealPath(5, edges, 0, 4)).toBeNull();
  });
});

describe('diodes and LEDs against the exact Lambert W solution', () => {
  it('Lambert W helper is right', () => {
    close(lambertWOfExp(1), 1, 1e-14); // W(e) = 1
    const w = lambertWOfExp(200);
    close(w + Math.log(w), 200, 1e-14);
  });

  it('1N4148 with 220 Ω on 9 V', () => {
    const r = 1e-6;
    const s = solveDC(circuit(3, [cell(0, 2, 9, r), resistor(0, 1, 220), { kind: 'diode', a: 1, b: 2 }]));
    const d = DIODE_1N4148;
    const nvt = d.n * THERMAL_VOLTAGE;
    const i = diodeSeriesCurrent(9, 220 + d.rs + r, d.is, nvt);
    close(s.parts.get('p2')!.current, i, 1e-8);
    expect(s.converged).toBe(true);
    close(s.pointVoltage[1]!, 9 - 220 * i - r * i, 1e-9);
  });

  for (const colour of ['red', 'yellow', 'green', 'blue', 'white'] as const) {
    it(`${colour} LED with 150 Ω on 4.5 V`, () => {
      const s = solveDC(circuit(3, [cell(0, 2, 4.5, 0.45), resistor(0, 1, 150), { kind: 'led', a: 1, b: 2, colour }]));
      const m = ledModel(colour);
      const i = diodeSeriesCurrent(4.5, 150 + m.rs + 0.45, m.is, m.n * THERMAL_VOLTAGE);
      close(s.parts.get('p2')!.current, i, 1e-8);
    });
  }

  it('every LED model gives its datasheet forward voltage at 20 mA', () => {
    for (const colour of ['red', 'yellow', 'green', 'blue', 'white'] as const) {
      const m = ledModel(colour);
      const vj = m.n * THERMAL_VOLTAGE * Math.log1p(0.02 / m.is);
      close(vj + 0.02 * m.rs, m.forwardVoltage, 1e-12);
      close(saturationCurrentFor(m.forwardVoltage, 0.02, m.n, m.rs), m.is, 1e-12);
    }
  });

  it('a reversed LED passes only leakage', () => {
    const s = solveDC(
      circuit(3, [cell(0, 2, 3, 0.3), resistor(0, 1, 100), { kind: 'led', a: 2, b: 1, colour: 'red' }]),
    );
    expect(Math.abs(s.parts.get('p2')!.current)).toBeLessThan(1e-11);
    close(s.parts.get('p2')!.voltage, -3, 1e-6);
  });

  it('an LED straight on a 9 V battery converges to a large current', () => {
    const s = solveDC(circuit(2, [cell(0, 1, 9, 1.5), { kind: 'led', a: 0, b: 1, colour: 'red' }]));
    expect(s.converged).toBe(true);
    const m = ledModel('red');
    close(s.parts.get('p1')!.current, diodeSeriesCurrent(9, 1.5 + m.rs, m.is, m.n * THERMAL_VOLTAGE), 1e-8);
    expect(s.parts.get('p1')!.current).toBeGreaterThan(0.5);
  });

  it('pnjlim leaves small steps alone and tames large ones', () => {
    expect(pnjlim(0.5, 0.49, 0.05, 0.6)).toEqual({ v: 0.5, limited: false });
    const big = pnjlim(20, 0.7, 0.05, 0.6);
    expect(big.limited).toBe(true);
    expect(big.v).toBeLessThan(1.2);
    const fromNegative = pnjlim(5, -1, 0.05, 0.6);
    expect(fromNegative.limited).toBe(true);
    close(fromNegative.v, 0.05 * Math.log(100));
    expect(pnjlim(1, 0.9, 0.05, 0.6).v).toBeGreaterThan(0.9);
  });

  it('the junction model adds GMIN and continues linearly beyond its exponent limit', () => {
    const j = junction(0, 1e-14, 0.05);
    close(j.i, 0);
    close(j.g, 1e-14 / 0.05 + GMIN);
    const far = junction(5, 1e-14, 0.05);
    const near = junction(4, 1e-14, 0.05);
    close(far.g, near.g, 1e-12);
    expect(far.i).toBeGreaterThan(near.i);
  });
});

describe('lamp model', () => {
  it('draws its rated current at its rated voltage', () => {
    const s = solveDC(
      circuit(2, [cell(0, 1, 2.5, 1e-9), { kind: 'lamp', a: 0, b: 1, ratedVoltage: 2.5, ratedCurrent: 0.3 }]),
    );
    close(s.parts.get('p1')!.current, 0.3, 1e-8);
    close(lampBrightness(2.5, 2.5), 1);
  });

  it('is a tenth of its hot resistance when cold, and its slope matches a numerical derivative', () => {
    close(lampResistance(0, 2.5, 0.3), 2.5 / 0.3 / 10);
    for (const v of [-3, -0.4, 0.001, 0.5, 2.5, 4]) {
      const h = 1e-6;
      const numeric = (lampCurrent(v + h, 2.5, 0.3).i - lampCurrent(v - h, 2.5, 0.3).i) / (2 * h);
      close(lampCurrent(v, 2.5, 0.3).g, numeric, 1e-6);
      expect(lampCurrent(v, 2.5, 0.3).g).toBeGreaterThan(0);
    }
  });

  it('two lamps in series on one cell share the voltage', () => {
    const s = solveDC(
      circuit(3, [
        cell(0, 2, 1.5, 0.15),
        { kind: 'lamp', a: 0, b: 1, ratedVoltage: 2.5, ratedCurrent: 0.3 },
        { kind: 'lamp', a: 1, b: 2, ratedVoltage: 2.5, ratedCurrent: 0.3 },
      ]),
    );
    const i = s.parts.get('p1')!.current;
    close(s.parts.get('p2')!.current, i);
    // Self-consistency: each lamp sits at V where V/R(V) = i, and 1.5 − 0.15 i = 2V.
    const vEach = s.parts.get('p1')!.voltage;
    close(vEach / lampResistance(vEach, 2.5, 0.3), i, 1e-9);
    close(1.5 - 0.15 * i, 2 * vEach, 1e-9);
  });
});

describe('capacitors in time', () => {
  it('charge through a resistor along 1 − e^(−t/RC)', () => {
    const c = circuit(3, [
      cell(0, 2, 5, 1e-6),
      resistor(0, 1, 1000),
      { kind: 'capacitor', a: 1, b: 2, capacitance: 100e-6 },
    ]);
    const sim = new Simulator(c);
    const tau = 1000 * 100e-6;
    let worst = 0;
    for (let k = 1; k <= 300; k++) {
      const s = sim.step(1e-3);
      const expected = 5 * (1 - Math.exp(-s.time / (tau + 1e-6 * 100e-6)));
      worst = Math.max(worst, Math.abs(s.parts.get('p2')!.voltage - expected));
    }
    // Trapezoidal rule with τ/100 steps. The error is set by the single backward-Euler
    // starting step, (dt²/2)·v″ = 0.25 mV, which then decays: under 0.3 mV of 5 V.
    expect(worst).toBeLessThan(3e-4);
    close(sim.time, 0.3, 1e-12);
  });

  it('the error shrinks as the step shrinks', () => {
    const errorAt = (dt: number): number => {
      const c = circuit(3, [
        cell(0, 2, 5, 1e-6),
        resistor(0, 1, 1000),
        { kind: 'capacitor', a: 1, b: 2, capacitance: 100e-6 },
      ]);
      const sim = new Simulator(c);
      const s = sim.step(0.1, Math.round(0.1 / dt));
      return Math.abs(s.parts.get('p2')!.voltage - 5 * (1 - Math.exp(-1)));
    };
    expect(errorAt(1e-4)).toBeLessThan(errorAt(1e-3));
    expect(errorAt(1e-4)).toBeLessThan(2e-4);
  });

  it('discharges through a lamp when the battery is switched out, keeping its charge across the change', () => {
    const charging = circuit(3, [
      cell(0, 2, 2.5, 0.1),
      { kind: 'switch', a: 0, b: 1, closed: true, id: 'sw' },
      { kind: 'capacitor', a: 1, b: 2, capacitance: 0.1, id: 'c' },
      { kind: 'lamp', a: 1, b: 2, ratedVoltage: 2.5, ratedCurrent: 0.3, id: 'lamp' },
    ]);
    const sim = new Simulator(charging);
    sim.step(1, 100);
    close(sim.capacitorVoltage('c'), 2.5 - 0.1 * 0.3, 1e-3);
    const before = sim.capacitorVoltage('c');
    sim.setCircuit({
      ...charging,
      parts: charging.parts.map((p) => (p.kind === 'switch' ? { ...p, closed: false } : p)),
    });
    const first = sim.step(0.001);
    expect(first.parts.get('lamp')!.voltage).toBeCloseTo(before, 2);
    const later = sim.step(1, 200);
    expect(later.parts.get('lamp')!.voltage).toBeLessThan(before * 0.5);
    // The lamp's current is the capacitor's discharge current.
    close(later.parts.get('c')!.current, -later.parts.get('lamp')!.current, 1e-6, 1e-9);
  });

  it('a capacitor is open in a DC operating point and can be preset', () => {
    const c = circuit(3, [
      cell(0, 2, 5, 0.1),
      resistor(0, 1, 1000),
      { kind: 'capacitor', a: 1, b: 2, capacitance: 1e-6, id: 'c' },
    ]);
    const sim = new Simulator(c);
    const dc = sim.solveDC();
    close(dc.parts.get('c')!.voltage, 5, 1e-9);
    close(dc.parts.get('c')!.current, 0);
    sim.setCapacitorVoltage('c', 2);
    expect(sim.capacitorVoltage('c')).toBe(2);
  });
});

describe('awkward circuits', () => {
  it('a part not connected to anything floats without breaking the solve', () => {
    const s = solveDC(circuit(4, [cell(0, 1, 3, 0.1), resistor(0, 1, 100), resistor(2, 3, 50)]));
    expect(s.converged).toBe(true);
    close(s.parts.get('p2')!.current, 0);
    expect(Number.isFinite(s.pointVoltage[2]!)).toBe(true);
  });

  it('an empty circuit solves trivially', () => {
    const s = solveDC(circuit(0, []));
    expect(s.converged).toBe(true);
    expect(s.parts.size).toBe(0);
  });

  it('two parts of a circuit that do not touch each get their own 0 V', () => {
    const s = solveDC(circuit(4, [cell(0, 1, 3, 0.1), resistor(0, 1, 100), cell(2, 3, 9, 1), resistor(2, 3, 10)]));
    close(s.pointVoltage[1]!, 0);
    close(s.pointVoltage[3]!, 0);
    close(s.pointVoltage[2]!, 9 * (10 / 11));
  });

  it('many LEDs in parallel straight on a battery still converge', () => {
    const parts = [cell(0, 1, 6, 0.6)];
    for (let k = 0; k < 8; k++) parts.push({ kind: 'led', a: 0, b: 1, colour: k % 2 ? 'blue' : 'red' });
    const s = solveDC(circuit(2, parts));
    expect(s.converged).toBe(true);
    const total = [...s.parts.values()].reduce((sum, p) => sum + p.power, 0);
    close(total, 0, 0, 1e-8);
  });
});
