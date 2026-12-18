/**
 * An index answer holds every acknowledged write of any process, whatever position or version its rows state, and a transaction whole or not at all:
 * the triple index follows the store's commit order (Q-961 S15; the barrier design's option C, build plan round 1; `server/src/rdf/triple-index/commit-stream.ts`).
 *
 * ## The rule (ticket Q-961)
 *
 * Every acknowledged write is in every answer; a write committed and not yet acknowledged may be missing from an index answer, and is then seen whole or not at
 * all. A restart, a short overlap of two processes and a swap by another process happen. Fourteen review rounds found writes the in-flight ledger passed because
 * a write path stated a position, a version or a `previous` that did not say what the index held (root-cause classes C1 to C6 of the design). Each case below
 * is a write of "another process" (a client of its own, which states what it likes and tells this process nothing), acknowledged before the query asks:
 *
 *  1. **Below the applied mark** (design round 1; review 14 unproven): an insert whose row states a position at or below `appliedPos`.
 *  2. **The same version, another body** (review 14 F1, a swap at the same `seq`; the unproven `repairRows` move at the same version): a record's body replaced
 *     with its `seq` kept, its position kept, then moved to another position at or below the mark.
 *  3. **While no process ran** (design round 1, a restart): a delete with no tombstone and an update at the same position, written while no follower ran.
 *  4. **A swap by another process** (review 12 F2; design round 1): a build starts, another process writes a record below the build's start position after the
 *     build read it, the build swaps in.
 *  5. **A transaction of two records** (design round 1): none of it while it is open, both once it committed.
 *  6. **A re-create below the tombstone** (review 14 F2): this process deletes a record (its tombstone stands), another process writes it again at a position
 *     below the tombstone and the mark.
 *  7. **An idle space while others are written** (design round 1): a space whose last write was another process's passes the barrier within
 *     {@link IDLE_PASS_MS} while another space's records are written at 20 a second, and its answer holds that write.
 *
 * Each answer is asked with the star path on (the barrier's verdict decides whether the index serves it) and must hold the write; a fallback to the records
 * is a correct answer too, so case 7 also asserts the star path served the idle space.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-index-answer-holds-every-commit-of-any-process-whatever-position-or-version-it-states-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { elapse } from '../_shared/sleep.mjs';
import { inOwnRequest } from './_own-request.mjs';
import { openStarSpace, RDFS_LABEL } from './_star-evaluator.mjs';
import { entityDoc, followUntilReady } from './_triple-index-read.mjs';
import { setStarPath, setSparql, untilSnapshotCurrent, answered, answeredByStar, rowsOf, landHeld, rawCollection } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-s15-commits';
const TIMEOUT_MS = 4_000;
/** How long an idle space may take to pass the barrier while others are written (case 7). */
const IDLE_PASS_MS = 2_000;
let sp;

