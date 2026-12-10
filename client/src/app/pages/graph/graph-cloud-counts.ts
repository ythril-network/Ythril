/**
 * The counts the Graph tab's stage reads out and its polite region says ("4 of 6 records · 1 of 4 edges"), kept out of `GraphCloudComponent`,
 * which the code-size ratchet holds at its limit (bundle-443, fix round 7).
 *
 * ## What it prevents
 *
 * A cut cloud that reads "250,000 of 250,000": a cut answer carries only the records and lines it was cut to, so shown is counted against the
 * totals the cut names, not against what the answer carries (drive 3, V1).
 */
import type { CloudCut } from '../../core/graph-cloud/cloud';
import type { CloudVisibility } from '../../core/graph-cloud/filters';
import type { PluralText } from '../../core/plural-text.service';

/** The counts shown of total, in the reader's language; null with no cloud drawn (no visibility). */
export function shownCountsText(plural: PluralText, visibility: CloudVisibility | null, cut: CloudCut | null | undefined): string | null {
  if (!visibility) return null;
  const records = cut?.records.total ?? visibility.totalRecords, edges = cut?.edges.total ?? visibility.totalEdges;
  return `${plural.text('graph.cloud.shownRecords', records, { shown: visibility.shownRecords })} · ${plural.text('graph.cloud.shownEdges', edges, { shown: visibility.shownEdges })}`;
}
