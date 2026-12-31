/**
 * File sync tombstones — the lifecycle, and the one door every reader of them goes through.
 *
 * The collection itself is opened by `files/tombstone-store.ts` (Q-462), and a move's marker is `files/move-markers.ts`; this module
 * keeps what happens to a tombstone — written pending, confirmed, settled, published, pruned, superseded by an arrival — and imports both.
 * Which of them an arriving file is compared with is read in `files/tombstone-arrivals.ts`, whose names this module hands on.
 *
 * A `FileTombstoneDoc` in the per-space `<spaceId>_file_tombstones` collection (`tombstone-store.ts`) records that a file was deleted locally.
 * The sync engine pushes these to peers, which then unlink the file and drop its metadata — without them, a peer's
 * manifest still advertises the file and pushes it straight back (resurrection). Every code path that deletes a file
 * (API, folder delete, move, MCP, TTL sweep) must write one.
 *
 * ## A tombstone is PENDING until the act it records has happened (bundle-30 I13, I14, I15)
 *
 * Every path that removes a file — `deleteFileCascade`, the directory delete, `moveFileCascade` — writes its tombstone
 * BEFORE the irreversible step (the unlink, the tree removal, the rename). Written after, a store failure on it left
 * bytes gone with no tombstone, which nothing repairs: the retry finds no file, and a peer's manifest pushes it back
 * for good (I13).
 *
 * But written before must not mean published before. A peer that receives a tombstone deletes its copy, STORES the
 * tombstone and serves it back (`POST /api/sync/file-tombstones`), and this instance's pull then deletes its own copy.
 * I14 withdrew a failed act's tombstone with a retried `deleteMany` held in memory: a sync cycle in between, or a
 * restart, published it anyway, and a failed move lost its file on every instance (preship-3 P3-1). A delete whose
 * unlink failed for a reason that was not the store's never withdrew at all (P3-3). So a tombstone has two phases:
 *
 * - **Written pending** ({@link writePendingFileTombstones}), before the irreversible step — and REQUIRED: an act that cannot
 *   record its removal does not begin ({@link ActNotRecorded}). **Nothing that serves,
 *   replicates, prunes or counts tombstones sees a pending one**: every reader of the collection reads it through the store
 *   (`a-file-tombstone-is-read-through-its-one-module.test.js`), by way of this module, and reads only {@link PUBLISHED} ones — with ONE
 *   exception, which is a question and not a service: what an ARRIVING file is compared with also takes a pending tombstone
 *   whose act has already removed the path's bytes ({@link decideArrivals}, Q-348), because that delete has happened.
 * - **Confirmed** ({@link confirmFileTombstones}) once ITS OWN path's bytes are gone or moved, and stamped with that
 *   time, so a push position a peer acknowledged meanwhile cannot prune it unsent. A store failure there fails the act
 *   (`503`); its retry, or the settle below, finishes it. Per path, not per act: one act's paths can lose their bytes
 *   at different steps — a move's or a directory delete's sidecars go after the file — so each step publishes only
 *   the paths it removed ({@link actUnderPendingTombstones}), and a later step settles its own (bundle-30 I16,
 *   preship-4 P4-3).
 * - **Settled from the disk** when a step fails ({@link actUnderPendingTombstones}), at once: a recursive removal can
 *   stop part way, so the files it did remove are published and the rest dropped (preship-4 P4-2). One rule, in
 *   {@link settleFromTheDisk} — the path still has bytes, so the act did not remove it: dropped; it has none, so it
 *   did: published.
 * - **Dropped** when its own write is reported failed ({@link dropPendingFileTombstones}) — one attempt, behind the
 *   caller, because nothing irreversible happened and nothing depends on it.
 * - **Settled** once it outlives its act ({@link settleStalePendingFileTombstones}, every TTL sweep cycle): its drop
 *   failed, its write was reported failed and landed later, or a restart came between. The same rule. The tombstones of an act that is
 *   still at work are left alone however old they are: every act runs through {@link withPendingTombstones}, which says that it is.
 * - **One per path per act** ({@link publishOnePerPath}, every one of the ways above): publishing a path's tombstone
 *   removes every other pending tombstone for that path, and one written before a tombstone already published for its
 *   path is dropped rather than published. A retried act's first attempt left its pending tombstone behind, and it
 *   used to be published as a second one — at once for a move, by the TTL settle minutes later for a delete — which a
 *   receiver applies like the first, deleting a re-upload of the path made in between (bundle-30 I17, verify-drive-5
 *   F1).
 *
 * - **A peer's deletion that is passed on is NOTED the same way** ({@link noteRelayedFileTombstones}): pending before the file goes, with the hash
 *   of what is erased, and published as the peer's ({@link storeRelayedFileTombstones}). One left behind is settled by the file's row
 *   ({@link settleRelayedNotes}), and no own publication takes it along.
 *
 * **The invariants: a peer is told a path is gone only once it is gone here, and once per act.** And the space's clock is read before the first
 * step that cannot be undone ({@link readFileDeletionClock}), so a deletion whose bytes went is never refused its position.
 *
 * ## What crosses the wire
 *
 * `FileTombstoneDoc` is the replicated shape and the only one served ({@link WIRE}): `_id`, `spaceId`, `path`,
 * `deletedAt`, and `issuer` and `rowSeq` where the act knew them — exactly what a receiver's `POST /file-tombstones`
 * stores. `pending`, `move`, `contentHash`, `storedVia` and `positionAt` are this instance's own
 * ({@link StoredFileTombstone}): a pending tombstone is never served, a confirmed one carries no `pending`, and the
 * projection keeps every local field off the wire rather than each reader remembering to. File tombstones are not
 * hashed (`brain/merkle.ts` reads none), so no hash rule applies to either field.
 *
 * ## Positions, and what an arrival is compared with (bundle-51)
 *
 * A tombstone has no seq, so paging, acknowledgement and pruning key on a LOCAL position, `positionAt`: the publish time of
 * an own tombstone, the RECEIVE time of a relayed one ({@link fileTombstonePosition} is the one reading of it). A row stored
 * before positions existed gets one first ({@link positionLegacyFileTombstones}), is neither sent nor pruned until then, and no member begins a transfer of
 * deletions before it has one ({@link assertFileDeletionsPlaced}). A relayed tombstone keyed by its sender's `deletedAt` was pruned
 * before it was ever served when that was old, and a far-future one sat above every acknowledgement for ever.
 *
 * **A position is never handed out while an earlier one is uncommitted** (Q-346): a stamp is taken from this instance's
 * monotonic per-space clock and held until its write ends ({@link withPositionHeld}, the position instance of
 * `util/horizon-holds.ts`), and every page and the prune read strictly below the lowest open stamp
 * ({@link settledPositionCap}). Without it a later tombstone's acknowledgement covered an earlier one whose write had not
 * landed, and the prune took it unsent.
 *
 * **One per path, by this instance's own order** (Q-352): a pending row carries `writtenAt` (the clock above, set by the
 * act) and `settleAt` (the wall clock's instant, what the settle selects and bumps); a published row carries `origin` (`own`, or `relayed`). Only an
 * own publication can cover a pending delete ({@link publishOnePerPath}), the publishers of a space run one at a time, and
 * the prune keeps a published tombstone whose path still holds a pending one.
 *
 * **A wipe is not undone** (Q-406): {@link forgetFileTombstonesOf} is the one way the collection is emptied, and a publish or
 * settle that began before it drops instead of re-creating a row.
 *
 * A held tombstone is also a statement about a VERSION of a path, not about the path for ever: `rowSeq` is the version it
 * erased and `contentHash` the hash of the content (this instance's own row, or the last manifest for a file without one; never read from
 * bytes). An arriving file is
 * compared with them in one place, {@link decideArrivals} — by version for metadata, by content for bytes — so a peer that
 * still holds a deleted file cannot bring it back through any door, and a newer version of the path is never refused. A PENDING
 * tombstone whose act has already removed the path's bytes counts exactly as a published one (Q-348): the delete happened and is
 * only waiting to be published. The stray drain alone reads the published ones ({@link heldFileTombstones}). **A sidecar of a deleted
 * file** (`_converted/<p>.md`, `_extracted/<p>/…`) has no tombstone of its own: it is shadowed by its PARENT's, under the same
 * conditions, in the same place (`shadowedByParent`, `files/tombstone-arrivals.ts`).
 *
 * ## A move's marker
 *
 * A move's tombstones also name the move (`move: { from, to }`), and **whether a move is still OWED is one question, `moveIsOwed`**,
 * asked by every remover of a marker row or of the marker (`move-markers.ts`, which holds the marker's block and says why). What stays
 * here is the one marker-keyed act that must PUBLISH a tombstone, {@link settleBegunMove}, and the walk that clears the markers of moves
 * that are over ({@link settleStalePendingFileTombstones}, through the marker module's pager).
 */

import { v4 as uuidv4 } from 'uuid';
import { toDocId } from '../util/paths.js';
import { asBulk, asDoc, asFilter, asUpdate } from '../db/mongo.js';
import { bulkCommandOf, writeInOneCommands } from '../db/one-command.js';
import { readStoredById, READ_CHUNK } from '../db/read-by-id.js';
import type { FileTombstoneDoc, FileMetaDoc } from '../config/types.js';
import { authorRef } from '../config/author.js';
import { log, peerText } from '../util/log.js';
import { classifyReadFailure, throwIfStoreSide, unlessTheStoreFailed } from '../brain/store-failure.js';
import { storeIsNotAnswering } from '../db/store-condition.js';
import { reportSpaceFailure, reportSpaceRecovered } from '../util/space-failure.js';
import { declareStep } from '../util/housekeeping-signals.js';
import { spaceCollection } from '../db/space-collection.js';
import { startInBackground, untilBackgroundSettled } from '../util/background-work.js';
import { inChunks } from '../util/chunks.js';
import { beginsAtTheStart, encodeIsoCursor, ISO_READ_START, type IsoPosition } from '../util/seq-keyset.js';
import {
  createPositionStream, withPositionHeld as holdPositionOn, settledPositionCap as capOf, nextUnheldPosition, lowestOpenPosition,
  oldestPositionHoldSeconds, readPositionClock, type PositionStream,
} from '../util/position-clock.js';
import { lateSpaceClocks } from '../util/one-clock-wait.js';
import { highestStored } from '../util/index-top.js';
import { getConfig, isConfigLoaded } from '../config/loader.js';
import { highestOwnMark } from '../sync/receive-marks.js';
import { keyedLock } from '../util/keyed-lock.js';
import { eachUnitOfSpace } from '../util/housekeeping-walk.js';
import { boundOperationMs, withinWriteBound } from '../db/write-bound.js';
import { PositionsBuilding, PositionsSeedUnavailable } from '../util/errors.js';
import { bytesHeldAt } from './held-spelling.js';
import { listedHashesOf } from './manifest.js';
import { whatBecameOfPath } from './move-marker-reads.js';
import { ActNotRecorded } from './act-answers.js';
import { enterAct, moveAtWork, stampsAtWork } from './acts-at-work.js';
import { acknowledgedPosition, decideSlice, fileTombstonePosition, movesToAskAbout, type SliceDecision } from './tombstone-publish-rules.js';
import { noteSteps, publishSteps, RELAYED_NOTE, type RelayedFileTombstone, type RowStep } from './relayed-tombstone-rows.js';
import {
  ask, bumpWipeGeneration, FILE_TOMBSTONE_PART, FILE_TOMBSTONE_QUERIES, FILE_TOMBSTONE_SETTLE_BATCH, MAX_ALSO_ERASES, PUBLISHED,
  readTombstonesById, tombstonesAtPaths, tombstonesOf, wipeGenerationOf,
  type MoveMarker, type PrunableRow, type StoredFileTombstone,
} from './tombstone-store.js';
import { issuedHereStamp } from '../sync/issued-here.js';
import { forgetSentOf, sentToAnyMember } from '../sync/sent-unconfirmed.js';
import { admitSpaceWrite, assertSpaceTakesWrites, isActRefusal, SpaceNotWritableError } from '../spaces/space-write-gate.js';
import { SPACE_ACT_KINDS } from '../config/types-space-acts.js';
import {
  abandonMove, createMoveMarkerPager, markerDocOf, moveMarker, MOVE_MARKER_KEEP_MS, movesStillOwed, removeUnlessOwed,
} from './move-markers.js';
import { notedDeletionEnded, passedByTheFileHere, STORED_ROW_PROJECTION, type NotedDeletion, type StoredFileRow } from './tombstone-shadow.js';

