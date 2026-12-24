/**
 * "Make an edit from the record as it is, write it only while the record is still that one, and otherwise make it again" — the one loop of a
 * local edit (bundle-81, design rev 8 §1a, decision 14; Q-1207).
 *
 * ## The question it answers
 *
 * A local edit reads the record, merges what the caller sent into it, stamps a version above the stored one, and writes. Another write can land
 * at any point between that read and the write. Until Q-1207 only the version was read again before the write, so the write matched the newer
 * record and replaced it with a merge that had never seen it: both callers were told that their edit is stored, and one of them was wrong.
 *
 * So the record's {@link RecordMark} is read FIRST ({@link editFromMark}), then the whole edit runs, and its write ({@link writeAtReadVersion})
 * matches only the record that still carries that mark. An edit that reads the record after the mark was taken may see a newer one; its write
 * then misses, and nothing wrong is stored. On a miss:
 *
 *  - **the edit is made again**, from its first read, at most {@link MAX_ATTEMPTS} times with a short random wait between, and then refused with
 *    `RecordWriteRaceLost` (`409 write_race_lost`). Each new start is counted `ythril_brain_write_seq_total{outcome="collision"}`;
 *  - **with `If-Match`**, a record of another version is the caller's precondition refusal at once (`null`, counted `refused`). One that was
 *    touched and kept its version (a cleared text, a synced body that won a tie) still has the version the caller named, so the edit is made again;
 *  - **a record that is gone** is `null`, the route's 404.
 *
 * ## What it prevents, and what is inside so no caller drops it
 *
 * The stamp, the landing hold and the write are one attempt, and the mark is the write's own filter ({@link AtReadVersion}), so there is no window
 * between a check and the write. The ceiling refusal (`RecordVersionAtCeiling`) comes from the stamp, before anything is written. An unresolved
 * version is read-only, and every mark refuses one ({@link markOf}, Q-624 §8).
 */
import type { ClientSession } from 'mongodb';
import { versionsFor, type VersionAllocation } from '../util/version-stamp.js';
import { withLandingStamp, localRow, type LocalLanding } from '../sync/record-position-stream.js';
import { countBrainWriteSeq } from '../metrics/brain-write-count.js';
import type { BrainCollection } from '../config/types.js';
import { col, asFilter } from '../db/mongo.js';
import { atReadSeq, readSeqOf } from '../db/at-read-seq.js';
import { outsideWriteBound, withinWriteBound } from '../db/write-bound.js';
import { spaceCollection } from '../db/space-collection.js';
import { backoffDelayMs } from '../util/backoff.js';
import { RecordWriteRaceLost } from '../util/errors.js';
import { refuseForkEdit } from './forks.js';

/**
 * How many times an edit is made before it is refused. An edit loses a try only to another write that landed, so this is also how many writers of
 * one record can meet without a refusal.
 */
export const MAX_ATTEMPTS = 8;
/** The wait before a new start: from this, doubling, with jitter, up to the cap. Writers who met once must not meet in step again. */
const FIRST_WAIT_MS = 5;
const LONGEST_WAIT_MS = 100;

/** The stored fields that tell one state of a record from another. */
type MarkedRow = { _id: string; seq?: number; pos?: number; contentRedacted?: boolean; properties?: unknown; forkOf?: string };

/**
 * The state of a stored record that an edit was made from.
 *
 * `seq` alone does not tell: a sync can put another body at the same version (it takes a new `pos`), the retention pass clears a chrono entry's text
 * in place (`contentRedacted`), and the repair that fills a file's details sets its `properties` in place.
 */
export interface RecordMark {
  readonly id: string;
  readonly part: BrainCollection;
  /** The version the row carries, or `null` for a row without one. */
  readonly seq: number | null;
  /** Matches the row while it is still the one that was read. */
  readonly filter: Record<string, unknown>;
}

