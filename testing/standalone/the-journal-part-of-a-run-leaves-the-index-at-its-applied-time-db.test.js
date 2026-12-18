/**
 * The journal part of a follower run clears the rows the barrier still reads, and leaves the index holding the records as of its applied time: it writes no
 * form read after that time (Q-961 S15 fix round, review "unproven" item 3; `server/src/rdf/triple-index/follow.ts` `followJournal`, `journal.ts`).
 *
 * ## The rule (ticket Q-961)
 *
 * A write committed and not yet acknowledged may be missing from an index answer, and is seen whole or not at all.
 *
 * ## What it guards
 *
 * An unpositioned write names its records in journal rows. The change stream shows the same write to the follower, which applies it at its commit time, so
 * the journal part only has to clear the rows once the write is applied. It read the named records' forms NOW and wrote them without moving the applied time:
 * a transaction that committed between that read and the clearing (two records, one of them named by a row) left the index with one record of it and not the
 * other, and a verdict that re-read the state under an earlier read time passed it (no event between the applied time and the read time).
 *
 * ## The case
 *
 * An unpositioned write of the entity K with its journal row (done); the follower's run applies it from the stream; at its journal part's read of K a
 * transaction updates K and K2 (the next run's snapshot reads are held, so the stream's apply of the transaction does not run before the check). The index
 * then holds the transaction's form of K and of K2 or of neither.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-journal-part-of-a-run-leaves-the-index-at-its-applied-time-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { followUntilReady } from './_triple-index-read.mjs';
import { rawCollection, recordStatements } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-s15fix-journal';
let sp;

describe('the journal part of a run leaves the index at its applied time', { skip }, () => {
  before(async () => { sp = await openStarSpace('q961-s15fix-journal', S); });
  after(async () => { await sp?.d.close(); });

  it('a transaction that commits while the journal part reads leaves the index holding both of its records or neither', async () => {
    const { Collection } = await import('mongodb');
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    await followUntilReady(sp.d, S);
    const K = 'prod-1';
    const K2 = 'prod-2';
    const tag = 's15fix-journal-tag';
    const entities = sp.d.spaceCollection(S, 'entities');
    const client = sp.d.door.mongo.getMongo();
    const original = Collection.prototype.find;
    let held = false;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    Collection.prototype.find = function find(filter, options, ...rest) {
      const cursor = original.call(this, filter, options, ...rest);
      const session = options?.session;
      const snapshot = session !== undefined && (session.snapshotEnabled === true || session.snapshotTime !== undefined);
      const names = (filter?._id?.$in ?? []).includes(K);
      if (this.collectionName === entities && session === undefined && names && !held) {
        // The journal part's read of K (it reads by name, in no session): the transaction commits first.
        held = true;
        const toArray = cursor.toArray.bind(cursor);
        cursor.toArray = async () => {
          const s = client.startSession();
          try {
            await s.withTransaction(async () => {
              const coll = rawCollection(sp.d, entities);
              await coll.updateOne({ _id: K }, { $set: { 'properties.productPropertyTextual1': tag } }, { session: s });
              await coll.updateOne({ _id: K2 }, { $set: { 'properties.productPropertyTextual1': tag } }, { session: s });
            });
          } finally { await s.endSession(); }
          return toArray();
        };
        return cursor;
      }
      // The next run's snapshot reads of the space's records wait: the stream's apply of the transaction runs after the check.
      if (held && snapshot && this.collectionName.startsWith(`${S}_`) && filter?._id?.$in !== undefined) {
        const toArray = cursor.toArray.bind(cursor);
        cursor.toArray = async () => { await gate; return toArray(); };
      }
      return cursor;
    };
    let run;
    try {
      // The write and its journal row (the db door writes it before the write and marks it done after; written here by hand, so no wake runs it first).
      await sp.d.col(`${S}_rdf_dirty`).insertOne({ _id: 's15fix-journal-row', key: `entity:${K}`, done: true, at: Date.now() });
      await rawCollection(sp.d, entities).updateOne({ _id: K }, { $set: { name: 'S15 fix journal K' } });
      run = followTripleIndexNow(S);
      // A journal part that reads no record (the fix) never meets the patch: the transaction does not commit, and the two records are alike again.
      await run;
      const stated = async (id) => JSON.stringify(await recordStatements(sp.d, S, 'entity', id)).includes(tag);
      const [k, k2] = [await stated(K), await stated(K2)];
      assert.equal(k, k2, `the index holds the transaction's form of K ${k ? 'and not' : 'not'} of K2: the transaction is in the index in part`);
    } finally {
      Collection.prototype.find = original;
      release();
    }
    await followUntilReady(sp.d, S);
  });
});
