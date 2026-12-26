/** One generated test photo with its ground truth, reproducible from a seed. */

import { Random } from '../util/random';
import { drawSchematic, randomHand, type HandStyle } from './draw';
import { pageToImage, randomPhotoOptions, renderPhoto, type Homography, type PhotoOptions } from './photo';
import { layOut, randomSchematic, type Run, type Schematic, type SchematicOptions } from './schematic';
import type { Point } from '../vision/geometry';

export interface Sample {
  seed: number;
  schematic: Schematic;
  hand: HandStyle;
  photo: PhotoOptions;
  homography: Homography;
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
}

export interface Layout {
  nodes: Record<string, Point>;
  runs: Run[];
  junctions: string[];
}

export function makeSample(
  seed: number,
  options: SchematicOptions & {
    photo?: Partial<PhotoOptions>;
    layout?: Layout;
    /** Pass the pixels through a JPEG encoder at this quality, as a phone camera would. */
    jpegQuality?: number;
    encodeJpeg?: (pixels: Uint8ClampedArray, width: number, height: number, quality: number) => Uint8ClampedArray;
  } = {},
): Sample {
  const rng = new Random(seed);
  const schematic = options.layout
    ? layOut(rng, new Map(Object.entries(options.layout.nodes)), options.layout.runs, options.layout.junctions)
    : randomSchematic(rng, options);
  const hand = randomHand(rng);
  const photo = { ...randomPhotoOptions(rng), ...options.photo };
  // People draw bigger symbols with a thicker pen.
  hand.symbolScale *= Math.max(1, photo.penWidth / 0.7);
  hand.penWidth = photo.penWidth;
  const strokes = drawSchematic(rng, schematic, hand);
  const homography = pageToImage(rng, photo);
  let pixels = renderPhoto(rng, strokes, photo, homography);
  if (options.encodeJpeg && options.jpegQuality)
    pixels = options.encodeJpeg(pixels, photo.width, photo.height, options.jpegQuality);
  return { seed, schematic, hand, photo, homography, width: photo.width, height: photo.height, pixels };
}
