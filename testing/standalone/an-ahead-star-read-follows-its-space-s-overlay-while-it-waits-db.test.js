/**
 * A star read that waits for its overlay's event follows the space's overlay while it waits, is timed as its own phase, and ends with its
 * caller (Q-961, slice S13i fix, findings 1 and 2 and the signal suspicion of the S13i review; `server/src/rdf/star/engine.ts`
 * `starReadiness`, `server/src/rdf/star/limits.ts` `SnapshotCache`, `server/src/rdf/star/overlay.ts` `reached`).
 *
 * ## The rules
 *
 * A read whose counter W is past its overlay's head waits for the event of W (S13i, at most 250 ms) and holds one of the two instance-wide
 * SPARQL slots meanwhile. The event goes to the overlay the space holds when it comes, so:
 *
 * 1. **A fold swap.** The fold installs a new overlay over the folded snapshot (the same build, standing at the old overlay's head) and the
 *    event of W goes to it. The old overlay is closed by the swap, the read looks up the space's overlay, takes the view at W from the new
 *    one (still W, the barrier's counter: it holds every write acknowledged before the read) and answers from the star path as the event
 *    comes, not at its own timer.
 * 2. **A drop.** The snapshot is dropped (a swap or stale mark of the index, `tripleIndexReplaced`) during the wait: the read has no overlay
 *    to wait on, falls back at once (counted `closed`, not `timeout`) and its answer holds the write.
 * 3. **Its own phase (finding 2).** The wait is named `ahead` in `Server-Timing`, once; the verdict is named once (`n=1`) on a read that
 *    waited, whether it was served or fell back (the S13h1 rule: a non-star answer reads the verdict once).
 * 4. **A caller that goes (signal).** A client that aborts during the wait gives its slot back at once, not at the wait's timer; counted as
 *    `closed`, not `timeout`. S13i fix 7: the same for a caller that went before its wait started (during the verdict), on the MCP door
 *    (`sparql_query` hands the connection's signal on), and for a fold swap that comes in the same turn as the abort (the read does not follow
 *    the new overlay, though it already holds the read's counter). The wait takes its listener off the caller's signal however it ends.
 *    The guard `next.base.buildId === buildId` of the follow has no case: no path replaces an overlay with one over another build
 *    (the invariant is written beside it, `engine.ts` `aheadView`).
 *
 * ## Seen red
 *
 * On 8cdad855b: rule 1 fails at `the star path answers` (the read waited on the replaced overlay, timed out and fell back); rule 2 at `the
 * wait ended as closed` (counted `timeout`, after the full wait); rule 3 at `the read named the verdict once` (n=2) and `named the wait as its
 * own phase ahead`; rule 4 at `the slot of a caller that went was given back at once`.
 *
 * On 52d8bd372, each by the mutation it names: dropping `signal?.aborted === true` from the entry check of `reached` fails `a caller gone
 * before its wait starts waits no 250 ms` (249 ms) and `a caller that is gone waits for nothing`; counting an abort as `timeout` fails
 * `the wait of a caller that went ended as closed` (`timeout: 1`); dropping `removeEventListener` fails `served: the listener was taken off
 * the caller's signal`; dropping `signal?.aborted !== true` from the follow fails `a caller that is gone is handed no snapshot`. The MCP case
 * fails on 52d8bd372 itself (268 ms: the tool handed the engine no signal).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-ahead-star-read-follows-its-space-s-overlay-while-it-waits-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { getEventListeners } from 'node:events';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, RDFS_LABEL } from './_star-evaluator.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';
import { setStarPath, answeredByStar, untilSnapshotCurrent, answered, rowsOf, metricsText, sampleOf, commitWithLateEvent, applyFoldingBatch,
  phasesOf, verdictsRead, starEngine, holdBarrier } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-ahead-follow';
let sp, tok, slots;
/**
 * The meta the server forms the index under: the door (`rdf-members.ts`) and the follower (`follow.ts` `formMetaOf`) both ask
 * `rdfSpaceState`, which since bundle-277 adds the RDF fixed definitions to the space's settings. The plain fixture meta forms another key,
 * so a read asked with it reads `other-form`.
 */
let formMetaOf;
const serverMeta = () => formMetaOf(S);