/**
 * The mark of a row the caller holds, for an edit that was made from that row. A row read through the doors' projection carries no `pos`, and then
 * the mark does not ask for one: {@link readMark}, taken before the row is read, does.
 */
export function markOf(part: BrainCollection, row: MarkedRow): RecordMark {
  refuseForkEdit(part, row);
  const seq = readSeqOf(row as unknown as Record<string, unknown>);
  const asked: Record<string, unknown>[] = [atReadSeq(row._id, seq)];
  if (row.pos !== undefined) asked.push({ pos: row.pos });
  if (part === 'chrono') asked.push({ contentRedacted: row.contentRedacted === true ? true : { $ne: true } });
  if (part === 'files') asked.push(row.properties === undefined ? { properties: { $exists: false } } : sameProperties(row.properties));
  return { id: row._id, part, seq, filter: { $and: asked } };
}

/**
 * The stored `properties` are these, compared as a SET of pairs and never as one object: the driver hands an object back with its number-like
 * names first, so a stored `{ b, 2 }` would never equal itself again. `$literal`: a name or a text that starts with `$` is data.
 *
 * A row that a peer or an old writer left can hold a list or a text there. It is compared whole, and the pairs of a stored value are only asked for
 * inside `$cond`, which alone promises not to evaluate the other branch: `$objectToArray` of a text ends the write with an error.
 */
function sameProperties(properties: unknown): Record<string, unknown> {
  if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) {
    return { $expr: { $eq: ['$properties', { $literal: properties }] } };
  }
  return {
    $expr: {
      $cond: [
        { $eq: [{ $type: '$properties' }, 'object'] },
        { $setEquals: [{ $objectToArray: '$properties' }, { $literal: Object.entries(properties).map(([k, v]) => ({ k, v })) }] },
        false,
      ],
    },
  };
}

/** The mark of the record as it is stored now, or `null` when there is none. */
export async function readMark(spaceId: string, part: BrainCollection, id: string): Promise<RecordMark | null> {
  const row = await col<MarkedRow>(spaceCollection(spaceId, part)).findOne(asFilter<MarkedRow>({ _id: id }),
    { projection: { seq: 1, pos: 1, contentRedacted: 1, forkOf: 1, ...(part === 'files' ? { properties: 1 } : {}) } }) as MarkedRow | null;
  if (row === null) return null;
  const mark = markOf(part, row);
  return row.pos === undefined ? { ...mark, filter: { $and: [mark.filter, { pos: { $exists: false } }] } } : mark;
}

/**
 * A write matched nothing: the record is no longer the one the edit was made from. {@link againWhenMoved} makes the edit again. It IS the refusal of
 * a write that lost its race, so one that no loop catches is answered as that and never as a fault.
 */
export class RecordMoved extends RecordWriteRaceLost {
  constructor(id: string) { super(id, 1); }
}

/** How a loop ends, when not by an attempt that lands. */
export interface AgainOptions<T> {
  /** Asked after each miss: an answer ends the loop with it, because a new start could only find the same. */
  settled?: () => Promise<{ answer: T } | undefined>;
  /** The refusal after the last try, for a writer that has stored something else by then. */
  refusal?: (id: string, tries: number) => RecordWriteRaceLost;
}

/** Run `attempt`, and again when it throws {@link RecordMoved}; refused after {@link MAX_ATTEMPTS}. */
export async function againWhenMoved<T>(
  part: BrainCollection, attempt: () => Promise<T>,
  { settled, refusal = (id, tries) => new RecordWriteRaceLost(id, tries) }: AgainOptions<T> = {},
): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await attempt();
    } catch (err) {
      if (!(err instanceof RecordMoved)) throw err;
      const end = await settled?.();
      if (end !== undefined) return end.answer;
      if (tries >= MAX_ATTEMPTS) throw refusal(err.id, tries);
    }
    countBrainWriteSeq(part, 'collision');
    await new Promise(resolve => setTimeout(resolve, backoffDelayMs(tries - 1, FIRST_WAIT_MS, LONGEST_WAIT_MS)));
  }
}

