/**
 * The metrics of recall's fresh-write scan (`brain/fresh-writes.ts`): records found that the index had not ingested, scans the cap cut
 * off, and (Q-980) records saved without waiting that recall found before their embedding landed, and the recall-time embeds of such
 * records that failed.
 *
 * ## What it prevents
 *
 * `registry.ts` is held at its size by the ratchet and is being split into one module per concern (`sync-tombstone-metrics.ts`,
 * `write-group-metrics.ts`); the fresh-write concern moved here whole when it gained two series, so the registry shrank. Each series is
 * started at `inc(0)`, so absent and zero are never confused on a scrape.
 *
 * ## Why it imports nothing of the server
 *
 * The fresh-write module sits in the server's largest import cycle (recall, the registry). A metric module that imported the registry
 * would join that cycle as soon as the scan imported it (`check-i-architecture-dependency-direction` holds the cycles to ceilings). So the
 * counters are made here with no registry, and the registry registers them once at load ({@link registerFreshWriteMetrics}).
 */
import { Counter, type Registry } from 'prom-client';

/**
 * Records a recall returned that the vector index had NOT yet ingested. The scan runs on every recall since 5.0, so this counts real
 * index lag; it is not a label on `ythril_recall_degraded_total`, since finding more than the index could offer is not degradation.
 * Zero means the index is keeping up with writes on this instance.
 */
export const recallFreshWritesFoundTotal = new Counter({
  name: 'ythril_recall_fresh_writes_found_total',
  help: 'Records returned by recall that the vector index had not yet ingested',
  registers: [],
});

/**
 * Fresh-write scans whose window held more records than the scan's cap (`DUPE_FRESH_SCAN_CAP`), so the oldest of them were not compared:
 * a just-written record can then be missing from a search or a duplicate check. Zero: the cap has never cut a window off.
 */
export const recallFreshScanCappedTotal = new Counter({
  name: 'ythril_recall_fresh_scan_capped_total',
  help: 'Fresh-write scans whose window held more records than DUPE_FRESH_SCAN_CAP',
  registers: [],
});

/**
 * Records returned by recall that had no vector yet: saved without waiting, found by the fresh-write scan's words and ranked by a vector
 * of their text made at recall time. Each is also counted by `ythril_recall_fresh_writes_found_total`.
 */
export const recallFreshUnembeddedFoundTotal = new Counter({
  name: 'ythril_recall_fresh_unembedded_found_total',
  help: 'Records returned by recall that were saved without waiting and had no vector yet',
  registers: [],
});

/** Recall-time embeds of such a record that failed: the record is left out of that answer, never given a stand-in score. */
export const recallFreshUnembeddedEmbedFailedTotal = new Counter({
  name: 'ythril_recall_fresh_unembedded_embed_failed_total',
  help: 'Recall-time embeds of a record with no vector yet that failed, leaving the record out of the answer',
  registers: [],
});

const FRESH_WRITE_COUNTERS = [
  recallFreshWritesFoundTotal, recallFreshScanCappedTotal, recallFreshUnembeddedFoundTotal, recallFreshUnembeddedEmbedFailedTotal,
];
for (const c of FRESH_WRITE_COUNTERS) c.inc(0);

/** Register the fresh-write series on `register`. Called once by the registry at load; a second call would register the names twice. */
export function registerFreshWriteMetrics(register: Registry): void {
  for (const c of FRESH_WRITE_COUNTERS) register.registerMetric(c);
}
