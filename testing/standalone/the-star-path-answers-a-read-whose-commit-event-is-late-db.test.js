/**
 * The star path answers a read whose write's commit event is late, by waiting a bounded time for it (Q-961, slice S13i, change 3;
 * `server/src/rdf/star/engine.ts` `starReadiness`, `server/src/rdf/star/overlay.ts` `reached`).
 *
 * ## The rules
 *
 * The index barrier gives a read the counter W of the last commit; the overlay serves only counters its events reached. When the commit
 * landed and its event has not (`ahead`), the read waits up to `STAR_AHEAD_WAIT_MS` (250 ms), or until the query's deadline if that comes
 * first, for the overlay to reach W, and answers at W; past the wait it falls back as before (`ahead`). Either way its answer holds the
 * write (the owner's rule: every acknowledged write is in every answer).
 *
 * 1. **A short delay.** An event 60 ms after the read began to wait for it (the event is held until the read waits, `untilWaitingOnAhead`; timed from the
 *    commit it was announced before the read reached the overlay, as the verdict now waits for the commit stream first): the star path answers (its `star` phase), the answer holds the write, no `ahead` fallback is
 *    counted and one wait is counted `served`.
 * 2. **A long delay.** An event 1 s late (past the wait, inside the 2 s after which the overlay is closed as silent): the existing engine
 *    answers, the answer holds the write, one `ahead` fallback and one `timeout` wait are counted; after the event the star path answers.
 * 3. **The deadline bounds the wait.** With `sparql.timeoutMs` 1 000 and the barrier read held until about 150 ms of it are left, an event
 *    2.5 s late: the wait ends by the deadline (its observed time under 200 ms, not the wait's 250) and is counted `timeout`.
 *
 * ## Seen red
 *
 * On 7007b6bb2 rule 1 fails at `an event 60 ms late: the star path answers` (every `ahead` read fell back); rules 2 and 3 fail at their
 * first read of `ythril_sparql_star_ahead_waits_total` (no such series).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-a-read-whose-commit-event-is-late-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, RDFS_LABEL } from './_star-evaluator.mjs';
import { elapse } from '../_shared/sleep.mjs';
import { DB_BOUNDS } from '../_shared/db-bounds.mjs';
import { setStarPath, setSparql, answeredByStar, untilSnapshotCurrent, answered, rowsOf, metricsText, sampleOf, commitWithLateEvent, holdBarrier, untilWaitingOnAhead } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-late-event';
let sp;

const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`);
/**
 * The precondition of every case: the process's commit stream has passed a time read now. The cases are about a late EVENT of a commit, not about the stream's
 * own pace, so a stream that is slow beside other files' writes (the barrier's wait for it, `index:lagging`) fails here, saying so, instead of as a fallback
 * the case counts as its own (Q-961 rule C: a spec not about the barrier does not depend on it).
 */
async function streamIsCurrent() {
  const { commitStream, clusterTimeNow } = await import('../../server/dist/rdf/triple-index/commit-stream.js');
  const stream = await commitStream();
  assert.ok(stream !== null && await stream.untilCertified(await clusterTimeNow(), Date.now() + DB_BOUNDS.certified), 'precondition: the commit stream has passed a time read now');
}
const labelled = (text) => `SELECT ?s WHERE { ?s <${RDFS_LABEL}> ${JSON.stringify(text)} }`;
/** The counters the rules read, from the text `/metrics` sends. */
async function counts() {
  const text = await metricsText();
  return {
    ahead: sampleOf(text, 'ythril_sparql_star_fallbacks_total', { reason: 'ahead' }) ?? 0,
    served: sampleOf(text, 'ythril_sparql_star_ahead_waits_total', { outcome: 'served' }),
    timeout: sampleOf(text, 'ythril_sparql_star_ahead_waits_total', { outcome: 'timeout' }),
    waitSum: sampleOf(text, 'ythril_sparql_star_ahead_wait_seconds_sum'),
    waitCount: sampleOf(text, 'ythril_sparql_star_ahead_wait_seconds_count'),
  };
}
const sentDelta = (now, was, key) => {
  assert.notEqual(now[key], null, `/metrics sends the ${key} series of the ahead wait`);
  return now[key] - (was[key] ?? 0);
};
/** The subject addresses a label query answered. */
const subjectsOf = (r) => rowsOf(r).map(row => row[0].replace(/^uri:/, '')).sort();

