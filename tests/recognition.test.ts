import { describe, expect, it } from 'vitest';
import { SAMPLE_SPECS } from '../src/demo/specs';
import { score } from '../src/synth/evaluate';
import { project } from '../src/synth/photo';
import { makeSample } from '../src/synth/sample';
import { pt } from '../src/vision/geometry';
import { recognise } from '../src/vision/recognize';
import { buildLayout } from '../src/vision/netlist';
import { Simulator } from '../src/circuit/solver';
import { CROSSING_LAYOUT, recogniseSample, SAMPLE_IDS } from './samples';

describe('the bundled sample photos', () => {
  it.each(SAMPLE_IDS)('reads %s exactly as it was drawn', (id) => {
    const spec = SAMPLE_SPECS.find((s) => s.id === id)!;
    const drawn = makeSample(spec.seed, { layout: spec, photo: spec.photo });
    const r = recogniseSample(id);
    const sc = score(r, drawn.schematic, (p) => {
      const q = project(drawn.homography, p);
      return pt(q.x * r.scale, q.y * r.scale);
    });
    expect(sc.parts.map((p) => [p.kind, p.found, p.typeRight, p.polarityRight])).toEqual(
      drawn.schematic.symbols.map((s) => [s.kind, true, true, true]),
    );
    expect(sc.extra).toEqual([]);
    expect(sc.netsRight).toBe(true);
    expect(sc.exact).toBe(true);
    for (const p of r.parts) {
      expect(p.confidence).toBeGreaterThan(0);
      expect(p.confidence).toBeLessThanOrEqual(1);
    }
  });

  it('marks junction dots and leaves no loose ends', () => {
    const r = recogniseSample('parallel');
    expect(r.crossings).toEqual([]);
    expect([...r.nodes.values()].some((n) => n.dot)).toBe(true);
    expect(recogniseSample('series').dangling).toEqual([]);
  });
});

describe('wires that cross without a dot', () => {
  it.each([1, 3])('stay apart (seed %i)', (seed) => {
    const s = makeSample(seed, { layout: CROSSING_LAYOUT });
    const r = recognise({ width: s.width, height: s.height, data: s.pixels });
    expect(r.crossings).toHaveLength(2);
    const sc = score(r, s.schematic, (p) => {
      const q = project(s.homography, p);
      return pt(q.x * r.scale, q.y * r.scale);
    });
    expect(sc.netsRight).toBe(true);
    expect(sc.exact).toBe(true);
  });
});

describe('photos with nothing to read', () => {
  const blank = (W: number, H: number, f: (x: number, y: number) => number): ReturnType<typeof recognise> => {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const v = f(x, y);
        data.set([v, v, v * 0.97, 255], (y * W + x) * 4);
      }
    return recognise({ width: W, height: H, data });
  };

  it('finds no parts on blank paper, even with a shadow across it', () => {
    const r = blank(800, 600, (x) => 235 - 60 * Math.max(0, (x - 500) / 300));
    expect(r.parts).toEqual([]);
    expect(r.wires).toEqual([]);
  });

  it('finds no parts in a handful of random specks', () => {
    let seed = 7;
    const rand = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const specks = Array.from({ length: 30 }, () => [rand() * 800, rand() * 600] as const);
    const r = blank(800, 600, (x, y) => (specks.some(([sx, sy]) => Math.hypot(x - sx, y - sy) < 2) ? 60 : 230));
    expect(r.parts).toEqual([]);
  });
});

describe('a held-out synthetic photo', () => {
  it('is read with every part found, in under a few seconds', () => {
    const s = makeSample(5001);
    const r = recognise({ width: s.width, height: s.height, data: s.pixels });
    const sc = score(r, s.schematic, (p) => {
      const q = project(s.homography, p);
      return pt(q.x * r.scale, q.y * r.scale);
    });
    expect(sc.exact).toBe(true);
    expect(r.milliseconds).toBeLessThan(10_000);
  });
});

describe('a batch of generated photos', () => {
  it('always gives a well-formed circuit, and reads most of them exactly', () => {
    let exact = 0;
    const seeds = Array.from({ length: 8 }, (_, k) => 1000 + k);
    for (const seed of seeds) {
      const s = makeSample(seed);
      const r = recognise({ width: s.width, height: s.height, data: s.pixels });
      for (const p of r.parts) {
        expect(p.nodes[0]).not.toBe(p.nodes[1]);
        expect(r.nodes.has(p.nodes[0]) && r.nodes.has(p.nodes[1])).toBe(true);
      }
      for (const w of r.wires) expect(r.nodes.has(w.a) && r.nodes.has(w.b)).toBe(true);
      const sim = new Simulator(buildLayout(r).circuit);
      expect(sim.solveDC().converged).toBe(true);
      const sc = score(r, s.schematic, (p) => {
        const q = project(s.homography, p);
        return pt(q.x * r.scale, q.y * r.scale);
      });
      if (sc.exact) exact++;
    }
    expect(exact).toBeGreaterThanOrEqual(4);
  }, 180_000);
});
