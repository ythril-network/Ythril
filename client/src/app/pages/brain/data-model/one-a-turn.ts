/**
 * Work of a large space cut into parts, one a turn of the page (Q-1121): `count` says how many parts there are, and it goes up by one in each turn
 * until it reaches `limit`. What reads it makes only the parts it counts, so the page paints and answers between two of them.
 *
 * What it prevents: a page that stands still while the panels, the keyboard list and the scene of thousands of types are made in one turn; and a part
 * that arrives after what it belongs to is gone or has been counted anew.
 */
import { effect, type WritableSignal } from '@angular/core';
import { nextTask } from '../../../core/diagram-layout';

/** Called in an injection context, and ends with it. A count set from outside goes on from there. */
export function oneATurn(count: WritableSignal<number>, limit: () => number): void {
  effect((onCleanup) => {
    if (count() >= limit()) return;
    let gone = false;
    onCleanup(() => { gone = true; });
    void nextTask().then(() => { if (!gone) count.update((n) => n + 1); });
  });
}
