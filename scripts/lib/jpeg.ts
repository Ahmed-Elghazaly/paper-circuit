import jpeg from 'jpeg-js';
/** JPEG round trip for realistic test photos. */
export function jpegRoundTrip(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  quality: number,
): Uint8ClampedArray {
  const enc = jpeg.encode(
    { data: Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength), width, height },
    quality,
  );
  const dec = jpeg.decode(enc.data, { useTArray: true, formatAsRGBA: true });
  return new Uint8ClampedArray(dec.data.buffer, dec.data.byteOffset, dec.data.byteLength);
}
