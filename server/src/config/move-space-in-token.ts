/**
 * Where a space id inside a token goes when the space changes its id or leaves config: the ONE walk a rename, a delete and the proxy
 * migration make (Q-121), so a third place a token names a space is added once and reaches all three.
 *
 * ## The guard a caller cannot drop
 *
 * A list that becomes empty stays an EMPTY list; it is never deleted, and the space-admin `floor` is never touched. Every space
 * and no space are opposite scopes (auth/editor-scope.ts `editorScopeFor`: undefined is every space, `[]` is none), so a token scoped only to a
 * removed space keeps its empty lists and reaches nothing; it is never widened.
 *
 * ## Why it imports nothing
 *
 * The space lifecycle, the rename and the config loader's proxy migration all call it, and they sit in import cycles; a module that
 * imported the config types back would join them (check-i-architecture-dependency-direction counts type imports). It takes the two
 * places a token names a space as a structural shape instead.
 */

/** The two places a token names a space: its rights rows and its space-admin grant. */
export interface NamesSpaces {
  rights?: { perSpace?: Record<string, unknown>; spaceAdmin?: { spaces?: string[] } };
}

/**
 * Move every mention of `fromId` in `token` to `toId`, or remove it when `toId` is `null` (the space left config). Returns whether the
 * token changed.
 *
 * A rename never overwrites a row already at `toId` (that would widen or narrow the token silently; the rename route refuses a
 * `toId` that exists, but a resumed rename reaches here too): the old row is then left where it is, and the boot cleanup strips it
 * once the old id names nothing.
 */
export function moveSpaceInToken(token: NamesSpaces, fromId: string, toId: string | null): boolean {
  let changed = false;
  const perSpace = token.rights?.perSpace;
  // `hasOwn`, never `!== undefined`: an id is any `^[a-z0-9-]+$` word, `constructor` included, and an inherited property is no row.
  if (perSpace && Object.hasOwn(perSpace, fromId)) {
    if (toId === null) {
      delete perSpace[fromId];
      changed = true;
    } else if (!Object.hasOwn(perSpace, toId)) {
      perSpace[toId] = perSpace[fromId];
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
