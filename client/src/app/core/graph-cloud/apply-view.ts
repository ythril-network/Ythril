/**
 * The one pipeline a filter change runs (`applyView`), and its tail that a search, a pick or a save runs without closing the open record (`viewOf`) (bundle-441, vet g2 T2; guards G1, G2, G3 and G-walk).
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
import { cloudAlpha, neighbourhood, type CloudAlpha, type Neighbourhood, type WalkDirection } from './neighbourhood';
import { isSearching, searchMatches } from './search';
import { NO_EDGE, NO_PICK, selectionStep } from './selection';

/** What the cloud shows for one filter, search text, pick and depth. */
export interface AppliedView {
  readonly visibility: CloudVisibility;
  /** The shown records whose name holds the search text, most connected first. */
  readonly matches: Int32Array;
  /** A search is set (`isSearching`): with none matching, the lists name no record rather than the most connected. */
  readonly searching: boolean;
  /** The pick after the filter: {@link NO_PICK} when the filter hides it. */
  readonly picked: number;
  /** The picked line after the filter: {@link NO_EDGE} when none is picked or the filter hides it (bundle-443). */
  readonly edge: number;
  /** The pick's neighbourhood over the shown edges, or null with no pick. */
  readonly hood: Neighbourhood | null;
  readonly alpha: CloudAlpha;
}

/**
 * The view of `cloud` after a FILTER change: `filter` applied, `search` typed, `picked` picked and the walk `depth` deep. Only a filter change
 * may close the open record (G1), so only this entry dispatches `hide`.
 */
export function applyView(
  cloud: GraphCloud, filter: CloudFilter, search: string, picked: number, depth: number, edge = NO_EDGE, direction: WalkDirection = 'both',
): AppliedView {
  const visibility = cloudVisibility(cloud, filter);
  const kept = selectionStep({ picked, edge, search }, { kind: 'hide', dot: visibility.dot, edge: visibility.edge });
  return viewOf(cloud, visibility, search, kept.picked, depth, kept.edge, direction);
}

/**
 * The view of `cloud` under a visibility already computed, with no `hide`: what a search keystroke, a pick (from Relations too) and a save
 * run. An open record a filter hides stays open and is drawn (challenge F3; vet g3 S1: a save never closes the panel).
 */
export function viewOf(
  cloud: GraphCloud, visibility: CloudVisibility, search: string, picked: number, depth: number, edge = NO_EDGE, direction: WalkDirection = 'both',
): AppliedView {
  const matches = searchMatches(cloud, search, visibility.dot);
  const hood = picked === NO_PICK ? null : neighbourhood(cloud, picked, depth, visibility.edge, direction);
  const alpha = cloudAlpha(cloud, { visibility, hood, matches, edge });
  return { visibility, matches, searching: isSearching(search), picked, edge, hood, alpha };
}
