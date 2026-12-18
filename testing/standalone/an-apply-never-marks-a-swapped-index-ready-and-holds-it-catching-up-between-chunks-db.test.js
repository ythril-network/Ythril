/**
 * An apply prepared under one build never lands on the next, and an apply in several chunks leaves the index `catching-up` until its last chunk (Q-961 S15
 * fix round, review findings F2 and F8; `server/src/rdf/triple-index/follow.ts` `applyInChunks`, `store.ts` `applyTripleIndexBatch`).
 *
 * ## The cases
 *
 * 1. **F2: a swap between the follower's read and its apply.** The follower is held at its read of the forms; a build is swapped in (a new build id, applied
 *    time at the build's start, `catching-up`, and the time its fill ended by well above the run's end); the follower is let go. Its apply must not land: the
 *    index stays the swapped-in build, `catching-up`, at the applied time the swap wrote. Before the fix the apply checked the form and the applied time's
 *    range but not the build, and marked the swapped-in build `ready` at the run's end, below the time its fill ended by: a commit the fill read in part
 *    (one record before it, another after) was then in the index in part.
 * 2. **F8: the chunks of one apply.** A range of 600 changed records is applied in two chunks (500 and 100). Between the chunks the stored status is
 *    `catching-up`, so a verdict that re-reads the state under its first read time (the second look after a catch-up) refuses the index while it holds the
 *    first chunk's records and not the second's; the last chunk writes `ready`. Before the fix the status stayed `ready` between the chunks.
 * 3. **A run cut between its chunks, then an apply of another process that ends below it.** The first chunk of the 600 has landed and the run loses its
 *    lease before the second; another process, whose stream stands behind the first run's end time, takes the lease and applies its own range, which ends
 *    below the 600 records' commits and so holds no key of them. Its apply must not mark the index `ready` while it holds 500 of the 600 records of one
 *    write: a chunk but the last records the end time of its run (`readyAfterTs`), and only an apply that ends at or after it turns the index `ready`.
 *    Before the fix the second apply passed the applied-time range check (the first chunk moved no `appliedTs`) and wrote `ready` over the first chunk's
 *    records (the checker's `two` mix, seed 25351: W=3, readAt=2, rows {r3:v1, r1:v2} of a commit of r1, r2 and r3).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-apply-never-marks-a-swapped-index-ready-and-holds-it-catching-up-between-chunks-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { followUntilReady } from './_triple-index-read.mjs';
import { pauseFollower, rawCollection, stopFollowerWakes, leaseTakesWithin } from './_star-path.mjs';
import { waitFor } from '../_shared/wait-for.mjs';
import { inOwnRequest } from './_own-request.mjs';

const skip = await mongoSkipReason();
const S = 'q961-s15fix-swap';
let sp;

const factDoc = (id, text) => ({ _id: id, spaceId: S, seq: 1, fact: text, tags: [], entityIds: [], createdAt: '2026-03-04T05:06:07.000Z', updatedAt: '2026-03-04T05:06:07.000Z',
  author: { instanceId: 'tix-author', instanceLabel: 'Tix' } });
const stateRow = () => sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
/** How long cases 2 and 3 give a wake of their commits to start a run before they hold their own: a stream on an idle host shows a commit within it. */
const WAKE_MS = 2_000;
const clusterTimeModule = () => import('../../server/dist/rdf/triple-index/cluster-time.js');

