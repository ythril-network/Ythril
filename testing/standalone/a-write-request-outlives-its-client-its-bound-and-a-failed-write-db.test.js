/**
 * A write REQUEST stays whole to the index when its client leaves, when it runs past the abandonment bound and when one of its writes fails with an outcome
 * the server cannot know (Q-961 S15 fix round 4, the third barrier review's R1, R2, R3, the two low findings and R6;
 * `server/src/rdf/triple-index/write-request.ts`, `open-writes.ts`, `journal.ts`, `verify.ts`, `follow.ts`).
 *
 * ## The rule (ticket Q-961)
 *
 * Every acknowledged write is in every answer. A write committed and not yet acknowledged may be missing from an index answer, and is then seen whole or not at
 * all, per write request: what a door answers once.
 *
 * ## The cases (each fails on 24bcc4347)
 *
 * 1. **R1: the client disconnects between a request's two writes.** A REST retype of an entity: the entity has committed, the update that takes the stamp off
 *    its edges is held at the database door, and the client closes its connection. The handler goes on, so the request is not over: whenever the verdict says
 *    `index` meanwhile, the index holds the retyped entity only if its edges have lost their stamp.
 * 2. **R2: a request runs past the abandonment bound.** With the bound at one second (a marker is abandoned after two), a request that has written its marker and
 *    goes on for three seconds is still a live request: the follower's end time stands below its marker, and the marker is not removed. A marker whose writer
 *    died (written, never renewed, never ended) is still taken as abandoned (control).
 * 3. **R3: a write rejected with an outcome that may still land.** A write of a record collection that fails with `StoreTimeout` saying `mayStillLand` leaves
 *    the request's marker open (the request ends at the door's answer), and so does the door's own marker of a write made with no request; its journal rows stay
 *    outstanding, so a commit after the answer is not applied in part.
 * 4. **Low: a write of what the index does not read joins no marker**, and a marker the door opened for a write whose journal rows could not be written is ended.
 * 5. **R6: an idle space whose last write the stream's own wake applied** is verified: the drift verify does not take it as behind.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-write-request-outlives-its-client-its-bound-and-a-failed-write-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { edgeDoc, followUntilReady, landAll } from './_triple-index-read.mjs';
import { recordStatements, termKeys, rawCollection } from './_star-path.mjs';
import { elapse, raceDeadline } from '../_shared/sleep.mjs';
import { holdsWithin } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const S = 'q961-r4-request';
const TIMEOUT_MS = 4_000;
const STRICT = 'YTHRIL_WRITE_REQUEST_STRICT';
let sp;
let writeKey;

/** A promise and its resolver. */
function gate() {
  let open;
  const shut = new Promise((resolve) => { open = resolve; });
  return { shut, open };
}

const follow = async () => (await import('../../server/dist/rdf/triple-index/follow.js')).followTripleIndexNow(S);
const verdict = async () => {
  const { formMetaOf } = await import('../../server/dist/rdf/triple-index/follow.js');
  const { indexVerdict } = await import('../../server/dist/rdf/triple-index/read.js');
  return indexVerdict(S, formMetaOf(S), Date.now() + TIMEOUT_MS);
};
const markersOf = (filter = {}) => rawCollection(sp.d, `${S}_rdf_state`).find({ $and: [{ _id: { $regex: '^open:' } }, filter] }).toArray();
const clearMarkers = () => rawCollection(sp.d, `${S}_rdf_state`).deleteMany({ _id: { $regex: '^open:' } });

/** Hold the next write of one of `methods` on collection `name` at the database door (as the request spec does). Answers `{ reached, release, restore }`. */
async function holdAtDoor(name, methods) {
  const { recordWriteJournal } = await import('../../server/dist/rdf/triple-index/journal.js');
  const { setRecordWriteJournal } = await import('../../server/dist/db/record-write-observer.js');
  const real = recordWriteJournal(() => { void follow().catch(() => undefined); });
  const reached = gate();
  const hold = gate();
  let armed = true;
  setRecordWriteJournal({
    wants: (n) => real.wants(n),
    before: (n, method, args) => {
      if (!armed || n !== name || !methods.includes(method)) return real.before(n, method, args);
      armed = false;
      return (async () => { reached.open(); await hold.shut; return real.before(n, method, args); })();
    },
    after: (ticket, failure) => real.after(ticket, failure),
  });
  return { reached: reached.shut, release: hold.open, restore: () => setRecordWriteJournal(real) };
}

