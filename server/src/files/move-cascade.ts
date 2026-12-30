/**
 * Moving a file or directory — one cascade, shared by the REST `PATCH` and the MCP `move_file` tool.
 *
 * A move is not a rename of the bytes. What belongs to the path has to follow it: the metadata record, the rows a conversion derived
 * from it (chunks, the converted Markdown, extracted images, and the caption and face rows under those), the sidecar files on disk,
 * the links, the job queue, and a sync tombstone for every path left behind. Both doors wrote this sequence out, both did the same
 * part of it, and neither did the rest.
 *
 * ## The order, and what each step is there for
 *
 *  1. **Refuse what cannot be done, before anything is written**: a source that is not there and owes nothing (404, checked first so
 *     the order of refusals is the caller's), a move onto itself or into its own subtree, a destination a regular file blocks, and a
 *     destination something stands at (`assertDestinationFree`, `files/destination.ts`: bytes, a live record, a live directory's sidecar
 *     tree) or whose ids another file's rows hold (`DestinationExists`, `files/move-plan.ts`). **A move never replaces anything**, and
 *     only the FIRST attempt of a move refuses: the finish of a move whose bytes already moved is the move itself, and meets its own
 *     destination.
 *  2. **Hold the jobs** (`holdJobsForMove`), before a byte moves. A conversion started by the upload can still be running; left
 *     alone it would finish afterwards and insert its chunk rows under the OLD path, which nothing would ever delete. A run that has not yet
 *     committed finds its claim gone and writes nothing; a run that did leaves rows where the batches below find them; a run that
 *     finds the file missing asks whether a move of that path is owed before it reconciles "a deleted source".
 *  3. **Write the tombstones PENDING, with the move's marker**, then move the bytes under them: each is published once ITS bytes
 *     have moved (`files/tombstones.ts`). The marker (`files/move-markers.ts`) is what tells a retry "this is a move I began", as against an orphan source
 *     beside an unrelated file at the destination, and it records what the bytes were (size and mtime, so the bytes at the
 *     destination can be told from a different file's) and who asked. An act that cannot record its removal does not begin.
 *  4. **Carry the records in BATCHES**, each one transaction under a byte budget (`files/move-timing.ts`): the file rows, every row
 *     derived from them, their hash cache entries (`files/path-keyed-cache.ts`) and the jobs are re-keyed together (`files/rekey-rows.ts`),
 *     after the batch's links were converged onto the new ids and before the old ids' links are removed (`files/move-links.ts`). Whatever
 *     fails, each file is wholly at its old path or wholly at its new one. A batch is one write unit of the space (`admitSpaceWrite`),
 *     counted until its commit has ended: a wipe or a rename of the space waits for it, and the batch after it is refused.
 *  5. **Re-point the edges** that name a moved file (`files/move-edges.ts`), in slices, once every record is at its new path.
 *  6. **Re-queue the embed work** once every batch has committed (`files/file-embed-work.ts`): a moved file's embed text is built from
 *     its path, so the vector it carried is the old path's. Read from the rows at the destination, best-effort, never making the move owed.
 *  7. **Forget the marker** only when nothing of the move is still owed.
 *
 * ## What a failure after the bytes moved is
 *
 * `MoveStillOwed` — never swallowed, never a success. The bytes are at the destination and some records are not, and the move is
 * finished by the retry of the request or, if nobody retries, by housekeeping (`files/finish-owed-moves.ts`); nothing that runs by
 * itself forgets the marker or removes the records while it is owed (`moveIsOwed`). A sidecar whose bytes cannot be moved keeps the
 * move owed: its rows do not move away from their bytes. **The one exception is a sidecar whose destination something else took
 * after the bytes moved (`DestinationExists`, and only that answer: an I/O fault stays owed):** no retry will find it gone, so the
 * move finishes without that sidecar — the occupant untouched, the moved file's own sidecar at the source removed with its rows and
 * jobs (`removeSidecarsAMoveCouldNotPlace`), the moved record carrying no `convertedFileId`, one log line and
 * `ythril_file_moves_finished_without_sidecar_total`. A sidecar destination holding only DEBRIS (the sidecars of a file that has
 * neither bytes nor a record) is removed before the bytes move (`assertDestinationFree` names it), so a move onto a name a converted
 * file once had finishes; a live record of ANOTHER file that arrived at an id the move still has to take is `DestinationHeldAfterMove`
 * (`409`), which keeps the move owed until that file is gone, and says the bytes already moved. The refusal of an act that took the space
 * meanwhile (a wipe, a rename) is answered as that act's own `409`: the move is owed all the same, but nobody can promise that it will be
 * completed in a space that is being emptied.
 *
 * ## A half-made link
 *
 * The bytes of a file move by a hard link and the removal of the old name (`files/stored-bytes.ts`). A crash between the two leaves
 * two names, which only the begun-move marker tells from an operator's hard link: a retry (the first-attempt branch, the source still
 * has bytes) finishes it through the same step, and housekeeping does before it carries the records (`finishHalfLinkedMove`).
 *
 * ## One run at a time
 *
 * The runs of one `(space, src, dst)` take turns (`files/move-flight.ts`): the request, its retry and housekeeping cannot interleave.
 * A run that waited sees what the one before it left, so a retry that arrives behind a run that finished it is the "retried move
 * after it was finished" that answers 404, as the documentation says.
 *
 * ## An abandoned move
 *
 * A marker whose bytes at the destination are NOT the ones that moved (an unrelated file replaced them) is not owed and is never
 * finished: nothing is overwritten. The links the move had already converged onto the destination are removed when the marker is
 * cleared (`removeConvergedLinks`).
 */
