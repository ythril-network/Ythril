/**
 * How is a picture read before the bundled recogniser searches it for faces?
 *
 * ## The rule (Q-1031)
 *
 *  - The longer side of what the recogniser gets is at most 3840 pixels. A larger picture is made smaller, with its proportions kept,
 *    so a face stays at the same fraction of the picture. A smaller one is handed over pixel by pixel, never enlarged.
 *  - It always gets three values for each pixel, whatever the file holds.
 *  - What reading the WHOLE picture can take is known from the header, before a pixel is read. A picture over the limit is refused there,
 *    with a reason that names its size. Photos as cameras and phones make them, up to 200 megapixels, are under it. A format that nobody
 *    measured counts like the one that needs the most.
 *  - A photo that carries a brightness map for HDR screens is read as the ordinary JPEG it also is, with no file in the temporary folder.
 *  - Of a file with several frames or pages only the first one is measured and read. A header that says less than the file holds does not
 *    get more pixels to the recogniser than it says.
 *
 * What `embedFaces` does with the answer, and that a provider of its own needs no pixel at all, is asked in
 * `a-face-embedder-stores-exactly-what-it-stores-db.test.js`; what the file's record says, in
 * `a-picture-too-large-for-the-face-search-says-so-on-its-record-db.test.js`.
 *
 * Run: node --test testing/standalone/a-large-picture-is-made-smaller-before-faces-are-searched.test.js
 * (requires a prior `npm run build:server`)
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { facePixels, pictureSize, setFacePictureLimitsForTest, tooLargeForFaces, wholeBytes } from '../../server/dist/files/media/face-picture.js';

const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), '_face-picture-peak-child.mjs');

let scratch;
before(() => { scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-b413-')); });
after(() => { fs.rmSync(scratch, { recursive: true, force: true }); });
afterEach(() => { setFacePictureLimitsForTest(null); });

let seq = 0;
/** A sharp pipeline's picture as a file; the file's name says nothing about its kind. */
async function fileOf(pipeline) {
  const file = path.join(scratch, `picture-${seq++}`);
  await pipeline.toFile(file);
  return file;
}
const flat = (width, height, background, channels = 3) => sharp({ create: { width, height, channels, background } });
/** Every pixel another colour, always the same picture. */
const noise = (width, height, channels = 3) => {
  const bytes = Buffer.concat(Array.from({ length: Math.ceil(width * height * channels / 32) },
    (_, i) => crypto.createHash('sha256').update(`q1031 ${i}`).digest())).subarray(0, width * height * channels);
  return { bytes, picture: sharp(bytes, { raw: { width, height, channels } }) };
};
const RED = { r: 200, g: 20, b: 20 };
const BLUE = { r: 20, g: 20, b: 200 };
/** Left half red, right half blue. */
const twoHalves = (width, height) => flat(width, height, RED)
  .composite([{ input: { create: { width: width / 2, height, channels: 3, background: BLUE } }, left: width / 2, top: 0 }]);
/** The colour at a point given in fractions of the picture, as a stored face box is. */
const at = ({ data, width, height }, x, y) => {
  const i = (Math.floor(y * height) * width + Math.floor(x * width)) * 3;
  return [...data.subarray(i, i + 3)];
};
const near = (got, want) => got.every((v, i) => Math.abs(v - want[i]) <= 4);
/** Write another number of rows where a file's header says it; refuses a place that does not hold the number expected there. */
const rowsAt = (bytes, offset, kind, was, rows) => {
  assert.equal(bytes[`read${kind}`](offset), was, 'the fixture does not say its rows where the format puts them');
  bytes[`write${kind}`](rows, offset);
};
/** The same JPEG with one more application segment right behind its first marker. */
const withSegment = (jpeg, marker, content) => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(content.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, Buffer.from(content, 'latin1'), jpeg.subarray(2)]);
};
const ABOUT_THE_MAP = 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/">'
  + '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/"'
  + ' hdrgm:Version="1.0" hdrgm:GainMapMax="1" hdrgm:HDRCapacityMax="1"/></rdf:RDF></x:xmpmeta>';
/** A photo as phones write it for HDR screens: a second, small JPEG behind the first says how much brighter each place can be shown. */
async function withBrightnessMap(photo) {
  const map = await flat(16, 16, { r: 90, g: 90, b: 90 }).toColourspace('b-w').jpeg().toBuffer();
  return Buffer.concat([withSegment(await photo.toBuffer(), 0xe2, 'MPF\0\0'), withSegment(map, 0xe1, ABOUT_THE_MAP)]);
}

