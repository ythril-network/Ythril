/**
 * Saying which removed records may have left something behind (Q-1141).
 *
 * ## The question it answers
 *
 * *"These records are gone, and the step that removes what named them failed. Which ones does an operator have to look at?"* A removed record cannot be
 * deleted again, so nothing repeats the step, and what still names one is found by this log alone. It therefore names every id, in as many lines as that
 * takes, where another warning names a few and a count. One limit is left: an id longer than any quoted value may be (`LOG_VALUE_MAX`) is cut there.
 */
import { inChunks } from '../util/chunks.js';
import { log, peerList, peerText, NAME_QUOTED } from '../util/log.js';

/** The ids one line names: this many of the longest a list shows (`NAME_QUOTED`) stay under the length one line can have. */
const IDS_PER_LINE = 15;

/** Warn that `what` happened in the space, naming every one of `ids` and the failure. An id longer than a list shows (a peer chooses its ids) gets a line of its own. */
export function sayMayBeLeft(spaceId: string, what: string, ids: readonly string[], err: unknown): void {
  const isLong = (id: string): boolean => peerText(id).length > NAME_QUOTED;
  const lines = [...inChunks(ids.filter(id => !isLong(id)), IDS_PER_LINE), ...ids.filter(isLong).map(id => [id])];
  for (const line of lines) log.warn(`${peerText(what)} in '${peerText(spaceId)}', and nothing tries again: ${peerList(line)}: ${peerText(err)}`);
}