// The arrival decision lives in `tombstone-shadow.ts` (pure, over rows already read) and its reads in `tombstone-arrivals.ts`; these are their public names,
// here, where every caller reads them.
export { shadowDecision, type HeldFileTombstone, type MetaArrival, type FileArrival, type ArrivalVerdicts } from './tombstone-shadow.js';
export {
  bytesShadowed, decideArrivals, deletedHereSince, heldFileTombstoneIds, heldFileTombstones, pathsWithAnyFileTombstone,
} from './tombstone-arrivals.js';

/**
 * The fields a file tombstone has on the wire. Every serving reader projects to these and nothing else. Exported so a
 * gate can derive the wire shape from it instead of keeping a list that goes stale the day a field joins (`issuer` and
 * `rowSeq` did).
 */
// A file tombstone leaves this instance only through this list, so a field of one that stays here (`versionUnknown`, `pending`, `origin`) needs no entry in
// `TOMBSTONE_LOCAL_FIELDS`: that set is the BRAIN tombstones' (`sync/local-only-fields.ts`), whose serving reads do not project (bundle-88 review F9).
export const WIRE = { _id: 1, spaceId: 1, path: 1, deletedAt: 1, issuer: 1, rowSeq: 1 } as const;

/** How long a pending tombstone may wait for its act before the TTL sweep settles it from the disk. */
const STALE_AFTER_MS = 10 * 60_000;
/** The instant before which a tombstone (or a move's marker) written is past its act at `now`: the settle's threshold, which housekeeping's completion of an owed move shares. */
export const fileTombstoneStaleBefore = (now: Date): string => new Date(now.getTime() - STALE_AFTER_MS).toISOString();

/**
 * The indexes the routine questions asked of a space's file tombstones need (bundle-30 I16, preship-4 P4-6). Each
 * entry says which question it serves; add one only with the question that needs it.
 *
 * Without them both were collection scans, on a collection a space with an offline peer never prunes. Built from the per-space
 * declaration (`spaces/space-indexes.ts`) on {@link FILE_TOMBSTONE_PART}, the store's name for the collection.
 */
export { FILE_TOMBSTONE_PART };
export const FILE_TOMBSTONE_INDEXES = [
  // The settle: `{ pending: true, settleAt <= t }` sorted by `settleAt` (bundle-71, Q-352: the clock the settle moves, which
  // is not the clock the one-per-path rule reads). Partial, so it holds only the pending few. It replaces `{ pending, deletedAt }`
  // (bundle-71, Q-352), which the build drops once this one is listed (`replaces`, the declaration's retire path): the index a question no
  // longer asks is maintained on every pending write for nothing.
  { keys: { pending: 1, settleAt: 1 }, options: { partialFilterExpression: { pending: { $exists: true } } }, replaces: ['pending_1_deletedAt_1'] },
  // A move's marker: `moveMarkerOf`, `settleBegunMove` and `forgetFinishedMove`, once or more per move. Sparse: only a
  // move's tombstones carry it, and only until the move is finished.
  { keys: { 'move.from': 1, 'move.to': 1 }, options: { sparse: true } },
  // The delete of a path a move carried a file TO (`movesBegunInto`): asked by the destination alone, which the index above cannot
  // serve (its prefix is `move.from`). Sparse for the same reason.
  { keys: { 'move.to': 1 }, options: { sparse: true } },
  // One tombstone per path: `publishOnePerPath` reads a path's tombstones and removes its other pending ones, on every
  // publish (bundle-30 I17); `heldFileTombstones` (what an arriving file is compared with) asks by path too.
  { keys: { path: 1 }, options: {} },
  // The served page and the push's pages: `{ positionAt > p }` (and `{ positionAt = p, _id > id }` for the rest of a run)
  // sorted by `(positionAt, _id)`, every request of every peer every cycle (bundle-51, Q-96). Partial on the stamp, which
  // only a PUBLISHED tombstone carries, so the few pending ones are not in it; a read always names `positionAt`, which is
  // what lets the planner use a partial index.
  { keys: { positionAt: 1, _id: 1 }, options: { partialFilterExpression: { positionAt: { $exists: true } } } },
] as const;

/** The rows stored before positions existed that can be given one. A row with no `deletedAt` to carry gets none, so nothing waits for it. */
const UNPLACED = asFilter<StoredFileTombstone>({ ...PUBLISHED, positionAt: { $exists: false }, deletedAt: { $type: 'string' } });

/** The most old deletions that get one position together: far below what one exchange sends (`MAX_TRANSFER_PAGES` pages of {@link FILE_TOMBSTONE_PAGE}). */
const PLACED_AT_ONE_POSITION = 10_000;

/**
 * Give every published tombstone stored before positions existed one (migration of LOCAL state: a file tombstone is never
 * hashed and its position is this instance's own). The position is NOW and not the row's `deletedAt`: an own tombstone's
 * `deletedAt` was its position, but a relayed one carried the SENDER's clock, which is exactly what a local position must
 * never hold — and now sorts above every acknowledgement recorded so far, so the one thing it can cost is that a row is kept
 * until its next acknowledgement, never pruned unsent. Idempotent, and one read of the collection when there is nothing to do, so the start
 * runs it for every space. The start passes a space over when this clock is not read in time, and a restore can bring such rows back, so the job of the owed
 * positions runs it too (`sync/positions-owed.ts`), and so do every prune and this instance's own cycle before it sends its deletions.
 *
 * In slices ({@link PLACED_AT_ONE_POSITION}), each at a position of its own. An acknowledgement goes past a position only once every row at it was sent, so
 * more rows at one position than an exchange sends could never be acknowledged, and nothing after them either.
 *
 * Until it has run, a page read does not see such a row (it reads `positionAt`). A member that was not told of a deletion offers its copy of the file as a
 * new one, so a member's transfer waits until it has run ({@link assertFileDeletionsPlaced}). No prune removes a row without a place.
 */
export async function positionLegacyFileTombstones(spaceId: string): Promise<number> {
  let placed = 0;
  for (;;) {
    // Looked for first, so a space without such a row does not wait for the clock, and one that is being made, which takes no writes yet, is no failure.
    // A clock that cannot be read is the walk's to judge.
    const ids = (await tombstonesOf(spaceId).find(UNPLACED, { projection: { _id: 1 } }).limit(PLACED_AT_ONE_POSITION).toArray()).map(t => t._id);
    if (ids.length === 0) return placed;
    // Housekeeping: a space an act owns is passed over (the act clears its tombstones or the space), never a failure.
    try { assertSpaceTakesWrites(spaceId, 'files'); } catch (err) { if (isActRefusal(err)) return placed; throw err; }
    // Its stamp is a position like any other, so it is held like any other: a page read between the stamp and the write's
    // commit would hand a peer a position above a row that has not landed.
    const moved = await withPositionHeld(spaceId, async (stamp) => {
      const res = await tombstonesOf(spaceId).updateMany(asFilter<StoredFileTombstone>({ $and: [UNPLACED, { _id: { $in: ids } }] }),
        asUpdate<StoredFileTombstone>({ $set: { positionAt: stamp } }));
      return res.modifiedCount;
    }, 'file.tombstone.legacy');
    placed += moved;
    // A short slice was the last one. One of which nothing was placed went to another pass meanwhile, which goes on with the rest.
    if (moved === 0 || ids.length < PLACED_AT_ONE_POSITION) return placed;
  }
}

/**
 * Refuse a member's transfer of deletions as "not ready" ({@link PositionsBuilding}, which it reads as a wait) while a deletion that can have a position has
 * none: the pages would leave it out unsaid. Reads only, because a request to read never writes a space ({@link positionLegacyFileTombstones} says who
 * places it). Asked where the transfer begins and not behind its first page: the lookup reads the whole collection.
 */
export async function assertFileDeletionsPlaced(spaceId: string, from: IsoPosition): Promise<void> {
  if (!beginsAtTheStart(from)) return;
  if (await tombstonesOf(spaceId).findOne(UNPLACED, { projection: { _id: 1 } })) throw new PositionsBuilding(spaceId);
}

// ── A position is never handed out while an earlier one is uncommitted (Q-346) ─────────────────────────────────────

/*
 * A tombstone's position (`positionAt`) is stamped BEFORE its write commits, and a push acknowledges the highest position it
 * SENT, and the prune removes everything at or below the acknowledgement. So a later tombstone that committed and was pushed
 * while an earlier stamp's write was still in flight carried the acknowledgement over a row no peer had been sent, and the
 * prune took it: the deleted file came back from the one peer that held it.
 *
 * It is the record stream's defect for an instant, and it has its cure, which is ONE module's (`util/position-clock.ts`, the clock extracted
 * from this file when the records needed it): the stamp and its hold are taken in ONE step ({@link withPositionHeld}), the write runs inside
 * the hold, and every reader that compares a position — a page, the prune — is capped below the lowest open one
 * ({@link settledPositionCap}). What is THIS module's is the stream: milliseconds as an ISO instant, one stamp per call shared by
 * a slice of rows, and a seed from the highest published `positionAt` and the members' acknowledgements. A stamp whose seed could not be read is
 * refused, as the records' is; and because a deletion's bytes cannot be brought back, every act asks for the clock before it removes anything
 * ({@link readFileDeletionClock}).
 */

