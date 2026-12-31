/**
 * Space rename — collection data movement and the config rewrite that follows it.
 *
 * Split out of spaces.ts (A17.7 step 2). Renaming a space renames its `{spaceId}_*` collections and
 * then rewrites every config reference (networks, tokens, proxy members). Depends only on _shared.
 */
import { moveCounterDoc, undoOfCounterMove } from '../sync/positions-owed.js';
import { moveFileFeedFloor, undoOfFloorMove, FILE_FEED_FLOORS } from '../files/file-feed-floor.js';
import { moveVersionMark, versionMarkOf } from '../util/version-mark.js';
import { moveScanCursors, undoOfScanCursorMove } from '../brain/scan-cursor.js';
import { spaceCollection, WORKING_COLLECTIONS } from '../db/space-collection.js';
import { collectionIdOf } from '../db/collection-id.js';
import { bytesPresent } from '../files/stored-bytes.js';
import { withinFsBound } from '../util/time-bound.js';
import { spaceActKnob } from './space-act-contract.js';
import path from 'path';
import { getDb } from '../db/mongo.js';
import { getConfig, saveConfig, getDataRoot, mutateConfig, reloadConfig } from '../config/loader.js';
import { closedUnderNewId } from '../config/edit-by-another-hand.js';
import { whileARenameMoves } from './owed-inits.js';
import { log, peerText, refusalOfParse } from '../util/log.js';
import { rereadPositionClocks } from '../util/position-clock.js';
import type { Config, SpaceConfig } from '../config/types.js';
import { moveEveryMark } from '../sync/receive-marks.js';
import { retargetSpaceAliases, spaceNameInUseRefusal, SpaceNameInUseError } from '../sync/space-map.js';
import { repairStaleSpaceIds, repairStaleSpaceIdsReporting } from './_shared.js';
import { RenameLedger } from './rename-ledger.js';
import { isIdBeingCreated } from './space-id-claim.js';
import { clearSpaceOp, heldRenameRefusal, keepMovedRename, markSpaceOp, noteMarkerOnAct, ownSpaceOp, renameMayNotCommit, renameTakesAway, SpaceHeldByRenameError, standingSpaceOps } from './space-op-marker.js';
import { endOrHoldRename } from './held-rename.js';
import { layWorkingList } from './lay-working-lists.js';
import { isTripleIndexCollection } from '../rdf/triple-index/store.js';
import { markTripleIndexStale } from '../rdf/triple-index/stale-mark.js';
import { forgetHeld, readMetaForWrite } from './schema-stamp.js';
import { forgetSentOf } from '../sync/sent-unconfirmed.js';
import {
  runSpaceAct, registerSpaceAct, releaseSpaceActWaiter, defineSpaceActBody, spaceActStands, SpaceActsClosedError,
  type SpaceActBodyContext, type SpaceActBodyOutcome,
} from './space-act-runner.js';
import { RenameSpaceBody } from './body-schemas.js';
import { assertNoOldLinkLists, assertNotRetiredSpaceId, ReservedSpaceIdError, unknownSpaceSentence } from './unknown-space.js';
import { renameSpaceInViews } from '../config/views.js';
import { moveSpaceInToken } from '../config/move-space-in-token.js';
import { builtInRefusal } from './built-in-space.js';
import type { NetworkRefusalCode } from '../networks/refusal-codes.js';
import { refusalText, isStoreSide } from '../brain/store-failure.js';
import { SPACE_ACT_KINDS, isInstanceWide } from '../config/types-space-acts.js';
import { SpaceNotWritableError, spaceWriteClosedAnswer, type SpaceWriteClosedCode } from './space-write-gate.js';
import { invalidateUsageCache } from '../quota/quota.js';
import { moveTree } from '../files/remove-tree.js';
import { announceSpaceMetaStored } from './meta-stored-listeners.js';
import { settleSearchIndexDropsOf, SpaceStillBeingRemoved, SPACE_STILL_BEING_REMOVED, SPACE_STILL_BEING_REMOVED_RETRY_AFTER_S } from './search-index-drops-in-flight.js';

/**
 * Record that one step of `moveSpaceData` failed, in words that are ours.
 *
 * The failures are collected and reported together ("Space 'x' was not renamed ... Errors: ..."), and that sentence reaches a
 * caller. Each used to carry `${err}` — the driver's own text, naming the internal host and the collection — and
 * the act then read that sentence for "not found" / "already exists", so a store failing mid-rename was answered as
 * a refusal in the driver's words (bundle-53 G7, Q-335; the second leak G1 found in this file). So the step's text
 * goes through `refusalText`: a failure on the store's side STOPS the rename here and reaches the door's one failure
 * path (what moved is moved back before it answers, or kept with its marker so the retry finishes it), and a driver refusal is
 * worded generically with its text in the log.
 */
function stepFailed(what: string, err: unknown, errors: string[]): void {
  const msg = `${what}: ${refusalText(err)}`;
  log.warn(peerText(msg));
  errors.push(msg);
}

/**
 * Forget what this process knows of the records under either id, once they moved: which schema snapshots are held (asked of the store again) and which
 * files were sent without an answer (a space that is made under an id later holds other files).
 */
function forgetWhatIsKnownOf(oldId: string, newId: string): void {
  for (const id of [oldId, newId]) { forgetHeld(id); forgetSentOf(id); }
}

/**
 * A rename that was refused: it did not commit, and its steps failed or its commit did. Typed so `renameSpaceAct` answers it as what it
 * is and never reads its sentence, which holds every failed step's words, for a refusal's. It says the space stands whole under its old
 * name (nothing stays moved), or what stays under the new one and how to finish. It is not "incomplete": a rename moved fully back is over.
 */
class RenameRefusedError extends Error {
  /**
   * `left` is what the refused rename could not move back, named (empty: everything is back under the old name, nothing is split).
   * Either way the answer says which, and how to finish, so a space never stands split across two names with no word of it (Q-978).
   * `stoodBefore`: what a first attempt found under the new name already (`RenameLedger.stoodBefore`).
   */
  constructor(spaceId: string, newId: string, errors: string[], left: string[], markerKept: boolean, stoodBefore: string[]) {
    super(
      left.length === 0 && !markerKept && stoodBefore.length > 0
        ? `Space '${spaceId}' was not renamed: what this rename had moved was moved back. Already under '${newId}' before it, and left there: ${stoodBefore.join(', ')}. ` +
          `If an earlier rename to '${newId}' had failed and its entry was removed from "pendingSpaceOp" in config.json, this is data of '${spaceId}': ` +
          `an admin puts the entry back, and the rename repeated then finishes it. Errors: ${errors.join('; ')}`
        : left.length === 0 && !markerKept
        ? `Space '${spaceId}' was not renamed (${errors.length} error(s)): what had moved was moved back, and the space stands whole under '${spaceId}'. ` +
          `Errors: ${errors.join('; ')}`
        : left.length === 0
        ? `Space '${spaceId}' was not renamed: what had moved was moved back, but the rename's mark in config.json could not be cleared. ` +
          `The space stays closed to writes until the rename is finished: repeat the same rename to finish it; it is also resumed at the next restart. ` +
          `Errors: ${errors.join('; ')}`
        : `Space '${spaceId}' was not renamed, and what moved could not all be moved back. Still under '${newId}': ${left.join('; ')}. ` +
          `The space stays closed to writes until the rename is finished: repeat the same rename to finish it; it is also resumed at the next restart. ` +
          `Errors: ${errors.join('; ')}`,
    );
    this.name = 'RenameRefusedError';
  }
}

