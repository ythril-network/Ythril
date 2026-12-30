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
 * - **Yes:** the array is the only copy of that link. Nothing of the space is touched, one ERROR line names it, and the start ends
 *   (`refusalToStart` in `db/old-link-lists.ts`, which has the question as well).
 * - **Yes, and it lies in facts under the name from before 5.0** (`<space>_memories`, left beside `<space>_facts` for a person to merge): the
 *   same, with a line of its own that says to merge first. No conversion reads that collection, so a mark would let the start after the merge
 *   clear those links.
 * - **No:** there is nothing to convert, so it is marked, and needs no start on an older version.
 *
 * One that could not be asked, or that an unfinished rename keeps out of the walk, ends the start as well: nobody knows what it holds.
 *
 * ## A marked space
 *
 * Its lists are cleared when every link in them is settled (`brain/listed-links.ts`). One that is not is the only copy of a link: facts were
 * copied into the space after it was converted. Then nothing of the space is cleared, the mark is taken off, and it ends the start with the
 * unconverted ones, whose way out is its own as well.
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
import type { Config } from '../config/types.js';
import { holdsUnsettledListedLinks } from '../brain/listed-links.js';
import { spaceActsOfSpace, spaceActStands } from '../spaces/space-act-runner.js';
import { renameTakesAway } from '../spaces/space-op-marker.js';
import { updateSpace } from '../spaces/spaces.js';
import { log, peerList } from '../util/log.js';
import { eachSpace, eachUnit } from '../util/housekeeping-walk.js';
import { declareStep } from '../util/housekeeping-signals.js';
import { ARRAYS_BY_SUFFIX, formerFactsWithLinks, servedRecordsHoldLinks, type SpacesNotToServe } from './old-link-lists.js';
import { MERGE_STEPS_AT, NEW_SUFFIX, OLD_SUFFIX } from './rename-memories-to-facts.js';
import { outsideWriteBound } from './write-bound.js';

export { ARRAYS_BY_SUFFIX };

/** The step a failed clear is counted and said under. */
const LINK_ARRAY_DROP_STEP = declareStep('Link array drop');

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
 * {@link formerFactsWithLinks} for a walk, by a start and by the script, before a space is marked.
 *
 * Outside the housekeeping bound for the reason the clear is (below), as every question of this walk: the read ends at the first link it finds,
 * and a space that holds none is read whole once and then marked.
 */
export const oldFactsWithLinks = (spaceId: string): Promise<string | null> => outsideWriteBound(() => formerFactsWithLinks(spaceId));

/** Is the space on its way out? The predicate names the first act that stands for a space, so a deletion behind another act is looked up as well. */
const isBeingDeleted = (cfg: Config, id: string): boolean =>
  spaceActStands(cfg, id)?.kind === 'delete' || spaceActsOfSpace(cfg, id).some(act => act.kind === 'delete');

/**
 * The spaces a start asks: every listed one that is not being deleted, and `general` also when it is not listed, because the start adds it right
 * afterwards and marks it as converted.
 */
function spacesAStartAsks(cfg: Config): { id: string; completeLinkage?: boolean }[] {
  const listed = cfg.spaces.filter(s => !isBeingDeleted(cfg, s.id));
  return cfg.spaces.some(s => s.id === 'general') ? listed : [...listed, { id: 'general' }];
}

/**
 * Best-effort and idempotent: a second boot finds nothing to clear.
 *
 * It never throws, and it does not end the start: it answers which spaces must not be served, and its caller asks `refusalToStart` of the
 * answer. The other spaces are marked and cleared all the same, so the next start has nothing left to do for them.
 */
export async function dropLinkArrays(): Promise<LinkArrayDropOutcome> {
  const out: LinkArrayDropOutcome = { cleared: {}, unconverted: [], markStays: [], mergeFirst: [], moving: [], notAsked: [], failed: [] };
  const db = getDb();
  const cfg = getConfig();
  const spaces = spacesAStartAsks(cfg);
  // Read before the walk, which changes the marks: the walk leaves a space out whose rename is not over, and can end before it came to every space.
  const unmarked = spaces.filter(s => s.completeLinkage !== true).map(s => s.id);
  out.moving = unmarked.filter(id => renameTakesAway(cfg, id));
  const answered = new Set(out.moving);

  /*
   * Each space is a walk step and each of its collections a unit (`eachUnit`): a collection that cannot be cleared is
   * reported by name, once per window, and the space's other collections and the next space still run; a timeout or a store
   * that stopped answering ends the space (or the walk) instead of paying a bound per collection.
   */
  const walk = await eachSpace(LINK_ARRAY_DROP_STEP, spaces, async (space) => {
    const holdsLinks = (): Promise<boolean> => outsideWriteBound(() => servedRecordsHoldLinks(space.id));
    if (space.completeLinkage !== true) {
      const former = await oldFactsWithLinks(space.id);
      const holds = former === null && await holdsLinks();
      answered.add(space.id);
      if (former !== null) { out.mergeFirst.push(space.id); return; }
      if (holds) { out.unconverted.push(space.id); return; }
      // Null for `general` when it is not listed: the start that adds it marks it.
      if (updateSpace(space.id, { completeLinkage: true }) === null) return;
    } else if (await holdsLinks() && await outsideWriteBound(() => holdsUnsettledListedLinks(space.id))) {
      // Named before the mark is taken off: a settings file that cannot be written must not lose the name. Without the mark the next start, or
      // the script, treats the space as what it is, one to convert.
      out.unconverted.push(space.id);
      updateSpace(space.id, { completeLinkage: false });
      return;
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
  }, { when: 'next boot' });
  out.failed = walk.failed.map(f => ({
    spaceId: f.spaceId, ...(f.unit === undefined ? {} : { collection: `${f.spaceId}_${f.unit}` }), reason: f.reason,
  }));
  const whyFailed = (id: string): string | undefined => out.failed.find(f => f.spaceId === id && f.collection === undefined)?.reason;
  out.markStays = out.unconverted.flatMap(spaceId => { const reason = whyFailed(spaceId); return reason === undefined ? [] : [{ spaceId, reason }]; });
  out.notAsked = unmarked.filter(id => !answered.has(id)).map(spaceId => ({ spaceId, reason: whyFailed(spaceId) ?? 'the database stopped answering before it was asked' }));

  const total = Object.values(out.cleared).reduce((a, b) => a + b, 0);
  if (total > 0) log.info(`drop-link-arrays: cleared the retired link arrays off ${total} record(s)`);
  if (out.unconverted.length > 0) {
    log.error(`${out.unconverted.length} space(s) still hold links in the form from before 5.0, which a start of 6.5 converts and this version does not: `
      + `${peerList(out.unconverted)}. No record of them was changed. The start ends, and its last line says what to do first.`);
  }
  if (out.mergeFirst.length > 0) {
    log.error(`${out.mergeFirst.length} space(s) hold facts with links under the collection name from before 5.0 (<space>${OLD_SUFFIX}): `
      + `${peerList(out.mergeFirst)}. No record of them was changed. `
      + `Merge that collection into <space>${NEW_SUFFIX}, remove it and start again; the start then says what is left to convert. ${MERGE_STEPS_AT}`);
  }
  return out;
}
