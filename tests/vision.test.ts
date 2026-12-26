import { describe, expect, it } from 'vitest';
import {
  angleBetween,
  centroid,
  convexHull,
  fitLine,
  largestTriangle,
  lineAngle,
  minAreaRect,
  pointAlong,
  polygonArea,
  polylineDistance,
  pt,
  resample,
  rotate,
  segmentDistance,
  simplify,
  turn,
  unit,
} from '../src/vision/geometry';
import { Graph, faces, skeletonGraph } from '../src/vision/graph';
import {
  closing,
  components,
  distanceTransform,
  fillHoles,
  hysteresis,
  inkDarkness,
  paperRegion,
  removeSmall,
  resizeRGBA,
  robustStats,
  type Mask,
} from '../src/vision/raster';
import { crossingNumber, neighbourCount, thin } from '../src/vision/skeleton';
import { closeTinyGaps, tidy } from '../src/vision/recognize';

/** A mask with thick lines drawn on it. */
function drawMask(W: number, H: number, lines: [number, number, number, number][], radius: number): Mask {
  const data = new Uint8Array(W * H);
  for (const [x0, y0, x1, y1] of lines) {
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const d = segmentDistance(pt(x + 0.5, y + 0.5), pt(x0, y0), pt(x1, y1)).d;
        if (d <= radius) data[y * W + x] = 1;
      }
  }
  return { width: W, height: H, data };
}

describe('geometry', () => {
  it('measures angles, turns and distances', () => {
    expect(angleBetween(pt(1, 0), pt(0, 1))).toBeCloseTo(Math.PI / 2);
    expect(lineAngle(pt(1, 0), pt(-1, 0.001))).toBeLessThan(0.01);
    expect(turn(pt(1, 0), pt(0, 1))).toBeCloseTo(Math.PI / 2);
    expect(turn(pt(1, 0), pt(0, -1))).toBeCloseTo(-Math.PI / 2);
    expect(segmentDistance(pt(5, 3), pt(0, 0), pt(10, 0))).toEqual({ d: 3, t: 0.5 });
    expect(polylineDistance(pt(10, 5), [pt(0, 0), pt(10, 0), pt(10, 10)]).d).toBeCloseTo(0);
    expect(unit(pt(0, 0))).toEqual(pt(1, 0));
    const r = rotate(pt(1, 0), Math.PI / 2);
    expect(r.x).toBeCloseTo(0);
    expect(r.y).toBeCloseTo(1);
  });

  it('simplifies a polyline and keeps its corners', () => {
    const line = [pt(0, 0), pt(1, 0.05), pt(2, 0), pt(3, 1), pt(4, 2)];
    expect(simplify(line, 0.2)).toEqual([0, 2, 4]);
    expect(simplify([pt(0, 0), pt(1, 1)], 1)).toEqual([0, 1]);
  });

  it('finds hulls, areas, enclosing rectangles and inscribed triangles', () => {
    const square = [pt(0, 0), pt(4, 0), pt(4, 4), pt(0, 4), pt(2, 2)];
    const hull = convexHull(square);
    expect(hull).toHaveLength(4);
    expect(Math.abs(polygonArea(hull))).toBeCloseTo(16);
    const rect = minAreaRect(convexHull([pt(0, 0), pt(10, 0), pt(10, 2), pt(0, 2)]));
    expect(rect.area).toBeCloseTo(20);
    expect(Math.max(rect.width, rect.height)).toBeCloseTo(10);
    const tilted = minAreaRect(convexHull([pt(0, 0), pt(7.07, 7.07), pt(5.66, 8.49), pt(-1.41, 1.41)]));
    expect(tilted.area).toBeCloseTo(20, 0);
    const tri = largestTriangle(convexHull([pt(0, 0), pt(6, 0), pt(3, 5)]));
    expect(tri.area).toBeCloseTo(15);
    expect(centroid([pt(0, 0), pt(2, 4)])).toEqual(pt(1, 2));
    expect(minAreaRect([pt(0, 0)]).area).toBe(Infinity);
  });

  it('fits lines and walks along polylines', () => {
    const f = fitLine([pt(0, 1), pt(1, 1), pt(2, 1), pt(3, 1)]);
    expect(lineAngle(f.dir, pt(1, 0))).toBeLessThan(1e-9);
    expect(f.rms).toBeCloseTo(0);
    expect(f.length).toBeCloseTo(3);
    expect(pointAlong([pt(0, 0), pt(10, 0)], 4)).toEqual(pt(4, 0));
    expect(pointAlong([pt(0, 0), pt(10, 0)], 40)).toEqual(pt(10, 0));
    expect(resample([pt(0, 0), pt(10, 0)], 2.5)).toHaveLength(5);
  });
});