describe('the star path answers a read whose commit event is late', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-late-event', S);
    setStarPath(sp.d, 'on');
  });
  after(async () => { await sp?.d.close(); });

  it('an event 60 ms late: the star path waits for it and answers with the write, no ahead fallback', async () => {
    await untilSnapshotCurrent(sp.d, S, ask);
    await streamIsCurrent();
    const was = await counts();
    // The event is held until the read waits for it, and sent 60 ms after the wait began: the verdict's wait for the commit stream (a tick after 20 ms,
    // the stream's getMore up to 100 ms) comes before the wait for the event, so an event 60 ms after the commit was announced before the read reached
    // the overlay, the read never waited, and no wait was counted (`/metrics sends the served series of the ahead wait`).
    const late = await commitWithLateEvent(sp, S, 0, { held: true });
    const asking = answered(sp.d, sp.readKey, S, labelled(late.text));
    asking.catch(() => undefined);
    await untilWaitingOnAhead(S);
    const [r] = await Promise.all([asking, elapse(60, 'simulated latency: the commit\'s event is announced this long after the read began to wait for it').then(() => late.announce())]);
    await late.announced;
    assert.equal(answeredByStar(r), true, 'an event 60 ms late: the star path answers');
    assert.deepEqual(subjectsOf(r), [...late.subjects].sort(), 'the answer holds the write');
    const now = await counts();
    assert.equal(now.ahead - was.ahead, 0, 'no ahead fallback');
    assert.equal(sentDelta(now, was, 'served'), 1, 'one wait, served');
  });

  it('an event 1 s late: the read falls back after the wait, still with the write; the star path answers after the event', async () => {
    await untilSnapshotCurrent(sp.d, S, ask);
    await streamIsCurrent();
    const was = await counts();
    const late = await commitWithLateEvent(sp, S, 1_000);
    const r = await answered(sp.d, sp.readKey, S, labelled(late.text));
    const now = await counts();
    assert.equal(answeredByStar(r), false, 'the existing engine answers past the wait');
    assert.deepEqual(subjectsOf(r), [...late.subjects].sort(), 'the fallback\'s answer holds the write');
    assert.equal(now.ahead - was.ahead, 1, 'one ahead fallback');
    assert.equal(sentDelta(now, was, 'timeout'), 1, 'one wait, timed out');
    await late.announced;
    const after_ = await answered(sp.d, sp.readKey, S, labelled(late.text));
    assert.equal(answeredByStar(after_), true, 'after the event the star path answers');
    assert.deepEqual(subjectsOf(after_), [...late.subjects].sort());
  });

  it('the query\'s deadline bounds the wait when it comes first', async () => {
    await untilSnapshotCurrent(sp.d, S, ask);
    await streamIsCurrent();
    const was = await counts();
    // The least timeout the config takes; the barrier is held until about 150 ms of it are left, so the deadline comes before the wait's
    // 250 ms.
    setSparql(sp.d, { timeoutMs: 1_000 }); // literal-bound: the query's own deadline is the thing under test: the wait ends by it, and a factor would move the assertion's 150 ms
    const late = await commitWithLateEvent(sp, S, 2_500);
    const barrier = await holdBarrier(S);
    let pending;
    try {
      pending = sp.d.sparqlPost(sp.readKey, S, labelled(late.text));
      await barrier.reached;
      await elapse(850, 'simulated latency: the barrier read takes most of the query\'s time, as on a busy store');
    } finally { barrier.stop(); }
    try {
      await pending;
    } finally { setSparql(sp.d, { timeoutMs: undefined }); }
    const now = await counts();
    assert.equal(sentDelta(now, was, 'timeout'), 1, 'one wait, timed out');
    assert.equal(sentDelta(now, was, 'waitCount'), 1, 'one wait observed');
    const waited = sentDelta(now, was, 'waitSum');
    assert.ok(waited < 0.2, `the wait ended by the deadline, before its own 250 ms: ${waited} s`);
    await late.announced;
  });
});
