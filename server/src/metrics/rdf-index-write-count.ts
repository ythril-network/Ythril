/**
 * Count the triple index's two write-side events without importing the metrics registry.
 *
 * ## The question it answers
 *
 * "How do `rdf/triple-index/open-writes.ts` and `rdf/triple-index/commit-stream.ts` count an abandoned marker and a restarted change stream, when the
 * registry reaches them?" The registry imports `sync/record-position-stream.ts`, which imports the write request, which imports `open-writes.ts`; a
 * counter module that imports the registry (`metrics/rdf-index-metrics.ts` does, for its read-side counters) closed that ring, and `registry.ts` was
 * read by `rdf-index-metrics.ts` before it had finished loading (`Cannot access 'register' before initialization`, and through the space hash
 * `FILE_HASH_PROJECTION` and `LINK_CLASSES`, in 49 specs of q961 fix r6b). So these two leaves hold no import of the registry: `declareLeafMetrics`
 * declares the counters on the registry's own `register` and gives each leaf the function that counts, and a count made before then (a unit test that
 * never loads the registry) is dropped, as no scrape would have read it.
 *
 * - `ythril_rdf_index_markers_total{outcome}`: the open-write markers of a write request that the index follower removed without the request having
 *   ended them (`abandoned`: its writer died, or the request never answered; each held the space's index back until it was removed), and the ones removed
 *   while their request still ran (`swept-live`: the request's renewals were late for longer than the abandonment bound, so a follower took it as dead; what the
 *   request writes after that is unmarked, so it is refused its next write in that space).
 * - `ythril_rdf_index_stream_restarts_total`: times the process opened its change stream again after it stopped (a failure, or a client replaced).
 *
 * ## What it prevents
 *
 * A counter of the index's write path declared in `rdf-index-metrics.ts` beside the read-side ones: that module imports the registry, so a write-path
 * module importing it is a runtime import cycle (`no-runtime-import-cycles`, and every module that is the first import of a process,
 * `every-server-entry-module-loads`).
 */
import { Counter, type Registry } from 'prom-client';
import { countSink } from './count-sink.js';

const markers = countSink<[outcome: 'abandoned' | 'swept-live', removed: number]>();
const restarts = countSink<[]>();

/** `ythril_rdf_index_markers_total`, as the follower and the heartbeat count it: `removed` markers that no request had ended, under `outcome`. */
export const rdfIndexMarkersCount = { add: markers.add };

/** `ythril_rdf_index_stream_restarts_total`, as the commit stream counts it: one reopening of a stream that had stopped. */
export const rdfIndexStreamRestartsCount = { add: restarts.add };

/** Declare both counters on `register` and give the leaves their sinks; called once, by `declareLeafMetrics` (a second call would register the names twice). */
export function declareRdfIndexWriteMetrics(register: Registry): void {
  const markersTotal = new Counter({
    name: 'ythril_rdf_index_markers_total',
    help: 'Open-write markers the triple index follower removed that no request had ended, by outcome: abandoned, swept-live',
    labelNames: ['outcome'] as const,
    registers: [register],
  });
  // The series is declared at zero, so a rate over it reads the first one.
  markersTotal.inc({ outcome: 'abandoned' }, 0);
  markersTotal.inc({ outcome: 'swept-live' }, 0);
  const restartsTotal = new Counter({
    name: 'ythril_rdf_index_stream_restarts_total',
    help: 'Times the process opened its change stream again after it stopped',
    registers: [register],
  });
  markers.set((outcome, removed) => markersTotal.inc({ outcome }, removed));
  restarts.set(() => restartsTotal.inc());
}
