/**
 * Where a space id inside a token goes when the space changes its id or leaves config, and the boot cleanup of ids already dangling.
 *
 * ## What it prevents (Q-121)
 *
 * A token names spaces in two places: its rights rows (`rights.perSpace`) and its space-admin grant (`rights.spaceAdmin.spaces`). A
 * space delete took the space out of config and left both alone, so a space created later under the same id was reached, and
 * administered, by every old token that had named it, with nobody granting it; and the token editor showed rows for a space that did
 * not exist. {@link moveSpaceInToken} is the ONE walk both a rename and a removal make, so a third place a token names a space is
 * added once and reaches both.
 *
 * ## The guard a caller cannot drop
 *
 * A list that becomes empty stays an EMPTY list; it is never deleted, and the space-admin `floor` is never touched. Absent and empty
 * mean opposite things for a token's scope (api/tokens.ts `isEcho`: absent is every space, `[]` is none), so a token scoped only to a
 * removed space keeps its empty lists and reaches nothing; it is never widened.
 *
 * ## Why a boot step may do this
 *
 * Tokens are local config and never replicate, so no peer writes the old shape back. The cleanup runs at boot beside the other token
 * migrations (server/src/index.ts; never on a reload, whose file may omit a space the reload then keeps), changes only ids no space in
 * config carries, and writes only when it changed a token. It is idempotent: a second boot finds nothing and writes nothing.
 */
import type { Config, TokenRecord } from './types.js';
import { log } from '../util/log.js';

/**
 * Move every mention of `fromId` in `token` to `toId`, or remove it when `toId` is `null` (the space left config). Returns whether the
 * token changed.
 *
 * A rename never overwrites a row already at `toId` (that would widen or narrow the token silently; the rename route refuses a
 * `toId` that exists, but a resumed rename reaches here too): the old row is then left where it is, and the boot cleanup strips it
 * once the old id names nothing.
 */
export function moveSpaceInToken(token: TokenRecord, fromId: string, toId: string | null): boolean {
  let changed = false;
  const perSpace = token.rights?.perSpace;
  if (perSpace && perSpace[fromId] !== undefined) {
    if (toId === null) {
      delete perSpace[fromId];
      changed = true;
    } else if (perSpace[toId] === undefined) {
      perSpace[toId] = perSpace[fromId]!;
      delete perSpace[fromId];
      changed = true;
    }
  }
  // The space-admin list names spaces too (Q-58): left on the old id, a renamed space lost its named administrators, and a deleted one
  // handed its administration to whatever space is created next under the id. Rewritten, never duplicated; emptied, never removed.
  const sa = token.rights?.spaceAdmin;
  if (sa && Array.isArray(sa.spaces) && sa.spaces.includes(fromId)) {
    sa.spaces = toId === null || sa.spaces.includes(toId)
      ? sa.spaces.filter(s => s !== fromId)
      : sa.spaces.map(s => (s === fromId ? toId : s));
    changed = true;
  }
  return changed;
}

/** Every space id a token names, in the places {@link moveSpaceInToken} walks. */
function spaceIdsNamedBy(token: TokenRecord): Set<string> {
  const ids = new Set<string>(Object.keys(token.rights?.perSpace ?? {}));
  for (const id of token.rights?.spaceAdmin?.spaces ?? []) ids.add(id);
  return ids;
}

/**
 * Strip from every token the ids no space in `config.spaces` carries, in place. Returns the ids of the tokens it changed and logs how
 * many; the caller persists only when the list is not empty.
 */
export function stripDanglingTokenSpaces(config: Pick<Config, 'spaces' | 'tokens'>): string[] {
  const present = new Set((config.spaces ?? []).map(s => s.id));
  const changed: string[] = [];
  for (const token of config.tokens ?? []) {
    let touched = false;
    for (const id of spaceIdsNamedBy(token)) {
      if (!present.has(id) && moveSpaceInToken(token, id, null)) touched = true;
    }
    if (touched) changed.push(token.id);
  }
  if (changed.length > 0) {
    log.info(`Removed the ids of spaces that no longer exist from ${changed.length} token(s): ${changed.join(', ')}. `
      + 'A space created later under such an id is no longer reached by those tokens.');
  }
  return changed;
}

/**
 * The boot step (server/src/index.ts, after `loadConfig`, never on a reload): strip, and call `save` only when a token changed, so a
 * boot with nothing dangling writes nothing. The write guard is here rather than at the call so no caller can save unconditionally.
 */
export function stripDanglingTokenSpacesOnBoot<C extends Pick<Config, 'spaces' | 'tokens'>>(config: C, save: (config: C) => void): string[] {
  const changed = stripDanglingTokenSpaces(config);
  if (changed.length > 0) save(config);
  return changed;
}
