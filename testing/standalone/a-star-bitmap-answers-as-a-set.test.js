/**
 * The compressed bitmap of the star engine answers every question exactly as a JavaScript `Set` of the same integers does (Q-961, slice S1;
 * contract row 1: `server/src/rdf/star/bitmap.ts`).
 *
 * ## The rule
 *
 * A bitmap holds a set of unsigned 32-bit integers in chunks of 65 536 values; a chunk holds an array of up to 4 096 values and a bitset above
 * that. Whatever chunk shape it is in, it answers `has`, `cardinality`, iteration in ascending order, `rank` (values at or below x),
 * `select` (the i-th value) and the set operations `and`, `or` and `andNot` exactly as the set it holds. A chunk that grows past 4 096 values
 * turns into a bitset, and one that shrinks back to 4 096 or fewer turns into an array again; both directions are crossed here, by
 * `add`/`remove` and by the set operations.
 *
 * Ten thousand seeded random operations (a fixed seed, so a failure repeats) over values in three chunks and at the edges of the 32-bit range,
 * checked against a `Set` after each batch.
 *
 * ## Seen red
 *
 * On d5192c4f6 (no engine): every case fails at the import of `server/dist/rdf/star/bitmap.js` (ERR_MODULE_NOT_FOUND).
 *
 * Run: npm run build:server, then node --test testing/standalone/a-star-bitmap-answers-as-a-set.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { Bitmap } = await import('../../server/dist/rdf/star/bitmap.js');

/** A seeded generator (mulberry32): the same seed gives the same draws. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CHUNK = 65_536;
const ARRAY_MAX = 4_096;
const sorted = (set) => [...set].sort((a, b) => a - b);

/** A value in one of three chunks (0, 1 and the last of the 32-bit range), dense enough in chunk 0 to pass 4 096 values. */
function drawer(rand, denseSpan) {
  return () => {
    const r = rand();
    if (r < 0.85) return Math.floor(rand() * denseSpan);
    if (r < 0.95) return CHUNK + Math.floor(rand() * CHUNK);
    return 0xffff_ffff - Math.floor(rand() * 3_000);
  };
}

/** Every answer of `bm` equals the one `set` gives; `rand` picks the rank and select probes. */
function assertSame(bm, set, rand, why) {
  const want = sorted(set);
  assert.equal(bm.cardinality(), want.length, `${why}: cardinality`);
  assert.deepEqual([...bm], want, `${why}: iteration in ascending order`);
  for (let i = 0; i < 20; i++) {
    const x = Math.floor(rand() * (2 * CHUNK + 10));
    assert.equal(bm.has(x), set.has(x), `${why}: has(${x})`);
    let below = 0;
    for (const v of want) { if (v <= x) below++; else break; }
    assert.equal(bm.rank(x), below, `${why}: rank(${x})`);
  }
  assert.equal(bm.rank(0xffff_ffff), want.length, `${why}: rank of the largest value counts every value`);
  for (let i = 0; i < 20 && want.length > 0; i++) {
    const at = Math.floor(rand() * want.length);
    assert.equal(bm.select(at), want[at], `${why}: select(${at})`);
  }
  assert.equal(bm.select(want.length), undefined, `${why}: select past the end`);
}

