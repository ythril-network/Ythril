/**
 * The files whose record stands here while a deletion refuses the content that a member offers: named in the log, once for each list of them.
 *
 * ## What it prevents
 *
 * A file that is listed and cannot be opened, while every cycle ends well and nothing names it. The state itself is right: a person deleted the file here,
 * and a member sent its record again (`files/tombstone-shadow.ts`, `deletionSpeaksAgainstRecordHere`). So it is said, and nothing is repaired.
 *
 * ## Once for each list
 *
 * A member can offer any number of such files in every cycle. A line for each path would come again as soon as the oldest path was forgotten, so what is
 * remembered is one digest of the whole list for each space and member. The line comes again when the list is another one, and when it was empty in between.
 */
import { log, peerList, peerText } from '../util/log.js';
import { sha256Hex } from '../util/sha256-hex.js';
import { warnOnce } from '../util/warn-once.js';

const said = warnOnce<string>();

/** The most paths one line names. */
const NAMED = 20;

/** `paths`: every such file among the ones that `member` offered in this cycle. */
export function sayFilesWithoutContent(
  spaceId: string, member: { readonly instanceId: string; readonly label?: string | undefined }, paths: readonly string[],
): void {
  const key = JSON.stringify([spaceId, member.instanceId]);
  if (paths.length === 0) { said.forget(key); return; }
  const sorted = [...paths].sort();
  said(key, () => log.warn(`File sync with ${peerText(member.label ?? member.instanceId)}: space '${peerText(spaceId)}': ${sorted.length} file(s) are listed `
    + `here without their content, which counts as deleted here: ${peerList(sorted, ', ', { count: NAMED })}. `
    + 'To have one here again, upload it here, or change it where it still lies.'), sha256Hex(JSON.stringify(sorted)));
}
