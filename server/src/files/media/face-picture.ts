/**
 * How a picture is read before the bundled recogniser searches it for faces.
 *
 * ## The rule (Q-1031)
 *
 *  - Its size comes from the header, which reads no pixel. That is all a face provider of the operator's own needs.
 *  - Pixels are read for the bundled recogniser only: a larger picture is made smaller, to the side in {@link LIMITS}, and each pixel has three
 *    values. The detector looks at a picture of 256 pixels and each face is cut out small, so the rest of a large photo was held and hardly used.
 *  - Making a picture smaller needs all of it at once in some formats. What that can take is counted from the header, and a picture over
 *    the bytes or the pixels in {@link LIMITS} is refused before its pixels are touched, with a reason for the file's record.
 *
 * Boxes are stored as fractions of the picture and the smallest face is a fraction too, so both mean the same at every size. A face's vector
 * does depend a little on the size it was read at.
 */

import sharp, { type Metadata } from 'sharp';

interface FacePictureLimits {
  /** The longer side the recogniser gets, in pixels. The largest input the recogniser would scale by itself has the same side. */
  side: number;
  /** What reading the whole picture may take. A photo of 200 megapixels takes 600 MB, and two jobs run at once in a server of 4 GB. */
  bytes: number;
  /** The most pixels the library reads of any picture. */
  pixels: number;
}

const LIMITS: FacePictureLimits = { side: 3840, bytes: 800_000_000, pixels: 0x3fff ** 2 };

let override: Partial<FacePictureLimits> | null = null;
const limits = (): FacePictureLimits => ({ ...LIMITS, ...override });

/** Lower the limits for a test, or restore them with `null`: a picture over the real ones is too large for a fixture. */
export function setFacePictureLimitsForTest(given: Partial<FacePictureLimits> | null): void { override = given; }

/**
 * A JPEG with a brightness map for HDR screens is read as the ordinary JPEG it also is: the pixels are the same. The library's own reader for these
 * does not say whether the JPEG is progressive, holds the whole photo and writes a large one to the temporary folder, which is small in a container.
 */
sharp.block({ operation: ['VipsForeignLoadUhdr'] });

/** Bytes of one value of a pixel, by the library's name for its kind. One that is not listed counts as the widest. */
const VALUE_BYTES: Readonly<Record<string, number>> = { uchar: 1, char: 1, ushort: 2, short: 2, uint: 4, int: 4, float: 4 };
const WIDEST_VALUE_BYTES = 16;

/**
 * How often the pixels of a format are held while it is read. Beside each stands what was measured, as a multiple of the pixels: how much more memory
 * a picture of 40 or 108 megapixels took than an ordinary JPEG of that size, which is read row by row. No factor is under its figure.
 */
const TIMES_HELD: Readonly<Record<string, number>> = {
  JPEG: 1,              // 0
  JPEG_PROGRESSIVE: 2,  // 2.0: a second time in a form of its own
  PNG: 1,               // 0
  PNG_PROGRESSIVE: 2,   // 1.2: interlaced
  WEBP: 2,              // 0.4
  TIFF: 2,              // 0
  GIF: 4,               // 3.4: with four values for each pixel also where the header says three, and in some files with the frame before it
  HEIF: 7,              // 5.7: an AVIF goes through several forms on its way out of its decoder
  HEIF_USHORT: 5,       // 4.5: with 10 or 12 bits a value it takes 1.4 times an AVIF of 8 bits, while each value counts double
};
/** A format that was not measured counts as the one that is held most often. */
const MOST_TIMES_HELD = Math.max(...Object.values(TIMES_HELD));

/** The most that reading the whole picture holds. */
export function wholeBytes(header: Pick<Metadata, 'format' | 'width' | 'height' | 'channels' | 'depth' | 'isProgressive'>): number {
  const format = header.format.toUpperCase();
  const timesHeld = (header.isProgressive ? TIMES_HELD[`${format}_PROGRESSIVE`] : undefined)
    ?? TIMES_HELD[`${format}_${header.depth.toUpperCase()}`] ?? TIMES_HELD[format] ?? MOST_TIMES_HELD;
  return header.width * header.height * header.channels * (VALUE_BYTES[header.depth] ?? WIDEST_VALUE_BYTES) * timesHeld;
}

export interface PictureSize { width: number; height: number; wholeBytes: number }

const MILLION = 1_000_000;

/** The size of the picture in a file, from its header. Rejects for a file that is no picture. */
export async function pictureSize(file: string): Promise<PictureSize> {
  // The library's own limit is off here because no pixel is read; it stays on in `facePixels`.
  const header = await sharp(file, { limitInputPixels: false }).metadata();
  return { width: header.width, height: header.height, wholeBytes: wholeBytes(header) };
}

/** Why the bundled recogniser does not get this picture, in words for the log and the file's record; null when it does. */
export function tooLargeForFaces(size: PictureSize): string | null {
  const { bytes, pixels } = limits();
  const its = `its ${size.width} x ${size.height} pixels`;
  if (size.width * size.height > pixels) return `${its} are more than the ${Math.floor(pixels / MILLION)} megapixels that are read of a picture`;
  if (size.wholeBytes <= bytes) return null;
  const mb = (n: number): string => `${Math.ceil(n / MILLION)} MB`;
  return `reading ${its} can take ${mb(size.wholeBytes)}, and the limit is ${mb(bytes)}`;
}

/** The pixels for the bundled recogniser: red, green and blue, one byte each, row by row. */
export async function facePixels(file: string): Promise<{ data: Uint8Array; width: number; height: number }> {
  const { side } = limits();
  const { data, info } = await sharp(file)
    .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
    .removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
