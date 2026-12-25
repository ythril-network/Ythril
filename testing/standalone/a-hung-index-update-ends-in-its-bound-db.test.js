/**
 * An update of a space's triple index that the database does not answer ends in a bound of its own, so no write and no wipe waits for it
 * without a limit, and the index catches up afterwards (bundle-491, Q-1192).
 *
 * ## The rule
 *
 * Every write that takes a position waits for the follower of its space (`rdf/triple-index/follow.ts`) before it answers, and the runs of one
 * space queue behind each other. A run therefore has a deadline of its own, whoever started it:
 *
 *  1. A write answers while the database still holds the update up, and so does one that queued behind the hung run.
 *  2. A write that is counted as open around that wait is not counted any longer, so a wipe of the space gets past its drain.
 *  3. The deadline is the run's, never what is left of the scope it was started in; all writes of one scope together (a peer's page) answer
 *     while the scope still has time.
 *  4. The lease is given back after a run that was cut off, also when the take was never answered, and a release that fails does not hide why
 *     the run ended.
 *  5. Nothing is lost: what a run committed stays, the next run goes on from there, and a query reads the records meanwhile.
 *
 * ## How the update is held up
 *
 * By a real lock: another session's open transaction holds the lease row (the run's first write), the state row (its transaction) or one record
 * row of a later batch. The bound is set low for the case (`withWriteBound`). A case waits for its write at most {@link WAIT_MS}, far above the
 * bound and below the 60 s the server gives the lock's own transaction: a write that waits as long as the lock stands is reported, never waited for.
 *
 * ## Seen red
 *
 * On the unchanged follower (2026-12-24): the cases of rules 1 and 2 waited the whole {@link WAIT_MS}, the scope's run ended with the scope,
 * and the release was not said. The file as a whole passes the runner's 120 s there, because every waiting case waits to its end.
 * With the follower's bound alone, and `outsideWriteBound` still calling `exit`, the scope's case logged a release that failed at once: rule 4.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-hung-index-update-ends-in-its-bound-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { elapse } from '../_shared/sleep.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { build } from './_push-door.mjs';
import { openSparqlDoors, rdfMeta } from './_sparql-doors.mjs';
import { buildIndexes, entityDoc, edgeDoc, followUntilReady, holdLease, landAll } from './_triple-index-read.mjs';
import { assertIndexedAsStored, indexState } from './_triple-index.mjs';
import { eventually, holdDocumentLock, settleWithin, withWriteBound } from './_write-faults.mjs';
import { clearActEntries, resetRunnerForTest } from './_space-act-harness.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { parkDriverCall } from './_parked-driver-call.mjs';

const skip = await mongoSkipReason();

/** The space of every case but two. */
const S = 'b491-hung';
/** The space that is wiped. */
const W = 'b491-hung-wipe';
/** The space with more rows than one batch. */
const B = 'b491-hung-batches';

/** One call 1 s, one run 1.5 s: a run on a healthy database of one record needs a few milliseconds. */
const BOUND = { writeTimeoutMs: 1_000, holdDeadlineMs: 1_500 };
const WAIT_MS = 20_000;

let d, follow, merge, fence, runner, reader;

const entities = (space) => d.col(d.spaceCollection(space, 'entities'));
const land = (space, ...docs) => landAll(d, space, docs.map(doc => ['entities', doc]));
const lease = (space) => d.col(`${space}_rdf_state`).findOne({ _id: 'lease' });
const lockRow = (space, _id) => holdDocumentLock(d.door.mongo, `${space}_rdf_state`, { filter: { _id } });

/** Land `docs` while another process holds the lease, so the index is behind them, then let this process's follower at it again. */
async function landUnfollowed(space, ...docs) {
  await holdLease(d, space);
  await land(space, ...docs);
  await d.col(`${space}_rdf_state`).updateOne({ _id: 'lease' }, { $set: { until: 0 } });
}

/** Run `fn` with the row `_id` of `space`'s index state locked and the low bound set; the lock goes whatever happened. */
async function whileLocked(space, _id, fn, bound = BOUND) {
  const lock = await lockRow(space, _id);
  try { return await withWriteBound(bound, fn); } finally { await lock.release(); }
}

/** Assert `outcome` (`settleWithin`) ended by itself, and wait for the rest of it once the lock is gone. */
function assertEnded(outcome, what) {
  assert.ok(outcome.settled, `${what} was still waiting ${outcome.elapsedMs} ms after it began, for an index update the database does not answer`);
  assert.ok(outcome.ok, `${what} failed: ${outcome.error?.stack}`);
}

