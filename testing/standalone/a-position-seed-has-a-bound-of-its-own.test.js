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
 *  2. A caller waits for the read only within its scope's allowance for shared work (`waitForShared`), whoever began it, so the scope has
 *     time left when the caller is refused. The read goes on, and the next caller uses it.
 *  3. A caller in a scope without a deadline waits until the read has ended.
 *  4. A stream that stamps from the wall clock when its read FAILS (the file tombstones') reads in the scope of whoever began the read, so
 *     the read fails within that caller's time. A caller that only stopped waiting could stamp below what the read is about to find, and a
 *     deletion stamped below a position a peer has passed is never sent to it.
 *
 * Run: node --test testing/standalone/a-position-seed-has-a-bound-of-its-own.test.js   (requires a prior build of server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { boundOperationMs, boundTimeLeft, housekeepingOpMs, withinHousekeepingBound, withinWriteBoundOf } from '../../server/dist/db/write-bound.js';
import { isWriteTimeout } from '../../server/dist/db/write-timeout.js';
import { createPositionStream, settledPositionCap, withPositionHeld } from '../../server/dist/util/position-clock.js';
import { elapse } from '../_shared/sleep.mjs';
import { settleWithin } from './_write-faults.mjs';

const SPACE = 'b491';
/** A caller's scope far below every figure of the read. */
const NEARLY_OVER_MS = 200;
/** A scope whose allowance for shared work, a quarter, is far from its half and from its end. */
const PAGE_MS = 2_000;
/** Far above both scopes: a caller still waiting then does not look at its own. */
const WAIT_MS = 5_000;

/** A stream whose first read ends when `answer` is called, and what each read saw of its bound. */
function slowStream(more = {}) {
  const seen = [];
  let answer;
  const answered = new Promise(resolve => { answer = resolve; });
  const seed = async () => { seen.push({ operation: boundOperationMs(), left: boundTimeLeft() }); return answered; };
  return { stream: createPositionStream({ name: 'b491-seed', unit: 'microseconds', seed, ...more }), seen, answer };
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
    it(`a caller ${first ? 'that began the read' : 'that joined it'} is refused while its scope still has time, and the read goes on`, async () => {
      const { stream, seen, answer } = slowStream();
      const outside = first ? undefined : settledPositionCap(stream, SPACE);
      const waited = await settleWithin(withinWriteBoundOf(PAGE_MS, () => settledPositionCap(stream, SPACE)), WAIT_MS);
      // Far above the wall clock, so the answers below can only come from what the read found.
      const top = Date.now() * 2_000;
      answer(top);
      assert.ok(waited.settled, `the caller was still waiting ${waited.elapsedMs} ms after it began, its scope was over after ${PAGE_MS}`);
      assert.ok(waited.elapsedMs < PAGE_MS / 2, `the wait for the read took ${waited.elapsedMs} ms of a scope of ${PAGE_MS}`);
      assert.ok(!waited.ok && isWriteTimeout(waited.error), `the caller's answer is not the store's time limit: ${waited.error?.stack ?? 'it got a position'}`);
      assert.equal(await settledPositionCap(stream, SPACE), top + 1, 'the next caller does not stand above what the read found');
      if (outside) assert.equal(await outside, top + 1, 'a caller in no scope lost the read when another gave up');
      assert.equal(seen.length, 1, 'the read was thrown away and begun again');
    });
  }

  it('a caller in a scope without a deadline waits until the read has ended', async () => {
    const { stream, answer } = slowStream();
    const waiting = settleWithin(withinHousekeepingBound(() => settledPositionCap(stream, SPACE), { opMs: NEARLY_OVER_MS }), WAIT_MS);
    await elapse(3 * NEARLY_OVER_MS, 'simulated latency: the read takes longer than one operation of the caller may');
    const top = Date.now() * 2_000;
    answer(top);
    const waited = await waiting;
    assert.ok(waited.settled && waited.ok, `the caller gave up: ${waited.error?.stack ?? 'it was still waiting'}`);
    assert.equal(waited.value, top + 1);
  });

  it('a stream that can stamp without its read reads in the scope of its caller, stamps when the read failed, and says it', async () => {
    const said = [];
    const { stream, seen, answer } = slowStream({ onSeedFailure: { policy: 'wall-clock', report: err => said.push(err) } });
    const failure = new Error('the store does not answer');
    answer(Promise.reject(failure));
    const before = Date.now() * 1_000;
    const stamped = await withinWriteBoundOf(WAIT_MS, () => withPositionHeld(stream, SPACE, async first => first, 'test'));
    assert.equal(seen.length, 1);
    assert.equal(seen[0].operation, WAIT_MS, 'an operation of the read may take longer than one of its caller');
    assert.ok(seen[0].left <= WAIT_MS, `the read has ${seen[0].left} ms, its caller ${WAIT_MS}`);
    assert.ok(stamped >= before, 'the stamp is not the wall clock\'s');
    assert.deepEqual(said, [failure]);
  });

  it('a stream that can stamp without its read does not stamp while the read still runs', async () => {
    const SCOPE_MS = 400;
    const said = [];
    const { stream, answer } = slowStream({ onSeedFailure: { policy: 'wall-clock', report: err => said.push(err) } });
    const top = Date.now() * 2_000;
    const stamping = withinWriteBoundOf(SCOPE_MS, () => withPositionHeld(stream, SPACE, async first => first, 'test'));
    await elapse(2 * SCOPE_MS, 'simulated latency: the read ends after its caller would have stopped waiting for it');
    answer(top);
    assert.equal(await stamping, top + 1, 'the stamp stands below what the read found');
    assert.equal(said.length, 0, 'a read that was only slow was said to have failed');
  });
});