const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`);
const labelled = (text) => `SELECT ?s WHERE { ?s <${RDFS_LABEL}> ${JSON.stringify(text)} }`;
const subjectsOf = (r) => rowsOf(r).map(row => row[0].replace(/^uri:/, '')).sort();
/** The ahead waits counted by their outcome, read from the text `/metrics` sends. */
async function outcomes() {
  const text = await metricsText();
  return Object.fromEntries(['served', 'closed', 'timeout'].map(o => [o, sampleOf(text, 'ythril_sparql_star_ahead_waits_total', { outcome: o }) ?? 0]));
}
const delta = (now, was) => Object.fromEntries(Object.keys(now).map(k => [k, now[k] - was[k]]));
/**
 * Wait until a read waits on `overlay` for its event: the read asked for a counter past its head, which stamps `aheadFor` (`overlay.ts`
 * `viewAt`) in the same turn that starts its wait.
 */
const untilWaitingOn = (overlayOf) => waitForValue(() => (overlayOf()?.aheadFor(Date.now() + 1) > 0 ? overlayOf() : undefined), 10_000, 5, () => 'no read is waiting on the overlay');
/**
 * The star path's decision for `text` as a read of a caller with `signal` meets it (`readyStar`, which the SPARQL door calls with the
 * request's signal): the spec holds the signal itself, so it can end the caller at a step of the read no HTTP client can pick.
 */
async function readiness(text, signal) {
  const { readyStar } = await starEngine();
  const { algebraOf } = await import('./_star-router.mjs');
  const member = { space: S, meta: serverMeta(), fingerprint: '', files: false };
  return readyStar({ algebra: await algebraOf(text), members: [member], constructView: false, deadline: Date.now() + 60_000, signal }, true);
}
/** `sparql_query` over the MCP door as `key`; its connection ends with `signal`. */
const mcpAsk = (key, text, signal) => fetch(`${sp.d.server.url}/mcp`, {
  method: 'POST', signal,
  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'sparql_query', arguments: { space: S, query: text } } }),
}).then(r => r.text());
/** Whether the caller's slot is free now: taken and given back at once. */
const slotFree = () => { const s = slots.takeSlot('sparql', tok.id); s?.release(); return s !== null; };

describe('an ahead star read follows its space\'s overlay while it waits', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-ahead-follow', S);
    setStarPath(sp.d, 'on');
    tok = await sp.d.mint('q961-ahead-follow-slot', { [S]: sp.d.row({ knowledge: 'read' }) });
    slots = await import('../../server/dist/util/slots.js');
    ({ formMetaOf } = await import('../../server/dist/rdf/triple-index/follow.js'));
  });
  after(async () => { await sp?.d.close(); });

  it('a fold swaps in a new overlay during the wait and the event goes to it: the read answers from the star path as the event comes', async () => {
    const { heldStarOverlay } = await starEngine();
    const { SnapshotCache } = await import('../../server/dist/rdf/star/limits.js');
    await untilSnapshotCurrent(sp.d, S, ask);
    // The fold the batch starts is held at its first step until the spec lets it go, so the read meets the overlay the fold will replace.
    const original = SnapshotCache.prototype.fold;
    let letGo;
    const gate = new Promise((resolve) => { letGo = resolve; });
    let held;
    const folding = new Promise((resolve) => { held = resolve; });
    SnapshotCache.prototype.fold = function fold(spaceId, opts = {}) {
      return original.call(this, spaceId, { ...opts, betweenSteps: async () => { held(); await gate; } });
    };
    let pending;
    try {
      await applyFoldingBatch(sp, S);
      await folding;
      const old = heldStarOverlay(S);
      assert.ok(old !== undefined && old.closed === null, 'the overlay the fold will replace serves');
      const was = await outcomes();
      const late = await commitWithLateEvent(sp, S, 0, { held: true });
      pending = answered(sp.d, sp.readKey, S, labelled(late.text));
      pending.catch(() => undefined);
      assert.equal(await untilWaitingOn(() => old), old);
      const waitStarted = performance.now();
      letGo();
      await waitForValue(() => (heldStarOverlay(S) !== old ? true : undefined), 20_000, 5, () => 'the fold did not swap a new overlay in');
      const sent = performance.now();
      console.log(`# S13i fix 7, F1 fold swap: ${(sent - waitStarted).toFixed(1)} ms from the wait's start to the swap (the wait's bound is 250 ms)`);
      late.announce();
      const r = await pending;
      const sinceEvent = performance.now() - sent;
      console.log(`# S13i fix, F1 fold swap: the waited read answered ${sinceEvent.toFixed(1)} ms after the event, star ${answeredByStar(r)}`);
      assert.equal(answeredByStar(r), true, 'the star path answers: the read waited on the replaced overlay, then fell back');
      assert.deepEqual(subjectsOf(r), [...late.subjects].sort(), 'the answer holds the write');
      assert.ok(sinceEvent < 150, `the read answered as the event came, not at its own timer: ${sinceEvent} ms`);
      assert.deepEqual(delta(await outcomes(), was), { served: 1, closed: 0, timeout: 0 }, 'one wait, served');
    } finally {
      SnapshotCache.prototype.fold = original;
      letGo();
      await pending?.catch(() => undefined);
    }
  });

  it('a drop of the snapshot during the wait: the read falls back at once, counted closed, with the write', async () => {
    const { tripleIndexReplaced } = await import('../../server/dist/rdf/triple-index/index-replaced.js');
    await untilSnapshotCurrent(sp.d, S, ask);
    const was = await outcomes();
    const late = await commitWithLateEvent(sp, S, 0, { held: true });
    const pending = answered(sp.d, sp.readKey, S, labelled(late.text));
    pending.catch(() => undefined);
    const { heldStarOverlay } = await starEngine();
    await untilWaitingOn(() => heldStarOverlay(S));
    const dropped = performance.now();
    tripleIndexReplaced(S);
    const r = await pending;
    const sinceDrop = performance.now() - dropped;
    console.log(`# S13i fix, F1 drop: the waited read answered ${sinceDrop.toFixed(1)} ms after the drop, star ${answeredByStar(r)}`);
    assert.equal(answeredByStar(r), false, 'the existing engine answers: no overlay is left to wait on');
    assert.deepEqual(subjectsOf(r), [...late.subjects].sort(), 'the fallback\'s answer holds the write');
    assert.deepEqual(delta(await outcomes(), was), { served: 0, closed: 1, timeout: 0 }, 'the wait ended as closed, not at its timer');
    assert.ok(sinceDrop < 150, `the read fell back at once, not after the wait: ${sinceDrop} ms`);
    late.announce();
    await late.announced;
  });

  it('a read that waited names the verdict once and the wait as its own phase, served or not', async () => {
    await untilSnapshotCurrent(sp.d, S, ask);
    // The event is held until the read waits for it (a late event the read may not meet at all is no case for the wait's phase).
    const served = await commitWithLateEvent(sp, S, 0, { held: true });
    const reading = answered(sp.d, sp.readKey, S, labelled(served.text));
    reading.catch(() => undefined);
    const { heldStarOverlay } = await starEngine();
    await untilWaitingOn(() => heldStarOverlay(S));
    served.announce();
    const a = await reading;
    assert.equal(answeredByStar(a), true, 'the event came during the wait: the star path answers');
    assert.equal(verdictsRead(a), 1, `the read named the verdict once: ${a.headers['server-timing']}`);
    assert.equal(phasesOf(a).get('ahead')?.count, 1, `the read named the wait as its own phase ahead: ${a.headers['server-timing']}`);
    await untilSnapshotCurrent(sp.d, S, ask);
    const late = await commitWithLateEvent(sp, S, 0, { held: true });
    const b = await answered(sp.d, sp.readKey, S, labelled(late.text));
    assert.equal(answeredByStar(b), false, 'an event past the wait: the existing engine answers');
    assert.equal(verdictsRead(b), 1, `the fallback that waited named the verdict once (the S13h1 rule): ${b.headers['server-timing']}`);
    assert.equal(phasesOf(b).get('ahead')?.count, 1, `the fallback named the wait as its own phase ahead: ${b.headers['server-timing']}`);
    late.announce();
    await late.announced;
  });

  it('a client that aborts during the wait gives its slot back at once', async () => {
    const { heldStarOverlay } = await starEngine();
    await untilSnapshotCurrent(sp.d, S, ask);
    const was = await outcomes();
    const late = await commitWithLateEvent(sp, S, 0, { held: true });
    const gone = new AbortController();
    const pending = sp.d.sparqlPost(tok.key, S, labelled(late.text), { signal: gone.signal });
    pending.catch(() => undefined);
    await untilWaitingOn(() => heldStarOverlay(S));
    assert.equal(slotFree(), false, 'the waiting read holds the caller\'s slot');
    const aborted = performance.now();
    gone.abort();
    const freed = await waitForValue(() => (slotFree() ? performance.now() - aborted : undefined), 2_000, 2, () => 'the slot of the caller that went was never given back');
    console.log(`# S13i fix, signal: the slot was free ${freed.toFixed(1)} ms after the abort`);
    assert.ok(freed < 120, `the slot of a caller that went was given back at once, not at the wait's timer: ${freed} ms`);
    // S13i fix 7 (T2): the slot is given back after the wait was counted, so the count is read now: a caller that went ended its wait as
    // closed, not as timeout (the review's mutation counted an abort as a timeout).
    assert.deepEqual(delta(await outcomes(), was), { served: 0, closed: 1, timeout: 0 }, 'the wait of a caller that went ended as closed');
    late.announce();
    await late.announced;
  });

  it('a caller that goes during the verdict, before its wait starts, does not wait at all (S13i fix 7, T1)', async () => {
    await untilSnapshotCurrent(sp.d, S, ask);
    const was = await outcomes();
    const late = await commitWithLateEvent(sp, S, 0, { held: true });
    // The barrier read the verdict stands on is held after it read the commit's counter: the read has its verdict only at release().
    const barrier = await holdBarrier(S);
    const gone = new AbortController();
    try {
      const reading = readiness(labelled(late.text), gone.signal);
      await barrier.reached;
      gone.abort();
      const released = performance.now();
      barrier.release();
      const r = await reading;
      const took = performance.now() - released;
      console.log(`# S13i fix 7, T1: the read of a caller that went during its verdict ended ${took.toFixed(1)} ms after the verdict`);
      assert.equal(r.fallback, 'behind', 'no snapshot is handed to a caller that went: the read falls back');
      assert.ok(took < 120, `a caller gone before its wait starts waits no 250 ms for an event that is held: ${took} ms`);
      assert.deepEqual(delta(await outcomes(), was), { served: 0, closed: 1, timeout: 0 }, 'the wait was counted as closed');
    } finally {
      barrier.stop();
      late.announce();
      await late.announced;
    }
  });

  it('a wait takes its listener off the caller\'s signal however it ends, and a caller that is gone waits for nothing (S13i fix 7, T1 and T2)', async () => {
    const { heldStarSnapshot } = await starEngine();
    const { StarOverlay } = await import('../../server/dist/rdf/star/overlay.js');
    await untilSnapshotCurrent(sp.d, S, ask);
    const listeners = (signal) => getEventListeners(signal, 'abort').length;
    // An overlay of its own over the held snapshot: no read of the space meets it, so each end is its own to make.
    const fresh = () => new StarOverlay(heldStarSnapshot(S));
    const ends = {
      served: (overlay) => overlay.ingest({ spaceId: S, writes: overlay.head + 1, quads: [], terms: [] }),
      closed: (overlay) => overlay.close('gap'),
      aborted: (overlay, ctl) => ctl.abort(),
    };
    for (const [how, end] of Object.entries(ends)) {
      const overlay = fresh();
      const ctl = new AbortController();
      const waiting = overlay.reached(overlay.head + 1, 5_000, ctl.signal);
      assert.equal(listeners(ctl.signal), 1, `${how}: a waiting read listens for its caller to go`);
      end(overlay, ctl);
      assert.equal(await waiting, how === 'served', `${how}: the wait's answer`);
      assert.equal(listeners(ctl.signal), 0, `${how}: the listener was taken off the caller's signal`);
    }
    const timed = fresh();
    const ctl = new AbortController();
    assert.equal(await timed.reached(timed.head + 1, 20, ctl.signal), false, 'timeout: the event never came');
    assert.equal(listeners(ctl.signal), 0, 'timeout: the listener was taken off the caller\'s signal');
    const over = fresh();
    const left = new AbortController();
    left.abort();
    const started = performance.now();
    assert.equal(await over.reached(over.head + 1, 250, left.signal), false, 'a caller that is gone: no wait');
    const took = performance.now() - started;
    assert.ok(took < 100, `a caller that is gone waits for nothing, not for the wait's 250 ms: ${took} ms`);
    assert.equal(listeners(left.signal), 0, 'a caller that is gone: no listener was put on its signal');
  });

  it('a fold swap and a caller that goes in the same turn: the read does not follow the new overlay, even when it already holds the event (S13i fix 7, T3)', async () => {
    const { heldStarOverlay } = await starEngine();
    const { SnapshotCache } = await import('../../server/dist/rdf/star/limits.js');
    const { StarOverlay } = await import('../../server/dist/rdf/star/overlay.js');
    await untilSnapshotCurrent(sp.d, S, ask);
    const original = SnapshotCache.prototype.fold;
    const closeOriginal = StarOverlay.prototype.close;
    let letGo;
    const gate = new Promise((resolve) => { letGo = resolve; });
    let held;
    const folding = new Promise((resolve) => { held = resolve; });
    SnapshotCache.prototype.fold = function fold(spaceId, opts = {}) {
      return original.call(this, spaceId, { ...opts, betweenSteps: async () => { held(); await gate; } });
    };
    const gone = new AbortController();
    let reading;
    try {
      await applyFoldingBatch(sp, S);
      await folding;
      const old = heldStarOverlay(S);
      assert.ok(old !== undefined && old.closed === null, 'the overlay the fold will replace serves');
      const was = await outcomes();
      const late = await commitWithLateEvent(sp, S, 0, { held: true });
      reading = readiness(labelled(late.text), gone.signal);
      reading.catch(() => undefined);
      await untilWaitingOn(() => old);
      // The swap's own turn: the cache holds the new overlay and closes the old one (`holdOverlay`). The event of the read's counter reaches
      // the new overlay in that turn, before the old one closes, and the caller goes right after: the read finds an overlay that already
      // holds its counter, and its caller is gone.
      StarOverlay.prototype.close = function close(why) {
        if (this !== old || why !== 'replaced') return closeOriginal.call(this, why);
        late.announce();
        closeOriginal.call(this, why);
        gone.abort();
        return undefined;
      };
      letGo();
      const r = await reading;
      assert.equal(heldStarOverlay(S) !== old, true, 'the fold swapped a new overlay in');
      assert.equal(r.fallback, 'behind', 'a caller that is gone is handed no snapshot, though the new overlay holds its counter');
      assert.deepEqual(delta(await outcomes(), was), { served: 0, closed: 1, timeout: 0 }, 'the wait was counted as closed');
    } finally {
      SnapshotCache.prototype.fold = original;
      StarOverlay.prototype.close = closeOriginal;
      letGo();
      await reading?.catch(() => undefined);
    }
  });

  it('an MCP caller that goes during the wait gives its slot back at once (S13i fix 7, the MCP door)', async () => {
    const { heldStarOverlay } = await starEngine();
    await untilSnapshotCurrent(sp.d, S, ask);
    const was = await outcomes();
    const late = await commitWithLateEvent(sp, S, 0, { held: true });
    const gone = new AbortController();
    const pending = mcpAsk(tok.key, labelled(late.text), gone.signal);
    pending.catch(() => undefined);
    await untilWaitingOn(() => heldStarOverlay(S));
    assert.equal(slotFree(), false, 'the waiting read holds the caller\'s slot');
    const aborted = performance.now();
    gone.abort();
    const freed = await waitForValue(() => (slotFree() ? performance.now() - aborted : undefined), 2_000, 2, () => 'the slot of the MCP caller that went was never given back');
    console.log(`# S13i fix 7, MCP door: the slot was free ${freed.toFixed(1)} ms after the abort`);
    assert.ok(freed < 120, `the slot of an MCP caller that went was given back at once, not at the wait's timer: ${freed} ms`);
    assert.deepEqual(delta(await outcomes(), was), { served: 0, closed: 1, timeout: 0 }, 'the wait of the caller that went ended as closed');
    late.announce();
    await late.announced;
  });
});
