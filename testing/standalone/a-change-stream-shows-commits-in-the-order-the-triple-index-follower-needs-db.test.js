/**
 * The store's change stream and a session's operation time answer what the triple index's change-stream follower rests on (Q-961 S15; the barrier
 * design's option C, its three unchecked claims; `server/src/rdf/triple-index/commit-stream.ts`).
 *
 * ## The rules
 *
 *  1. **One transaction, one commit time.** Every event of one multi-document transaction carries the same `clusterTime`, also when the stream hands
 *     them over in several batches, and a batch that ends inside the transaction reports a resume position no later than that commit time: a follower
 *     that cuts its batch only where the commit time changes never shows a transaction in part.
 *  2. **The read time covers every acknowledged write.** A session's `operationTime` after a read is at or after the commit time (the change stream's
 *     `clusterTime`) of every write acknowledged before the read, under the server's default write concern, whichever client wrote it.
 *  3. **An idle stream passes a time when something is written after it.** A stream over collections nobody writes reports a resume position past a read's
 *     time within a bound once any write lands after that time (the follower's tick), and how long it takes with no write at all is measured and printed.
 *
 * Run: a Mongo the harness accepts (a replica set member), then
 *      node --test testing/standalone/a-change-stream-shows-commits-in-the-order-the-triple-index-follower-needs-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoClient, Timestamp } from 'mongodb';
import { mongoSkipReason, testMongoUri } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();
const DB = 'ythril_harness_q961_s15_stream_probe';
/** How long rule 3 allows from the tick's write to the stream's resume position passing the read time. */
const TICK_BOUND_MS = 1_000;
/** How long rule 3 waits for an idle stream to pass the read time with no write at all (measured, not asserted). */
const IDLE_WAIT_MS = 12_000;

/** A resume token's cluster time: the first component of its `_data` key string (type byte 0x82, then 8 bytes big-endian). */
function tokenTime(token) {
  const hex = token?._data;
  if (typeof hex !== 'string' || !hex.startsWith('82')) throw new Error(`a resume token of no known shape: ${JSON.stringify(token)}`);
  return new Timestamp({ t: parseInt(hex.slice(2, 10), 16), i: parseInt(hex.slice(10, 18), 16) });
}
const cmp = (a, b) => a.compare(b);

let a;
let b;
let db;

