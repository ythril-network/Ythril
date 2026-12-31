/**
 * The write-ahead marker of a space rename or delete (`pendingSpaceOp`): written, cleared and asked here, and nowhere by hand.
 *
 * ## The held rename
 *
 * A rename x to y that was interrupted is finished from its marker. When y was given to another space meanwhile (a hand edit), it cannot be
 * finished: y would be configured twice. If part of x had already moved under y, it cannot be undone either, because x's documents there
 * cannot be told from y's own; and dropping the marker would serve them to y's tokens (Q-1122). Such a rename is HELD: it moves nothing
 * more, and neither x nor y is renamed, deleted or wiped until an operator has settled which data is whose. Every other space goes on.
 *
 * A rename is over when its commit cleared the marker, in the write that gives x's row the new id. So a marker that stands says that nothing was
 * committed, whatever a hand made of the rows of x and y: x gone from the config is held like y given away, never read as "done", and a held
 * rename stays held when either row goes.
 *
 * Neither x nor y is exchanged with a peer meanwhile ({@link renameMovesInto}): y's networks would receive x's documents, and what a peer sent
 * would land among them. That holds while the marker stands, before the verdict too: a refused commit or a failed resume leaves x's documents under
 * y with no verdict stored. y stays open to its own users, who can see what of x had moved: closing it would take a working space from them.
 *
 * ## What is inside so no caller drops it
 *
 * The markers are a LIST with one entry per operation, stored as a chain (`pendingSpaceOp`, then `behind`): several can stand, since a held rename waits
 * for an operator and a hand can edit the file. Two that meet never replace each other: **whoever writes one changes only its own entry**, found by its
 * operation wherever it stands ({@link ownSpaceOp}), in the config the write just read. So an entry an admin removed is never written back from an older
 * copy, and another operation's entry never goes with this one's (Q-1149). Entries that can go on stand first and held ones last, because the resume stops
 * at a held one. A reader asks {@link standingSpaceOps}, never the first entry alone, and a hand-written `delete cfg.pendingSpaceOp` would free x and y
 * without anyone having looked.
 *
 * The verdict is STORED (`newIdTaken`), not judged again at each start: the start after it creates x's missing collections anew, empty, and
 * the rename would then look as if nothing had moved. For the same reason a resume stores that it begins to move (`mayHaveMoved`), before it does.
 */
import type { Config, PendingSpaceOp } from '../config/types.js';
import type { SpaceActEntry } from '../config/types-space-acts.js';
import type { SpaceActStanding } from './space-act-contract.js';
import { spaceIdConfiguredOrRetired } from './space-id-claim.js';
import { peerText } from '../util/log.js';

/** What every door answers an act with that a rename which is not over refuses. */
export const HELD_RENAME_STATUS = 409 as const;

/** Every marker that stands, in the order the resume takes them. */
export function standingSpaceOps(cfg: Pick<Config, 'pendingSpaceOp'>): PendingSpaceOp[] {
  const ops: PendingSpaceOp[] = [];
  for (let op = cfg.pendingSpaceOp; op; op = op.behind) ops.push(op);
  return ops;
}

/** Store `ops` as the chain, those that can go on before the held ones. Each is stored without the `behind` it was read with: the order is the list's. */
function storeSpaceOps(cfg: Config, ops: readonly PendingSpaceOp[]): void {
  let chain: PendingSpaceOp | undefined;
  for (const { behind: _readWith, ...own } of [...ops.filter(op => !op.newIdTaken), ...ops.filter(op => op.newIdTaken)].reverse()) {
    chain = chain ? { ...own, behind: chain } : own;
  }
  if (chain) cfg.pendingSpaceOp = chain;
  else delete cfg.pendingSpaceOp;
}

/** What makes two markers the same operation. */
export type SpaceOpIdentity = Pick<PendingSpaceOp, 'type' | 'spaceId' | 'newId'>;

/** Only a rename is told by its new id: a delete marker written by hand can carry one, and its delete names none. */
const sameSpaceOp = (a: SpaceOpIdentity, b: SpaceOpIdentity): boolean =>
  a.type === b.type && a.spaceId === b.spaceId && (a.type !== 'rename' || a.newId === b.newId);

