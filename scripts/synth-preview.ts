// Writes one generated photo to a JPEG for a visual check: tsx scripts/synth-preview.ts <seed> <out.jpg>
import jpeg from 'jpeg-js';
import { writeFileSync } from 'node:fs';
import { Random } from '../src/util/random';
import { randomSchematic } from '../src/synth/schematic';
import { drawSchematic, randomHand } from '../src/synth/draw';
import { pageToImage, randomPhotoOptions, renderPhoto } from '../src/synth/photo';

const seed = Number(process.argv[2] ?? 1);
const rng = new Random(seed);
const schematic = randomSchematic(rng);
const hand = randomHand(rng);
const strokes = drawSchematic(rng, schematic, hand);
const opts = randomPhotoOptions(rng);
const h = pageToImage(rng, opts);
const px = renderPhoto(rng, strokes, opts, h);
const out = jpeg.encode({ data: Buffer.from(px.buffer), width: opts.width, height: opts.height }, 85);
writeFileSync(process.argv[3] ?? `/tmp/synth-${seed}.jpg`, out.data);
console.log(seed, opts.ink.name, opts.penWidth.toFixed(2), schematic.symbols.map((s) => s.kind).join(','));