/** A refused rename whose data is whole under the old name again: the act ends with this as its refusal (nothing is queued, the space takes writes), and the caller repeats the rename. */
class RenameMovedBack extends Error {
  constructor(readonly refusal: Error) {
    super(refusal.message);
    this.name = 'RenameMovedBack';
  }
}

/** Runs one step on the files tree within the bound of the act that asks (a stuck mount fails the attempt instead of holding the lane). */
type FileTreeStep = <T>(fn: () => Promise<T>) => Promise<T>;

/**
 * How far the move of one directory came, read from the call itself: the act's bound ends the wait for it and never the call, so a step that failed can
 * still move its directory afterwards.
 */
interface FolderMove { state: 'not begun' | 'running' | 'landed' | 'refused' }

/** Does this directory stand? Bounded as the move itself is: on a stuck mount the look alone would hold the lane, and every resume and rename after it. */
const directoryThere = (p: string): Promise<boolean> =>
  withinFsBound(() => bytesPresent(p), spaceActKnob('SPACE_ACT_FS_MS'), 'a look at a directory of a rename');

/** Keep in `move` what becomes of `work`, the call that moves the directory; answers `work`. */
function followed(move: FolderMove, work: ReturnType<typeof moveTree>): ReturnType<typeof moveTree> {
  move.state = 'running';
  return work.then(
    (outcome) => { move.state = outcome === 'absent' ? 'refused' : 'landed'; return outcome; },
    (err: unknown) => { move.state = 'refused'; throw err; },
  );
}

/**
 * Move a directory of a refused rename back. Once its move landed, what stands under the new name is this rename's, whatever stands under the old one:
 * an empty directory made there again gives way, one that holds something makes this throw, so the ledger names what stays (Q-1152). A move that was
 * refused is put back only when the old name is free: with both standing it never happened, and the new name's directory is not ours. While the call
 * still runs nobody can say where the directory will stand, so this throws and the rename stays unfinished.
 */
async function treeBack(fileTree: FileTreeStep, from: string, to: string, move: FolderMove): Promise<void> {
  if (move.state === 'running') throw new Error('its move did not end in time and is still running');
  if (!(await directoryThere(from)) || (move.state !== 'landed' && await directoryThere(to))) return;
  await fileTree(() => moveTree(from, to, { replaceDestination: 'if-empty' }));
}

/** Physically move a space's MongoDB collections and file directories from
 *  {oldId}_* / files/oldId to {newId}_* / files/newId. Idempotent — after a partial
 *  run, only the collections/dirs still under `oldId` remain to move, so re-running
 *  completes it. Returns hard errors (empty on full success). */
