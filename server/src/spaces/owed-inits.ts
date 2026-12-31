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
import { getConfig, mutateConfig } from '../config/loader.js';
import { closedNoLonger, closeUntilAsked, spaceNotAskedYet, spacesNotAskedYet, unmarkSpacesNotAsked } from '../config/edit-by-another-hand.js';
import { holdsOldList } from '../db/old-link-lists.js';
import { outsideWriteBound } from '../db/write-bound.js';
import { isStoreSide, storeFailureAnswer } from '../brain/store-failure.js';
import type { WalkResult } from '../util/housekeeping-walk.js';
import { log, peerList, peerText } from '../util/log.js';
import { spaceActsOfSpace } from './space-act-gauges.js';
import { isWorkableSpaceOp, renameTakesAway, renameTaking, standingSpaceOps } from './space-op-marker.js';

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

/**
 * The spaces an init walk may initialise now. One the config no longer holds owes nothing and is forgotten. One that nobody has asked for links from
 * before 5.0 is closed: it stays owed, and the reload that asked it says why it is not served (`askSpacesNotAsked`).
 */
export function initsDue(): string[] {
  const cfg = getConfig();
  const configured = new Set(cfg.spaces.map(s => s.id));
  for (const id of [...owedInit]) if (!configured.has(id)) owedInit.delete(id);
  leaveOutWhatARenameTakes();
  return [...owedInit].filter(id => !renameTakesAway(cfg, id) && !deletionStands(id) && !spaceNotAskedYet(id));
}

/** A space that stays closed after a reload asked it. `cause`: the failure that kept the question from being answered, or its answer from being stored. */
export interface KeptClosed { spaceId: string; renamedTo?: string; cause?: unknown }

/**
 * Ask every space that another hand added for links from before 5.0 ({@link spacesNotAskedYet}), and open those that hold none: marked in config.json and
 * closed no longer, in one step. Answers those that stay closed, each said in the log with the step that ends it; the next reload asks them again.
 *
 * Each is owed an init from here, because a write of the server can have taken it in before the reload looked, which then does not find it as added;
 * `notOwedAnInit` names those that the reload initialises by itself.
 *
 * A deletion that stands is finished whatever its space holds, so that one is not asked. A rename that stands, or whose data moves in this process, brings
 * together what lies under its two ids, so a space it names is asked under both ({@link holdsUnder}). A store that does not answer is asked once and not
 * once per space.
 */
export async function askSpacesNotAsked(notOwedAnInit: readonly string[]): Promise<KeptClosed[]> {
  const kept: KeptClosed[] = [];
  const seen = new Set<string>();
  let storeDown: unknown;
  // The list is read again after each space: a rename gives one a new id, and a write takes the next edit in, while this waits for the database.
  for (let id = nextNotAsked(seen); id !== undefined; id = nextNotAsked(seen)) {
    seen.add(id);
    const cfg = getConfig();
    if (!cfg.spaces.some(s => s.id === id)) { closedNoLonger(id); continue; }
    if (!notOwedAnInit.includes(id)) markSpacesOwedInit([id]);
    if (deletionStands(id) || standingSpaceOps(cfg).some(op => op.type === 'delete' && op.spaceId === id)) continue;
    let rename = renameNaming(id);
    const stays: KeptClosed = { spaceId: id };
    try {
      if (storeDown !== undefined) throw storeDown;
      let holds = await holdsUnder(id, rename);
      // An answer opens only what it is still about: a rename that names the space now and did not when the question began can have moved a list
      // past it. Looked for in the turn that opens the space, with nothing awaited between.
      for (let now = renameNaming(id); !holds && now && (now.spaceId !== rename?.spaceId || now.newId !== rename?.newId); now = renameNaming(id)) {
        rename = now;
        holds = await holdsUnder(id, rename);
      }
      // Closed no longer under this id: opened, or renamed away while it was asked. A further rename can bring it back, closed, so it is met again.
      if (!holds) { openAsked(id); seen.delete(id); continue; }
    } catch (err) {
      if (isStoreSide(err)) storeDown = err;
      stays.cause = err;
    }
    if (rename && rename.newId !== id) stays.renamedTo = rename.newId;
    kept.push(stays);
    log.error(`${whyKeptClosed([stays])}${stays.cause === undefined ? '' : ` ${peerText(stays.cause)}`}`);
  }
  return kept;
}

const nextNotAsked = (seen: ReadonlySet<string>): string | undefined => spacesNotAskedYet().find(id => !seen.has(id));

/** The two ids of a rename. */
interface Renaming { spaceId: string; newId: string }

/** The renames whose data moves in this process right now, whatever `config.json` says: another hand can take the marker and the act out of the file. */
const moving = new Set<Renaming>();

/**
 * Run the move of a rename, to its commit or its end without one. Meanwhile the question takes `spaceId` and `newId` as under a rename. `move` closes
 * the new id itself ({@link closedUnderNewId}) before it ends, so no look falls between the two.
 */
export async function whileARenameMoves<T>(spaceId: string, newId: string, move: () => Promise<T>): Promise<T> {
  const rename = { spaceId, newId };
  moving.add(rename);
  try { return await move(); } finally { moving.delete(rename); }
}

/** The rename that stands, or whose data moves, and names `id`, as the old id or as the new one. */
function renameNaming(id: string): Renaming | undefined {
  const names = (spaceId: string, newId: string): boolean => spaceId === id || newId === id;
  for (const op of standingSpaceOps(getConfig()).filter(isWorkableSpaceOp)) {
    if (op.type === 'rename' && op.newId && names(op.spaceId, op.newId)) return { spaceId: op.spaceId, newId: op.newId };
  }
  return [...moving].find(r => names(r.spaceId, r.newId));
}

