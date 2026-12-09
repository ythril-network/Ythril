/**
 * A tombstone the follower applies is tied to the ledger by its own part, and the re-read of a record a tombstone names never enters a write
 * of this process at the tombstone's position (Q-961, S13h fix 5; fifth review, suspicions 2 and 3;
 * `server/src/rdf/triple-index/follow.ts` `currentForms`, `server/src/rdf/triple-index/in-flight.ts`).
 *
 * ## The rule (ticket Q-961)
 *
 * Every acknowledged write is in every answer. A write committed and not yet acknowledged may be missing from an index answer, and is seen
 * whole or not at all.
 *
 * ## The cases
 *
 * 1. **A tombstone's record re-created by a held write.** X is removed (its tombstone stays above `appliedPos`: another process holds the
 *    follower's lease while it lands). A write of X (the same id, re-created) and Y is then committed and held, between the follower's read
 *    of the rows above `appliedPos` (the tombstone alone) and its re-read of the records the tombstones name. The re-read finds the new X.
 *    The follower must apply it at X's own position, in X's own part, so the ledger knows the write was touched; entered at the
 *    tombstone's position (below `appliedPos` once the batch ends) it is forgotten, the write reads as "none of it in the index", and an
 *    index answer holds X without Y. The star path and the existing engine each answer none or all of the write (X and Y).
 * 2. **A tombstone applied above `appliedPos` passes.** X is removed while another write holds `appliedPos` low; the follower applies the
 *    tombstone above it. The star path answers (the barrier passes the tombstone's row: the ledger holds it under the part `tombstones`),
 *    and its answer holds no X. Fails when the follower names a tombstone's part as a record collection (the swap of the two names at
 *    `follow.ts` `currentForms`): the row is then no apply the ledger knows, and the query falls back.
 *
 * 3. **A record re-created above its tombstone, then updated by a held write** (S13h fix 6, sixth review finding 1). X is removed, its
 *    tombstone stands at t, and X is created again at p' above t (the tombstone stays while its record stands: nothing clears it). The follower
 *    reads both rows in one batch; X is then updated by a held write W2 that also writes Y, between the follower's two reads. The batch's
 *    latest row of X is the record row at p', and the re-read finds W2's X at p''. The follower must apply it at p'' (W2's block); entered at
 *    p', below `appliedPos` once the batch ends, the ledger forgets it and W2 reads as "none of it in the index" while the index holds its X.
 *    The answer holds X and Y of W2, or neither.
 * 4. **A record a tombstone names, removed again before the re-read** (finding 2, positioned path). The follower reads the tombstone of X at
 *    t; X is created again and removed again by held writes before the re-read, so its tombstone is now at t2, above `appliedPos`, with the
 *    tombstone of Y beside it (W3 removes X and Y). The re-read finds X gone: it must be entered at the tombstone X stands at now (t2), or W3
 *    reads as "none of it" while the index lost X and kept Y. The answer holds both removals or neither. (The removals are written without
 *    a journal row: a journal row would have the follower's journal pass remove Y too, and the verdict read the records.)
 * 5. **The same on the journal path** (finding 2). A journaled write of X is acknowledged; W3 removes X and Y, held, between the journal
 *    follower's read of its rows and its re-read of X. The re-read finds X gone and enters it at position 0, which the ledger drops, so W3
 *    reads as "none of it". The answer holds both removals or neither.
 * 6. **Case 3's state through the doors** (sixth review, suspicion 1). An edge created again after its deletion stands beside its tombstone:
 *    only a link clears its tombstone in the session that re-creates it, and a sync arrival clears it after its landing. Characterises the
 *    kinds the other cases' precondition is reachable for; it fails when edges start to clear it.
 *
 * ## Seen red
 *
 * Case 1 on c9fde35a4 (the re-read enters the record at the tombstone's position); case 2 under the swap of the part names; cases 3 to 5 on
 * ae57ba9c3 (the head before S13h fix 6). See the fix round's return for the first failing lines.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-tombstone-the-follower-applies-passes-by-its-own-part-and-never-enters-a-held-write-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { entityDoc, followUntilReady, holdLease } from './_triple-index-read.mjs';
import { setStarPath, setSparql, answeredByStar, untilSnapshotCurrent, answered, rowsOf, landHeld, metricsText, sampleOf, rawCollection, startHeldRows,
  duringReread } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-s13h5-tomb';
/** A query's time: each catch-up wait is a quarter of what is left, so about a second. */
const TIMEOUT_MS = 4_000;
let sp;