import { moveFile, finishHalfLinkedMove, listFilesRecursive } from './files.js';
import { holdJobsForMove, releaseMoveHold, extendMoveHold, markSpaceMayHaveWork, rekeyJobsForMove } from './media/job-queue.js';
import { movedId, movedPairs, sidecarsOf, type PathKind } from './moved-paths.js';
import { kindAt, movedSidecars } from './sidecar-disk.js';
import { removeTree } from './remove-tree.js';
import { resolveSafePathChecked } from './sandbox.js';
import { bytesPresentAt, isOneNameUnderTwoSpellings } from './stored-bytes.js';
import { bytesHeldAt } from './held-spelling.js';
import { actUnderPendingTombstones, pendingAmong, readFileDeletionClock, settleBegunMove, withPendingTombstones } from './tombstones.js';
import { abandonMove, forgetFinishedMove, moveIsOwed, moveMarkerOf } from './move-markers.js';
import { bytesIdentityAt, pairOnDisk } from './move-marker-reads.js';
import { admitSpaceWrite, isActRefusal } from '../spaces/space-write-gate.js';
import { ActNotRecorded, DestinationExists, DestinationHeldAfterMove, FileSystemFault, MoveStillOwed } from './act-answers.js';
import { assertDestinationFree, assertDestinationReachable, assertNotMovedIntoItself } from './destination.js';
import { batchesOf, holdsAtDestination, planMove, rebuiltFileRow, type MoveBatch, type MovePlan } from './move-plan.js';
import { convergeLinks, retireLinks, type LinkMove } from './move-links.js';
import { carryEdges } from './move-edges.js';
import { moveTiming } from './move-timing.js';
import { runMoveOnce } from './move-flight.js';
import { StaleRekeyPlan, rekeyRows } from './rekey-rows.js';
import { readStoredById } from '../db/read-by-id.js';
import { inHeldTransaction } from '../brain/held-transaction.js';
import { withLandingStamp, localRow, arrivalRow, type LandingRow, type LocalLanding, type ArrivalLanding } from '../sync/record-position-stream.js';
import { feedMarkerRow } from './feed-marker.js';
import { raiseFileFeedFloorOver } from './file-feed-floor.js';
import { versionsFor } from '../util/version-stamp.js';
import { isDuplicateKey } from '../db/write-errors.js';
import { spaceCollection } from '../db/space-collection.js';
import { NotFoundError, notFoundSentence } from '../util/errors.js';
import { toDocId } from '../util/paths.js';
import type { FileMetaDoc } from '../config/types.js';
import { emitWebhookEvent } from '../webhooks/dispatcher.js';
import type { WebhookActor } from '../webhooks/webhook-actor.js';
import { fileMoveBatchReplansTotal, fileMoveRowsReplacedTotal, fileMovesFinishedWithoutSidecarTotal } from '../metrics/registry.js';
import { log, peerList, peerText } from '../util/log.js';
import { removeSidecarsAMoveCouldNotPlace } from './converters/pipeline.js';
import { carryPathKeyedCache, forgetPathKeyedCache } from './path-keyed-cache.js';
import { requeueEmbedWorkOfMovedRows } from './file-embed-work.js';
import { adoptLegacyRowsUnder } from './legacy-file-keys.js';