/** The step a seed that could not be read is said under: every status of failure, through the shared reporter (one line per window and space). */
const SEED_STEP = declareStep('File tombstone clock seed');

/**
 * Say a failed READ that comes before a write the act's door will answer (the clock's seed, the rows a tombstone erases): through the shared reporter for
 * every status, counted and once per window, but a failure on the STORE's side without the driver's text. That text is logged once, by the door that
 * answers the request (`a-store-failure-answers-alike-on-every-door-db`): said here too it is logged once per layer, with the internal names it carries,
 * in the first request of a window that meets a store that is down. Any other failure is said with its text, which no door logs. `meanwhile` says
 * what the failure stops until the read works again.
 */
function reportReadBeforeAnAnswer(step: string, spaceId: string, err: unknown, opts: Parameters<typeof reportSpaceFailure>[3], meanwhile = ''): void {
  const storeSide = classifyReadFailure(err).status >= 500;
  const said = storeSide ? `a store-side failure${meanwhile}; the door that answers the request logs its text` : `${String(err)}${meanwhile}`;
  reportSpaceFailure(step, spaceId, storeSide || meanwhile ? new Error(said) : err,
    storeSide && storeIsNotAnswering(err) ? { ...opts, kind: 'store-down' } : opts);
}

/**
 * The highest position of a file deletion that any member of any network has acknowledged for the space, in epoch milliseconds; 0 when none. The prune
 * removes what every member has acknowledged, so a new deletion below it would go before anybody was sent it. It can lie ahead of the wall clock. A record
 * that can stand for no position is passed over, here and by the prune (`acknowledgedPosition`).
 */
function acknowledgedFloor(spaceId: string): number {
  if (!isConfigLoaded()) return 0; // before setup there is no member
  return highestOwnMark(getConfig().networks ?? [], spaceId, ['lastFileTombstoneAckedAt'], at => Date.parse(acknowledgedPosition(at) ?? '') || undefined);
}

/**
 * THE file-tombstone stream. Its lines and its gauge (`ythril_file_tombstone_oldest_hold_seconds`) say `file tombstone position`.
 *
 * The seed is the higher of two places, so a restart with the wall clock behind what an earlier run handed out cannot stamp below a position a peer has
 * acknowledged: the highest `positionAt` stored (the `{ positionAt, _id }` index, read backwards, through the store's own accessor), and the highest
 * one a member has acknowledged ({@link acknowledgedFloor}), which stays when the prune has removed the rows below it.
 */
const fileTombstonePositions: PositionStream<string> = createPositionStream({
  name: 'file tombstone position',
  unit: 'milliseconds',
  seed: async (spaceId) => {
    const stored = await highestStored<string>([tombstonesOf(spaceId)], 'positionAt', { $exists: true });
    return Math.max(Date.parse(stored ?? '') || 0, acknowledgedFloor(spaceId));
  },
  wording: { noun: 'file tombstone position', floorKey: 'at', floorName: 'position', readers: 'every page and prune of the space\'s file tombstones' },
  late: lateSpaceClocks,
});

/**
 * Have the clock of the space's file deletions read BEFORE an act's first step that cannot be undone. A deletion removes bytes first and is
 * published after, and the publish needs a position: refused there, the bytes would be gone with nothing on record. Refused here
 * ({@link PositionsSeedUnavailable}, the doors' `503`), nothing has happened, and the same call repeated does the whole act. Asked outside the
 * publish lock too, so a wipe or another publish never waits behind a read that does not end.
 *
 * What it prevents: an act that waits without a limit, or one that stamps from the wall clock alone. A stamp below a position a member has passed
 * is a deletion that member is never sent, and its copy of the file comes back.
 *
 * A caller in no bound scope waits as long as a write may; one inside a scope waits by that scope's own time. The refusal is said and counted
 * here, once per window and space, for every caller.
 */
export async function readFileDeletionClock(spaceId: string): Promise<void> {
  const read = (): Promise<void> => readPositionClock(fileTombstonePositions, spaceId);
  try {
    await (boundOperationMs() === undefined ? withinWriteBound(read) : read());
  } catch (err) {
    // What failed to be read, not the refusal made of it: the refusal names no cause.
    const cause = err instanceof PositionsSeedUnavailable ? err.cause : err;
    reportReadBeforeAnAnswer(SEED_STEP, spaceId, cause, { when: 'next write' }, ', and file deletions are refused until the read works');
    throw err;
  }
}

/** The lowest stamp of an open position hold of `spaceId`, or undefined when none is open: what a page is capped below. For tests. */
export function lowestUncommittedPosition(spaceId: string): string | undefined {
  return lowestOpenPosition(fileTombstonePositions, spaceId);
}

/** How long the oldest open position hold of `spaceId` has been held, in seconds — 0 when none. For the gauge. */
export function oldestPositionHoldAgeSeconds(spaceId: string): number {
  return oldestPositionHoldSeconds(fileTombstonePositions, spaceId);
}

/** Take a stamp of the file stream and run `write` holding it: ONE stamp per call, shared by a slice of rows (`util/position-clock.ts`). */
const withPositionHeld = <T>(spaceId: string, write: (stamp: string) => Promise<T>, holder: string): Promise<T> =>
  holdPositionOn(fileTombstonePositions, spaceId, write, holder);

/**
 * The position strictly below which a page or a prune of the space may read: the clock's one cap (`settledPositionCap`, `util/position-clock.ts`)
 * for the file stream, which is this module's and so is the one argument it does not take. THE one way a reader of `positionAt` is capped: a
 * reader that bounds itself by a clock read of its own reads straight through an open hold
 * (`a-file-tombstone-position-is-read-through-one-cap` holds every reader to it).
 */
export async function settledPositionCap(spaceId: string): Promise<string> {
  return capOf(fileTombstonePositions, spaceId);
}

// ── A wipe is not undone by a publish in flight (Q-406) ────────────────────────────────────────────────────────────

/*
 * The wipe generation itself (how many times each space has been wiped in this process, and what a publish or settle that read its rows
 * under another one does) is the store's: `wipeGenerationOf` and `bumpWipeGeneration` in `tombstone-store.ts`.
 */

/**
 * Forget every file tombstone of a space (`wipeSpace` with `files`), and mark the wipe: under the space's publish lock, so a
 * publish that is running finishes first and one that starts after sees the new generation. The wipe's delete and the generation
 * are one step on purpose — the delete alone is what a publish in flight undoes.
 *
 * It does not ask `moveIsOwed` (`move-markers.ts`), by design: the wipe removes the space's files and records with the tombstones, so no move
 * can be owed in a space that holds nothing for it to carry.
 */
export async function forgetFileTombstonesOf(spaceId: string, opts: { except?: string } = {}): Promise<void> {
  // The wipe that empties the space passes its own entry: the check still runs, so any OTHER act standing for the space refuses it.
  assertSpaceTakesWrites(spaceId, 'files', opts);
  await publishLock.run(spaceId, () => withinWriteBound(async () => {
    markFilesGone(spaceId);
    await tombstonesOf(spaceId).deleteMany({});
  }));
}

/** The space's files are gone, by a wipe or a restore: what was judged or sent of them before says nothing of the ones that come after. */
function markFilesGone(spaceId: string): void {
  bumpWipeGeneration(spaceId);
  // What was sent and not confirmed.
  forgetSentOf(spaceId);
}

/**
 * The space's file tombstones are dropped with everything it holds, by a restore (`db/restore-act.ts`): a deletion judged before it is refused after it, as
 * after a wipe. No lock is taken: the restore has drained the space's writes, and every new one is refused until it ends.
 */
export const markFileTombstonesDropped = (spaceId: string): void => markFilesGone(spaceId);

/** One publisher per space at a time, from its read of a path's rows to its last write ({@link publishOnePerPath}). */
const publishLock = keyedLock();

/** A pending tombstone about to be published: while pending, `deletedAt` is when it was written. */
type ToPublish = Pick<StoredFileTombstone, '_id' | 'path' | 'deletedAt' | 'move' | 'issuer' | 'rowSeq' | 'contentHash' | 'alsoErases' | 'writtenAt' | 'versionUnknown'
  | 'origin' | 'storedVia' | 'settleAt' | 'nothingToErase'>;

/**
 * THE one way a tombstone is published — confirmed by its act, settled from the disk by a failed step, a retried
 * move or the TTL sweep — and the rule it carries: **per path, an act publishes exactly one tombstone, and publishing
 * it removes every other pending tombstone for that path** (bundle-30 I17, verify-drive-5 F1).
 *
 * Those others are the same intent. An act a store failure stopped leaves its pending tombstone behind — its write
 * landed and its clean-up could not reach the store — and its retry writes one of its own. Both used to be published:
 * a retried move's at once (its settle took every tombstone carrying the move's marker), a retried delete's ten
 * minutes later, when the TTL settle found the path's bytes gone — gone because the RETRY removed them. A receiver
 * deletes its copy for every tombstone it is sent, with no time comparison, so the late one deleted a re-upload a peer
 * had made of that path in between.
 *
 * So, per path:
 * - **One already published** (an act confirmed it meanwhile) is left exactly as it is: re-stamped, it would be pushed
 *   again.
 * - **One written no later than a tombstone THIS INSTANCE published for its path is not published**, and is dropped: that
 *   publication was made after this act began, so it already told every peer — this one is the leftover of an
 *   attempt the publication finished, or a failed write the store applied late. Only an own publication counts, by this
 *   instance's own clock (`writtenAt`, never `deletedAt`, which a settle's retry once moved), and when both name a version of
 *   the file the publication's must not be below the candidate's: a later delete of a newer version is a different delete
 *   (Q-352). A tombstone a peer relayed never covers one of ours.
 * - Otherwise the latest-written is published — upserted, so one that is no longer stored when its act publishes it
 *   is written again — and every other pending tombstone written no later than it is removed. One written after it
 *   is another act's, and stays.
 *
 * It runs under a per-space lock from its read to its last write, in slices of whole paths, each slice's position-writing
 * operations inside one position hold ({@link withPositionHeld}). `generation` is the wipe generation the rows were written or
 * read under: a publish whose space was wiped since drops instead of re-creating a tombstone ({@link forgetFileTombstonesOf}).
 *
 * Its failures are thrown; every caller decides what a store failure means for its act.
 */