/** The marker of `op` in `cfg`, wherever it stands, else undefined: the file was read again since `op` was, and a hand may have changed it. */
export function ownSpaceOp(cfg: Pick<Config, 'pendingSpaceOp'>, op: SpaceOpIdentity): PendingSpaceOp | undefined {
  return standingSpaceOps(cfg).find(standing => sameSpaceOp(standing, op));
}

/** Does an operation stand that can go on? A held rename moves nothing, and waits for an operator as long as it takes. */
export const spaceOpUnderWay = (cfg: Pick<Config, 'pendingSpaceOp'>): boolean => standingSpaceOps(cfg).some(op => !op.newIdTaken);

/**
 * The operation the resume takes next: the first that can go on, wherever a hand put it, else the first held rename. A rename goes before the deletion of its
 * own space: that deletion waits for the resume, which would stand aside for it, and neither would ever end.
 */
export function nextSpaceOp(cfg: Pick<Config, 'pendingSpaceOp'>): PendingSpaceOp | undefined {
  const ready = standingSpaceOps(cfg).filter(op => !op.newIdTaken);
  const first = ready[0] ?? cfg.pendingSpaceOp;
  return first?.type === 'delete' ? ready.find(op => op.type === 'rename' && op.spaceId === first.spaceId) ?? first : first;
}

/**
 * Say on the act of the rename `op`, if one is registered, that its marker was written ({@link SpaceActEntry.marked}). Every writer of a rename's marker
 * does, so an act that an older version left owed carries it too once a resume has taken the rename up. Answers whether it changed one.
 */
export function noteMarkerOnAct(cfg: RenameRecords, op: SpaceOpIdentity): boolean {
  if (op.type !== 'rename') return false;
  const acts = (cfg.pendingSpaceActs ?? []).filter(act => act.kind === 'rename' && act.localId === op.spaceId && act.newId === op.newId && !act.marked);
  for (const act of acts) act.marked = true;
  return acts.length > 0;
}

/** Record `op` as the operation under way, in front of every other. The caller saves. */
export function markSpaceOp(cfg: Config, op: PendingSpaceOp): void {
  noteMarkerOnAct(cfg, op);
  storeSpaceOps(cfg, [op, ...standingSpaceOps(cfg).filter(standing => !sameSpaceOp(standing, op))]);
}

/** A marker that names an operation this instance can perform. */
type WorkableSpaceOp = PendingSpaceOp & ({ type: 'delete' } | { type: 'rename'; newId: string });

/** Does `op`, read from a file a hand can edit, name a rename or a delete with its ids as text? */
export function isWorkableSpaceOp(op: PendingSpaceOp): op is WorkableSpaceOp {
  const named = (id: unknown): boolean => typeof id === 'string' && id !== '';
  return named(op.spaceId) && (op.type === 'delete' || (op.type === 'rename' && named(op.newId)));
}

/**
 * Drop every marker that names no operation. Not told by its identity as {@link clearSpaceOp} tells an operation's own: two readings of an id that is no
 * text are never equal, so that end would leave the marker and the resume would meet it for ever.
 */
export function dropUnworkableSpaceOp(cfg: Config): void {
  storeSpaceOps(cfg, standingSpaceOps(cfg).filter(isWorkableSpaceOp));
}

/**
 * `op` is over: clear its marker, every entry of it (a file written by hand can hold two). The caller saves. Any other stays: when `op`'s own is gone
 * already (a second end of it, or a hand that saved an older file), what stands there can be a held rename nobody has settled.
 */
export function clearSpaceOp(cfg: Config, op: SpaceOpIdentity): void {
  storeSpaceOps(cfg, standingSpaceOps(cfg).filter(standing => !sameSpaceOp(standing, op)));
}

/**
 * Store that a resumed rename begins to move, and say whether it may: asked of the config the caller's write just read, because an edit found there (the
 * marker gone, the old space gone, the new id given away) was not seen by the check before it. `false`: nothing stored, and nothing may move on `op`.
 */