export async function moveSpaceData(
  oldId: string, newId: string, fileTree: FileTreeStep = (fn) => fn(),
  /**
   * Every step that moves something records it here with the call that moves it back (`rename-ledger.ts`): the caller that ends a
   * rename which did not commit moves it all back. A caller that only finishes a rename (the boot resume) passes none and never undoes.
   */
  ledger: RenameLedger = new RenameLedger(),
  /**
   * Does a collection under the new name stand on an earlier attempt's moves (a repeat, the boot resume, the runner's retry)? Then the rewrite of `spaceId`
   * covers every collection under the new name, as it always did. A first attempt rewrites only the collections it moved: a collection that stood under the
   * new name before it is not this rename's to rewrite, and a refusal would have no way to put its documents back (`renameSpaceInner` repairs those after
   * the commit). A caller that does not say is a resume.
   */
  earlierAttempt: boolean = true,
): Promise<string[]> {
  const db = getDb();
  const errors: string[] = [];
  const there = directoryThere;

  // 1. Rename MongoDB collections ({oldId}_* → {newId}_*). Only collections still
  //    under the old prefix remain after a partial run, so this is idempotent.
  //
  //    Prefix match with no boundary check — safe only because a space id is validated `^[a-z0-9-]+$`,
  //    so `_` cannot occur inside an id and separates cleanly (`work-archive_facts` does not start with
  //    `work_`). See the fuller note on the drop path in `lifecycle.ts`, which has the same dependency with
  //    worse consequences. Pinned by `space-id-prefix-safety.test.js`.
  const existingColls = await db.listCollections({}, { nameOnly: false }).toArray();
  const standingNames = new Set(existingColls.map(c => c.name));
  const prefix = `${oldId}_`;
  /** The collections this attempt may have moved: what its `spaceId` rewrite covers, and the only ones its move back rewrites. */
  const movedNames: string[] = [];
  for (const coll of existingColls.filter(c => c.name.startsWith(prefix))) {
    const suffix = coll.name.slice(prefix.length);
    const newName = `${newId}_${suffix}`;
    // A collection already standing at the destination is not this step's: the store refuses a move onto it, and the move back must not take it.
    // Recorded before the call, and moved back when what stands under the new name IS this collection (the store's id, which a move keeps): a move that
    // landed and then threw is put back, one that never landed is not. Never judged by whether the old name stands: an index build can have made an empty
    // collection there meanwhile, and a back that returned then said "moved back" of documents still under the new name (Q-1152). It throws instead.
    if (standingNames.has(newName)) {
      if (!earlierAttempt) ledger.stoodBefore.push(newName);
    } else {
      movedNames.push(newName);
      const movedId = String(coll.info?.uuid);
      ledger.did(`collection ${newName}`, async () => {
        if (await collectionIdOf(newName) !== movedId) return;
        if (await collectionIdOf(coll.name) !== null) throw new Error(`a collection was made again under its old name '${coll.name}'`);
        await db.collection(newName).rename(coll.name);
      });
    }
    try {
      // A working list both names hold on a repeat: the earlier attempt moved it, and a scan or a job made it again under the old name since. The store moves
      // nothing onto a collection that stands, so the rename could never end. Its rows go in beside the moved ones (`lay-working-lists.ts`).
      // Never a first attempt: there the one under the new name is not this rename's.
      if (earlierAttempt && standingNames.has(newName) && WORKING_COLLECTIONS.has(suffix)) {
        await layWorkingList(oldId, newId, suffix, () => readMetaForWrite(oldId).meta);
        log.debug(`Laid collection ${peerText(coll.name)} into ${peerText(newName)}`);
        continue;
      }
      // The triple index made again the same way, by its follower's lease or a build that was under way. It is derived from the records, and two halves of it
      // are no index: the one under the old id goes, and what stands is marked for a rebuild. The marks come first, under both ids since the state row may not
      // have moved yet, so an end between them and the drop leaves nothing that reads as whole.
      if (earlierAttempt && standingNames.has(newName) && isTripleIndexCollection(coll.name)) {
        await markTripleIndexStale(oldId);
        await markTripleIndexStale(newId);
        await db.collection(coll.name).drop();
        log.debug(`Dropped collection ${peerText(coll.name)}: ${peerText(newName)} stands, and its index is rebuilt`);
        continue;
      }
      // Any other collection made again after it had moved, and empty: up to 6.5 a start and the index jobs made them, and such a rename comes here with the
      // upgrade. No record is written to one while the marker stands (the write gate). One that holds a row is no leftover: the store refuses the move below,
      // and the answer names it.
      if (earlierAttempt && standingNames.has(newName) && await db.collection(coll.name).findOne({}, { projection: { _id: 1 } }) === null) {
        await db.collection(coll.name).drop();
        log.debug(`Dropped the empty collection ${peerText(coll.name)}: ${peerText(newName)} stands`);
        continue;
      }
      await db.collection(coll.name).rename(newName);
      log.debug(`Renamed collection ${peerText(coll.name)} → ${peerText(newName)}`);
    } catch (err) {
      stepFailed(`Could not rename collection ${coll.name} → ${newName}`, err, errors);
    }
  }

  // 1b. Rewrite the `spaceId` field inside the moved documents.
  //
  // Renaming the collection is NOT enough: every document still carries the OLD space id,
  // and the read paths filter on that field (listEntities, findEntityByName, the edge-dedup
  // lookup, the cascade deletes). Without this the renamed space looks CATASTROPHIC but is
  // actually intact — counts still show the documents (counts read the collection) while
  // every list comes back empty, and `findEntityByName` stops matching, so `saveFact` starts
  // creating duplicates instead of linking to the existing entity.
  //
  // Idempotent, and safe on a partial re-run: a document living in `{newId}_*` belongs to
  // `newId` by definition, so we only touch the ones that disagree.
  //
  // A failure of the rewrite stops the rename like any other step (Q-978): it used to be swallowed, so a rename could commit with its
  // documents under the new name still carrying the old one. Recorded BEFORE the failures are read, since a rewrite that failed on one
  // collection has rewritten the others. Moved back while the collections still stand under `newId` (the ledger undoes the last step first).
  //
  // The back rewrites the collections THIS attempt moved and no others (`movedNames`): a collection that stood under the new name before the rename holds
  // documents of its own, and a first attempt does not rewrite those either (`earlierAttempt`).
  let rewrite: Awaited<ReturnType<typeof repairStaleSpaceIdsReporting>> | undefined;
  ledger.did(`spaceId of the documents of ${newId}`, async () => {
    const back = await repairStaleSpaceIdsReporting(oldId, newId, movedNames, { quiet: true });
    if (back.failures[0]) throw back.failures[0].err;
  });
  try {
    // Quiet: every document it rewrites was moved by this rename or by an earlier attempt of it, while the space was closed. Nothing was damaged.
    rewrite = await repairStaleSpaceIdsReporting(newId, newId, earlierAttempt ? undefined : movedNames, { quiet: true });
  } catch (err) {
    stepFailed(`Could not rewrite spaceId field for renamed space ${newId}`, err, errors);
  }
  if (rewrite && rewrite.repaired > 0) log.debug(`Rewrote spaceId on ${rewrite.repaired} document(s) for renamed space ${peerText(newId)}`);
  for (const f of rewrite?.failures ?? []) stepFailed(`Could not rewrite spaceId field for renamed space ${newId} (${f.what})`, f.err, errors);

  forgetWhatIsKnownOf(oldId, newId);

  // 1b''. A reindex run names its space in `members`, which a resumed run walks: left at the old id it would walk
  // a space that no longer exists and never end. The collection moved with the rest; this is its contents.
  // Its back asks only when the run's collection is one this attempt moved: the document of a collection that stood under the new name is not ours.
  try {
    const { renameReindexRun } = await import('../brain/reindex.js');
    ledger.did(`reindex run of ${newId}`, async () => {
      if (movedNames.includes(spaceCollection(newId, 'reindexRun'))) await renameReindexRun(newId, oldId, newId);
    });
    await renameReindexRun(oldId, newId);
  } catch (err) {
    stepFailed(`Could not move the reindex run from ${oldId} to ${newId}`, err, errors);
  }

  // 1b'. Read spills name their member spaces (Q-92): the renamed one follows, or its owner's read check
  // would name a space that no longer exists and refuse the spill. Idempotent on a resumed rename.
  try {
    const { renameSpillsForSpace } = await import('../brain/read-spill-store.js');
    ledger.did(`read spills of ${newId}`, () => renameSpillsForSpace(newId, oldId));
    await renameSpillsForSpace(oldId, newId);
  } catch (err) {
    stepFailed(`Could not move read spills from ${oldId} to ${newId}`, err, errors);
  }

  // 1c. Migrate the GLOBAL collections that are keyed by space id.
  //
  // These are not under the `{oldId}_` prefix, so the collection rename above misses them
  // entirely — and for the seq counter that is dangerous, not cosmetic:
  //
  //   `ythril_counters` stores the space's monotonic seq as `_id: <spaceId>`. Losing it
  //   means the next allocation restarts at 1 — while applySpaceRenameToConfig deliberately carries
  //   the OLD, high `lastSeqPushed` / `lastSeqReceived` watermarks over to the new id. Every
  //   subsequent local write would then get a seq BELOW the watermark, and sync would skip
  //   it forever: the space keeps working locally while silently never pushing to peers.
  //
  // `_id` is immutable in MongoDB, so these are copy-then-delete. The WHOLE document moves (`moveCounterDoc`, `sync/positions-owed.ts`): the greater of the two
  // versions and every marker field it carries (`positionsOwed`, `positionsReadyAt`, `seqSeenBy6`). A hand-built `{ _id, seq }` dropped them, and a renamed space
  // then read as owing a repair or, worse, lost an owed marker and read as ready.
  //
  // The space's version mark (`util/version-mark.ts`) moves FIRST, so a counter move that fails half way leaves a mark under the new id that the
  // first stamp there raises the counter to (`allocate`).
  // Its own step: a config.json save that fails is reported as itself and does not skip the counter move.
  // Both are recorded before the call and put back from what stood there before it: a mark or counter the old id did not have is not moved, so a mark
  // or counter the new id held (a deleted space's counter is kept on purpose) is not taken, and a counter whose copy was written and whose delete failed is put right.
  try {
    if (versionMarkOf(oldId) !== undefined) ledger.did(`version mark of ${newId}`, async () => { moveVersionMark(newId, oldId); });
    moveVersionMark(oldId, newId);
  } catch (err) {
    stepFailed(`Could not move the version mark in config.json ${oldId} → ${newId}`, err, errors);
  }
  try {
    ledger.did(`counter document of ${newId}`, await undoOfCounterMove(oldId, newId));
    const moved = await moveCounterDoc(oldId, newId);
    if (moved) log.debug(`Migrated the counter document ('ythril_counters') ${peerText(oldId)} → ${peerText(newId)} (seq=${moved.seq})`);
  } catch (err) {
    stepFailed(`Could not migrate the counter document ('ythril_counters') ${oldId} → ${newId}`, err, errors);
  }

  // The change feed's floor (`files/file-feed-floor.ts`) is the space's history, keyed by its id: a rename keeps the stream, so it keeps the floor, and a
  // cursor from before the rename stays as valid as it was.
  try {
    ledger.did(`file change feed floor of ${newId}`, await undoOfFloorMove(oldId, newId));
    await moveFileFeedFloor(oldId, newId);
  } catch (err) {
    stepFailed(`Could not migrate the file change feed floor ('${FILE_FEED_FLOORS}') ${oldId} → ${newId}`, err, errors);
  }

  // The duplicate-scanner cursor is keyed `${spaceId}:${type}`. Losing it is harmless
  // (the space simply re-scans from the start) but it leaves orphaned rows behind, so
  // move it across rather than stranding it.
  try {
    ledger.did(`dupe-scan cursors of ${newId}`, await undoOfScanCursorMove(oldId, newId));
    await moveScanCursors(oldId, newId);
  } catch (err) {
    // Non-fatal: worst case the renamed space re-scans for duplicates from scratch.
    log.warn(`Could not migrate the dupe-scan cursor ${peerText(oldId)} → ${peerText(newId)}: ${peerText(err)}`);
  }

  // 2. Move the files directory (skip if already moved — old dir gone)
  const dataRoot = getDataRoot();
  const oldDir = path.resolve(dataRoot, 'files', oldId);
  const newDir = path.resolve(dataRoot, 'files', newId);
  //
  // Both directories go through `moveTree` (`files/remove-tree.ts`), which waits out an open handle the way a delete does
  // (Q-171): on Windows any handle under a directory fails its rename at once. A directory that is not there is `'absent'`
  // — the space had none, or the move already happened — and is not an error; anything else is a failed step, which keeps the
  // marker so the rename resumes. The chunk directory's failure used to be swallowed, leaving `.chunks/<old>` behind.
  //
  // What may already stand at the destination is `moveTree`'s decision, asked with what this caller knows: the rename refused a new id that
  // is configured, so nobody owns `.chunks/<new>` and whatever it holds is upload staging a past run or a late writer left (swept only after a
  // day; kept, it held this rename's marker and every other space operation behind it): replaced. `files/<new>` may hold real bytes: only an
  // empty directory is moved into, a non-empty one fails the step and is never deleted.
  try {
    // Bounded when an act runs it (`fileTree`): a stuck mount fails the attempt instead of holding the lane.
    // Recorded before the call, and put back by `treeBack`: a directory that was never at the old name, or one that never moved, is not the step's to
    // move (a directory that stood under the new name before is not touched).
    const move: FolderMove = { state: 'not begun' };
    if (await there(oldDir)) ledger.did(`files directory of ${newId}`, () => treeBack(fileTree, newDir, oldDir, move));
    const moved = await fileTree(() => followed(move, moveTree(oldDir, newDir, { replaceDestination: 'if-empty' })));
    if (moved !== 'absent') {
      log.debug(`Moved files directory ${peerText(oldDir)} → ${peerText(newDir)}`);
    }
  } catch (err) {
    stepFailed(`Could not move files directory ${oldId} → ${newId}`, err, errors);
  }

  // 3. Move chunked-upload directory if it exists
  const oldChunks = path.resolve(dataRoot, '.chunks', oldId);
  const newChunks = path.resolve(dataRoot, '.chunks', newId);
  try {
    const move: FolderMove = { state: 'not begun' };
    if (await there(oldChunks)) ledger.did(`chunk uploads directory of ${newId}`, () => treeBack(fileTree, newChunks, oldChunks, move));
    // On a repeat the directory under the new name holds what the first attempt moved: the space's own uploads, never emptied.
    const moved = await fileTree(() => followed(move, moveTree(oldChunks, newChunks, { replaceDestination: earlierAttempt ? 'merge' : 'staging' })));
    if (moved === 'replaced') {
      log.warn(`Removed leftover chunked-upload staging of '${peerText(newId)}' (no configured space owns it) to move the chunk uploads of '${peerText(oldId)}' into its place`);
    }
    if (moved !== 'absent') log.debug(`Moved chunk uploads directory ${peerText(oldChunks)} → ${peerText(newChunks)}`);
  } catch (err) {
    stepFailed(`Could not move chunk uploads directory ${oldId} → ${newId}`, err, errors);
  }
  invalidateUsageCache(); // the files stand under the new id: the next list of the spaces must not show it as empty

  // 4. The RDF import reports and import folders name their space inside: they follow it (lens L4), or a space created later under the old id would
  // read the old one's reports (subject addresses of its records). Its own step, so a failure keeps the marker and a resumed rename does the rest.
  try {
    const { renameRdfImportsOfSpace } = await import('./rdf-import-files.js');
    ledger.did(`RDF imports of ${newId}`, () => renameRdfImportsOfSpace(newId, oldId));
    await renameRdfImportsOfSpace(oldId, newId);
  } catch (err) {
    stepFailed(`Could not move the RDF imports of ${oldId} to ${newId}`, err, errors);
  }

  // Usage history follows the space. `space_activity` is instance-wide and its bucket `_id` embeds the
  // space id, so the collection renames above cannot carry it: without this a renamed space starts with a
  // blank Usage panel while its old rows linger under an id that no longer exists.
  try {
    const { renameSpaceActivity, undoOfActivityMove } = await import('../metrics/space-activity-store.js');
    ledger.did(`usage history of ${newId}`, await undoOfActivityMove(oldId, newId));
    const moved = await renameSpaceActivity(oldId, newId);
    if (moved > 0) log.debug(`Moved ${moved} activity bucket(s) from '${peerText(oldId)}' to '${peerText(newId)}'`);
  } catch (err) {
    // Non-fatal: a rename that otherwise succeeded must not fail over its usage history.
    log.warn(`Could not move activity buckets for the rename ${peerText(oldId)} -> ${peerText(newId)}: ${peerText(err)}`);
  }

  return errors;
}

