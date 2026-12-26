/**
 * From a photo to clean ink: resize, even out the light, threshold, mask off
 * the table round the paper, remove specks, measure the pen's width, and
 * hollow out filled shapes so that their outlines become loops.
 */

import {
  components,
  distanceTransform,
  hysteresis,
  inkDarkness,
  paperRegion,
  removeSmall,
  resizeRGBA,
  robustStats,
  type FloatImage,
  type Mask,
  type RGBAImage,
} from './raster';
import { thin } from './skeleton';

export interface Ink {
  /** The working image (resized photo). */
  image: RGBAImage;
  /** Working pixels per original pixel. */
  scale: number;
  /** Ink pixels. */
  mask: Mask;
  /** The sheet of paper, when a table round it is in view. */
  paper: Mask | null;
  /** Ink with filled regions hollowed out (what the skeleton is built from). */
  hollow: Mask;
  /** Distance of every ink pixel from the paper. */
  distance: FloatImage;
  /** One-pixel-wide centre lines. */
  skeleton: Mask;
  /** Median pen width, working pixels. */
  strokeWidth: number;
}

/** Longest side of the working image. Big enough for a ballpoint line to be 2–3 pixels wide on an A5 sheet. */
export const WORKING_SIZE = 1400;

/** Median pen width along the centre lines of the bigger strokes (specks and texture would bias it thin). */
function strokeWidthOf(mask: Mask, dt: FloatImage): number {
  const skel = thin(mask);
  const c = components(skel);
  const widths: number[] = [];
  for (let i = 0; i < skel.data.length; i++)
    if (skel.data[i] && c.sizes[c.labels[i]!]! >= 40) widths.push(2 * dt.data[i]! - 1);
  if (!widths.length) return 2;
  widths.sort((a, b) => a - b);
  return Math.max(1.5, widths[Math.floor(widths.length / 2)]!);
}

export function extractInk(photo: RGBAImage, workingSize = WORKING_SIZE): Ink {
  const image = resizeRGBA(photo, workingSize);
  const scale = image.width / photo.width;
  // Wider than the thickest marker line at this size.
  const window = Math.max(15, Math.round(Math.max(image.width, image.height) / 60));
  const { ink, background } = inkDarkness(image, window);
  const paper = paperRegion(background, 8);
  const stats = robustStats(ink, paper);
  let hi = Math.max(0.2, stats.median + 9 * stats.sigma);
  // How dark the ink itself is: the median of the clearly-inked pixels. Cutting at a fixed
  // fraction of it keeps lines their true width, rather than taking in the blur round them.
  const strong: number[] = [];
  for (let i = 0; i < ink.data.length; i += 2)
    if (ink.data[i]! >= hi && (!paper || paper.data[i])) strong.push(ink.data[i]!);
  strong.sort((a, b) => a - b);
  const contrast = strong[Math.floor(strong.length / 2)] ?? hi;
  hi = Math.max(hi, 0.5 * contrast);
  const lo = Math.max(0.1, stats.median + 4.5 * stats.sigma, 0.38 * contrast);
  let mask = hysteresis(ink, lo, hi, paper);
  mask = removeSmall(mask, 10);
  let dt = distanceTransform(mask);
  let strokeWidth = strokeWidthOf(mask, dt);
  // Specks are anything much smaller than a short dash of the pen.
  mask = removeSmall(mask, Math.max(10, Math.round(strokeWidth * strokeWidth * 2.5)));
  // Fill pinholes inside strokes (bright pixels of noise or paper texture), which would
  // otherwise become tiny loops in the skeleton.
  mask = fillPinholes(mask, Math.max(4, Math.round(strokeWidth * strokeWidth * 0.6)));
  dt = distanceTransform(mask);
  strokeWidth = strokeWidthOf(mask, dt);
  // Hollow anything much thicker than the pen: a filled triangle or a junction dot
  // becomes a ring whose skeleton is a loop.
  const hollow = Uint8Array.from(mask.data);
  const limit = Math.max(2, 1.15 * strokeWidth);
  for (let i = 0; i < hollow.length; i++) if (hollow[i] && dt.data[i]! > limit) hollow[i] = 0;
  const hollowMask = { width: mask.width, height: mask.height, data: hollow };
  return {
    image,
    scale,
    mask,
    paper,
    hollow: hollowMask,
    distance: dt,
    skeleton: thin(hollowMask),
    strokeWidth,
  };
}

/** Fills holes in the ink smaller than `maxSize` pixels. */
function fillPinholes(m: Mask, maxSize: number): Mask {
  const inv = new Uint8Array(m.data.length);
  for (let i = 0; i < inv.length; i++) inv[i] = m.data[i] ? 0 : 1;
  const c = components({ width: m.width, height: m.height, data: inv }, false);
  const out = Uint8Array.from(m.data);
  for (let i = 0; i < out.length; i++) if (!out[i] && c.sizes[c.labels[i]!]! < maxSize) out[i] = 1;
  return { width: m.width, height: m.height, data: out };
}