export function renameBeginsToMove(cfg: Config, op: SpaceOpIdentity & { newId: string }): boolean {
  const own = ownSpaceOp(cfg, op);
  if (!own || own.newIdTaken || !cfg.spaces.some(s => s.id === op.spaceId) || spaceIdConfiguredOrRetired(cfg, op.newId)) return false;
  own.mayHaveMoved = true;
  noteMarkerOnAct(cfg, op);
  return true;
}

/**
 * Store the verdict that `op` is held. `movedJustNow`: its data moved in this very resume, so it is held also when the edit that gave its new id away
 * dropped the marker too. `false`: the marker is gone and nothing moved since, so an operator ended it and there is nothing to hold.
 */
export function holdRename(cfg: Config, op: PendingSpaceOp, movedJustNow: boolean): boolean {
  const own = ownSpaceOp(cfg, op);
  if (!own && !movedJustNow) return false;
  markSpaceOp(cfg, { ...(own ?? op), newIdTaken: true });
  return true;
}

/**
 * May a rename whose data moved NOT commit on `cfg`, as its write just read it? Its new id was given away, or its old space is gone while its marker
 * stands or while no space has the new id either. Only a row that carries the new id, with the marker gone, says that the rename was finished.
 */
export function renameMayNotCommit(cfg: Config, op: SpaceOpIdentity & { newId: string }): boolean {
  const has = (id: string): boolean => cfg.spaces.some(s => s.id === id);
  return has(op.spaceId) ? spaceIdConfiguredOrRetired(cfg, op.newId) : ownSpaceOp(cfg, op) !== undefined || !has(op.newId);
}

/**
 * A rename that moved data ends without a commit and not moved back whole: its marker stands and says so, also when an edit dropped it during the move.
 * Without `mayHaveMoved` the start that creates x's collections anew, empty, would find nothing moved and end the rename. A marker that went with x's row
 * while y has one is the other mover's commit: that rename is over, and a marker written now would close y for nothing. Answers whether the marker stands:
 * a caller that says "repeat the rename" of one that is over sends an admin after a space that is not there.
 */
export function keepMovedRename(cfg: Config, op: PendingSpaceOp & { newId: string }): boolean {
  const own = ownSpaceOp(cfg, op);
  if (!own && !cfg.spaces.some(s => s.id === op.spaceId) && cfg.spaces.some(s => s.id === op.newId)) return false;
  noteMarkerOnAct(cfg, op);
  if (own) own.mayHaveMoved = true;
  else storeSpaceOps(cfg, [...standingSpaceOps(cfg), { ...op, mayHaveMoved: true }]);
  return true;
}

/**
 * Is `id` the OLD id of a rename that is not over, running, failed or held? Then what is missing of its collections has moved, and creating one anew puts
 * an empty collection in the way: the store moves nothing onto a collection that stands, so the rename could neither end nor be moved back (Q-1152). An
 * index build creates its collection too, so whatever can create one asks this first, where it creates: `initSpace` and the builders of
 * `space-indexes.ts`. A caller that is told so does nothing and reports no failure; the start's part is done when the rename is over (`lifecycle.ts`).
 * The new id is not asked about: when it is configured, as after a hold, it is a working space of its own.
 */
export const renameTakesAway = (cfg: Pick<Config, 'pendingSpaceOp'> | null, id: string): boolean => cfg !== null && renameTaking(cfg, id) !== undefined;

/** That rename: it says which id the space will have. */
export const renameTaking = (cfg: Pick<Config, 'pendingSpaceOp'>, id: string): PendingSpaceOp | undefined =>
  standingSpaceOps(cfg).find(op => op.type === 'rename' && op.spaceId === id);

/** Does the marker of a deletion of `id` stand? */
export const deletionMarked = (cfg: Pick<Config, 'pendingSpaceOp'>, id: string): boolean =>
  standingSpaceOps(cfg).some(op => op.type === 'delete' && op.spaceId === id);

/** The two ids of the rename whose marker stands and names `id`, as the old id or as the new one. */
export function markedRenameNaming(cfg: Pick<Config, 'pendingSpaceOp'>, id: string): { spaceId: string; newId: string } | undefined {
  for (const op of standingSpaceOps(cfg).filter(isWorkableSpaceOp)) {
    if (op.type === 'rename' && (op.spaceId === id || op.newId === id)) return { spaceId: op.spaceId, newId: op.newId };
  }
  return undefined;
}

