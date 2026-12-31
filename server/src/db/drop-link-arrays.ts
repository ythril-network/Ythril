/**
 * What a start does with the six link arrays of 4.x: cleared in a space whose links are converted, left alone and named in one that still
 * holds links in them.
 *
 * ## Why undeclaring them is not enough, and the reason is the HASH
 *
 * 5.0 removes `fact.entityIds`, `chrono.entityIds`/`memoryIds` and `file.entityIds`/`memoryIds`/`chronoIds`
 * from the document types, the ingest schemas and every reader. A key already on disk survives all of that:
 * TypeScript describes what the code expects, not what Mongo holds.
 *
 * **And `brain/merkle.ts` hashes facts and chrono entries by EXCLUSION.** `DERIVED_FIELDS` names what is
 * left out and everything else is hashed, so a leftover `entityIds` is still part of a space's hash — for
 * as long as it is there, on whichever instances happen to still have it. Two peers holding identical data,
 * one of which was upgraded from 4.x and one of which was not, would then disagree on every space hash and
 * log `MERKLE_DIVERGENCE` every cycle, permanently, about nothing. The check is advisory, so nothing ever
 * contradicts it — and a permanent false alarm teaches an operator to ignore the one signal that means data
 * really is missing.
 *
 * **Files are the other polarity and need no migration.** `FILE_HASH_PROJECTION` is an INCLUSION list, so
 * dropping the three names from it is enough: a leftover key on a file record is already outside the hash.
 * They are `$unset` here anyway, because a stored field nothing declares is a field the next reader
 * rediscovers.
 *
 * ## Why a boot migration over synced data is allowed here
 *
 * The rule against it exists because a peer on the old build writes the old shape back and the two disagree
 * for ever. That cannot happen: `MIN_PEER_VERSION` derives from our own major, so a 5.0 instance refuses
 * every peer below 5.0.0 at the handshake with a `426`. Every peer runs this same migration over the same
 * fields, so they converge without exchanging anything — the same argument `rekey-memory-kind-to-fact.ts`
 * makes, and it is the argument the peer floor exists to support.
 *
 * ## A space that is not converted
 *
 * The starts of 5.x and 6.x converted every space they could. No start does from 7.0 on, so a space without the mark (`completeLinkage`) is
 * asked one question: does a record of it still hold a link in an array?
 *
 * - **Yes:** the array is the only copy of that link. No link of the space is touched, one ERROR line names it, and the start ends
 *   (`refusalToStart` in `db/old-link-lists.ts`, which has the question as well).
 * - **Yes, and it lies in facts under the name from before 5.0** (`<space>_memories`, left beside `<space>_facts` for a person to merge): the
 *   same, with a line of its own that says to merge first. No conversion reads that collection, so a mark would let the start after the merge
 *   clear those links.
 * - **Yes, and it names a fact that lies only in that collection:** the same line. A conversion would write a link to a fact that the space does
 *   not serve, and mark the space with it. This is asked before the plain question, because its way out is another one.
 * - **No:** there is nothing to convert, so it is marked, and needs no start on an older version.
 *
 * One that could not be asked ends the start as well: nobody knows what it holds. A space whose deletion is registered is asked like any other.
 *
 * `general` is asked also when the settings file does not list it, because the start adds it right afterwards and marks it as converted, on 6.5
 * as here. When it holds such a list, its row is written now, without the mark: then it is an ordinary space to convert, there and here.
 *
 * ## A rename or a deletion that is not finished
 *
 * The start has tried to finish them before this walk. Every entry that stands all the same is answered (`unfinished`), one that waits behind another
 * included, with why it stands and whether a list can depend on it; no later step is said before they are over (`db/old-link-lists.ts`).
 *
 * A rename is asked under both its ids, whether they are listed or marked, and nothing is cleared or marked under them one by one: a link of the one can
 * lie under the other, where no question about a single space finds it. When no rename that names a listed space holds an old list, the space gets the
 * mark it lacks; its lists are cleared by the start after the rename. A deletion is asked by the step of its space, as any space.
 *
 * ## A marked space
 *
 * Its lists are cleared when every link in them is settled (`brain/listed-links.ts`). One that is not is the only copy of a link: facts were
 * copied into the space after it was converted. Then nothing of the space is cleared, the mark is taken off, and it ends the start with the
 * unconverted ones, whose way out is its own as well. When such a link names a fact that lies only under the name from before 5.0, it ends the start
 * with those to merge first instead. Links that the facts under that name hold themselves are not asked of a marked space: nothing reads them, and
 * the start after a merge asks the merged lists.
 *
 * Clearing an unmarked space without asking would lose its links silently, because an empty array and a converted array look identical to
 * everything downstream.
 *
 * ## No tombstone, and no seq bump
 *
 * The record's CONTENT did not change — a field that no longer exists was removed from its storage, and
 * every peer is doing the same thing to the same rows on its own boot. A tombstone would be an instruction
 * to delete something the peer has already handled, and a seq bump would make every record in every space
 * look newer than its copy on a peer that has also migrated it, dragging a full re-pull of the entire
 * corpus behind a change that moved no data.
 */
