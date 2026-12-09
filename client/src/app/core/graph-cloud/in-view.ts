/**
 * Which records are "in view" for the side lists and the screen reader (bundle-441, Q-1085 R29; design 5.4, guard G7).
 *
 * ## What it answers
 *
 * - `recordsInView(cloud, scene, cap)`: with a pick, its neighbourhood, the open record first; else the search's matches, in their order;
 *   else the most connected records. The record panel's Neighbourhood list and the screen-reader list read this one array.
 * - `mostConnected(cloud, dot, cap)`: the shown records, most connected first, ties by index, read off the cloud's degree order.
 *
 * ## What it prevents
 *
 * - A list that renders every record of a large space as a button: both answers stop at the cap, {@link IN_VIEW_CAP} by default, inside the
 *   function, so no caller can leave it out.
 * - A hidden record named to a reader who cannot see it: a record the visibility hides is never in the answer, except the open record, which
 *   a filter may hide after it was opened from Relations and which is drawn and named whatever the filter.
 * - A visibility read for the wrong cloud: one that is not one per record throws a `RangeError`.
 */
import { assertPerRecord } from './bitset-length';
import type { GraphCloud } from './cloud';
import type { CloudVisibility } from './filters';
import type { Neighbourhood } from './neighbourhood';

/** The most records a list of what is in view names: the ticket's "most connected" cap, which the user guide states. */
export const IN_VIEW_CAP = 200;

/** What decides the records in view: the picked neighbourhood (or null), the search's matches and the filter's visibility. */
export interface InViewScene {
  readonly hood: Neighbourhood | null;
  readonly matches: ArrayLike<number>;
  readonly visibility: CloudVisibility;
}

/** The shown records of `cloud`, most connected first, ties by index, at most `cap`. */
export function mostConnected(cloud: GraphCloud, dot: Uint8Array, cap = IN_VIEW_CAP): Int32Array {
  assertPerRecord(cloud, dot, 'mostConnected dot');
  const out = new Int32Array(Math.max(0, Math.min(cap, cloud.ids.length)));
  let k = 0;
  for (let j = 0; j < cloud.byDegree.length && k < out.length; j++) {
    const i = cloud.byDegree[j];
    if (dot[i] === 1) out[k++] = i;
  }
  return out.slice(0, k);
}

/** The records in view: the pick's neighbourhood (open record first), else the matches, else the most connected; never a hidden one but the open record; at most `cap`. */
export function recordsInView(cloud: GraphCloud, scene: InViewScene, cap = IN_VIEW_CAP): Int32Array {
  const dot = scene.visibility.dot;
  assertPerRecord(cloud, dot, 'recordsInView visibility.dot');
  const { hood, matches } = scene;
  if (!hood && matches.length === 0) return mostConnected(cloud, dot, cap);
  const limit = Math.max(0, cap);
  const out: number[] = [];
  if (hood) {
    // the members come root first, so the open record leads the list
    for (let k = 0; k < hood.members.length && out.length < limit; k++) {
      const i = hood.members[k];
      if (i === hood.root || dot[i] === 1) out.push(i);
    }
  } else {
    for (let k = 0; k < matches.length && out.length < limit; k++) if (dot[matches[k]] === 1) out.push(matches[k]);
  }
  return Int32Array.from(out);
}