describe('a picture is read for the bundled recogniser', () => {
  it('a picture over 3840 pixels comes at 3840 on its longer side, and a smaller one as it is', async () => {
    const wide = await facePixels(await fileOf(flat(4800, 1200, RED).png()));
    assert.deepEqual([wide.width, wide.height, wide.data.length], [3840, 960, 3840 * 960 * 3]);
    const high = await facePixels(await fileOf(flat(1000, 4000, RED).png()));
    assert.deepEqual([high.width, high.height], [960, 3840]);
    const small = await facePixels(await fileOf(flat(320, 200, RED).png()));
    assert.deepEqual([small.width, small.height], [320, 200], 'a small picture was enlarged');
  });

  it('a picture within the limit is handed over pixel by pixel', async () => {
    const { bytes, picture } = noise(40, 30);
    const read = await facePixels(await fileOf(picture.png()));
    assert.deepEqual([read.width, read.height], [40, 30]);
    assert.ok(Buffer.from(read.data).equals(bytes), 'the pixels are not the ones of the file');
  });

  it('what stands at a fraction of the picture stands there in the smaller one too', async () => {
    const file = await fileOf(twoHalves(400, 100).png());
    for (const side of [3840, 64]) {
      setFacePictureLimitsForTest({ side });
      const read = await facePixels(file);
      assert.equal(read.width, Math.min(400, side));
      for (const y of [0.1, 0.9]) {
        assert.ok(near(at(read, 0.45, y), [200, 20, 20]), `at most ${side}: left of the middle is ${at(read, 0.45, y)}`);
        assert.ok(near(at(read, 0.55, y), [20, 20, 200]), `at most ${side}: right of the middle is ${at(read, 0.55, y)}`);
      }
    }
  });

  it('every kind of picture comes with three values for each pixel', async () => {
    const grey = { r: 120, g: 120, b: 120 };
    const kinds = {
      'a grey JPEG': [flat(60, 40, grey).toColourspace('b-w').jpeg(), 1, [120, 120, 120]],
      'a grey PNG': [flat(60, 40, grey).toColourspace('b-w').png(), 1, [120, 120, 120]],
      'a grey PNG with transparency': [flat(60, 40, { ...grey, alpha: 0.5 }, 4).toColourspace('b-w').png(), 2, [120, 120, 120]],
      'a transparent PNG': [flat(60, 40, { ...RED, alpha: 0.5 }, 4).png(), 4, [200, 20, 20]],
      'a PNG with a palette': [flat(60, 40, RED).png({ palette: true }), 3, [200, 20, 20]],
      'a PNG with 16 bits a value': [flat(60, 40, RED).toColourspace('rgb16').png(), 3, [200, 20, 20]],
      'a WebP': [flat(60, 40, RED).webp({ lossless: true }), 3, [200, 20, 20]],
    };
    for (const [kind, [pipeline, channels, colour]] of Object.entries(kinds)) {
      const file = await fileOf(pipeline);
      assert.equal((await sharp(file).metadata()).channels, channels, `the fixture is not ${kind}`);
      const read = await facePixels(file);
      assert.equal(read.data.length, 60 * 40 * 3, `${kind} came with ${read.data.length / 2400} values for each pixel`);
      assert.ok(near(at(read, 0.5, 0.5), colour), `${kind} came as ${at(read, 0.5, 0.5)}`);
    }
  });

  const child = (args, env = {}) => execFileSync(process.execPath, [CHILD, ...args], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, ...env } });

  it('reading a large photo never holds all its pixels', () => {
    // 64 megapixels are 192 MB in three channels and 256 MB in four; 3840 x 3840 are 44 MB.
    const { grewMb } = JSON.parse(child(['peak', scratch, 'jpeg']));
    assert.ok(grewMb > 20 && grewMb < 150, `reading a picture of 64 megapixels took ${grewMb} MB more than reading a small one`);
  });

  for (const [bits, kind, perPixel] of [[8, 'avif', 21], [10, 'avif-10-bit', 30], [12, 'avif-12-bit', 30]]) {
    it(`an AVIF with ${bits} bits a value takes no more than is counted for it, beside the picture that comes out`, () => {
      const { grewMb, countedMb } = JSON.parse(child(['peak', scratch, kind]));
      assert.equal(countedMb, Math.round(4000 * 2500 * perPixel / 1024 / 1024), `the picture is not counted as one of ${bits} bits`);
      const comesOut = Math.ceil(3840 * 2400 * 3 / 1024 / 1024);
      assert.ok(grewMb > comesOut, `reading 10 megapixels took ${grewMb} MB more than a small picture, so the case shows nothing`);
      assert.ok(grewMb <= countedMb + comesOut, `reading 10 megapixels took ${grewMb} MB, counted are ${countedMb}`);
    });
  }

  it('a photo with a brightness map is read without a file in the temporary folder, however large it is', async () => {
    const [plain, mapped] = ['plain', 'mapped'].map((name) => path.join(scratch, `no-folder-${name}`));
    await flat(60, 40, RED).jpeg().toFile(plain);
    fs.writeFileSync(mapped, await withBrightnessMap(flat(60, 40, RED).jpeg()));
    // Every picture over one byte is large here, and the folder does not exist.
    const nowhere = { TMPDIR: path.join(scratch, 'no-such-folder'), VIPS_DISC_THRESHOLD: '1' };
    assert.match(child(['read', mapped, 'map-reader'], nowhere), /^not read: .*unable to write/, 'the library writes no file here, so the case shows nothing');
    assert.equal(child(['read', plain], nowhere), '60 x 40', 'an ordinary photo');
    assert.equal(child(['read', mapped], nowhere), '60 x 40', 'a photo with a brightness map');
  });
});

