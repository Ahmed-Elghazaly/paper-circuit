// Renders the bundled sample photos and their metadata.
// Usage: npx tsx scripts/make-samples.ts
// Writes public/samples/<id>.jpg and src/demo/samples.json, then checks that each
// JPEG, decoded again, is recognised exactly.
import jpeg from 'jpeg-js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { SAMPLE_SPECS } from '../src/demo/specs';
import { makeSample } from '../src/synth/sample';
import { project } from '../src/synth/photo';
import { recognise } from '../src/vision/recognize';
import { score } from '../src/synth/evaluate';
import { pt } from '../src/vision/geometry';

mkdirSync('public/samples', { recursive: true });
const meta = [];
let allExact = true;
for (const spec of SAMPLE_SPECS) {
  const s = makeSample(spec.seed, { layout: spec, photo: spec.photo });
  const file = `samples/${spec.id}.jpg`;
  const encoded = jpeg.encode({ data: Buffer.from(s.pixels.buffer), width: s.width, height: s.height }, 86);
  writeFileSync(`public/${file}`, encoded.data);
  const decoded = jpeg.decode(readFileSync(`public/${file}`), { useTArray: true, formatAsRGBA: true });
  const r = recognise({ width: decoded.width, height: decoded.height, data: decoded.data });
  const sc = score(r, s.schematic, (p) => {
    const q = project(s.homography, p);
    return pt(q.x * r.scale, q.y * r.scale);
  });
  allExact &&= sc.exact;
  console.log(
    spec.id,
    sc.exact ? 'exact' : 'NOT EXACT',
    sc.parts
      .map((p) => `${p.kind}${p.found ? (p.typeRight ? (p.polarityRight ? '✓' : '±') : `→${p.detectedKind}`) : '✗'}`)
      .join(' '),
    `extra=${sc.extra.length}`,
    `${Math.round(r.milliseconds)} ms`,
  );
  meta.push({
    id: spec.id,
    title: spec.title,
    blurb: spec.blurb,
    file,
    width: s.width,
    height: s.height,
    ink: s.photo.ink.name,
    symbols: s.schematic.symbols.map((y, i) => {
      const a = project(s.homography, y.a);
      const b = project(s.homography, y.b);
      return {
        kind: y.kind,
        a: { x: Math.round(a.x * 10) / 10, y: Math.round(a.y * 10) / 10 },
        b: { x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10 },
        settings: spec.settings[i] ?? {},
      };
    }),
  });
}
writeFileSync('src/demo/samples.json', JSON.stringify(meta, null, 2) + '\n');
if (!allExact) {
  console.error('Some samples are not recognised exactly; change their seeds.');
  process.exitCode = 1;
}