async function publishOnePerPath(spaceId: string, docs: readonly ToPublish[], generation: number): Promise<{ published: number; dropped: number }> {
  if (docs.length === 0) return { published: 0, dropped: 0 };
  // The clock was asked for before this (`readFileDeletionClock`, by the act that wrote its rows and by the settle), so nothing waits for it under
  // the lock. One publisher per space, from its read of the rows to its last write: two that each read before the other wrote published
  // the path twice, the older delete stamped after the newer (Q-352). The wipe takes the same lock, so a publish that begins
  // after a wipe sees the new generation and one in flight finishes before the delete (Q-406). Inside the write bound, so its
  // reads end too: an unbounded read under this lock held every delete of the space behind it.
  return publishLock.run(spaceId, () => withinWriteBound(async () => {
    if (wipeGenerationOf(spaceId) !== generation) return { published: 0, dropped: docs.length };
    const byPath = new Map<string, ToPublish[]>();
    for (const d of docs) {
      const rows = byPath.get(d.path);
      if (rows) rows.push(d); else byPath.set(d.path, [d]);
    }
    let published = 0;
    let dropped = 0;
    // A slice is whole paths (a path's candidates are never split), and holds ONE stamp: its rows share the position, so the
    // run of equal positions a page can end inside is no longer than a page.
    for (const paths of inChunks([...byPath.keys()], FILE_TOMBSTONE_PAGE)) {
      const done = await publishSlice(spaceId, paths, byPath);
      published += done.published;
      dropped += done.dropped;
    }
    return { published, dropped };
  }));
}

/** What {@link publishSlice} reads of the rows already stored for its paths. */
const STORED_FOR_PUBLISH = { _id: 1, path: 1, deletedAt: 1, positionAt: 1, pending: 1, rowSeq: 1, writtenAt: 1, origin: 1, storedVia: 1, move: 1, issuer: 1 } as const;

/**
 * One slice of {@link publishOnePerPath}, under its lock, in three steps: READ the rows stored for `paths` and which of the moves their rows
 * name are still owed (`movesStillOwed`, for the rows {@link movesToAskAbout} names); DECIDE ({@link decideSlice}, pure, `files/tombstone-publish-rules.ts`,
 * where the rule and its table are); WRITE ({@link writeSlice}). Only the position-writing operations run inside the hold; the read before it and
 * the deletes after it hold nothing.
 */
async function publishSlice(
  spaceId: string, paths: readonly string[], byPath: ReadonlyMap<string, readonly ToPublish[]>,
): Promise<{ published: number; dropped: number }> {
  try { assertSpaceTakesWrites(spaceId, 'files'); } catch (err) { if (isActRefusal(err)) return { published: 0, dropped: 0 }; throw err; }
  const stored = await tombstonesAtPaths<StoredFileTombstone>(spaceId, paths, chunk => ({ path: { $in: chunk } }), STORED_FOR_PUBLISH);
  const owed = await movesStillOwed(spaceId, movesToAskAbout(stored, paths, byPath));
  return writeSlice(spaceId, decideSlice(stored, paths, byPath, { thisInstance: authorRef().instanceId, owed }));
}

/**
 * Write what {@link decideSlice} came to: publish the winners at one held stamp, and only then run what replaces them (a marker handed to the
 * row that covers a candidate, the pending rows the winner removes) and drop the superseded ones.
 */
async function writeSlice(spaceId: string, decision: SliceDecision<ToPublish>): Promise<{ published: number; dropped: number }> {
  const { winners, after, superseded, dropped } = decision;
  if (winners.length > 0) {
    // Publishing UPSERTS a published row (a tombstone that is no longer stored is written again), so it is ONE admitted and
    // counted unit from its own check (`admitSpaceWrite`); a space an act took meanwhile is passed over, never a failure.
    try { await admitSpaceWrite(spaceId, 'files', () => withPositionHeld(spaceId, (stamp) => {
      // The date is the wall clock's, as a file's creation is, and never the place: a place can lie ahead of it, and a file created again would look older
      // than its deletion (`createdAgainSince`).
      const deletedAt = new Date().toISOString();
      const ops = winners.map(w => ({ updateOne: {
        filter: asFilter<StoredFileTombstone>({ _id: w._id }),
        // What the act knew of the version it erased, and that the act was this instance's, travels with it, so an upsert (of a tombstone
        // that is no longer stored) writes it again rather than publishing a bare one.
        update: asUpdate<StoredFileTombstone>({
          $set: {
            deletedAt, positionAt: stamp, origin: 'own', ...issuedHereStamp(), spaceId, path: w.path,
            ...(w.issuer !== undefined ? { issuer: w.issuer } : {}),
            ...(w.rowSeq !== undefined ? { rowSeq: w.rowSeq } : {}),
            ...(w.contentHash !== undefined ? { contentHash: w.contentHash } : {}),
            ...(w.alsoErases !== undefined ? { alsoErases: w.alsoErases } : {}),
            ...(w.writtenAt !== undefined ? { writtenAt: w.writtenAt } : {}),
            ...(w.move ? { move: w.move } : {}),
          },
          $unset: { pending: '' as const, settleAt: '' as const, versionUnknown: '' as const },
        }),
        upsert: true,
      } }));
      return writeInOneCommands(ops, (slice, { ordered }) => tombstonesOf(spaceId).bulkWrite(asBulk<StoredFileTombstone>(slice), { ordered }),
        { ordered: false, commandKindOf: bulkCommandOf });
    // isActRefusal reads the error itself, not its cause: it holds because an act's refusal is raised at admission, before any
    // slice is written, so it never arrives wrapped in a SlicedBulkWriteError after a slice landed (db/one-command.ts, Q-582).
    }, 'file.tombstone.publish')); } catch (err) { if (isActRefusal(err)) return { published: 0, dropped }; throw err; }
  }
  // An update and a delete per path: sliced by type, so each slice is one command (`bulkCommandOf`). A peer's deletion noted for the path
  // (`origin: 'relayed'`) is another act than ours, and is not taken with it.
  const afterOps = after.map(step => step.kind === 'hand-over-marker'
    ? { updateOne: { filter: asFilter<StoredFileTombstone>({ _id: step.rowId, move: { $exists: false } }), update: asUpdate<StoredFileTombstone>({ $set: { move: step.move } }) } }
    : { deleteMany: { filter: asFilter<StoredFileTombstone>({
      path: step.path, pending: true, origin: { $ne: 'relayed' }, _id: { $nin: [step.winnerId, ...step.keep] },
      ...(step.writtenAt !== undefined
        ? { $or: [{ writtenAt: { $lte: step.writtenAt } }, { writtenAt: { $exists: false } }] }
        : { writtenAt: { $exists: false }, deletedAt: { $lte: step.deletedAt } }),
    }) } });
  await writeInOneCommands(afterOps, (slice, { ordered }) => tombstonesOf(spaceId).bulkWrite(asBulk<StoredFileTombstone>(slice), { ordered }),
    { ordered: false, commandKindOf: bulkCommandOf });
  await dropPendingById(spaceId, superseded);
  return { published: winners.length, dropped };
}

/**
 * Delete the PENDING tombstones among `ids` — never a published one, which another act may have made of the same id —
 * one command per chunk of ids, so a whole directory's act is never one unbounded `$in`. The one way a pending row is
 * removed by id: three hand spellings had the pending guard and only one had the chunking.
 *
 * A row that carries a move's marker is removed through {@link removeUnlessOwed}: a sidecar's pending row carries the marker of the
 * move it belongs to, and a move a failure stopped after its bytes is known to be unfinished by that marker alone, so the last row
 * carrying an owed move's marker is kept (still pending, served to nobody) and goes once the move ends.
 */
async function dropPendingById(spaceId: string, ids: readonly string[]): Promise<void> {
  try { assertSpaceTakesWrites(spaceId, 'files'); } catch (err) { if (isActRefusal(err)) return; throw err; }
  for (const chunk of inChunks([...ids], READ_CHUNK)) {
    await tombstonesOf(spaceId).deleteMany(asFilter<StoredFileTombstone>({ _id: { $in: chunk }, pending: true, 'move.from': { $exists: false } }));
    const marked = await readTombstonesById<StoredFileTombstone>(spaceId, chunk, { move: 1 }, { pending: true, 'move.from': { $exists: true } });
    await removeUnlessOwed(spaceId, [...marked.values()], { pending: true });
  }
}

/** What a tombstone records of the file row it erases, and the versions last agreed with the members, by their instance id. */
type ErasedRow = Pick<FileMetaDoc, 'seq' | 'sha256'> & { syncBase?: Record<string, string> };

/** The versions of the file at `path`, other than the erased one, that a member may hold: the ones sent and never confirmed first, then the agreed ones. */
function earlierVersionsOf(spaceId: string, path: string, erased: string, agreed: ErasedRow['syncBase']): string[] {
  const all = new Set([...sentToAnyMember(spaceId, path), ...Object.values(agreed ?? {})]);
  all.delete(erased);
  return [...all].slice(0, MAX_ALSO_ERASES);
}

/** The step a failed read of the rows a tombstone erases is reported under. */
const VERSION_READ_STEP = declareStep('File tombstone version read');

/**
 * The file rows of `ids` (a row's id is its path), with what a tombstone records of the version it erases, and the paths of which that is `unknown`: a
 * read or a look that failed, which is not "the path has no row" and is said apart (`versionUnknown` on the tombstone, so {@link covers} never takes it
 * for a delete of nothing). A look that fails at one file takes nothing from the others.
 *
 * A file can lie here without a row, and a member can offer the same content under a row of its own. Its deletion names the hash that the last
 * manifest listed ({@link listedHashesOf}): without one it would keep nothing away, and the next cycle would fetch the file again.
 */
async function readFileRows(spaceId: string, ids: readonly string[]): Promise<{ rows: Map<string, ErasedRow>; unknown: ReadonlySet<string> }> {
  const notRead = (paths: readonly string[], err: unknown): ReadonlySet<string> => {
    // Never the act's failure. The stamps are what a tombstone KNOWS of the version it erases, and a bare tombstone shadows
    // less (the stated limit of one held from before this release) and deletes exactly as it did. A store that is down fails
    // the write that follows, which is where the act answers it: failing here instead put a READ before the write and kept
    // the one failure the doors are held to (a failed bulk write, `a-store-failure-answers-alike-on-every-door-db`) from
    // ever being met. Said through the shared reporter for every status (once per window), and the tombstones it stamps say their
    // version is unknown, not absent.
    reportReadBeforeAnAnswer(VERSION_READ_STEP, spaceId, err, { count: paths.length, when: 'next write' });
    return new Set(paths);
  };
  let rows: Map<string, ErasedRow>;
  try {
    rows = await readStoredById<ErasedRow>(spaceCollection(spaceId, 'files'), ids, { seq: 1, sha256: 1, syncBase: 1 });
  } catch (err) {
    return { rows: new Map(), unknown: notRead(ids, err) };
  }
  const withoutRow = ids.filter(id => !rows.has(id));
  try {
    const { hashes, unlooked } = await listedHashesOf(spaceId, withoutRow);
    for (const [key, sha256] of hashes) rows.set(key, { sha256 });
    const [failure] = unlooked.values();
    return { rows, unknown: unlooked.size > 0 ? notRead([...unlooked.keys()], failure) : new Set() };
  } catch (err) {
    return { rows, unknown: notRead(withoutRow, err) };
  }
}

