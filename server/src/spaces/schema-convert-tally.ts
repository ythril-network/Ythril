/**
 * The tally a conversion run keeps of the records it converted: which count of the run document each outcome of a record belongs to.
 *
 * One module for the two places that add to the counts (a record counted as it lands, and the rest of a page counted with its cursor), so
 * the two can never disagree on what an outcome is worth (D1).
 */
import type { SchemaConvertOutcome } from '../brain/schema-convert-record.js';

const COUNT_OF: Record<SchemaConvertOutcome['outcome'], 'stamped' | 'rewritten' | 'unconverted' | 'moved'> = {
  stamped: 'stamped', rewritten: 'rewritten', unconverted: 'unconverted', moved: 'moved',
};

/** The `$inc` of a run's counts for `outcomes`: one per outcome in its class, and the edges a rewrite restamped. */
export function tallyOf(outcomes: readonly SchemaConvertOutcome[]): Record<string, number> {
  const inc: Record<string, number> = {};
  for (const o of outcomes) {
    const key = `counts.${COUNT_OF[o.outcome]}`;
    inc[key] = (inc[key] ?? 0) + 1;
    if (o.outcome === 'rewritten' && o.edgesRestamped > 0) inc['counts.edgesRestamped'] = (inc['counts.edgesRestamped'] ?? 0) + o.edgesRestamped;
  }
  return inc;
}
