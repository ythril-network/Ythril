/**
 * The one pipeline a filter, a search or a pick change runs (bundle-441, vet g2 T2; guards G1, G2, G3 and G-walk).
 *
 * ## What it answers
 *
 * `applyView(cloud, filter, search, picked, depth)`: the filter's visibility, the search's matches among the shown records, the pick after
 * the filter (cleared when the filter hides it), the pick's neighbourhood walked over the shown edges, and the alphas of every dot and line.
 * Pure: the Graph tab and the budget spec make the same call.
 *
 * ## What it prevents
 *
 * A step of the pipeline left out or run in the wrong order at one of the tab's call sites: a filter that hides the pick but leaves it open
 * (G1), a match among hidden records (G2), a hidden dot drawn or picked (G3), a walk across a hidden edge (G-walk). Each step takes the
 * previous one's answer, here, in one order; the pick is cleared through the selection reducer's own `hide` event, so the rule is the
 * reducer's and not a copy of it.
 */
import type { GraphCloud } from './cloud';
import { cloudVisibility, type CloudFilter, type CloudVisibility } from './filters';
import { cloudAlpha, neighbourhood, type CloudAlpha, type Neighbourhood } from './neighbourhood';
import { searchMatches } from './search';
import { NO_PICK, selectionStep } from './selection';

/** What the cloud shows for one filter, search text, pick and depth. */
export interface AppliedView {
  readonly visibility: CloudVisibility;
  /** The shown records whose name holds the search text, most connected first. */
  readonly matches: Int32Array;
  /** The pick after the filter: {@link NO_PICK} when the filter hides it. */
  readonly picked: number;
  /** The pick's neighbourhood over the shown edges, or null with no pick. */
  readonly hood: Neighbourhood | null;
  readonly alpha: CloudAlpha;
}

/** The view of `cloud` with `filter` applied, `search` typed, `picked` picked and the walk `depth` deep. */
export function applyView(cloud: GraphCloud, filter: CloudFilter, search: string, picked: number, depth: number): AppliedView {
  const visibility = cloudVisibility(cloud, filter);
  const kept = selectionStep({ picked, search }, { kind: 'hide', dot: visibility.dot }).picked;
  const matches = searchMatches(cloud, search, visibility.dot);
  const hood = kept === NO_PICK ? null : neighbourhood(cloud, kept, depth, visibility.edge);
  const alpha = cloudAlpha(cloud, { visibility, hood, matches });
  return { visibility, matches, picked: kept, hood, alpha };
}
