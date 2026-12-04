/**
 * The room one import is given keeps the process alive at its bound in a container of 4 GiB: the rule and the measurement are in
 * `_import-memory-alive.mjs`, which holds one file per container size (bundle-385: the three sizes in one file ran 89 s).
 *
 * ## Its time alone
 *
 * Alone it takes 44 s (measured 2026-12-04). That is the slower of two runs of the child in a container of its own, taken while
 * other runs held 12 of the machine's 16 CPUs; the child is one thread, so load only slows it and its time alone is at most that.
 * A recorded run reads more beside the other files of its job: the time of the crowd. Nearly all of it is the import code this
 * file measures (the digests, the index, the meter and the collections of a heap filled to the room), so filling less would test
 * a smaller room than the instance computes; it is not cut.
 *
 * Run: node --test testing/standalone/the-import-memory-room-keeps-the-process-alive-at-4-gib.test.js (after the server build)
 */
import { describe, it } from 'node:test';
import { assertAliveAtBound, ALIVE_CHILD_MS } from './_import-memory-alive.mjs';

describe('every holder at its bound, in a container of 4 GiB', { timeout: ALIVE_CHILD_MS + 10_000 }, () => {
  it('4 GiB: the process lives through the door\'s inference, the act\'s first phase and second phase at the room, each refused just past it', async () => {
    await assertAliveAtBound(4);
  });
});
