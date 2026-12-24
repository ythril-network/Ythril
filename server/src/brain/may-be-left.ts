/**
 * Saying which removed records may have left something behind (Q-1141).
 *
 * ## The question it answers
 *
 * *"These records are gone, and the step that removes what named them failed. Which ones does an operator have to look at?"* A removed record cannot be
 * deleted again, so nothing repeats the step, and what still names one is found by this log alone. It therefore names every id, in as many lines as that
 * takes, where another warning names a few and a count.
 */
import { inChunks } from '../util/chunks.js';
import { log, peerList, peerText, NAME_QUOTED } from '../util/log.js';

/** The ids one line names: this many of the longest a list shows (`NAME_QUOTED`) stay under the length one line can have, so none is cut off. */
const IDS_PER_LINE = 15;

/** Warn that `what` happened in the space, naming every one of `ids` and the failure. */
export function sayMayBeLeft(spaceId: string, what: string, ids: readonly string[], err: unknown): void {
  for (const part of inChunks(ids, IDS_PER_LINE)) {
    log.warn(`${what} in '${peerText(spaceId)}', and nothing tries again: ${peerList(part, ', ', { each: NAME_QUOTED })}: ${peerText(err)}`);
  }
}
