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
 *  4. No stream stamps without its read (bundle-507, Q-1227): a stamp from the wall clock alone can stand below a position a peer has
 *     passed, and is then never sent to it. A write whose read failed is refused, and the next caller reads again.
 *
 * Run: node --test testing/standalone/a-position-seed-has-a-bound-of-its-own.test.js   (requires a prior build of server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { boundOperationMs, boundTimeLeft, housekeepingOpMs, withinHousekeepingBound, withinWriteBoundOf } from '../../server/dist/db/write-bound.js';
import { isWriteTimeout } from '../../server/dist/db/write-timeout.js';
import { createPositionStream, settledPositionCap, withPositionHeld } from '../../server/dist/util/position-clock.js';
import { POSITIONS_SEED_UNAVAILABLE } from '../../server/dist/util/errors.js';
import { log } from '../../server/dist/util/log.js';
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

  it('a read that goes on for seconds is said once, with the space, while it still runs; one that ends at once is not', async (t) => {
    const lines = [];
    t.mock.method(log, 'warn', line => { lines.push(line); });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const quick = slowStream();
    quick.answer(0);
    await settledPositionCap(quick.stream, 'b507-quick');
    const { stream, answer } = slowStream();
    const waiting = [settledPositionCap(stream, 'b507-slow'), settledPositionCap(stream, 'b507-slow')];
    t.mock.timers.tick(4_999);
    assert.deepEqual(lines, []);
    t.mock.timers.tick(1);
    assert.deepEqual(lines, ["The position clock of space 'b507-slow' (b491-seed) is still being read from the database after 5 s; what needs it waits or is refused until then"]);
    answer(0);
    await Promise.all(waiting);

    // A read that failed is not running any more, and a second slow one of the space within the window has been said already.
    const failing = createPositionStream({ name: 'b507-failing', unit: 'microseconds', seed: async () => { throw new Error('the read failed'); } });
    await assert.rejects(settledPositionCap(failing, 'b507-failing'));
    t.mock.timers.tick(5_000);
    assert.equal(lines.length, 1, `a read that has ended is said to be running: ${lines.join(' | ')}`);
    const { stream: later, answer: end } = slowStream();
    const waitingLater = settledPositionCap(later, 'b507-slow');
    t.mock.timers.tick(5_000);
    assert.equal(lines.length, 1, 'the same space was said twice within a window');
    end(0);
    await waitingLater;
  });

  for (const unit of ['microseconds', 'milliseconds']) {
    it(`a stream of ${unit} refuses a write whose read failed, and the next write reads again`, async () => {
      const failure = new Error('the store does not answer');
      let reads = 0;
      let written = 0;
      const stream = createPositionStream({ name: 'b507-seed', unit, seed: async () => { if (++reads === 1) throw failure; return 0; } });
      const write = () => withPositionHeld(stream, SPACE, async () => { written++; }, 'test');
      await assert.rejects(write, err => err.code === POSITIONS_SEED_UNAVAILABLE && err.cause === failure);
      assert.equal(written, 0, 'the write ran with a stamp nobody could check');
      await write();
      assert.deepEqual([reads, written], [2, 1]);
    });
  }
});