const why = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Every file path the move takes away, for the tombstones: the files themselves (`moved`, gone with the rename) and
 * their sidecars (`sidecars`, gone only once `completeMove` moves them, which can fail). Sync has no rename
 * detection, so a path without a tombstone is still advertised by a peer's manifest and comes back on the next pull.
 */
async function pathsLeaving(spaceId: string, src: string, dst: string): Promise<{ moved: string[]; sidecars: string[] }> {
  // What `src` IS decides which sidecars it owns, so it is read from the disk (`isStoredDirectory`), never inferred from whether it
  // has children: an empty directory has none and is still a directory, whose trees are not a file's converted Markdown.
  const kind = await kindAt(spaceId, src);
  const children = await listFilesRecursive(spaceId, src);
  return { moved: children.length > 0 ? children : [src], sidecars: await sidecarsLeaving(spaceId, src, dst, kind) };
}

/** The stored files of the sidecars that are still at the source of a move of a `kind`: every one under a tree, or the one file it is. */
async function sidecarsLeaving(spaceId: string, src: string, dst: string, kind: PathKind): Promise<string[]> {
  const sidecars: string[] = [];
  for (const { from } of await movedSidecars(spaceId, src, dst, kind)) {
    const under = await listFilesRecursive(spaceId, from);
    if (under.length > 0) sidecars.push(...under);
    else if (await bytesPresentAt(spaceId, from)) sidecars.push(from);
  }
  return sidecars;
}

/**
 * Re-key one batch: converge the batch's links onto their new ids, then ONE transaction for the file rows, the rows derived from
 * them and the jobs (with the flagged audit rows at the destination removed, and the debris and the move's own late rows there
 * replaced: never a live file's), then — only once
 * it has committed — wake the worker and take the old ids' links off. The worker is never woken before the commit: it would find no
 * row at the new id, report the job gone, and have it deleted.
 */
