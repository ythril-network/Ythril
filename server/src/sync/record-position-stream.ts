/**
 * The records stream: the positions of every record family and the brain tombstones of a space, and the one wrapper that stamps a
 * landing (`withLandingStamp`).
 *
 * ## The question it answers
 *
 * "What does a record landing here take as its position, and what does the write hold until it commits?" The clock (`util/position-clock.ts`)
 * hands out positions of any stream; this module is the stream the records are paged and ordered by: microseconds, a number, a BLOCK of
 * consecutive values per write, seeded from what is stored and from the marks this instance answers for, refusing a write whose seed it
 * could not read. The set it covers is `SEQ_CARRYING` (the six record collections and `tombstones`), read from `util/seq.ts`, never listed.
 *
 * ## The seed (`positionFloor`)
 *
 * The highest of the stored maximum `pos` over the space's collections (the `(pos, _id)` index read backwards) and the marks this instance
 * answers for over its members (`lastPosPushed`, `lastPosServed`), **each capped when it was recorded** at this instance's own settled cap
 * for the space at that moment (`ownPositionMark`, `sync/served-watermark.ts`; read by `positionFloor`). The wall
 * clock and the in-process `last` are the clock's own. A peer-supplied number never enters the seed uncapped: a puller that sends `afterPos` near 2^53 would otherwise drive every
 * later stamp toward the ceiling.
 *
 * ## `withLandingStamp`
 *
 * The versions of the rows are computed BEFORE it (`util/version-stamp.ts`: a local write's by the formula, an arrival's the issuer's own),
 * and passed in. This takes ONE question: "stamp these rows' positions and write them under the hold". It hands the write one patch per row,
 * `{ seq, pos, posAtSeq, writtenHere }` for a local write and `{ pos, posAtSeq }` for an arrival, so no caller spells `posAtSeq` by hand:
 * `posAtSeq` is the version the position was taken for, which is how a row a 5.6 build changed without a position is found at re-upgrade.
 * Whether a version is local or arrived is the row's `local`, not a mode of the wrapper.
 *
 * It replaces `withAllocatedSeqs`: paging is by position only, so a version needs no horizon.
 *
 * `write` should be the position-writing operation and nothing else: everything it awaits holds every position-paged reader of the space
 * below the block.
 *
 * A stamp also joins the write request's open-write marker of the space (`rdf/triple-index/write-request.ts`, Q-961 S15): the triple index's follower never
 * ends an apply inside the request, so an index answer shows it whole or not at all.
 */
import { createPositionStream, withPositionHeld, insideFloorOf, oldestPositionHoldSeconds, type PositionStream, type SettlesOwed } from '../util/position-clock.js';
import { inRequestOf } from '../rdf/triple-index/write-request.js';
import { highestStored } from '../util/index-top.js';
import { SEQ_CARRYING } from '../util/seq.js';
import { col } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { getConfig } from '../config/loader.js';
import { eachMemberMarkOf } from './receive-marks.js';
import { fileFeedFloorOf } from '../files/file-feed-floor.js';

/**
 * The highest position this instance may already have handed out for `spaceId`, in microseconds: see the module docblock.
 *
 * **The stored maximum, and the marks.** The marks this instance answers for (`lastPosPushed`, `lastPosServed`, each cut at the instance's own settled cap when it
 * was recorded, `ownPositionMark`, `sync/served-watermark.ts`) enter the seed beside the stored maximum, read through the one walk over every member's marks
 * (`eachMemberMarkOf`, `sync/receive-marks.ts`) of every network. After a restore that lost the stored maximum (a database replaced, the data folder lost) a peer
 * still holds a mark in OUR stream, and a stamp below it would never be offered again. `lastPosReceived` is the PEER's position space and never enters the seed.
 */
async function positionFloor(spaceId: string): Promise<number> {
  const stored = await highestStored<number>(SEQ_CARRYING.map(part => col(spaceCollection(spaceId, part))), 'pos', { $type: 'number' });
  // The file change feed's floor (`files/file-feed-floor.ts`) is a position this instance handed out and then forgot the row of (a purged deletion row,
  // a wipe, a restore): a purged top marker must never let the clock hand the same position out again.
  return Math.max(stored ?? 0, ownMarksFloor(spaceId), await fileFeedFloorOf(spaceId));
}

/** The highest `lastPosPushed` / `lastPosServed` any member of any network holds for the space: marks that were capped when they were recorded. */
function ownMarksFloor(spaceId: string): number {
  let top = 0;
  let cfg;
  try { cfg = getConfig(); } catch { return 0; } // before setup there is no member
  for (const net of cfg.networks ?? []) {
    eachMemberMarkOf(net, spaceId, (marks, _mark, _who) => {
      const v = marks[spaceId];
      if (typeof v === 'number' && Number.isSafeInteger(v) && v > top) top = v;
    }, ['lastPosPushed', 'lastPosServed']);
  }
  return top;
}

/** THE records stream. Its one export that is an object: the clock's functions take it, and nothing else builds a stream of records. */
export const recordPositions: PositionStream<number> = createPositionStream({
  name: 'record position',
  unit: 'microseconds',
  seed: positionFloor,
  wording: { noun: 'record position', floorKey: 'pos', floorName: 'position', readers: 'every position-paged reader of the space' },
  onSeedFailure: { policy: 'refuse' },
});

