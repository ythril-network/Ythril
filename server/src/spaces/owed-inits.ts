/**
 * Which spaces this process owes an init, and which of those wait for a rename or a deletion. The bookkeeping only: the walk that initialises them is
 * `initOwedSpaces` (`lifecycle.ts`).
 *
 * ## What it prevents
 *
 * The reload merges an added space into the config BEFORE it initialises it, so the next reload finds the space in its
 * "before" list and no longer sees it as added. A space whose init threw was therefore never initialised again until a restart,
 * and nothing said so. The debt is kept here, by id, until an init of the space lands; the next reload pays it together with
 * whatever that reload adds (Q-274). In memory only, deliberately: a restart initialises every space (`initAllSpaces`), so
 * what a restart forgets it also repays.
 *
 * ## A space that a rename is taking away
 *
 * An init then would make the collections that have moved anew (Q-1152), so the walk leaves the space out, and the debt FOLLOWS THE SPACE: whatever this
 * start or reload would have made for it (a collection or an index that a new version brought) is made when the rename is over, under the id it has then.
 */
import { getConfig } from '../config/loader.js';
import { log, peerText } from '../util/log.js';
import { spaceActsOfSpace } from './space-act-gauges.js';
import { renameTakesAway, renameTaking } from './space-op-marker.js';

/** The spaces owed an init: added by a reload and not yet initialised, or initialised and failed. */
const owedInit = new Set<string>();

/** The spaces an init walk left out because a rename is taking them away, by old id, each with the new one. */
const leftOutInit = new Map<string, string>();

/** The ids a reload owes an init, in the order they became owed. A copy. */
export function spacesOwedInit(): string[] {
  return [...owedInit];
}

/**
 * Record that these spaces were added to the config and owe an init. Idempotent. `applyConfigFromDisk` calls it as soon as it
 * has the diff, so a reload that throws BEFORE its init step (the built-in space, a pending-op resume) still owes them.
 */
export function markSpacesOwedInit(ids: readonly string[]): void {
  for (const id of ids) owedInit.add(id);
}

/** Note each space that is owed an init and that a rename is taking away, and say so once. */
export function leaveOutWhatARenameTakes(): void {
  for (const id of owedInit) {
    const newId = renameTaking(getConfig(), id)?.newId;
    if (!newId || leftOutInit.get(id) === newId) continue;
    leftOutInit.set(id, newId);
    log.warn(`Space '${peerText(id)}' is not initialised: its rename to '${peerText(newId)}' is not over. It is initialised when the rename has ended.`);
  }
}

/** Is an owed init waiting for a rename? */
export const initsLeftOut = (): boolean => leftOutInit.size > 0;

/** An init beside the deletion of its space makes again what that drops. */
const deletionStands = (id: string): boolean => spaceActsOfSpace(getConfig(), id).some(act => act.kind === 'delete');

/** The spaces an init walk may initialise now. One the config no longer holds owes nothing and is forgotten. */
export function initsDue(): string[] {
  const cfg = getConfig();
  const configured = new Set(cfg.spaces.map(s => s.id));
  for (const id of [...owedInit]) if (!configured.has(id)) owedInit.delete(id);
  leaveOutWhatARenameTakes();
  return [...owedInit].filter(id => !renameTakesAway(cfg, id) && !deletionStands(id));
}

/**
 * The walk initialised these spaces whole (`initSpace` says so itself: one that a rename cut short is not among them and stays owed, also when that rename
 * is over again by now). They are owed no more, but for one that a rename is taking away since. Answers those that landed.
 */
export function initsLanded(ids: readonly string[]): Set<string> {
  leaveOutWhatARenameTakes();
  const landed = new Set(ids.filter(id => !leftOutInit.has(id)));
  for (const id of landed) owedInit.delete(id);
  return landed;
}

/**
 * Make due again each init that waited for a rename which is over by now, however it ended: under the new id once it committed, under the old one when it was
 * moved back or an admin ended it. Answers whether there was one.
 *
 * `ended`: the rename that has just ended. A walk that runs right now can have met its space part way and been told to do nothing, and it looks for a
 * standing rename only when it is through. A space that walk still owes is therefore taken as left out, whatever the walk made of it.
 */
export function initsOfEndedRenamesDue(ended?: { oldId: string; newId: string }): boolean {
  if (ended && owedInit.has(ended.oldId)) leftOutInit.set(ended.oldId, ended.newId);
  const cfg = getConfig();
  let due = false;
  for (const [oldId, newId] of [...leftOutInit]) {
    if (renameTakesAway(cfg, oldId)) continue;
    leftOutInit.delete(oldId);
    if (!cfg.spaces.some(s => s.id === oldId)) { owedInit.delete(oldId); owedInit.add(newId); }
    due = true;
  }
  return due;
}

/** The owed inits a reload must report. One left out for its rename or its deletion is owed too, and no reload can help it before that is over. */
export const initsFailed = (): string[] => [...owedInit].filter(id => !leftOutInit.has(id) && !deletionStands(id));