async function carryBatch(spaceId: string, plan: MovePlan, batch: MoveBatch, held: readonly string[]): Promise<void> {
  const { src, dst, kind } = plan;
  const links: LinkMove[] = movedPairs(batch.linkFiles, src, dst);
  await convergeLinks(spaceId, links);

  const moves = batch.rows.map(r => ({ from: r.from, to: r.to }));
  const filesColl = spaceCollection(spaceId, 'files');
  const first = batch.rows[0];
  const firstJob = batch.jobIds[0];
  const jobTo = firstJob === undefined ? undefined : movedId(firstJob, src, dst);
  // A commit whose reply was lost has landed: the batch's first row is at its new id and no LIVE row is at its old one (the move leaves a feed marker
  // there, bundle-255, which is not the row).
  const landed = async (): Promise<boolean> => {
    if (first) {
      const seen = await readStoredById<{ _id: string; feedMarker?: true }>(filesColl, [first.from, first.to], { _id: 1, feedMarker: 1 });
      return seen.has(first.to) && (!seen.has(first.from) || seen.get(first.from)!.feedMarker === true);
    }
    if (firstJob !== undefined && jobTo) {
      const seen = await readStoredById<{ _id: string }>(spaceCollection(spaceId, 'mediaJobs'), [firstJob, jobTo], { _id: 1 });
      return seen.has(jobTo) && !seen.has(firstJob);
    }
    return false;
  };
  let jobsMoved = 0;
  if (moves.length > 0 || batch.jobIds.length > 0) {
    // Under the position floor (`inHeldTransaction`): the rows are rebuilt with a fresh position, and a position written inside a session has
    // not committed when its write returns, so no reader may be handed one above it until the transaction has.
    jobsMoved = await inHeldTransaction(spaceId, 'file.move', async (session) => {
      if (moves.length > 0) {
        // Each moved row takes a NEW version and a fresh position. The version is above the one the row had (read here, in the session, so it is the
        // one the rebuild reads: one snapshot) and above every deletion held for its new path, file tombstones included (`versionsFor`, the one stamper):
        // a peer holding the path's tombstone refuses a row at or below it (`shadowDecision`), and a file moved back to a path it left would come back at the
        // version that path's own tombstone names. A row with no version stays without one and is given no position. The author and `updatedAt` stay
        // the row's (Q-419; `rebuiltFileRow`).
        const versions = await readStoredById<{ seq?: number; parentFileId?: string }>(filesColl, moves.map(m => m.from), { seq: 1, parentFileId: 1 }, { session });
        const stamped = moves.filter(m => typeof versions.get(m.from)?.seq === 'number');
        const had = new Map(stamped.map(m => [m.to, versions.get(m.from)!.seq!] as const));
        const stamps = await versionsFor(spaceId, stamped.map(m => m.to), { parts: ['files'], known: had, session });
        // A FILE row (not a derived one) with no version (pre-4.0) still takes a position, so the change feed lists it at its new path (bundle-255).
        const isFile = (from: string): boolean => versions.has(from) && versions.get(from)!.parentFileId === undefined;
        const unstamped = moves.filter(m => typeof versions.get(m.from)?.seq !== 'number' && isFile(m.from));
        // And each moved FILE row leaves a feed marker at its old path, positioned in the same block, so a client hears the old path went.
        const leaving = moves.filter(m => isFile(m.from));
        // The audit rows and markers the move replaces at its new ids are deletions the feed has served: the floor is raised over them FIRST.
        if (batch.flagged.length > 0) {
          const replacedRows = await readStoredById<{ pos?: number }>(filesColl, batch.flagged, { pos: 1 }, { session });
          await raiseFileFeedFloorOver(spaceId, [...replacedRows.values()]);
        }
        const landings = [
          ...stamps.map(s => localRow(s.version)),
          ...unstamped.map(() => arrivalRow(0)),
          ...leaving.map(m => arrivalRow(versions.get(m.from)?.seq ?? 0)),
        ] as LandingRow[];
        await withLandingStamp(spaceId, landings, async (patches) => {
          const landingTo = new Map<string, LocalLanding | ArrivalLanding>([
            ...stamped.map((m, i) => [m.to, patches[i]!] as const),
            ...unstamped.map((m, i) => [m.to, patches[stamped.length + i]!] as const),
          ]);
          const markerAt = new Map(leaving.map((m, i) => [m.from, patches[stamped.length + unstamped.length + i]!] as const));
          const deletedAt = new Date().toISOString();
          await rekeyRows<FileMetaDoc>(filesColl, session, {
            moves,
            rebuild: (row, to) => rebuiltFileRow(row, to, src, dst, plan.unplacedSidecars, landingTo.get(to) as LocalLanding | undefined),
            // A row at a new id that the plan did not name appeared since it was made: the plan is stale, and is made again.
            refuse: (to) => new StaleRekeyPlan(`a row appeared at '${to}' since the batch was planned`),
            replacements: { replaced: batch.replaced, flagged: batch.flagged },
            leave: (_row, from) => { const at = markerAt.get(from); return at ? feedMarkerRow(spaceId, from, at, deletedAt) : null; },
          });
        }, 'file.move');
        // The hash cache entries of the moved rows, in the same transaction: the rows and their entries commit together.
        await carryPathKeyedCache(spaceId, session, moves);
      }
      return rekeyJobsForMove(spaceId, src, dst, held, kind, { session, jobIds: batch.jobIds });
    }, { landed });
  }
  if (jobsMoved > 0) markSpaceMayHaveWork(spaceId);
  if (batch.replaced.length > 0) fileMoveRowsReplacedTotal.labels({ space: spaceId }).inc(batch.replaced.length);
  await retireLinks(spaceId, links.map(l => l.from));
}

/** {@link carryBatch}, planned again (up to `maxReplans` times) when what stood at the destination changed between the plan and the transaction. */
async function carryBatchReplanning(spaceId: string, plan: MovePlan, batch: MoveBatch, held: readonly string[]): Promise<void> {
  let current = batch;
  for (let replans = 0; ; replans++) {
    try {
      // Both families that it writes, and its whole length: the two steps of the links stand outside the transaction.
      await admitSpaceWrite(spaceId, ['files', 'links'], () => carryBatch(spaceId, plan, current, held));
      return;
    } catch (err) {
      if (!(err instanceof StaleRekeyPlan || isDuplicateKey(err)) || replans >= moveTiming().maxReplans) throw err;
      fileMoveBatchReplansTotal.labels({ space: spaceId }).inc();
      const holds = await holdsAtDestination(spaceId, current.rows, plan.dst, plan.kind, 'after-the-bytes');
      // What this finish may not take is the one thing a re-plan can still find: a live record of another file that arrived at an id the
      // batch takes. It is the same refusal the finish makes before its first batch, for a row that came later.
      const held = holds.refused[0];
      if (held) throw new DestinationHeldAfterMove(held.id, plan.src, plan.dst, held.heldBy);
      current = { ...current, flagged: [...holds.flagged], replaced: [...holds.replaced] };
    }
  }
}