/** Apply the logical config changes of a rename: point the space entry at `newId`
 *  and rewrite every reference (networks, spaceMap, member watermarks, token scopes,
 *  the members of personal views). Pure/synchronous — the caller persists with a single saveConfig. */
export function applySpaceRenameToConfig(cfg: Config, space: SpaceConfig, oldId: string, newId: string): void {
  // A retired proxy id is not free (the rename's own refusal said so first; this is the guard on the resume path, which skips it).
  assertNotRetiredSpaceId(newId, cfg);
  // Update the space config entry
  space.id = newId;

  // Embedded spaceId fields in docs stay as-is — that's the space the doc was
  // originally written in (provenance). Local lookups use collection names.

  // Update network references
  for (const net of cfg.networks) {
    const idx = net.spaces.indexOf(oldId);
    if (idx !== -1) {
      net.spaces[idx] = newId;
      // The network keeps calling the space by its network id; only the local end of each alias moves, and oldId stays
      // reachable for a member that joined while this instance called the space that (Q-133).
      retargetSpaceAliases(net, oldId, newId);

      // What this network keeps keyed by the LOCAL id follows the space, or the network's layer drops out of the
      // effective meta, the leave rule loses who established the membership, and a pending offer points at nothing.
      // An RDF base conflict recorded for it (`rdfBaseConflicts`) left under the old id: the export under the new id is served (the refusal is
      // lifted silently) and a space created under the old id inherits it.
      // `hasOwn`, never `=== undefined`: an id is any `^[a-z0-9-]+$` word, `constructor` included, and an inherited property is no entry.
      for (const kept of [net.schemaLayers, net.schemaLayerUnread, net.schemaLayerSeeded, net.spaceOrigins, net.rdfBaseConflicts] as (Record<string, unknown> | undefined)[]) {
        if (!kept || !Object.hasOwn(kept, oldId) || Object.hasOwn(kept, newId)) continue;
        kept[newId] = kept[oldId];
        delete kept[oldId];
      }
      for (const p of net.pendingSpaces ?? []) if (p.localId === oldId) p.localId = newId;
    }

    // Update every member's per-space watermark key (`PER_SPACE_WATERMARKS`).
    //
    // They are all keyed by space id, so a rename that misses one silently resets that watermark to
    // "unknown". For a pull watermark that means re-pulling from 0 (idempotent by seq). For a retention floor
    // it means the tombstone prune stops until every member has pulled (or acked) again, and for the
    // tombstone re-read state it means the repair is owed again — safe, and invisible, which is why they are
    // carried here rather than left to heal.
    /*
     * ONE loop over `PER_SPACE_WATERMARKS`, not one `if` per field.
     *
     * It was four blocks differing only in the key, which is the same rule written four times — and the
     * failure of the fourth copy is silent by construction: a watermark that is not carried resets to
     * "unknown", which is SAFE and invisible. A fifth watermark would have been added to the type by
     * somebody who never opened this file.
     */
    moveEveryMark(net, oldId, newId);
  }
  // The marks and the stored positions stand under the new id from here on.
  rereadPositionClocks(newId, oldId);

  // The acts standing for the space follow it (X3): an entry, and a round's recorded `actLocalId`, name the NEW id from this commit on,
  // so a wipe waiting for the rename's slot reads its space from its entry and wipes what the rename moved.
  for (const entry of cfg.pendingSpaceActs ?? []) {
    if (entry.localId === oldId) entry.localId = newId;
    // Every post-step names the space it acts on, whichever marks it forgets: each follows the rename.
    for (const steps of Object.values(entry.postSteps)) for (const step of steps ?? []) if (step.localSpaceId === oldId) step.localSpaceId = newId;
  }
  for (const net of cfg.networks) {
    for (const r of net.pendingRounds ?? []) {
      const local = r as { actLocalId?: string };
      if (local.actLocalId === oldId) local.actLocalId = newId;
    }
  }

  /**
   * Update token scopes — the rights MATRIX as well as the legacy allowlist.
   *
   * ## The defect this closes
   *
   * Only `tok.spaces` was re-keyed here. Nothing anywhere touched `rights.perSpace`, so renaming a space
   * silently stripped every matrix-scoped token's access to it: the row stayed under the OLD id, which now
   * names nothing, and the token simply stopped reaching a space it had rights in.
   *
   * That is every token minted since 2.9 — the rights editor writes `perSpace` and nothing writes the
   * allowlist. So the half that was maintained was the half nobody has, and the failure is silent on both
   * sides: no error at rename time, and later a 403 that looks like the rights were never granted.
   *
   * One rule — a token's scope follows a rename — with two implementations, and the live one missing. That
   * is the defect class this codebase names as the one it produces most, and it was hiding inside the
   * mechanism for renaming.
   *
   * ## Why the collision check
   *
   * `perSpace` is keyed by space id, so re-keying is a move within an object rather than an index swap. A
   * row already at `newId` would be overwritten by one that used to be somewhere else — quietly widening or
   * narrowing that token. It cannot happen through the rename route (which refuses a `newId` that exists),
   * but this function is also reached on resume after a crash, so the guard is cheap and the alternative is
   * unreviewable.
   *
   * ## One walk with the delete (Q-121)
   *
   * The per-token walk (the matrix row, the space-admin list, the collision guard) is `moveSpaceInToken`, the
   * same one a space leaving config makes with no new id, so a place a token names a space is added once and
   * both a rename and a delete reach it.
   */
  for (const tok of cfg.tokens) moveSpaceInToken(tok, oldId, newId);

  // A personal view that listed the space lists it under its new id.
  renameSpaceInViews(cfg, oldId, newId);
}