import { getDb } from './mongo.js';
import { getConfig } from '../config/loader.js';
import type { Config, PendingSpaceOp } from '../config/types.js';
import { holdsUnsettledListedLinks, listsAnUnmergedFact } from '../brain/listed-links.js';
import type { ResumeResult } from '../spaces/held-rename.js';
import { isRetiredSpaceId } from '../spaces/retired-space-id.js';
import { isWorkableSpaceOp, nextSpaceOp, standingSpaceOps, whyARenameIsHeld } from '../spaces/space-op-marker.js';
import { updateSpace } from '../spaces/spaces.js';
import { log, peerList, peerText } from '../util/log.js';
import { eachSpace, eachUnit } from '../util/housekeeping-walk.js';
import { declareStep } from '../util/housekeeping-signals.js';
import { ARRAYS_BY_SUFFIX, formerFactsWithLinks, holdsOldList, servedRecordsHoldLinks, type SpacesNotToServe, type UnfinishedOperation } from './old-link-lists.js';
import { MERGE_STEPS_AT, NEW_SUFFIX, OLD_SUFFIX } from './rename-memories-to-facts.js';
import { outsideWriteBound } from './write-bound.js';

export { ARRAYS_BY_SUFFIX };

/** The step a failed clear is counted and said under. */
const LINK_ARRAY_DROP_STEP = declareStep('Link array drop');

/** Why the start cannot write the row of `general` into a settings file that reserves its id, and what lets it. */
const ID_IS_RESERVED = 'its id stands in "retiredSpaceIds" of config.json, which reserves it: take it out there';

export interface LinkArrayDropOutcome extends SpacesNotToServe {
  /** Records cleared, per collection. Absent means the collection had none left. */
  cleared: Record<string, number>;
  /**
   * What could not be cleared, with the reason: a collection (`collection` set) or, when the space itself failed, the space.
   * Left as it was, so the next boot retries it; a leftover array is a wrong hash, not wrong data.
   */
  failed: { spaceId: string; collection?: string; reason: string }[];
}

/**
 * The facts collection from before 5.0 when it has to be merged into today's before `spaceId` is converted, or null: a fact in it holds a link, or a
 * list of the space names a fact that lies only there. Asked by a start and by the script before either marks a space.
 *
 * Outside the housekeeping bound for the reason the clear is (below), as every question of this walk: the read ends at the first link it finds,
 * and a space that holds none is read whole once and then marked.
 */
export const olderFactsToMerge = (spaceId: string): Promise<string | null> => outsideWriteBound(async () =>
  await formerFactsWithLinks(spaceId) ?? (await listsAnUnmergedFact(spaceId) ? spaceId + OLD_SUFFIX : null));

/** A rename that stands after the start has tried to finish it. */
type StandingRename = PendingSpaceOp & { newId: string };
const names = (op: StandingRename, id: string): boolean => op.spaceId === id || op.newId === id;

/** One step of the walk: a space, or a rename that stands, which is asked under both its ids. */
interface Asked { id: string; completeLinkage?: boolean; rename?: StandingRename }

/** What a start asks: the renames that stand, then every space of the settings file, and `general` also when it is not listed. */
function whatAStartAsks(cfg: { spaces: Config['spaces']; pendingSpaceOp?: PendingSpaceOp }): { renames: StandingRename[]; steps: Asked[] } {
  const renames = standingSpaceOps(cfg).filter((op): op is StandingRename => op.type === 'rename' && isWorkableSpaceOp(op));
  const asked = cfg.spaces.some(s => s.id === 'general') || renames.some(op => names(op, 'general')) ? cfg.spaces : [...cfg.spaces, { id: 'general' }];
  return { renames, steps: [...renames.map(rename => ({ id: rename.spaceId, rename })), ...asked] };
}

