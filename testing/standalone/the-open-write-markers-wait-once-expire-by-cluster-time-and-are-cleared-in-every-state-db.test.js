/**
 * The open-write markers a write request leaves: a run waits for the writers in flight once and polls with backoff, a marker is judged by the store's cluster time
 * and not by two hosts' wall clocks, a marker is cleared whatever state the space's index is in, and the stale mark checks the build (Q-961 S15 fix round 3, second
 * barrier review F4, F5, F6 and the clock-skew item; `server/src/rdf/triple-index/open-writes.ts`, `follow.ts`, `stale-mark.ts`).
 *
 * ## The rule (ticket Q-961)
 *
 * A write committed and not yet acknowledged is seen whole or not at all, and a marker is what says it is not yet whole. A marker that is judged dead too early
 * lets an answer show a write in part; one that is never cleared leaks a row per write; a wait that polls every 5 ms for up to twenty writers holds a lease it does
 * not renew.
 *
 * ## The cases (each fails on 0ae31e954)
 *
 * 1. **F4.** Eight writers one after the other, each in flight 300 ms; one run for "now" starts while the first is in flight. It waits for the writers it must
 *    wait for once and returns: not through all eight (2.4 s on 0ae31e954), and with a few reads of the markers, not one every 5 ms (a hundred and more).
 * 2. **F5.** A space whose index state row is gone (no index) and whose write left a marker: one follower run for it clears the marker once it is older than the
 *    abandonment bound (the run returned at the missing state before it read any marker).
 * 3. **Clock skew.** A live marker (written at the store's cluster time just now) whose writer's wall clock stands far in the past is a live marker: the follower's
 *    end time is cut below it, and it is not removed. Two hosts' clocks are never compared.
 * 4. **F6.** The stale mark of a run names the build the run read: another build, swapped in meanwhile, is left as it is; the build the run read is marked.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-open-write-markers-wait-once-expire-by-cluster-time-and-are-cleared-in-every-state-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { followUntilReady, readsOn } from './_triple-index-read.mjs';
import { rawCollection } from './_star-path.mjs';
import { elapse } from '../_shared/sleep.mjs';
import { inOwnRequest } from './_own-request.mjs';

const skip = await mongoSkipReason();
const S = 'q961-r3-markers';
let sp;

const factDoc = (id) => ({ _id: id, spaceId: S, seq: 1, fact: `R3 ${id}`, tags: [], entityIds: [], createdAt: '2026-03-04T05:06:07.000Z', updatedAt: '2026-03-04T05:06:07.000Z',
  author: { instanceId: 'tix-author', instanceLabel: 'Tix' } });

/** A promise and its resolver. */
function gate() {
  let open;
  const shut = new Promise((resolve) => { open = resolve; });
  return { shut, open };
}

/** A write of two facts of `space` that stays in flight `holdMs` after its first row (a stamped write of two rows: it holds an open-write marker). */
async function heldWrite(d, space, prefix, holdMs, started = () => undefined) {
  const stream = await import('../../server/dist/sync/record-position-stream.js');
  const ids = [`${prefix}-a`, `${prefix}-b`];
  const facts = rawCollection(d, d.spaceCollection(space, 'facts'));
  await inOwnRequest(() => stream.withLandingStamp(space, ids.map(() => stream.localRow(1)), async (patches) => {
    await facts.insertOne({ ...factDoc(ids[0]), spaceId: space, ...patches[0] });
    started();
    await elapse(holdMs, 'simulated latency: the write stays in flight this long');
    await facts.insertOne({ ...factDoc(ids[1]), spaceId: space, ...patches[1] });
  }, 'q961.r3'));
}

const markerIds = (d, space) => d.col(`${space}_rdf_state`).find({ _id: { $regex: '^open:' } }, { projection: { _id: 1 } }).toArray().then(rows => rows.map(r => r._id));