/**
 * Does `id` hold a link in an old list; with a rename, does either of its ids? Asked old, new, old: the data moves one way or back while this reads, and
 * what left one id before its read arrived under the other, which is read after that.
 */
function holdsUnder(id: string, rename: Renaming | undefined): Promise<boolean> {
  return outsideWriteBound(async () => {
    for (const asked of rename ? [rename.spaceId, rename.newId, rename.spaceId] : [id]) if (await holdsOldList(asked)) return true;
    return false;
  });
}

/** The space holds nothing old: the row is looked up again by its id and marked, and the space is closed no longer. A save that fails closes it again. */
function openAsked(id: string): void {
  // Renamed while it was asked: the walk meets it under the id it has now.
  if (!spaceNotAskedYet(id)) return;
  try {
    mutateConfig(cfg => {
      const row = cfg.spaces.find(s => s.id === id);
      closedNoLonger(id);
      if (row) row.completeLinkage = true;
    });
  } catch (err) {
    if (getConfig().spaces.some(s => s.id === id)) closeUntilAsked(id);
    unmarkSpacesNotAsked(getConfig());
    throw err;
  }
}

/**
 * Why these spaces are closed and what ends it, in our words: the line of the log and the answer of the reload. It names no start of 6.5, although that
 * converts such links: 6.5 clears them unread in a space whose row carries the mark, which a hand can have copied. A start of this version takes the mark
 * off first and then says the step (`db/old-link-lists.ts`).
 */
export function whyKeptClosed(kept: readonly KeptClosed[]): string {
  const named = (some: readonly KeptClosed[]): string => peerList(some.map(k =>
    `'${peerText(k.spaceId)}'${k.renamedTo ? ` (its rename to '${peerText(k.renamedTo)}' is not finished either)` : ''}`), ', ');
  const holding = kept.filter(k => k.cause === undefined);
  const notAnswered = kept.filter(k => k.cause !== undefined);
  return [
    ...(holding.length > 0 ? [`Links in lists from before 5.0 in ${named(holding)}: no writes are taken there and no links are read. `
      + 'Stop this server and start this version again; if it ends, its last line says what to do.'] : []),
    ...(notAnswered.length > 0 ? [`${named(notAnswered)} could not be asked for links from before 5.0, or the answer could not be stored: `
      + 'no writes are taken there and no links are read. Repair what is reported; the next reload and the next start ask again.'] : []),
  ].join(' ');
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

/** What one pass over the owed spaces did (`initOwedSpaces`, `lifecycle.ts`). */
export interface OwedInitPass {
  /** The concrete spaces the pass tried to initialise, in order. */
  toInit: string[];
  /** The ones whose init landed: no longer owed, marked `building`, and handed to the index confirmation. */
  landed: ReadonlySet<string>;
  /** The init failure of each space that threw. */
  failures: ReadonlyMap<string, unknown>;
  walk: WalkResult<boolean>;
}

/** The status that the audit log gives a space for its failure: the store's own, else a failure of ours. */
const failedStatus = (cause: unknown): number => storeFailureAnswer(cause, 'config reload')?.status ?? 500;
/** The status of a space that the reload asked and does not serve: what it holds is in the way, and no failure. */
const KEPT_CLOSED_STATUS = 409;

/** Audit each space that a reload was to bring in, once, with what became of it: initialised, failed, or kept closed after the question. */
export function auditAddedSpaces({ toInit, landed, failures }: OwedInitPass, keptClosed: readonly KeptClosed[], audit: (spaceId: string, status: number) => void): void {
  for (const id of toInit) {
    if (landed.has(id)) audit(id, 200);
    else if (failures.has(id)) audit(id, failedStatus(failures.get(id)));
    // A space the walk never reached (it stopped, or the space is in quarantine) was not tried: nothing to audit, still owed.
  }
  for (const { spaceId, cause } of keptClosed) audit(spaceId, cause === undefined ? KEPT_CLOSED_STATUS : failedStatus(cause));
}

/**
 * What the one error of a reload says that could not bring in every space: a sentence that names each with its reason, and the failures as its members.
 * Null when all are served. The caller throws it, since only the caller knows what has to run before (`initAddedSpaces`: the re-arm).
 */
export function failureOfAddedSpaces({ toInit, failures, walk }: OwedInitPass, keptClosed: readonly KeptClosed[]): { causes: unknown[]; message: string } | null {
  // Of those this reload was to initialise: a space that a rename gave its new id meanwhile is owed under that id, and the rename's own end initialises it.
  const stillOwed = initsFailed().filter(id => toInit.includes(id));
  if (stillOwed.length === 0 && keptClosed.length === 0) return null;
  const why = walk.storeDown ? ' The database is not answering.' : walk.stalled ? ' The database looks stalled.' : '';
  const said = stillOwed.length === 0 ? []
    : [`Space init failed for ${peerList(stillOwed, ', ')}.${why} ${stillOwed.length === 1 ? 'It is' : 'They are'} initialised again by the next reload.`];
  if (keptClosed.length > 0) said.push(whyKeptClosed(keptClosed));
  return { causes: [...failures.values(), ...keptClosed.flatMap(k => k.cause === undefined ? [] : [k.cause])], message: said.join(' ') };
}
