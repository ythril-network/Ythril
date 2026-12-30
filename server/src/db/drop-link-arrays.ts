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
 * - **Yes:** the array is the only copy of that link. Nothing of the space is touched, `assertLinkRecords` refuses its link reads, and one
 *   ERROR line names it with the version whose start converts it.
 * - **Yes, and it lies in facts under the name from before 5.0** (`<space>_memories`, left beside `<space>_facts` for a person to merge): the
 *   same, with a line of its own that says to merge first. No conversion reads that collection, so a mark would let the start after the merge
 *   clear those links.
 * - **No:** there is nothing to convert, so it is marked, and needs no start on an older version.
 *
 * ## A marked space
 *
 * Its lists are cleared when every link in them is settled (`brain/listed-links.ts`). One that is not is the only copy of a link: facts were
 * copied into the space after it was converted. Then nothing of the space is cleared, the mark is taken off, and the ERROR line names it with
 * the unconverted ones, whose way out is its own as well.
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
import { CONVERT_LINKS_FIRST } from '../brain/link-labels.js';
import { holdsUnsettledListedLinks } from '../brain/listed-links.js';
import { updateSpace } from '../spaces/spaces.js';
import { LIVE_FILE_ROW } from '../files/live-file-row.js';
import { log, peerList } from '../util/log.js';
import { eachSpace, eachUnit } from '../util/housekeeping-walk.js';
import { declareStep } from '../util/housekeeping-signals.js';
import { MERGE_STEPS_AT, NEW_SUFFIX, OLD_SUFFIX } from './rename-memories-to-facts.js';
import { outsideWriteBound } from './write-bound.js';

/** The step a failed clear is counted and said under. */
const LINK_ARRAY_DROP_STEP = declareStep('Link array drop');

/** The six, written out: they no longer exist anywhere to derive them from. That is the point of this file. */
export const ARRAYS_BY_SUFFIX: Record<string, readonly string[]> = {
  facts: ['entityIds'],
  chrono: ['entityIds', 'memoryIds'],
  files: ['entityIds', 'memoryIds', 'chronoIds'],
};

export interface LinkArrayDropOutcome {
  /** Records cleared, per collection. Absent means the collection had none left. */
  cleared: Record<string, number>;
  /** Spaces left alone because a record still holds a link in an array — the only copy of it. */
  unconverted: string[];
  /** Spaces left alone because their facts under the name from before 5.0 hold a link: the two collections have to be merged first. */
  mergeFirst: string[];
  /**
   * What could not be cleared, with the reason: a collection (`collection` set) or, when the space itself failed, the space.
   * Left as it was, so the next boot retries it; a leftover array is a wrong hash, not wrong data.
   */
  failed: { spaceId: string; collection?: string; reason: string }[];
}

/**
 * Does a record of the collection hold a link in one of `fields`? A deleted file's array does not count: no conversion makes links of it.
 *
 * Outside the housekeeping bound for the reason the clear is (below): the read ends at the first link it finds, and a space that holds none
 * is read whole once and then marked.
 */
async function holdsArrayLinks(name: string, fields: readonly string[], rows: Record<string, unknown> = {}): Promise<boolean> {
  const found = await outsideWriteBound(() => getDb().collection(name).findOne(
    { $or: fields.map(f => ({ [`${f}.0`]: { $exists: true } })), ...rows }, { projection: { _id: 1 } },
  ));
  return found !== null;
}

/**
 * The collection of the space's facts under the name from before 5.0 when a fact in it holds a link, or null. Asked before a space is marked,
 * by a start and by the script: the walk of neither reads that collection.
 */
export async function oldFactsWithLinks(spaceId: string): Promise<string | null> {
  const name = spaceId + OLD_SUFFIX;
  return await holdsArrayLinks(name, ARRAYS_BY_SUFFIX['facts']!) ? name : null;
}

/** Does a record the space serves hold a link in one of the six arrays? */
async function servedRecordsHoldLinks(spaceId: string): Promise<boolean> {
  for (const [suffix, fields] of Object.entries(ARRAYS_BY_SUFFIX)) {
    if (await holdsArrayLinks(`${spaceId}_${suffix}`, fields, suffix === 'files' ? LIVE_FILE_ROW : {})) return true;
  }
  return false;
}

/**
 * Best-effort and idempotent: a second boot finds nothing to clear.
 *
 * It never throws. One space's failure must not stop an instance: a space that could not be asked stays unmarked and refuses its link reads,
 * and a leftover array is a wrong hash, not wrong data.
 */
export async function dropLinkArrays(): Promise<LinkArrayDropOutcome> {
  const out: LinkArrayDropOutcome = { cleared: {}, unconverted: [], mergeFirst: [], failed: [] };
  const db = getDb();

  /*
   * Each space is a walk step and each of its collections a unit (`eachUnit`): a collection that cannot be cleared is
   * reported by name, once per window, and the space's other collections and the next space still run; a timeout or a store
   * that stopped answering ends the space (or the walk) instead of paying a bound per collection.
   */
  const walk = await eachSpace(LINK_ARRAY_DROP_STEP, getConfig().spaces, async (space) => {
    if (space.completeLinkage !== true) {
      if (await oldFactsWithLinks(space.id)) { out.mergeFirst.push(space.id); return; }
      if (await servedRecordsHoldLinks(space.id)) { out.unconverted.push(space.id); return; }
      updateSpace(space.id, { completeLinkage: true });
    } else if (await servedRecordsHoldLinks(space.id) && await outsideWriteBound(() => holdsUnsettledListedLinks(space.id))) {
      // The mark goes before the space is named: the next start, or the script, then treats it as what it is, a space to convert.
      updateSpace(space.id, { completeLinkage: false });
      out.unconverted.push(space.id);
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

  const total = Object.values(out.cleared).reduce((a, b) => a + b, 0);
  if (total > 0) log.info(`drop-link-arrays: cleared the retired link arrays off ${total} record(s)`);
  if (out.unconverted.length > 0) {
    log.error(`${out.unconverted.length} space(s) still hold links in the form from before 5.0, which this version does not convert: `
      + `${peerList(out.unconverted)}. Nothing of them was changed, and their connections cannot be read here. ${CONVERT_LINKS_FIRST}`);
  }
  if (out.mergeFirst.length > 0) {
    log.error(`${out.mergeFirst.length} space(s) hold facts with links under the collection name from before 5.0 (<space>${OLD_SUFFIX}): `
      + `${peerList(out.mergeFirst)}. Nothing of them was changed, and their connections cannot be read here. `
      + `Merge that collection into <space>${NEW_SUFFIX}, remove it and start again; the start then says what is left to convert. ${MERGE_STEPS_AT}`);
  }
  return out;
}