/** Rename a space: renames all MongoDB collections, moves the file directory, and
 *  updates config references (networks, tokens, proxy spaces).
 *
 *  Crash-safe: a `pendingSpaceOp` marker is persisted BEFORE any MongoDB/fs change
 *  and cleared only once the logical config change commits. The physical move is
 *  idempotent, so a crash mid-rename is completed on the next boot by
 *  reconcilePendingSpaceOp(); a caught error keeps the marker so the operator can
 *  retry (the retry resumes the same op rather than starting over).
 *  Returns the updated SpaceConfig on success. */
export async function renameSpace(oldId: string, newId: string): Promise<SpaceConfig> {
  return runSpaceAct(registerRename(oldId, newId), { waiter: true }).then(settled => {
    releaseSpaceActWaiter(settled.entryId);
    if (settled.ok && settled.renamed) return settled.renamed;
    if (settled.interrupted) throw new SpaceActsClosedError();
    throw settled.cause ?? new Error(settled.error ?? `Space '${oldId}' rename did not complete`);
  });
}

/**
 * A rename meets a deletion or wipe of its space that is owed or running. Refused, never queued behind it: the act would delete what
 * the rename moved, or the rename would move what the act half-deleted.
 *
 * This class is for those two kinds. A restore or a migrate standing on every space (`SPACE_ACT_KINDS`, `instanceWide`) refuses the rename
 * as well, but with the write gate's own `SpaceNotWritableError` and the kind's code (`409 space_being_restored` / `space_being_migrated`):
 * the rename is a write to the space, and a request held for the length of a restore is the answer no caller can act on (Q-559). The
 * sentence below names the two kinds it is said for.
 */
export class RenameBlockedError extends Error {
  override readonly name = 'RenameBlockedError';
  constructor(oldId: string) {
    super(`'${oldId}' cannot be renamed while a deletion or wipe of it is owed or running; see GET /api/networks/:id (owedSpaceActs).`);
  }
}

/** A rename that failed after its data had begun to move, and whose marker an admin took out of config.json since: it is over, and nothing of it is started again. */
export class RenameEndedError extends Error {
  override readonly name = 'RenameEndedError';
  constructor(oldId: string, newId: string) {
    super(`The rename of '${oldId}' to '${newId}' that had failed was ended: its entry is gone from "pendingSpaceOp" in config.json. '${oldId}' keeps its name, `
      + `and what had moved stays under '${newId}'. To finish the rename instead, an admin puts the entry back and the rename is repeated.`);
  }
}