describe('the change stream shows commits as the triple index follower needs them', { skip }, () => {
  before(async () => {
    a = new MongoClient(testMongoUri(DB));
    b = new MongoClient(testMongoUri(DB));
    await a.connect();
    await b.connect();
    db = a.db(DB);
    await db.dropDatabase();
    await db.createCollection('one');
    await db.createCollection('two');
    await db.createCollection('quiet');
    await db.createCollection('tick');
  });
  after(async () => {
    await db?.dropDatabase().catch(() => undefined);
    await a?.close();
    await b?.close();
  });

  it('(1) gives every event of one transaction one commit time, across batches, and reports no position past it inside it', async () => {
    const stream = db.watch([{ $match: { 'ns.coll': { $in: ['one', 'two'] } } }], { batchSize: 7, maxAwaitTimeMS: 50 });
    await stream.tryNext();
    const DOCS = 60;
    const session = a.startSession();
    try {
      await session.withTransaction(async () => {
        await db.collection('one').insertMany(Array.from({ length: DOCS / 2 }, (_, i) => ({ _id: `o${i}` })), { session });
        await db.collection('two').insertMany(Array.from({ length: DOCS / 2 }, (_, i) => ({ _id: `t${i}` })), { session });
      });
    } finally { await session.endSession(); }
    const times = [];
    const positionsInside = [];
    const until = Date.now() + 10_000;
    while (times.length < DOCS && Date.now() < until) {
      const ev = await stream.tryNext();
      if (ev === null) continue;
      times.push(ev.clusterTime);
      if (times.length < DOCS && stream.resumeToken) positionsInside.push(tokenTime(stream.resumeToken));
    }
    await stream.close();
    assert.equal(times.length, DOCS, 'every event of the transaction arrived');
    const first = times[0];
    assert.ok(times.every(t => t.equals(first)), `one commit time for all ${DOCS} events: ${[...new Set(times.map(String))].join(', ')}`);
    assert.ok(positionsInside.every(p => cmp(p, first) <= 0), `no position read inside the transaction is past its commit time ${first}: ${positionsInside.filter(p => cmp(p, first) > 0).map(String).join(', ')}`);
  });

  it('(2) a read after an acknowledged write has an operation time at or after its commit time, whichever client wrote it', async () => {
    const stream = db.watch([{ $match: { 'ns.coll': 'one' } }], { maxAwaitTimeMS: 50 });
    await stream.tryNext();
    const WRITES = 200;
    const seen = [];
    for (let i = 0; i < WRITES; i++) {
      const writer = i % 2 === 0 ? a : b;
      const id = `w${i}`;
      // Each write by itself, acknowledged under the client's (the server's) default write concern, then one state read in a fresh explicit session.
      if (i % 3 === 0) await writer.db(DB).collection('one').insertOne({ _id: id });
      else if (i % 3 === 1) await writer.db(DB).collection('one').updateOne({ _id: id }, { $set: { v: i } }, { upsert: true });
      else await writer.db(DB).collection('one').insertOne({ _id: id, big: 'x'.repeat(1000) });
      const reader = a.startSession();
      try {
        await db.collection('quiet').findOne({ _id: 'state' }, { session: reader });
        seen.push({ id, readAt: reader.operationTime });
      } finally { await reader.endSession(); }
    }
    const committed = new Map();
    const until = Date.now() + 10_000;
    while (committed.size < WRITES && Date.now() < until) {
      const ev = await stream.tryNext();
      if (ev !== null) committed.set(String(ev.documentKey._id), ev.clusterTime);
    }
    await stream.close();
    assert.equal(committed.size, WRITES, 'every write has a commit time');
    const late = seen.filter(s => !(s.readAt instanceof Timestamp) || cmp(s.readAt, committed.get(s.id)) < 0);
    assert.deepEqual(late.map(s => `${s.id}: read ${s.readAt} < commit ${committed.get(s.id)}`), [], 'every read time is at or after the write acknowledged before it');
  });

  it('(3) an idle stream passes a read time within the bound once a tick lands after it; with no write it is measured', async () => {
    const stream = db.watch([{ $match: { 'ns.coll': 'quiet' } }], { maxAwaitTimeMS: 100 });
    await stream.tryNext();
    const passes = async (at, ms) => {
      const started = Date.now();
      while (Date.now() - started < ms) {
        await stream.tryNext();
        if (stream.resumeToken && cmp(tokenTime(stream.resumeToken), at) > 0) return Date.now() - started;
      }
      return null;
    };
    const timeNow = async () => {
      const s = a.startSession();
      try { await db.collection('quiet').findOne({ _id: 'state' }, { session: s }); return s.operationTime; } finally { await s.endSession(); }
    };
    const idleAt = await timeNow();
    const idleMs = await passes(idleAt, IDLE_WAIT_MS);
    console.log(`# S15 probe 3: an idle stream passed the read time after ${idleMs === null ? `more than ${IDLE_WAIT_MS}` : idleMs} ms with no write`);
    const tickAt = await timeNow();
    const ticked = Date.now();
    await db.collection('tick').updateOne({ _id: 'tick' }, { $inc: { n: 1 } }, { upsert: true });
    const tickMs = await passes(tickAt, TICK_BOUND_MS * 2);
    const total = tickMs === null ? null : Date.now() - ticked;
    console.log(`# S15 probe 3: with a tick written after the read time it passed after ${total} ms`);
    await stream.close();
    assert.ok(total !== null && total <= TICK_BOUND_MS, `a tick moves an idle stream past the read time within ${TICK_BOUND_MS} ms (took ${total})`);
  });
});