describe('the open-write markers wait once, expire by cluster time and are cleared in every state', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-r3-markers', S, { monitorCommands: true });
  });
  after(async () => {
    (await import('../../server/dist/db/write-bound.js')).setWriteBoundForTest(null);
    await sp?.d.close();
  });
  beforeEach(async () => { await followUntilReady(sp.d, S); });

  it('(1) F4: eight writers in a row, one run for now waits for the writers in flight once, with a few reads of the markers', async () => {
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    const first = gate();
    const chain = (async () => { for (let i = 0; i < 8; i++) await heldWrite(sp.d, S, `r3-chain-${i}`, 300, i === 0 ? first.open : undefined); })();
    await first.shut;
    let ms = 0;
    const commands = await sp.d.door.commandsDuring(async () => {
      const t0 = Date.now();
      await followTripleIndexNow(S);
      ms = Date.now() - t0;
    });
    await chain;
    const reads = readsOn(commands, `${S}_rdf_state`).length;
    console.log(`# S15 fix r3 F4: the run took ${ms} ms and read the space's state collection ${reads} times`);
    assert.ok(ms < 1_200, `the run waited through the whole chain of writers (${ms} ms; one wait is a few hundred)`);
    assert.ok(reads < 60, `the run polled the markers ${reads} times (a backoff reads a few dozen)`);
  });

  it('(3) clock skew: a live marker whose writer\'s wall clock stands far in the past is not taken as abandoned', async () => {
    const { timeWithNoWriteOpen } = await import('../../server/dist/rdf/triple-index/open-writes.js');
    const { clusterTimeNow } = await import('../../server/dist/rdf/triple-index/commit-stream.js');
    const { timeOf } = await import('../../server/dist/rdf/triple-index/cluster-time.js');
    const markers = sp.d.col(`${S}_rdf_state`);
    await markers.updateOne({ _id: 'open:r3-skew' }, [{ $set: { ts: '$$CLUSTER_TIME', at: 1 } }], { upsert: true });
    try {
      const ts = timeOf((await markers.findOne({ _id: 'open:r3-skew' })).ts);
      const upTo = await clusterTimeNow();
      const applied = timeOf((await sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' })).appliedTs);
      assert.ok(applied < ts && ts <= upTo, 'the marker was written after the index\'s applied time and before now');
      const cut = await timeWithNoWriteOpen(S, upTo, applied);
      assert.ok(cut.at < ts, `the end time ${cut.at} stands at or past the live marker's time ${ts}: it was taken as abandoned by a wall clock`);
      assert.ok(await markers.findOne({ _id: 'open:r3-skew' }), 'the live marker was not removed');
    } finally {
      await markers.deleteOne({ _id: 'open:r3-skew' });
    }
  });

  it('(4) F6: the stale mark names the build it was decided on; another build is left alone', async () => {
    const { markTripleIndexStale } = await import('../../server/dist/rdf/triple-index/stale-mark.js');
    const states = sp.d.col(`${S}_rdf_state`);
    const was = await states.findOne({ _id: 'state' });
    assert.equal(typeof was.buildId, 'string', 'the index has a build');
    try {
      await markTripleIndexStale(S, 'another-build');
      assert.equal((await states.findOne({ _id: 'state' })).status, was.status, 'a stale mark for another build changed the state');
      await markTripleIndexStale(S, was.buildId);
      assert.equal((await states.findOne({ _id: 'state' })).status, 'stale', 'the stale mark for the build the run read marks it (control)');
    } finally {
      await states.replaceOne({ _id: 'state' }, was);
    }
  });

  // The last case: it removes the index state, and the next case's beforeEach would rebuild it.
  it('(2) F5: a space with no index state keeps no marker of an old write: one follower run clears it', async () => {
    const { setWriteBoundForTest } = await import('../../server/dist/db/write-bound.js');
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    await sp.d.col(`${S}_rdf_state`).deleteOne({ _id: 'state' });
    await heldWrite(sp.d, S, 'r3-noindex', 10);
    assert.equal((await markerIds(sp.d, S)).length, 1, 'the write left one marker');
    setWriteBoundForTest({ writeTimeoutMs: 1_000, holdDeadlineMs: 1_000 });
    await elapse(3_300, 'ttl elapses: the marker must be older than twice the write bound');
    // The store's cluster time moves with its writes: the tick is one (an idle store's time stands at its last entry).
    await sp.d.col('ythril_commit_ticks').updateOne({ _id: 'tick' }, { $inc: { n: 1 } }, { upsert: true });
    await followTripleIndexNow(S);
    assert.deepEqual(await markerIds(sp.d, S), [], 'the marker of an old write was cleared by a run over a space with no index');
  });
});
