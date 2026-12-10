/**
 * `readAhead` (`server/src/util/read-ahead.ts`) reads an async source ahead of its reader, so the store answers the next pages while
 * the caller does other work, and keeps the guards a hand-written prefetch drops:
 *
 * - it starts at once and holds at most `depth` items it has read and nobody has taken, so memory stays bounded however large the
 *   source;
 * - every item comes out once, in the source's order, then the iteration ends;
 * - a source that throws throws at the reader, after the items read before it, and never as an unhandled rejection;
 * - `stop()`, or a reader that leaves its loop early, ends the source (its `finally` runs) and nothing more is read;
 * - a depth below 1 is refused: a read-ahead of nothing is a caller's mistake, not an empty iteration.
 *
 * ## Why it exists (Q-1105)
 *
 * The graph cloud's 20k read spent about 40% of its store time on the line pages, read only after every record page. The lines
 * resolve their ends against the laid-out records, so they cannot be processed earlier, but their first pages can be read while the
 * records are. A prefetch left running when the read stops early (the deadline, a client that has gone) holds a store cursor until
 * its timeout; this module ends it.
 *
 * Run: node --test testing/standalone/a-read-ahead-reads-at-most-its-depth-and-ends-its-source.test.js
 * (requires a prior `npm run build:server`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readAhead } from '../../server/dist/util/read-ahead.js';

/** A source of `n` items that counts how often it was asked and whether it ended; `failAt` throws at that item. */
function source(n, { failAt } = {}) {
  const seen = { pulled: 0, ended: false };
  async function* gen() {
    try {
      for (let i = 0; i < n; i++) {
        await new Promise((r) => setImmediate(r));
        if (i === failAt) throw new Error(`store fault at ${i}`);
        seen.pulled++;
        yield i;
      }
    } finally {
      seen.ended = true;
    }
  }
  return { gen: gen(), seen };
}

/** Let every pending read of the source settle. */
const settle = async () => { for (let k = 0; k < 20; k++) await new Promise((r) => setImmediate(r)); };

describe('a read-ahead reads at most its depth and ends its source', () => {
  it('starts reading before anyone asks, and stops at its depth', async () => {
    const { gen, seen } = source(10);
    const ahead = readAhead(gen, 3);
    await settle();
    assert.equal(seen.pulled, 3, 'read exactly its depth ahead, with no reader yet');
    await ahead.stop();
  });

  it('hands out every item once, in order, then ends', async () => {
    const { gen, seen } = source(7);
    const got = [];
    for await (const item of readAhead(gen, 2)) got.push(item);
    assert.deepEqual(got, [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(seen.ended, true);
  });

  it('throws a source fault at the reader after the items before it, with no unhandled rejection', async () => {
    const unhandled = [];
    const onUnhandled = (e) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      const { gen } = source(5, { failAt: 2 });
      const ahead = readAhead(gen, 4);
      await settle();
      const got = [];
      await assert.rejects(async () => { for await (const item of ahead) got.push(item); }, /store fault at 2/);
      assert.deepEqual(got, [0, 1]);
      await settle();
      assert.deepEqual(unhandled, []);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('a fault nobody reads is not an unhandled rejection either, and stop() still ends cleanly', async () => {
    const unhandled = [];
    const onUnhandled = (e) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      const { gen } = source(5, { failAt: 0 });
      const ahead = readAhead(gen, 2);
      await settle();
      await ahead.stop();
      await settle();
      assert.deepEqual(unhandled, []);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('stop() ends the source and reads nothing more', async () => {
    const { gen, seen } = source(100);
    const ahead = readAhead(gen, 2);
    await settle();
    await ahead.stop();
    const pulledAtStop = seen.pulled;
    await settle();
    assert.equal(seen.ended, true, "the source's finally ran");
    assert.equal(seen.pulled, pulledAtStop, 'nothing read after stop');
    const after = [];
    for await (const item of ahead) after.push(item);
    assert.deepEqual(after, [], 'a stopped read-ahead hands out nothing');
  });

  it('a reader that leaves its loop early ends the source', async () => {
    const { gen, seen } = source(100);
    for await (const item of readAhead(gen, 2)) if (item === 1) break;
    await settle();
    assert.equal(seen.ended, true);
    assert.ok(seen.pulled <= 4, `read ${seen.pulled} items for a reader that took 2 with depth 2`);
  });

  it('refuses a depth below 1', () => {
    for (const depth of [0, -1, 1.5, Number.NaN]) {
      const { gen } = source(1);
      assert.throws(() => readAhead(gen, depth), RangeError, `depth ${depth}`);
    }
  });
});