/** Why `oldId` may not be renamed to `newId` now, as the error the doors answer, or null. `except`: the rename's own entry. */
function renameRefusal(cfg: Config, oldId: string, newId: string, except?: string): Error | null {
  const space = cfg.spaces.find(s => s.id === oldId);
  if (!space) return new Error(unknownSpaceSentence(oldId));
  const builtIn = builtInRefusal(space, 'rename');
  if (builtIn) return builtIn;
  const held = heldRenameRefusal(cfg, [oldId, newId], `rename space '${oldId}'`);
  if (held) return held;
  if (cfg.spaces.some(s => s.id === newId)) return new Error(`Space '${newId}' already exists`);
  // A create building a space under `newId` holds it (`space-id-claim.ts`): it is not configured yet, and a rename moving collections under it now would
  // give the create the renamed space's collections and counter. A conflict in our words; the id is free again when the create ends.
  if (isIdBeingCreated(newId)) return new Error(`Space '${newId}' already exists: it is being created right now`);
  // A retired proxy id stays reserved until an instance admin purges what it still holds.
  try { assertNotRetiredSpaceId(newId, cfg); } catch (err) { return err as Error; }
  // A network may still call ANOTHER space by `newId` — its name before a rename (Q-133). Taking it would make this
  // space indistinguishable from that one to every peer. Checked before anything moves.
  const inUse = spaceNameInUseRefusal(cfg.networks.filter(n => n.spaces.includes(oldId)), newId);
  if (inUse) return new SpaceNameInUseError(inUse);
  const overWipes = ownSpaceOp(cfg, { type: 'rename', spaceId: oldId, newId }) !== undefined;
  const stands = spaceActStands(cfg, oldId, { except, overWipes });
  if (stands && (stands.kind === 'delete' || stands.kind === 'wipe')) return new RenameBlockedError(oldId);
  // A restore or a migration standing on every space closes this space's identity as it closes its writes: the write gate's own error
  // and code (`SPACE_ACT_KINDS`), refused before anything registers, never a rename queued behind the act with its request held open (Q-559).
  if (stands && isInstanceWide(stands.kind)) {
    const spec = SPACE_ACT_KINDS[stands.kind];
    return new SpaceNotWritableError(oldId, spec.writeRefusalWhy(stands), spec.writeRefusalCode);
  }
  return null;
}

/**
 * Register the rename as an act in a config write of its own — refused before anything is registered when it could not go ahead now —
 * and return its entry id. From that write the old id takes no writes, and a deletion or wipe of it queues behind the rename.
 */
function registerRename(oldId: string, newId: string): string {
  const refusal = renameRefusal(getConfig(), oldId, newId);
  if (refusal) throw refusal;
  let id = '';
  mutateConfig(cfg => { id = registerSpaceAct(cfg, { kind: 'rename', localId: oldId, newId }, Date.now()).entry.id; });
  return id;
}

/** The rename body, run by the runner in the `space-op` lane. Asks again inside its job: a deletion or wipe may have stood up meanwhile. */
async function renameSpaceUnqueued(ctx: SpaceActBodyContext): Promise<SpaceActBodyOutcome> {
  // Imported at the call because `lifecycle.ts` imports this module: a static import back would close a cycle.
  const { payLeftOutInits, resumesSettled } = await import('./lifecycle.js');
  // One rename has one mover. A resume that began before this body moves the same data: this waits for it and then looks at what it came to.
  // One that begins later stands aside for this body (`resumePendingSpaceOp`).
  await resumesSettled();
  // However the rename ends, an init that its space was left out of is due after the act has ended.
  const { localId: oldId, newId = '' } = ctx.entry;
  return { ...await renameOnce(ctx), afterCompletion: () => payLeftOutInits({ oldId, newId }) };
}

async function renameOnce(ctx: SpaceActBodyContext): Promise<SpaceActBodyOutcome> {
  const { entry } = ctx;
  const oldId = entry.localId;
  const newId = entry.newId ?? '';
  // The commit gives the act the new id as its own (`applySpaceRenameToConfig`): a resume has finished this rename.
  const mine = getConfig().pendingSpaceActs?.find(e => e.id === entry.id);
  const committed = mine?.localId === newId ? getConfig().spaces.find(s => s.id === newId) : undefined;
  if (committed) return { renamed: committed };
  if (mine?.marked && !ownSpaceOp(getConfig(), { type: 'rename', spaceId: oldId, newId })) return { refusal: new RenameEndedError(oldId, newId) };
  // A held rename is not resumed from here: its act ends with the refusal, or it would be tried again for ever.
  const resuming = standingSpaceOps(getConfig()).some(op => op.type === 'rename' && op.spaceId === oldId && !op.newIdTaken);
  if (!resuming) {
    const refused = (): Error | null => renameRefusal(getConfig(), oldId, newId, entry.id);
    // Collections left under the new id can hold links in the form from before 5.0, which the renamed space would lose. A question that fails ends the
    // rename as a refusal does: nothing has begun. The settings are asked once more after the wait for it.
    const refusal = refused() ?? await assertNoOldLinkLists(newId).then(() => null, (err: unknown) => err as Error) ?? refused();
    if (refusal) return { refusal };
  }
  try {
    return { renamed: await whileARenameMoves(oldId, newId, () => renameSpaceInner(oldId, newId, ctx.fileTree, entry.id)) };
  } catch (err) {
    // A rename refused and moved fully back is over: its act ends as a refusal (the entry leaves, nothing is retried behind the caller's back, the space
    // takes writes again) and the caller's door answers `refusal` as it answered the failure. One that left something moved is thrown as it is: its act
    // stays owed with its marker, and the same rename repeated finishes it.
    if (err instanceof RenameMovedBack) return { refusal: err.refusal };
    // The marker it met turned out to be a rename held for good that names one of its ids: nothing of this one began.
    if (err instanceof SpaceHeldByRenameError) return { refusal: err };
    throw err;
  }
}

defineSpaceActBody('rename', renameSpaceUnqueued);

/** A rename's answer as both doors give it: the renamed space, or the status and sentence of the refusal. */
export type RenameSpaceResult =
  | { status: 200; space: SpaceConfig }
  | { status: 400 | 404 | 409 | 500; error: string; code?: NetworkRefusalCode | SpaceWriteClosedCode }
  /** The id is not free yet (`space_still_being_removed`): retryable, `Retry-After` on REST and `retryable` beside the code on MCP. */
  | { status: 503; error: string; code: typeof SPACE_STILL_BEING_REMOVED; retryable: true; retryAfterSeconds: number };

/**
 * Rename a space from a request body — the ONE mapping from what `renameSpace` throws to what a caller is told
 * (`Q-139`). `PATCH /api/spaces/:id/rename` and the `space_rename` tool both call this, so a refusal cannot answer
 * 409 on one door and 500 on the other. Authorisation is each door's own guard, which runs before this.
 */
export async function renameSpaceAct(oldId: string, body: unknown): Promise<RenameSpaceResult> {
  const parsed = RenameSpaceBody.safeParse(body);
  if (!parsed.success) return { status: 400, error: refusalOfParse(parsed.error).error };
  try {
    // A delete of `newId` whose search-index drop is still running would drop the index of the collections this rename moves under it
    // (`createSpace` waits for the same drops, for the same reason): waits for it or refuses as retryable, before anything registers.
    // Here and not in `renameSpace`, whose first statement is the runner's (`every-space-act-goes-through-the-runner`).
    await settleSearchIndexDropsOf(parsed.data.newId);
    return { status: 200, space: await renameSpace(oldId, parsed.data.newId) };
  } catch (err) {
    // Typed, not matched on wording (Q-133): a refusal whose sentence changes must not fall through to a 500.
    if (err instanceof SpaceNameInUseError) return { status: 409, error: err.message, code: err.code };
    if (err instanceof RenameBlockedError || err instanceof SpaceHeldByRenameError || err instanceof RenameEndedError) return { status: 409, error: err.message };
    // A restore or migration standing: the write gate's answer, the same function REST and MCP writes use (Q-559).
    const closed = spaceWriteClosedAnswer(err);
    if (closed) return { status: closed.status, error: closed.body.error, code: closed.body.code };
    if (err instanceof ReservedSpaceIdError) return { status: 409, error: err.message };
    if (err instanceof SpaceStillBeingRemoved) {
      return { status: 503, error: err.message, code: err.code, retryable: true, retryAfterSeconds: SPACE_STILL_BEING_REMOVED_RETRY_AFTER_S };
    }
    if (err instanceof RenameRefusedError) return { status: 500, error: err.message };
    // The store's failure is not a refusal: `refusalText` rethrows it, so each door answers it as every door does
    // (bundle-30 I12), and only then are the words read (bundle-53 G7, Q-335). A driver refusal comes back in our words.
    const msg = refusalText(err);
    if (msg.includes('not found')) return { status: 404, error: msg };
    if (msg.includes('already exists')) return { status: 409, error: msg };
    if (msg.includes('built-in')) return { status: 400, error: msg };
    return { status: 500, error: msg };
  }
}

