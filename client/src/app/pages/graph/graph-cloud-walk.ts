/**
 * Which way the Graph tab walks from a pick, and whether every dot is named (bundle-443, Q-1092; design revision 2: C-F3, C-F4): the state
 * behind the Direction and Labels pills and the Outbound and Inbound pills, kept out of `GraphCloudComponent`, which the code-size ratchet
 * holds at its limit.
 *
 * ## What it prevents
 *
 * - A walk that goes nowhere: Outbound and Inbound both off would light the pick alone. The last one pressed refuses to go off here, in the
 *   state, so no template, key or later caller can switch it off; the pill says so (`locked`), aria-disabled with a tooltip.
 * - A direction left over from the pills while Direction is off: `direction` is 'both' whenever Direction is off, whatever they last said.
 */
import { computed, signal } from '@angular/core';
import type { WalkDirection } from '../../core/graph-cloud/neighbourhood';

/** What changed: the walk (a new neighbourhood and its picture) or only the names drawn. */
export type WalkChange = 'walk' | 'labels';

export class CloudWalk {
  /** Direction: the lines drawn from start to end, and the walk one way as Outbound and Inbound say. */
  readonly on = signal(false);
  readonly out = signal(true);
  readonly in = signal(true);
  /** Labels: every drawn dot named, most connected first, up to the labels' cap. */
  readonly labelsAll = signal(false);
  /** The way the walk goes from a pick. */
  readonly direction = computed<WalkDirection>(() => (!this.on() || (this.out() && this.in()) ? 'both' : this.out() ? 'out' : 'in'));

  /** `changed` is told after every change, with what it touched. */
  constructor(private readonly changed: (what: WalkChange) => void) {}

  toggleOn(): void { this.on.set(!this.on()); this.changed('walk'); }

  toggleLabels(): void { this.labelsAll.set(!this.labelsAll()); this.changed('labels'); }

  /** Whether `way` is the one pill still pressed, which cannot be switched off. */
  locked(way: 'out' | 'in'): boolean { return way === 'out' ? this.out() && !this.in() : this.in() && !this.out(); }

  /** Outbound or Inbound pressed: switched, unless it is the last one on. */
  toggle(way: 'out' | 'in'): void {
    if (this.locked(way)) return;
    const s = way === 'out' ? this.out : this.in;
    s.set(!s());
    this.changed('walk');
  }
}