describe('raster operations', () => {
  it('computes the exact Euclidean distance transform', () => {
    const m = drawMask(20, 20, [[2, 10, 18, 10]], 2.1);
    const d = distanceTransform(m);
    expect(d.data[10 * 20 + 10]).toBeCloseTo(2);
    expect(d.data[0]).toBe(0);
  });

  it('closes thin dark lines but keeps wide dark areas and steps', () => {
    const row = Float32Array.from([9, 9, 9, 1, 9, 9, 9, 9, 2, 2, 2, 9]);
    expect(Array.from(closing(row, 12, 1, 3))).toEqual([9, 9, 9, 9, 9, 9, 9, 9, 2, 2, 2, 9]);
  });

  it('turns uneven light into even ink darkness', () => {
    const W = 60;
    const H = 40;
    const data = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const light = 120 + 2 * x; // a strong gradient
        const ink = x === 30 || x === 31 ? 0.3 : 1;
        const i = (y * W + x) * 4;
        data[i] = data[i + 1] = data[i + 2] = light * ink;
        data[i + 3] = 255;
      }
    const { ink, background } = inkDarkness({ width: W, height: H, data }, 9);
    expect(ink.data[20 * W + 30]).toBeCloseTo(0.7, 1);
    expect(ink.data[20 * W + 5]).toBeLessThan(0.02);
    expect(ink.data[20 * W + 55]).toBeLessThan(0.02);
    expect(background.data[20 * W + 30]).toBeGreaterThan(170);
  });

  it('finds the paper on a darker table, and nothing when paper fills the frame', () => {
    const W = 200;
    const H = 160;
    const bg = new Float32Array(W * H);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) bg[y * W + x] = x > 30 && x < 170 && y > 25 && y < 135 ? 230 - 0.2 * x : 90;
    const m = paperRegion({ width: W, height: H, data: bg }, 8)!;
    expect(m).not.toBeNull();
    expect(m.data[80 * W + 100]).toBe(1);
    expect(m.data[5 * W + 5]).toBe(0);
    const flat = new Float32Array(W * H).fill(220);
    expect(paperRegion({ width: W, height: H, data: flat }, 8)).toBeNull();
  });

  it('thresholds with hysteresis, labels components, fills holes and removes specks', () => {
    const W = 10;
    const ink = new Float32Array(W);
    ink.set([0, 0.15, 0.5, 0.15, 0, 0, 0.15, 0.15, 0, 0]);
    const m = hysteresis({ width: W, height: 1, data: ink }, 0.1, 0.4, null);
    expect(Array.from(m.data)).toEqual([0, 1, 1, 1, 0, 0, 0, 0, 0, 0]);
    const ring = drawMask(
      20,
      20,
      [
        [4, 4, 15, 4],
        [15, 4, 15, 15],
        [15, 15, 4, 15],
        [4, 15, 4, 4],
      ],
      1,
    );
    const filled = fillHoles(ring);
    expect(filled.data[10 * 20 + 10]).toBe(1);
    const c = components(ring);
    expect(c.sizes).toHaveLength(1);
    expect(c.boxes[0]).toEqual([3, 3, 15, 15]);
    const speck = { width: 5, height: 1, data: Uint8Array.from([1, 0, 0, 1, 1]) };
    expect(Array.from(removeSmall(speck, 2).data)).toEqual([0, 0, 0, 1, 1]);
    expect(components(speck, false).sizes).toEqual([1, 2]);
  });

  it('resizes by averaging areas and leaves small images alone', () => {
    const data = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < 16; i++) data.set([i < 8 ? 0 : 200, 0, 0, 255], i * 4);
    const small = resizeRGBA({ width: 4, height: 4, data }, 2);
    expect(small.width).toBe(2);
    expect(small.data[0]).toBe(0);
    expect(small.data[2 * 4 * 1]).toBe(200);
    const same = { width: 4, height: 4, data };
    expect(resizeRGBA(same, 10)).toBe(same);
  });

  it('gives robust statistics that ignore a few strong outliers', () => {
    const vals = new Float32Array(1000).map((_, i) => (i % 100 === 0 ? 0.9 : 0.01 * (i % 3)));
    const st = robustStats({ width: 1000, height: 1, data: vals }, null, 1);
    expect(st.median).toBeCloseTo(0.01);
    expect(st.sigma).toBeLessThan(0.02);
  });
});

