/**
 * The late confirmation of the deferred spaces takes one waiter slot for its whole walk, so a waiter of another kind is not queued behind it
 * (bundle-446 lens round, finding R3).
 *
 * ## What it prevents
 *
 * When database search returns, its waiters run three at a time (`EMIT_CONCURRENCY`). The waiter of a deferred space awaits the confirmation of
 * that space (F1), which polls the space's indexes for up to the readiness timeout (ten minutes). One waiter per deferred space therefore held
 * a slot each for the whole poll: a fourth deferred space, and every other waiter registered after them (the search-index-presence reconcile of a
 * collection, `search-index-presence.ts`), waited up to ten minutes per three earlier spaces before it ran at all.
 *
 * ## The rule
 *
 * The deferred spaces of one confirmation walk register ONE waiter. It awaits the walk behind it (so the waiter ends with the late
 * confirmation, F1), the walk stays bounded by its own concurrency, and the waiter holds one slot: the other two run what waits beside it.
 * A space deleted while it waited is skipped when the waiter runs.
 *
 * ## Seen
 *
 * Red on b20688872: the registration is a loop over the deferred spaces with an `afterSearchUp` each (4 waiters for 4 spaces).
 *
 * Run: node --test testing/standalone/a-late-confirmation-takes-one-waiter-slot-per-walk.test.js (after `npm run build:server`)
 */
import { describe, it, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bodyOf } from './_structural-window.mjs';

const CONFIRMATION = readFileSync('server/src/spaces/index-confirmation.ts', 'utf8');

describe('the late confirmation of the deferred spaces holds one waiter slot', () => {
  it('the registration is not a loop over the deferred spaces with a waiter each', () => {
    const fn = bodyOf(CONFIRMATION, 'confirmSpaceIndexesInBackground', 'the background pass');
    const code = fn.replace(/\/\*[^]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(code, /for\s*\(\s*const\s+\w+\s+of\s+deferred\s*\)[^]*?afterSearchUp\(/, 'a waiter is registered per deferred space: each holds a slot for the whole readiness poll');
  });

  describe('behaviour, on the production readiness', () => {
    let confirmation, readiness;
    before(async () => {
      confirmation = await import('../../server/dist/spaces/index-confirmation.js');
      readiness = await import('../../server/dist/spaces/search-readiness.js');
    });
    beforeEach(() => readiness.resetSearchReadyProbe());

    it('four deferred spaces register one waiter, and a waiter registered after them is a second, not a fifth', () => {
      assert.equal(typeof confirmation.deferConfirmation, 'function', 'index-confirmation.js exports no deferConfirmation: the registration of the late walk has no name');
      confirmation.deferConfirmation(['a', 'b', 'c', 'd']);
      assert.equal(readiness.searchReadinessSnapshot().waiting, 1, 'four deferred spaces took more than one waiter');
      readiness.afterSearchUp('presence:b446_x_entities', () => undefined);
      assert.equal(readiness.searchReadinessSnapshot().waiting, 2);
    });

    it('two walks register two waiters: the second does not replace the first', () => {
      confirmation.deferConfirmation(['a', 'b']);
      confirmation.deferConfirmation(['c', 'd']);
      assert.equal(readiness.searchReadinessSnapshot().waiting, 2, 'a second walk\'s waiter replaced the first\'s: its spaces are never confirmed');
    });
  });
});