/** Why `op` still stands, as a clause: it is held, or the start's resume (`resumed`) stopped at it or at an operation before it. */
function whyItStands(cfg: Config, op: PendingSpaceOp, resumed: ResumeResult | undefined): string {
  if (op.newIdTaken) return `it was interrupted after part of its data had moved, and ${whyARenameIsHeld(op)}`;
  const at = nextSpaceOp(cfg);
  if (!resumed || resumed.completed || !at) return 'it was interrupted';
  const why = peerText(resumed.reason);
  return at === op ? why : `the ${peerText(at.type)} of '${peerText(at.spaceId)}' that stands before it could not be finished: ${why}`;
}

/**
 * Best-effort and idempotent: a second boot finds nothing to clear.
 *
 * It never throws, and it does not end the start: it answers which spaces must not be served, and its caller asks `refusalToStart` of the
 * answer. The other spaces are marked and cleared all the same, so the next start has nothing left to do for them.
 *
 * `resumed`: what the start's resume of the interrupted renames and deletions came to, for the reason of one that still stands.
 */
export async function dropLinkArrays(resumed?: ResumeResult): Promise<LinkArrayDropOutcome> {
  const out: LinkArrayDropOutcome = {
    cleared: {}, unfinished: [], unconverted: [], markStays: [], mergeFirst: [], notAsked: [], markedNotAsked: [], failed: [],
  };
  const db = getDb();
  const cfg = getConfig();
  const { renames, steps } = whatAStartAsks(cfg);
  const renamesOf = (id: string): StandingRename[] => renames.filter(op => names(op, id));
  // Read before the walk, which changes the marks and can end before it came to every space.
  const alone = steps.filter(s => !s.rename && renamesOf(s.id).length === 0).map(s => ({ id: s.id, marked: s.completeLinkage === true }));
  const answered = new Set<string>();
  /** The renames that were asked under both ids, by the answer. */
  const [clean, holding] = [new Set<StandingRename>(), new Set<StandingRename>()];

  /*
   * Each space is a walk step and each of its collections a unit (`eachUnit`): a collection that cannot be cleared is
   * reported by name, once per window, and the space's other collections and the next space still run; a timeout or a store
   * that stopped answering ends the space (or the walk) instead of paying a bound per collection.
   */
  const walk = await eachSpace(LINK_ARRAY_DROP_STEP, steps, async (space: Asked) => {
    if (space.rename) {
      const { spaceId, newId } = space.rename;
      const holds = await outsideWriteBound(() => holdsOldList(spaceId)) || await outsideWriteBound(() => holdsOldList(newId));
      (holds ? holding : clean).add(space.rename);
      return;
    }
    // Asked with its renames, which come first in the walk.
    if (renamesOf(space.id).length > 0) {
      if (space.completeLinkage !== true && renamesOf(space.id).every(op => clean.has(op))) updateSpace(space.id, { completeLinkage: true });
      return;
    }
    const holdsLinks = (): Promise<boolean> => outsideWriteBound(() => servedRecordsHoldLinks(space.id));
    if (space.completeLinkage !== true) {
      const mergeFirst = await olderFactsToMerge(space.id) !== null;
      const holds = !mergeFirst && await holdsLinks();
      answered.add(space.id);
      if (mergeFirst || holds) {
        // Named before the file is written, as below. Called here because the lifecycle module reaches this one.
        (holds ? out.unconverted : out.mergeFirst).push(space.id);
        if (cfg.spaces.some(s => s.id === space.id)) return;
        // The refusal of a reserved id says to purge what it still holds: here that is the links.
        if (isRetiredSpaceId(space.id, cfg)) throw new Error(ID_IS_RESERVED);
        (await import('../spaces/lifecycle.js')).listGeneralSpace();
        return;
      }
      // Null for `general` when it is not listed: the start that adds it marks it.
      if (updateSpace(space.id, { completeLinkage: true }) === null) return;
    } else {
      const mergeFirst = await outsideWriteBound(() => listsAnUnmergedFact(space.id));
      const unsettled = !mergeFirst && await holdsLinks() && await outsideWriteBound(() => holdsUnsettledListedLinks(space.id));
      answered.add(space.id);
      if (mergeFirst || unsettled) {
        // Named before the mark is taken off: a settings file that cannot be written must not lose the name. Without the mark the next start, or
        // the script, treats the space as what it is, one to convert.
        (unsettled ? out.unconverted : out.mergeFirst).push(space.id);
        updateSpace(space.id, { completeLinkage: false });
        return;
      }
    }
    await eachUnit(Object.entries(ARRAYS_BY_SUFFIX), async ([suffix, fields]) => {
      const name = `${space.id}_${suffix}`;
      /*
       * Outside the housekeeping bound, on purpose: this is a whole-collection `updateMany`, once per instance, whose time
       * scales with the data. The bound is for "hung", a per-operation figure of minutes, and a collection large enough to
       * pass it would end the migration at the same point on every boot and never finish. A hung store is still ended by the
       * driver's own server selection, and the next boot retries (idempotent).
       */
      const res = await outsideWriteBound(() => db.collection(name).updateMany(
        { $or: fields.map(f => ({ [f]: { $exists: true } })) },
        { $unset: Object.fromEntries(fields.map(f => [f, ''])) },
      ));
      if (res.modifiedCount > 0) out.cleared[name] = res.modifiedCount;
    }, ([suffix]) => suffix);
    // `whileRenamed`: a space whose rename stands is asked here and nowhere else, and nothing is cleared in it.
  }, { when: 'next boot', whileRenamed: true });
  out.failed = walk.failed.map(f => ({
    spaceId: f.spaceId, ...(f.unit === undefined ? {} : { collection: `${f.spaceId}_${f.unit}` }), reason: f.reason,
  }));
  const whyFailed = (id: string): string | undefined => out.failed.find(f => f.spaceId === id && f.collection === undefined)?.reason;
  const whyNotAsked = (spaceId: string): { spaceId: string; reason: string } =>
    ({ spaceId, reason: whyFailed(spaceId) ?? 'the database stopped answering before it was asked' });
  out.markStays = [...out.unconverted, ...out.mergeFirst].flatMap(spaceId => { const reason = whyFailed(spaceId); return reason === undefined ? [] : [{ spaceId, reason }]; });
  out.notAsked = alone.filter(s => !s.marked && !answered.has(s.id)).map(s => whyNotAsked(s.id));
  out.markedNotAsked = alone.filter(s => s.marked && !answered.has(s.id)).map(s => whyNotAsked(s.id));
  const unfinished = (op: PendingSpaceOp): UnfinishedOperation => {
    const why = whyItStands(cfg, op, resumed);
    if (!isWorkableSpaceOp(op)) return { kind: 'neither', ids: [], reason: why, mayHoldLists: true };
    const andNotAsked = (whyNot: string): string => `${why}; and it is not known whether links from before 5.0 are left under it: ${whyNot}`;
    const rename = renames.find(r => r === op);
    if (rename) {
      const asked = clean.has(rename) || holding.has(rename);
      return { kind: 'rename', ids: [rename.spaceId, rename.newId], reason: asked ? why : andNotAsked(whyNotAsked(rename.spaceId).reason), mayHoldLists: !clean.has(rename) };
    }
    const { spaceId } = op;
    const deleted = (mayHoldLists: boolean, reason = why): UnfinishedOperation => ({ kind: 'deletion', ids: [spaceId], reason, mayHoldLists });
    // Asked with the renames that name its space, else by the step of its space, which one that the file does not list has not.
    const moves = renamesOf(spaceId);
    if (moves.length > 0) return deleted(moves.some(r => !clean.has(r)));
    if (answered.has(spaceId)) return deleted([...out.unconverted, ...out.mergeFirst].includes(spaceId));
    return deleted(true, andNotAsked(alone.some(s => s.id === spaceId) ? whyNotAsked(spaceId).reason : 'the settings file does not list its space'));
  };
  out.unfinished = standingSpaceOps(cfg).map(unfinished);

  const total = Object.values(out.cleared).reduce((a, b) => a + b, 0);
  if (total > 0) log.info(`drop-link-arrays: cleared the retired link arrays off ${total} record(s)`);
  if (out.unconverted.length > 0) {
    log.error(`${out.unconverted.length} space(s) still hold links in the form from before 5.0, which a start of 6.5 converts and this version does not: `
      + `${peerList(out.unconverted)}. No link was converted or removed. The start ends, and its last line says what to do first.`);
  }
  if (out.mergeFirst.length > 0) {
    log.error(`${out.mergeFirst.length} space(s) hold facts with links under the collection name from before 5.0 (<space>${OLD_SUFFIX}), or list a link to a `
      + `fact that is only there: ${peerList(out.mergeFirst)}. No link was converted or removed. `
      + (out.unfinished.length > 0 ? 'The start ends, and its last line says what to do first.'
        : `Merge that collection into <space>${NEW_SUFFIX}, remove it and start again; the start then says what is left to convert. ${MERGE_STEPS_AT}`));
  }
  return out;
}
