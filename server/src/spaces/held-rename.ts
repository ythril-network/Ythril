/**
 * The end of an interrupted rename that cannot be finished: ended when nothing of it had moved, else HELD until an operator settles it.
 *
 * The rule, and why such a rename is neither finished nor undone, is `space-op-marker.ts`. This is the one place that reaches the verdict: it asks the
 * store what had moved, stores the hold, audits it once and says it once. The resume (`lifecycle.ts`) asks it wherever a rename cannot go on.
 */
import path from 'path';
import type { PendingSpaceOp } from '../config/types.js';
import { getDataRoot, mutateConfig } from '../config/loader.js';
import { getDb } from '../db/mongo.js';
import { bytesPresent } from '../files/stored-bytes.js';
import { logInternalAudit } from '../audit/audit.js';
import { SPACE_RENAME_HELD_OPERATION } from '../audit/middleware.js';
import { log, peerText } from '../util/log.js';
import { warnOnce } from '../util/warn-once.js';
import { clearSpaceOp, END_A_HELD_RENAME, HELD_RENAME_STATUS, holdRename, whyARenameIsHeld } from './space-op-marker.js';

/** What a resume did: finished (or found nothing to do), or did not, and why. `held`: this rename waits for an operator, and no other operation waits for it. */
export type ResumeResult = { completed: true } | { completed: false; reason: string; cause?: unknown; held?: true };

/** Said once per held rename: every later start, reload and space operation meets its marker again. */
const heldSaid = warnOnce<string>();

/**
 * Has an interrupted rename moved nothing yet? True only when every collection under the new name has its twin still standing under the old one, and
 * the files are not under the new name alone. `moveSpaceData` (`rename.ts`) moves whole collections first and the files directory after them, so a
 * collection or a directory standing under the new name only is one it moved.
 *
 * Read it in the doubtful case as "something moved": a collection the other space has and this one never had answers false, and a rename held without
 * need loses nothing, where one ended with data moved would serve it to the other space's readers.
 */
export async function renameMovedNothing(oldId: string, newId: string): Promise<boolean> {
  const names = (await getDb().listCollections({}, { nameOnly: true }).toArray()).map(c => c.name);
  const standing = new Set(names);
  const prefix = `${newId}_`;
  if (names.some(n => n.startsWith(prefix) && !standing.has(`${oldId}_${n.slice(prefix.length)}`))) return false;
  const filesOf = (id: string): string => path.resolve(getDataRoot(), 'files', id);
  return await bytesPresent(filesOf(oldId)) || !(await bytesPresent(filesOf(newId)));
}

/**
 * A rename whose old space left the config, or whose new id was given away: end it when nothing of it had moved, else hold it. `movedJustNow`: its data
 * moved in this very resume. Answers what the resume came to. Never moves anything.
 */
export async function endOrHoldRename(op: PendingSpaceOp & { newId: string }, movedJustNow: boolean): Promise<ResumeResult> {
  const { spaceId, newId } = op;
  const names = `'${peerText(spaceId)}' to '${peerText(newId)}'`;
  if (!op.newIdTaken && !op.mayHaveMoved && !movedJustNow && await renameMovedNothing(spaceId, newId)) {
    mutateConfig(fresh => { clearSpaceOp(fresh, op); });
    log.warn(`The interrupted rename of ${names} is ended: ${whyARenameIsHeld(op)}. Nothing had moved, and the data of '${peerText(spaceId)}' stands under its own name.`);
    return { completed: true };
  }
  if (!op.newIdTaken) {
    let held = false;
    mutateConfig(fresh => { held = holdRename(fresh, op, movedJustNow); });
    if (!held) return { completed: true };
    logInternalAudit({ method: 'RENAME', path: `internal:rename-held:${newId}`, spaceId, operation: SPACE_RENAME_HELD_OPERATION, status: HELD_RENAME_STATUS });
  }
  heldSaid(`${spaceId}\0${newId}`, () => log.error(`The interrupted rename of ${names} is held: part of the data had moved, and ${whyARenameIsHeld(op)}, `
    + 'so it can neither be finished nor undone. Neither space can be renamed, deleted or wiped until an operator has settled which data belongs to which space and '
    + `${END_A_HELD_RENAME}; every other space goes on.`));
  return { completed: false, held: true, reason: `${whyARenameIsHeld(op)}, after part of the data had moved` };
}