describe('an index update the database does not answer ends in its own bound', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'b491-hung-index', spaces: [S, W, B].map(id => ({ id, meta: rdfMeta(id) })) });
    follow = await import('../../server/dist/rdf/triple-index/follow.js');
    merge = await import('../../server/dist/brain/merge.js');
    fence = await import('../../server/dist/sync/space-transfer-fence.js');
    runner = await import('../../server/dist/spaces/space-act-runner.js');
    reader = await d.mint('b491-hung-reader', { [S]: d.row({ knowledge: 'read' }) });
    await buildIndexes([S, W, B]);
    // One run each, so every space has the lease row the cases lock.
    for (const space of [W, B]) await followUntilReady(d, space);
  });
  after(async () => { await d?.close(); });
  // Each case starts from an index that has everything; one that is not ready after the case before it fails here by name.
  beforeEach(async () => { await followUntilReady(d, S); });

  it('a merge answers while the update is held up, and is not counted as open afterwards', async () => {
    await land(S, entityDoc(S, 'm-stays', 'Stays', 'thing'), entityDoc(S, 'm-goes', 'Goes', 'thing'), entityDoc(S, 'm-other', 'Other', 'thing'));
    await landAll(d, S, [['edges', edgeDoc(S, 'm-edge', 'm-goes', 'm-other', 'knows')]]);
    const [stays, goes] = [await entities(S).findOne({ _id: 'm-stays' }), await entities(S).findOne({ _id: 'm-goes' })];
    let merging;
    await whileLocked(S, 'lease', async () => {
      merging = await settleWithin(merge.executeMerge(S, stays, goes, {}), WAIT_MS);
      assertEnded(merging, 'the merge');
      assert.equal(fence.spaceTransfersRunning(S), 0, 'the merge has answered and its write still counts as open');
    });
    assert.equal(await entities(S).findOne({ _id: 'm-goes' }), null, 'the merge is stored');
  });

  it('a wipe gets past its drain while the update of a counted write is held up', async () => {
    const [legacy, key] = ['a//b.txt', 'a/b.txt'];
    const { writeFile } = await import('../../server/dist/files/files.js');
    const { rekeyLegacy } = await import('../../server/dist/files/legacy-file-rekey.js');
    await writeFile(W, key, 'abc');
    await d.door.coll(W, 'files').insertOne(build.filemeta(W, legacy, 7, { sizeBytes: 3 }));
    // The insert takes no position, so it woke the follower without waiting for it. That run ends before the lock is taken: one that met the
    // lock would have started under the product's own bound, and the re-key's run would queue behind it for that long.
    await followUntilReady(d, W);
    let drained;
    const pastDrain = new Promise(resolve => { drained = resolve; });
    runner.setSpaceActHooksForTest({ afterDrain: async () => { drained(); } });
    let rekeying, act;
    try {
      await whileLocked(W, 'lease', async () => {
        rekeying = rekeyLegacy(W, key, [legacy]).then(() => null, err => err);
        // The marker at the old spelling lands in the re-key's own transaction, so its commit is visible: from here on it only waits for the
        // index, and it is counted. The row at the key says nothing, it was there before.
        assert.ok(await eventually(async () => await d.door.coll(W, 'files').countDocuments({ _id: legacy, feedMarker: true }) === 1, WAIT_MS),
          'fixture: the re-key never landed its row');
        let entry;
        d.loader.mutateConfig(cfg => { ({ entry } = runner.registerSpaceAct(cfg, { kind: 'wipe', localId: W }, Date.now())); });
        act = runner.runSpaceAct(entry.id);
        const waited = await settleWithin(pastDrain, WAIT_MS);
        assert.ok(waited.settled, `the wipe was still waiting ${waited.elapsedMs} ms after it began, for a write that waits for the index `
          + `(${fence.spaceTransfersRunning(W)} counted as open)`);
      });
      // The lock is gone, so the wipe's own delete of the index is held up by nothing.
      const done = await act;
      assert.equal(done.ok, true, `the wipe did not complete: ${JSON.stringify(done).slice(0, 300)}`);
      // Refused by the standing wipe after its commit, or through: either way it ended and left no count and no row.
      await rekeying;
      assert.equal(fence.spaceTransfersRunning(W), 0, 'the re-key left its count behind');
      assert.equal(await d.door.coll(W, 'files').countDocuments({}), 0, 'a row of the re-key survived the wipe');
    } finally {
      await act;
      clearActEntries(d.loader);
      resetRunnerForTest(runner);
    }
  });

  it('a write that queued behind the hung update answers too, and the next write after the lock brings the index up to date', async () => {
    await whileLocked(S, 'lease', async () => {
      const first = land(S, entityDoc(S, 'q-first', 'First', 'thing'));
      assert.ok(await eventually(async () => await entities(S).countDocuments({ _id: 'q-first' }) === 1, WAIT_MS), 'fixture: the first write never landed');
      const second = land(S, entityDoc(S, 'q-second', 'Second', 'thing'));
      const [one, two] = await Promise.all([settleWithin(first, WAIT_MS), settleWithin(second, WAIT_MS)]);
      assertEnded(one, 'the first write');
      assertEnded(two, 'the write behind it');
    });
    await land(S, entityDoc(S, 'q-third', 'Third', 'thing'));
    const state = await indexState(d, S);
    assert.equal(state.status, 'ready', `one write after the lock the index is ready: ${JSON.stringify(state)}`);
    for (const id of ['q-first', 'q-second', 'q-third']) {
      const row = await entities(S).findOne({ _id: id });
      assert.ok(state.appliedPos >= row.pos, `the index stands at ${state.appliedPos}, below ${id} at ${row.pos}`);
      await assertIndexedAsStored(assert, d, S, 'entity', 'entities', id);
    }
  });

  it('a query answers with a record the held-up update has not reached', async () => {
    await landUnfollowed(S, entityDoc(S, 'r-new', 'Only in the records', 'thing'));
    await whileLocked(S, 'lease', async () => {
      const r = await d.sparqlGet(reader.key, S, 'SELECT ?s WHERE { ?s ?p "Only in the records" }');
      assert.equal(r.status, 200, r.text.slice(0, 300));
      const found = r.body.results.bindings.map(b => b.s.value);
      assert.ok(found.length > 0 && found.every(iri => iri.includes('r-new')), `the query does not answer the new record: ${JSON.stringify(found)}`);
      const [state, row] = [await indexState(d, S), await entities(S).findOne({ _id: 'r-new' })];
      assert.ok(state.appliedPos < row.pos, 'fixture: the index already had the record, so the query did not have to read the records');
    });
  });

  it('a run cut off after its first batch keeps that batch, and later runs reach the end', async () => {
    const count = 2 * follow.BATCH_RECORDS + 100;
    const id = (n) => `b-${String(n).padStart(5, '0')}`;
    const stoodAt = (await indexState(d, B)).appliedPos;
    await landUnfollowed(B, ...Array.from({ length: count }, (_, n) => entityDoc(B, id(n), `Name ${n}`, 'thing')));
    // A record row of the second batch, written uncommitted by another session: the first batch commits, the second meets the conflict.
    const lock = await holdDocumentLock(d.door.mongo, `${B}_rdf_records`, { insert: { _id: `entity:${id(follow.BATCH_RECORDS + 10)}` } });
    try {
      // The call's bound is above the time 500 records need on a loaded machine; the run's own ends the conflict.
      const run = await withWriteBound({ writeTimeoutMs: 10_000, holdDeadlineMs: 10_000 }, () => settleWithin(follow.followTripleIndexNow(B), 2 * WAIT_MS));
      assert.ok(run.settled && !run.ok, `the run ${run.settled ? 'ended as if nothing had held it up' : 'was still waiting'}`);
      const at = (await indexState(d, B)).appliedPos;
      const [firstRow, lastRow] = [await entities(B).findOne({ _id: id(0) }), await entities(B).findOne({ _id: id(count - 1) })];
      assert.ok(at > stoodAt && at >= firstRow.pos && at < lastRow.pos, `the index stands at ${at}: the first batch did not stay (before ${stoodAt}, last row ${lastRow.pos})`);
    } finally { await lock.release(); }
    await followUntilReady(d, B);
    for (const n of [0, follow.BATCH_RECORDS + 10, count - 1]) await assertIndexedAsStored(assert, d, B, 'entity', 'entities', id(n));
    assert.equal(await d.col(`${B}_rdf_records`).countDocuments({ _id: /^entity:b-/ }), count, 'a record of the space is missing in the index');
  });

  it('a run started in a scope that is nearly over has its own deadline', async () => {
    const SCOPE_MS = 300;
    const { withinWriteBoundOf } = await import('../../server/dist/db/write-bound.js');
    await landUnfollowed(S, entityDoc(S, 's-late', 'Late', 'thing'));
    const lock = await lockRow(S, 'lease');
    try {
      await withWriteBound({ writeTimeoutMs: 15_000, holdDeadlineMs: 15_000 }, async () => {
        const run = settleWithin(withinWriteBoundOf(SCOPE_MS, () => follow.followTripleIndexNow(S)), WAIT_MS);
        // Well past the scope's end and far below the run's own: the lock goes, and only a run that outlived the scope is still there to go on.
        await elapse(4 * SCOPE_MS, 'simulated latency: the database holds the run up until well after the scope it was started in');
        await lock.release();
        assertEnded(await run, 'the run');
        assert.equal((await lease(S)).until, 0, 'the run did not give its lease back: the release was sent in the scope that was over');
      });
    } finally { await lock.release(); }
    await assertIndexedAsStored(assert, d, S, 'entity', 'entities', 's-late');
  });

  it('a run cut off inside its transaction gives the lease back', async () => {
    await landUnfollowed(S, entityDoc(S, 't-state', 'State', 'thing'));
    await whileLocked(S, 'state', async () => {
      const run = await settleWithin(follow.followTripleIndexNow(S), WAIT_MS);
      assert.ok(run.settled && !run.ok, `the run ${run.settled ? 'ended as if nothing had held it up' : 'was still waiting'}`);
      assert.equal((await lease(S)).until, 0, 'the run was cut off and still holds the lease');
    });
  });

  it('the writes of one scope answer while the scope still has time, and the update goes on without them', async () => {
    const RUN_MS = 10_000;
    const SCOPE_MS = 3_000;
    // So many that waits which each take a share of what is left would use the scope up: half each leaves a sixty-fourth.
    const docs = Array.from({ length: 6 }, (_, n) => entityDoc(S, `o-next-${n}`, `Next ${n}`, 'thing'));
    const last = docs.at(-1)._id;
    const { boundTimeLeft, withinWriteBoundOf } = await import('../../server/dist/db/write-bound.js');
    const lock = await lockRow(S, 'lease');
    try {
      await withWriteBound({ writeTimeoutMs: RUN_MS, holdDeadlineMs: RUN_MS }, async () => {
        const first = settleWithin(land(S, entityDoc(S, 'o-first', 'First', 'thing')), WAIT_MS);
        assert.ok(await eventually(async () => await entities(S).countDocuments({ _id: 'o-first' }) === 1, WAIT_MS), 'fixture: the first write never landed');
        // It queues behind the first one's run: unlimited, it would wait for that run and for one of its own.
        let left;
        const second = await settleWithin(withinWriteBoundOf(SCOPE_MS, async () => {
          for (const doc of docs) await land(S, doc);
          left = boundTimeLeft();
        }), WAIT_MS);
        assertEnded(second, 'the writes in the scope');
        assert.ok(left > SCOPE_MS / 4, `the writes answered after ${second.elapsedMs} ms and left ${left} ms of their scope's ${SCOPE_MS}: the rest of a sync page has no time, or the page answers after its sender gave up`);
        await lock.release();
        assertEnded(await first, 'the first write');
        const row = await entities(S).findOne({ _id: last });
        assert.ok(await eventually(async () => (await indexState(d, S)).appliedPos >= row.pos, WAIT_MS), 'the update nobody waits for did not go on');
      });
    } finally { await lock.release(); }
    await assertIndexedAsStored(assert, d, S, 'entity', 'entities', last);
  });

  it('a lease that was taken without an answer is given back', async () => {
    await landUnfollowed(S, entityDoc(S, 'u-taken', 'Taken', 'thing'));
    // The database carries the take out, and its answer does not come.
    const parked = parkDriverCall(d.door.mongo, S, 'rdf_state', 'updateOne', (filter, update) => filter._id === 'lease' && update.$set?.until > 0);
    try {
      const run = await withWriteBound(BOUND, () => settleWithin(follow.followTripleIndexNow(S), WAIT_MS));
      assert.ok(run.settled && !run.ok, `fixture: the run ${run.settled ? 'got its answer' : 'was still waiting'}`);
      assert.equal((await lease(S)).until, 0, 'the run ended and its lease stands: other processes and a rebuild wait until it runs out');
    } finally { parked.release(); }
  });

  it('a lease that cannot be given back is said in the log, and the run still ends with its own failure', async () => {
    await landUnfollowed(S, entityDoc(S, 'l-lease', 'Lease', 'thing'));
    let leaseLock;
    try {
      const { lines, result: run } = await logLinesDuring(() => whileLocked(S, 'state', async () => {
        const running = settleWithin(follow.followTripleIndexNow(S), WAIT_MS);
        assert.ok(await eventually(async () => (await lease(S)).until > Date.now(), WAIT_MS), 'fixture: the run never took the lease');
        leaseLock = await lockRow(S, 'lease');
        return running;
      }));
      assert.ok(run.settled && !run.ok, `the run ${run.settled ? 'ended as if nothing had held it up' : 'was still waiting'}`);
      assert.equal(lines.filter(l => l.includes(S) && /could not give its lease back/.test(l)).length, 1, `the failed release is not said once: ${JSON.stringify(lines)}`);
    } finally { await leaseLock?.release(); }
  });
});
