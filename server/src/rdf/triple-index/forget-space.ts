/**
 * What the triple index's modules keep in this process for one space, forgotten together when the space is deleted (Q-961 S13h fix 3).
 *
 * ## The question it answers
 *
 * "Which per-space state of the triple index does a deleted space leave in this process?" The planner's counts (`kept-counts.ts`) and the
 * ledger of the writes in flight and of the positions the follower applied (`in-flight.ts`). Each is bounded, but a deleted space has no
 * release or barrier of its own to clean them, so they would take their slots for the life of the process.
 *
 * ## What it prevents
 *
 * A state added to one of those modules and forgotten by none: `lifecycle.ts` (a frozen file) calls this one function, so a new
 * per-space state of the index is added here, never as a line of its own there.
 */
import { forgetKeptCounts } from './kept-counts.js';
import { forgetInFlightLedger } from './in-flight.js';

/** Forget everything the triple index keeps in this process for `spaceId`. */
export function forgetTripleIndexOfSpace(spaceId: string): void {
  forgetKeptCounts(spaceId);
  forgetInFlightLedger(spaceId);
}
