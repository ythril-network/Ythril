/**
 * An idle store is served from its index after a stream restart, a read-only run pays no stream wait per query, and the tick that moves an idle stream is
 * one instance-wide write (Q-961 S15 fix round, review findings F1, F5 and F6; `server/src/rdf/triple-index/commit-stream.ts`, `follow.ts`, `read.ts`).
 *
 * ## The cases
 *
 * 1. **F1: a space idle since before the stream opened.** After a restart of this process's stream (every boot) the feed holds events only from its start, so
 *    the index's applied time stands before what the feed knows. One run of the follower moves the applied time past the feed's start although nothing changed,
 *    and the next verdict says `index` without a replay. The index's applied time reaches the stream's start, and a second verdict needs no run.
 * 2. **F5: no wait per query on an idle store.** A read-only run of star queries over a space nobody writes: the commit stream's tick does not rise per query,
 *    and a query does not wait for the stream (the median of the asks stays below a tenth of a second). The tick is an event the stream delivers and
 *    certifies, and a write of no collection of the space, so the verdict the door holds between queries is not dropped by it.
 * 3. **F6: the tick is one instance-wide collection.** A wait for a time the stream has not passed ticks `TICK_COLLECTION`, never a collection of the space
 *    it waited for: a space deleted or renamed while a verdict waits leaves no orphan `<space>_rdf_state`.
 *
 * The cases fail on the code before the fix: the tick went into the space's own `rdf_state`, which the stream did not deliver (a wait of up to 100 ms per
 * query, and the held verdict dropped by a write to the space's collection).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-idle-store-is-served-from-its-index-and-ticks-one-instance-wide-collection-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { followUntilReady } from './_triple-index-read.mjs';
import { setStarPath, setSparql, untilSnapshotCurrent, answeredByStar, answered, rawCollection } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-s15fix-idle';
const TIMEOUT_MS = 4_000;
let sp;

const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${sp.iri.textual1}> "nobody at all" }`);
const commitStreamModule = () => import('../../server/dist/rdf/triple-index/commit-stream.js');
const clusterTimeModule = () => import('../../server/dist/rdf/triple-index/cluster-time.js');
const verdict = async () => {
  const { formMetaOf } = await import('../../server/dist/rdf/triple-index/follow.js');
  const { indexVerdict } = await import('../../server/dist/rdf/triple-index/read.js');
  return indexVerdict(S, formMetaOf(S), Date.now() + TIMEOUT_MS);
};
const stateRow = () => sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' });

/** The ticks written so far, wherever the code writes them: the space's own `rdf_state` (before the fix round) and the instance-wide collection. */
async function ticksWritten(tickCollection) {
  const own = (await sp.d.col(`${S}_rdf_state`).findOne({ _id: 'tick' }))?.n ?? 0;
  const wide = tickCollection === undefined ? 0 : ((await rawCollection(sp.d, tickCollection).findOne({ _id: 'tick' }))?.n ?? 0);
  return own + wide;
}

describe('an idle store is served from its index, and the tick is one instance-wide write', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-s15fix-idle', S);
    setStarPath(sp.d, 'on');
    setSparql(sp.d, { timeoutMs: TIMEOUT_MS });
  });
  after(async () => { await sp?.d.close(); });

  it('(1) after a stream restart the index of a space nobody writes is served by one run that moves its applied time, then by no run at all (F1)', async () => {
    await followUntilReady(sp.d, S);
    const { restartCommitStream, commitStream } = await commitStreamModule();
    const { timeOf } = await clusterTimeModule();
    await restartCommitStream();
    const stream = await commitStream();
    const before = timeOf((await stateRow()).appliedTs);
    assert.ok(before < stream.startedAt, 'the index stands before the new stream\'s start (the premise of every boot)');
    let first = await verdict();
    for (let i = 0; i < 3 && first.read !== 'index'; i++) first = await verdict();
    assert.equal(first.read, 'index', `the verdict says index within three asks of a restarted stream over an idle space: ${JSON.stringify(first)}`);
    const after = timeOf((await stateRow()).appliedTs);
    assert.ok(after >= stream.startedAt - 1n, `the follower moved the applied time past the feed's start although nothing changed (${before} -> ${after}, stream start ${stream.startedAt})`);
    const writesBefore = (await stateRow()).writes;
    const second = await verdict();
    assert.equal(second.read, 'index', `the next verdict says index: ${JSON.stringify(second)}`);
    assert.equal((await stateRow()).writes, writesBefore, 'the second verdict asked the follower for no apply');
  });

  it('(2) a read-only run of 40 star queries over an idle space: no tick per query and no wait for the stream (F5)', async () => {
    await followUntilReady(sp.d, S);
    await untilSnapshotCurrent(sp.d, S, ask);
    const { TICK_COLLECTION } = await commitStreamModule();
    // Warm: one query after the last write settles the stream's reading of it.
    for (let i = 0; i < 3; i++) await answered(sp.d, sp.readKey, S, `SELECT ?s WHERE { ?s <${sp.iri.textual1}> "nobody at all" }`);
    const ticksBefore = await ticksWritten(TICK_COLLECTION);
    const times = [];
    let star = 0;
    for (let i = 0; i < 40; i++) {
      const started = performance.now();
      const r = await answered(sp.d, sp.readKey, S, `SELECT ?s WHERE { ?s <${sp.iri.textual1}> "nobody at all ${i}" }`);
      times.push(performance.now() - started);
      if (answeredByStar(r)) star++;
    }
    const ticks = (await ticksWritten(TICK_COLLECTION)) - ticksBefore;
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)];
    console.log(`# S15 fix F5: 40 read-only star queries on an idle space: ${ticks} ticks, median ${median.toFixed(1)} ms, p90 ${times[36].toFixed(1)} ms, ${star} answered by the star path`);
    assert.ok(ticks <= 2, `a read-only run ticked ${ticks} times in 40 queries: each query waited for the stream`);
    assert.ok(median < 100, `a star query on an idle store took ${median.toFixed(1)} ms at the median`);
    assert.equal(star, 40, 'the star path answered every query');
  });

  it('(3) a wait for the stream ticks one instance-wide collection and creates no collection of the space it waited for (F6)', async () => {
    const { commitStream, clusterTimeNow, TICK_COLLECTION } = await commitStreamModule();
    assert.equal(typeof TICK_COLLECTION, 'string', 'the commit stream names the one collection it ticks');
    const ghost = 'q961-s15fix-ghost';
    const stream = await commitStream();
    // A write after the stream's position, so the wait has a time to wait for: a write of no collection the stream reads.
    await rawCollection(sp.d, 'q961_s15fix_marker').updateOne({ _id: 'w' }, { $inc: { n: 1 } }, { upsert: true });
    const at = await clusterTimeNow();
    assert.equal(await stream.untilCertified(at, Date.now() + 5_000, ghost), true, 'the stream read past the time');
    const db = sp.d.door.mongo.getDb();
    assert.deepEqual(await db.listCollections({ name: `${ghost}_rdf_state` }).toArray(), [], 'no collection of the space waited for was created');
    assert.ok(await rawCollection(sp.d, TICK_COLLECTION).findOne({ _id: 'tick' }), 'the tick is in the instance-wide collection');
  });
});