const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${sp.iri.textual1}> "nobody at all" }`);
const current = () => untilSnapshotCurrent(sp.d, S, ask);

/** The record `id`, stating `textual1 = tag`, as `['entities', doc]`. */
const record = (tag, id) => ['entities', entityDoc(S, id, `S13h5 ${id}`, 'product', { productPropertyTextual1: tag })];
/** The star query that answers the subjects of case `tag`. */
const byTag = (tag) => `SELECT ?s WHERE { ?s <${sp.iri.textual1}> "${tag}" }`;
/** The record ids an answer of {@link byTag} names, sorted. */
const idsOf = (r) => rowsOf(r).map(([s]) => s.slice(s.lastIndexOf('/') + 1)).sort();

/** The queries the star door sent back to the existing engine as `index:lagging` so far. */
const laggingFallbacks = async () => sampleOf(await metricsText(), 'ythril_sparql_star_fallbacks_total', { reason: 'index:lagging' }) ?? 0;

/** A promise and its resolver: a gate a held write waits on. */
function gate() {
  let open;
  const shut = new Promise((resolve) => { open = resolve; });
  return { shut, open };
}

/** The index's record row of `kind`:`id`, or null. */
const indexed = (kind, id) => sp.d.col(`${S}_rdf_records`).findOne({ _id: `${kind}:${id}` });

/**
 * Both doors' answers to the query of `tag` hold none or all of `whole` (the ids a held write wrote or removed together): the star door and
 * the existing engine, each asked once. A star answer that fell back says so by the barrier's refusal (`index:lagging`) alone.
 */
async function assertWholeOrNone(tag, whole, what) {
  for (const door of ['on', 'off']) {
    setStarPath(sp.d, door);
    const lagging = await laggingFallbacks();
    const r = await answered(sp.d, sp.readKey, S, byTag(tag));
    const ids = idsOf(r);
    assert.ok(ids.length === 0 || (ids.length === whole.length && whole.every(id => ids.includes(id))),
      `star path ${door}: ${what}: the answer holds none or all of ${JSON.stringify(whole)}, not ${JSON.stringify(ids)} (${r.headers['server-timing']})`);
    if (door === 'on' && !answeredByStar(r)) assert.equal(await laggingFallbacks(), lagging + 1, `the star door fell back, and for the barrier's refusal (index:lagging) alone (${r.headers['server-timing']})`);
  }
}

/**
 * Remove the record `id` by hand and land its tombstone, while another process holds the follower's lease: nothing applies them. A removal
 * through the doors would write a journal row, and the verdict would read the records whatever the ledger says. `then()` runs under the same lease.
 */
async function removedAboveAppliedPos(id, then = async () => undefined) {
  await holdLease(sp.d, S);
  try {
    await rawCollection(sp.d, sp.d.spaceCollection(S, 'entities')).deleteOne({ _id: id });
    await landHeld(sp.d, S, [['tombstones', { _id: id, type: 'entity', spaceId: S }]]);
    await then();
  } finally { await sp.d.col(`${S}_rdf_state`).deleteOne({ _id: 'lease' }); }
}