/** The most `whenPendingFileTombstoneDropsSettle` waits for the drops: one delete per act, far under it on a healthy store. */
const DROPS_SETTLE_MS = 30_000;

/** The tombstones an act wrote pending, to confirm once its bytes are gone or to drop if it fails. */
export interface PendingFileTombstones {
  readonly spaceId: string;
  readonly docs: readonly StoredFileTombstone[];
  /** The space's wipe generation when they were written: a publish or settle that finds another one drops them
   *  ({@link forgetFileTombstonesOf}), because the wipe already removed what they stand for. */
  readonly generation?: number;
}

/** The generation a handle is judged by: the one it was written under, or — for a handle built without one — the space's now. */
const generationOfHandle = (pending: PendingFileTombstones): number => pending.generation ?? wipeGenerationOf(pending.spaceId);

/**
 * Write a PENDING tombstone for each of `paths` (normalised, deduped), before the act's irreversible step — and, for a
 * move, the marker its retry looks for (`move`: the two paths, and the marker's extras — what the bytes were, who asked).
 *
 * **The write is REQUIRED: an act that cannot record its own removal does not begin.** A STORE failure is thrown, after a drop
 * of whatever may have landed: the door answers it as every door answers one, and since nothing irreversible has happened the
 * retry repeats the act. Any other failure is {@link ActNotRecorded} (`500` on both doors), after the same drop. It is never merely
 * logged with the act going on — the bytes would go, no peer would be told, and a peer's manifest would bring the file back; a
 * persistent fault here blocks deletes, retention included, rather than let them go unrecorded. `named` is the path the refusal says
 * (a directory delete names the directory, not the first file under it); by default the move's source, else the first path.
 *
 * An act does not call it: {@link withPendingTombstones} does, and is handed the act's stamp (`stamped`) before the first row is stored. A test calls it
 * for an act that is over.
 */
export async function writePendingFileTombstones(
  spaceId: string, paths: string[], move?: MoveMarker, named?: string, stamped: (stamp: string) => void = () => {},
): Promise<PendingFileTombstones> {
  // Refused before anything is read; the insert below is admitted and counted again, at the instant it is made.
  assertSpaceTakesWrites(spaceId, 'files');
  const unique = [...new Set(paths.map(toDocId))].filter(Boolean);
  const generation = wipeGenerationOf(spaceId);
  await readFileDeletionClock(spaceId);
  // One stamp of the space's clock for the act: `writtenAt` is what the one-per-path rule orders by (against positions, which are
  // this clock's). Not held: a pending row has no position.
  // `settleAt` is a TIMER, read against the wall clock by the settle, and so is `deletedAt` for the walk over the moves, so both are the
  // wall clock and never the position clock: that one is seeded from the highest stored and the highest acknowledged position and never
  // goes back, and a pending row stamped from it while it was ahead of the wall was not settled, and its move not finished, until the
  // wall caught up.
  const now = await nextUnheldPosition(fileTombstonePositions, spaceId);
  stamped(now);
  const settleAt = new Date().toISOString();
  const marker = move ? { move: markerDocOf(move) } : {};
  // What the act knows of what it is about to erase, read ONCE for every path (one `$in` per chunk): who is acting, and the
  // version and content hash of each file ROW. The hash is the row's, never the bytes' — the bytes may be the next thing
  // to go, and a row hash costs no read of them. A path with no row (derived sidecar, an orphan) is stamped with the issuer, and with
  // the hash the last manifest listed when there is one: a version and a hash nobody knows are not guessed.
  const { rows, unknown } = await readFileRows(spaceId, unique);
  const issuer = authorRef().instanceId;
  const pending: PendingFileTombstones = { spaceId, generation, docs: unique.map((p): StoredFileTombstone => {
    const row = rows.get(p);
    const erased = typeof row?.sha256 === 'string' && row.sha256 !== '' ? row.sha256 : undefined;
    const earlier = erased !== undefined ? earlierVersionsOf(spaceId, p, erased, row?.syncBase) : [];
    return {
      _id: uuidv4(), spaceId, path: p, deletedAt: settleAt, writtenAt: now, settleAt, pending: true as const, ...marker,
      ...(issuer ? { issuer } : {}),
      // This instance's own act: the local mark "issued here" (`sync/issued-here.ts`), which no arrival carries and no peer's text can set.
      ...issuedHereStamp(),
      ...(typeof row?.seq === 'number' ? { rowSeq: row.seq } : {}),
      // The read or the look failed: nothing is known of what it erases, and the tombstone says so (`covers`).
      ...(unknown.has(p) ? { versionUnknown: true as const } : {}),
      ...(erased !== undefined ? { contentHash: erased } : {}),
      ...(earlier.length > 0 ? { alsoErases: earlier } : {}),
    };
  }) };
  if (pending.docs.length === 0) return pending;
  try {
    const stored = tombstonesOf(spaceId);
    // The insert CREATES the act's pending tombstones: ONE admitted and counted unit from its own check (`admitSpaceWrite`).
    await admitSpaceWrite(spaceId, 'files', () => writeInOneCommands(pending.docs.map(d => asDoc<StoredFileTombstone>(d)), (slice, { ordered }) => stored.insertMany(slice, { ordered }), { ordered: true }));
    return pending;
  } catch (err) {
    // A write reported failed is not known NOT to have landed: a paused store applies it when it comes back.
    dropPendingFileTombstones(pending);
    // A space an act took since the check above is the closure's refusal (409), not a failure to record the act.
    if (isActRefusal(err)) throw err;
    throwIfStoreSide(err);
    // The cause is said here, where it is known; the answer to the caller is path-free and says only that nothing was done.
    log.warn(`writePendingFileTombstones error for space ${peerText(spaceId)} (${unique.length} paths): ${peerText(err)}`);
    throw new ActNotRecorded(move ? 'move' : 'delete', named ?? move?.from ?? unique[0] ?? '');
  }
}

/**
 * Run a file act under its pending tombstones: they are written before `act` begins ({@link writePendingFileTombstones}), and the settle pass leaves them
 * alone until it has ended, in whatever way. THE door for every act that removes a path, held to by
 * `every-file-act-writes-its-notes-through-one-door.test.js`.
 *
 * `act` is everything up to the last settle of the act's own tombstones, not only the removal of the bytes: the sidecars of a directory go in a later
 * step, and theirs are needed until then.
 */
export async function withPendingTombstones<T>(
  spaceId: string, paths: string[], { move, named }: { move?: MoveMarker; named?: string }, act: (pending: PendingFileTombstones) => Promise<T>,
): Promise<T> {
  let leave = (): void => {};
  try {
    return await act(await writePendingFileTombstones(spaceId, paths, move, named, (stamp) => { leave = enterAct(spaceId, stamp, move); }));
  } finally {
    leave();
  }
}

/**
 * Publish an act's tombstones: its bytes are gone or moved. One per path ({@link publishOnePerPath}): every other
 * pending tombstone for the path — an earlier attempt's — goes with it. A store failure is thrown (the act answers
 * `503` and its retry completes it); any other is logged, and the settle confirms what it left pending.
 */
export async function confirmFileTombstones(pending: PendingFileTombstones): Promise<void> {
  if (pending.docs.length === 0) return;
  await unlessTheStoreFailed(`confirmFileTombstones for space ${peerText(pending.spaceId)} (${pending.docs.length})`,
    () => publishOnePerPath(pending.spaceId, pending.docs, generationOfHandle(pending)));
}

/** The part of an act's pending tombstones that names one of `paths` — those one step of the act removes. */
export function pendingAmong(pending: PendingFileTombstones, paths: readonly string[]): PendingFileTombstones {
  const wanted = new Set(paths.map(toDocId));
  return { spaceId: pending.spaceId, generation: generationOfHandle(pending), docs: pending.docs.filter(d => wanted.has(d.path)) };
}

/**
 * Run an act's irreversible step under its pending tombstones: published once it returns, settled from the disk if it
 * throws (and the throw passed on). Every act that removes a path orders it through here — the file delete, the
 * directory delete and the move — so none can publish a tombstone for bytes that are still here, or drop one for
 * bytes that are gone.
 *
 * - `pending` is the act's WHOLE set, and `stepRemoves` the part of it whose bytes THIS step removes (by default all
 *   of it). Only those are published when it returns: a path whose bytes go at a later step — a move's sidecars, a
 *   directory delete's — is published by that step's own settle, once ITS bytes are gone (preship-4 P4-3).
 * - **A step that throws may have done part of its work**: a recursive tree removal stops after some of the unlinks.
 *   So the whole set is settled per path from the disk at once — no bytes, published; bytes, dropped — rather than
 *   dropped wholesale, which lost the tombstones of the files it had removed, since the retry lists only what remains
 *   (preship-4 P4-2). For one file's unlink or rename that is the same answer as dropping them. Its own failure is
 *   logged, never thrown over the step's: the TTL sweep's settle finishes what it leaves pending.
 */
export async function actUnderPendingTombstones(
  pending: PendingFileTombstones, step: () => Promise<unknown>, stepRemoves: PendingFileTombstones = pending,
): Promise<void> {
  try {
    await step();
  } catch (err) {
    await settlePendingFileTombstones(pending).catch(e =>
      log.warn(`File tombstones for space ${peerText(pending.spaceId)} (${pending.docs.length}) not settled after a failed act: `
        + `${peerText(e)} — they are served to nobody, and the TTL sweep settles them`));
    throw err;
  }
  await confirmFileTombstones(stepRemoves);
}

/**
 * Remove the pending tombstones of an act that did not happen. One attempt, behind the caller: its failure is logged
 * and nothing more, because a pending tombstone is served to nobody, and the settle drops it once stale.
 */
export function dropPendingFileTombstones(pending: PendingFileTombstones): void {
  if (pending.docs.length === 0) return;
  const ids = pending.docs.map(d => d._id);
  startInBackground('tombstone-drop', pending.spaceId, async () => {
    try {
      await dropPendingById(pending.spaceId, ids);
    } catch (err) {
      log.warn(`dropPendingFileTombstones for space ${peerText(pending.spaceId)} (${ids.length}): ${peerText(err)} `
        + '— they are served to nobody, and the TTL sweep settles them');
    }
  });
}

/**
 * Resolves when every drop started so far has finished; throws naming the drops still running after {@link DROPS_SETTLE_MS}. For tests: the act
 * answers before its drop does.
 */
export async function whenPendingFileTombstoneDropsSettle(): Promise<void> {
  await untilBackgroundSettled({ kind: 'tombstone-drop' }, DROPS_SETTLE_MS);
}

