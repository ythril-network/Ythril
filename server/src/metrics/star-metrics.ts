/**
 * The star path's counters (Q-961 S13h0, design s13h section 4): what its write overlays hold, how its folds and full loads end, why a
 * star-eligible query went to the existing engine, and how the index verdict's catch-up waits end. Each is raised where its event happens
 * (`rdf/star/engine.ts` `readyStar` and `maybeFold`, `rdf/star/fold.ts` at the swap, `rdf/triple-index/read.ts` `indexVerdict`).
 *
 * - `ythril_sparql_star_overlay_statements`, `ythril_sparql_star_overlay_bytes`: the changed statements and estimated bytes every write
 *   overlay holds now, summed over spaces at each scrape ({@link measureStarOverlays}).
 * - `ythril_sparql_star_folds_total{outcome}`: one per fold, `swapped`, `abandoned` (a gap, the bound, the snapshot replaced) or `refused`
 *   (a memory limit, a failure).
 * - `ythril_sparql_star_fold_seconds{part}`: per swapped fold, `wall` from its start to its swap and `busy`, the main thread's time inside
 *   its slices (`snapshot.ts` `Slicer`). Wall minus busy is the time others ran between the slices.
 * - `ythril_sparql_star_loads_total{outcome}`: one per full load the star path started, `loaded` or `failed`.
 * - `ythril_sparql_star_fallbacks_total{reason}`: one per star-eligible query the existing engine answered, by why: `refused` (the router), `entails` (a pattern the
 *   member's schema entails that the snapshot does not answer, `star/entailment.ts`),
 *   `none` (no snapshot), `behind` (another build, or the overlay closed), `ahead` (the counter past the overlay's head, its event not yet
 *   heard), `older` (the snapshot newer than the verdict), `index:<why>` (the index verdict's reason), `error` (the path failed).
 * - `ythril_rdf_index_catch_up_waits_total{outcome}`: one per catch-up wait in the index verdict, by what it led to: `index` or `records`.
 * - `ythril_sparql_star_ahead_waits_total{outcome}`, `ythril_sparql_star_ahead_wait_seconds` (S13i): one per wait of a star read for its
 *   overlay to reach the verdict's counter (`ahead`), by how it ended: `served` (the event came), `closed` (a gap, the bound, a drop, or the
 *   caller going: no overlay left to serve it) or `timeout`
 *   (`STAR_AHEAD_WAIT_MS` or the query's deadline passed, or too many reads waited), and its time.
 *
 * No series carries a space: up to 10 000 spaces would make them unbounded. What it prevents: the S13g sampler reading overlay sizes and
 * folds through the Node inspector, and a fallback's reason inferred from phase timings.
 *
 * Its own module, as `rdf-index-metrics.ts`: `registry.ts` is held by the size ratchet.
 */
import { Counter, Gauge, Histogram } from 'prom-client';
import { register } from './registry.js';

/** What the gauges read of one write overlay. */
export interface OverlaySize { readonly statements: number; readonly bytes: number }

let overlaysNow: () => Iterable<OverlaySize> = () => [];

/** Set where the overlays held now are read at each scrape (`engine.ts`); the gauges sum them over every space. */
export function measureStarOverlays(source: () => Iterable<OverlaySize>): void { overlaysNow = source; }

/** The sum of `part` over every overlay held now. */
function summed(part: keyof OverlaySize): number {
  let n = 0;
  for (const o of overlaysNow()) n += o[part];
  return n;
}

export const starOverlayStatements = new Gauge({
  name: 'ythril_sparql_star_overlay_statements',
  help: 'Changed statements every star write overlay holds now, summed over spaces',
  registers: [register],
  collect() { this.set(summed('statements')); },
});

export const starOverlayBytes = new Gauge({
  name: 'ythril_sparql_star_overlay_bytes',
  help: 'Estimated bytes every star write overlay holds now, summed over spaces',
  registers: [register],
  collect() { this.set(summed('bytes')); },
});

/** The fold time buckets, in seconds: S13g's folds took 5.4 to 22.9 s of wall time, the S13h3 target is at most 2 s. */
const FOLD_SECONDS_BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 40];
const MS_PER_SECOND = 1_000;

/** How a fold ended. */
export type StarFoldOutcome = 'swapped' | 'abandoned' | 'refused';

export const starFoldsTotal = new Counter({
  name: 'ythril_sparql_star_folds_total',
  help: 'Folds of a star snapshot and its write overlay, by how they ended: swapped, abandoned, refused',
  labelNames: ['outcome'] as const,
  registers: [register],
});

export const starFoldSeconds = new Histogram({
  name: 'ythril_sparql_star_fold_seconds',
  help: 'Per swapped fold: wall time from its start to its swap, and busy, the main thread time inside its slices',
  labelNames: ['part'] as const,
  buckets: FOLD_SECONDS_BUCKETS,
  registers: [register],
});

/** One swapped fold's times: `wallMs` from its start to its swap, `busyMs` inside its slices; both parts, always together. */
export function countFoldTimes(wallMs: number, busyMs: number): void {
  starFoldSeconds.observe({ part: 'wall' }, wallMs / MS_PER_SECOND);
  starFoldSeconds.observe({ part: 'busy' }, busyMs / MS_PER_SECOND);
}

export const starLoadsTotal = new Counter({
  name: 'ythril_sparql_star_loads_total',
  help: 'Full loads of a star snapshot the star path started, by outcome: loaded, failed',
  labelNames: ['outcome'] as const,
  registers: [register],
});

export const starFallbacksTotal = new Counter({
  name: 'ythril_sparql_star_fallbacks_total',
  help: 'Star-eligible SPARQL queries the existing engine answered, by why the star path could not',
  labelNames: ['reason'] as const,
  registers: [register],
});

/** How a star read's wait for an ahead overlay ended: the event came, no overlay was left to serve it (a gap, its bound, a drop, the caller gone), or the wait passed. */
export type StarAheadWaitOutcome = 'served' | 'closed' | 'timeout';

/** The ahead wait buckets, in seconds: the wait is at most `STAR_AHEAD_WAIT_MS` (250 ms, `rdf/star/engine.ts`). */
const AHEAD_WAIT_SECONDS_BUCKETS = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3];

export const starAheadWaitsTotal = new Counter({
  name: 'ythril_sparql_star_ahead_waits_total',
  help: 'Waits of a star read for its write overlay to reach its counter, by how they ended: served, closed, timeout',
  labelNames: ['outcome'] as const,
  registers: [register],
});

export const starAheadWaitSeconds = new Histogram({
  name: 'ythril_sparql_star_ahead_wait_seconds',
  help: 'Time a star read waited for its write overlay to reach its counter',
  buckets: AHEAD_WAIT_SECONDS_BUCKETS,
  registers: [register],
});

/** One ahead wait: counted by its outcome and its time observed, always together (S13i). */
export function countAheadWait(outcome: StarAheadWaitOutcome, waitedMs: number): void {
  starAheadWaitsTotal.inc({ outcome });
  starAheadWaitSeconds.observe(waitedMs / MS_PER_SECOND);
}

export const rdfIndexCatchUpWaitsTotal = new Counter({
  name: 'ythril_rdf_index_catch_up_waits_total',
  help: 'Waits of the triple index verdict for its follower to catch up, by what the query read after: index, records',
  labelNames: ['outcome'] as const,
  registers: [register],
});