/**
 * The files of the plan whose bytes are at the source again — a re-upload after the move: their rows describe a new file and stay where
 * they are. **Not when the source and the destination are ONE entry under two spellings** (a case-only rename, in any path component,
 * on a case-insensitive file system): the old spelling still names the moved file, so "bytes at the source" is the file itself, and
 * reading it as a re-upload stranded the record at the old id. `isAlias` is the question, replaceable by a test so the rule is held on
 * every file system.
 */
export async function cameBackAtSource(
  spaceId: string, plan: MovePlan, isAlias: (spaceId: string, plan: MovePlan) => Promise<boolean> = aliasOf,
): Promise<Set<string>> {
  if (await isAlias(spaceId, plan)) return new Set();
  if (plan.kind === 'file') return new Set(await bytesPresentAt(spaceId, plan.src) ? [plan.src] : []);
  return new Set((await listFilesRecursive(spaceId, plan.src)).map(p => toDocId(String(p))));
}

/** Whether the plan's source and destination are one directory entry, under whichever spelling it has now (`pairOnDisk`, the one reading of it). */
const aliasOf = async (spaceId: string, plan: MovePlan): Promise<boolean> => await pairOnDisk(spaceId, plan.src, plan.dst) !== 'apart';

/**
 * What the caller of a move is told when `err` stopped its completion, or the listing of the sidecars that a later try begins with: the bytes have moved,
 * so the move is owed, however that step words its own failure ("a retry does not help" is not true of it). The log says what it was; a
 * {@link FileSystemFault} names no path, so its cause is what is written.
 */
function stillOwed(spaceId: string, src: string, dst: string, err: unknown): MoveStillOwed {
  log.warn(`The move ${peerText(spaceId)}, ${peerText(src)} → ${peerText(dst)} stopped after its bytes moved and is owed: `
    + peerText(why(err instanceof FileSystemFault ? err.cause : err)));
  return new MoveStillOwed(src, dst, err);
}

/**
 * Everything that follows the bytes, in the order a retry can finish: the sidecars' bytes, the settle of the tombstones the move
 * left pending, then the records in batches, then the edges in slices. A failure of any of it is {@link MoveStillOwed} — the marker stays, the jobs stay held —
 * and nothing in here swallows one. The marker is forgotten only when the move is no longer owed.
 *
 * It is the move itself, so it meets its own destination and never refuses it as one: the sidecars move by the step of a move that has
 * begun (`begun: true`, so its own half-made link is finished and not refused), and the rows at the new ids are classified as
 * `after-the-bytes` (`holdsAtDestination`). **The one thing it refuses** is a live record of ANOTHER file holding an id its records
 * need: `DestinationHeldAfterMove`, thrown before the first batch (nothing is half-carried) and by a re-plan that finds one later,
 * unwrapped: the marker stays, the jobs stay held, the move stays owed and says so, and deleting that file lets it finish. The refusal of an act that took the
 * space (`isActRefusal`) is unwrapped too.
 */