/**
 * Make one record's edit from its mark, and again from the new one when the record moved. `edit` reads the record itself, AFTER the mark was
 * taken, and hands the mark to {@link writeAtReadVersion}. `null`: the record is not there, or it is no longer at the caller's `If-Match`.
 */
export async function editFromMark<T>(
  spaceId: string, part: BrainCollection, id: string, ifMatchSeq: number | undefined, edit: (mark: RecordMark) => Promise<T | null>,
): Promise<T | null> {
  return againWhenMoved<T | null>(part, async () => {
    const mark = await readMark(spaceId, part, id);
    return mark === null ? null : edit(mark);
  }, {
    settled: async () => {
      if (ifMatchSeq === undefined || (await readMark(spaceId, part, id))?.seq === ifMatchSeq) return undefined;
      countBrainWriteSeq(part, 'refused');
      return { answer: null };
    },
  });
}

/** What one write is made with: the version it takes, the one it read, and the landing patch to set. */
export interface AtReadVersion extends VersionAllocation {
  readonly patch: LocalLanding;
  /** The record at its mark: the ONLY filter the write may use. */
  readonly filter: Record<string, unknown>;
}

/**
 * Write one record at its mark, or throw {@link RecordMoved}. `write` answers what it wrote, or `null` for "matched nothing". `holder` names who
 * holds the position hold (one word: `fact.update`).
 */
export async function writeAtReadVersion<T>(
  spaceId: string, mark: RecordMark, ifMatchSeq: number | undefined, write: (at: AtReadVersion) => Promise<T | null>, holder: string,
  /** A version of ANOTHER record the new one must also be above (Review's fork resolve: the parent is stamped above both versions). */
  above?: number,
): Promise<T> {
  if (ifMatchSeq !== undefined && mark.seq !== ifMatchSeq) throw new RecordMoved(mark.id);
  const [stamp] = await versionsFor(spaceId, [mark.id], { parts: [mark.part], ...(above !== undefined ? { known: new Map([[mark.id, above]]) } : {}) });
  const at = stamp!;
  // The stamp read the version too: when it is not the mark's any more the write cannot match, so no position is held for it.
  if (!at.exists || at.readSeq !== mark.seq) throw new RecordMoved(mark.id);
  const done = await withLandingStamp(spaceId, [localRow(at.version)], ([patch]) => write({ ...at, patch: patch!, filter: mark.filter }), holder);
  if (done === null) throw new RecordMoved(mark.id);
  return done;
}

/**
 * The callback of a transaction that rewrites records it read before: its FIRST statement asks that each still is at its mark, and throws
 * {@link RecordMoved} when one is not. A record that changes later is one the transaction writes itself, so the store reports the conflict.
 *
 * A transaction can run its callback again after a commit that LANDED: the commit's answer was lost and its repetition failed as transient
 * (`db/bounded-transaction.ts`). The second run then finds the records gone or changed, by its own first run. So the last finished run's value is
 * kept, and `landed`, the question the transaction itself asks of a lost commit, is asked of it before the record counts as moved.
 */
export function atMarks<T>(
  spaceId: string, marks: readonly RecordMark[], landed: (value: T) => Promise<boolean>, run: (session: ClientSession) => Promise<T>,
): (session: ClientSession) => Promise<T> {
  let last: { value: T } | undefined;
  return async (session) => {
    for (const mark of marks) {
      if (await col<MarkedRow>(spaceCollection(spaceId, mark.part)).countDocuments(asFilter<MarkedRow>(mark.filter), { session, limit: 1 }) === 1) continue;
      const before = last;
      if (before !== undefined && await outsideWriteBound(() => withinWriteBound(() => landed(before.value)))) return before.value;
      throw new RecordMoved(mark.id);
    }
    const value = await run(session);
    last = { value };
    return value;
  };
}