/** What settling some pending tombstones from the disk did. */
interface Settled {
  /** Dropped because the path still has its bytes: the act did not remove it. */
  dropped: number;
  /** Published: the path has no bytes. */
  confirmed: number;
  /** Dropped because a tombstone for the path was already published after it was written (one per path). */
  superseded: number;
  /** Ids of those whose path could not be looked at: left pending. */
  unresolved: string[];
}

/** The step a pending tombstone whose path cannot be looked at is reported under. */
const SETTLE_LOOK_STEP = declareStep('File tombstone settle: path cannot be looked at');

/** The fields a settle reads of a pending tombstone: what {@link publishOnePerPath} needs to publish it. */
const TO_PUBLISH = {
  _id: 1, path: 1, deletedAt: 1, move: 1, issuer: 1, rowSeq: 1, contentHash: 1, alsoErases: 1, writtenAt: 1, versionUnknown: 1, origin: 1, storedVia: 1, settleAt: 1,
  nothingToErase: 1,
} as const;

/**
 * THE settle rule, one copy for every caller: the disk decides each pending tombstone (`whatBecameOfPath`). Its path still has bytes, so
 * the act did not remove it: dropped. It has none, so the act did: published ({@link publishOnePerPath} — one per
 * path, stamped now, never a caller's clock). **The old id of a case-only rename, whose old spelling answers whether or not the rename
 * happened, is the move's to say**: published once its records have left the id, and while they have not it stays pending and is returned
 * as `unresolved` for the caller to ask again, so a failed or stopped rename never tells a peer that a live file is gone. A path that cannot
 * be looked at is neither — it stays pending, served to nobody, and is returned as `unresolved` for the caller to decide when to ask again.
 * Only tombstones still pending are dropped, and one an act published meanwhile is left as it is. A store failure is thrown.
 *
 * The clock is asked for before the first look: a wait for it between the look and the publish is time in which a file can be uploaded at a
 * path that was found empty. A peer's deletion that this instance only noted is settled by another rule ({@link settleRelayedNotes}).
 */
async function settleFromTheDisk(spaceId: string, rows: readonly ToPublish[], generation: number): Promise<Settled> {
  if (rows.length === 0) return { dropped: 0, confirmed: 0, superseded: 0, unresolved: [] };
  await readFileDeletionClock(spaceId);
  const notes = await settleRelayedNotes(spaceId, rows.filter(t => t.origin === 'relayed'), generation);
  const here: string[] = [];
  const gone: ToPublish[] = [];
  const unresolved: string[] = [];
  for (const t of rows) {
    if (t.origin === 'relayed') continue;
    try {
      const after = await whatBecameOfPath(spaceId, t);
      if (after === 'gone') gone.push(t); else if (after === 'here') here.push(t._id); else unresolved.push(t._id);
      // The path was looked at (whatever the answer): the next time it cannot be, that is news again.
      reportSpaceRecovered(SETTLE_LOOK_STEP, spaceId, t.path);
    } catch (err) {
      unresolved.push(t._id);
      // Said once per window per path through the shared reporter, and counted every pass (it stays pending, served to nobody).
      reportSpaceFailure(SETTLE_LOOK_STEP, spaceId, err, { unit: t.path, when: 'next cycle' });
    }
  }
  await dropPendingById(spaceId, here);
  const { published, dropped } = await publishOnePerPath(spaceId, gone, generation);
  return { dropped: here.length + notes.dropped, confirmed: published + notes.published, superseded: dropped, unresolved };
}

/**
 * Settle a peer's deletions that were noted and not published ({@link noteRelayedFileTombstones}): the page that wrote them stopped. The file's live
 * ROW decides, never the disk, because the row is the last thing a removal takes: gone, the removal ended, whatever stands at the path (a
 * folder, bytes with no row), and the deletion is published as the peer's, with its issuer and its own `deletedAt`. A row of ANOTHER file says the same
 * ({@link notedDeletionEnded}): that file came after the removal and stays, and the hash of the erased one stays on record. The row of the file that was to
 * go says that the removal did not end: the note is dropped, and the page, which was never answered `200`, comes again and applies it whole.
 *
 * Both act only on a note as it was read (`settleAt`): the same page, come again meanwhile, has renewed it and is at work on it. A space an act
 * took is passed over; a store failure is thrown and leaves the notes as they are.
 */
async function settleRelayedNotes(spaceId: string, notes: readonly ToPublish[], generation: number): Promise<{ dropped: number; published: number }> {
  if (notes.length === 0) return { dropped: 0, published: 0 };
  const rows = await readStoredById<StoredFileRow>(spaceCollection(spaceId, 'files'), [...new Set(notes.map(t => t.path))], STORED_ROW_PROJECTION);
  const stands = (t: ToPublish): boolean => !notedDeletionEnded(t, rows.get(t.path));
  let dropped = 0;
  try {
    dropped = await dropNotesAsRead(spaceId, notes.filter(stands));
    const gone = notes.filter(t => !stands(t));
    await storeRelayedFileTombstones(spaceId, gone, generation);
    return { dropped, published: gone.length };
  } catch (err) {
    if (isActRefusal(err)) return { dropped, published: 0 };
    throw err;
  }
}

/**
 * Settle an act's pending tombstones from the disk now — for the step of an act that removes its bytes and survives
 * its own failure (a directory delete's sidecars), and for any step that failed. Fails as {@link confirmFileTombstones}
 * fails: a store failure is thrown.
 */
export async function settlePendingFileTombstones(pending: PendingFileTombstones): Promise<void> {
  if (pending.docs.length === 0) return;
  await unlessTheStoreFailed(`settlePendingFileTombstones for space ${peerText(pending.spaceId)} (${pending.docs.length})`,
    () => settleFromTheDisk(pending.spaceId, pending.docs, generationOfHandle(pending)));
}

/**
 * Settle the pending tombstones that outlived their act, from the disk ({@link settleFromTheDisk}). Run by every TTL
 * sweep cycle, per space, at most {@link FILE_TOMBSTONE_SETTLE_BATCH} at a time.
 *
 * **Oldest first, and one it cannot look at goes to the back** (bundle-30 I16, preship-4 P4-1): its staleness clock
 * restarts at this cycle (`settleAt` set to `now` — never `deletedAt` or `writtenAt`, which the one-per-path rule reads, and
 * which a bump once lifted above the tombstone that covers the path), so it is asked again only once it is stale again, behind
 * every tombstone that went stale before it. Unordered and left where it was, a batch's worth of paths it could not look at
 * came back first every cycle and starved the rest of the space for ever. A row written before `settleAt` existed is read by
 * its `deletedAt` until it settles.
 *
 * **The tombstones of an act at work are not read** (`stampsAtWork`): the act is not over, and what it has yet to remove would be told to nobody.
 *
 * **It goes on while the batches come back full and clean**: a backlog (a space whose settle was behind) is settled in one cycle
 * and not 500 rows per sweep. A batch that held a path it could not look at, or that settled nothing, ends it — the rest waits
 * one cycle, as above — so the loop ends, and every pass it makes removes what it read from the pending set.
 *
 * **A leftover whose path already has a published tombstone of this instance's own, written after it, is dropped, not
 * published** (bundle-30 I17, verify-drive-5 F1): the act's retry published that one, or the failed write landed after it did.
 * Published, it was a second tombstone for one removal, stamped minutes later — see {@link publishOnePerPath}.
 */
export async function settleStalePendingFileTombstones(
  spaceId: string, now: Date = new Date(),
): Promise<{ dropped: number; confirmed: number; superseded: number }> {
  try { assertSpaceTakesWrites(spaceId, 'files'); } catch (err) { if (isActRefusal(err)) return { dropped: 0, confirmed: 0, superseded: 0 }; throw err; }
  // Before the first read: a wipe that lands while a batch is out must find a settle it can stop (`forgetFileTombstonesOf`).
  const generation = wipeGenerationOf(spaceId);
  const before = fileTombstoneStaleBefore(now);
  const total = { dropped: 0, confirmed: 0, superseded: 0 };
  for (;;) {
    // Asked before every batch: an act can have begun since the last one.
    const sample = { before, limit: FILE_TOMBSTONE_SETTLE_BATCH, running: stampsAtWork(spaceId) };
    const stale = await ask<ToPublish>(spaceId, FILE_TOMBSTONE_QUERIES.settle(sample), TO_PUBLISH);
    if (stale.length < FILE_TOMBSTONE_SETTLE_BATCH) {
      stale.push(...await ask<ToPublish>(spaceId, FILE_TOMBSTONE_QUERIES.settleLegacy({ before, limit: FILE_TOMBSTONE_SETTLE_BATCH - stale.length }), TO_PUBLISH));
    }
    const { dropped, confirmed, superseded, unresolved } = await settleFromTheDisk(spaceId, stale, generation);
    if (unresolved.length > 0) {
      await tombstonesOf(spaceId).updateMany(asFilter<StoredFileTombstone>({ _id: { $in: unresolved }, pending: true }),
        asUpdate<StoredFileTombstone>({ $set: { settleAt: now.toISOString() } }));
    }
    total.dropped += dropped; total.confirmed += confirmed; total.superseded += superseded;
    if (stale.length < FILE_TOMBSTONE_SETTLE_BATCH || unresolved.length > 0 || dropped + confirmed + superseded === 0) break;
  }
  if (total.dropped + total.confirmed + total.superseded > 0) {
    log.info(`File tombstones of ${peerText(spaceId)} settled from the disk: ${total.confirmed} published (the path is gone), `
      + `${total.dropped} dropped (the path still has its file), ${total.superseded} dropped (the path already has its published tombstone)`);
  }
  await clearFinishedMoveMarkers(spaceId, before);
  return total;
}

/** Where the clearing pass of each space resumes (`createMoveMarkerPager`); the finishing pass (`files/finish-owed-moves.ts`) keeps its own. */
const pageOfMoves = createMoveMarkerPager();

/**
 * Forget the marker of a move whose act is over — its bytes are at `to` and none at `from`, and nothing of the file is still at
 * `from` (`forgetFinishedMove` asks `moveIsOwed`, both in `move-markers.ts`, so a move that is still OWED is never forgotten here) — on any row
 * old enough to be past its act. The move that finished clears its own; this is for the one whose clearing failed, or that a
 * restart came between, so that no row is kept for ever on the strength of a marker nobody will look for. Best effort, and a
 * path it cannot look at is left alone: a marker kept is only ever a delay.
 *
 * Walks the MOVES, not the rows (the marker module's pager, `createMoveMarkerPager`): a directory move writes a marker on every file under it, and a window
 * of rows read from the head was one move's rows for ever. **A pass resumes after the last move it looked at** (`pageOfMoves`), so a
 * move it cannot clear does not hold the head of the window, and **each move is a unit of the space** (`eachUnitOfSpace`): a move
 * whose path cannot be looked at is reported through the shared reporter, once per window, with its paths, and the moves after it
 * still run; a store that is not answering ends the pass and is the walk's to say.
 *
 * A move at work is passed over: it finds its own tombstones by the marker, and nothing of it may be at `from` any more while its sidecars still are.
 */