async function completeMove(spaceId: string, src: string, dst: string, held: readonly string[], actor: WebhookActor | undefined): Promise<void> {
  let unplacedAtSource: readonly string[] = [];
  let kindMoved: PathKind = 'file';
  try {
    // The bytes have moved, so what the path IS is read where they went.
    const kind = await kindAt(spaceId, dst);
    let sidecarFailed = false;
    let refusedByAct: unknown;
    const unplaced: Array<{ from: string; to: string }> = [];
    for (const sidecar of await movedSidecars(spaceId, src, dst, kind)) {
      if (!(await bytesPresentAt(spaceId, sidecar.from))) continue;
      await moveFile(spaceId, sidecar.from, sidecar.to, { begun: true }).catch((err: unknown) => {
        // Something else stands at the sidecar's destination (`DestinationExists`, the one answer that says so): the occupant is not ours to
        // touch, and no retry will ever find it gone. Any other failure of a sidecar keeps the move owed.
        if (err instanceof DestinationExists) { unplaced.push(sidecar); return; }
        sidecarFailed = true;
        if (isActRefusal(err)) refusedByAct = err;
        log.warn(`move sidecar error for ${peerText(spaceId)}, ${peerText(sidecar.from)} → ${peerText(sidecar.to)}: ${peerText(why(err))}`);
      });
    }
    // The move finishes without the sidecars an occupant took (Q-467): what is left of them at the source (the bytes, their rows, their jobs)
    // goes, and the moved file's pointer to a converted copy is not carried (`rebuiltFileRow`). Only when every other sidecar was placed: a move
    // that stays owed meets the occupant again on its retry, and decides then.
    if (!sidecarFailed && unplaced.length > 0) {
      await removeSidecarsAMoveCouldNotPlace(spaceId, src, kind, unplaced.map(s => s.from));
      fileMovesFinishedWithoutSidecarTotal.inc();
      log.warn(`The move ${peerText(spaceId)}, ${peerText(src)} → ${peerText(dst)} finished without its sidecar: ${peerList(unplaced.map(s => s.to))} already exists and was left as it is. `
        + 'The moved file has no converted copy until it is reprocessed.');
    }
    // Every byte this move will carry has moved, or failed to: the tombstones it left pending are settled from the disk. A sidecar that
    // could not move is still here, so its tombstone is dropped rather than published.
    await settleBegunMove(spaceId, src, dst);
    if (sidecarFailed) throw refusedByAct ?? new Error('a sidecar of the moved path could not be moved, so its records stay with its bytes');

    const plan: MovePlan = { ...await planMove(spaceId, src, dst, kind, 'after-the-bytes'), unplacedSidecars: unplaced.map(s => s.from) };
    const refused = plan.refusedAtDestination[0];
    if (refused) throw new DestinationHeldAfterMove(refused.id, src, dst, refused.heldBy);
    const cameBack = await cameBackAtSource(spaceId, plan);
    const batches = batchesOf(plan, moveTiming().txnBytes).map(b => ({
      ...b,
      rows: b.rows.filter(r => !cameBack.has(r.group)),
      linkFiles: b.linkFiles.filter(f => !cameBack.has(f)),
    }));
    let started = false;
    for (const batch of batches) {
      if (started) await extendMoveHold(spaceId, plan.src, kind);
      started = true;
      await carryBatchReplanning(spaceId, plan, batch, held);
    }
    // The edges, once every record is at its new path: one that names a path its file did not reach would be worse than one left behind.
    await carryEdges(spaceId, { src, dst, kind }, { cameBack: () => cameBackAtSource(spaceId, plan), actor });
    // Everything has been carried: the tombstones a case-only rename kept pending (its old spelling answers on the disk whether or not the
    // rename happened, so only the records and edges say) are published now. For any other move this finds nothing pending.
    await settleBegunMove(spaceId, src, dst);
    // What no row carried: the cache entries of rowless files under the source (a conflict copy, unrecorded bytes) and of its sidecars'
    // trees. Forgotten, not carried — the next manifest walk hashes them at the destination once.
    const trees = sidecarsOf(src, kind);
    await forgetPathKeyedCache(spaceId, {
      ids: [src, ...trees.filter(s => s.shape === 'file').map(s => s.path)],
      under: [...(kind === 'directory' ? [src] : []), ...trees.filter(s => s.shape === 'tree').map(s => s.path)],
    });
    unplacedAtSource = plan.unplacedSidecars ?? [];
    kindMoved = kind;
  } catch (err) {
    const owed = stillOwed(spaceId, src, dst, err);
    throw err instanceof DestinationHeldAfterMove || isActRefusal(err) ? err : owed;
  }
  // Every batch has committed: the moved rows are queued at their new ids — read from the rows at the destination, so the batches an earlier
  // attempt of an owed move committed are queued too — and their old ids' jobs retired. Best-effort, never thrown (`file-embed-work.ts`):
  // the records are moved, and a queue fault must not leave the move owed. BEFORE the marker goes, so a crash in between is finished again.
  await requeueEmbedWorkOfMovedRows(spaceId, { src, dst, kind: kindMoved, unplaced: unplacedAtSource });
  // Finished: nothing is owed, so its marker must not make a later orphan at `src` look like this move. A move that is still owed
  // (something of it was not carried: a file whose bytes came back) keeps its marker.
  await forgetFinishedMove(spaceId, src, dst);
}

