import { describe, expect, it } from 'vitest';
import { Session, type SampleSymbol } from '../src/app/session';
import { makeSample } from '../src/synth/sample';
import { recognise } from '../src/vision/recognize';
import { buildLayout, defaultSettings, emptyEdits, partFromSettings } from '../src/vision/netlist';
import { CROSSING_LAYOUT, recogniseSample, sampleMeta } from './samples';

function sampleSession(id: string): Session {
  const r = recogniseSample(id);
  const s = new Session(r);
  s.applySample(sampleMeta(id).symbols as SampleSymbol[], (p) => ({ x: p.x * r.scale, y: p.y * r.scale }));
  return s;
}

const partOfKind = (s: Session, kind: string): string => s.recognition.parts.find((p) => p.kind === kind)!.id;

describe('a session on the LED sample', () => {
  it('applies the sample values and lights the LED at a safe current', () => {
    const s = sampleSession('led');
    const led = partOfKind(s, 'led');
    const res = partOfKind(s, 'resistor');
    expect(s.settings(res).resistance).toBe(150);
    const i = s.solution.parts.get(led)!.current;
    // 4.5 V across 150 Ω, 0.45 Ω of cells and a red LED near 2 V: about 16–17 mA.
    expect(i).toBeGreaterThan(0.015);
    expect(i).toBeLessThan(0.018);
    expect(s.warnings).toEqual([]);
  });

  it('warns once the resistor is made too small, and stops when it is removed', () => {
    const s = sampleSession('led');
    const res = partOfKind(s, 'resistor');
    s.update(res, { resistance: 10 });
    expect(s.warnings.map((w) => w.title)).toContain('The LED will burn out');
    s.update(res, { removed: true });
    expect(s.circuit.parts.some((p) => p.id === res)).toBe(false);
    expect(s.warnings.map((w) => w.title)).toEqual(['No current flows']);
  });

  it('turns the LED round and changes a part into another kind', () => {
    const s = sampleSession('led');
    const led = partOfKind(s, 'led');
    s.update(led, { flipped: true });
    expect(s.warnings.map((w) => w.title)).toEqual(['An LED is the wrong way round']);
    s.changeKind(led, 'lamp');
    expect(s.settings(led).kind).toBe('lamp');
    expect(s.settings(led).flipped).toBe(true);
    expect(s.circuit.parts.find((p) => p.id === led)!.kind).toBe('lamp');
    expect(() => s.part('nope')).toThrow();
  });
});

describe('switches, wires and capacitors', () => {
  it('closes and opens the timer switch, and the capacitor charges in time', () => {
    const s = sampleSession('timer');
    expect(s.dynamic).toBe(true);
    const sw = partOfKind(s, 'switch');
    const cap = partOfKind(s, 'capacitor');
    const v0 = s.solution.parts.get(cap)!.voltage;
    s.toggleSwitch(sw);
    expect(s.settings(sw).closed).toBe(
      !sampleMeta('timer').symbols.some((y) => y.kind === 'switch' && y.settings.closed),
    );
    const t0 = s.time;
    expect(s.advance(0.5)).toBe(true);
    expect(s.time).toBeCloseTo(t0 + 0.5, 9);
    expect(s.solution.parts.get(cap)!.voltage).not.toBeCloseTo(v0, 3);
    expect(s.advance(0)).toBe(false);
    s.toggleSwitch(partOfKind(s, 'capacitor')); // not a switch: nothing happens
  });

  it('removes a wire, breaking the loop, and draws it back', () => {
    const s = sampleSession('series');
    const w = s.recognition.wires[0]!;
    s.removeWire(w.id);
    expect(s.warnings.map((x) => x.title)).toContain('No current flows');
    s.addWire(w.a, w.b);
    expect(s.warnings.map((x) => x.title)).not.toContain('No current flows');
    const count = s.circuit.wires.length;
    s.addWire(w.a, w.a);
    expect(s.circuit.wires.length).toBe(count);
    s.removeWire(s.edits.addedWires[0]!.id);
    expect(s.edits.addedWires).toEqual([]);
  });

  it('joins two crossing loops when the user says the crossing is connected', () => {
    const drawn = makeSample(1, { layout: CROSSING_LAYOUT });
    const r = recognise({ width: drawn.width, height: drawn.height, data: drawn.pixels });
    const s = new Session(r);
    const nets = (): number => new Set(buildLayout(r, s.edits).circuit.wires.flatMap((w) => [w.a, w.b])).size;
    const before = nets();
    s.toggleCrossing(r.crossings[0]!.node);
    expect(s.edits.joinedCrossings.has(r.crossings[0]!.node)).toBe(true);
    expect(s.layout.pointPosition.length).toBe(buildLayout(r).pointPosition.length - 1);
    expect(nets()).toBeLessThan(before);
    s.toggleCrossing(r.crossings[0]!.node);
    expect(s.edits.joinedCrossings.size).toBe(0);
  });
});

describe('building the circuit from the recognition', () => {
  it('gives every recognised part sensible starting values', () => {
    const r = recogniseSample('parallel');
    const layout = buildLayout(r, emptyEdits());
    expect(layout.circuit.parts).toHaveLength(r.parts.length);
    for (const p of r.parts) {
      const s = defaultSettings(p, r.parts);
      expect(s.kind).toBe(p.kind);
      const built = partFromSettings(p.id, 0, 1, s, p.cells ?? 1);
      expect(built.kind).toBe(p.kind);
    }
    const flipped = partFromSettings('x', 3, 4, { kind: 'diode', flipped: true });
    expect([flipped.a, flipped.b]).toEqual([4, 3]);
    for (const kind of ['cell', 'resistor', 'lamp', 'led', 'switch', 'capacitor'] as const)
      expect(partFromSettings('x', 0, 1, { kind, flipped: false }).kind).toBe(kind);
  });
});
