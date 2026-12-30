/**
 * How a picture is read before the bundled recogniser searches it for faces.
 *
 * ## The rule (Q-1031)
 *
 *  - Its size comes from the header, which reads no pixel. That is all a face provider of the operator's own needs.
 *  - Pixels are read for the bundled recogniser only: a larger picture is made smaller, to the side in {@link LIMITS}, and each pixel has three
 *    values. The detector looks at a picture of 256 pixels and each face is cut out small, so the rest of a large photo was held and hardly used.
 *  - Making a picture smaller needs all of it at once in some formats. What that can take is counted from the header, and a picture over
 *    the bytes in {@link LIMITS} is refused before its pixels are touched.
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
}

const LIMITS: FacePictureLimits = { side: 3840, bytes: 800_000_000 };

let override: Partial<FacePictureLimits> | null = null;
const limits = (): FacePictureLimits => ({ ...LIMITS, ...override });

/** Lower the limits for a test, or restore them with `null`: a picture over the real ones is too large for a fixture. */
export function setFacePictureLimitsForTest(given: Partial<FacePictureLimits> | null): void { override = given; }

/** Bytes of one value of a pixel, by the library's name for its kind. One that is not listed counts as the widest. */
const VALUE_BYTES: Readonly<Record<string, number>> = { uchar: 1, char: 1, ushort: 2, short: 2, uint: 4, int: 4, float: 4 };
const WIDEST_VALUE_BYTES = 8;

/**
 * The most that reading the whole picture holds. A PNG and an ordinary JPEG hold the picture at most once; a progressive JPEG and every other
 * format can hold it a second time in a form of their own. A JPEG with a brightness map for HDR screens counts as progressive: the library
 * opens it another way and then never says that it is.
 */
export function wholeBytes(header: Pick<Metadata, 'format' | 'width' | 'height' | 'channels' | 'depth' | 'isProgressive' | 'gainMap'>): number {
  const timesHeld = header.format === 'png' || (header.format === 'jpeg' && !header.isProgressive && !header.gainMap) ? 1 : 2;
  return header.width * header.height * header.channels * (VALUE_BYTES[header.depth] ?? WIDEST_VALUE_BYTES) * timesHeld;
}

export interface PictureSize { width: number; height: number; wholeBytes: number }

/** The size of the picture in a file, from its header. Rejects for a file that is no picture. */
export async function pictureSize(file: string): Promise<PictureSize> {
  // The library's own limit is off here because no pixel is read; it stays on in `facePixels`.
  const header = await sharp(file, { limitInputPixels: false }).metadata();
  return { width: header.width, height: header.height, wholeBytes: wholeBytes(header) };
}

/** Why the bundled recogniser does not get this picture, in words for the log; null when it does. */
export function tooLargeForFaces(size: PictureSize): string | null {
  const most = limits().bytes;
  if (size.wholeBytes <= most) return null;
  const mb = (bytes: number): string => `${Math.ceil(bytes / 1_000_000)} MB`;
  return `reading its ${size.width} x ${size.height} pixels can take ${mb(size.wholeBytes)}, and the limit is ${mb(most)}`;
}

/** The pixels for the bundled recogniser: red, green and blue, one byte each, row by row. */
export async function facePixels(file: string): Promise<{ data: Uint8Array; width: number; height: number }> {
  const { side } = limits();
  const { data, info } = await sharp(file)
    .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
    .removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
