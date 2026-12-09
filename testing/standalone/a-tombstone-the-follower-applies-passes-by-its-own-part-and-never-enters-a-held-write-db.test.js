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
 * ## Seen red
 *
 * Case 1 on c9fde35a4 (the re-read enters the record at the tombstone's position); case 2 under the swap of the part names. See the fix
 * round's return for the first failing lines.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-tombstone-the-follower-applies-passes-by-its-own-part-and-never-enters-a-held-write-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { entityDoc, followUntilReady, holdLease } from './_triple-index-read.mjs';
import { setStarPath, setSparql, answeredByStar, untilSnapshotCurrent, answered, rowsOf, landHeld, metricsText, sampleOf } from './_star-path.mjs';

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
});