async function clearFinishedMoveMarkers(spaceId: string, before: string): Promise<void> {
  const { markers } = await pageOfMoves(spaceId, before, FILE_TOMBSTONE_SETTLE_BATCH);
  const over = markers.filter(m => !moveAtWork(spaceId, m));
  // A finished or abandoned move: forgotten through the one place that also takes back the links a batch converged onto the
  // destination of a move that was abandoned (an owed move is refused there, and kept).
  await eachUnitOfSpace(spaceId, 'file tombstone move markers', over, m => abandonMove(spaceId, m.from, m.to), m => `${m.from} → ${m.to}`);
}

/**
 * Settle every tombstone a move from `from` to `to` left pending, from the disk, by its marker — once the move has
 * done all it will to its bytes (the file's, then its sidecars'). A path whose bytes went is published, one whose
 * bytes stayed (a sidecar that could not move) is dropped. By the marker, because a retry that completes the move holds
 * no handle on what its first attempt wrote — and one per path ({@link publishOnePerPath}), because an earlier
 * attempt's tombstone carries the same marker as the retry's, and both used to be published (verify-drive-5 F1).
 * Fails as {@link confirmFileTombstones} fails.
 *
 * Here, with the marker's other readers in `move-markers.ts`, because it ENDS IN A PUBLISH: the marker module imports the store and never
 * this module, so an act that must publish cannot live there (`the-move-marker-block-is-its-own-module.test.js`).
 */
export async function settleBegunMove(spaceId: string, from: string, to: string): Promise<void> {
  await unlessTheStoreFailed(`settleBegunMove for space ${peerText(spaceId)}, ${peerText(from)} → ${peerText(to)}`, async () => {
    // The generation BEFORE the read: a wipe that lands between the read and the publish must find a settle it can stop.
    const generation = wipeGenerationOf(spaceId);
    const left = await tombstonesOf(spaceId)
      .find(asFilter<StoredFileTombstone>({ ...moveMarker(from, to), pending: true }), { projection: TO_PUBLISH }).toArray();
    await settleFromTheDisk(spaceId, left, generation);
  });
}

// ── The readers: published tombstones only ────────────────────────────────────────────────────────────────────────

/**
 * A published tombstone as the readers hand it on: its wire shape, the position this instance holds it at, and the two local fields that say whether a
 * file has passed it ({@link withoutReplaced}). A door sends {@link fileTombstoneOnTheWire} of it.
 */
export type PositionedFileTombstone = FileTombstoneDoc & { positionAt: string } & Pick<StoredFileTombstone, 'storedVia' | 'issuedHere'>;

/** The wire shape of a tombstone: exactly the fields of {@link WIRE}, never the position or any other local field. */
export function fileTombstoneOnTheWire(t: FileTombstoneDoc): FileTombstoneDoc {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(WIRE)) if ((t as unknown as Record<string, unknown>)[k] !== undefined) out[k] = (t as unknown as Record<string, unknown>)[k];
  return out as unknown as FileTombstoneDoc;
}

/** The legacy read's ceiling: one answer, cut here, as the route has always answered a request with no cursor. */
export const LEGACY_FILE_TOMBSTONE_LIMIT = 5000;
/** A cursor-mode page, and a push request's size. */
export const FILE_TOMBSTONE_PAGE = 500;

/**
 * The published tombstones of a space, in position order (`positionAt`, then `_id`), each with the position it was read at —
 * what `GET /api/sync/file-tombstones` serves and what a sync cycle pushes, a page at a time.
 *
 * - `after` is where to resume: strictly after that position, and — with an id — after that tombstone within a run of equal
 *   positions, so a run of any length pages and no row is skipped at a page boundary (the twin of the record routes' keyset,
 *   `util/seq-keyset.ts`). The start of time reads everything.
 * - `since` is the older, instant-only question (`positionAt > since`), kept for a client that still sends it.
 * - `limit` bounds the answer; the rows of the answer carry their position, which a page's own cursor is built from.
 *
 * Reads `positionAt`, so a row stored before positions existed is not in it until it has one: a door asks {@link assertFileDeletionsPlaced} first, and this
 * instance's own cycle places them ({@link positionLegacyFileTombstones}). A deletion that the file here is past is left out ({@link withoutReplaced}).
 */
export async function publishedFileTombstones(
  spaceId: string, read: { after?: IsoPosition; since?: string; limit?: number } = {},
): Promise<PositionedFileTombstone[]> {
  const { limit } = read;
  const out: PositionedFileTombstone[] = [];
  // Read on past the ones left out: an answer below its limit tells a client without a cursor that it has everything.
  for (let next = read; ;) {
    const rows = await publishedRows(spaceId, next);
    out.push(...await withoutReplaced(spaceId, rows));
    const last = rows[rows.length - 1];
    if (limit === undefined || last === undefined || rows.length < limit || out.length >= limit) return limit === undefined ? out : out.slice(0, limit);
    next = { after: { at: last.positionAt, id: last._id }, limit };
  }
}

/**
 * `rows` without the deletions that no member may be sent, because the file at the path is here, record and bytes, and has passed the deletion
 * ({@link passedByTheFileHere}). A member that takes its deletions from this instance would remove the record it had just been sent, and then fetch the
 * content as a file without one.
 *
 * The file reaches every member by itself. Asked at every read and for a passed-on deletion too, so it holds for a member that comes back late, and for the
 * members behind an instance in the middle. Once the file is deleted again, that act's own deletion is sent, and the old one too if it is still stored.
 *
 * A deletion that names no issuer is read as this instance's own, because that is how a member reads it (`applyPeerFileTombstones`).
 */
async function withoutReplaced(spaceId: string, rows: PositionedFileTombstone[]): Promise<PositionedFileTombstone[]> {
  if (rows.length === 0) return rows;
  const files = await readStoredById<StoredFileRow>(spaceCollection(spaceId, 'files'), [...new Set(rows.map(t => t.path))], STORED_ROW_PROJECTION);
  const self = authorRef().instanceId;
  const replaced = new Set<string>();
  for (const row of rows) {
    const hasPassed = passedByTheFileHere({ ...row, issuer: row.issuer ?? self }, files.get(row.path), self);
    // A path that cannot be looked at proves nothing.
    if (hasPassed && await bytesHeldAt(spaceId, row.path).catch(() => false)) replaced.add(row._id);
  }
  return replaced.size === 0 ? rows : rows.filter(t => !replaced.has(t._id));
}

/** The published rows themselves, whatever became of their files: what a page is cut from. */
async function publishedRows(
  spaceId: string, { after, since, limit }: { after?: IsoPosition; since?: string; limit?: number },
): Promise<PositionedFileTombstone[]> {
  // Below the cap, whichever way the read starts (a cursor, or the older `since`): an open position hold stops the page
  // short of its stamp, so nothing it hands out can be acknowledged above a row that has not landed.
  const cap = await settledPositionCap(spaceId);
  return ask<PositionedFileTombstone>(spaceId,
    FILE_TOMBSTONE_QUERIES.cappedPage({ spaceId, after: after ?? { at: since ?? '' }, cap, limit }), { ...WIRE, positionAt: 1, storedVia: 1, issuedHere: 1 });
}

/**
 * One page of {@link publishedFileTombstones} and where it ends: `next` is the position to resume from, or `null` when the
 * page reached the end, and `peek` is the first row past the page (`undefined` at the end) — what {@link settledFileTombstones}
 * needs to know whether the page ends inside a run of rows at one position. One more row than the page is read, which decides
 * both without a second query.
 *
 * `rows` is what is sent, `through` every row the page covers. They differ by the deletions {@link withoutReplaced} leaves out, and the end of the page
 * and what a `200` proves are read from `through`: a page of which nothing is sent does not stop the pages behind it, and a deletion that no
 * member may be sent does not wait for ever for a member to confirm it.
 */
export async function publishedFileTombstonePage(
  spaceId: string, after: IsoPosition, limit: number = FILE_TOMBSTONE_PAGE,
): Promise<{ rows: PositionedFileTombstone[]; through: PositionedFileTombstone[]; next: string | null; peek: PositionedFileTombstone | undefined }> {
  const read = await publishedRows(spaceId, { after, limit: limit + 1 });
  const through = read.slice(0, limit);
  const last = through[through.length - 1];
  return {
    rows: await withoutReplaced(spaceId, through), through,
    next: read.length > limit && last ? encodeIsoCursor({ at: last.positionAt, id: last._id }) : null, peek: read[limit],
  };
}

/**
 * Which of a sent page's rows a `200` PROVES delivered, given the first row it did not send (`peek`, or `undefined` at the
 * end): all of them, unless the page ends inside a RUN of rows at one position — then every row at that position is left out,
 * because the rest of the run is still to send and an acknowledgement at the position would let a prune take it.
 * The position is the only thing acknowledged, so this is the file-tombstone twin of `completeThrough` (`sync/watermark.ts`):
 * a transfer is complete through a position only when nothing more can arrive at it. A page that is ONE run proves nothing.
 */
export function settledFileTombstones<T extends { positionAt: string }>(sent: readonly T[], peek: { positionAt: string } | undefined): T[] {
  const last = sent[sent.length - 1];
  if (last === undefined || peek === undefined || peek.positionAt !== last.positionAt) return [...sent];
  return sent.filter(t => t.positionAt !== last.positionAt);
}

/**
 * Remove the published tombstones at or below an acknowledged push position (`brain/tombstone-prune.ts` decides it), and
 * below the position cap ({@link settledPositionCap}): a position an open hold stamped has not landed, so no acknowledgement
 * covers it however it was read. A pending one is never removed here: no peer was sent it, so no acknowledgement covers it.
 * A tombstone stored before positions existed is placed first ({@link positionLegacyFileTombstones}), above the cap of this pass, so it
 * goes in a later one, once that place is acknowledged. Judged by its `deletedAt` it would go with a newer one that was acknowledged,
 * although no member was sent it. One that cannot be placed is never removed.
 *
 * Read in pages and removed by id, because two kinds of row are KEPT whatever was acknowledged ({@link keepsAfterPrune}): a
 * published tombstone whose path holds a pending one (the pending one is published next, and with nothing at the path to
 * cover it, it would be a second tombstone below a position every peer acknowledged), and one that carries a move's marker
 * until it is a day old. A page that fails is thrown to the walk, which says it once and tries again next cycle.
 */