describe('what reading the whole picture can take is known from its header', () => {
  const MP = 1_000_000;
  const header = (over) => ({ format: 'jpeg', width: 1000, height: 1000, channels: 3, depth: 'uchar', isProgressive: false, ...over });

  it('it counts the values of a pixel, their width, and how often a format is held while it is read', () => {
    for (const [what, over, perPixel] of [
      ['a photo, JPEG', {}, 3],
      ['a grey photo', { channels: 1 }, 1],
      ['a JPEG for print', { channels: 4 }, 4],
      ['a progressive JPEG', { isProgressive: true }, 6],
      ['a PNG', { format: 'png' }, 3],
      ['an interlaced PNG', { format: 'png', isProgressive: true }, 6],
      ['a transparent PNG', { format: 'png', channels: 4 }, 4],
      ['a transparent PNG with 16 bits a value', { format: 'png', channels: 4, depth: 'ushort' }, 8],
      ['a WebP', { format: 'webp' }, 6],
      ['a GIF', { format: 'gif' }, 12],
      ['an interlaced GIF', { format: 'gif', isProgressive: true }, 12],
      ['an AVIF', { format: 'heif' }, 21],
      ['an AVIF with 10 bits a value', { format: 'heif', depth: 'ushort' }, 30],
      ['a transparent AVIF with 10 bits a value', { format: 'heif', depth: 'ushort', channels: 4 }, 40],
      ['a format that is new to us', { format: 'something' }, 21],
      ['a TIFF of floating-point numbers', { format: 'tiff', depth: 'float' }, 24],
      ['a kind of value that is new to us', { format: 'tiff', depth: 'something' }, 96],
    ]) assert.equal(wholeBytes(header(over)), perPixel * MP, what);
  });

  it('the photos of phones and cameras are searched, and a picture that needs more is refused with its size', () => {
    const sized = (over) => { const h = header(over); return { width: h.width, height: h.height, wholeBytes: wholeBytes(h) }; };
    for (const [what, over] of [
      ['a phone, 200 megapixels', { width: 16320, height: 12240 }],
      ['a camera, 151 megapixels', { width: 14204, height: 10652 }],
      ['a screenshot', { format: 'png', channels: 4, width: 7680, height: 4320 }],
      ['an AVIF, 38 megapixels', { format: 'heif', width: 7600, height: 5000 }],
      ['an AVIF with 10 bits a value, 24 megapixels', { format: 'heif', depth: 'ushort', width: 6000, height: 4000 }],
    ]) assert.equal(tooLargeForFaces(sized(over)), null, what);
    const said = tooLargeForFaces(sized({ format: 'png', channels: 4, depth: 'ushort', width: 12000, height: 10000 }));
    assert.match(said, /12000 x 10000/);
    assert.match(said, /960 MB/);
    assert.match(said, /800 MB/);
  });

  it('a photo with a brightness map counts and is read as the ordinary JPEG it also is', async () => {
    for (const progressive of [false, true]) {
      const file = path.join(scratch, `brightness-map-${progressive}`);
      fs.writeFileSync(file, await withBrightnessMap(flat(60, 40, RED).jpeg({ progressive })));
      assert.deepEqual(await pictureSize(file), { width: 60, height: 40, wholeBytes: 60 * 40 * 3 * (progressive ? 2 : 1) }, `progressive: ${progressive}`);
      const read = await facePixels(file);
      assert.deepEqual([read.width, read.height], [60, 40]);
      assert.ok(near(at(read, 0.5, 0.5), [200, 20, 20]), `the photo came as ${at(read, 0.5, 0.5)}`);
      const mapReader = { operation: ['VipsForeignLoadUhdr'] };
      sharp.unblock(mapReader);
      try { assert.ok((await sharp(file).metadata()).gainMap, 'the library sees no brightness map in the fixture, so the case shows nothing'); } finally { sharp.block(mapReader); }
    }
  });

  it('the limit itself is allowed, one byte more is not', async () => {
    const size = await pictureSize(await fileOf(flat(50, 40, RED).png()));
    assert.deepEqual(size, { width: 50, height: 40, wholeBytes: 6000 });
    setFacePictureLimitsForTest({ bytes: 6000 });
    assert.equal(tooLargeForFaces(size), null);
    setFacePictureLimitsForTest({ bytes: 5999 });
    assert.equal(typeof tooLargeForFaces(size), 'string');
  });

  it('the size is read without a pixel: a file whose pixels are cut off still has one', async () => {
    const whole = await fileOf(noise(300, 200).picture.png());
    const cut = path.join(scratch, 'cut');
    fs.writeFileSync(cut, fs.readFileSync(whole).subarray(0, 2000));
    assert.deepEqual(await pictureSize(cut), { width: 300, height: 200, wholeBytes: 180_000 });
    await assert.rejects(facePixels(cut), 'the fixture can still be read whole, so the case shows nothing');
  });

  it('of a file with several frames or pages the first one is measured, and the first one is read', async () => {
    // Three colours: a writer may join two frames in a row that look the same.
    const frames = await Promise.all([RED, BLUE, '#14c814'].map((colour) => flat(60, 40, colour).png().toBuffer()));
    for (const [kind, options] of [['gif', {}], ['webp', { lossless: true }], ['tiff', { compression: 'lzw' }]]) {
      const file = await fileOf(sharp(frames, { join: { animated: true } }).toFormat(kind, options));
      assert.equal((await sharp(file).metadata()).pages, 3, `the ${kind} fixture has not three frames`);
      const { wholeBytes: bytes, ...size } = await pictureSize(file);
      assert.deepEqual(size, { width: 60, height: 40 }, `a ${kind} of three frames`);
      assert.ok(bytes <= 60 * 40 * 4 * 4, `a ${kind} of three frames counts as ${bytes} bytes, more than one frame can take`);
      const read = await facePixels(file);
      assert.deepEqual([read.width, read.height], [60, 40], `a ${kind} of three frames`);
      assert.ok(near(at(read, 0.5, 0.5), [200, 20, 20]), `a ${kind} came with another frame than its first: ${at(read, 0.5, 0.5)}`);
    }
  });

  it('a file that holds more rows than its header says is read as far as the header says, or not at all', async () => {
    const { picture } = noise(120, 90);
    for (const [kind, sayRows] of [
      ['jpeg', (bytes, was, rows) => rowsAt(bytes, bytes.indexOf(Buffer.from([0xff, 0xc0])) + 5, 'UInt16BE', was, rows)],
      ['png', (bytes, was, rows) => { rowsAt(bytes, 20, 'UInt32BE', was, rows); bytes.writeUInt32BE(crc32(bytes.subarray(12, 29)), 29); }],
      ['avif', (bytes, was, rows) => rowsAt(bytes, bytes.indexOf('ispe') + 12, 'UInt32BE', was, rows)],
    ]) {
      const bytes = await picture.clone().toFormat(kind).toBuffer();
      sayRows(bytes, 90, 30);
      const file = path.join(scratch, `fewer-rows-${kind}`);
      fs.writeFileSync(file, bytes);
      assert.equal((await pictureSize(file)).height, 30, `the size of the ${kind} is not the one its header says`);
      const read = await facePixels(file).catch(() => null);
      assert.ok(read === null || read.height === 30, `the ${kind} says 30 rows and came with ${read?.height}`);
    }
  });

  it('a picture that the library would not read has a size too, so a face provider of your own can get it', async () => {
    const huge = sharp({ create: { width: 17_000, height: 16_000, channels: 3, background: '#789' }, limitInputPixels: false });
    const file = await fileOf(huge.toColourspace('b-w').jpeg());
    await assert.rejects(sharp(file).stats(), /pixel limit/, 'the library reads it, so the case shows nothing');
    const size = await pictureSize(file);
    assert.deepEqual(size, { width: 17_000, height: 16_000, wholeBytes: 272_000_000 });
    assert.match(tooLargeForFaces(size) ?? 'let through', /17000 x 16000 pixels are more than the 268 megapixels/, 'its bytes are under the limit, and it still cannot be read');
    assert.equal(tooLargeForFaces({ width: 0x3fff, height: 0x3fff, wholeBytes: 1 }), null, 'the most pixels the library reads');
  });

  it('a file that is no picture has no size', async () => {
    const file = path.join(scratch, 'words');
    fs.writeFileSync(file, 'definitely not an image');
    await assert.rejects(pictureSize(file));
  });
});
