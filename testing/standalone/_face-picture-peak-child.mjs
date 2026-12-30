/**
 * The processes `a-large-picture-is-made-smaller-before-faces-are-searched.test.js` runs `facePixels` in. Not a test.
 *
 *  - `peak <folder> <kind>`: how much memory a large picture of that kind takes, as JSON: `grewMb` is what it took more than a small one, and
 *    `countedMb` what is counted for it from its header. A process of its own, because a process's peak only rises. The pictures are written by
 *    another process, so their pixels are not part of the measurement, and the small one is read first, so what the library loads lazily is behind it.
 *  - `read <file> [map-reader]`: the size a picture is read at, or the failure in words, in the environment the caller gives. What the library may
 *    write to the temporary folder is asked once in a process. With `map-reader` the library uses its own reader for a brightness map.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { ownPeakKb } from './_own-peak.mjs';

const [act, where, what] = process.argv.slice(2);
/** The large picture of each kind: its sides, and how it is written. */
const LARGE = {
  jpeg: [8000, 8000, (picture) => picture.jpeg()],
  avif: [4000, 2500, (picture) => picture.avif({ effort: 0 })],
  'avif-10-bit': [4000, 2500, (picture) => picture.avif({ effort: 0, bitdepth: 10 })],
  'avif-12-bit': [4000, 2500, (picture) => picture.avif({ effort: 0, bitdepth: 12 })],
};
const file = (size) => path.join(where, `peak-${what}-${size}`);
const facePicture = () => import('../../server/dist/files/media/face-picture.js');

if (act === 'write') {
  const [width, height, as] = LARGE[what];
  const flat = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 120, g: 130, b: 140 } } });
  await as(flat(64, 64)).toFile(file('small'));
  await as(flat(width, height)).toFile(file('large'));
} else if (act === 'peak') {
  execFileSync(process.execPath, [fileURLToPath(import.meta.url), 'write', where, what], { timeout: 60_000 });
  const { facePixels, pictureSize } = await facePicture();
  await facePixels(file('small'));
  const before = ownPeakKb();
  const read = await facePixels(file('large'));
  const grewMb = Math.round((ownPeakKb() - before) / 1024);
  const { width, height, wholeBytes } = await pictureSize(file('large'));
  if (read.width !== 3840 || read.height !== Math.round(3840 * height / width)) throw new Error(`the picture came at ${read.width} x ${read.height}`);
  process.stdout.write(JSON.stringify({ grewMb, countedMb: Math.round(wholeBytes / 1024 / 1024) }));
} else {
  const { facePixels } = await facePicture();
  if (what === 'map-reader') sharp.unblock({ operation: ['VipsForeignLoadUhdr'] });
  process.stdout.write(await facePixels(where).then(({ width, height }) => `${width} x ${height}`, (err) => `not read: ${err.message}`));
}