export async function pruneFileTombstonesUpTo(spaceId: string, upTo: string): Promise<number> {
  try { assertSpaceTakesWrites(spaceId, 'files'); } catch (err) { if (isActRefusal(err)) return 0; throw err; }
  // Before the placing, which stamps at or above it.
  const cap = await settledPositionCap(spaceId);
  await positionLegacyFileTombstones(spaceId);
  let removed = 0;
  let after: IsoPosition = pruneResume.get(spaceId) ?? ISO_READ_START;
  for (let pages = 0; pages < PRUNE_PAGES_PER_PASS; pages++) {
    const page = await ask<PrunableRow>(spaceId, FILE_TOMBSTONE_QUERIES.prunePage({ after, cap, upTo, limit: FILE_TOMBSTONE_PAGE }), PRUNABLE);
    removed += await removeUnlessKept(spaceId, page);
    const last = page[page.length - 1];
    // The end: the next pass starts over.
    if (page.length < FILE_TOMBSTONE_PAGE || !last?.positionAt) { pruneResume.delete(spaceId); return removed; }
    after = { at: last.positionAt, id: last._id };
  }
  // The budget is used: the next pass resumes after the last row examined.
  pruneResume.set(spaceId, after);
  return removed;
}

const PRUNABLE = { _id: 1, path: 1, positionAt: 1, deletedAt: 1, move: 1 } as const;

/** How many pages of acknowledged tombstones one prune pass removes before it gives the space back (the next pass resumes where it stopped). */
export const PRUNE_PAGES_PER_PASS = 20;

/** Where the last pass over a space stopped, so the next resumes after it: absent once a pass reaches the end. */
const pruneResume = new Map<string, IsoPosition>();

/** Remove the rows of one prune page that may go, by id, and count them. */
async function removeUnlessKept(spaceId: string, page: readonly PrunableRow[]): Promise<number> {
  if (page.length === 0) return 0;
  const pendingPaths = new Set((await tombstonesAtPaths<{ path: string }>(spaceId, page.map(r => r.path),
    chunk => FILE_TOMBSTONE_QUERIES.pendingByPath({ paths: chunk }).filter, { path: 1 })).map(p => p.path));
  const keepMarkersAfter = new Date(Date.now() - MOVE_MARKER_KEEP_MS).toISOString();
  // A marker row a day old goes only when its move is not still owed (`removeUnlessOwed`): age is not the question, the move is.
  return removeUnlessOwed(spaceId, page.filter(r => !keepsAfterPrune(r, pendingPaths, keepMarkersAfter)), PUBLISHED);
}

/**
 * Whether the prune keeps this row though it was acknowledged: its path holds a pending tombstone, or it carries a move's
 * marker and is dated within {@link MOVE_MARKER_KEEP_MS} (`keepMarkersAfter` is the instant that long ago; its place can lie ahead). A marker row older
 * than that goes unless its move is still OWED ({@link removeUnlessOwed}): no row is unprunable for ever, and the TTL settle clears
 * the marker of a move that is finished.
 */
function keepsAfterPrune(row: PrunableRow, pendingPaths: ReadonlySet<string>, keepMarkersAfter: string): boolean {
  if (pendingPaths.has(row.path)) return true;
  return row.move !== undefined && (row.deletedAt ?? '') >= keepMarkersAfter;
}

/**
 * Remove the held tombstones that an arriving NEWER version of their path supersedes: for each `{ path, seq }` those with
 * a `rowSeq` below `seq`. Called once the version has LANDED (a write that failed keeps the deletion). A tombstone with no
 * `rowSeq` names no version, so no arrival is known to be newer than it and it stays — the stated limit of one held from
 * before this release.
 */
export async function supersedeFileTombstones(spaceId: string, landed: ReadonlyArray<{ path: string; seq: number }>): Promise<number> {
  if (landed.length === 0) return 0;
  // A row with a move's marker is not removed by the bulk delete: it is read, and goes only when its move is not still owed
  // ({@link removeUnlessOwed}) — a newer version of the SOURCE path arriving does not finish a move.
  const ops = landed.map(l => ({ deleteMany: { filter: asFilter<StoredFileTombstone>({ path: l.path, rowSeq: { $lt: l.seq }, ...PUBLISHED, 'move.from': { $exists: false } }) } }));
  let removed = 0;
  await writeInOneCommands(ops, async (slice, { ordered }) => {
    const r = await tombstonesOf(spaceId).bulkWrite(asBulk<StoredFileTombstone>(slice), { ordered });
    removed += r.deletedCount ?? 0;
  }, { ordered: false, commandKindOf: bulkCommandOf });
  const newest = new Map<string, number>();
  for (const l of landed) newest.set(l.path, Math.max(newest.get(l.path) ?? 0, l.seq));
  const marked = (await tombstonesAtPaths<{ _id: string; path: string; rowSeq?: number; move?: MoveMarker }>(spaceId, [...newest.keys()],
    chunk => ({ path: { $in: chunk }, ...PUBLISHED, 'move.from': { $exists: true } }), { _id: 1, path: 1, rowSeq: 1, move: 1 }))
    .filter(t => typeof t.rowSeq === 'number' && t.rowSeq < (newest.get(t.path) ?? 0));
  return removed + await removeUnlessOwed(spaceId, marked, PUBLISHED);
}

/** The steps of a peer's deletion (`files/relayed-tombstone-rows.ts`) as the operations of one bulk write. */
const asOps = (steps: readonly RowStep[]) => steps.map(({ filter, update, upsert }) => (
  { updateOne: { filter: asFilter<StoredFileTombstone>(filter), update: asUpdate<StoredFileTombstone>(update), ...(upsert ? { upsert } : {}) } }));

/** The notes a stopped page left for `ids`, by id: what the page, sent again, reads before it judges a file at their paths ({@link notedDeletionEnded}). */
export function relayedNotes(spaceId: string, ids: readonly string[]): Promise<Map<string, NotedDeletion>> {
  return readTombstonesById<NotedDeletion>(spaceId, ids, { path: 1, issuer: 1, rowSeq: 1, contentHash: 1, nothingToErase: 1 }, RELAYED_NOTE);
}

/**
 * Note a peer's deletions BEFORE their files are removed: pending rows, served to nobody, that carry the hash of what is about to be erased. Only the
 * file's row knows that hash, and the row goes with the file. Without the note, a store that fails after the removal leaves a deletion that the page,
 * sent again, records with no hash, and a peer that still holds the bytes brings the file back.
 *
 * A note that is there already is renewed, and takes a new hash only from a `doc` that has one, which is a removal: a deletion that finds a
 * re-created file has nothing to erase, and its note keeps what was erased before. A note says `nothingToErase` only from its first writing, and until
 * a removal is noted on it. A published row is never touched. Returns the wipe
 * generation the notes stand under, for {@link storeRelayedFileTombstones}.
 */
export async function noteRelayedFileTombstones(spaceId: string, docs: readonly RelayedFileTombstone[]): Promise<number> {
  assertSpaceTakesWrites(spaceId, 'files');
  const generation = wipeGenerationOf(spaceId);
  // A timer, so the wall clock's, as for an own pending row.
  const settleAt = new Date().toISOString();
  for (const slice of inChunks(docs, FILE_TOMBSTONE_PAGE)) {
    const ops = slice.flatMap(d => asOps(noteSteps(spaceId, d, settleAt)));
    await admitSpaceWrite(spaceId, 'files', () => writeInOneCommands(ops,
      (part, { ordered }) => tombstonesOf(spaceId).bulkWrite(asBulk<StoredFileTombstone>(part), { ordered }), { ordered: false, commandKindOf: bulkCommandOf }));
  }
  return generation;
}

/** Delete `notes` where they are still as they were read (`settleAt`): one that its page has renewed since stays. Returns how many went. */
async function dropNotesAsRead(spaceId: string, notes: readonly ToPublish[]): Promise<number> {
  let dropped = 0;
  await admitSpaceWrite(spaceId, 'files', () => writeInOneCommands(
    notes.map(t => ({ deleteOne: { filter: asFilter<StoredFileTombstone>({ _id: t._id, ...RELAYED_NOTE, settleAt: t.settleAt }) } })),
    async (slice, { ordered }) => { dropped += (await tombstonesOf(spaceId).bulkWrite(asBulk<StoredFileTombstone>(slice), { ordered })).deletedCount; },
    { ordered: false, commandKindOf: bulkCommandOf }));
  return dropped;
}

/** Take back the note of a peer's deletion that is not applied after all. */
export async function dropRelayedNote(spaceId: string, id: string): Promise<void> {
  await dropPendingById(spaceId, [id]);
}

/**
 * Keep tombstones a peer delivered, to pass them on: the wire fields — with the ISSUER that signed the deletion, so the next
 * hop judges it as that issuer's — and this instance's own: the position (the RECEIVE time, never the sender's clock), the
 * hash of what was erased here, and the upstream it stood on. A noted one ({@link noteRelayedFileTombstones}) becomes published as it was
 * noted, one with no row is written whole (but not one a settle hands in), and a published one is left as it is, so the same page twice gives a
 * deletion one place.
 * In the space the door ADMITTED, in slices of one page each: a slice shares ONE receive time, taken and held with its write
 * ({@link withPositionHeld}), so a page of any length is never acknowledged above a row that has not landed. A relayed row is
 * marked `origin: 'relayed'`: it says a PEER deleted the path, and never covers a delete this instance made itself.
 *
 * `generation` is the wipe generation the deletions were applied under. A space wiped since refuses them as a wipe that still runs does: written now,
 * they would stand in a space that was just emptied, and answered as stored, the sender would never send them again. Checked inside the admitted
 * write, which a wipe waits for, so it needs no lock.
 */
export async function storeRelayedFileTombstones(
  spaceId: string, docs: readonly RelayedFileTombstone[], generation: number = wipeGenerationOf(spaceId),
): Promise<void> {
  assertSpaceTakesWrites(spaceId, 'files');
  for (const slice of inChunks(docs, FILE_TOMBSTONE_PAGE)) {
    // Each slice CREATES rows: ONE admitted and counted unit from its own check (`admitSpaceWrite`), so an act registered between slices refuses
    // the next and one registered during a slice waits for it.
    await admitSpaceWrite(spaceId, 'files', () => {
      if (wipeGenerationOf(spaceId) !== generation) {
        throw new SpaceNotWritableError(spaceId, SPACE_ACT_KINDS.wipe.writeRefusalWhy(), SPACE_ACT_KINDS.wipe.writeRefusalCode);
      }
      return withPositionHeld(spaceId, (receivedAt) => {
        const ops = slice.flatMap(d => asOps(publishSteps(spaceId, d, receivedAt)));
        return writeInOneCommands(ops, (part, { ordered }) => tombstonesOf(spaceId).bulkWrite(asBulk<StoredFileTombstone>(part), { ordered }),
          { ordered: false, commandKindOf: bulkCommandOf });
      }, 'file.tombstone.relayed');
    });
  }
}
