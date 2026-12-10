/**
 * A transaction larger than one 16 MB oplog entry is shown by the change stream with every event at one cluster time (Q-961 S15 fix round, review
 * "unproven" item 2; `server/src/rdf/triple-index/commit-stream.ts`, `commit-feed.ts`).
 *
 * ## What it guards
 *
 * The follower's batch ends one tick below the stream's position, so every event of a commit time is in a batch, and a transaction is applied whole, on one
 * premise: all the events of one transaction carry the commit time of the transaction. A transaction whose writes do not fit one oplog entry is written as
 * several entries, and if the stream gave each entry's own time to its events, the transaction would be applied in parts. The case writes a transaction of
 * three documents of about 7 MB each (21 MB of operations, over the 16 MB of one entry) into a collection of a record family, reads the stream's events of it, and
 * asks that all three share one cluster time.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-transaction-over-16-mb-shows-its-events-at-one-cluster-time-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason, openTestMongo, closeTestMongo } from './_mongo-harness.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
let handle;

describe('a transaction over 16 MB shows its events at one cluster time', { skip }, () => {
  before(async () => { handle = await openTestMongo('q961-s15fix-big'); });
  after(async () => { await closeTestMongo(); });

  it('three documents of 7 MB written in one transaction come as three events at one cluster time', async () => {
    // The server's own client, over its database, not through the observed one (the journal and the positions are no part of the question).
    const client = handle.getMongo();
    const db = client.db(handle.getDb().databaseName);
    const coll = db.collection('q961-s15fix-big_facts');
    await coll.insertOne({ _id: 'seed' });
    const stream = db.watch([{ $match: { 'ns.coll': 'q961-s15fix-big_facts', operationType: 'insert' } }], { maxAwaitTimeMS: 100 });
    // The first read opens the cursor (the seed's insert may come with it, and is not counted): the transaction below commits after it.
    await stream.tryNext();
    const times = [];
    const reading = (async () => { for await (const ev of stream) { if (ev.documentKey._id !== 'seed') times.push(ev.clusterTime.toString()); if (times.length === 3) break; } })();
    const session = client.startSession();
    try {
      await session.withTransaction(async () => {
        for (const id of ['a', 'b', 'c']) await coll.insertOne({ _id: id, blob: 'x'.repeat(7 * 1024 * 1024) }, { session });
      });
      await waitFor(() => times.length === 3, 30_000, 100, () => `the stream showed ${times.length} of the 3 events`);
      await reading;
    } finally {
      await session.endSession();
      await stream.close();
    }
    assert.equal(new Set(times).size, 1, `the events of one transaction carry ${new Set(times).size} cluster times: ${times.join(', ')}`);
  });
});
