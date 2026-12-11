/**
 * An index answer holds every write another process acknowledged, through an overlap of two processes, a swap of the index by another process, a write
 * this process holds in flight, and a restart (Q-961 S15; the barrier design's option C; `server/src/rdf/triple-index/read.ts` `verdictNow`,
 * `commit-feed.ts`, `commit-stream.ts`).
 *
 * ## Why this file exists
 *
 * Round 1 of S15 replaced the in-flight ledger with a change-stream follower and dropped the specs that drove the ledger's own entries
 * (`an-index-answer-keeps-the-acknowledged-writes-of-another-process-through-an-overlap-and-a-swap-db`, cases 8, 9, 13, 15 and 16 of
 * `an-index-answer-holds-every-acknowledged-write-and-a-write-whole-or-not-at-all-db`). The scenarios of those cases are the owner's rule, not the
 * ledger's mechanism, so each stands here against the new barrier, asserting on the answer:
 *
 * ## The rule (ticket Q-961)
 *
 * Every acknowledged write is in every answer; a write committed and not yet acknowledged may be missing from an index answer, and is then seen whole or not
 * at all. A restart, a short overlap of two processes and a swap by another process happen: the answer is the strict path's (slower) or correct.
 *
 * ## The cases (the deleted case each restores)
 *
 *  1. **An overlap (review 12 F1).** The old process acknowledged W0 on R; this process's write W1 then takes R and is held after its commit. The answer holds W0.
 *  2. **A swap by another process (review 12 F2).** This process applied its acknowledged write Wa; another process swaps in a build that started below Wa
 *     and lacks it; this process's next write Wb takes R and is held. The answer holds Wa.
 *  3. **A stale read of a delete (review 13 F1).** This process read the versions of a delete, the other process deleted R and acknowledged it, then this
 *     process's removal ran. The answer lacks R.
 *  4. **A position of two clocks (review 13 F2).** The other process wrote R at a position inside a block this process holds, then this process's write took R.
 *     The answer holds the other process's write.
 *  5. **A position another record took (index-answer case 8).** The other process's row of Y states the position X was applied at. The answer holds Y.
 *  6. **A version another write states (index-answer case 9).** The other process's row of `theirs` states the position and version of a held write of
 *     this process's `ours`. The answer holds `theirs`, and holds `ours` whole or not at all.
 *  7. **A tombstone at the position of an applied record (index-answer case 13).** The other process deletes X, its tombstone states the position X was applied
 *     at. The answer lacks X.
 *  8. **After a restart the star path answers again (index-answer case 16).** A restart of this process's stream: a space nobody writes to is served by the
 *     star path within {@link RESTART_PASS_MS}, and so is a space with an open transaction of another record (a write in flight before this process applied
 *     anything), whose answer lacks that transaction.
 *
 * Case 15 of the old spec (an apply that names no part) has no counterpart: the follower applies the records a commit changed, named by key, and no change
 * names a position. The part of its scenario that matters, a held write seen in part, is case 5 of
 * `an-index-answer-holds-every-commit-of-any-process-whatever-position-or-version-it-states-db` and case 6 here.
 *
 * Each answer is asked with the star path on; a fallback to the records is a correct answer too, so only case 8 asserts which path served.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-index-answer-holds-the-writes-of-an-overlap-a-swap-and-a-held-write-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { elapse } from '../_shared/sleep.mjs';
import { openStarSpace, RDFS_LABEL } from './_star-evaluator.mjs';
import { entityDoc, followUntilReady } from './_triple-index-read.mjs';
import { setStarPath, setSparql, untilSnapshotCurrent, answered, answeredByStar, rowsOf, landHeld, startHeldRows, rawCollection, pauseFollower } from './_star-path.mjs';
import { inOwnRequest } from './_own-request.mjs';

const skip = await mongoSkipReason();
const S = 'q961-s15-overlap';
const TIMEOUT_MS = 4_000;
/** How long a restarted process may take to serve a space from its index again (case 8). */
const RESTART_PASS_MS = 3_000;
let sp;

