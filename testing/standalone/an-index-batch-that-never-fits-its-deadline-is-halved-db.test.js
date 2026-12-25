/**
 * A batch of a space's triple index that does not fit the deadline of a run is not sent again as it is, so the index moves on
 * (bundle-491, Q-1192).
 *
 * ## The rule
 *
 * A batch of the follower (`rdf/triple-index/follow.ts`) or of a rebuild (`rebuild.ts`) has a deadline, and one it did not commit is rolled
 * back. A batch too large for the deadline would therefore be cut off every time: the index would stand still, or never be built.
 *
 *  1. The run after a failed one takes half as many records, of the records' positions and of the journal alike.
 *  2. Batches that land quickly grow back, so a store that hung for a while does not leave the index slow.
 *  3. Records that share one position land in one batch, however small the batches became.
 *  4. A rebuild reads a page that did not fit again with half the records, and goes on.
 *  5. A run does not begin a batch when less time is left than the last one needed: it ends, and the next run goes on from there.
 *
 * ## How a batch is kept from landing
 *
 * By a real lock: another session's open transaction holds the index row of one record, so every batch with that record conflicts until the
 * run's deadline, and a batch without it lands. The result does not depend on how fast the machine is.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-index-batch-that-never-fits-its-deadline-is-halved-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { elapse } from '../_shared/sleep.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta } from './_sparql-doors.mjs';
import { buildIndexes, entityDoc, followUntilReady, holdLease, landAll } from './_triple-index-read.mjs';
import { assertIndexEqualsRecords, rebuildModule } from './_triple-index-rebuild.mjs';
import { indexState } from './_triple-index.mjs';
import { eventually, holdDocumentLock, settleWithin, withWriteBound } from './_write-faults.mjs';

const skip = await mongoSkipReason();

/** One space a case: the size of a space's batches is kept between runs. */
const [HALF, ROOM, GROWS, TIED, JOURNAL, REBUILD] = ['half', 'room', 'grows', 'tied', 'journal', 'rebuild'].map(name => `b491-half-${name}`);
/** Every run of a failing case ends here; what it could have landed does not matter. */
const SHORT = { writeTimeoutMs: 1_000, holdDeadlineMs: 1_000 };
/** The same for a row of failures: one of them that ends before its batch began costs a halving, and there are more than enough. */
const SHORTEST = { writeTimeoutMs: 400, holdDeadlineMs: 400 };
/** More failures than halvings from the full batch to the smallest. */
const FAILURES = 10;
/** Time enough for a part of the batch, and short enough for a run that is cut off. */
const MIDDLE = { writeTimeoutMs: 3_000, holdDeadlineMs: 3_000 };
const WAIT_MS = 30_000;

let d, follow;

const entities = (space) => d.col(d.spaceCollection(space, 'entities'));
const rowId = (n) => `b-${String(n).padStart(5, '0')}`;
const posOf = async (space, n) => (await entities(space).findOne({ _id: rowId(n) })).pos;
const standsAt = async (space) => (await indexState(d, space)).appliedPos;
const holdRecord = (space, n) => holdDocumentLock(d.door.mongo, `${space}_rdf_records`, { insert: { _id: `entity:${rowId(n)}` } });

/** One full batch of records in `space`, and `more`, that its index does not have yet. */
async function landFullBatch(space, more = 0) {
  await holdLease(d, space);
  await landAll(d, space, Array.from({ length: follow.BATCH_RECORDS + more }, (_, n) => ['entities', entityDoc(space, rowId(n), `Name ${n}`, 'thing')]));
  await d.col(`${space}_rdf_state`).updateOne({ _id: 'lease' }, { $set: { until: 0 } });
}

/** One run of `space`'s follower that has to fail within `bound`. */
async function failedRun(space, bound) {
  const run = await withWriteBound(bound, () => settleWithin(follow.followTripleIndexNow(space), WAIT_MS));
  assert.ok(run.settled && !run.ok, `fixture: the run ${run.settled ? 'ended as if nothing had held it up' : 'was still waiting'}`);
}

/** Make the runs of `space` fail until its batches are as small as they get. */
async function failOften(space) {
  const lock = await holdRecord(space, 0);
  try { for (let i = 0; i < FAILURES; i++) await failedRun(space, SHORTEST); } finally { await lock.release(); }
}

async function assertAllIndexed(space) {
  await followUntilReady(d, space);
  assert.equal(await d.col(`${space}_rdf_records`).countDocuments({ _id: /^entity:b-/ }), follow.BATCH_RECORDS, 'a record of the space is missing in the index');
}

