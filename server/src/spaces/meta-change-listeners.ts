/**
 * "A space's meta changed from this to that: whoever asked to follow that, now runs" - the one place a follower of a meta CHANGE registers, with
 * the meta before and after the write in hand (Q-1002, design-rev Q1).
 *
 * ## What it prevents
 *
 * A changed usual unit silently changing what every value stored without a unit means, on a door that changes the meta without the planner (a solo
 * PUT, a layer pull, a refused round, leaving a network, a hand edit of the config file). The two writers that hold both metas announce here:
 * `updateSpace` (`spaces/spaces.ts`), the one writer of `space.meta`, and the config reload (`app.ts`), for each space whose meta differs. The
 * follower that starts a unit-stamp run (`unit-stamp-start.ts`) registers from `api/spaces.ts`, so the writer imports none of what it reads and
 * joins no import cycle (as `meta-stored-listeners.ts`, which says only THAT a meta was stored). Only those two announce:
 * `only-the-two-meta-writers-announce-a-meta-change.test.js` holds it.
 *
 * ## What is inside so no caller drops it
 *
 * A listener that throws is isolated from the writer and from the other listeners: a follower's failure never undoes a meta write that already
 * landed. A leaf: it imports nothing but types.
 */
import type { SpaceMeta } from '../config/types.js';

/** What a follower is told: the space, and its effective meta before and after the write (`undefined` for none). */
export type MetaChangedListener = (spaceId: string, before: SpaceMeta | undefined, after: SpaceMeta | undefined) => void;

const listeners: MetaChangedListener[] = [];

/** Register `listener` to run after every meta change of any space. Registered once, at the wiring; never removed. */
export function onSpaceMetaChanged(listener: MetaChangedListener): void {
  listeners.push(listener);
}

/** Tell every registered follower that `spaceId`'s meta changed from `before` to `after`. Never throws: a follower's failure is its own. */
export function announceSpaceMetaChanged(spaceId: string, before: SpaceMeta | undefined, after: SpaceMeta | undefined): void {
  for (const listener of listeners) {
    try { listener(spaceId, before, after); } catch { /* the follower reports its own failures; the write that announced is done */ }
  }
}