/** A source with no bytes: a move this instance began and a failure stopped is finished; anything else is an orphan beside whatever is at the destination. */
async function finishOrRefuse(spaceId: string, src: string, dst: string, actor: WebhookActor | undefined): Promise<void> {
  // Without the marker this is an orphan `src` beside an unrelated `dst`; "completing" it would overwrite that file's jobs, chunks and
  // sidecars, so it is refused. A path that cannot be looked at is thrown, never read as "not owed".
  if (!(await moveIsOwed(spaceId, src, dst))) {
    await abandonMove(spaceId, src, dst);
    throw new NotFoundError(notFoundSentence('Path', src, { space: spaceId }));
  }
  await finishBegunMove(spaceId, src, dst, actor);
}

/**
 * Finish a move whose bytes are at `dst` and whose records are not all there — one that {@link moveIsOwed} says is owed.
 *
 * The tombstones of the bytes were written before they moved; `completeMove` settles any its first attempt left pending, once the sidecars
 * have had their turn. Those of a sidecar that could not move were dropped then, because it was still here, so the ones that are left at the
 * source are noted again before this attempt moves them, under the marker of the move with all it holds. The bytes are at `dst`, so what the path IS is read there.
 */
async function finishBegunMove(spaceId: string, src: string, dst: string, actor: WebhookActor | undefined): Promise<void> {
  // A crash between the link and the removal of the old name left two names for the bytes, and `moveIsOwed` reads that as bytes moved:
  // the old name goes first, so what is carried below is carried from a file with one name. The clock its deletion is published by is read before
  // that: a move that cannot record the old name as gone leaves both names.
  await readFileDeletionClock(spaceId);
  await finishHalfLinkedMove(spaceId, src, dst);
  const kind = await kindAt(spaceId, dst);
  const move = await moveMarkerOf(spaceId, src, dst) ?? { from: src, to: dst };
  // A sidecar that cannot be looked at or read cannot be noted, so nothing of this try begins.
  const sidecars = await sidecarsLeaving(spaceId, src, dst, kind).catch((err: unknown) => { throw stillOwed(spaceId, src, dst, err); });
  try {
    await withPendingTombstones(spaceId, sidecars, { move }, async () => completeMove(spaceId, src, dst, await holdJobsForMove(spaceId, src, kind), actor));
  } catch (err) {
    // Its sentence says that nothing was moved, which is not true here. What stopped the note is in the log already.
    throw err instanceof ActNotRecorded ? new MoveStillOwed(src, dst, err) : err;
  }
}

/**
 * The brain family's one rule (`if (actor) emitWebhookEvent`), as in `deleteFileCascade`: no actor, no webhook and no live-view event
 * (Q-259). Said by whichever run finishes the move, once.
 */
function announceMove(spaceId: string, src: string, dst: string, actor: WebhookActor | undefined): void {
  if (actor) emitWebhookEvent({ event: 'file.updated', spaceId, entry: { path: dst, previousPath: src }, ...actor });
}

/**
 * Housekeeping's finish of a move it found owed: take the move's turn, ask AGAIN, and finish it only if it is still owed.
 *
 * ## What it prevents
 *
 * The cascade's finishing branch refuses a move that is not owed with a `NotFoundError`, so asking {@link moveIsOwed} only BEFORE the
 * move's lock would count a move a retrying request finished meanwhile as a failed attempt and report it as a failure. Here a move
 * that is no longer owed when its turn comes is done, and `false` says so; nothing is thrown, abandoned or announced.
 *
 * @returns `true` when this run finished the move, `false` when it was no longer owed.
 */
export async function finishOwedMove(spaceId: string, src: string, dst: string, actor?: WebhookActor): Promise<boolean> {
  await resolveSafePathChecked(spaceId, src);
  await resolveSafePathChecked(spaceId, dst);
  return await runMoveOnce(spaceId, src, dst, async () => {
    if (!(await moveIsOwed(spaceId, src, dst))) return false;
    await finishBegunMove(spaceId, src, dst, actor);
    announceMove(spaceId, src, dst, actor);
    return true;
  });
}

