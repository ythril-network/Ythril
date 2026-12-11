/**
 * Declares the metrics of the leaf modules that cannot import the registry, on the one registry, in one call.
 *
 * ## What it prevents
 *
 * `registry.ts` is held at its size by the ratchet (`no-new-god-files`), so a metric module that the registry must call adds an import and a call to
 * it. This module is the one call: the registry imports it once, and a leaf that needs declaring is added here and not to the registry. A second call
 * on the same registry would register a name twice, so the registry calls it once.
 *
 * - `declareCacheMetrics`: `ythril_cache_lookups_total{cache,result}` and `ythril_cache_entries{cache}` (`cache-metrics.ts`).
 * - `declareBackgroundWorkMetrics`: `ythril_background_work_in_flight{kind}` (`background-work-metrics.ts`).
 * - `declareRdfIndexWriteMetrics`: `ythril_rdf_index_markers_total{outcome}` and `ythril_rdf_index_stream_restarts_total` (`rdf-index-write-count.ts`).
 */
import type { Registry } from 'prom-client';
import { declareCacheMetrics } from './cache-metrics.js';
import { declareBackgroundWorkMetrics } from './background-work-metrics.js';
import { declareRdfIndexWriteMetrics } from './rdf-index-write-count.js';

/** Declare each leaf's metrics on `register`; called once, by the registry. */
export function declareLeafMetrics(register: Registry): void {
  declareCacheMetrics(register);
  declareBackgroundWorkMetrics(register);
  declareRdfIndexWriteMetrics(register);
}