/** A resume's step on the files tree, with the bound an act's has: the acts wait for the resumes, so a stuck mount would hold every one of them for good. */
export const resumedFileTree = (spaceId: string) => <T>(fn: () => Promise<T>): Promise<T> =>
  withinFsBound(fn, spaceActKnob('SPACE_ACT_FS_MS'), `the file tree of '${spaceId}', in a resume`);

async function renameSpaceInner(
  oldId: string, newId: string, fileTree: <T>(fn: () => Promise<T>) => Promise<T>, entryId: string,
): Promise<SpaceConfig> {
  const cfg = getConfig();
  // The same refusals the doors answer, from the one function; `entryId` is the rename's own entry, so a deletion or wipe registered
  // after it (which waits behind it) does not block it.
  const refusal = renameRefusal(cfg, oldId, newId, entryId);
  if (refusal) throw refusal;

  const resuming = ownSpaceOp(cfg, { type: 'rename', spaceId: oldId, newId }) !== undefined;
  if (cfg.pendingSpaceOp && !resuming) {
    // Another op's marker: finish it first (`settlePendingSpaceOpBefore`), or refuse with why it cannot be. Imported
    // at the call because `lifecycle.ts` imports this module — a static import back would close a cycle.
    const { settlePendingSpaceOpBefore } = await import('./lifecycle.js');
    const otherRenameOfIt = renameTakesAway(cfg, oldId);
    try { await settlePendingSpaceOpBefore(`rename space '${oldId}'`, [oldId, newId]); }
    catch (err) {
      // Behind an earlier rename of its own space this one ends here, with nothing begun: left owed it would follow the space to the id that rename gives
      // it, and rename it once more long after its caller was told that it failed.
      if (otherRenameOfIt && err instanceof Error) throw new RenameMovedBack(err);
      throw err;
    }
    if (!cfg.spaces.some(s => s.id === oldId)) throw new RenameMovedBack(new Error(unknownSpaceSentence(oldId)));
    if (cfg.spaces.some(s => s.id === newId)) throw new RenameMovedBack(new Error(`Space '${newId}' already exists`));
  }

  // Write-ahead: record the intent (atomically) before touching MongoDB/fs, and on the act that its marker was written.
  const op = { type: 'rename' as const, spaceId: oldId, newId };
  if (!resuming) {
    markSpaceOp(cfg, { ...op, startedAt: new Date().toISOString() });
    saveConfig(cfg);
  } else if (noteMarkerOnAct(cfg, op)) saveConfig(cfg);

  const ledger = new RenameLedger();
  // An attempt that found the marker stands on what an earlier attempt moved and could not move back. It cannot tell those collections from ones a
  // deleted space left under the new name, so it never moves them and never claims the space whole (`RenameLedger.staysFromEarlier`).
  if (resuming) ledger.staysFromEarlier(`what an earlier attempt of this rename moved`);
  let errors: string[] = [];
  let failure: { err: unknown } | undefined;
  let committing = false;
  try {
    errors = await moveSpaceData(oldId, newId, fileTree, ledger, resuming);
    if (errors.length === 0) {
      committing = true;
      const renamed = await commitRename(oldId, newId);
      // Documents of a collection that stood under the new name before this rename are the space's now: their `spaceId` is set here, after the commit,
      // where a refusal can no longer need it put back. A failure is the boot repair's to retry and never fails a rename that happened.
      if (!resuming) await repairStaleSpaceIds(newId).catch(err => log.warn(`Could not repair the spaceId of documents under '${peerText(newId)}' after its rename: ${peerText(err)}`));
      return renamed;
    }
  } catch (err) {
    failure = { err };
  }
  // Refused: a step failed (collected, or thrown as the store's failure), or the commit did. Whichever, and at whichever step, what
  // moved is moved back before the answer (Q-978): the one place a rename that did not commit ends.
  throw await refusedRenameEnd(oldId, newId, ledger, errors, failure, committing);
}

/**
 * The end of a rename that did not commit: move back what it moved, then say how it ended. Returns the error to throw.
 *
 * Everything back: the marker is cleared (the space stands whole under its old name) and the act ends (`RenameMovedBack`): the rename was refused, the
 * space takes writes again, and the caller repeats it. A failure thrown by a step or by the commit is answered as it always was (the store's own
 * answer, the commit's own refusal). A failure our steps collected says `was not renamed` and that the space is whole. What could not be moved back
 * keeps the marker and the act (owed, retried, the space closed), is named in the log, and a collected failure's answer names it; the store's failure
 * stays the store's answer, which every door words alike (`brain/store-failure.ts`), and a retry of the same rename finishes what is left.
 * An attempt that found the marker at entry never reports everything back: what an earlier attempt moved stays (`RenameLedger.staysFromEarlier`).
 *
 * `commitTried`: the commit's config write may have failed AFTER it set the in-memory config (`saveConfig` sets it first), so memory would name the
 * space by its new id while the file and the data under the old name do not: the config is read from the file again before anything moves back.
 */
