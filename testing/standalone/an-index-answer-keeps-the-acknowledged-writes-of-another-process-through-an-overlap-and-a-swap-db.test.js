/**
 * An index answer holds every write another process acknowledged, though this process's write took the record of it before the follower applied it:
 * an overlap of two processes (a rolling restart) and a swap of the index by another process (Q-961, S13h fix 13; review 12 F1 and F2;
 * `server/src/rdf/triple-index/in-flight.ts`).
 *
 * ## The rule (ticket Q-961)
 *
 * Every acknowledged write is in every answer; a write committed and not yet acknowledged may be missing from an index answer, and is seen whole or not at all.
 * One server process per database is the supported deployment. A restart, a short overlap of two processes and a swap by another process happen, and the
 * answer is the strict path's (slower) or correct.
 *
 * ## The cases
 *
 *  1. **F1, an overlap.** The old process P0 acknowledged W0, which changed the record R at a position above `appliedPos`; no follower applied it. This
 *     process's write W1 then takes R (its row moves above W0's position) and is in flight: the one row above `appliedPos` is W1's, and the index at W holds
 *     neither. W1 may be missing from the answer, W0 may not. The ledger of this process never heard of W0 (it is another process's), so only what W1 says
 *     of the row it took can tell it: `previous`, the position of the row W1 replaced, which stands above everything this ledger knows applied and belongs to
 *     none of its writes.
 *  2. **F2, a swap by another process.** This process's follower applied its acknowledged write Wa; another process swaps in a build that started below Wa
 *     (`appliedPos` is below Wa's position, the build lacks Wa) and says nothing to this process. This process's next write Wb takes Wa's record before the
 *     follower applies Wa again. `onTripleIndexReplaced` runs only in the swapping process, so the ledger kept the old index's `top` and read Wa as settled.
 *
 *  3. **F1 of review 13, a stale `previous`.** This process reads the versions of a delete (`stampTombstones`: where the record's row stands), the other process then deletes
 *     the record and acknowledges it (its tombstone stands above `appliedPos`, no follower applied it), and this process's session-less `removeWithTombstones` removes
 *     nothing and writes its tombstone over the other's, in flight. The position it read is below everything applied; the row it replaced is the other's. The answer must lack
 *     the record.
 *  4. **F2 of review 13, a position of two clocks.** This process keeps a write Wx whose block holds two positions and has written no row; the other process, whose clock
 *     stamped a position inside that block, writes R there and acknowledges it; this process's next write takes R. A position a kept write stamped for another record is no
 *     position of R's row the ledger knows.
 *
 * Each case drives the trigger of the review on this process's ledger over one database whose other process is played by the case (its rows and its
 * state are written straight to the database, as case (2) and (3) of `an-index-answer-holds-every-acknowledged-write-and-a-write-whole-or-not-at-all-db`
 * do) and asserts that the answer holds the acknowledged write.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-index-answer-keeps-the-acknowledged-writes-of-another-process-through-an-overlap-and-a-swap-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, RDFS_LABEL } from './_star-evaluator.mjs';
import { entityDoc, followUntilReady } from './_triple-index-read.mjs';
import { setStarPath, setSparql, untilSnapshotCurrent, answered, rowsOf, landHeld, rawCollection } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-s13h-fix13';
const TIMEOUT_MS = 4_000;
let sp;

const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`);
const current = () => untilSnapshotCurrent(sp.d, S, ask);
const byValue = (value) => `SELECT ?s WHERE { ?s <${sp.iri.textual1}> "${value}" }`;
const idsOf = (r) => rowsOf(r).map(([s]) => s.slice(s.lastIndexOf('/') + 1)).sort();
/** An entity of the space stating `textual1 = value`. */
const entity = (id, value) => ['entities', entityDoc(S, id, `S13hfix13 ${id}`, 'product', { productPropertyTextual1: value })];

function gate() {
  let open;
  const shut = new Promise((resolve) => { open = resolve; });
  return { shut, open };
}