describe('the star bitmap answers as a Set', () => {
  it('ten thousand random adds and removes, crossing the array-to-bitset boundary both ways', () => {
    const rand = seeded(961);
    const bm = new Bitmap();
    const set = new Set();
    let sawBitset = false;
    let sawArrayAgain = false;
    // Phase 1 grows chunk 0 past 4 096 values (array -> bitset); phase 2 removes most of them again (bitset -> array).
    const grow = drawer(rand, 16_000);
    for (let op = 0; op < 10_000; op++) {
      const removing = op >= 7_000 ? rand() < 0.95 : rand() < 0.05;
      if (removing && set.size > 0) {
        const pool = op >= 7_000 ? [...set] : null;
        const x = pool ? pool[Math.floor(rand() * pool.length)] : grow();
        bm.remove(x); set.delete(x);
      } else {
        const x = grow();
        bm.add(x); set.add(x);
      }
      const inChunk0 = [...set].filter(v => v < CHUNK).length;
      if (inChunk0 > ARRAY_MAX && bm.containerCounts().bitset > 0) sawBitset = true;
      if (sawBitset && inChunk0 <= ARRAY_MAX && bm.containerCounts().bitset === 0) sawArrayAgain = true;
      if (op % 500 === 499) assertSame(bm, set, rand, `after operation ${op + 1}`);
    }
    assertSame(bm, set, rand, 'at the end');
    assert.ok(sawBitset, 'a chunk past 4 096 values became a bitset');
    assert.ok(sawArrayAgain, 'a bitset chunk shrunk back to 4 096 values or fewer became an array again');
  });

  it('and, or and andNot equal the set operations, on arrays, bitsets and a mix', () => {
    const rand = seeded(1961);
    for (let round = 0; round < 40; round++) {
      // Each side small (arrays) or large (bitsets) in chunk 0, so every pairing of chunk shapes meets.
      const spanA = round % 2 === 0 ? 3_000 : 20_000;
      const spanB = round % 4 < 2 ? 3_000 : 20_000;
      const drawA = drawer(rand, spanA);
      const drawB = drawer(rand, spanB);
      const a = new Set();
      const b = new Set();
      const nA = spanA > 5_000 ? 9_000 : 1_500;
      const nB = spanB > 5_000 ? 9_000 : 1_500;
      for (let i = 0; i < nA; i++) a.add(drawA());
      for (let i = 0; i < nB; i++) b.add(drawB());
      const A = Bitmap.from(a);
      const B = Bitmap.from(b);
      const and = new Set([...a].filter(x => b.has(x)));
      const or = new Set([...a, ...b]);
      const andNot = new Set([...a].filter(x => !b.has(x)));
      assertSame(A.and(B), and, rand, `round ${round}: and`);
      assertSame(A.or(B), or, rand, `round ${round}: or`);
      assertSame(A.andNot(B), andNot, rand, `round ${round}: andNot`);
      // The operands are left as they were.
      assertSame(A, a, rand, `round ${round}: the left operand unchanged`);
      assertSame(B, b, rand, `round ${round}: the right operand unchanged`);
    }
  });

  it('a set operation that leaves 4 096 values or fewer of two bitsets answers with an array chunk, and one past it with a bitset', () => {
    const evens = Bitmap.from(Array.from({ length: 10_000 }, (_, i) => i * 2));
    const low = Bitmap.from(Array.from({ length: 5_000 }, (_, i) => i));
    assert.equal(evens.containerCounts().bitset, 1);
    assert.equal(low.containerCounts().bitset, 1);
    const both = evens.and(low);
    assert.equal(both.cardinality(), 2_500);
    assert.deepEqual(both.containerCounts(), { array: 1, bitset: 0 }, 'an and of two bitsets with 2 500 values left is an array');
    const rest = evens.andNot(low);
    assert.equal(rest.cardinality(), 7_500);
    assert.deepEqual(rest.containerCounts(), { array: 0, bitset: 1 }, 'an andNot with 7 500 values left stays a bitset');
    const smallA = Bitmap.from(Array.from({ length: 3_000 }, (_, i) => i * 3));
    const smallB = Bitmap.from(Array.from({ length: 3_000 }, (_, i) => i * 3 + 1));
    const union = smallA.or(smallB);
    assert.equal(union.cardinality(), 6_000);
    assert.deepEqual(union.containerCounts(), { array: 0, bitset: 1 }, 'an or of two arrays past 4 096 values is a bitset');
  });

  it('the serialised size grows with what it holds and is bounded per chunk', () => {
    const empty = new Bitmap();
    const one = Bitmap.from([7]);
    const many = Bitmap.from(Array.from({ length: 60_000 }, (_, i) => i));
    assert.ok(one.serializedSizeInBytes() > empty.serializedSizeInBytes(), 'one value costs bytes');
    assert.ok(many.serializedSizeInBytes() <= 8_192 + 64, 'a full chunk costs at most its bitset and a header');
    assert.ok(Bitmap.from(Array.from({ length: 4_000 }, (_, i) => i * 7)).serializedSizeInBytes() < many.serializedSizeInBytes() + 64);
  });
});
