/**
 * The first read of a space's position clock and the wait for it are bounded apart (bundle-491, Q-1192). Pure: no database, no instance.
 *
 * ## The defect
 *
 * A stream reads the highest stored position once per space (`util/position-clock.ts`, `clockOf`), and every caller that comes meanwhile
 * waits for that one read. It ran in the scope of whoever came first. A reader that stands in no scope left it without a limit, so a
 * database that stopped answering held every write of the space and the index update, whose own limit reaches only calls it sends itself.
 * A caller that was nearly over cut the read off for all the others.
 *
 * ## The rule
 *
 *  1. Each operation of the read has the housekeeping figure, for a caller in no scope and for one that is nearly over: long enough for a
 *     large space whose position indexes are still being built, which has to scan.
 *  2. A caller waits for the read no longer than its own scope lasts, whoever began it. The read goes on, and the next caller uses it.
 *
 * Run: node --test testing/standalone/a-position-seed-has-a-bound-of-its-own.test.js   (requires a prior build of server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { boundOperationMs, boundTimeLeft, housekeepingOpMs, withinWriteBoundOf } from '../../server/dist/db/write-bound.js';
import { isWriteTimeout } from '../../server/dist/db/write-timeout.js';
import { createPositionStream, settledPositionCap } from '../../server/dist/util/position-clock.js';
import { settleWithin } from './_write-faults.mjs';

const SPACE = 'b491';
/** A caller's scope far below every figure of the read. */
const NEARLY_OVER_MS = 200;
/** Far above that scope: a caller still waiting then does not look at it. */
const WAIT_MS = 5_000;

/** A stream whose first read ends when `answer` is called, and what each read saw of its bound. */
function slowStream() {
  const seen = [];
  let answer;
  const answered = new Promise(resolve => { answer = resolve; });
  const seed = async () => { seen.push({ operation: boundOperationMs(), left: boundTimeLeft() }); return answered; };
  return { stream: createPositionStream({ name: 'b491-seed', unit: 'microseconds', seed }), seen, answer };
}

describe('the first read of a position clock has a bound of its own', () => {
  for (const [caller, enter] of [['in no scope', fn => fn()], ['that is nearly over', fn => withinWriteBoundOf(NEARLY_OVER_MS, fn)]]) {
    it(`for a caller ${caller}`, async () => {
      const { stream, seen, answer } = slowStream();
      answer(0);
      await enter(() => settledPositionCap(stream, SPACE));
      assert.deepEqual(seen, [{ operation: housekeepingOpMs(), left: undefined }], 'the read runs in the scope of whoever asked first, or in none');
    });
  }

  for (const first of [true, false]) {
    it(`a caller ${first ? 'that began the read' : 'that joined it'} waits no longer than its own scope lasts, and the read goes on`, async () => {
      const { stream, seen, answer } = slowStream();
      const outside = first ? undefined : settledPositionCap(stream, SPACE);
      const waited = await settleWithin(withinWriteBoundOf(NEARLY_OVER_MS, () => settledPositionCap(stream, SPACE)), WAIT_MS);
      // Far above the wall clock, so the answers below can only come from what the read found.
      const top = Date.now() * 2_000;
      answer(top);
      assert.ok(waited.settled, `the caller was still waiting ${waited.elapsedMs} ms after it began, its scope was over after ${NEARLY_OVER_MS}`);
      assert.ok(!waited.ok && isWriteTimeout(waited.error), `the caller's answer is not the store's time limit: ${waited.error?.stack ?? 'it got a position'}`);
      assert.equal(await settledPositionCap(stream, SPACE), top + 1, 'the next caller does not stand above what the read found');
      if (outside) assert.equal(await outside, top + 1, 'a caller in no scope lost the read when another gave up');
      assert.equal(seen.length, 1, 'the read was thrown away and begun again');
    });
  }
});