/**
 * A database whose collections fail every `insertOne` and `insertMany` the way a write ended by the bound's backstop does when the server operation could not
 * be confirmed gone (`StoreTimeout` with `mayStillLand`), and keep the document: `land()` writes it, as the server's own operation would, later.
 */
async function lateDb() {
  const { observeRecordWrites, setRecordWriteJournal } = await import('../../server/dist/db/record-write-observer.js');
  const { recordWriteJournal } = await import('../../server/dist/rdf/triple-index/journal.js');
  const { StoreTimeout } = await import('../../server/dist/db/write-timeout.js');
  setRecordWriteJournal(recordWriteJournal(() => undefined));
  const late = [];
  const fake = {
    databaseName: sp.d.door.mongo.getDb().databaseName,
    collection: (name) => new Proxy(rawCollection(sp.d, name), {
      get: (target, prop) => {
        if (prop === 'insertOne' || prop === 'insertMany') {
          return (doc) => { late.push(() => target[prop](doc)); return Promise.reject(new StoreTimeout(undefined, { mayStillLand: true })); };
        }
        const v = Reflect.get(target, prop);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }),
  };
  return {
    db: observeRecordWrites(fake, () => true, () => undefined), land: async () => { for (const l of late.splice(0)) await l(); },
    restore: () => setRecordWriteJournal(recordWriteJournal(() => { void follow().catch(() => undefined); })),
  };
}

const factDoc = (id) => ({ _id: id, spaceId: S, seq: 1, fact: `R4 ${id}`, tags: [], entityIds: [], createdAt: '2026-03-04T05:06:07.000Z', updatedAt: '2026-03-04T05:06:07.000Z',
  author: { instanceId: 'tix-author', instanceLabel: 'Tix' } });

describe('a write request stays whole when its client leaves, when it runs past the bound and when a write fails unknown', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-r4-request', S);
    writeKey = (await sp.d.mint('q961-r4-request-writer', { [S]: sp.d.row({ knowledge: 'write' }) })).key;
  });
  after(async () => {
    (await import('../../server/dist/db/write-bound.js')).setWriteBoundForTest(null);
    await sp?.d.close();
  });
  beforeEach(async () => { await followUntilReady(sp.d, S); await clearMarkers(); });

  it('(1) R1: a REST retype whose client disconnects after the entity committed and before its edges\' unstamp: the verdict says index only with the entity as it was', async () => {
    const stamped = ['r4-stamped-1', 'r4-stamped-2'].map((id, i) => edgeDoc(S, id, 'prod-4', `feat-${i + 1}`, `r4Stamped${i}`, { schemaFingerprint: 'sf-r4' }));
    await landAll(sp.d, S, stamped.map(doc => ['edges', doc]));
    await followUntilReady(sp.d, S);
    const { keyOf } = await termKeys(sp.d, S);
    const conformsTo = async (id) => (await recordStatements(sp.d, S, 'edge', id)).filter(st => String(keyOf.get(st[1]) ?? st[1]).includes('conformsTo')).length;
    assert.deepEqual([await conformsTo('r4-stamped-1'), await conformsTo('r4-stamped-2')], [1, 1], 'both edges are stamped in the index');
    const entityBefore = JSON.stringify(await recordStatements(sp.d, S, 'entity', 'prod-4'));

    const held = await holdAtDoor(`${S}_edges`, ['updateMany']);
    const client = new AbortController();
    const call = fetch(`${sp.d.server.url}/api/brain/spaces/${S}/entities/prod-4`, {
      method: 'PATCH', signal: client.signal, headers: { Authorization: `Bearer ${writeKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'r4-retyped' }),
    }).then(r => r.status, () => 'disconnected');
    try {
      const first = await raceDeadline(Promise.race([held.reached.then(() => 'held'), call]), 30_000, 'race timeout: the door held the write the case waits for',
        () => { throw new Error('the request neither reached the held write nor answered'); });
      assert.equal(first, 'held', `the request was answered before its write was held: ${first}`);
      assert.equal((await sp.d.col(`${S}_entities`).findOne({ _id: 'prod-4' })).type, 'r4-retyped', 'the entity has its new type while the unstamp of its edges is held');
      client.abort();
      assert.equal(await call, 'disconnected', 'the client left');
      await elapse(1_000, 'pacing: the server hears the connection close');
      for (let i = 0; i < 2; i++) {
        await follow();
        const v = await verdict();
        if (v.read !== 'index') continue;
        const entityNow = JSON.stringify(await recordStatements(sp.d, S, 'entity', 'prod-4'));
        const stamps = (await conformsTo('r4-stamped-1')) + (await conformsTo('r4-stamped-2'));
        assert.ok(entityNow === entityBefore || stamps === 0,
          `the verdict said index over a request in part after its client left: the index holds the retyped entity and ${stamps} of the 2 edges still stamped (verdict ${JSON.stringify(v)})`);
      }
    } finally {
      held.release();
      held.restore();
    }
    for (let tries = 0; tries < 40 && (await sp.d.col(`${S}_edges`).countDocuments({ _id: { $in: ['r4-stamped-1', 'r4-stamped-2'] }, schemaFingerprint: { $exists: true } })) > 0; tries++) {
      await elapse(250, 'pacing: the handler of the disconnected request finishes its write');
    }
    await followUntilReady(sp.d, S);
    assert.deepEqual([await conformsTo('r4-stamped-1'), await conformsTo('r4-stamped-2')], [0, 0], 'the index holds both edges without their stamp once the request ended');
    assert.equal((await markersOf({ ended: { $exists: false } })).length, 0, 'no marker stays open once the handler went to its end');
  });

  it('(2) R2: a request that runs past the abandonment bound is still held whole; a marker whose writer died is abandoned', async () => {
    const { setWriteBoundForTest } = await import('../../server/dist/db/write-bound.js');
    const { withWriteRequest, joinWriteRequest } = await import('../../server/dist/rdf/triple-index/write-request.js');
    const { timeWithNoWriteOpen } = await import('../../server/dist/rdf/triple-index/open-writes.js');
    const { clusterTimeNow } = await import('../../server/dist/rdf/triple-index/commit-stream.js');
    const { timeOf } = await import('../../server/dist/rdf/triple-index/cluster-time.js');
    const markers = rawCollection(sp.d, `${S}_rdf_state`);
    setWriteBoundForTest({ writeTimeoutMs: 1_000, holdDeadlineMs: 1_000 });
    try {
      await markers.updateOne({ _id: 'open:r4-crashed' }, [{ $set: { ts: '$$CLUSTER_TIME' } }], { upsert: true });
      await withWriteRequest(async () => {
        await joinWriteRequest(S);
        const live = (await markersOf({ _id: { $ne: 'open:r4-crashed' } }))[0];
        assert.ok(live, 'the request wrote its marker');
        await elapse(3_300, 'ttl elapses: the request runs past the abandonment bound (two seconds at this bound)');
        await sp.d.col('ythril_commit_ticks').updateOne({ _id: 'tick' }, { $inc: { n: 1 } }, { upsert: true });
        const upTo = await clusterTimeNow();
        const applied = timeOf((await markers.findOne({ _id: 'state' })).appliedTs);
        const ts = timeOf(live.ts);
        assert.ok(applied < ts && ts <= upTo, 'the marker was written after the index\'s applied time and before now');
        const cut = await timeWithNoWriteOpen(S, upTo, applied);
        assert.ok(cut.at < ts, `the end time ${cut.at} stands at or past the live request's marker time ${ts}: a request past the bound was taken as abandoned`);
        assert.ok(await markers.findOne({ _id: live._id }), 'the live request\'s marker was not removed');
        assert.equal(await markers.findOne({ _id: 'open:r4-crashed' }), null, 'the marker of a writer that died is abandoned and removed (control)');
      });
    } finally {
      setWriteBoundForTest(null);
      await clearMarkers();
    }
  });

  it('(3) R3: a write that fails and may still land leaves its request\'s marker open, and the door\'s own marker too', async () => {
    const { withWriteRequest } = await import('../../server/dist/rdf/triple-index/write-request.js');
    const was = process.env[STRICT];
    const late = await lateDb();
    try {
      // A request: its write is refused with the unknown outcome and the door answers 503; the request ends then.
      await withWriteRequest(async () => { await late.db.collection(`${S}_facts`).insertOne(factDoc('r4-late-1')).then(() => assert.fail('the write failed'), () => undefined); });
      const [request] = await markersOf();
      assert.ok(request, 'the request wrote its marker');
      assert.equal(request.ended, undefined, 'the request ended with its write possibly still alive, and ended its marker under it');
      assert.ok(await rawCollection(sp.d, `${S}_rdf_dirty`).findOne({ key: 'fact:r4-late-1', done: { $ne: true } }), 'the journal row of that write stays outstanding');
      await late.land();
      const { clusterTimeNow } = await import('../../server/dist/rdf/triple-index/commit-stream.js');
      const { timeOf } = await import('../../server/dist/rdf/triple-index/cluster-time.js');
      const { timeWithNoWriteOpen } = await import('../../server/dist/rdf/triple-index/open-writes.js');
      const applied = timeOf((await rawCollection(sp.d, `${S}_rdf_state`).findOne({ _id: 'state' })).appliedTs);
      const cut = await timeWithNoWriteOpen(S, await clusterTimeNow(), applied);
      assert.ok(cut.at < timeOf(request.ts), 'the follower\'s end time stands below the open marker, so the late commit is applied with its request or after');
      await clearMarkers();
      await rawCollection(sp.d, `${S}_rdf_dirty`).deleteMany({ key: 'fact:r4-late-1' });

      // A stamped write: its failure is seen by the stamp (`withLandingStamp`), not by the database door, which a positioned write needs no journal row of.
      const stream = await import('../../server/dist/sync/record-position-stream.js');
      const { StoreTimeout } = await import('../../server/dist/db/write-timeout.js');
      await withWriteRequest(async () => {
        await stream.withLandingStamp(S, [stream.localRow(1), stream.localRow(1)], async () => { throw new StoreTimeout(undefined, { mayStillLand: true }); }, 'q961.r4')
          .then(() => assert.fail('the stamped write failed'), () => undefined);
      });
      const [stamped] = await markersOf();
      assert.ok(stamped, 'the request wrote its marker for the stamped write');
      assert.equal(stamped.ended, undefined, 'the request ended its marker under a stamped write that may still land');
      await clearMarkers();

      // No request (the server, not strict): a command of several commits holds a marker of its own, and a failure that may still land leaves it open.
      delete process.env[STRICT];
      await late.db.collection(`${S}_facts`).insertMany([factDoc('r4-late-2'), factDoc('r4-late-3')]).then(() => assert.fail('the write failed'), () => undefined);
      const own = await markersOf();
      assert.equal(own.length, 1, 'the door wrote a marker of its own for the command');
      assert.equal(own[0].ended, undefined, 'the door ended its own marker under a write that may still land');
    } finally {
      if (was === undefined) delete process.env[STRICT]; else process.env[STRICT] = was;
      late.restore();
      await late.land();
      await clearMarkers();
      await rawCollection(sp.d, `${S}_rdf_dirty`).deleteMany({ key: { $regex: '^fact:r4-late' } });
      await rawCollection(sp.d, `${S}_facts`).deleteMany({ _id: { $regex: '^r4-late' } });
      await followUntilReady(sp.d, S);
    }
  });

  it('(4) low: a write of what the index does not read joins no marker, and a marker opened for a write whose journal rows failed is ended', async () => {
    const { withWriteRequest } = await import('../../server/dist/rdf/triple-index/write-request.js');
    const { col } = await import('../../server/dist/db/mongo.js');
    const was = process.env[STRICT];
    await withWriteRequest(async () => { await col(`${S}_facts`).updateOne({ _id: 'r4-none' }, { $set: { q961NotRead: 1 } }); });
    assert.deepEqual((await markersOf()).map(m => m._id), [], 'a write of a field no statement reads wrote a marker');
    // The journal's collection refuses every insert: the rows of the next write cannot be written.
    const dirty = `${S}_rdf_dirty`;
    const db = sp.d.door.mongo.getDb();
    if (!(await db.listCollections({ name: dirty }).toArray()).length) await db.createCollection(dirty);
    await db.command({ collMod: dirty, validator: { $jsonSchema: { bsonType: 'object', required: ['q961Never'] } }, validationAction: 'error', validationLevel: 'strict' });
    try {
      delete process.env[STRICT];
      await assert.rejects(() => col(`${S}_facts`).insertMany([factDoc('r4-rows-1'), factDoc('r4-rows-2')]), 'the write whose journal rows cannot be written is refused');
    } finally {
      if (was === undefined) delete process.env[STRICT]; else process.env[STRICT] = was;
      await db.command({ collMod: dirty, validator: {}, validationLevel: 'off' });
      await rawCollection(sp.d, `${S}_facts`).deleteMany({ _id: { $regex: '^r4-rows' } });
    }
    assert.deepEqual((await markersOf({ ended: { $exists: false } })).map(m => m._id), [], 'the marker the door opened for the refused write was left open');
  });

  it('(5) R6: the drift verify runs over an idle space whose last write the change stream\'s own wake applied', async () => {
    const { verifyTripleIndex } = await import('../../server/dist/rdf/triple-index/verify.js');
    const { timeOf } = await import('../../server/dist/rdf/triple-index/cluster-time.js');
    const { clusterTimeNow } = await import('../../server/dist/rdf/triple-index/commit-stream.js');
    const state = () => rawCollection(sp.d, `${S}_rdf_state`).findOne({ _id: 'state' });
    let stood = null;
    for (let attempt = 0; attempt < 6 && stood === null; attempt++) {
      const before = await clusterTimeNow();
      const text = `R6 the wake applies this save ${attempt}`;
      const saved = await sp.d.toolCall(writeKey, 'save_fact', { space: S, fact: text, checkDuplicates: false });
      assert.ok(!saved.isError, `the save was answered: ${saved.text}`);
      const rec = await sp.d.col(`${S}_facts`).findOne({ fact: text });
      // Only the stream's own wake runs: the case asks for no follower run, and waits for the index to hold the fact.
      // An attempt the wake did not apply in time is read below as a state not reached, and the next attempt saves again.
      await holdsWithin(async () => {
        const s = await state();
        return Boolean(s?.appliedTs && timeOf(s.appliedTs) > before
          && (await rawCollection(sp.d, `${S}_rdf_records`).countDocuments({ _id: `fact:${rec._id}` })) === 1);
      }, 4_000, 50, { what: 'the change stream\'s own wake applying the saved fact' });
      const s = await state();
      if (s?.status === 'ready' && typeof rec.pos === 'number' && s.appliedPos < rec.pos) stood = { appliedPos: s.appliedPos, pos: rec.pos };
    }
    assert.ok(stood !== null, 'a save the stream\'s own wake applied left the applied position below the record\'s position (the state this case is about)');
    const run = await verifyTripleIndex(S);
    assert.ok(run.checked.length > 0, `the drift verify took an idle, caught-up index as behind (applied position ${stood.appliedPos}, record position ${stood.pos}) and compared nothing`);
    assert.deepEqual(run.mismatched, [], 'the verify found no drift');
  });
});