const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`);
const current = () => untilSnapshotCurrent(sp.d, S, ask);
const byValue = (value) => `SELECT ?s WHERE { ?s <${sp.iri.textual1}> "${value}" }`;
const idsOf = (r) => rowsOf(r).map(([s]) => s.slice(s.lastIndexOf('/') + 1)).sort();
/** An entity of the space stating `textual1 = value`. */
const entity = (id, value) => entityDoc(S, id, `S15 ${id}`, 'product', { productPropertyTextual1: value });
/** The space's entities, written as another process writes them: a client that tells this process nothing and journals nothing. */
const entities = () => rawCollection(sp.d, sp.d.spaceCollection(S, 'entities'));
const state = () => sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
/** The answer to `byValue(value)`, star path on. */
const answer = (value) => answered(sp.d, sp.readKey, S, byValue(value));

describe('an index answer holds every commit of any process, whatever position or version it states', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-s15-commits', S);
    setStarPath(sp.d, 'on');
    setSparql(sp.d, { timeoutMs: TIMEOUT_MS });
  });
  after(async () => { await sp?.d.close(); });
  beforeEach(async () => { await followUntilReady(sp.d, S); await current(); });

  it('(1) another process\'s insert whose row states a position at or below appliedPos is in the answer', async () => {
    const { appliedPos } = await state();
    await entities().insertOne({ ...entity('c1-below', 'c1-below'), pos: Math.max(1, appliedPos - 1), posAtSeq: 1 });
    const r = await answer('c1-below');
    assert.deepEqual(idsOf(r), ['c1-below'], `the acknowledged insert at a position below appliedPos (${appliedPos}) is answered (${r.headers['server-timing']})`);
  });

  it('(2) another process\'s change of a record at the same version, at the same position and then moved below the mark, is in the answer (review 14 F1)', async () => {
    await landHeld(sp.d, S, [['entities', entity('c2-r', 'c2-old')]]);
    await followUntilReady(sp.d, S);
    await current();
    assert.deepEqual(idsOf(await answer('c2-old')), ['c2-r'], 'the record is answered as written');
    const row = await entities().findOne({ _id: 'c2-r' });
    // A swap or a restore by `_id`: the body changes, `seq` and `pos` stay.
    await entities().updateOne({ _id: 'c2-r' }, { $set: { 'properties.productPropertyTextual1': 'c2-swapped' } });
    let r = await answer('c2-swapped');
    assert.deepEqual(idsOf(r), ['c2-r'], `the body replaced at the same version and position (${row.pos}) is answered (${r.headers['server-timing']})`);
    assert.deepEqual(idsOf(await answer('c2-old')), [], 'the old body is no longer answered');
    // A repair that moves the row at the same version to another position below the mark.
    const { appliedPos } = await state();
    await entities().updateOne({ _id: 'c2-r' }, { $set: { 'properties.productPropertyTextual1': 'c2-repaired', pos: Math.max(1, appliedPos - 2) } });
    r = await answer('c2-repaired');
    assert.deepEqual(idsOf(r), ['c2-r'], `the row moved at the same version below appliedPos (${appliedPos}) is answered (${r.headers['server-timing']})`);
  });

  it('(3) writes made while no process ran, a delete with no tombstone and an update at the same position, are applied before any answer holds the old records', async () => {
    await landHeld(sp.d, S, [['entities', entity('c3-gone', 'c3-gone')], ['entities', entity('c3-kept', 'c3-before')]]);
    await followUntilReady(sp.d, S);
    await current();
    assert.deepEqual(idsOf(await answer('c3-gone')), ['c3-gone'], 'the record to delete is answered first');
    await entities().deleteOne({ _id: 'c3-gone' });
    await entities().updateOne({ _id: 'c3-kept' }, { $set: { 'properties.productPropertyTextual1': 'c3-after' } });
    const gone = await answer('c3-gone');
    assert.deepEqual(idsOf(gone), [], `the record deleted with no tombstone is not answered (${gone.headers['server-timing']})`);
    assert.deepEqual(idsOf(await answer('c3-after')), ['c3-kept'], 'the update at the same position is answered');
    assert.deepEqual(idsOf(await answer('c3-before')), [], 'the record\'s old body is not answered');
  });

  it('(4) another process\'s write below a build\'s start, after the build read the record, is in the answer once the build swapped in (review 12 F2)', async () => {
    await landHeld(sp.d, S, [['entities', entity('c4-r', 'c4-old')]]);
    await followUntilReady(sp.d, S);
    const { beginTripleIndexBuild, fillTripleIndexBuild, swapTripleIndexBuild } = await import('../../server/dist/rdf/triple-index/rebuild.js');
    const build = await beginTripleIndexBuild(S);
    assert.ok(build, 'the build row was free');
    await fillTripleIndexBuild(build);
    await entities().updateOne({ _id: 'c4-r' }, { $set: { 'properties.productPropertyTextual1': 'c4-foreign', pos: Math.max(1, build.startCap - 2) } });
    await swapTripleIndexBuild(build);
    await current();
    const r = await answer('c4-foreign');
    assert.deepEqual(idsOf(r), ['c4-r'], `the write another process acknowledged during the build is answered after the swap (${r.headers['server-timing']})`);
    assert.deepEqual(idsOf(await answer('c4-old')), [], 'the body the build read is not answered');
  });

  it('(5) another process\'s transaction of two records is answered none while it is open and both once it committed', async () => {
    const { appliedPos } = await state();
    const client = sp.d.door.mongo.getMongo();
    const session = client.startSession();
    try {
      session.startTransaction();
      await entities().insertOne({ ...entity('c5-a', 'c5-pair'), pos: Math.max(1, appliedPos - 3), posAtSeq: 1 }, { session });
      await entities().insertOne({ ...entity('c5-b', 'c5-pair'), pos: Math.max(1, appliedPos - 3), posAtSeq: 1 }, { session });
      const open = await answer('c5-pair');
      assert.deepEqual(idsOf(open), [], 'nothing of the open transaction is answered');
      await session.commitTransaction();
    } finally { await session.endSession(); }
    const r = await answer('c5-pair');
    assert.deepEqual(idsOf(r), ['c5-a', 'c5-b'], `both records of the committed transaction are answered (${r.headers['server-timing']})`);
  });

  it('(6) a record this process deleted, written again by another process below its tombstone and the mark, is in the answer (review 14 F2)', async () => {
    await landHeld(sp.d, S, [['entities', entity('c6-r', 'c6-first')]]);
    await followUntilReady(sp.d, S);
    const { removeWithTombstones, stampTombstones } = await import('../../server/dist/brain/tombstones.js');
    const row = await entities().findOne({ _id: 'c6-r' });
    const tomb = { _id: 'c6-r', type: 'entity', originalSeq: row.seq };
    await inOwnRequest(async () => removeWithTombstones(S, 'entities', [tomb], { versions: await stampTombstones(S, [tomb]) }));
    await followUntilReady(sp.d, S);
    await current();
    assert.deepEqual(idsOf(await answer('c6-first')), [], 'the deleted record is not answered');
    const { appliedPos } = await state();
    await entities().insertOne({ ...entity('c6-r', 'c6-again'), seq: row.seq + 1, pos: Math.max(1, appliedPos - 4), posAtSeq: row.seq + 1 });
    const r = await answer('c6-again');
    assert.deepEqual(idsOf(r), ['c6-r'], `the record written again below the tombstone is answered (${r.headers['server-timing']})`);
  });

  it(`(7) an idle space whose last write was another process's passes the barrier within ${IDLE_PASS_MS} ms while another space is written, and holds that write`, async () => {
    const { appliedPos } = await state();
    await entities().insertOne({ ...entity('c7-idle', 'c7-idle'), pos: Math.max(1, appliedPos - 5), posAtSeq: 1 });
    const other = rawCollection(sp.d, sp.d.spaceCollection('q961-s15-other', 'entities'));
    let stop = false;
    let n = 0;
    const writer = (async () => {
      while (!stop) {
        await other.insertOne({ ...entityDoc('q961-s15-other', `o${n}`, `other ${n}`, 'product'), pos: n + 1 });
        n++;
        await elapse(50, 'pacing: the other space is written at 20 a second');
      }
    })();
    try {
      await elapse(500, 'pacing: the other space is being written before the idle space is asked');
      // The first ask may load or wait; within the bound the star path serves the idle space from its index, and the write is in its answer.
      const started = Date.now();
      let served = null;
      let last = null;
      // waits-differently: it measures how long until the star path serves, and asserts every answer on the way (waitFor keeps neither)
      while (Date.now() - started < IDLE_PASS_MS + TIMEOUT_MS) {
        last = await answer('c7-idle');
        assert.deepEqual(idsOf(last), ['c7-idle'], `the idle space's last write is answered (${last.headers['server-timing']})`);
        if (answeredByStar(last)) { served = Date.now() - started; break; }
        await elapse(100, 'pacing: the next ask of the idle space');
      }
      assert.ok(served !== null && served <= IDLE_PASS_MS, `the star path served the idle space within ${IDLE_PASS_MS} ms (served after ${served} ms; last ${last?.headers['server-timing']})`);
    } finally {
      stop = true;
      await writer;
    }
    assert.ok(n >= 5, `the other space was written meanwhile (${n} writes)`);
  });
});
