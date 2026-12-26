import { describe, expect, it } from 'vitest';
import { amps, farads, ohms, parseValue, siPrefix, volts, watts } from '../src/app/units';

describe('reading values', () => {
  it.each([
    ['220', 220],
    ['220R', 220],
    ['2R2', 2.2],
    ['4.7k', 4700],
    ['4k7', 4700],
    ['4K7', 4700],
    ['2M2', 2.2e6],
    ['1M', 1e6],
    ['1m', 1e-3],
    ['470u', 470e-6],
    ['470µF', 470e-6],
    ['100nF', 100e-9],
    ['10pF', 10e-12],
    ['9 V', 9],
    ['0.25W', 0.25],
    ['1.5e3', 1500],
    ['.5', 0.5],
    ['330 ohms', 330],
    ['330Ω', 330],
    ['20mA', 0.02],
  ])('%s → %d', (text, value) => {
    expect(parseValue(text)).toBeCloseTo(value, 15);
  });

  it.each(['', 'abc', 'k', '4k7k', '1..2'])('rejects %j', (text) => {
    expect(parseValue(text)).toBeNaN();
  });
});

describe('writing values', () => {
  it('uses three significant figures and the right prefix', () => {
    expect(siPrefix(4700)).toBe('4.7 k');
    expect(siPrefix(999.9)).toBe('1 k');
    expect(siPrefix(0.02)).toBe('20 m');
    expect(siPrefix(-1.5)).toBe('-1.5 ');
    expect(siPrefix(3.3e-11)).toBe('33 p');
    expect(siPrefix(0)).toBe('0 ');
    expect(siPrefix(Infinity)).toBe('0 ');
    expect(ohms(2.2e6)).toBe('2.2 MΩ');
    expect(farads(470e-6)).toBe('470 µF');
    expect(volts(1.5)).toBe('1.5 V');
    expect(amps(1e-12)).toBe('0 A');
    expect(amps(0.0153)).toBe('15.3 mA');
    expect(watts(0)).toBe('0 W');
    expect(watts(0.125)).toBe('125 mW');
    expect(siPrefix(2.5e-9)).toBe('2.5 n');
  });
});