/** Where a rename that is not over is recorded: its marker, and its registered act. */
type RenameRecords = Pick<Config, 'pendingSpaceOp' | 'pendingSpaceActs'>;

/** The registered renames that are not over. The commit gives the act the new id as its own, so an act whose two ids are one is a rename that is over. */
function renameActs(cfg: RenameRecords): (PendingSpaceOp & { moving: boolean; marked: boolean })[] {
  return (cfg.pendingSpaceActs ?? []).flatMap(act => (act.kind === 'rename' && act.newId && act.newId !== act.localId
    ? [{ type: 'rename' as const, spaceId: act.localId, newId: act.newId, startedAt: act.registeredAt, moving: act.state === 'running', marked: act.marked === true }] : []));
}

/** Did an admin end the rename of this act: owed, marked once, and its marker is gone? It closes its space until it has run again, which ends it. */
export const renameActEnded = (cfg: RenameRecords, act: SpaceActEntry): boolean =>
  act.kind === 'rename' && act.state === 'owed' && act.marked === true && act.newId !== undefined && act.newId !== act.localId
    && !ownSpaceOp(cfg, { type: 'rename', spaceId: act.localId, newId: act.newId });

/**
 * Refuse a restore while any rename is not over, in the widest sense: marked, held or not, or registered in any state, one that waits its turn included.
 * A restore replaces the whole database: the backup knows a space by its old id and no folder that had moved, and a rename that waits would run on what
 * the restore put there.
 */
export function refuseRestoreWhileRenameStands(cfg: RenameRecords): void {
  const standing = standingSpaceOps(cfg).find(op => op.type === 'rename') ?? renameActs(cfg)[0];
  if (standing) throw new SpaceHeldByRenameError(standing, 'restore a backup');
}

/**
 * The rename whose data can stand under `id`, its new one: marked, held or not, or moving data now while an edit of config.json dropped its marker. An act
 * that waits its turn has moved nothing, and another rename can have given `id` to a space in good order meanwhile. An owed act without a marker was
 * ended by the admin: every failed attempt that left data moved stores its marker ({@link keepMovedRename}).
 */
function renameInto(cfg: RenameRecords, id: string): PendingSpaceOp | undefined {
  return standingSpaceOps(cfg).find(op => op.type === 'rename' && op.newId === id) ?? renameActs(cfg).find(op => op.moving && op.newId === id);
}

/**
 * Can data of another space stand under `id` because a rename into it is not over? Then no peer may exchange it. A rename configures its new id only in
 * the write that ends it, so this never closes the space of a rename that went well.
 */
export function renameMovesInto(cfg: RenameRecords, id: string): boolean {
  return renameInto(cfg, id) !== undefined;
}

/**
 * Does a rename that is not over name `id`, as its old or its new one, registered or marked? It owns both: nothing may drop what stands there (a purge),
 * and no space may be created there: the create would meet that data, and a refused rename's move back would run over the new space's documents.
 */
export function renameNames(cfg: RenameRecords, id: string): boolean {
  return [...standingSpaceOps(cfg).filter(op => op.type === 'rename'), ...renameActs(cfg)].some(op => op.spaceId === id || op.newId === id);
}

/** A marker as the runner's predicate answers it (`spaceActStands`): it closes its space whole, and has no entry of its own. */
export function markerStanding(op: PendingSpaceOp): SpaceActStanding {
  return { entryId: '', kind: op.type, types: 'all', state: 'running', ...(op.newId ? { newId: op.newId } : {}) };
}

/**
 * How an admin ends one held rename: its own entry only, since another operation can stand behind it. A start that ends because a link from before 5.0 can
 * depend on the rename (`db/old-link-lists.ts`) logs this too, and its last line says to leave the entry: the exception keeps the two from contradicting.
 */