/**
 * Make a move that has a source: refuse a destination other files' rows hold, write the tombstones pending with the marker, hold the
 * jobs, decide AGAIN what stands at the destination — the debris at the sidecar destinations is removed only on that second reading, under
 * the hold, since the hold can wait on a running conversion and a file may have appeared at the destination meanwhile — remove the debris and
 * move the bytes under them, then complete the move (`completeMove`), handed the jobs it holds.
 * `begun` is whether a begun-move marker named this pair BEFORE this attempt wrote its
 * own, handed on to the step that places the bytes: it is what tells a half-made link of this move from an operator's hard link.
 *
 * The tombstones go BEFORE the bytes move, pending (`files/tombstones.ts`): a store failure here leaves the source where it was, so
 * the retry repeats the move — written after, the retry would find no source and the paths left behind would never be tombstoned.
 * Each is published once ITS bytes have moved — the file's with the rename, a sidecar's only after its own move — and dropped if they
 * did not, since nobody asked for those paths to go. Pending, no peer is told of them meanwhile. The completion runs under them too: it is
 * where the sidecars move, and it finds their tombstones by the marker.
 */
async function makeMove(
  spaceId: string, src: string, dst: string, actor: WebhookActor | undefined, { begun }: { begun: boolean },
): Promise<void> {
  const kind = await kindAt(spaceId, src);
  // A live thing's rows at an id the move takes refuse it, before anything is written (`before-the-bytes`).
  if ((await planMove(spaceId, src, dst, kind, 'before-the-bytes')).refusedAtDestination.length > 0) throw new DestinationExists(toDocId(dst), 'rows');
  const { moved, sidecars } = await pathsLeaving(spaceId, src, dst);
  // A rename keeps a file's size and mtime: what tells the bytes at the destination are the moved ones. A directory records none.
  const identity = kind === 'file' ? await bytesIdentityAt(spaceId, src) : undefined;
  const move = { from: src, to: dst, ...identity, ...(actor ? { actor } : {}) };
  await withPendingTombstones(spaceId, [...moved, ...sidecars], { move }, async (pending) => {
    let held: string[] = [];
    await actUnderPendingTombstones(pending, async () => {
      try {
        held = await holdJobsForMove(spaceId, src, kind);
        // What stands at a sidecar destination is the debris of a file that is gone, and the sidecar about to take its place cannot be moved
        // onto it: removed here, before the bytes, with the jobs held. Decided now, immediately before it is removed: a file that appeared at
        // the destination since the first reading makes it a live file's sidecar, and the move is refused with nothing removed.
        const { debris } = await assertDestinationFree(spaceId, src, dst, { begun });
        for (const leftover of debris) await removeTree(await resolveSafePathChecked(spaceId, leftover));
        await moveFile(spaceId, src, dst, { begun });
      } catch (err) {
        await releaseMoveHold(spaceId, held).catch(e => log.warn(`releaseMoveHold error for ${peerText(spaceId)}/${peerText(src)}: ${peerText(why(e))}`));
        throw err;
      }
      // A case-only rename publishes nothing at this step: its old spelling answers on the disk whether or not the rename happened, so the
      // tombstones of its old ids wait for the records to have been carried (`completeMove` settles them then: `whatBecameOfPath`).
    }, pendingAmong(pending, isOneNameUnderTwoSpellings(src, dst) ? [] : moved));
    await completeMove(spaceId, src, dst, held, actor);
  });
}

/** Move `src` to `dst` in `spaceId`, and everything that belongs to it with it. See the module docblock for the order. */
export async function moveFileCascade(spaceId: string, src: string, dst: string, actor?: WebhookActor): Promise<void> {
  // Both paths resolved and the source found BEFORE anything is written: a refusal of either is the caller's, and
  // must not leave a tombstone behind it.
  await resolveSafePathChecked(spaceId, src);
  await resolveSafePathChecked(spaceId, dst);
  // The records at either end stored under a spelling bundle-71 no longer writes are put at their keys first, so the plan reads them (Q-413).
  await adoptLegacyRowsUnder(spaceId, src);
  await adoptLegacyRowsUnder(spaceId, dst);
  await runMoveOnce(spaceId, src, dst, async () => {
    if (!(await bytesHeldAt(spaceId, src))) {   // under whichever spelling the bytes are held (Q-581)
      await finishOrRefuse(spaceId, src, dst, actor);
    } else {
      assertNotMovedIntoItself(spaceId, src, dst);
      await assertDestinationReachable(spaceId, dst);
      // Read BEFORE this attempt writes its own marker (`makeMove` does): a marker already naming this pair is evidence of a begun move.
      const begun = await moveMarkerOf(spaceId, src, dst) !== undefined;
      await assertDestinationFree(spaceId, src, dst, { begun });
      await makeMove(spaceId, src, dst, actor, { begun });
    }
    announceMove(spaceId, src, dst, actor);
  });
}
