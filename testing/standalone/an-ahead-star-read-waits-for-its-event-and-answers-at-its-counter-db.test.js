/**
 * A star read whose counter is past its overlay's head waits a bounded time for the event that reaches it (Q-961, slice S13i, change 3;
 * `server/src/rdf/star/overlay.ts` `StarOverlay.reached`).
 *
 * ## The rules
 *
 * `reached(writes, waitMs)` answers whether the overlay's head reached `writes` within `waitMs`:
 *
 * 1. **The event arrives.** `true` once the event of `writes` is taken, before the wait ends; at once for a counter already reached; the
 *    view at that counter is then served (that it holds the write is held at the door, in
 *    `the-star-path-answers-a-read-whose-commit-event-is-late-db.test.js`).
 * 2. **A gap.** An event past the next counter closes the overlay: `false` at once, not at the wait's end.
 * 3. **A close.** `close` (its bound, a gap, a silent counter) answers every waiter `false` at once.
 * 4. **The timer.** With no event, `false` once `waitMs` passed, and not before.
 * 5. **The waiter cap.** With `OVERLAY_MAX_WAITERS` (1 024) reads waiting, the next is answered `false` at once; the ones waiting stay.
 *
 * ## Seen red
 *
 * On 7007b6bb2 every rule fails at `the overlay answers whether its head reached a counter (StarOverlay.reached)`: there is no wait.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-ahead-star-read-waits-for-its-event-and-answers-at-its-counter-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { commitWithLateEvent, writesOf } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-ahead-wait';
const LONG_MS = 5_000;
let sp, overlayMod, cache;
/** The overlay this spec feeds from the index's applies, or `null`. */
let fed = null;

/** A fresh load at the counter now, and an overlay over it that takes every apply from here. */
async function freshOverlay() {
  cache.drop(S);
  const base = await cache.load(S, { pageRows: 5_000 });
  fed = new overlayMod.StarOverlay(base);
  assert.equal(typeof fed.reached, 'function', 'the overlay answers whether its head reached a counter (StarOverlay.reached)');
  return fed;
}
/** `reached` timed: its answer and the milliseconds it took. */
async function timedReach(overlay, writes, waitMs) {
  const t = performance.now();
  const ok = await overlay.reached(writes, waitMs);
  return { ok, ms: performance.now() - t };
}

describe('an ahead star read waits for its event', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-ahead-wait', S);
    const applied = await import('../../server/dist/rdf/triple-index/applied.js');
    applied.onTripleIndexApplied((event) => { if (event.spaceId === S) fed?.ingest(event); });
    overlayMod = await import('../../server/dist/rdf/star/overlay.js');
    const { SnapshotCache } = await import('../../server/dist/rdf/star/limits.js');
    cache = new SnapshotCache(() => ({ spaceBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 }));
  });
  after(async () => { fed = null; await sp?.d.close(); });

  it('the event arrives: true before the wait ends, and the view at its counter is served', async () => {
    const overlay = await freshOverlay();
    const head = await writesOf(sp.d, S);
    assert.equal((await timedReach(overlay, head, LONG_MS)).ok, true, 'a counter already reached');
    const late = await commitWithLateEvent(sp, S, 40);
    const r = await timedReach(overlay, late.writes, LONG_MS);
    assert.equal(r.ok, true, 'the event reached the counter');
    assert.ok(r.ms < LONG_MS / 2, `answered when the event came, not at the wait's end: ${r.ms} ms`);
    const view = overlay.viewAt(late.writes);
    assert.equal(typeof view, 'object', `the view at the counter is served: ${String(view)}`);
  });

  it('a gap: false at once, and the overlay is closed', async () => {
    const overlay = await freshOverlay();
    const late = await commitWithLateEvent(sp, S, 40, { gap: true });
    const r = await timedReach(overlay, late.writes, LONG_MS);
    assert.equal(r.ok, false, 'a gap reached the counter');
    assert.ok(r.ms < LONG_MS / 2, `answered at the gap, not at the wait's end: ${r.ms} ms`);
    assert.equal(overlay.closed, 'gap');
  });

  it('a close answers every waiter false at once', async () => {
    const overlay = await freshOverlay();
    const head = overlay.head;
    const waiting = [timedReach(overlay, head + 1, LONG_MS), timedReach(overlay, head + 3, LONG_MS)];
    overlay.close('full');
    for (const r of await Promise.all(waiting)) {
      assert.equal(r.ok, false);
      assert.ok(r.ms < LONG_MS / 2, `answered at the close: ${r.ms} ms`);
    }
    assert.equal((await timedReach(overlay, head + 1, LONG_MS)).ok, false, 'a closed overlay answers false at once');
  });

  it('with no event: false once the wait passed, and not before', async () => {
    const overlay = await freshOverlay();
    const r = await timedReach(overlay, overlay.head + 1, 120);
    assert.equal(r.ok, false);
    assert.ok(r.ms >= 115, `the wait ended early: ${r.ms} ms`);
    assert.ok(r.ms < LONG_MS / 2, `the wait ran past its bound: ${r.ms} ms`);
  });

  it('the waiter cap: with 1 024 reads waiting the next is answered false at once, and the ones waiting stay', async () => {
    const overlay = await freshOverlay();
    const head = overlay.head;
    let settled = 0;
    const waiting = Array.from({ length: 1_024 }, () => overlay.reached(head + 1, LONG_MS).then((ok) => { settled++; return ok; }));
    const r = await timedReach(overlay, head + 1, LONG_MS);
    assert.equal(r.ok, false, 'the read past the cap waited');
    assert.ok(r.ms < LONG_MS / 2, `the read past the cap was not answered at once: ${r.ms} ms`);
    assert.equal(settled, 0, 'a read under the cap was answered when the cap refused one');
    overlay.close('full');
    assert.deepEqual(new Set(await Promise.all(waiting)), new Set([false]));
  });
});
