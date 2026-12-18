/**
 * A running request whose marker a follower swept is counted, said once, and refused its next write (Q-961 S15 fix round 7, finding U2;
 * `server/src/rdf/triple-index/open-writes.ts` `renewRunningMarkers`, `write-request.ts`).
 *
 * ## The rule (ticket Q-961)
 *
 * Every acknowledged write is in every answer; a write not yet acknowledged is in an answer whole or not at all, per write request. A request's marker is what holds
 * the index back from the request's rows until it ended. A request whose renewals were late for longer than the abandonment bound (an event-loop stall, a store
 * outage; about 68 s with the defaults) loses its marker to a follower, and what it writes after that is unmarked: a query could see part of it.
 *
 * ## The cases
 *
 * 1. **A swept running marker is counted, said once, and the request's next write is refused.** The bound is shrunk with the test hook and the renewal is held past
 *    it; a follower run removes the marker as abandoned while the request still runs. When the held renewal runs it matches nothing:
 *    `ythril_rdf_index_markers_total{outcome="swept-live"}` rises by one, one line names the space, and a second write of the same request in that space (through the
 *    stamp's join and through the database door's) is refused with a retryable error (`503`, `code: 'write_request_marker_lost'`). The marker is not written again.
 *    Control, in the same case: a request whose renewal is not held keeps its marker, writes again, and raises nothing.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-running-requests-swept-marker-is-counted-and-refuses-its-next-write-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta } from './_sparql-doors.mjs';
import { followUntilReady } from './_triple-index-read.mjs';
import { rawCollection } from './_star-path.mjs';
import { metricSeries } from './_metric-series.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { elapse } from '../_shared/sleep.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const A = 'q961-r7-swept';
let d;

const markers = () => rawCollection(d, `${A}_rdf_state`);
const openMarkers = () => markers().find({ _id: { $regex: '^open:' } }).toArray();
/** The value of a counter series, 0 when the series is not there yet. */
const counted = async (name, labels) => ((await metricSeries(name, { labels, absent: 'null' }))?.[0]?.value ?? 0);

describe('a running request whose marker was swept is counted and refused its next write', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'q961-r7-swept', spaces: [{ id: A, meta: rdfMeta(A) }] });
    await followUntilReady(d, A);
  });
  after(async () => {
    (await import('../../server/dist/db/write-bound.js')).setWriteBoundForTest(null);
    await d?.close();
  });
  beforeEach(async () => { await markers().deleteMany({ _id: { $regex: '^open:' } }); });

  it('(1) a marker swept while its request runs raises swept-live once, is said once, and the next write of the request is refused', async () => {
    const { setWriteBoundForTest } = await import('../../server/dist/db/write-bound.js');
    const { timeWithNoWriteOpen } = await import('../../server/dist/rdf/triple-index/open-writes.js');
    const { withWriteRequest, joinWriteRequest, joinForWrite } = await import('../../server/dist/rdf/triple-index/write-request.js');
    const { clusterTimeNow } = await import('../../server/dist/rdf/triple-index/commit-stream.js');
    const { timeOf } = await import('../../server/dist/rdf/triple-index/cluster-time.js');
    const { Collection } = await import('mongodb');
    const series = { name: 'ythril_rdf_index_markers_total', labels: { outcome: 'swept-live' } };
    const updateMany = Collection.prototype.updateMany;
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    let stall = false;
    // The renewal is the heartbeat's updateMany on the space's rdf_state: while `stall` is set it waits for `held`, as a renewal does behind an event-loop stall or a store outage.
    Collection.prototype.updateMany = async function updateManyHeld(filter, update, ...rest) {
      if (stall && this.collectionName === `${A}_rdf_state` && JSON.stringify(update).includes('"renewed"')) await held;
      return updateMany.call(this, filter, update, ...rest);
    };
    setWriteBoundForTest({ writeTimeoutMs: 1_000, holdDeadlineMs: 1_000 });
    try {
      const was = await counted(series.name, series.labels);
      // The control: a request whose renewal is not held keeps its marker and writes again.
      await withWriteRequest(async () => {
        await joinWriteRequest(A);
        await joinWriteRequest(A);
        assert.equal((await openMarkers()).filter(m => m.ended === undefined).length, 1, 'the control request holds one marker');
      });
      assert.equal(await counted(series.name, series.labels), was, 'a request whose marker was not swept was counted as swept');

      stall = true;
      const lines = await logLinesDuring(async () => {
        await withWriteRequest(async () => {
          await joinWriteRequest(A);
          const [mine] = await openMarkers();
          // Past the abandonment bound of two seconds, by the store's own time, with no renewal: the follower's cut takes the marker as abandoned.
          await elapse(3_500, 'ttl elapses: the request stays open past the abandonment bound with its renewal held');
          await d.col('ythril_commit_ticks').updateOne({ _id: 'tick' }, { $inc: { n: 1 } }, { upsert: true });
          const applied = timeOf((await markers().findOne({ _id: 'state' })).appliedTs);
          await timeWithNoWriteOpen(A, await clusterTimeNow(), applied);
          assert.deepEqual((await openMarkers()).filter(m => m._id === mine._id), [], 'a follower run removed the running request\'s marker');
          stall = false;
          release();
          await waitFor(async () => (await counted(series.name, series.labels)) === was + 1, 10_000, 100, undefined, { what: 'ythril_rdf_index_markers_total{outcome="swept-live"} to rise by one' });
          await assert.rejects(joinWriteRequest(A), (err) => err.code === 'write_request_marker_lost' && err.status === 503, 'the stamp\'s join refused the next write of the request');
          await assert.rejects(joinForWrite(A, 'updateOne'), (err) => err.code === 'write_request_marker_lost', 'the database door refused the next write of the request');
          assert.deepEqual((await openMarkers()).filter(m => m._id === mine._id), [], 'the swept marker was not written again');
        });
      });
      assert.equal(await counted(series.name, series.labels), was + 1, 'one swept marker, counted once');
      const said = lines.lines.filter(l => l.includes(`'${A}'`) && /removed while/i.test(l));
      assert.equal(said.length, 1, `one line says the request's marker was removed while it ran: ${JSON.stringify(lines.lines)}`);
    } finally {
      stall = false;
      release();
      Collection.prototype.updateMany = updateMany;
      setWriteBoundForTest(null);
    }
  });
});