describe('a tombstone the follower applies passes by its own part, and its record re-created by a held write is seen whole or not at all', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-s13h5', S);
    setStarPath(sp.d, 'on');
    setSparql(sp.d, { timeoutMs: TIMEOUT_MS });
  });
  after(async () => { await sp?.d.close(); });
  beforeEach(async () => { await followUntilReady(sp.d, S); await current(); });

  it('(1) a record a tombstone names, re-created by a write held in flight between the follower\'s two reads, is seen whole or not at all', async () => {
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    const { Collection } = await import('mongodb');
    const TAG = 'tomb-one';
    const X = 's13h5-one-x';
    const Y = 's13h5-one-y';
    await landHeld(sp.d, S, [record(TAG, X)]);
    await followUntilReady(sp.d, S);
    await current();
    // X is removed with its tombstone (written by hand: the removal's journal write would move the write counter without an event, and the star
    // snapshot, loaded now, would be dropped) while another process holds the follower's lease: the tombstone stands above appliedPos, applied by nobody.
    const { appliedPos } = await sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
    await holdLease(sp.d, S);
    try {
      await sp.d.col(sp.d.spaceCollection(S, 'entities')).deleteOne({ _id: X });
      await landHeld(sp.d, S, [['tombstones', { _id: X, type: 'entity', spaceId: S }]]);
    } finally { await sp.d.col(`${S}_rdf_state`).deleteOne({ _id: 'lease' }); }
    const tomb = await sp.d.col(sp.d.spaceCollection(S, 'tombstones')).findOne({ _id: X });
    assert.ok(tomb !== null && tomb.pos > appliedPos, `the tombstone of X (${tomb?.pos}) stands above appliedPos (${appliedPos})`);

    // The follower reads the tombstone alone; X is then created again by a write that commits its two rows and stays in flight; the follower's
    // re-read of the records the tombstone names (the first find by id of the records collection) meets the new X.
    const held = gate();
    let committed;
    const rowsIn = new Promise((resolve) => { committed = resolve; });
    let write;
    let reread = false;
    const entities = sp.d.spaceCollection(S, 'entities');
    const find = Collection.prototype.find;
    Collection.prototype.find = function patchedFind(filter, options, ...rest) {
      const cursor = find.call(this, filter, options, ...rest);
      if (reread || this.collectionName !== entities || options?.sort !== undefined || !(filter?._id?.$in ?? []).includes(X)) return cursor;
      reread = true;
      const toArray = cursor.toArray.bind(cursor);
      cursor.toArray = async () => {
        write = landHeld(sp.d, S, [record(TAG, X), record(TAG, Y)], async (step) => { if (step === 'after') { committed(); await held.shut; } });
        await rowsIn;
        return toArray();
      };
      return cursor;
    };
    try {
      try { await followTripleIndexNow(S); } finally { Collection.prototype.find = find; }
      assert.ok(reread, 'the follower re-read the record the tombstone names');
      const indexed = (id) => sp.d.col(`${S}_rdf_records`).findOne({ _id: `entity:${id}` });
      assert.ok(await indexed(X), 'the index holds the new X, read again after the tombstone: part of the held write is in the index');
      assert.equal(await indexed(Y), null, 'the index holds nothing of Y: it was not yet in the batch');
      for (const door of ['on', 'off']) {
        setStarPath(sp.d, door);
        const lagging = await laggingFallbacks();
        const r = await answered(sp.d, sp.readKey, S, byTag(TAG));
        const ids = idsOf(r);
        assert.ok(ids.length === 0 || ids.length === 2, `star path ${door}: the answer holds none or both of the held write's records (X and Y), not ${JSON.stringify(ids)} (${r.headers['server-timing']})`);
        // The star door either answers (from the snapshot at W) or sends the query back because the barrier refused the held write's rows: never
        // because it had no snapshot, which would make the answer above the engine's whatever the ledger says.
        if (door === 'on' && !answeredByStar(r)) assert.equal(await laggingFallbacks(), lagging + 1, `the star door fell back, and for the barrier's refusal (index:lagging) alone (${r.headers['server-timing']})`);
      }
    } finally {
      Collection.prototype.find = find;
      setStarPath(sp.d, 'on');
      held.open();
      await write;
    }
  });

  it('(2) a tombstone applied above appliedPos passes: the star path answers and holds no record the tombstone named', async () => {
    const tombs = await import('../../server/dist/brain/tombstones.js');
    const TAG = 'tomb-two';
    const X = 's13h5-two-x';
    await landHeld(sp.d, S, [record(TAG, X)]);
    await followUntilReady(sp.d, S);
    await current();
    assert.deepEqual(idsOf(await answered(sp.d, sp.readKey, S, byTag(TAG))), [X], 'the index holds X before the removal');
    const held = gate();
    let stamped;
    const aHeld = new Promise((resolve) => { stamped = resolve; });
    // A holds its stamp and writes no row: the settled cap, so appliedPos, stays below it while the removal below is applied.
    const a = landHeld(sp.d, S, [record('tomb-two-a', 's13h5-two-a')], async (step) => { if (step === 'before') { stamped(); await held.shut; } });
    try {
      await aHeld;
      await tombs.removeWithTombstones(S, 'entities', [{ _id: X, type: 'entity' }]);
      const state = await sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
      const tomb = await sp.d.col(sp.d.spaceCollection(S, 'tombstones')).findOne({ _id: X });
      assert.ok(tomb.pos > state.appliedPos, `the tombstone (${tomb.pos}) stands above appliedPos (${state.appliedPos})`);
      const r = await answered(sp.d, sp.readKey, S, byTag(TAG));
      assert.ok(answeredByStar(r), `the star path answers: the follower applied the tombstone and the ledger holds it under its part: ${r.headers['server-timing']}`);
      assert.deepEqual(idsOf(r), [], 'the star answer holds no X: its tombstone is applied');
    } finally {
      held.open();
      await a;
    }
  });

  it('(3) a record re-created above its tombstone and updated by a held write between the follower\'s two reads is seen whole or not at all (sixth review, finding 1)', async () => {
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    const TAG = 'tomb-three';
    const X = 's13h6-three-x';
    const Y = 's13h6-three-y';
    await landHeld(sp.d, S, [record('tomb-three-old', X)]);
    await followUntilReady(sp.d, S);
    await current();
    // X is removed, its tombstone stands at t, X is created again at p' above t, and the tombstone stays (nothing clears it): the follower reads
    // both rows in one batch, and its latest row of X is the record row.
    await removedAboveAppliedPos(X, () => landHeld(sp.d, S, [record('tomb-three-mid', X)]));
    const tomb = await sp.d.col(sp.d.spaceCollection(S, 'tombstones')).findOne({ _id: X });
    const created = await sp.d.col(sp.d.spaceCollection(S, 'entities')).findOne({ _id: X });
    const { appliedPos } = await sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
    assert.ok(tomb !== null && created !== null && appliedPos < tomb.pos && tomb.pos < created.pos, `the tombstone of X (${tomb?.pos}) stands below its record (${created?.pos}), both above appliedPos (${appliedPos})`);

    // The follower reads the two rows; W2 then updates X and writes Y, committed and held; the follower's re-read finds W2's X.
    let w2;
    try {
      const met = await duringReread(sp.d, S, 'entities', X, async () => {
        w2 = startHeldRows(sp.d, S, [{ collection: 'entities', id: X, set: { 'properties.productPropertyTextual1': TAG } }, { collection: 'entities', id: Y, doc: record(TAG, Y)[1] }]);
        await w2.rowsIn;
      }, () => followTripleIndexNow(S));
      assert.ok(met, 'the follower re-read the record the tombstone names');
      assert.ok(await indexed('entity', X), 'the index holds X as the re-read found it: part of the held write is in the index');
      assert.equal(await indexed('entity', Y), null, 'the index holds nothing of Y: it was not yet in the batch');
      await assertWholeOrNone(TAG, [X, Y], 'a record updated by a held write after it was re-created above its tombstone');
    } finally {
      setStarPath(sp.d, 'on');
      w2?.open();
      await w2?.write;
    }
  });

  it('(4) a record a tombstone names, removed again by a held write before the re-read, is entered at the tombstone it stands at now: the write is seen whole or not at all (sixth review, finding 2)', async () => {
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    const TAG = 'tomb-four';
    const X = 's13h6-four-x';
    const Y = 's13h6-four-y';
    await landHeld(sp.d, S, [record(TAG, X), record(TAG, Y)]);
    await followUntilReady(sp.d, S);
    await current();
    await removedAboveAppliedPos(X);
    assert.ok(await indexed('entity', X) && await indexed('entity', Y), 'the index holds both records before the follower reads the tombstone (a query would run the follower: it is not asked)');

    // The follower reads the tombstone of X (at t); X is created again (W2) and W3 removes X and Y, the tombstone of X moving to t2; the re-read finds X gone.
    const tombstone = (id) => ({ collection: 'tombstones', id, doc: { _id: id, type: 'entity', spaceId: S } });
    let w2;
    let w3;
    try {
      const met = await duringReread(sp.d, S, 'entities', X, async () => {
        w2 = startHeldRows(sp.d, S, [{ collection: 'entities', id: X, doc: record(TAG, X)[1] }]);
        await w2.rowsIn;
        w3 = startHeldRows(sp.d, S, [{ collection: 'tombstones', id: X, set: {} }, tombstone(Y)], { deletes: [['entities', X], ['entities', Y]] });
        await w3.rowsIn;
      }, () => followTripleIndexNow(S));
      assert.ok(met, 'the follower re-read the record the tombstone names');
      assert.equal(await indexed('entity', X), null, 'the index lost X: the re-read found it gone');
      assert.ok(await indexed('entity', Y), 'the index still holds Y: it was not in the batch');
      await assertWholeOrNone(TAG, [X, Y], 'a write that removed X again and Y, applied in part');
    } finally {
      setStarPath(sp.d, 'on');
      w3?.open();
      w2?.open();
      await w3?.write;
      await w2?.write;
    }
  });

  it('(5) the same on the journal path: a record the journal names, removed with another by a held write between the follower\'s read of the rows and its re-read, is seen whole or not at all (sixth review, finding 2)', async () => {
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    const TAG = 'tomb-five';
    const X = 's13h6-five-x';
    const Y = 's13h6-five-y';
    await landHeld(sp.d, S, [record(TAG, X), record(TAG, Y)]);
    await followUntilReady(sp.d, S);
    await current();
    // A journaled write of X (a write that carries no position), acknowledged: its journal row stands because another process holds the lease.
    await holdLease(sp.d, S);
    try {
      await sp.d.col(sp.d.spaceCollection(S, 'entities')).updateOne({ _id: X }, { $set: { name: 'S13h6 journaled name' } });
      // The journaled write woke a follower run (not awaited by the write); it meets the lease and ends. This run is the one after it: with the
      // wake's run still pending when the lease is let go, it would run unobserved, and the run below would be a second one that applies W3 whole.
      await followTripleIndexNow(S);
    } finally { await sp.d.col(`${S}_rdf_state`).deleteOne({ _id: 'lease' }); }
    assert.equal(await sp.d.col(`${S}_rdf_dirty`).countDocuments({ key: `entity:${X}`, done: true }), 1, 'the journaled write left its done row');

    const tombstone = (id) => ({ collection: 'tombstones', id, doc: { _id: id, type: 'entity', spaceId: S } });
    let w3;
    try {
      const met = await duringReread(sp.d, S, 'entities', X, async () => {
        w3 = startHeldRows(sp.d, S, [tombstone(X), tombstone(Y)], { deletes: [['entities', X], ['entities', Y]] });
        await w3.rowsIn;
      }, () => followTripleIndexNow(S));
      assert.ok(met, 'the journal follower re-read the record its row names');
      assert.equal(await sp.d.col(`${S}_rdf_dirty`).countDocuments({}), 0, 'the follower cleared the journal row');
      assert.equal(await indexed('entity', X), null, 'the index lost X: the re-read found it gone');
      assert.ok(await indexed('entity', Y), 'the index still holds Y: its row was not in the journal');
      await assertWholeOrNone(TAG, [X, Y], 'a write that removed X and Y, applied in part by the journal');
    } finally {
      setStarPath(sp.d, 'on');
      w3?.open();
      await w3?.write;
    }
  });

  it('(6) the state of case 3 is reachable through the doors: an edge created again after its deletion stands beside the tombstone that retired it (sixth review, suspicion 1)', async () => {
    // Only a re-created link clears its tombstone in the session that re-creates it (`brain/write-plan/commit.ts`, the link reconcile). An edge's id is
    // its identity (from, to, label), so a delete and a create of the same triple meet the same id; a sync arrival clears the tombstone it supersedes
    // in a statement after its landing (`sync/accept-page.ts`, `deleteSupersededTombstones`). So for edges the follower's batch can read the tombstone
    // and the record it buried, and case 3 states what it must do. This case fails when edges start to clear it: case 3's state is then reached by
    // the other kinds and the arrival alone.
    const edges = await import('../../server/dist/brain/edges.js');
    const tombstones = sp.d.col(sp.d.spaceCollection(S, 'tombstones'));
    const first = await edges.upsertEdge(S, 'prod-1', 'feat-1', 's13h6Probe');
    assert.equal(await edges.deleteEdge(S, first._id), true, 'the edge was deleted');
    assert.ok(await tombstones.findOne({ _id: first._id, type: 'edge' }), 'the deletion wrote the edge\'s tombstone');
    const again = await edges.upsertEdge(S, 'prod-1', 'feat-1', 's13h6Probe');
    assert.equal(again._id, first._id, 'the same triple has the same id');
    assert.ok(await sp.d.col(sp.d.spaceCollection(S, 'edges')).findOne({ _id: first._id }), 'the edge stands again');
    assert.ok(await tombstones.findOne({ _id: first._id, type: 'edge' }), 're-creating the edge cleared nothing: its tombstone stands beside it');
  });
});