async function refusedRenameEnd(
  oldId: string, newId: string, ledger: RenameLedger, errors: string[], failure: { err: unknown } | undefined, commitTried: boolean,
): Promise<unknown> {
  // BEFORE the move back: a step's back saves config.json (the version mark), and it would save the renamed config the failed commit left in memory.
  if (commitTried) {
    try { reloadConfig(); } catch (err) { log.warn(`Could not read config.json again after the commit of the rename of '${peerText(oldId)}' to '${peerText(newId)}' was refused: ${peerText(err)}`); }
  }
  const left = await ledger.moveBack();
  forgetWhatIsKnownOf(oldId, newId);
  // The act ends only when the data is whole AND the marker is gone: a marker that stands closes the space to writes and is rolled forward by the
  // next space operation, so an act that ended over it would leave the space closed with nothing owed, and the answer would say "not renamed".
  const markerCleared = left.length === 0 && (clearRenameMarker(oldId, newId) || await endedAsGivenAway(oldId, newId, false));
  if (markerCleared && !getConfig().spaces.some(s => s.id === oldId)) {
    log.error(`Rename of space '${peerText(oldId)}' to '${peerText(newId)}' was refused and what had moved was moved back, but '${peerText(oldId)}' is not configured any more: its data stands under that id. Add the space to config.json again to reach it.`);
  } else if (markerCleared && ledger.stoodBefore.length > 0) {
    log.warn(`Rename of space '${peerText(oldId)}' to '${peerText(newId)}' was refused and what it had moved was moved back; already under '${peerText(newId)}' before it, and left there: ${peerText(ledger.stoodBefore.join(', '))}`);
  } else if (markerCleared) {
    log.info(`Rename of space '${peerText(oldId)}' to '${peerText(newId)}' was refused; what had moved was moved back and '${peerText(oldId)}' stands whole`);
  } else if (left.length === 0) {
    const held = heldRenameRefusal(getConfig(), [oldId, newId], `rename space '${oldId}'`);
    if (held) return held;
    log.error(`Rename of space '${peerText(oldId)}' to '${peerText(newId)}' was refused and moved back, but its marker could not be cleared. The marker is kept: repeating the same rename finishes it.`);
  } else {
    let over = false;
    try { mutateConfig(fresh => { over = !keepMovedRename(fresh, { type: 'rename', spaceId: oldId, newId, startedAt: new Date().toISOString() }); }); }
    catch (err) { log.error(`Could not store the marker of the refused rename of '${peerText(oldId)}' to '${peerText(newId)}': ${peerText(err)}`); }
    // An edit of config.json made it so while this rename moved its data back: nothing is owed, and a repeat would find no space of the old name.
    if (over) {
      log.error(`Rename of space '${peerText(oldId)}' to '${peerText(newId)}' was refused, but config.json names the space '${peerText(newId)}' by now and holds no marker of the rename. Its data stands under '${peerText(newId)}' in part (${peerText(left.join('; '))}); what was moved back stands under '${peerText(oldId)}'.`);
      return new RenameMovedBack(new Error(`Space '${newId}' already exists: config.json was changed while the rename ran, and part of the data of '${oldId}' stands under each name. An instance admin finds the parts named in the server log.`));
    }
    // A repeat can finish it only while the new id is free. Given away, the rename waits for an operator from now on, and the first answer says so.
    await endedAsGivenAway(oldId, newId, true);
    const held = heldRenameRefusal(getConfig(), [oldId, newId], `rename space '${oldId}'`);
    log.error(`Rename of space '${peerText(oldId)}' to '${peerText(newId)}' was refused and could not all be moved back; ${peerText(left.join('; '))} stay under '${peerText(newId)}'. ${held ? 'It is held.' : 'The marker is kept: repeating the same rename finishes it.'}`);
    if (held) return held;
  }
  const owed = !markerCleared;
  const error = !failure ? new RenameRefusedError(oldId, newId, errors, left, owed, ledger.stoodBefore)
    : owed && !isStoreSide(failure.err) ? new RenameRefusedError(oldId, newId, [refusalText(failure.err)], left, owed, ledger.stoodBefore)
    : failure.err;
  return markerCleared ? new RenameMovedBack(error instanceof Error ? error : new Error(String(error))) : error;
}

/**
 * Clear the marker of a rename whose data is whole under the old name. Says whether it is gone: a save that fails leaves it, and the rename stays owed
 * (a retry or the next start resumes it).
 */
function clearRenameMarker(oldId: string, newId: string): boolean {
  try {
    mutateConfig(cfg => { clearSpaceOp(cfg, { type: 'rename', spaceId: oldId, newId }); });
    return true;
  } catch (err) {
    log.warn(`Could not clear the marker of the refused rename of '${peerText(oldId)}' to '${peerText(newId)}'; a retry or the next start resumes it: ${peerText(err)}`);
    try { reloadConfig(); } catch { /* the next write reloads it */ }
    return false;
  }
}

/**
 * The verdict on a refused rename whose marker stands, asked at once and not by the next start (Q-1154): when its new id was given away (or its space left
 * the config) no repeat can finish it, so it is ended, when nothing of it stands under the new id, or held. `movedJustNow`: part of its data does stand
 * there. Says whether it was ended. A verdict that cannot be stored leaves the marker as it is, for the next resume to judge.
 */
async function endedAsGivenAway(oldId: string, newId: string, movedJustNow: boolean): Promise<boolean> {
  const cfg = getConfig();
  const op = ownSpaceOp(cfg, { type: 'rename', spaceId: oldId, newId });
  if (!op || !renameMayNotCommit(cfg, { type: 'rename', spaceId: oldId, newId })) return false;
  try {
    return (await endOrHoldRename({ ...op, newId }, movedJustNow)).completed;
  } catch (err) {
    log.error(`Could not store that the refused rename of '${peerText(oldId)}' to '${peerText(newId)}' cannot be finished; the next start or space operation judges it: ${peerText(err)}`);
    return false;
  }
}

/** The commit of a rename whose data moved. */
async function commitRename(oldId: string, newId: string): Promise<SpaceConfig> {
  // Commit: physical move done — apply the logical config change and clear the marker in one
  // atomic write.
  //
  // Re-resolve the space by id inside the write instead of committing the `space` object looked up
  // at the top. That lookup happened before `moveSpaceData`, which renames every collection and takes
  // seconds; a config reload landing in that window replaces `cfg.spaces` wholesale and leaves the
  // reference orphaned. Mutating the orphan and saving produced the worst possible outcome: the API
  // returned 200, the collections had moved, and config still carried the OLD id — so the rename
  // silently did not happen and every lookup under the new id 404'd.
  let renamed: SpaceConfig | undefined;
  let taken = false;
  mutateConfig(fresh => {
    const op = { type: 'rename', spaceId: oldId, newId } as const;
    // The new id was free when the rename registered; something configured it since (Q-978). Committing would hold it twice, so the
    // commit is refused here and the rename moves back what it moved. The same when a hand took the old space out and left the marker (Q-1122).
    if (renameMayNotCommit(fresh, op)) { taken = true; return; }
    const live = fresh.spaces.find(s => s.id === oldId);
    if (!live) return; // committed already, marker and all: nothing left to do
    applySpaceRenameToConfig(fresh, live, oldId, newId);
    clearSpaceOp(fresh, op);
    renamed = live;
  });
  if (taken) {
    assertNotRetiredSpaceId(newId);
    if (!getConfig().spaces.some(s => s.id === newId)) throw new Error(unknownSpaceSentence(oldId));
    throw new Error(`Space '${newId}' already exists`);
  }
  if (!renamed) {
    // The physical move succeeded, so treat an already-committed config as success rather than
    // failing a rename that has, in fact, happened.
    const committed = getConfig().spaces.find(s => s.id === newId);
    if (!committed) throw new Error(`Space '${oldId}' rename committed no config change — refusing to report success`);
    log.info(`Renamed space '${peerText(oldId)}' → '${peerText(newId)}' (config already committed)`);
    return committed;
  }
  // Only now, with the write done: one that failed leaves the space under its old id, closed or not as it was. And only for a commit of this write: a
  // row of the new id that another hand wrote is closed because nobody asked it, whatever the old id was.
  closedUnderNewId(oldId, newId);
  log.info(`Renamed space '${peerText(oldId)}' → '${peerText(newId)}'`);
  // A restamp that was owed (or running, under the old id, whose marker write finds no such space) is owed to the new id: the sweep looks again.
  announceSpaceMetaStored(newId);
  return renamed;
}
