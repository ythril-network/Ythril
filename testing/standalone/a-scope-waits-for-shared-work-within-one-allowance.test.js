/**
 * A scope's waits for work that others share are counted together, so they never use up the scope (bundle-491, Q-1192). Pure: no database.
 *
 * ## The defect
 *
 * A peer's page writes many records in one scope, and each write waits for the update of the space's triple index. Each wait had a limit of
 * its own, half of the time the scope had left. Ten writes behind an update that hangs left a thousandth of the scope: the rest of the page
 * failed, and its next try got no further.
 *
 * ## The rule (`waitForShared`, `db/write-bound.ts`)
 *
 *  1. All waits of a scope for one work take at most a quarter of the scope's time, those of its inner scopes included, whether the work
 *     finishes or not.
 *  2. A scope that gave a work up does not wait for it again.
 *  3. One wait takes at most half of what the scope has left, and at most what one of its operations may take.
 *  4. Work that has finished is always taken, and one work's waits take nothing from another's.
 *  5. A wall clock that is set back during a wait gives the scope no more time to wait.
 *
 * Run: node --test testing/standalone/a-scope-waits-for-shared-work-within-one-allowance.test.js   (requires a prior build of server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { boundTimeLeft, waitForShared, withinHousekeepingBound, withinWriteBoundOf } from '../../server/dist/db/write-bound.js';
import { elapse } from '../_shared/sleep.mjs';

const SCOPE_MS = 8_000;
const never = () => new Promise(() => {});
/** Run `fn` in a scope of {@link SCOPE_MS} and answer how long it took. */
async function inScope(fn) {
  const began = Date.now();
  await withinWriteBoundOf(SCOPE_MS, fn);
  return Date.now() - began;
}

describe('a scope waits for shared work within one allowance', () => {
  it('waits that finish are counted together', async () => {
    const ONE_MS = 200;
    const TIMES = 25;
    let unfinished = 0;
    const took = await inScope(async () => {
      for (let n = 0; n < TIMES; n++) {
        const waited = await waitForShared('work', elapse(ONE_MS, 'simulated latency: one update of the index'));
        if (!waited.finished) unfinished++;
      }
    });
    assert.ok(took < SCOPE_MS / 2, `${TIMES} waits of ${ONE_MS} ms took ${took} ms of the scope's ${SCOPE_MS}`);
    assert.ok(unfinished > 0 && unfinished < TIMES, `${unfinished} of ${TIMES} waits ended early: the scope waited for all or for none`);
  });

  it('a scope that gave a work up does not wait for it again, also not in an inner scope', async () => {
    const OPERATION_MS = 200;
    const took = await inScope(async () => {
      for (let n = 0; n < 9; n++) {
        const waited = await withinHousekeepingBound(() => waitForShared('work', never()), { opMs: OPERATION_MS });
        assert.equal(waited.finished, false);
      }
    });
    assert.ok(took < 6 * OPERATION_MS, `nine waits took ${took} ms, one operation may take ${OPERATION_MS}`);
  });

  it('a wall clock that is set back during a wait gives the scope no more time to wait', async (t) => {
    const began = performance.now();
    await withinWriteBoundOf(SCOPE_MS, async () => {
      const waited = waitForShared('work', elapse(200, 'simulated latency: one update of the index'));
      // Back only until this wait has ended: the scope's own deadline is a time of the same clock.
      const back = Date.now() - SCOPE_MS;
      t.mock.method(Date, 'now', () => back);
      await waited;
      t.mock.restoreAll();
      await waitForShared('work', never());
    });
    const took = performance.now() - began;
    assert.ok(took < 3 * SCOPE_MS / 8, `the waits took ${took} ms, a quarter of the scope is ${SCOPE_MS / 4}`);
  });

  it('a wait that begins late leaves the scope a good part of its rest', async () => {
    const LATE_MS = 6_400;
    let left;
    await inScope(async () => {
      await elapse(LATE_MS, 'simulated latency: the work of the page before the wait');
      await waitForShared('work', never());
      left = boundTimeLeft();
    });
    const rest = SCOPE_MS - LATE_MS;
    assert.ok(left > rest / 8, `${left} ms are left of the ${rest} ms the scope had when the wait began`);
  });

  it('a finished work is taken after the scope gave another try of it up, and another work has its own allowance', async () => {
    await inScope(async () => {
      assert.equal((await waitForShared('work', never())).finished, false);
      assert.deepEqual(await waitForShared('work', Promise.resolve('done')), { finished: true, value: 'done' });
      assert.equal((await waitForShared('other', elapse(100, 'simulated latency: another work'))).finished, true, 'the first work used up the allowance of the other');
    });
  });

  it('a caller in no scope waits as long as the work takes', async () => {
    assert.equal((await waitForShared('work', elapse(300, 'simulated latency: the work'))).finished, true);
  });
});
