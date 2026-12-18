/**
 * The star path counts its overlay, folds, full loads and fallbacks, and the index verdict its catch-up waits, on `/metrics` (Q-961, slice
 * S13h0; design s13h section 4; `server/src/metrics/star-metrics.ts`).
 *
 * ## The rules
 *
 * 1. **Loads.** A full load of a space's snapshot that the star path started counts one `ythril_sparql_star_loads_total{outcome="loaded"}`.
 * 2. **The overlay.** `ythril_sparql_star_overlay_statements` and `ythril_sparql_star_overlay_bytes` are the changed statements and bytes the
 *    write overlays hold now, summed over spaces: after one write over a held snapshot, the overlay's own `statements` and `bytes`.
 * 3. **Folds.** One fold swapped in counts one `ythril_sparql_star_folds_total{outcome="swapped"}` and one sample of each part of
 *    `ythril_sparql_star_fold_seconds` (`wall`, and `busy`: the main thread's time inside the fold's slices), busy at most wall.
 * 4. **Fallbacks and catch-up waits.** A star query whose member's writes stand unapplied (the follower's lease held by another process) is
 *    answered by the existing engine and counts one `ythril_sparql_star_fallbacks_total{reason="index:lagging"}`; the verdict's wait for the
 *    follower counts in `ythril_rdf_index_catch_up_waits_total{outcome="records"}`.
 *
 * 5. **Ahead waits (S13i).** A star read whose counter is past its overlay's head waits for the event (`STAR_AHEAD_WAIT_MS`): each wait
 *    counts once in `ythril_sparql_star_ahead_waits_total` by how it ended, `served` (the event came), `closed` (the overlay closed: a gap)
 *    or `timeout` (the wait passed), and once in `ythril_sparql_star_ahead_wait_seconds`. On 7007b6bb2 it failed at `/metrics sends
 *    ythril_sparql_star_ahead_waits_total{"outcome":"served"}` (no such series); read since as 0 until its first count, it fails there
 *    at `an event 60 ms late: one wait, served`.
 *
 * Every figure is read from the text `/metrics` sends (`_star-path.mjs` `metricsText`), never from a module's state.
 *
 * ## Seen red
 *
 * On a41b0d45f (no such series), each rule fails at its first read of its series: `/metrics sends
 * ythril_sparql_star_loads_total{"outcome":"loaded"}`, `... ythril_sparql_star_overlay_statements{}`, `...
 * ythril_sparql_star_folds_total{"outcome":"swapped"}` and `... ythril_sparql_star_fallbacks_total{"reason":"index:lagging"}`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-star-path-counts-its-overlay-folds-loads-and-fallbacks-on-metrics-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, RDFS_LABEL } from './_star-evaluator.mjs';
import { bendToLagging, holdLease, restore } from './_triple-index-read.mjs';
import { setStarPath, setSparql, answeredByStar, untilSnapshotCurrent, answered, starEngine, rewriteRecord, recordStatements,
  metricsText, sampleOf, commitWithLateEvent, applyFoldingBatch, untilWaitingOnAhead } from './_star-path.mjs';
import { elapse } from '../_shared/sleep.mjs';
import { DB_BOUNDS } from '../_shared/db-bounds.mjs';

const skip = await mongoSkipReason();
const S = 'q961-star-metrics';
let sp;
let pinIndexReads;
let unpin = () => {};

/** A star query as the reader: what the waits send, so a path that loads on demand starts its load. */
const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`);

/** The sample `name{labels}` in the `/metrics` text `text`; fails naming it when the text sends no such line. */
function sent(text, name, labels = {}) {
  const v = sampleOf(text, name, labels);
  assert.notEqual(v, null, `/metrics sends ${name}${JSON.stringify(labels)}`);
  return v;
}
/** The same, read as 0 when the text sends no such line yet (a labelled counter sends a line from its first count on). */
const sentOrZero = (text, name, labels = {}) => sampleOf(text, name, labels) ?? 0;

describe('the star path counts its overlay, folds, loads and fallbacks on /metrics', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-star-metrics', S);
    setStarPath(sp.d, 'on');
    // Every case but the lagging one counts what the star path does, not what the barrier says: the space's reads are pinned to its index (`pinIndexReads`), so
    // a barrier that waits for the commit stream beside another file's writes (a verdict of `lagging`) cannot send a read of the star path's elsewhere.
    ({ pinIndexReads } = await import('../../server/dist/rdf/triple-index/read.js'));
    unpin = pinIndexReads(S);
  });
  after(async () => { unpin(); await sp?.d.close(); });

  it('a full load counts one loaded', async () => {
    const { starSnapshotLoading } = await starEngine();
    const { tripleIndexReplaced } = await import('../../server/dist/rdf/triple-index/index-replaced.js');
    await untilSnapshotCurrent(sp.d, S, ask);
    tripleIndexReplaced(S);
    const before = sentOrZero(await metricsText(), 'ythril_sparql_star_loads_total', { outcome: 'loaded' });
    await ask();
    const load = starSnapshotLoading(S);
    assert.ok(load !== undefined, 'the query found no snapshot and started a load');
    await load;
    const text = await metricsText();
    assert.equal(sent(text, 'ythril_sparql_star_loads_total', { outcome: 'loaded' }), before + 1, 'one load, counted loaded');
    assert.equal(sentOrZero(text, 'ythril_sparql_star_loads_total', { outcome: 'failed' }), 0, 'no load failed');
  });

  it('the overlay gauges are the statements and bytes the write overlays hold now', async () => {
    const { heldStarOverlay } = await starEngine();
    await untilSnapshotCurrent(sp.d, S, ask);
    const num1 = `I${sp.iri.num1}`;
    const value = (await recordStatements(sp.d, S, 'entity', 'prod-2')).find(st => st[1] === num1)[2];
    await rewriteRecord(sp.d, S, 'entity', 'prod-1', sts => sts.map(st => (st[1] === num1 ? [st[0], st[1], value] : st)));
    const overlay = heldStarOverlay(S);
    assert.ok(overlay !== undefined && overlay.statements > 0, 'the write is held in an overlay');
    const text = await metricsText();
    assert.equal(sent(text, 'ythril_sparql_star_overlay_statements'), overlay.statements, 'the overlay statements gauge');
    assert.equal(sent(text, 'ythril_sparql_star_overlay_bytes'), overlay.bytes, 'the overlay bytes gauge');
  });

  it('a fold swapped in counts one swapped, and one wall and one busy sample, busy at most wall', async () => {
    const { heldStarSnapshot, starSnapshotLoading } = await starEngine();
    const { waitForValue } = await import('../_shared/wait-for.mjs');
    const base = await untilSnapshotCurrent(sp.d, S, ask);
    const was = await metricsText();
    const swapped = sentOrZero(was, 'ythril_sparql_star_folds_total', { outcome: 'swapped' });
    const walls = sentOrZero(was, 'ythril_sparql_star_fold_seconds_count', { part: 'wall' });
    const busies = sentOrZero(was, 'ythril_sparql_star_fold_seconds_count', { part: 'busy' });
    const wallSum = sentOrZero(was, 'ythril_sparql_star_fold_seconds_sum', { part: 'wall' });
    const busySum = sentOrZero(was, 'ythril_sparql_star_fold_seconds_sum', { part: 'busy' });
    // One apply, so exactly one fold starts (`_star-path.mjs` `applyFoldingBatch`: 1 200 statements, past the fold threshold of a snapshot this small).
    await applyFoldingBatch(sp, S);
    let seen = 'nothing held';
    await waitForValue(async () => {
      const held = heldStarSnapshot(S);
      seen = held === undefined ? 'none' : `at ${held.seq}, folded from ${String(held.foldedFrom)}`;
      return starSnapshotLoading(S) === undefined && held !== undefined && held !== base && typeof held.foldedFrom === 'number' ? held : undefined;
    }, DB_BOUNDS.foldSwapped, 50, () => `no fold swapped a snapshot in: held ${seen}`);
    const text = await metricsText();
    assert.equal(sent(text, 'ythril_sparql_star_folds_total', { outcome: 'swapped' }), swapped + 1, 'one fold, counted swapped');
    assert.equal(sent(text, 'ythril_sparql_star_fold_seconds_count', { part: 'wall' }), walls + 1, 'one wall sample');
    assert.equal(sent(text, 'ythril_sparql_star_fold_seconds_count', { part: 'busy' }), busies + 1, 'one busy sample');
    const wall = sent(text, 'ythril_sparql_star_fold_seconds_sum', { part: 'wall' }) - wallSum;
    const busy = sent(text, 'ythril_sparql_star_fold_seconds_sum', { part: 'busy' }) - busySum;
    assert.ok(busy > 0, `the fold's slices took main-thread time (busy ${busy} s)`);
    assert.ok(busy <= wall, `busy ${busy} s is at most wall ${wall} s`);
  });

  it('a star query over writes held unapplied falls back as index:lagging, and the verdict counts its catch-up wait', async () => {
    await untilSnapshotCurrent(sp.d, S, ask);
    // A short deadline keeps each catch-up wait (a quarter of the time left) near a second.
    setSparql(sp.d, { timeoutMs: DB_BOUNDS.shortQueryTimeout });
    // The one case that is about the barrier: its verdict is read as it is, so the pin is lifted for it.
    unpin();
    const was = await bendToLagging(sp.d, S);
    await holdLease(sp.d, S);
    try {
      const prior = await metricsText();
      const lagging = sentOrZero(prior, 'ythril_sparql_star_fallbacks_total', { reason: 'index:lagging' });
      const waits = sentOrZero(prior, 'ythril_rdf_index_catch_up_waits_total', { outcome: 'records' });
      const r = await answered(sp.d, sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`);
      assert.equal(answeredByStar(r), false, 'the existing engine answers');
      const text = await metricsText();
      assert.equal(sent(text, 'ythril_sparql_star_fallbacks_total', { reason: 'index:lagging' }), lagging + 1, 'one fallback, as index:lagging');
      assert.ok(sent(text, 'ythril_rdf_index_catch_up_waits_total', { outcome: 'records' }) > waits, 'the verdict waited for the follower, and read the records');
    } finally {
      await restore(sp.d, S, was);
      setSparql(sp.d, { timeoutMs: undefined });
      unpin = pinIndexReads(S);
    }
  });

  it('S13i: each wait for an ahead overlay is counted once, by its outcome, with one sample of its time', async () => {
    const outcomes = ['served', 'timeout', 'closed'];
    const read = async () => {
      const text = await metricsText();
      return { ...Object.fromEntries(outcomes.map(o => [o, sentOrZero(text, 'ythril_sparql_star_ahead_waits_total', { outcome: o })])),
        samples: sentOrZero(text, 'ythril_sparql_star_ahead_wait_seconds_count') };
    };
    const ahead = async (delayMs, opts) => {
      await untilSnapshotCurrent(sp.d, S, ask);
      const was = await read();
      // The event is held until the read waits for it, and sent `delayMs` after the wait began (`untilWaitingOnAhead`: the verdict's wait for the commit
      // stream comes before the wait for the event, so an event timed from the commit was announced before the read reached the overlay).
      const late = await commitWithLateEvent(sp, S, 0, { ...opts, held: true });
      const asking = answered(sp.d, sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> ${JSON.stringify(late.text)} }`);
      asking.catch(() => undefined);
      await untilWaitingOnAhead(S);
      await Promise.all([asking, elapse(delayMs, 'simulated latency: the commit\'s event is announced this long after the read began to wait for it').then(() => late.announce())]);
      await late.announced;
      const now = await read();
      return Object.fromEntries(Object.keys(now).map(k => [k, now[k] - was[k]]));
    };
    assert.deepEqual(await ahead(60), { served: 1, timeout: 0, closed: 0, samples: 1 }, 'an event 60 ms late: one wait, served');
    assert.deepEqual(await ahead(60, { gap: true }), { served: 0, timeout: 0, closed: 1, samples: 1 }, 'a gap during the wait: one wait, closed');
    assert.deepEqual(await ahead(600), { served: 0, timeout: 1, closed: 0, samples: 1 }, 'an event past the wait: one wait, timed out');
  });
});
