/**
 * A marker aged out as abandoned, and a change stream that is opened again, are counted and said (Q-961 S15 fix round 6b, finding B3;
 * `server/src/rdf/triple-index/open-writes.ts`, `commit-stream.ts`, `metrics/rdf-index-metrics.ts`).
 *
 * ## The rule
 *
 * An operator can see that a write of a space held its index back and was given up on, and that the process's change stream keeps dying. Before this a marker taken
 * as abandoned was deleted with no word and a flapping stream logged one line a window with no count to read a rate from.
 *
 * ## The cases
 *
 * 1. **An abandoned marker is counted and said.** A request that is still open past the renewal cap and the abandonment bound loses its marker to the follower's
 *    cut; `ythril_rdf_index_markers_total{outcome="abandoned"}` rises by one and one line names the space. A marker that its request ended (control, in the same
 *    case) is removed without raising it, and a second removal in the window says nothing again.
 * 2. **A restarted stream is counted.** A stream that stopped and is opened again by the next barrier raises `ythril_rdf_index_stream_restarts_total` by one; the
 *    first open of a process, and the specs' own `restartCommitStream`, do not.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-abandoned-marker-and-a-restarted-change-stream-are-counted-and-said-db.test.js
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

const skip = await mongoSkipReason();
const A = 'q961-r6b-count';
let d;

const markers = () => rawCollection(d, `${A}_rdf_state`);
const openMarkers = () => markers().find({ _id: { $regex: '^open:' } }).toArray();
/** The value of a counter series, 0 when the series is not there yet; a counter the build does not declare fails the case by name. */
const counted = async (name, labels) => ((await metricSeries(name, { labels, absent: 'null' }))?.[0]?.value ?? 0);

describe('an abandoned marker and a restarted change stream are counted and said', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'q961-r6b-count', spaces: [{ id: A, meta: rdfMeta(A) }] });
    await followUntilReady(d, A);
  });
  after(async () => {
    (await import('../../server/dist/db/write-bound.js')).setWriteBoundForTest(null);
    (await import('../../server/dist/rdf/triple-index/open-writes.js')).setRenewalCapForTest(null);
    await d?.close();
  });
  beforeEach(async () => { await markers().deleteMany({ _id: { $regex: '^open:' } }); });

  it('(1) a marker removed as abandoned raises the counter and is said once; an ended one does not', async () => {
    const { setWriteBoundForTest } = await import('../../server/dist/db/write-bound.js');
    const { timeWithNoWriteOpen, setRenewalCapForTest } = await import('../../server/dist/rdf/triple-index/open-writes.js');
    const { withWriteRequest, joinWriteRequest } = await import('../../server/dist/rdf/triple-index/write-request.js');
    const { clusterTimeNow } = await import('../../server/dist/rdf/triple-index/commit-stream.js');
    const { timeOf } = await import('../../server/dist/rdf/triple-index/cluster-time.js');
    const series = { name: 'ythril_rdf_index_markers_total', labels: { outcome: 'abandoned' } };
    setWriteBoundForTest({ writeTimeoutMs: 1_000, holdDeadlineMs: 1_000 });
    setRenewalCapForTest(1_000);
    try {
      // The control: a request that ends removes its marker through the follower's floor, and that is no abandonment.
      await withWriteRequest(async () => { await joinWriteRequest(A); });
      const ended = await openMarkers();
      assert.equal(ended.length, 1, 'the control request wrote a marker');
      const was = await counted(series.name, series.labels);
      await d.col('ythril_commit_ticks').updateOne({ _id: 'tick' }, { $inc: { n: 1 } }, { upsert: true });
      const applied = () => markers().findOne({ _id: 'state' }).then(row => timeOf(row.appliedTs));
      await timeWithNoWriteOpen(A, await clusterTimeNow(), await clusterTimeNow());
      assert.equal(await counted(series.name, series.labels), was, 'a marker its request ended was counted as abandoned');

      const lines = await logLinesDuring(async () => {
        await withWriteRequest(async () => {
          await joinWriteRequest(A);
          await elapse(6_500, 'ttl elapses: the request stays open far past the renewal cap and the abandonment bound');
          await d.col('ythril_commit_ticks').updateOne({ _id: 'tick' }, { $inc: { n: 1 } }, { upsert: true });
          await timeWithNoWriteOpen(A, await clusterTimeNow(), await applied());
          assert.deepEqual((await openMarkers()).filter(m => m.ended === undefined).map(m => m._id), [], 'the marker of the request that never answered was removed');
        });
      });
      assert.equal(await counted(series.name, series.labels), was + 1, 'one abandoned marker, counted once');
      const said = lines.lines.filter(l => l.includes(`'${A}'`) && /abandoned/i.test(l));
      assert.equal(said.length, 1, `one line says the space's marker was given up on: ${JSON.stringify(lines.lines)}`);
    } finally {
      setWriteBoundForTest(null);
      setRenewalCapForTest(null);
    }
  });

  it('(2) a stream that stopped and is opened again is counted as a restart; a first open and the specs\' restart are not', async () => {
    const { commitStream, restartCommitStream } = await import('../../server/dist/rdf/triple-index/commit-stream.js');
    const name = 'ythril_rdf_index_stream_restarts_total';
    const stream = await commitStream();
    assert.ok(stream !== null, 'the process has a stream');
    const was = await counted(name, {});
    await restartCommitStream();
    assert.equal(await counted(name, {}), was, 'the specs\' own restart was counted');
    const second = await commitStream();
    await second.stop();
    assert.equal(second.live, false, 'the stream stopped');
    const third = await commitStream();
    assert.notEqual(third, second, 'a stream that stopped is replaced');
    assert.equal(await counted(name, {}), was + 1, 'the replacement of a stream that stopped is one restart');
    assert.equal(await counted(name, {}), (await metricSeries(name, { absent: 'fails' }))[0].value, 'the counter has one series');
  });
});
