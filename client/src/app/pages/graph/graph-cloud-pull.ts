/**
 * Pull forward on the Graph tab (bundle-443, fix round 7: moved out of `GraphCloudComponent`, which the code-size ratchet holds at its limit,
 * along the seam between the pull's state and the tab that draws it): the pill's state, the layout the pull stands on, and the positions it
 * gives each frame.
 *
 * The tab hands `apply` each picture's neighbourhood and visible edges, flies the camera where `apply` says, and asks `settle` for the
 * positions to draw each frame. How far the pull has gone is `CloudMotion`'s.
 *
 * ## What it prevents
 *
 * - A force layout on the page's thread over a neighbourhood too big for it: past `PULL_MEMBER_CAP` the pull is not laid out, `capped` says so
 *   for the bar's note, and the pick is faded and flown to instead.
 * - A pull laid out again, and the camera flown again, for a restyle that changes nothing the layout reads: the same members over the same
 *   visible edges keep the layout and the camera (vet g2 P2).
 * - A layout kept after the pull has gone back: once the pull is back at 0 and no longer moving, `settle` lets go of it.
 */
import { signal } from '@angular/core';
import type { GraphCloud } from '../../core/graph-cloud/cloud';
import {
  PULL_MEMBER_CAP, pullForwardLayout, pulledPositions, sameEdgesAmong, type Neighbourhood, type PullForward,
} from '../../core/graph-cloud/neighbourhood';
import { CloudMotion, sameMembers } from './graph-cloud-motion';

/** What `CloudPull.apply` answers when the pull stands as it was laid out: nothing to lay out and nowhere to fly. */
export const PULL_STANDS = 'stands';

export class CloudPull {
  /** The Pull forward pill is pressed. */
  readonly on = signal(false);
  /** Pull forward is on but the neighbourhood is past `PULL_MEMBER_CAP`: it is faded and flown to instead, and the bar says so. */
  readonly capped = signal(false);
  readonly limit = PULL_MEMBER_CAP;
  private layout: PullForward | null = null;
  /** What `layout` was laid out for: a restyle with the same members over the same visible edges keeps it. */
  private laidFor: { members: Int32Array; edge: Uint8Array } | null = null;

  constructor(private readonly motion: CloudMotion) {}

  toggle(): void { this.on.set(!this.on()); }

  /** Whether a pull is laid out: false while it is off, capped, or let go. */
  get laidOut(): boolean { return this.layout !== null; }

  /**
   * Bring the pull in line with the picture of `hood` over the visible `edge`s of `cloud` laid out in `base`. Answers the positions the camera
   * is to be flown to frame when the pull was laid out anew, `PULL_STANDS` when the layout it already has stands, and null when there is no
   * pull (off, past the cap, or no pick): the pull is then sent back, if it was out.
   */
  apply(cloud: GraphCloud, base: Float32Array, hood: Neighbourhood | null, edge: Uint8Array): Float32Array | typeof PULL_STANDS | null {
    const capped = !!hood && this.on() && hood.members.length > PULL_MEMBER_CAP;
    this.capped.set(capped);
    if (hood && this.on() && !capped) {
      const same = !!this.layout && this.motion.pulledOrPulling && !!this.laidFor && sameMembers(this.laidFor.members, hood.members)
        && sameEdgesAmong(cloud, hood.members, this.laidFor.edge, edge);
      if (same) return PULL_STANDS;
      this.layout = pullForwardLayout(cloud, base, hood, edge);
      this.laidFor = { members: hood.members, edge };
      this.motion.startPull(1);
      return this.layout.local;
    }
    this.laidFor = null;
    if (this.layout) this.motion.startPull(0);
    return null;
  }

  /** The cloud `base` as drawn now: pulled as far as the pull has gone, or as it is with no pull. */
  positions(base: Float32Array): Float32Array {
    return this.layout && this.motion.pullT > 0 ? pulledPositions(base, this.layout, this.motion.pullT) : base;
  }

  /** The positions to draw for a frame in which the pull moved; the layout is let go once the pull is back at 0 and not moving. */
  settle(base: Float32Array): Float32Array {
    const drawn = this.positions(base);
    if (drawn === base && !this.motion.pullMoving) this.layout = null;
    return drawn;
  }

  /** The cloud went: no layout, no note. */
  clear(): void {
    this.layout = null;
    this.laidFor = null;
    this.capped.set(false);
  }
}