/**
 * A write of this process in flight that changes the record `id` of `entities` and takes it from `previous` (the position of the row it replaces, as the
 * write path reads it with the version, `util/version-stamp.ts`): its row is in the store and the write is held, unacknowledged, until `open()`.
 */
async function holdWriteTaking(id, previous, set) {
  const stream = await import('../../server/dist/sync/record-position-stream.js');
  const entities = rawCollection(sp.d, sp.d.spaceCollection(S, 'entities'));
  const row = await entities.findOne({ _id: id });
  const held = gate();
  let landed;
  const inRows = new Promise((resolve) => { landed = resolve; });
  const write = stream.withLandingStamp(S, [stream.localRow(row.seq + 1, id, previous)], async ([patch]) => {
    await entities.updateOne({ _id: id }, { $set: { ...set, ...patch } });
    landed();
    await held.shut;
  }, 'q961.s13h13');
  await Promise.race([inRows, write]);
  return { open: held.open, write };
}

describe('an index answer keeps the writes another process acknowledged, through an overlap of two processes and a swap of the index', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-s13hfix13', S);
    setStarPath(sp.d, 'on');
    setSparql(sp.d, { timeoutMs: TIMEOUT_MS });
  });
  after(async () => { await sp?.d.close(); });
  beforeEach(async () => { await followUntilReady(sp.d, S); await current(); });

  it('(1) F1: a write of this process takes a record whose row the old process wrote and no follower applied: the answer holds the old process\'s write', async () => {
    const ledger = await import('../../server/dist/rdf/triple-index/in-flight.js');
    const clock = await import('../../server/dist/util/position-clock.js');
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    const entities = rawCollection(sp.d, sp.d.spaceCollection(S, 'entities'));
    // R is stored and in the index.
    await landHeld(sp.d, S, [entity('f1-r', 'f1-old')]);
    await current();
    await followUntilReady(sp.d, S);
    // A restart of this process: a ledger that heard of nothing. Its first write is acknowledged and applied, and a read then finds the follower standing
    // above everything the clock handed out before it, so no write stamped later is blocked for what the old process left.
    ledger.forgetInFlightLedger(S);
    await landHeld(sp.d, S, [entity('f1-first', 'f1-first')]);
    await followUntilReady(sp.d, S);
    await ask();
    // The old process, still serving: W0 changes R and is acknowledged. Its position is above appliedPos and nobody applies it.
    const p0 = await clock.nextUnheldPosition(stream.recordPositions, S);
    const before = await entities.findOne({ _id: 'f1-r' });
    await entities.updateOne({ _id: 'f1-r' }, { $set: { 'properties.productPropertyTextual1': 'f1-zero', seq: before.seq + 1, pos: p0, posAtSeq: before.seq + 1 } });
    // W1 of this process takes R (it changes the name, and keeps what W0 wrote) and stays in flight.
    const w1 = await holdWriteTaking('f1-r', p0, { name: 'S13hfix13 f1-r by W1' });
    try {
      const state = await sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
      const row = await entities.findOne({ _id: 'f1-r' });
      assert.ok(row.pos > state.appliedPos, `W1's row (${row.pos}) stands above appliedPos (${state.appliedPos})`);
      const r = await answered(sp.d, sp.readKey, S, byValue('f1-zero'));
      assert.deepEqual(idsOf(r), ['f1-r'], `the answer holds R as W0 left it: W0 was acknowledged (${r.headers['server-timing']})`);
    } finally { w1.open(); await w1.write; }
  });

  it('(2) F2: another process swapped in a build that lacks an acknowledged write of this process, and this process\'s next write takes its record: the answer holds the write', async () => {
    const ledger = await import('../../server/dist/rdf/triple-index/in-flight.js');
    const entities = rawCollection(sp.d, sp.d.spaceCollection(S, 'entities'));
    const state = () => sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
    await landHeld(sp.d, S, [entity('f2-r', 'f2-old')]);
    await followUntilReady(sp.d, S);
    ledger.forgetInFlightLedger(S);
    await landHeld(sp.d, S, [entity('f2-first', 'f2-first')]);
    await followUntilReady(sp.d, S);
    await ask();
    // Wa (acknowledged, applied by this process's follower): R states f2-wa. It is settled for this ledger once appliedPos passed it.
    const wa = await holdWriteTaking('f2-r', (await entities.findOne({ _id: 'f2-r' })).pos, { 'properties.productPropertyTextual1': 'f2-wa' });
    wa.open();
    await wa.write;
    await followUntilReady(sp.d, S);
    await ask();
    const pa = (await entities.findOne({ _id: 'f2-r' })).pos;
    assert.ok((await state()).appliedPos >= pa, 'this process applied Wa');
    // Another process swaps in a build that started below Wa: R is not in it, appliedPos is below Wa's position, the build, the counter and the writer are another's.
    const record = await sp.d.col(`${S}_rdf_records`).findOne({ _id: 'entity:f2-r' });
    assert.ok(record, 'this process applied R');
    const { Binary } = await import('mongodb');
    const buf = Buffer.from(record.q.buffer);
    const ids = [];
    for (let at = 0; at + 12 <= buf.length; at += 12) ids.push(buf.subarray(at, at + 12));
    await sp.d.col(`${S}_rdf_quads`).deleteMany({ _id: { $in: ids.map(i => new Binary(i)) } });
    await sp.d.col(`${S}_rdf_records`).deleteOne({ _id: 'entity:f2-r' });
    await sp.d.col(`${S}_rdf_state`).updateOne({ _id: 'state' }, { $set: { buildId: 'another-process-build-f2', appliedPos: pa - 1, by: 'another-process' }, $inc: { writes: 1 } });
    // This process reads the new state (a barrier command, as every query starts with one): the build is another's and appliedPos is below Wa.
    const seen = await state();
    await ledger.judgedAbove(S, async () => ({ appliedPos: seen.appliedPos, writes: seen.writes, buildId: seen.buildId, by: seen.by, positions: [], rows: [] }), r => r);
    // Wb of this process takes R (Wa's row is at pa, above appliedPos, and nothing applied it to the new build) and stays in flight.
    const wb = await holdWriteTaking('f2-r', pa, { name: 'S13hfix13 f2-r by Wb' });
    try {
      // A batch of the follower that reads the rows between Wa's position and Wb's (none is Wa's: its row moved) and ends below Wb's row, as the model's
      // batches of one row do (`_ledger-model.mjs` case 2s): it applies nothing of R and moves appliedPos past Wa's position, which lifts the block a read
      // of the other build's state put on every write stamped before it. The store's own entry, as `follow.ts` `followPositions` calls it.
      const pb = (await entities.findOne({ _id: 'f2-r' })).pos;
      const store = await import('../../server/dist/rdf/triple-index/store.js');
      const { formMetaOf } = await import('../../server/dist/rdf/triple-index/follow.js');
      assert.equal(await store.takeTripleIndexLease(S, ledger.INDEX_WRITER, 60_000), true, 'this process takes the follower\'s lease');
      try {
        const outcome = await store.applyTripleIndexBatch(S, { formKey: store.formKeyOf(formMetaOf(S)), owner: ledger.INDEX_WRITER, changes: [],
          covers: { after: pa - 1, upTo: pb - 1 }, appliedPos: pb - 1, status: 'ready' });
        assert.equal(outcome, 'applied');
      } finally { await store.releaseTripleIndexLease(S, ledger.INDEX_WRITER); }
      // The index holds none of Wa (the swapped build lacks it). An answer from the index at W lacks an acknowledged write, so the verdict that gives the
      // index may be given only once the index holds R (the follower applied it), never over a row of Wb alone. The verdict is what both doors ask: the star
      // path's in-memory copy still holds R from before the swap (a swap by another process drops no copy of this one), a question of its own.
      assert.equal(await sp.d.col(`${S}_rdf_records`).findOne({ _id: 'entity:f2-r' }), null, 'the swapped build lacks R');
      const { indexVerdict } = await import('../../server/dist/rdf/triple-index/read.js');
      const { rdfMeta } = await import('./_sparql-doors.mjs');
      const verdict = await indexVerdict(S, rdfMeta(S), Date.now() + 30_000);
      const held = await sp.d.col(`${S}_rdf_records`).findOne({ _id: 'entity:f2-r' });
      assert.ok(verdict.read === 'records' || held !== null, `an index answer at W lacks R, which Wa wrote and acknowledged: the verdict is ${JSON.stringify(verdict)}`);
    } finally { wb.open(); await wb.write; }
  });

  // Seen green at a33a30cce (unchecked why: a session-less removal runs in a held transaction, which may journal as the floor of case (5) of the steady-writes spec does, and
  // a journalled write sends the query to the records whatever the ledger says, `index:journal`). What is red there is what the removal SAYS
  // (`a-write-says-where-the-row-it-replaced-stood...`, case 5). The case stays as the answer-level control of the path the fix changes.
  it('(3) F1 (review 13): a delete of this process whose versions were read before the other process deleted the record and acknowledged it: the answer lacks the record (control)', async () => {
    const ledger = await import('../../server/dist/rdf/triple-index/in-flight.js');
    const clock = await import('../../server/dist/util/position-clock.js');
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    const { stampTombstones, removeWithTombstones } = await import('../../server/dist/brain/tombstones.js');
    const entities = rawCollection(sp.d, sp.d.spaceCollection(S, 'entities'));
    await landHeld(sp.d, S, [entity('f1d-r', 'f1d-old')]);
    await current();
    await followUntilReady(sp.d, S);
    // A restart of this process, whose first write is applied: a read finds the follower above everything the clock handed out.
    ledger.forgetInFlightLedger(S);
    await landHeld(sp.d, S, [entity('f1d-first', 'f1d-first')]);
    await followUntilReady(sp.d, S);
    await ask();
    const row = await entities.findOne({ _id: 'f1d-r' });
    const tomb = { _id: 'f1d-r', type: 'entity', originalSeq: row.seq };
    // This process reads the record's version and where its row stands (the delete of a session-less chunk reads them before its transaction) ...
    const versions = await stampTombstones(S, [tomb]);
    // ... the other process deletes the record and writes its tombstone at a position of its own; it acknowledges the delete and no follower applies it ...
    const p0 = await clock.nextUnheldPosition(stream.recordPositions, S);
    await entities.deleteOne({ _id: 'f1d-r' });
    await sp.d.col(sp.d.spaceCollection(S, 'tombstones')).replaceOne({ _id: 'f1d-r' }, {
      _id: 'f1d-r', type: 'entity', spaceId: S, deletedAt: new Date().toISOString(), instanceId: 'another-process', issuedHere: false,
      seq: row.seq + 1, pos: p0, posAtSeq: row.seq + 1, originalSeq: row.seq,
    }, { upsert: true });
    // ... and this process's removal then removes nothing (the row is gone) and writes its tombstone over the other's, stays in flight after its commit.
    const { ClientSession } = await import('mongodb');
    const commit = ClientSession.prototype.commitTransaction;
    const held = gate();
    let committed;
    const inRows = new Promise((resolve) => { committed = resolve; });
    let armed = true;
    ClientSession.prototype.commitTransaction = async function commitTransaction(...args) {
      const done = await commit.apply(this, args);
      if (armed) { armed = false; committed(); await held.shut; }
      return done;
    };
    let write;
    try {
      let finished = false;
      write = removeWithTombstones(S, 'entities', [tomb], { versions }).then((v) => { finished = true; return v; });
      await Promise.race([inRows, write]);
      assert.equal(finished, false, 'the removal is held after its commit: its tombstone stands above appliedPos and its write is in flight');
      const state = await sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
      const standing = await sp.d.col(sp.d.spaceCollection(S, 'tombstones')).findOne({ _id: 'f1d-r' });
      assert.ok(standing.pos > p0 && standing.pos > state.appliedPos, `the removal's tombstone (${standing.pos}) replaced the other process's (${p0}) above appliedPos (${state.appliedPos})`);
      const r = await answered(sp.d, sp.readKey, S, byValue('f1d-old'));
      assert.deepEqual(idsOf(r), [], `R was deleted, and the other process acknowledged it: the answer must lack it (${r.headers['server-timing']})`);
      // The verdict both doors ask: the index still holds R (the delete of the other process is in no index), so it may be given only when the index lacks R.
      const { indexVerdict } = await import('../../server/dist/rdf/triple-index/read.js');
      const { rdfMeta } = await import('./_sparql-doors.mjs');
      const verdict = await indexVerdict(S, rdfMeta(S), Date.now() + 30_000);
      const indexed = await sp.d.col(`${S}_rdf_records`).findOne({ _id: 'entity:f1d-r' });
      assert.ok(verdict.read === 'records' || indexed === null, `an index answer at W holds R, which the other process deleted and acknowledged: the verdict is ${JSON.stringify(verdict)}`);
    } finally {
      ClientSession.prototype.commitTransaction = commit;
      held.open();
      await write;
    }
  });

  it('(4) F2 (review 13): a write of the other process stamped inside a block this process keeps, then a write of this process taking its record: the answer holds the other process\'s write', async () => {
    const ledger = await import('../../server/dist/rdf/triple-index/in-flight.js');
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    const entities = rawCollection(sp.d, sp.d.spaceCollection(S, 'entities'));
    await landHeld(sp.d, S, [entity('f2c-r', 'f2c-old')]);
    await current();
    await followUntilReady(sp.d, S);
    ledger.forgetInFlightLedger(S);
    await landHeld(sp.d, S, [entity('f2c-first', 'f2c-first')]);
    await followUntilReady(sp.d, S);
    await ask();
    // Wx of this process keeps two positions and has written no row: it holds the cap below them.
    const held = gate();
    let stamped;
    const stampedHeld = new Promise((resolve) => { stamped = resolve; });
    let first = 0;
    const wx = stream.withLandingStamp(S, [stream.localRow(1, 'f2c-x0', null), stream.localRow(1, 'f2c-x1', null)], async (patches) => {
      first = patches[0].pos;
      stamped();
      await held.shut;
    }, 'q961.s13h14');
    let w1;
    try {
      await stampedHeld;
      // The other process, whose clock stamped a position inside Wx's block (a block is `count` consecutive microseconds), writes R there and acknowledges it. No follower applies it.
      const before = await entities.findOne({ _id: 'f2c-r' });
      await entities.updateOne({ _id: 'f2c-r' }, { $set: { 'properties.productPropertyTextual1': 'f2c-zero', seq: before.seq + 1, pos: first + 1, posAtSeq: before.seq + 1 } });
      // W1 of this process takes R (it changes the name and keeps what the other process wrote): previous is that position.
      w1 = await holdWriteTaking('f2c-r', first + 1, { name: 'S13hfix14 f2c-r by W1' });
      const state = await sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
      const row = await entities.findOne({ _id: 'f2c-r' });
      assert.ok(row.pos > state.appliedPos && state.appliedPos < first, `W1's row (${row.pos}) stands above appliedPos (${state.appliedPos}), which stands below Wx (${first})`);
      const r = await answered(sp.d, sp.readKey, S, byValue('f2c-zero'));
      assert.deepEqual(idsOf(r), ['f2c-r'], `the answer holds R as the other process left it: it acknowledged that write (${r.headers['server-timing']})`);
    } finally {
      held.open();
      await wx;
      if (w1 !== undefined) { w1.open(); await w1.write; }
    }
  });
});