export const END_A_HELD_RENAME = 'removed the entry of this rename from "pendingSpaceOp" in config.json (an entry under its "behind" is another operation and takes its place; '
  + 'while the last line of a start says to leave the entry, leave it)';

/** What made an interrupted rename impossible to finish, as a clause of a sentence. */
export const whyARenameIsHeld = (op: PendingSpaceOp): string =>
  `'${peerText(op.newId ?? '')}' was given to another space or '${peerText(op.spaceId)}' left the config since`;

/**
 * A rename, delete or wipe of a space a rename that is not over names, or a restore of the whole instance while one stands. A held rename's refusal only an operator can lift, and the sentence says how;
 * any other rename still ends by itself, so its sentence says to wait and never to edit the config under it.
 */
export class SpaceHeldByRenameError extends Error {
  override readonly name = 'SpaceHeldByRenameError';
  constructor(op: PendingSpaceOp, attempted: string) {
    const rename = `Cannot ${attempted}: a rename of '${peerText(op.spaceId)}' to '${peerText(op.newId ?? '')}'`;
    super(op.newIdTaken
      ? `${rename} was interrupted after part of its data had moved, and ${whyARenameIsHeld(op)}. Neither space can be renamed, deleted or wiped until `
        + `an instance admin has settled which data belongs to which space and ${END_A_HELD_RENAME}.`
      : `${rename} is not over, and data of '${peerText(op.spaceId)}' can stand in '${peerText(op.newId ?? '')}'. Try again once the rename has ended; `
        + 'an interrupted one is taken up again by the next rename or deletion of a space, or by a restart.');
  }
}

/**
 * Why `attempted` (a sentence part: "rename space 'x'") may not touch `ids` now, or null. A value the caller throws or answers `409` with: every
 * door that renames, deletes or wipes asks it before anything is registered, and the act's own body asks it again.
 */
export function heldRenameRefusal(cfg: Pick<Config, 'pendingSpaceOp'>, ids: readonly string[], attempted: string): SpaceHeldByRenameError | null {
  const held = standingSpaceOps(cfg).find(op => op.newIdTaken && (ids.includes(op.spaceId) || (op.newId !== undefined && ids.includes(op.newId))));
  return held ? new SpaceHeldByRenameError(held, attempted) : null;
}

/** {@link heldRenameRefusal}, thrown. */
export function refuseWhileRenameHeld(cfg: Pick<Config, 'pendingSpaceOp'>, ids: readonly string[], attempted: string): void {
  const held = heldRenameRefusal(cfg, ids, attempted);
  if (held) throw held;
}

/**
 * The rename that took part of `id`'s data away and is not over: marked, or registered and marked once ({@link SpaceActEntry.marked}), so it counts until
 * its act has ended also when an admin took the marker away. One that waits its turn has moved nothing.
 */
function renameOutOf(cfg: RenameRecords, id: string): PendingSpaceOp | undefined {
  return standingSpaceOps(cfg).find(op => op.type === 'rename' && op.spaceId === id) ?? renameActs(cfg).find(op => op.marked && op.spaceId === id);
}

/**
 * Refuse a wipe of `spaceId` while a held rename names it, or while any rename that is not over moves into it or out of it. A rename and a delete resume
 * the marker first, so they meet a verdict; a wipe does not. Into it: a refused commit whose move back failed leaves another space's documents here without
 * a verdict. Out of it: the wipe would empty what is left and answer success, and the documents that had moved are there again once the rename ends (Q-1153).
 *
 * `renameRuns`: a door asks while the rename's own body runs. The wipe is then registered behind it, follows the space to its new id and empties it whole.
 * The wipe's body never says so: no other body of the space runs beside it, so a marker it meets is of a rename that failed.
 */
export function refuseWipeWhileRenameStands(cfg: RenameRecords, spaceId: string, { renameRuns = false }: { renameRuns?: boolean } = {}): void {
  const attempted = `wipe space '${spaceId}'`;
  refuseWhileRenameHeld(cfg, [spaceId], attempted);
  const standing = renameInto(cfg, spaceId) ?? (renameRuns ? undefined : renameOutOf(cfg, spaceId));
  if (standing) throw new SpaceHeldByRenameError(standing, attempted);
}