const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`);
const current = () => untilSnapshotCurrent(sp.d, S, ask);
const byValue = (value) => `SELECT ?s WHERE { ?s <${sp.iri.textual1}> "${value}" }`;
const idsOf = (r) => rowsOf(r).map(([s]) => s.slice(s.lastIndexOf('/') + 1)).sort();
const answer = (value) => answered(sp.d, sp.readKey, S, byValue(value));
/** An entity of the space stating `textual1 = value`. */
const entity = (id, value) => entityDoc(S, id, `S15overlap ${id}`, 'product', { productPropertyTextual1: value });
/** The space's entities, as another process writes them: a client of its own that tells this process nothing and journals nothing. */
const entities = () => rawCollection(sp.d, sp.d.spaceCollection(S, 'entities'));
const state = () => sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
/** Land `value` as the body of the new record `id`, applied and answered, as an earlier acknowledged write of this process. */
async function landed(id, value) {
  await landHeld(sp.d, S, [['entities', entity(id, value)]]);
  await followUntilReady(sp.d, S);
  await current();
}

/** A write of this process that changes `set` on the record `id`, committed and held unacknowledged until `open()` (`startHeldRows`). */
async function holdChange(id, set) {
  const held = startHeldRows(sp.d, S, [{ collection: 'entities', id, set }]);
  await held.rowsIn;
  return held;
}

describe('an index answer keeps the writes another process acknowledged, through an overlap, a swap, a held write and a restart', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-s15overlap', S);
    setStarPath(sp.d, 'on');
    setSparql(sp.d, { timeoutMs: TIMEOUT_MS });
  });
  after(async () => { await sp?.d.close(); });
  beforeEach(async () => { await followUntilReady(sp.d, S); await current(); });

  it('(1) an overlap: the old process acknowledged W0 on R, this process\'s write W1 takes R and is held after its commit: the answer holds W0', async () => {
    await landed('o1-r', 'o1-old');
    const before = await entities().findOne({ _id: 'o1-r' });
    // W0 of the old process: R's body changes, its position moves above everything this process applied; nobody applies it.
    await entities().updateOne({ _id: 'o1-r' }, { $set: { 'properties.productPropertyTextual1': 'o1-zero', seq: before.seq + 1, pos: before.pos + 1_000_000, posAtSeq: before.seq + 1 } });
    const w1 = await holdChange('o1-r', { name: 'S15overlap o1-r by W1' });
    try {
      const r = await answer('o1-zero');
      assert.deepEqual(idsOf(r), ['o1-r'], `the answer holds R as W0 left it: W0 was acknowledged (${r.headers['server-timing']})`);
      assert.deepEqual(idsOf(await answer('o1-old')), [], 'the body W0 replaced is not answered');
    } finally { w1.open(); await w1.write; }
  });

  it('(2) a swap by another process: a build that started below an acknowledged write of this process and lacks it, then this process\'s next write takes the record: the answer holds the write', async () => {
    await landed('o2-r', 'o2-old');
    const { beginTripleIndexBuild, fillTripleIndexBuild, swapTripleIndexBuild } = await import('../../server/dist/rdf/triple-index/rebuild.js');
    // The other process's build starts and reads R as it stands.
    const build = await beginTripleIndexBuild(S);
    assert.ok(build, 'the build row was free');
    await fillTripleIndexBuild(build);
    // Wa: this process's acknowledged write after the build read R. Its follower applies it to the index the build will replace.
    await landHeld(sp.d, S, [['entities', entity('o2-first', 'o2-first')]]);
    const was = await entities().findOne({ _id: 'o2-r' });
    await entities().updateOne({ _id: 'o2-r' }, { $set: { 'properties.productPropertyTextual1': 'o2-wa', seq: was.seq + 1, pos: was.pos + 1_000_000, posAtSeq: was.seq + 1 } });
    await followUntilReady(sp.d, S);
    // The swap: the index of the other process lacks Wa and says nothing to this process.
    await swapTripleIndexBuild(build);
    assert.equal(await sp.d.col(`${S}_rdf_records`).findOne({ _id: 'entity:o2-first' }), null, 'the swapped build lacks the write made after its start');
    // Wb of this process takes R before the follower applies Wa to the swapped build, and is held.
    const wb = await holdChange('o2-r', { name: 'S15overlap o2-r by Wb' });
    try {
      const r = await answer('o2-wa');
      assert.deepEqual(idsOf(r), ['o2-r'], `the answer holds Wa, which this process acknowledged and the swapped build lacks (${r.headers['server-timing']})`);
      assert.deepEqual(idsOf(await answer('o2-first')), ['o2-first'], 'and the write made after the build started');
    } finally { wb.open(); await wb.write; }
  });

  it('(3) a stale read of a delete: the other process deleted R and acknowledged it after this process read its versions: the answer lacks R', async () => {
    const { stampTombstones, removeWithTombstones } = await import('../../server/dist/brain/tombstones.js');
    await landed('o3-r', 'o3-old');
    const row = await entities().findOne({ _id: 'o3-r' });
    const tomb = { _id: 'o3-r', type: 'entity', originalSeq: row.seq };
    // This process reads the record's version (a session-less delete reads it before its transaction) ...
    const versions = await stampTombstones(S, [tomb]);
    // The follower is held at its first read of forms, so the index still holds R when the answer is asked.
    const paused = await pauseFollower(S);
    try {
      // ... the other process deletes the record, writes its tombstone, and acknowledges ...
      await entities().deleteOne({ _id: 'o3-r' });
      await sp.d.col(sp.d.spaceCollection(S, 'tombstones')).replaceOne({ _id: 'o3-r' }, {
        _id: 'o3-r', type: 'entity', spaceId: S, deletedAt: new Date().toISOString(), instanceId: 'another-process', issuedHere: false,
        seq: row.seq + 1, pos: row.pos + 1_000_000, posAtSeq: row.seq + 1, originalSeq: row.seq,
      }, { upsert: true });
      // ... and this process's removal then removes nothing and writes its tombstone over the other's.
      await inOwnRequest(() => removeWithTombstones(S, 'entities', [tomb], { versions }));
      const r = await answer('o3-old');
      assert.deepEqual(idsOf(r), [], `R was deleted and the other process acknowledged it: the answer lacks it (${r.headers['server-timing']})`);
    } finally { paused.open(); }
  });

  it('(4) a position of two clocks: the other process wrote R at a position inside a block this process holds, then this process\'s write took R: the answer holds the other process\'s write', async () => {
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    await landed('o4-r', 'o4-old');
    let open;
    const shut = new Promise((resolve) => { open = resolve; });
    let stamped;
    const stampedHeld = new Promise((resolve) => { stamped = resolve; });
    let first = 0;
    // Wx of this process keeps two positions and has written no row.
    const wx = inOwnRequest(() => stream.withLandingStamp(S, [stream.localRow(1, 'o4-x0', null), stream.localRow(1, 'o4-x1', null)], async (patches) => {
      first = patches[0].pos;
      stamped();
      await shut;
    }, 'q961.s15.overlap'));
    let w1;
    try {
      await stampedHeld;
      const before = await entities().findOne({ _id: 'o4-r' });
      await entities().updateOne({ _id: 'o4-r' }, { $set: { 'properties.productPropertyTextual1': 'o4-zero', seq: before.seq + 1, pos: first + 1, posAtSeq: before.seq + 1 } });
      w1 = await holdChange('o4-r', { name: 'S15overlap o4-r by W1' });
      const r = await answer('o4-zero');
      assert.deepEqual(idsOf(r), ['o4-r'], `the answer holds R as the other process left it: it acknowledged that write (${r.headers['server-timing']})`);
    } finally {
      open();
      await wx;
      if (w1 !== undefined) { w1.open(); await w1.write; }
    }
  });

  it('(5) a position another record took: the other process\'s row of Y states the position X was applied at: the answer holds Y', async () => {
    await landed('o5-x', 'o5-x');
    const x = await entities().findOne({ _id: 'o5-x' });
    await entities().insertOne({ ...entity('o5-y', 'o5-y'), pos: x.pos, posAtSeq: 1 });
    const r = await answer('o5-y');
    assert.deepEqual(idsOf(r), ['o5-y'], `Y is answered although its position is X's (${r.headers['server-timing']})`);
    assert.deepEqual(idsOf(await answer('o5-x')), ['o5-x'], 'and X stays');
  });

  it('(6) a version another write states: the other process\'s row of `theirs` states the position and version of a held write\'s `ours`: the answer holds `theirs`, and `ours` whole or not at all', async () => {
    const held = startHeldRows(sp.d, S, [{ collection: 'entities', id: 'o6-ours', doc: { ...entity('o6-ours', 'o6-pair'), seq: 7_777 } },
      { collection: 'entities', id: 'o6-ours2', doc: { ...entity('o6-ours2', 'o6-pair'), seq: 7_777 } }]);
    await held.rowsIn;
    try {
      const ours = await entities().findOne({ _id: 'o6-ours' });
      await entities().insertOne({ ...entity('o6-theirs', 'o6-theirs'), seq: ours.seq, pos: ours.pos, posAtSeq: ours.posAtSeq });
      const theirs = await answer('o6-theirs');
      assert.deepEqual(idsOf(theirs), ['o6-theirs'], `the row of another record at the held write's position and version is answered (${theirs.headers['server-timing']})`);
      const pair = idsOf(await answer('o6-pair'));
      assert.ok(pair.length === 0 || pair.length === 2, `the held write is answered whole or not at all: ${pair.join(', ')}`);
    } finally { held.open(); await held.write; }
    await followUntilReady(sp.d, S);
    assert.deepEqual(idsOf(await answer('o6-pair')), ['o6-ours', 'o6-ours2'], 'once acknowledged, both records of the write are answered');
  });

  it('(7) a tombstone at the position of an applied record: the other process deleted X and its tombstone states the position X was applied at: the answer lacks X', async () => {
    await landed('o7-x', 'o7-x');
    const x = await entities().findOne({ _id: 'o7-x' });
    await entities().deleteOne({ _id: 'o7-x' });
    await sp.d.col(sp.d.spaceCollection(S, 'tombstones')).replaceOne({ _id: 'o7-x' }, {
      _id: 'o7-x', type: 'entity', spaceId: S, deletedAt: new Date().toISOString(), instanceId: 'another-process', issuedHere: false,
      seq: x.seq + 1, pos: x.pos, posAtSeq: x.seq + 1, originalSeq: x.seq,
    }, { upsert: true });
    const r = await answer('o7-x');
    assert.deepEqual(idsOf(r), [], `X was deleted and the other process acknowledged it: the answer lacks it (${r.headers['server-timing']})`);
  });

  it(`(8) after a restart of the stream the star path serves again within ${RESTART_PASS_MS} ms, with a transaction of another record open before this process applied anything`, async () => {
    await landed('o8-r', 'o8-first');
    const { restartCommitStream } = await import('../../server/dist/rdf/triple-index/commit-stream.js');
    await restartCommitStream();
    const client = sp.d.door.mongo.getMongo();
    const session = client.startSession();
    try {
      // A write in flight (open) when this process starts to follow: the index at the restart's time holds none of it.
      session.startTransaction();
      await entities().insertOne({ ...entity('o8-open', 'o8-open'), pos: 1, posAtSeq: 1 }, { session });
      const started = Date.now();
      let served = null;
      let last = null;
      // waits-differently: it measures how long until the star path serves, and asserts every answer on the way (waitFor keeps neither)
      while (Date.now() - started < RESTART_PASS_MS + TIMEOUT_MS) {
        last = await answer('o8-first');
        assert.deepEqual(idsOf(last), ['o8-r'], `the write before the restart is answered (${last.headers['server-timing']})`);
        if (answeredByStar(last)) { served = Date.now() - started; break; }
        await elapse(100, 'pacing: the next ask after the restart');
      }
      assert.ok(served !== null && served <= RESTART_PASS_MS, `the star path served after the restart within ${RESTART_PASS_MS} ms (served after ${served} ms; last ${last?.headers['server-timing']})`);
      assert.deepEqual(idsOf(await answer('o8-open')), [], 'nothing of the open transaction is answered');
      await session.commitTransaction();
    } finally { await session.endSession(); }
    assert.deepEqual(idsOf(await answer('o8-open')), ['o8-open'], 'the committed transaction is answered');
  });
});