/** How long the oldest open hold on the records stream of `spaceId` has been held, in seconds — 0 when none. For the gauge. */
export function oldestRecordPositionHoldSeconds(spaceId: string): number {
  return oldestPositionHoldSeconds(recordPositions, spaceId);
}

/**
 * A row about to land: the version it carries, and whether this instance wrote it (a local write) or it arrived (the issuer's version); and
 * the `_id` of its record when the caller says it (`id`): the in-flight ledger (`rdf/triple-index/in-flight.ts`) ties a row to the write
 * only by position, version AND record, so a row of another record at that position and version is read, never passed. A row without an `id`
 * is tied to no write: the query reads it from the records, which is correct and slower.
 */
export type LandingRow =
  | { readonly local: true; readonly version: number; readonly id?: string; readonly previous?: number | null }
  | { readonly local: false; readonly version: number; readonly id?: string; readonly previous?: number | null };

/**
 * `previous`, with a row that names its record (S13h fix 13, review 12 F1): the position of the row or tombstone that stood at the record when the
 * writer read it (`VersionAllocation.previous`, `util/version-stamp.ts`), `null` when none stood. The in-flight ledger needs it: a write that takes a
 * record whose previous row is a write the ledger never heard of (another process's, in an overlap of two processes) leaves a row that stands alone above
 * `appliedPos`, and the index lacks the write it replaced. A row that names its record and says no `previous` is read as "unknown": the ledger blocks
 * every verdict until `appliedPos` passes it.
 */
const withPrevious = <R extends { readonly local: boolean; readonly version: number; readonly id?: string }>(row: R, previous: number | null | undefined): R & { readonly previous?: number | null } =>
  (previous === undefined ? row : { ...row, previous });

/** The row of a local write: its version comes from `versionsFor` (`util/version-stamp.ts`); `id` the `_id` of its record, `previous` where its row stood (above). */
export const localRow = (version: number, id?: string, previous?: number | null): { readonly local: true; readonly version: number; readonly id?: string; readonly previous?: number | null } =>
  withPrevious(id === undefined ? { local: true as const, version } : { local: true as const, version, id }, previous);
/** The row of an arrival: its version is the issuer's, and is never changed here; `id` the `_id` of its record, `previous` where its row stood (above). */
export const arrivalRow = (version: number, id?: string, previous?: number | null): { readonly local: false; readonly version: number; readonly id?: string; readonly previous?: number | null } =>
  withPrevious(id === undefined ? { local: false as const, version } : { local: false as const, version, id }, previous);

/** What a local write sets on its row: the version, the position it took it at, the version that position is for, and that it was written here. */
export interface LocalLanding { readonly seq: number; readonly pos: number; readonly posAtSeq: number; readonly writtenHere: true }
/**
 * What an arrival sets on its row beside the version it already carries: where it landed, the version that is for, and — only when it is true —
 * that the row was written here (`sync/written-here.ts`: nobody delivered it, and it is authored here or has no author). A peer's delivery is never
 * written here whatever its author says; an admin push or an import of this instance's own rows is.
 */
export interface ArrivalLanding { readonly pos: number; readonly posAtSeq: number; readonly writtenHere?: true }

type PatchOf<R extends LandingRow> = R extends { readonly local: true } ? LocalLanding : ArrivalLanding;

/**
 * Take one block of positions for `rows` and run `write` with one patch per row, holding the block's first position until `write` settles.
 * `holder` names who holds (one word: `fact.update`, `sync.push`), REQUIRED for the release line, the watchdog and the gauge.
 * A write that throws releases too, or every reader of the space would stall below the block.
 */
export function withLandingStamp<R extends LandingRow, T>(
  spaceId: string, rows: readonly R[], write: (patches: PatchOf<R>[]) => Promise<T>, holder: string,
  /** `settleInto`: the caller joins the settled hook before it answers instead of this waiting for it ({@link SettlesOwed}). */
  opts: { settleInto?: SettlesOwed } = {},
): Promise<T> {
  if (rows.length === 0) return write([]);
  const held = (): Promise<T> => withPositionHeld(recordPositions, spaceId, (first) => write(rows.map((row, i): PatchOf<R> => {
    const pos = first + i;
    return (row.local
      ? { seq: row.version, pos, posAtSeq: row.version, writtenHere: true }
      : { pos, posAtSeq: row.version }) as PatchOf<R>;
  })), holder, { count: rows.length, atSeq: rows.map(r => r.version), ids: rows.map(r => r.id), previous: rows.map(r => r.previous), ...(opts.settleInto ? { settleInto: opts.settleInto } : {}) });
  // The triple index sees a write whole only if its follower knows the REQUEST is open (`rdf/triple-index/write-request.ts`): this stamp joins the request's
  // marker, or, with no request open, is one of its own when it commits several documents (S15 fix round 3: a marker per stamp left a request seen in part).
  return inRequestOf(spaceId, rows.length, insideFloorOf(recordPositions, spaceId), held);
}
