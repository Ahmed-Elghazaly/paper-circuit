import { describe, expect, it } from 'vitest';
import {
  diagnose,
  formatAmps,
  formatOhms,
  formatVolts,
  formatWatts,
  nextE12,
  seriesResistorFor,
} from '../src/circuit/diagnose';
import { ledModel } from '../src/circuit/models';
import { Simulator, solveDC } from '../src/circuit/solver';
import type { Circuit, LedPart } from '../src/circuit/types';
import { cell, circuit, resistor } from './circuits';

const titles = (c: Circuit): string[] => diagnose(c, solveDC(c)).map((w) => w.title);

describe('formatting', () => {
  it('rounds to three figures with sensible units', () => {
    expect(formatOhms(150)).toBe('150 Ω');
    expect(formatOhms(4700)).toBe('4.7 kΩ');
    expect(formatOhms(2.2e6)).toBe('2.2 MΩ');
    expect(formatAmps(-2.345)).toBe('2.35 A');
    expect(formatAmps(0.0201)).toBe('20.1 mA');
    expect(formatAmps(3.3e-6)).toBe('3.30 µA');
    expect(formatAmps(1e-9)).toBe('0 A');
    expect(formatVolts(9)).toBe('9.00 V');
    expect(formatVolts(0.05)).toBe('50.0 mV');
    expect(formatWatts(1.5)).toBe('1.50 W');
    expect(formatWatts(0.012)).toBe('12.0 mW');
  });

  it('picks the next preferred resistor value', () => {
    expect(nextE12(100)).toBe(100);
    expect(nextE12(101)).toBe(120);
    expect(nextE12(335)).toBe(390);
    expect(nextE12(8300)).toBe(10000);
    expect(nextE12(0.47)).toBe(0.47);
    expect(nextE12(0)).toBe(0);
  });
});

describe('warnings', () => {
  it('says nothing about a healthy LED circuit', () => {
    const c = circuit(3, [cell(0, 2, 9), resistor(0, 1, 390), { kind: 'led', a: 1, b: 2, colour: 'red' }]);
    expect(titles(c)).toEqual([]);
  });

  it('finds a short circuit and the wires that make it', () => {
    const c = circuit(
      4,
      [cell(0, 1, 1.5), resistor(2, 3, 10)],
      [
        [0, 2],
        [2, 1],
        [0, 3],
      ],
    );
    const w = diagnose(c, solveDC(c));
    expect(w[0]!.title).toBe('Short circuit');
    expect(w[0]!.wireIds.sort()).toEqual(['w0', 'w1']);
    expect(w[0]!.detail).toContain('10.00 A');
  });

  it('finds an almost-short through a tiny resistor', () => {
    expect(titles(circuit(2, [cell(0, 1, 1.5), resistor(0, 1, 0.3)]))).toContain('Almost a short circuit');
  });

  it('notices a battery pushed backwards by a bigger one', () => {
    const c = circuit(2, [cell(0, 1, 9, 10), cell(0, 1, 1.5, 10)]);
    expect(titles(c)).toContain('A battery is being pushed backwards');
  });

  it('warns that an LED with no resistor burns out, and suggests the resistor', () => {
    const led: LedPart = { id: 'd', kind: 'led', a: 0, b: 1, colour: 'red' };
    const c = circuit(2, [cell(0, 1, 9), led]);
    const w = diagnose(c, solveDC(c));
    expect(w.map((x) => x.title)).toContain('The LED will burn out');
    // (9 V − 2.0 V) / 20 mA = 350 Ω less the cell's 0.15 Ω; the next E12 value is 390 Ω.
    const r = seriesResistorFor(c, led)!;
    expect(r).toBeGreaterThan(340);
    expect(r).toBeLessThan(352);
    expect(w.find((x) => x.title === 'The LED will burn out')!.detail).toContain('390 Ω');
  });

  it('says when no resistor value can help', () => {
    const led: LedPart = { id: 'd', kind: 'led', a: 0, b: 1, colour: 'red' };
    expect(seriesResistorFor(circuit(2, [cell(0, 1, 1.5), led]), led)).toBeNull();
    expect(seriesResistorFor(circuit(2, [led]), led)).toBeNull();
  });

  it('warns about LEDs that are reversed, too far reversed, or too dim', () => {
    const backwards = circuit(3, [cell(0, 2, 3), resistor(0, 1, 100), { kind: 'led', a: 2, b: 1, colour: 'green' }]);
    expect(titles(backwards)).toEqual(['An LED is the wrong way round']);
    const far = circuit(3, [cell(0, 2, 9), resistor(0, 1, 100), { kind: 'led', a: 2, b: 1, colour: 'green' }]);
    expect(titles(far)).toEqual(['An LED is reversed past its limit']);
    const dim = circuit(3, [cell(0, 2, 3), resistor(0, 1, 1e6), { kind: 'led', a: 1, b: 2, colour: 'red' }]);
    expect(titles(dim)).toEqual(['An LED is too dim to see']);
    expect(ledModel('red').forwardVoltage).toBe(2);
    const diode = circuit(3, [cell(0, 2, 3), resistor(0, 1, 100), { id: 'k', kind: 'diode', a: 2, b: 1 }]);
    const w = diagnose(diode, solveDC(diode));
    expect(w.map((x) => x.title)).toEqual(['No current flows']);
    expect(w[0]!.partIds).toEqual(['k']);
    expect(w[0]!.detail).toContain('diode is the wrong way round');
  });

  it('warns that a lamp blows and a resistor overheats', () => {
    const lamp = circuit(2, [cell(0, 1, 9, 0.01), { kind: 'lamp', a: 0, b: 1, ratedVoltage: 2.5, ratedCurrent: 0.3 }]);
    expect(titles(lamp)).toContain('The lamp will blow');
    const hot = circuit(2, [cell(0, 1, 9), resistor(0, 1, 47)]);
    expect(titles(hot)).toEqual(['A resistor will overheat']);
  });

  it('explains an open switch, a broken loop and a missing battery', () => {
    const open = circuit(3, [
      cell(0, 2, 1.5),
      resistor(0, 1, 10),
      { id: 's', kind: 'switch', a: 1, b: 2, closed: false },
    ]);
    const w = diagnose(open, solveDC(open));
    expect(w.map((x) => x.title)).toEqual(['No current flows']);
    expect(w[0]!.partIds).toEqual(['s']);
    expect(w[0]!.detail).toContain('switch');
    const broken = circuit(3, [cell(0, 2, 1.5), resistor(0, 1, 10)]);
    expect(diagnose(broken, solveDC(broken))[0]!.detail).toContain('no complete loop');
    expect(titles(circuit(2, [resistor(0, 1, 10)]))).toEqual(['No battery']);
    // A charged capacitor still drives current after the switch cuts the battery off.
    const c = circuit(4, [
      cell(0, 2, 3),
      { id: 's', kind: 'switch', a: 0, b: 1, closed: false },
      { id: 'c', kind: 'capacitor', a: 1, b: 2, capacitance: 1e-3 },
      resistor(1, 2, 100),
    ]);
    const sim = new Simulator(c);
    sim.setCapacitorVoltage('c', 3);
    expect(diagnose(c, sim.step(1e-3)).map((x) => x.title)).toEqual([]);
    expect(titles(circuit(0, []))).toEqual([]);
  });
});