describe('an index batch that never fits its deadline is halved', { skip }, () => {
  before(async () => {
    const spaces = [HALF, ROOM, GROWS, TIED, JOURNAL, REBUILD];
    d = await openSparqlDoors({ suite: 'b491-half-batch', spaces: spaces.map(id => ({ id, meta: rdfMeta(id) })) });
    follow = await import('../../server/dist/rdf/triple-index/follow.js');
    await buildIndexes(spaces);
    // One run each, so every space has the lease row the cases take.
    for (const space of spaces) await followUntilReady(d, space);
  });
  after(async () => { await d?.close(); });

  it('the run after a failed one lands the half that fits', async () => {
    // Above the half and inside the full batch.
    const held = Math.floor(follow.BATCH_RECORDS * 0.6);
    await landFullBatch(HALF);
    const before = await standsAt(HALF);
    const lock = await holdRecord(HALF, held);
    try {
      await failedRun(HALF, SHORT);
      assert.equal(await standsAt(HALF), before, 'fixture: a batch landed although one of its records is held');
      // Time enough for the half on a loaded machine; what follows it meets the held record, which is let go once the half has landed.
      const HALF_MS = 10_000;
      await withWriteBound({ writeTimeoutMs: HALF_MS, holdDeadlineMs: HALF_MS }, async () => {
        const running = settleWithin(follow.followTripleIndexNow(HALF), WAIT_MS);
        const first = await posOf(HALF, 0);
        const moved = await eventually(async () => await standsAt(HALF) >= first, HALF_MS);
        const at = await standsAt(HALF);
        const heldAt = await posOf(HALF, held);
        await lock.release();
        assert.ok((await running).settled, 'fixture: the run was still waiting');
        assert.ok(moved, `the index still stands at ${at}: the run after the failed one took the same batch again`);
        assert.ok(at < heldAt, 'fixture: the held record was applied');
      });
    } finally { await lock.release(); }
    await assertAllIndexed(HALF);
  });

  it('a run ends before a batch it has no time left for, and is no failure', async () => {
    const RUN_MS = 12_000;
    const HELD_MS = 7_000;
    const MORE = 100;
    await landFullBatch(ROOM, MORE);
    const lock = await holdRecord(ROOM, 0);
    let run;
    try {
      run = await withWriteBound({ writeTimeoutMs: RUN_MS, holdDeadlineMs: RUN_MS }, async () => {
        const running = settleWithin(follow.followTripleIndexNow(ROOM), WAIT_MS);
        // The first batch lands after more than half of the run: a second one like it would be cut off and rolled back.
        await elapse(HELD_MS, 'simulated latency: the database holds the first batch up for more than half of the run');
        await lock.release();
        return running;
      });
    } finally { await lock.release(); }
    assert.ok(run.settled && run.ok, `the run ${run.settled ? `failed: ${run.error?.message}` : 'was still waiting'}`);
    const at = await standsAt(ROOM);
    assert.ok(at >= await posOf(ROOM, 0), 'fixture: the first batch did not land');
    assert.ok(at < await posOf(ROOM, follow.BATCH_RECORDS + MORE - 1), 'the run began a batch although less time was left than the last one took');
    await followUntilReady(d, ROOM);
    assert.equal(await d.col(`${ROOM}_rdf_records`).countDocuments({ _id: /^entity:b-/ }), follow.BATCH_RECORDS + MORE, 'a record of the space is missing in the index');
  });

  it('batches made small by failed runs grow again once they land quickly', async () => {
    await landFullBatch(GROWS);
    await failOften(GROWS);
    await follow.followTripleIndexNow(GROWS);
    const [at, wanted] = [await standsAt(GROWS), await posOf(GROWS, follow.BATCH_RECORDS / 5)];
    assert.ok(at >= wanted, `one run after the failures the index stands at ${at}, below ${wanted}: its batches stayed small`);
    await assertAllIndexed(GROWS);
  });

  it('records that share one position land together, however small the batches became', async () => {
    await landFullBatch(TIED);
    await entities(TIED).updateMany({ _id: { $lt: rowId(40) } }, { $set: { pos: await posOf(TIED, 0) } });
    await failOften(TIED);
    await assertAllIndexed(TIED);
  });

  it('a journal whose rows never fit in one batch is cleared in smaller ones', async () => {
    await landFullBatch(JOURNAL);
    await assertAllIndexed(JOURNAL);
    const journal = d.door.mongo.getDb().collection(`${JOURNAL}_rdf_dirty`);
    await journal.insertMany(Array.from({ length: follow.BATCH_RECORDS }, (_, n) => ({ _id: `half-${rowId(n)}`, key: `entity:${rowId(n)}`, done: true, at: Date.now() })));
    const lock = await holdDocumentLock(d.door.mongo, `${JOURNAL}_rdf_records`, { filter: { _id: `entity:${rowId(Math.floor(follow.BATCH_RECORDS * 0.6))}` } });
    let left = follow.BATCH_RECORDS;
    try {
      // The rows have no order, so the held one may be in the first half too: a few halvings, and a part without it lands.
      for (let i = 0; i < 5 && left === follow.BATCH_RECORDS; i++) { await withWriteBound(MIDDLE, () => settleWithin(follow.followTripleIndexNow(JOURNAL), WAIT_MS)); left = await journal.countDocuments({}); }
    } finally { await lock.release(); }
    assert.ok(left > 0 && left < follow.BATCH_RECORDS, `${left} journal rows are left: every run took the same batch again`);
    await assertAllIndexed(JOURNAL);
  });

  it('a rebuild goes on with a smaller page when one does not fit', async () => {
    await landFullBatch(REBUILD);
    const { beginTripleIndexBuild, fillTripleIndexBuild, swapTripleIndexBuild } = await rebuildModule();
    const build = await beginTripleIndexBuild(REBUILD);
    assert.ok(build, 'fixture: the build row was not free');
    const built = d.door.mongo.getDb().collection(build.target.records);
    const lock = await holdDocumentLock(d.door.mongo, build.target.records, { insert: { _id: `entity:${rowId(Math.floor(follow.BATCH_RECORDS * 0.6))}` } });
    let landed;
    const filled = await withWriteBound(MIDDLE, async () => {
      const filling = settleWithin(fillTripleIndexBuild(build), 2 * WAIT_MS);
      try { landed = await eventually(async () => await built.countDocuments({}) > 0, 4 * MIDDLE.holdDeadlineMs); } finally { await lock.release(); }
      return filling;
    });
    assert.ok(landed, `no page landed while one record was held: ${filled.error?.message ?? 'the same page was taken again'}`);
    assert.ok(filled.settled && filled.ok, `the rebuild did not go on: ${filled.error?.stack}`);
    await swapTripleIndexBuild(build);
    await followUntilReady(d, REBUILD);
    await assertIndexEqualsRecords(assert, d, REBUILD);
  });
});
