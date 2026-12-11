/**
 * A request that never answers does not hold its space's index back for ever, and a request ends all its markers at once (Q-961 S15 fix round 6, findings A2 and
 * A3; `server/src/rdf/triple-index/open-writes.ts`, `write-request.ts`).
 *
 * ## The rule (ticket Q-961)
 *
 * Every acknowledged write is in every answer; a write not yet acknowledged is in an answer whole or not at all, per write request. A request is the handler's, so a
 * handler that never reaches `res.end` holds its marker open; the process renews that marker while the request runs, so a live request is never taken for a dead one.
 *
 * ## The cases
 *
 * 1. **A2: a marker is renewed only up to an age cap.** A request that is still open long past the cap (set to one second) stops being renewed, and a follower run takes
 *    its marker as abandoned and removes it, so the space's index goes on (before: the heartbeat renewed it as long as the process lived, and the index of the space
 *    stood still until a restart). A request inside the cap keeps its marker (control, in the same case: the marker is there before the cap).
 * 2. **A3: a request ends its markers together.** A request that wrote a marker in each of three spaces ends all of them in the time of one end, not the sum (each end
 *    is bounded by up to the write bound; one after another a request that wrote to several spaces answered after the sum of their waits).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-hung-requests-marker-ages-out-and-a-requests-markers-end-together-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta } from './_sparql-doors.mjs';
import { followUntilReady } from './_triple-index-read.mjs';
import { rawCollection } from './_star-path.mjs';
import { elapse } from '../_shared/sleep.mjs';

const skip = await mongoSkipReason();
const SPACES = ['q961-r6-age-a', 'q961-r6-age-b', 'q961-r6-age-c'];
const [A] = SPACES;
/** The pause each marker end is given in case 2: three ends one after another take three times it, together one. */
const END_DELAY_MS = 600;
let d;
/** The renewal cap of a marker (the change of fix round 6 adds the setter; before it the call is none, and case 1 fails on the marker that is kept). */
const capTo = async (ms) => (await import('../../server/dist/rdf/triple-index/open-writes.js')).setRenewalCapForTest?.(ms);

const markers = (space) => rawCollection(d, `${space}_rdf_state`);
const openMarkers = (space) => markers(space).find({ _id: { $regex: '^open:' } }).toArray();

describe('a hung request\'s marker ages out, and a request ends its markers together', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'q961-r6-age', spaces: SPACES.map(id => ({ id, meta: rdfMeta(id) })) });
    for (const space of SPACES) await followUntilReady(d, space);
  });
  after(async () => {
    (await import('../../server/dist/db/write-bound.js')).setWriteBoundForTest(null);
    await capTo(null);
    await d?.close();
  });

  beforeEach(async () => { for (const space of SPACES) await markers(space).deleteMany({ _id: { $regex: '^open:' } }); });

  it('(1) A2: a marker that is not renewed past the cap is taken as abandoned and removed while its request is still open', async () => {
    const { setWriteBoundForTest } = await import('../../server/dist/db/write-bound.js');
    const { timeWithNoWriteOpen } = await import('../../server/dist/rdf/triple-index/open-writes.js');
    const { withWriteRequest, joinWriteRequest } = await import('../../server/dist/rdf/triple-index/write-request.js');
    const { clusterTimeNow } = await import('../../server/dist/rdf/triple-index/commit-stream.js');
    const { timeOf } = await import('../../server/dist/rdf/triple-index/cluster-time.js');
    setWriteBoundForTest({ writeTimeoutMs: 1_000, holdDeadlineMs: 1_000 });
    await capTo(1_000);
    try {
      await withWriteRequest(async () => {
        await joinWriteRequest(A);
        assert.equal((await openMarkers(A)).length, 1, 'the request wrote its marker');
        // Past the cap (one second) and past the abandonment bound after the last renewal (two seconds, whole seconds of the store's time): the heartbeat no longer renews it.
        await elapse(6_500, 'ttl elapses: the request stays open far past the renewal cap and the abandonment bound');
        await d.col('ythril_commit_ticks').updateOne({ _id: 'tick' }, { $inc: { n: 1 } }, { upsert: true });
        const upTo = await clusterTimeNow();
        const applied = timeOf((await markers(A).findOne({ _id: 'state' })).appliedTs);
        await timeWithNoWriteOpen(A, upTo, applied);
        assert.deepEqual((await openMarkers(A)).map(m => m._id), [], 'the marker of the request that never answered was removed as abandoned');
      });
    } finally {
      setWriteBoundForTest(null);
      await capTo(null);
    }
  });

  it('(2) A3: a request that wrote a marker in three spaces ends them in the time of one end', async () => {
    const { withWriteRequest, joinWriteRequest } = await import('../../server/dist/rdf/triple-index/write-request.js');
    const { Collection } = await import('mongodb');
    const updateOne = Collection.prototype.updateOne;
    // A store whose answer to the end of a marker is late: the write is made, and its answer comes END_DELAY_MS later.
    Collection.prototype.updateOne = async function updateOnePaused(filter, update, ...rest) {
      const done = await updateOne.call(this, filter, update, ...rest);
      if (SPACES.some(s => this.collectionName === `${s}_rdf_state`) && JSON.stringify(update).includes('"ended"')) await elapse(END_DELAY_MS, 'simulated latency: the end of a marker is answered this late');
      return done;
    };
    let ended;
    try {
      await withWriteRequest(async () => {
        for (const space of SPACES) await joinWriteRequest(space);
        for (const space of SPACES) assert.equal((await openMarkers(space)).length, 1, `${space} holds the request's marker`);
        ended = Date.now();
      });
      ended = Date.now() - ended;
    } finally { Collection.prototype.updateOne = updateOne; }
    for (const space of SPACES) assert.equal((await openMarkers(space)).filter(m => m.ended === undefined).length, 0, `${space}: the marker was ended`);
    assert.ok(ended < 2 * END_DELAY_MS, `the request ended its three markers in ${ended} ms: one after another they take ${3 * END_DELAY_MS} ms, together about ${END_DELAY_MS} ms`);
  });
});
