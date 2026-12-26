// Recognises one generated photo and writes an annotated JPEG next to it:
// tsx scripts/debug-recognise.ts <seed> [out.jpg]
import jpeg from 'jpeg-js';
import { writeFileSync } from 'node:fs';
import { project } from '../src/synth/photo';
import { recognise } from '../src/vision/recognize';
import { score } from '../src/synth/evaluate';
import { pt, type Point } from '../src/vision/geometry';
import { makeSample } from '../src/synth/sample';

import { SAMPLE_SPECS } from '../src/demo/specs';
import { jpegRoundTrip } from './lib/jpeg';
const arg = process.argv[2] ?? '1';
const spec = SAMPLE_SPECS.find((x) => x.id === arg);
const seed = spec ? spec.seed : Number(arg);
const q = Number(process.env.JPEG ?? 0);
const sample = spec
  ? makeSample(spec.seed, { layout: spec, photo: spec.photo, jpegQuality: q, encodeJpeg: jpegRoundTrip })
  : makeSample(seed, { jpegQuality: q, encodeJpeg: jpegRoundTrip });
const r = recognise({ width: sample.width, height: sample.height, data: sample.pixels });
const toImage = (p: Point): Point => {
  const q = project(sample.homography, p);
  return pt(q.x * r.scale, q.y * r.scale);
};
const sc = score(r, sample.schematic, toImage);
const W = r.width;
const H = r.height;
const px = Uint8ClampedArray.from(r.image.data);
for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) px[4 * i + c] = 255 - (255 - px[4 * i + c]!) * 0.35;
const plot = (x: number, y: number, rgb: [number, number, number], rad = 1): void => {
  for (let dy = -rad; dy <= rad; dy++)
    for (let dx = -rad; dx <= rad; dx++) {
      const xx = Math.round(x + dx);
      const yy = Math.round(y + dy);
      if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
      const i = yy * W + xx;
      px[4 * i] = rgb[0];
      px[4 * i + 1] = rgb[1];
      px[4 * i + 2] = rgb[2];
    }
};
const line = (a: Point, b: Point, rgb: [number, number, number], rad = 1): void => {
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)));
  for (let k = 0; k <= n; k++) plot(a.x + ((b.x - a.x) * k) / n, a.y + ((b.y - a.y) * k) / n, rgb, rad);
};
const colours: Record<string, [number, number, number]> = {
  cell: [220, 0, 0],
  resistor: [230, 120, 0],
  lamp: [200, 180, 0],
  led: [200, 0, 200],
  diode: [120, 0, 200],
  switch: [0, 150, 220],
  capacitor: [0, 100, 100],
};
for (const w of r.wires)
  for (let k = 1; k < w.pts.length; k++) line(w.pts[k - 1]!, w.pts[k]!, w.bridged ? [255, 0, 255] : [0, 170, 0]);
for (const p of r.parts) {
  for (const st of p.strokes) for (let k = 1; k < st.length; k++) line(st[k - 1]!, st[k]!, colours[p.kind]!, 1);
  plot(p.terminals[0].x, p.terminals[0].y, [255, 0, 0], 3);
  plot(p.terminals[1].x, p.terminals[1].y, [0, 0, 255], 3);
}
for (const d of r.dangling) plot(d.x, d.y, [255, 140, 0], 4);
for (const c of r.crossings) plot(c.p.x, c.p.y, [0, 0, 0], 4);
for (const m of r.ignoredMarks) for (let k = 1; k < m.length; k++) line(m[k - 1]!, m[k]!, [150, 150, 150]);
writeFileSync(
  process.argv[3] ?? `/tmp/rec-${arg}.jpg`,
  jpeg.encode({ data: Buffer.from(px.buffer), width: W, height: H }, 85).data,
);
console.log(
  JSON.stringify({
    seed,
    w: r.strokeWidth.toFixed(2),
    ms: Math.round(r.milliseconds),
    exact: sc.exact,
    nets: sc.netsRight,
    parts: sc.parts
      .map((p) => `${p.kind}${p.found ? (p.typeRight ? (p.polarityRight ? '✓' : '±') : `→${p.detectedKind}`) : '✗'}`)
      .join(' '),
    extra: sc.extra.map((p) => p.kind).join(','),
    dangling: r.dangling.length,
  }),
);
