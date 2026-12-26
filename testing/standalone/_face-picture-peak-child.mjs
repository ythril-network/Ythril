/**
 * The child `a-large-picture-is-made-smaller-before-faces-are-searched.test.js` measures `facePixels` in: a process of its own, because a
 * process's peak only rises. The large picture is written by another process, so its pixels are not part of the measurement, and a small
 * one is read first, so what the library loads lazily is behind it. Prints how many MB the large one took more. Not a test.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownPeakKb } from './_own-peak.mjs';

const [scratch, write] = process.argv.slice(2);
const [small, large] = ['peak-small', 'peak-large'].map((name) => path.join(scratch, name));

if (write) {
  const { default: sharp } = await import('sharp');
  const flat = (side) => sharp({ create: { width: side, height: side, channels: 3, background: { r: 120, g: 130, b: 140 } } });
  await flat(64).jpeg().toFile(small);
  await flat(8000).jpeg().toFile(large);
} else {
  execFileSync(process.execPath, [fileURLToPath(import.meta.url), scratch, 'write'], { timeout: 60_000 });
  const { facePixels } = await import('../../server/dist/files/media/face-picture.js');
  await facePixels(small);
  const before = ownPeakKb();
  const read = await facePixels(large);
  if (read.data.length !== 3840 * 3840 * 3) throw new Error(`the picture came with ${read.data.length} values`);
  process.stdout.write(String(Math.round((ownPeakKb() - before) / 1024)));
}