describe('an apply never marks a swapped index ready, and the index is catching-up between the chunks of one apply', { skip }, () => {
  // No wake starts a run: cases 2 and 3 hold the second lease take of the run they start, which a wake's run of the same commits would
  // otherwise take first (Full run 48998900651: case 3 held a run that came after both chunks of the wake's, 600 records where it meant 500).
  let wakesBack = () => undefined;
  before(async () => { sp = await openStarSpace('q961-s15fix-swap', S); wakesBack = await stopFollowerWakes(S); });
  after(async () => { wakesBack(); await sp?.d.close(); });
  beforeEach(async () => { await followUntilReady(sp.d, S); });

  it('(1) a swap lands between the follower\'s read of the forms and its apply: the apply does not land, the swapped-in index stays catching-up', async () => {
    const { timestampOf, timeOf } = await clusterTimeModule();
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    const before = await stateRow();
    const held = await pauseFollower(S);
    // A commit for the follower to apply, written outside the journal.
    await rawCollection(sp.d, sp.d.spaceCollection(S, 'facts')).insertOne(factDoc('s15fix-swap-fact', 'S15 fix swap'));
    const run = followTripleIndexNow(S);
    try {
      try {
        await held.reached;
        // The swap another process makes: a new build, applied at a time inside the held run's range, the time its fill ended by far above the run's end.
        const from = timeOf(before.appliedTs);
        const swapped = { buildId: 'abcdef0123456789', status: 'catching-up', appliedTs: timestampOf(from + 1n), readyAfterTs: timestampOf(from + (1n << 40n)) };
        await sp.d.col(`${S}_rdf_state`).updateOne({ _id: 'state' }, { $set: swapped });
      } finally { held.open(); }
      await run.catch(() => undefined);
      const after = await stateRow();
      assert.equal(after.buildId, 'abcdef0123456789', 'the swapped-in build is the index\'s build');
      assert.equal(after.status, 'catching-up', `the apply the swap overtook marked the swapped-in build ${after.status} (applied time ${timeOf(after.appliedTs)}, its fill ended by ${timeOf(after.readyAfterTs)})`);
      assert.equal(timeOf(after.appliedTs), timeOf(before.appliedTs) + 1n, 'the apply moved no applied time of the swapped-in build');
    } finally {
      // The state above was bent; build the index whole again for the next case.
      const { rebuildTripleIndex } = await import('../../server/dist/rdf/triple-index/rebuild.js');
      assert.equal((await rebuildTripleIndex(S)).outcome, 'built');
    }
  });

  it('(2) an apply of 600 records in two chunks leaves the index catching-up between them and ready after the last', async () => {
    const { Collection } = await import('mongodb');
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    await followUntilReady(sp.d, S);
    const docs = Array.from({ length: 600 }, (_, i) => factDoc(`s15fix-chunk-${i}`, `S15 fix chunk ${i}`));
    await inOwnRequest(() => stream.withLandingStamp(S, docs.map(() => stream.localRow(1)), async (patches) => {
      await rawCollection(sp.d, sp.d.spaceCollection(S, 'facts')).insertMany(docs.map((d, i) => ({ ...d, ...patches[i] })));
    }, 'q961.s15fix'));
    assert.equal(await leaseTakesWithin(S, WAKE_MS), 0, 'no run but the case\'s own takes the lease: the stream\'s wake of the 600 commits started none');
    // Hold the follower's second take of its lease: it is taken between the chunks, after the first chunk's transaction committed.
    const original = Collection.prototype.updateOne;
    let takes = 0;
    let reached;
    const atSecond = new Promise((resolve) => { reached = resolve; });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    Collection.prototype.updateOne = function updateOne(filter, ...rest) {
      if (this.collectionName === `${S}_rdf_state` && filter?._id === 'lease' && Array.isArray(filter?.$or) && ++takes === 2) {
        return (async () => { reached(); await gate; return original.call(this, filter, ...rest); })();
      }
      return original.call(this, filter, ...rest);
    };
    let run;
    try {
      run = followTripleIndexNow(S);
      await Promise.race([atSecond, run.then(() => { throw new Error('the run ended without a second chunk: no lease was taken between chunks'); })]);
      const between = await stateRow();
      assert.equal(between.status, 'catching-up', `between the chunks of one apply the index is ${between.status}: a reader that kept its read time would take the first chunk's records without the second's`);
    } finally {
      Collection.prototype.updateOne = original;
      release();
    }
    await run;
    await waitFor(async () => (await stateRow()).status === 'ready', 10_000, 50, 'the index is ready after the last chunk');
    assert.equal(await sp.d.col(`${S}_rdf_records`).countDocuments({ _id: { $regex: '^fact:s15fix-chunk-' } }), 600, 'the index holds all 600 records');
  });

  it('(3) a run cut between its chunks, then another process\'s apply that ends below it: the index is not ready while it holds part of one write', async () => {
    const { Collection } = await import('mongodb');
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    const { applyTripleIndexBatch } = await import('../../server/dist/rdf/triple-index/store.js');
    const { timestampOf, timeOf } = await clusterTimeModule();
    await followUntilReady(sp.d, S);
    const before = await stateRow();
    const docs = Array.from({ length: 600 }, (_, i) => factDoc(`s15fix-cut-${i}`, `S15 fix cut ${i}`));
    await inOwnRequest(() => stream.withLandingStamp(S, docs.map(() => stream.localRow(1)), async (patches) => {
      await rawCollection(sp.d, sp.d.spaceCollection(S, 'facts')).insertMany(docs.map((d, i) => ({ ...d, ...patches[i] })));
    }, 'q961.s15fix'));
    const held = () => sp.d.col(`${S}_rdf_records`).countDocuments({ _id: { $regex: '^fact:s15fix-cut-' } });
    // The interleaving of Full run 48998900651, forced: the stream's wake of the 600 commits has its time to start a run before the hold below.
    assert.equal(await leaseTakesWithin(S, WAKE_MS), 0, 'no run but the case\'s own takes the lease: the stream\'s wake of the 600 commits started none');
    // Hold the run's second take of its lease, after its first chunk committed.
    const original = Collection.prototype.updateOne;
    let takes = 0;
    let reached;
    const atSecond = new Promise((resolve) => { reached = resolve; });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    Collection.prototype.updateOne = function updateOne(filter, ...rest) {
      if (this.collectionName === `${S}_rdf_state` && filter?._id === 'lease' && Array.isArray(filter?.$or) && ++takes === 2) {
        return (async () => { reached(); await gate; return original.call(this, filter, ...rest); })();
      }
      return original.call(this, filter, ...rest);
    };
    let run;
    try {
      run = followTripleIndexNow(S);
      await Promise.race([atSecond, run.then(() => { throw new Error('the run ended without a second chunk: no lease was taken between chunks'); })]);
      assert.equal(await held(), 500, 'the first chunk of the run landed');
      // Another process takes the lease (the run's ran out) and applies the range its stream certified: from the stored applied time to one tick after it,
      // below the 600 records' commits, so it reads no key of them.
      await original.call(sp.d.col(`${S}_rdf_state`), { _id: 'lease' }, { $set: { owner: 'q961-other-process', until: Date.now() + 600_000 } });
      const cut = await stateRow();
      const outcome = await applyTripleIndexBatch(S, {
        formKey: cut.formKey, owner: 'q961-other-process', changes: [], commits: { from: cut.appliedTs, to: timestampOf(timeOf(before.appliedTs) + 1n), move: true },
        appliedPos: 0, status: 'ready', ...(typeof cut.buildId === 'string' ? { buildId: cut.buildId } : {}),
      });
      const after = await stateRow();
      const count = await held();
      assert.ok(!(after.status === 'ready' && count > 0 && count < 600),
        `the other process's apply (${outcome}) left the index ${after.status} at applied time ${timeOf(after.appliedTs)} holding ${count} of the 600 records of one write`);
    } finally {
      Collection.prototype.updateOne = original;
      release();
    }
    await run.catch(() => undefined);
    // The lease is free again; the follower makes the index whole.
    await sp.d.col(`${S}_rdf_state`).updateOne({ _id: 'lease' }, { $set: { until: 0 } });
    await followUntilReady(sp.d, S);
    assert.equal(await held(), 600, 'the index holds all 600 records once the follower ran again');
  });
});