describe('thinning and the skeleton graph', () => {
  it('thins a thick line to a connected one-pixel line', () => {
    const m = drawMask(40, 20, [[4, 10, 36, 10]], 3);
    const s = thin(m);
    const c = components(s);
    expect(c.sizes).toHaveLength(1);
    let maxNeighbours = 0;
    for (let i = 0; i < s.data.length; i++)
      if (s.data[i]) maxNeighbours = Math.max(maxNeighbours, neighbourCount(s.data, 40, i));
    expect(maxNeighbours).toBeLessThanOrEqual(2);
  });

  it('counts branches round a pixel', () => {
    const W = 5;
    const img = new Uint8Array(25);
    for (const i of [7, 12, 11, 13]) img[i] = 1; // a T
    expect(crossingNumber(img, W, 12)).toBe(3);
    expect(crossingNumber(img, W, 7)).toBe(1);
  });

  it('builds a graph with a junction for a T and a four-way node for a cross', () => {
    const t = skeletonGraph(
      thin(
        drawMask(
          60,
          60,
          [
            [5, 20, 55, 20],
            [30, 20, 30, 55],
          ],
          2.5,
        ),
      ),
    );
    tidy(t, 5);
    const degrees = [...t.nodes.keys()].map((n) => t.degree(n)).sort();
    expect(degrees).toEqual([1, 1, 1, 3]);
    const x = skeletonGraph(
      thin(
        drawMask(
          60,
          60,
          [
            [5, 30, 55, 30],
            [30, 5, 30, 55],
          ],
          2.5,
        ),
      ),
    );
    tidy(x, 5);
    expect([...x.nodes.keys()].map((n) => x.degree(n)).sort()).toEqual([1, 1, 1, 1, 4]);
  });

  it('turns a ring into a loop with a face, and a dot into a junction', () => {
    const ring: [number, number, number, number][] = [];
    for (let k = 0; k < 24; k++) {
      const a = (2 * Math.PI * k) / 24;
      const b = (2 * Math.PI * (k + 1)) / 24;
      ring.push([40 + 20 * Math.cos(a), 40 + 20 * Math.sin(a), 40 + 20 * Math.cos(b), 40 + 20 * Math.sin(b)]);
    }
    const g = skeletonGraph(thin(drawMask(80, 80, ring, 2)));
    const f = faces(g, 4);
    expect(f).toHaveLength(1);
    expect(f[0]!.area).toBeGreaterThan(1000);
  });

  it('closes a tiny gap between a line end and the line it was meant to meet', () => {
    const g = skeletonGraph(
      thin(
        drawMask(
          60,
          60,
          [
            [5, 20, 55, 20],
            [30, 27, 30, 55],
          ],
          2,
        ),
      ),
    );
    tidy(g, 4);
    expect([...g.nodes.keys()].some((n) => g.degree(n) === 3)).toBe(false);
    closeTinyGaps(g, 4);
    expect([...g.nodes.keys()].some((n) => g.degree(n) === 3)).toBe(true);
  });
});

describe('faces of a plane graph', () => {
  const ring = (reverse: boolean): Graph => {
    const g = new Graph();
    const a = g.addNode(pt(0, 0));
    const b = g.addNode(pt(10, 0));
    g.addEdge(a.id, b.id, [pt(0, 0), pt(10, 0)]);
    const loop = Array.from({ length: 25 }, (_, k) => {
      const t = Math.PI + (2 * Math.PI * k) / 24;
      return pt(13 + 3 * Math.cos(t), 3 * Math.sin(t));
    });
    loop[0] = pt(10, 0);
    loop[24] = pt(10, 0);
    g.addEdge(b.id, b.id, reverse ? loop.reverse() : loop);
    return g;
  };

  it('finds the inside of a self-loop whichever way round it was traced', () => {
    for (const reverse of [false, true]) {
      const f = faces(ring(reverse), 2);
      expect(f).toHaveLength(1);
      expect(f[0]!.area).toBeCloseTo(Math.PI * 9, 0);
    }
  });

  it('finds a square with a tail and leaves out the outer face', () => {
    const g = new Graph();
    const n = [pt(0, 0), pt(10, 0), pt(10, 10), pt(0, 10)].map((p) => g.addNode(p));
    for (let k = 0; k < 4; k++) g.addEdge(n[k]!.id, n[(k + 1) % 4]!.id, [n[k]!.p, n[(k + 1) % 4]!.p]);
    const tail = g.addNode(pt(-5, 0));
    g.addEdge(tail.id, n[0]!.id, [tail.p, n[0]!.p]);
    const f = faces(g, 2);
    expect(f).toHaveLength(1);
    expect(f[0]!.area).toBeCloseTo(100);
  });

  it('merges, splits, dissolves and clones', () => {
    const g = new Graph();
    const a = g.addNode(pt(0, 0));
    const b = g.addNode(pt(5, 0));
    const c = g.addNode(pt(10, 0));
    const e1 = g.addEdge(a.id, b.id, [pt(0, 0), pt(5, 0)]);
    g.addEdge(b.id, c.id, [pt(5, 0), pt(10, 0)]);
    expect(g.dissolve(b.id)).toBe(true);
    expect(g.edges.size).toBe(1);
    expect(g.edges.has(e1.id)).toBe(false);
    const e = [...g.edges.values()][0]!;
    const m = g.split(e, 1);
    expect(g.degree(m.id)).toBe(2);
    const copy = g.clone();
    expect(copy.edges.size).toBe(2);
    g.mergeNodes(a.id, m.id);
    expect(g.nodes.has(m.id)).toBe(false);
    expect(copy.nodes.has(m.id)).toBe(true);
    expect(g.dissolve(a.id)).toBe(false);
  });
});
