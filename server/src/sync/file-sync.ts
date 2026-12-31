/**
 * File sync for one member and one space: tombstones both ways, then the manifest diff, then the bytes.
 *
 * Moved out of `sync/engine.ts` whole (no behaviour change in the move) because the engine is frozen by
 * `no-new-god-files.test.js` and file sync kept growing inside it: Q-68 (the peer's local id for the plain file
 * routes) and the conflict rule that follows it both belong here, beside the transfer they change.
 */
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { NetworkMember } from '../config/types.js';
import { answerIsUnreadable, boundedJson, UnreadableAnswerError } from '../util/bounded-read.js';
import { log, logSafe, peerText } from '../util/log.js';
import { StreamVerificationError } from '../util/sha256-tap.js';
import { beginsAtTheStart, ISO_START_CURSOR, ISO_READ_START, type IsoPosition } from '../util/seq-keyset.js';
import {
  stageStored, commitStaged, statStored, bytesPresent, isMissingPath, type StagedStoredFile,
} from '../files/stored-bytes.js';
import { resolveSafePathChecked, fileKeyOf, heldFileAt } from '../files/sandbox.js';
import { buildFileManifest, seedFileHash, storedHashOf, type ManifestEntry } from '../files/manifest.js';
import { heldRowsFor, repairReasonOf } from '../files/disk-against-rows.js';
import { toDocId } from '../util/paths.js';
import { recordArrivedBytes, countFileArrival } from '../files/bytes-arrived.js';
import { removeUnrecordedBytes } from '../files/unrecorded-bytes.js';
import { fileGrowth } from '../files/file-growth.js';
import type { RoomHold } from '../quota/room-ledger.js';
import { holdRoom } from '../quota/space-room.js';
import { reportSpaceFailure, reportSpaceRecovered } from '../util/space-failure.js';
import { declareStep } from '../util/housekeeping-signals.js';
import {
  publishedFileTombstonePage, settledFileTombstones, fileTombstoneOnTheWire, decideArrivals,
  positionLegacyFileTombstones, LEGACY_FILE_TOMBSTONE_LIMIT,
} from '../files/tombstones.js';
import { applyPeerFileTombstones } from '../files/peer-tombstone-apply.js';
import { peerSafeFetch, transferInit } from './peer-fetch.js';
import { PEER_TRANSFER_TIMEOUT_MS } from './peer-timeouts.js';
import { ackedPositionFrom, confirmedPosition, recordFileTombstoneAck } from './file-tombstone-ack.js';
import { decideFilePull, decideFilePush, conflictCopyPath, isInstanceLocalFile } from './file-conflict.js';
import { agreedVersions, heldConflictCopies, recordFileConflict, recordSyncBase, showHeldCopy, syncBasePath, type HeldCopy } from './file-agreement.js';
import { noteSent } from './sent-unconfirmed.js';
import { readMemberSpaceMark } from './member-space-mark.js';
import { peerFileSpaceId } from './space-map.js';
import { deliveryOfMember } from './deletion-authority.js';
import { declinedCountOf, refusedCountOf, sayPeerDeclined, sayPeerRefused } from './decline-report.js';
import { serverCursorOf } from './position-run-pager.js';
import { MAX_TRANSFER_PAGES, stopAtPageBound, type TransferOutcome } from './watermark.js';
import { TransferPlaces } from './file-tombstone-place.js';
import { dropToldTombstoned, noteToldTombstoned, toldTombstoned, noteRefusedUpload, wasRefusedUpload, offerOf, wasToldNoRecord } from './told-tombstoned.js';
import { recordHeldFile } from './record-of-a-held-file.js';
import { acceptArrivingPage } from './accept-page.js';
import { LinkageCheck } from './linkage-check.js';
import { pushStoredFile, type SendUpload } from './file-push.js';
import { endsTurn, refusalOf, transferRefusal, turnSignal, type ExchangeTurn, type TransferRefusal } from './held-answer.js';
import { isShuttingDown } from '../lifecycle.js';
import { warnOnce } from '../util/warn-once.js';
import { isStoreSide } from '../brain/store-failure.js';
import { isActRefusal } from '../spaces/space-write-gate.js';
import { adoptAllLegacyRows } from '../files/legacy-file-keys.js';
import { peerUnreadableOf, UnreadablePaths } from '../files/unreadable-paths.js';
import { FileLegAccumulator } from './file-legs.js';
import { sayFilesWithoutContent } from './files-without-content.js';
import { FilesWithoutRoom } from './files-without-room.js';
import type { RoomSide } from './waits-for-room.js';

/**
 * The most files whose held bytes are looked at for a repair, per space per sync cycle: a row that names another hash than the
 * disk's, processing that never ran on a class that processes (the record is brought up to date), or no row at all (the peer is asked
 * for its record, `sync/record-of-a-held-file.ts`) — `repairReasonOf`. A file an earlier release pulled — bytes and row, no conversion — is repaired
 * LAZILY, a few a cycle, never by a walk at boot: every repair is a document queued for conversion, and one cycle that queued the
 * whole backlog of a space would be a boot-sized job inside a request-sized one, with the receiver's own models (and, where
 * consented, an external one) paying for it at once. The rest wait their turn; a file is repaired once, because the repair leaves
 * it with a state that is not a reason.
 *
 * A candidate counts the moment it is looked at, whatever the verdict: one a held tombstone shadows, or that cannot be looked at,
 * cost its read too, and a space holding many of them must not pay that read for every one of them every cycle. The one exception is a file
 * without a row that the peer has no record of either: that is known without a read, and it is left out before anything is counted.
 */
export const MAX_FILE_REPAIRS_PER_CYCLE = 25;

/**
 * The most files a peer is asked about again in one cycle and space, after it told long ago that they were deleted (`sync/told-tombstoned.ts`). A peer
 * that holds the deletions of a large tree told so for every file of it, in one cycle; asked about all of them at once, one cycle in every day would be
 * that long. The rest is asked about in the next cycles.
 */
const ASKED_AGAIN_PER_CYCLE = 100;

/** The one answer that says a peer took a page of deletions. Not every success: a proxy can answer 202 or 204 for a page the peer never took. */
const PAGE_TAKEN = 200;

/** The names a failure of the pull's record, repair and body-verification steps is reported under: once per space and path per window. */
const RECORD_STEP = declareStep('File pull record');
const REPAIR_STEP = declareStep('File pull repair');
const BODY_STEP = declareStep('File pull body');
const OUTSIDE_STEP = declareStep('File manifest entry outside the space');
const ENTRY_STEP = declareStep('File sync entry');
const UNLOOKED_HERE_STEP = declareStep('File pull at a path this instance cannot look at');
const DELETION_STEP = declareStep('File deletion pull');

// What the pull reads of a space's file rows, and why a held file needs its record brought up to date, are the classifier's
// (`files/disk-against-rows.ts`): the restore asks the same question of the same rows, and one answer serves both.
export { repairReasonOf };

/**
 * Say, once per window per space and path, that a pulled file was not recorded or could not be fetched (a failed record write, a wrong
 * body), through the shared reporter — never a line of the pull's own, which would say the same fact every cycle for as
 * long as it lasts (`util/space-failure.ts`). The reporter counts every call, says the line once, and bounds the memory the
 * peer's paths could otherwise grow. A store that is not answering is the step's stop line, not this space's.
 *
 * A file that then succeeds at the step says so with `reportSpaceRecovered(step, spaceId, key)`: its next failure is news again.
 * Scoped to the PATH (the reporter's `unit`), because a recovery of the whole (step, space) after any one file succeeded would
 * forget a still-failing sibling's line, and it would be said again every cycle.
 */
function sayPullFailure(step: string, spaceId: string, key: string, err: unknown): void {
  reportSpaceFailure(step, spaceId, err, { unit: key, when: 'next cycle' });
}

/**
 * Whether the disk still holds what the pull decided on, asked under the path lock right before the rename (`commitStaged`): for a
 * file new here, that nothing has appeared at the path; for one the peer's change replaces, that it is still the file the manifest
 * described (the plaintext size and the modification time the manifest published), so a local edit that landed while the body was
 * being fetched is never overwritten by the peer's version — it is a conflict, and the caller writes the bytes beside it.
 */
async function diskStillHolds(abs: string, local: ManifestEntry | undefined): Promise<boolean> {
  if (!local) return !(await bytesPresent(abs));
  const stat = await statStored(abs).catch((err: unknown) => { if (isMissingPath(err)) return null; throw err; });
  return stat !== null && stat.size === local.size && stat.mtime.toISOString() === local.modifiedAt;
}

/**
 * Whether the held file at `key` is still the one the manifest read, and no deletion covers it. A deletion that began since the cycle's
 * first read counts as well, as it does before pulled bytes are written. The content is the one that the member `deliveredBy` offers.
 */
async function fileStillStands(spaceId: string, key: string, local: ManifestEntry, deliveredBy: string): Promise<boolean> {
  const again = await decideArrivals(spaceId, [{ id: key, path: key, kind: 'bytes', sha256: local.sha256, deliveredBy }]);
  return !again.shadowed.has(key) && !again.undecided.has(key) && diskStillHolds((await heldFileAt(spaceId, local.diskPath)).abs, local);
}

/**
 * Hand the manifest's hash cache the hash the pull's tap just took, so the next manifest build does not read the whole file again to
 * learn it (as the at-rest migration does for what it encrypts). A saving and never a rule: a failure leaves the cache as it was and
 * the next build hashes the file.
 */
async function seedManifestHash(spaceId: string, key: string, abs: string, sha256: string, plainSize: number): Promise<void> {
  try {
    const stat = await statStored(abs);
    await seedFileHash(spaceId, key, { size: stat.onDiskSize, mtimeMs: stat.mtimeMs, sha256, plainSize });
  } catch (err) {
    log.debug(`seed hash ${peerText(key)}: ${peerText(err)}`);
  }
}

/**
 * An answer of the member that has to carry the list `field`, which every release sends, also when the list is empty. Without it the answer is not the
 * member's own (a gateway's page can be JSON too) and throws like one that is no JSON: read as an empty list, it would say that the member has nothing.
 */
function carrying<T extends object>(answer: T | null, field: keyof T & string): T {
  if (answer === null || !Array.isArray(answer[field])) throw new UnreadableAnswerError(`the answer carries no list of ${field}`);
  return answer;
}

/**
 * What became of the file deletions of one direction in this cycle. It decides whether files follow: a deletion comes to a member before the files do, so
 * that a deleted file is neither fetched from it nor given to it.
 */
type DeletionLeg =
  | 'whole'    // exchanged as far as one cycle goes. What could not be applied here is in `UnappliedDeletions`
  | 'passes'   // the member did not answer, or not with its own answer, and that passes by waiting: no file goes in this cycle
  | 'lasting'  // the member refuses for a reason that waiting does not change: the files go
  | 'ended';   // held, declined, or cut by an act or a shutdown: the turn decides, as for every leg

/**
 * Two refusals do not pass by waiting: a `4xx` other than `429`, which is the member's word about the request itself, and any answer that says that another
 * try does not help (`retryable: false`), as a member gives that cannot remove one of the files. Every other answer that is not the one asked for passes.
 */
async function refusedLeg(verdict: TransferRefusal, resp: Response): Promise<DeletionLeg> {
  if (endsTurn(verdict)) return 'ended';
  const aboutTheRequest = resp.status >= 400 && resp.status < 500 && resp.status !== 429;
  return aboutTheRequest || (await refusalOf(resp)).retryable === false ? 'lasting' : 'passes';
}

/** A request that threw: no connection, a timeout, an answer nobody can read. It says nothing of the member when this side cut it. */
const brokenLeg = (turn: ExchangeTurn | undefined): DeletionLeg => (turn && !turn.mayContinue()) || isShuttingDown() ? 'ended' : 'passes';

/** How often one cycle cuts a page of deletions in two that fails here: enough to find some twenty of them, and an end where the disk takes none. */
const MAX_PAGE_CUTS = 200;

/** What of the member's deletions could not be applied here in this cycle. The next one asks for them again; until then their paths stay out of both directions. */
interface UnappliedDeletions { paths: Set<string>; count: number; firstFailure: unknown; cutsLeft: number }

/**
 * Apply one page of a member's deletions. One that cannot be applied, such as that of a file this instance may not remove, holds up no other: a page that
 * fails is applied again in two halves, down to the deletions that fail by themselves. With the cuts of the cycle used up, a part that fails counts whole.
 *
 * A failure of this instance's database and an act on the space are not one deletion's. They are thrown, and end the cycle's files for this member.
 */
async function applyPage(
  spaceId: string, page: readonly unknown[], apply: (part: readonly unknown[]) => Promise<unknown>, left: UnappliedDeletions,
): Promise<void> {
  try {
    await apply(page);
  } catch (err) {
    if (isActRefusal(err) || isStoreSide(err)) throw err;
    if (page.length > 1 && left.cutsLeft > 0) {
      left.cutsLeft--;
      const half = page.length >> 1;
      await applyPage(spaceId, page.slice(0, half), apply, left);
      await applyPage(spaceId, page.slice(half), apply, left);
      return;
    }
    left.count += page.length;
    left.firstFailure ??= err;
    for (const t of page) {
      const path = (t as { path?: unknown } | null)?.path;
      // A path that leaves the space has no key here. Its deletion was refused by itself, and nothing at it is exchanged.
      try { if (typeof path === 'string') left.paths.add(fileKeyOf(spaceId, path).key); } catch { /* no key, nothing to hold back */ }
    }
  }
}

/** The members whose files wait for the deletions, by space and member: said once for as long as it lasts, so without a window. */
const filesWaitSaid = warnOnce<string>();

/** Where the push and the pull of file deletions go on after a cycle that the page bound stopped. */
const pushPlaces = new TransferPlaces<IsoPosition>(ISO_READ_START);
const pullPlaces = new TransferPlaces<string>(ISO_START_CURSOR);
/** The answer to a cursor that the member does not know. */
const UNKNOWN_CURSOR_STATUS = 400;

/** What one file leg moved, and what of it the member refused. */
export interface FileSyncResult {
  pulledFiles: number;
  pushedFiles: number;
  pulledPaths: string[];
  /**
   * The requests of the leg itself (the file list, the file deletions both ways) that the member refused without a hold or a decline, or answered with
   * a body nobody can read. They fail the member as a refused record page does (Q-1125). A timeout or a broken connection is here for the deletions,
   * because the files of the cycle wait for them, and not for the file list. A single file never is: it is logged, and tried again next cycle.
   */
  stoppedEarly: string[];
  /** The failure of this instance's own database that ended the leg: no fault of the member's, so whoever counts the cycle has to say whose it is. */
  storeFailure?: unknown;
  /** Does a file wait for room, on this side or at the member (Q-982)? Neither is a failure. */
  noRoom: Record<RoomSide, boolean>;
}

export async function syncFiles(
  member: NetworkMember,
  spaceId: string,
  remoteSpaceId: string,
  networkId: string,
  headers: Record<string, string>,
  opts: () => RequestInit,
  doPull = true,
  doPush = true,
  /**
   * The space's turn with this member: every loop below asks it between files and pages, each fetch takes its signal (so the
   * file in flight is cut when an act on the space registers), and a refusal the peer answers is handed to it.
   */
  turn?: ExchangeTurn,
): Promise<FileSyncResult> {
  let pulledFiles = 0, pushedFiles = 0;
  const pulledPaths: string[] = [];
  const stoppedEarly: string[] = [];
  // Whether this leg is evidence for the absent-bytes sweep (Q-337, `sync/file-legs.ts`): every way the pull below leaves a file undone feeds it,
  // and it records the leg at the end only when nothing did.
  const leg = new FileLegAccumulator(spaceId, member.instanceId);
  const withoutRoom = new FilesWithoutRoom(spaceId, member);
  const soFar = (): FileSyncResult => ({ pulledFiles, pushedFiles, pulledPaths, stoppedEarly, noRoom: withoutRoom.sides() });
  if (!doPull) leg.refused('not_pulled');
  try {
    // ── 1. Apply peer's file tombstones (deletions) first ─────────────────
    // Fetch tombstones before the manifest so that files deleted on the peer
    // are removed locally before the manifest comparison runs.
    const unapplied: UnappliedDeletions = { paths: new Set(), count: 0, firstFailure: undefined, cutsLeft: MAX_PAGE_CUTS };
    const pulled = doPull ? await pullFileTombstones(member, spaceId, remoteSpaceId, networkId, opts, unapplied, turn) : 'whole';
    if (pulled === 'passes' || pulled === 'lasting') stoppedEarly.push('file deletions pull');   // here, because reading our own page below can throw
    if (unapplied.count > 0) reportSpaceFailure(DELETION_STEP, spaceId, unapplied.firstFailure, { unit: member.label ?? member.instanceId, count: unapplied.count, when: 'next cycle' });
    else if (doPull && pulled === 'whole') reportSpaceRecovered(DELETION_STEP, spaceId, member.label ?? member.instanceId);

    // ── 1b. Push our file tombstones to the peer ──────────────────────────
    // Files we deleted locally must be propagated to the peer so they disappear there too.
    let pushed: DeletionLeg = 'whole';
    let refused = 0;
    let declined = 0;
    if (doPush) try {
      // In pages of at most FILE_TOMBSTONE_PAGE, each acknowledged on its own: one body carrying the whole set outgrew the
      // request limit and then failed every cycle for ever, since the set only shrinks once a peer acknowledges it (Q-396).
      const sentTo = `Push file tombstones to ${peerText(member.label)}`;
      const endpoint = `${member.url}/api/sync/file-tombstones?networkId=${encodeURIComponent(networkId)}`;
      const outcome: TransferOutcome = { deliveredThrough: 0, truncated: false };
      const ends = { memberId: member.instanceId, spaceId, remoteSpaceId };
      const confirmed = (): string | undefined => confirmedPosition(networkId, member.instanceId, spaceId);
      let after = pushPlaces.from(ends, confirmed());
      // The requests made, which is what the bound counts. A page of which nothing is sent makes none. The loop ends without them: each page goes on.
      let requests = 0;
      for (;;) {
        if (turn && !turn.mayContinue()) break;
        // A deletion without a position is in no page, and the member would offer its copy of the file as a new one. Not behind the first page: the
        // lookup reads the whole collection.
        if (beginsAtTheStart(after)) await positionLegacyFileTombstones(spaceId);
        // Published ones only: a tombstone whose act has not happened is pushed to no peer (bundle-30 I15). The page names the
        // row past it (`peek`), to know whether it ends inside a run of rows at one position, and whether there is a next one.
        const { rows: sent, through, next, peek } = await publishedFileTombstonePage(spaceId, after);
        const last = through[through.length - 1];
        if (last === undefined) { pushPlaces.ended(ends); break; }
        after = { at: last.positionAt, id: last._id };
        // The files here are past every deletion of the page: there is nothing to send. The position still goes past it, because the peer
        // confirmed every page before it (any other answer ends the pages); without that, a run of deletions at one position that ends here
        // stayed unconfirmed, and its pages went out again in every cycle.
        if (sent.length === 0) {
          recordFileTombstoneAck(member.instanceId, spaceId, ackedPositionFrom(settledFileTombstones(through, peek)));
          if (next === null) { pushPlaces.ended(ends); break; }
          continue;
        }
        pushed = 'passes';   // until the member's own answer is read: a throw in between leaves it so
        requests++;
        const ackInit = opts();
        const ackResp = await peerSafeFetch(endpoint, {
          ...ackInit,
          signal: turnSignal(ackInit.signal, turn),
          method: 'POST',
          body: JSON.stringify({ spaceId: remoteSpaceId, tombstones: sent.map(fileTombstoneOnTheWire) }),
        });
        // A 200 is a real acknowledgement, and it used to be thrown away. The peer judges every tombstone it receives and
        // re-propagates the ones it keeps, so a 200 proves this peer has dealt with them — which is what lets us
        // drop ours (see `sync/file-tombstone-ack.ts`). The position is taken from the page this body was built from,
        // never from a fresh query: a file deleted between building this body and reading the response was not in
        // the payload, and counting it as delivered would drop a tombstone no peer has seen. Rows of a run the page ends in
        // are not proven yet: the rest of the run goes in the next page. A deletion that was left out of the page because the file here
        // is past it (`publishedFileTombstonePage`) counts with it: no peer is to have it.
        //
        // Anything other than 200 acknowledges nothing, and stops the pages: nothing after a page the peer did not
        // acknowledge is counted. A 403 means a direction-blocked peer that will never accept our tombstones, and pruning
        // on a rejected push is precisely how a deleted file comes back.
        const ourTombstones = settledFileTombstones(through, peek);
        if (ackResp.status === PAGE_TAKEN) {
          // Read BEFORE it counts, and only the peer's own answer counts: every release sends `applied`. A throw ends the pages.
          // `refused` and `declined` are additive: an older peer sends neither. A re-send is refused or declined again, so the
          // position advances past them, as the record push's does, and the lines below are what tell an operator. (A
          // declined file tombstone met a row somebody authored: a row only arriving bytes created is authorless to the
          // receiver's authority, `fileTargetOf`, Q-405, so the origin's deletion of it is applied.)
          const body = await boundedJson<{ applied?: unknown; refused?: unknown; declined?: unknown } | null>(ackResp, 'sync peer');
          if (typeof body?.applied !== 'number') throw new UnreadableAnswerError('the answer does not say that the deletions were taken');
          pushed = 'whole';
          refused += refusedCountOf(body);
          declined += declinedCountOf(body);
          recordFileTombstoneAck(member.instanceId, spaceId, ackedPositionFrom(ourTombstones));
        } else {
          const verdict = await transferRefusal(ackResp);
          turn?.refusedBy(verdict);
          pushed = await refusedLeg(verdict, ackResp);
          log.debug(`${sentTo}: ${ackResp.status} — position not advanced`);
          break;
        }
        if (next === null) { pushPlaces.ended(ends); break; }
        if (stopAtPageBound(outcome, (why) => log.warn(`${sentTo} stopped: ${logSafe(why)}; the rest is sent next cycle.`), requests, MAX_TRANSFER_PAGES)) {
          pushPlaces.stoppedAt(ends, after, confirmed());
          break;
        }
      }
    } catch (err) {
      // Our own page could not be read: it ends the cycle's files, as a page of the member's does that cannot be stored here ({@link applyPage}).
      if (isStoreSide(err)) throw err;
      pushed = brokenLeg(turn);   // also after pages the member took: the deletions behind them did not go
      log.warn(`Push file tombstones to ${peerText(member.label)}: ${peerText(err)}`);
    } finally {
      // Also when a later page failed: what the peer refused before it stays true, and a page that fails in every cycle would keep it unsaid.
      sayPeerRefused('file tombstones', member.label, spaceId, refused);
      sayPeerDeclined('file tombstones', member.label, spaceId, declined);
    }

    if (pushed === 'passes' || pushed === 'lasting') stoppedEarly.push('file deletions push');

    // ── 2. Fetch peer manifest and download new/changed files ─────────────
    // Only fetch the peer manifest if we need to pull or push (manifest comparison
    // drives both directions). When neither direction needs manifest, skip entirely.
    if (!doPull && !doPush) return soFar();
    if (turn && !turn.mayContinue()) { leg.refused('turn_stopped'); return soFar(); }
    // A deletion comes before the files. A member that holds one without the file's hash cannot refuse the bytes, and applies a deletion it holds no second
    // time: given the deleted file, it would keep it.
    const waiting = JSON.stringify([spaceId, member.instanceId]);
    if (pulled === 'passes' || pushed === 'passes') {
      leg.refused('deletions_not_exchanged');
      stoppedEarly.push('files left out until the file deletions are exchanged');
      filesWaitSaid(waiting, () => log.warn(`Space '${peerText(spaceId)}': no files are exchanged with ${peerText(member.label)} `
        + 'until its file deletions can be; tried again next cycle.'));
      return soFar();
    }
    filesWaitSaid.forget(waiting);
    const manifestInit = opts();
    const listAskedAt = new Date().toISOString();
    const resp = await peerSafeFetch(`${member.url}/api/sync/manifest?spaceId=${encodeURIComponent(remoteSpaceId)}&networkId=${encodeURIComponent(networkId)}`,
      { ...manifestInit, signal: turnSignal(manifestInit.signal, turn) });
    if (!resp.ok) {
      const verdict = await transferRefusal(resp);
      turn?.refusedBy(verdict);
      if (!endsTurn(verdict)) { stoppedEarly.push('file list'); log.warn(`File manifest from ${peerText(member.label)}: ${resp.status}`); }
      leg.refused('manifest_refused');
      return soFar();
    }
    const manifestReadAt = Date.now();
    const peerAnswer = await boundedJson<{ manifest: { path: string; sha256: string; size: number; modifiedAt: string }[]; unreadable?: unknown; unreadableTruncated?: unknown; spaceId?: string } | null>(resp, 'sync peer')
      .then(answer => carrying(answer, 'manifest'))
      .catch((err: unknown) => { if (answerIsUnreadable(err)) stoppedEarly.push('file list'); throw err; });
    const { manifest, spaceId: peerSpaceId } = peerAnswer;
    turn?.served?.();   // only here: the status alone proves nothing, a gateway answers 200 with a page of its own
    const fileSpaceId = peerFileSpaceId(peerSpaceId, remoteSpaceId); // Q-68: the plain file routes know only the peer's local id
    // What the peer could not look at (its manifest leaves such a path out, which is not "absent there"): typed, bounded and resolved to our keys
    // like an entry (`peerUnreadableOf`); only ever matched against our own keys. An older peer sends none: nothing is named.
    const peerUnreadable = peerUnreadableOf(spaceId, peerAnswer);
    leg.manifestRead(manifestReadAt, peerAnswer, peerUnreadable);

    // Build our manifest for comparison
    const built = await buildFileManifest(spaceId);
    const ours = built.entries;
    // What WE could not look at is the same hole in our manifest: a peer's file at such a path is not "a file this side lacks" and is left alone
    // (neither written nor saved beside the file we hold). When our own list was cut, a path our manifest lacks may be one of the cut ones: only
    // a path we hold (which we know) is judged.
    const ourUnreadable = new UnreadablePaths(built.unreadable);
    // Keyed by the entry's `path`, which IS the key (`toDocId`) the rows and the arriving keys carry, not by its on-disk spelling (`diskPath`): a name stored NFD is the one file its NFC key
    // names, where the raw spelling made it a file this instance "did not have" and fetched a second time.
    const oursMap = new Map(ours.map(e => [e.path, e]));
    const unreadableHere = (key: string): boolean => ourUnreadable.couldNotLook(key, built.unreadableTruncated, oursMap);
    let leftAlone = 0;
    let firstLeftAlone: string | undefined;
    // One read of the space's top-level rows per call: the agreed hash of each path (`syncBase.<peer>`, Q-66) and what each row
    // records of its bytes (`repairReasonOf`). Replaces the read that returned the bases alone.
    // Every top-level row this instance holds under a spelling bundle-71 no longer writes is put at its key before the cycle reads them: a networked
    // space converges on its first cycle, lazily (on this read, never at boot), and its row then reaches the peers that refused it (Q-413).
    await adoptAllLegacyRows(spaceId);
    const held = await heldRowsFor(spaceId, { peerId: member.instanceId, baseKey: syncBasePath(member.instanceId) });
    const bases = { get: await agreedVersions(spaceId, member.instanceId, manifest, path => held.get(path)?.syncBase?.[member.instanceId]) };
    let repairs = 0;

    // A peer's entry is a spelling of a path until it is resolved (Q-404): every lookup below — the local manifest, the sync
    // base, the held tombstones, the file row — is made by the KEY, as the write is made at the resolved path. The peer's own
    // text is used for one thing, asking the peer for the bytes it advertised under it. The key is derived lexically, with no
    // disk (`fileKeyOf`): every entry of every manifest is keyed every cycle, and the symlink check is made by the write below,
    // which is the only thing here that touches the filesystem, and only for an entry that is actually fetched.
    const arriving: { remote: (typeof manifest)[number]; key: string }[] = [];
    const offered = new Map<string, { key: string; sha256: string }[]>();   // each key's versions: two where the peer keeps two spellings of one name
    let outside = 0;
    let firstOutside: unknown;
    if (doPull) for (const remote of manifest) {
      try {
        const { key } = fileKeyOf(spaceId, remote.path);
        arriving.push({ remote, key });
        const versions = offered.get(key) ?? [];
        versions.push({ key, sha256: remote.sha256 });
        offered.set(key, versions);
      } catch (err) {
        // An entry that leaves the space (`../../other-space/x`) is skipped and touches nothing. Collected, and said ONCE for the peer's manifest with the
        // count (the shared reporter keeps one line per window): a manifest of such entries said every one of them on every cycle.
        if (outside++ === 0) firstOutside = err;
      }
    }
    if (outside > 0) leg.refused('outside');
    if (outside > 0) reportSpaceFailure(OUTSIDE_STEP, spaceId, firstOutside, { unit: member.label ?? member.instanceId, count: outside, when: 'next cycle' });
    else reportSpaceRecovered(OUTSIDE_STEP, spaceId, member.label ?? member.instanceId);

    // The bytes a tombstone erased are not downloaded again (Q-229, Q-348): asked ONCE for every entry that would be fetched,
    // by the same predicate every other arrival of a file's bytes asks (`decideArrivals`). An entry it could not decide (the
    // path of a pending delete cannot be looked at) waits for the next cycle, as a shadowed one is not fetched.
    const wanted = (a: { remote: (typeof manifest)[number]; key: string }): boolean =>
      !isInstanceLocalFile(a.key) && !unreadableHere(a.key) && decideFilePull(oursMap.get(a.key), a.remote, bases.get(a.key)) !== 'skip';
    /**
     * The peer's versions of this cycle that need no copy of their own here, by path and hash: an open conflict keeps the version (since an
     * earlier cycle, or since a moment ago), or a deletion here erased it. The push below goes over another content only when it is one of
     * these. Filled where a version ARRIVES, and nowhere where it fails to: every other way out of the loop leaves it out.
     */
    const theirsIsSettled = new Set<string>();
    const versionOf = (key: string, sha256: string): string => `${sha256} ${key}`;

    const verdicts = await decideArrivals(spaceId, arriving.filter(wanted)
      .map(a => ({ id: a.key, path: a.key, kind: 'bytes' as const, sha256: a.remote.sha256, deliveredBy: member.instanceId })));
    const notNow = new Set([...verdicts.shadowed, ...verdicts.undecided, ...unapplied.paths]);
    // Said, because nothing else would name a file that is listed here and cannot be opened.
    if (doPull) sayFilesWithoutContent(spaceId, member, [...verdicts.shadowed].filter(key => !oursMap.has(key) && held.has(key) && held.get(key)!.deletedAt === undefined));

    // A version the open conflict with this peer keeps beside ours already is neither fetched nor stored again. What lies at a copy's path is this
    // cycle's own reading of the disk.
    const keptOf = (versions: readonly { key: string; sha256: string }[]) => heldConflictCopies(spaceId, member.instanceId, versions, copy => oursMap.get(toDocId(copy))?.sha256);
    const kept = await keptOf(arriving.filter(a => wanted(a) && decideFilePull(oursMap.get(a.key), a.remote, bases.get(a.key)) === 'conflict-copy')
      .map(a => ({ key: a.key, sha256: a.remote.sha256 })));

    /** Why the record of a held file is brought up to date now, or `null`: a file without a row is left out once the peer said it has none either. */
    const repairOf = (key: string, onDisk: ManifestEntry): ReturnType<typeof repairReasonOf> => {
      const reason = repairReasonOf(held.get(key), onDisk.sha256, key);
      return reason === 'missing_row' && wasToldNoRecord(member.instanceId, spaceId, key, onDisk.sha256) ? null : reason;
    };
    // The files the skip branch below would bring up to date (held here with the peer's hash, their row stale, missing or never
    // processed) are asked the same deletion question ONCE, together, before any is repaired: a path a delete is waiting to
    // publish, or one that cannot be looked at, is not recorded again — repairing it would bring back a file the operator deleted.
    // Asked one by one, every such path cost its own read every cycle, and enough of them that stay shadowed used up the cycle's
    // repair budget before a repairable file was reached, so it never was.
    const repairable = arriving.filter(a => {
      const onDisk = oursMap.get(a.key);
      return onDisk && !isInstanceLocalFile(a.key) && decideFilePull(onDisk, a.remote, bases.get(a.key)) === 'skip'
        && repairOf(a.key, onDisk) !== null;
    });
    const repairVerdicts = repairable.length > 0
      ? await decideArrivals(spaceId, repairable.map(a => ({ id: a.key, path: a.key, kind: 'bytes' as const, sha256: oursMap.get(a.key)!.sha256, deliveredBy: member.instanceId })))
      : { shadowed: new Set<string>(), undecided: new Set<string>() };
    const notRepairedNow = new Set([...repairVerdicts.shadowed, ...repairVerdicts.undecided, ...unapplied.paths]);

    let cameToAll = true;
    for (const { remote, key } of arriving) {
      // Between files: an act registered on the space stops the turn here, and the file in flight was cut by its signal.
      if (turn && !turn.mayContinue()) { leg.refused('turn_stopped'); cameToAll = false; break; }
      if (isInstanceLocalFile(key)) continue; // a peer's conflict copy or retired per-type schema file is the peer's own
      // A path this instance could not look at is neither fetched, written nor saved as a conflict copy: to this side it is not absent.
      if (unreadableHere(key)) { leg.refused('unreadable_here'); if (leftAlone++ === 0) firstLeftAlone = key; continue; }
      const local = oursMap.get(key);
      // See ./file-conflict.ts — a file has no `seq`, so a differing hash cannot be resolved by last-writer-wins the way
      // records are. When ours is still the version this peer and we last agreed on, theirs replaces it (Q-66);
      // otherwise ours is kept and theirs lands beside it as a conflict copy.
      const action = decideFilePull(local, remote, bases.get(key));
      if (action === 'skip') {
        if (bases.get(key) !== remote.sha256) await recordSyncBase(spaceId, key, member.instanceId, remote.sha256);
        // The bytes are here, and "the same hash on both sides" is not "recorded": a file an earlier cycle (or release) stored and
        // did not record, or recorded and never processed, is brought up to date from what is on disk, a few per cycle.
        // A candidate the deletion question above shadowed or could not decide is not repaired and does not use the budget.
        const reason = local && repairs < MAX_FILE_REPAIRS_PER_CYCLE && !notRepairedNow.has(key)
          ? repairOf(key, local) : null;
        if (local && reason === null && (repairs >= MAX_FILE_REPAIRS_PER_CYCLE || notRepairedNow.has(key)) && repairOf(key, local) !== null) {
          leg.refused(notRepairedNow.has(key) ? 'not_now' : 'repair_budget');
        }
        if (local && reason) {
          try {
            repairs++;
            if (reason === 'missing_row') {
              // Bytes with no row and a peer that offers the same content: they stay, and the peer is asked for its record. A row made up
              // for them here would name this instance as their author and their deliverer, which a peer's file must never be (the
              // derived-description guard and the authorless-placeholder test both read `author == this instance`).
              // The disk is asked where the manifest found the file (`heldFileAt`): `key` is the NFC row id, and on a file system that keeps
              // a decomposed name the bytes are not at it.
              const recorded = await recordHeldFile({
                member, spaceId, remoteSpaceId, networkId, key, local, opts, turn,
                takeOver: (doc) => acceptArrivingPage(spaceId, { filemeta: [doc] },
                  { door: 'pull', deliveredBy: member.instanceId, from: member.label ?? member.instanceId, networkId, linkage: new LinkageCheck(spaceId, member.instanceId) }),
                stillHeld: () => fileStillStands(spaceId, key, local, member.instanceId),
              });
              if (recorded) await recordSyncBase(spaceId, key, member.instanceId, remote.sha256);
              else leg.refused('not_now');   // also where the peer has no record: the next cycle knows that and leaves the file out
              reportSpaceRecovered(REPAIR_STEP, spaceId, key);
              continue;
            }
            // A row exists, so the author and deliverer it already has stay: only its size, hash and processing are brought up to date.
            await recordArrivedBytes(spaceId, key, { sizeBytes: local.size, sha256: local.sha256, door: 'pull', repair: reason });
            reportSpaceRecovered(REPAIR_STEP, spaceId, key);
          } catch (err) {
            leg.refused('pull_failed');
            sayPullFailure(REPAIR_STEP, spaceId, key, err);   // counted as `record_failed` by the recorder; tried again next cycle
          }
        }
        continue;
      }
      if (notNow.has(key)) {
        if (verdicts.shadowed.has(key)) theirsIsSettled.add(versionOf(key, remote.sha256));
        leg.refused('not_now');
        continue;
      }

      let room: RoomHold | undefined;
      try {
        // `size`: of the copy that lies here. The one in the list is the peer's word.
        const showListed = async (copy: HeldCopy, size: number): Promise<void> => {
          theirsIsSettled.add(versionOf(key, remote.sha256));
          await showHeldCopy(spaceId, key, copy, { instanceId: member.instanceId, label: member.label }, { networkId, size, sha256: remote.sha256 }, listAskedAt);
        };
        // The one place this entry's path meets the disk: resolved WITH the symlink check, before a byte is fetched for a path
        // the write would refuse (the key above is lexical). A file this instance holds is written where its manifest found it
        // (`heldFileAt`: the on-disk spelling, which a decomposed name keeps): at the NFC key the disk check below would find nothing,
        // and a change the peer alone made would land as a conflict copy beside the one file, on every cycle.
        const resolveTarget = async (): Promise<string> => (local ? (await heldFileAt(spaceId, local.diskPath)).abs : await resolveSafePathChecked(spaceId, key));
        const abs = await resolveTarget();
        // Something that is no file of ours, such as a folder, can stand at the path too: then the version is kept beside that.
        const besideNoFile = !local && await bytesPresent(abs) ? await keptOf(offered.get(key) ?? []) : undefined;
        const keptHere = action === 'conflict-copy' ? kept(key, remote.sha256) : besideNoFile?.(key, remote.sha256);
        if (keptHere !== undefined) {
          await showListed(keptHere, oursMap.get(toDocId(keptHere.path))?.size ?? remote.size);
          continue;
        }
        // Room for the file, asked BEFORE the body is fetched, on the size the manifest declares (a size that is none asks for nothing: the body
        // is checked against it), and held until the file is stored. A copy that lands beside ours replaces nothing. A refusal is not a delivery:
        // no base is written, and the file is asked for again next cycle.
        const landsAt = !local || action === 'replace' ? key : conflictCopyPath(key, member.label, new Date());
        room = await holdRoom(spaceId, fileGrowth(spaceId, landsAt, Math.max(0, Number(remote.size) || 0)), { arriving: true }).catch(withoutRoom.here);
        if (!room) { leg.refused('quota'); countFileArrival('pull', 'quota'); continue; }
        /*
         * Whole-file body, so it gets the TRANSFER budget — and until now it did not, whatever this
         * comment said.
         *
         * `opts()` is the control-plane request init and already carries `signal:
         * AbortSignal.timeout(FETCH_TIMEOUT_MS)`. `peerSafeFetch` resolves `init.signal ??
         * AbortSignal.timeout(opts.timeoutMs)`, so the caller's signal WON and the transfer budget beside
         * it was dead code. The effective ceiling was ten seconds — not the thirty this comment assumed —
         * so any file whose body took longer than that aborted, logged, and was retried identically on
         * every cycle, for ever. Large files simply never replicated.
         *
         * `transferInit` strips the control-plane deadline, and it lives in `peer-fetch.ts` because that
         * file owns what each budget is for — stripping it by hand here would be a second copy of the
         * decision that was wrong the first time.
         */
        const dl = await peerSafeFetch(
          `${member.url}/api/files/${encodeURIComponent(fileSpaceId)}?path=${encodeURIComponent(remote.path)}&networkId=${encodeURIComponent(networkId)}`,
          // The transfer budget, and the turn's signal beside it: whichever ends first ends the body.
          { ...transferInit(opts()), signal: turnSignal(AbortSignal.timeout(PEER_TRANSFER_TIMEOUT_MS), turn) },
          { timeoutMs: PEER_TRANSFER_TIMEOUT_MS, streamBody: true },
        );
        if (!dl.ok) {
          leg.refused('pull_failed');
          turn?.refusedBy(await transferRefusal(dl));
          await dl.body?.cancel().catch(() => undefined);   // a body nobody reads holds the connection until the signal fires
          log.warn(`DL file ${peerText(remote.path)} from ${peerText(member.label)}: ${dl.status}`);
          continue;
        }
        /*
         * The body STREAMS: through one tap, capped at the size the manifest DECLARED and checked against the hash it declared, into
         * a temp file outside the path lock (`stageStored`). A peer chooses its body, and the cost of this pull was its to set when
         * the whole body was read before it was looked at: now a body past its declared size is stopped at that size, a body that
         * is not the declared hash fails in the tap's `flush`, and either leaves the stored file, its row and the temp dir as they
         * were. Nothing reaches the tree before the re-check and the commit below.
         */
        let staged: StagedStoredFile;
        try {
          staged = await stageStored(abs, dl.body ? Readable.fromWeb(dl.body as WebReadableStream<Uint8Array>) : Readable.from([]), {
            expect: { sha256: remote.sha256, size: remote.size },
          });
        } catch (err) {
          if (err instanceof StreamVerificationError) {
            // A body that is not what the manifest declared (another hash, past its size, short of it): nothing was stored, the peer
            // is asked again next cycle. Counted every time and said once per window, as the quota refusal and the record failure are:
            // a peer that serves wrong bodies is otherwise a line per cycle for ever, and invisible on the counter.
            leg.refused('pull_failed');
            countFileArrival('pull', 'refused_body');
            sayPullFailure(BODY_STEP, spaceId, key, err);
            continue;
          }
          throw err;
        }
        reportSpaceRecovered(BODY_STEP, spaceId, key);
        try {
          // The download took time, and a delete here may have begun since the cycle's first read: asked again, for this one path,
          // right before the bytes are written (one indexed read). Decided or not, a path a deletion covers is not written.
          const again = await decideArrivals(spaceId, [{ id: key, path: key, kind: 'bytes', sha256: remote.sha256, deliveredBy: member.instanceId }]);
          if (again.shadowed.has(key)) theirsIsSettled.add(versionOf(key, remote.sha256));
          if (again.shadowed.has(key) || again.undecided.has(key)) { leg.refused('not_now'); continue; }

          // New here, or changed only on the peer since we last agreed: renamed over the original path (`abs`: the resolved
          // and symlink-checked path — a plain join let a manifest entry such as `../../other-space/x` write outside this space).
          // The bytes on the wire are plaintext; the receiver stores them by its OWN rules — encrypted at rest when it has a master
          // secret — and commits under the path lock the migration job also takes (F-43). Under that lock the path is resolved
          // again and the disk is asked whether it still holds what this pull decided on: the stage took as long as the peer did,
          // so a local edit may have landed meanwhile, and then the peer's bytes are a conflict, not a replacement.
          const toOriginal = !local || action === 'replace';
          const committed = toOriginal
            && await commitStaged(abs, staged, { stillValid: async () => (await resolveTarget()) === abs && await diskStillHolds(abs, local) });
          if (committed) {
            try {
              // An ARRIVAL, not an upload: size and hash only, and no seq stamp that would outrank the peer's metadata (Q-143) —
              // and the file is DISPATCHED by this instance's own rules, as an upload to the door is (Q-260).
              await recordArrivedBytes(spaceId, key, {
                sizeBytes: staged.size, sha256: staged.sha256, door: 'pull', from: { instanceId: member.instanceId, instanceLabel: member.label },
              });
            } catch (err) {
              // The bytes this call wrote at a path that held no file are removed (`removeUnrecordedBytes`, the one answer every door that
              // writes bytes gives: it keeps them when a live row names the path, or the lookup could not say), no base is written, and the
              // next cycle delivers the file again with its true deliverer (Q-254). Where a file stood they stay, whatever the rows say: they
              // replaced it, so they are the only version here, and the next cycle completes their record.
              if (!local) await removeUnrecordedBytes(spaceId, key, err);
              leg.refused('pull_failed');
              sayPullFailure(RECORD_STEP, spaceId, key, err);   // counted `record_failed` by the recorder
              continue;
            }
            pulledFiles++;
            reportSpaceRecovered(RECORD_STEP, spaceId, key);
            await seedManifestHash(spaceId, key, abs, staged.sha256, staged.size);
            await recordSyncBase(spaceId, key, member.instanceId, remote.sha256);
            if (action === 'replace') log.info(`FILE_REPLACED: '${peerText(key)}' changed only on peer '${peerText(member.label)}' since the last agreed version; took theirs.`);
            pulledPaths.push(key);
          } else if (toOriginal && await storedHashOf(spaceId, key, staged.size) === staged.sha256) {
            // What came to stand there meanwhile holds the same bytes (the member's own push of this version, or the same edit made here): both sides
            // hold one version, which is agreed and not a conflict. Nothing was stored, so it counts as no pulled file.
            await recordSyncBase(spaceId, key, member.instanceId, remote.sha256);
            pulledPaths.push(key);
          } else {
            // The version can lie here all the same: the member uploaded it itself while it was being fetched. Asked again for this key, by the bytes on the
            // disk, right before a copy is stored.
            const keptNow = await heldConflictCopies(spaceId, member.instanceId, offered.get(key) ?? [], copy => storedHashOf(spaceId, copy, staged.size));
            const keptMeanwhile = keptNow(key, staged.sha256);
            if (keptMeanwhile !== undefined) {
              await showListed(keptMeanwhile, staged.size);
              continue;
            }
            // File exists locally with a different hash (or came to exist while the body was being fetched) — keep local, save
            // incoming under a conflict-copy name so the user can decide which version to keep.
            // The peer's label reaches a filesystem path, so it is sanitised there — see
            // ./file-conflict.ts for why that is an allowlist rather than a strip-list.
            const conflictRelPath = conflictCopyPath(key, member.label, new Date());
            const absConflictPath = await resolveSafePathChecked(spaceId, conflictRelPath);
            await commitStaged(absConflictPath, staged);
            pulledFiles++;
            // The conflict record the UI surfaces, written by the one recorder the push door uses too (`file-agreement.ts`).
            // With the network of this cycle and the copy's own size and hash, so the record names where it came from and what it holds.
            await recordFileConflict(spaceId, key, conflictRelPath, { instanceId: member.instanceId, label: member.label },
              { networkId, size: staged.size, sha256: staged.sha256 });
            theirsIsSettled.add(versionOf(key, remote.sha256));
          }
        } finally {
          await staged.discard();   // every exit: shadowed, committed (nothing left), refused, failed
        }
      } catch (err) {
        leg.refused('pull_failed');
        // Once per window per path, counted every time (the shared reporter), not a line per entry per cycle.
        sayPullFailure(ENTRY_STEP, spaceId, key, err);
      } finally {
        room?.end();
      }
    }
    if (doPull) withoutRoom.ended('here', cameToAll, leg.hasEveryFile ? Date.parse(listAskedAt) : undefined);

    // Said ONCE per window for the peer's files left alone above, with the count (the shared reporter keeps one line per window).
    if (leftAlone > 0) reportSpaceFailure(UNLOOKED_HERE_STEP, spaceId, new Error(`a file of the peer lies at a path this instance cannot look at, first '${peerText(firstLeftAlone ?? '')}'`), { unit: member.label ?? member.instanceId, count: leftAlone, when: 'when the path can be looked at' });
    else reportSpaceRecovered(UNLOOKED_HERE_STEP, spaceId, member.label ?? member.instanceId);

    // ── 3. Push our files the peer does not have, or holds only in the version we last agreed on ─
    // decideFilePush (./file-conflict.ts): a peer copy changed since that agreement is left for the peer's own pull to
    // raise as a conflict; with no agreement recorded yet, the newer file wins, but only over a version this cycle's pull settled
    // (`theirsIsSettled`), so that every version lies somewhere before another one replaces it.
    if (doPush) {
    const peerManifestMap = new Map(manifest.map(e => [toDocId(e.path), e]));
    // Our records up to this position went to the peer over this network. It judges the content of a file by its record, so what it answers about a file
    // whose record lies above it says nothing about the next cycle.
    const recordsPushedTo = readMemberSpaceMark(networkId, member.instanceId, spaceId, 'lastPosPushed') ?? 0;
    let askedAgain = 0;
    let offeredAll = true;
    for (const [localPath, localEntry] of oursMap) {
      if (turn && !turn.mayContinue()) { offeredAll = false; break; }
      // Taken from this peer a moment ago: `localEntry` predates that write, so pushing it would undo it (Q-66).
      if (pulledPaths.includes(localPath) || isInstanceLocalFile(localPath)) continue;
      // A path the peer could not look at is not one it lacks: its upload door would refuse the push, and a list it cut may hide more of them, so
      // a path its manifest does not carry is not pushed either while the list is cut. A path it carries is judged as ever.
      if (peerUnreadable.paths.couldNotLook(localPath, peerUnreadable.truncated, peerManifestMap)) continue;
      if (unapplied.paths.has(localPath)) continue;   // the peer deleted it, and only this side still has it
      // Push only over a copy the peer has not changed since we last agreed; see decideFilePush.
      // An answer the peer has already given to exactly this offer needs no asking again: that it holds a tombstone that erased these bytes, that it
      // refused them, or that it kept the copy it lists (`sync/told-tombstoned.ts`).
      const listed = peerManifestMap.get(localPath);
      const offer = offerOf(localEntry.sha256, listed?.sha256);
      const pos = held.get(localPath)?.pos ?? 0;
      const recordIsThere = pos <= recordsPushedTo;
      const told = toldTombstoned(member.instanceId, spaceId, localPath, offer, pos);
      const refused = wasRefusedUpload(member.instanceId, spaceId, localPath, offer);
      if (decideFilePush(localEntry, listed, bases.get(localPath), told === 'yes' || refused) === 'skip') continue;
      // The next cycle asks for the version again, and ours goes out once it lies here. A cycle that only sends fetches nothing to wait for.
      if (doPull && listed && listed.sha256 !== localEntry.sha256 && bases.get(localPath) === undefined
        && !theirsIsSettled.has(versionOf(localPath, listed.sha256))) {
        countFileArrival('pull', 'not_fetched');
        continue;
      }
      if (!withoutRoom.offers(localEntry.size)) continue;
      if (told === 'was') {
        // A bounded number in one cycle; the others wait for the next one. What it told is dropped, whatever comes of this offer: a file that fails each time
        // must not keep the others from their turn.
        if (askedAgain >= ASKED_AGAIN_PER_CYCLE) { offeredAll = false; continue; }
        askedAgain++;
        dropToldTombstoned(member.instanceId, spaceId, localPath);
      }
      try {
        // The bytes are read where the manifest found them (the on-disk spelling), never at the NFC key the loop is keyed by.
        const absPath = (await heldFileAt(spaceId, localEntry.diskPath)).abs;
        // One request to the peer's upload door for THIS file. Whole-file body: BATCH_FETCH_TIMEOUT_MS is a control-plane budget
        // and would abort any upload slower than a minute. Same reasoning as the download above — see PEER_TRANSFER_TIMEOUT_MS.
        // What goes in it (one streamed body, or ranges under the peer's limit) is `pushStoredFile`'s to decide.
        const send: SendUpload = async ({ headers: extra, body }) => {
          // The URL names the network this push goes over, so a copy the peer keeps beside its own file names it (Q-84); the peer checks it against its own config.
          const pushResp = await peerSafeFetch(
            `${member.url}/api/files/${encodeURIComponent(fileSpaceId)}?path=${encodeURIComponent(localPath)}&networkId=${encodeURIComponent(networkId)}`,
            {
              method: 'POST',
              headers: { Authorization: headers['Authorization'], 'Content-Type': 'application/octet-stream', ...extra },
              body: body as unknown as BodyInit,
              duplex: 'half',
              signal: turnSignal(AbortSignal.timeout(PEER_TRANSFER_TIMEOUT_MS), turn),
            } as RequestInit,
          );
          if (!pushResp.ok) turn?.refusedBy(await transferRefusal(pushResp));
          // An answer nobody can read is handed on as an empty one, which `pushStoredFile` never takes for a delivery.
          const json = await boundedJson<Record<string, unknown>>(pushResp, 'sync peer').catch(() => ({}) as Record<string, unknown>);
          return { status: pushResp.status, json: json !== null && typeof json === 'object' ? json : {} };
        };
        // Plaintext on the wire, whatever this instance keeps at rest: the peer applies its own rules (F-43).
        const outcome = await pushStoredFile({
          peerId: member.instanceId, abs: absPath, size: localEntry.size, sha256: localEntry.sha256, send,
          onSent: sha256 => noteSent(member.instanceId, spaceId, localPath, sha256),
          inRanges: told === 'was' || !recordIsThere,
        });
        if (outcome.kind === 'tombstoned') {
          // `200 { tombstoned: true }`: the peer holds a tombstone for exactly these bytes and stored nothing. Not a failure
          // (an older sender would read one as such and upload again), and not a delivery either — remembered, so the
          // next cycle does not send the same bytes to be refused the same way (`sync/told-tombstoned.ts`). Not before the
          // peer had the record: with it, the answer can be another one.
          if (recordIsThere) noteToldTombstoned(member.instanceId, spaceId, localPath, offer, pos);
        } else if (outcome.kind === 'kept') {
          // The peer kept its own copy (ours is a conflict copy there, or it moved past the version we sent): no agreed hash, and the same
          // bytes are not offered again over the same copy. A peer that no longer has the file is offered them again.
          noteRefusedUpload(member.instanceId, spaceId, localPath, offer);
          log.info(`Push file '${peerText(localPath)}' to ${peerText(member.label)}: the peer kept its own copy`);
        } else if (outcome.kind === 'delivered') {
          pushedFiles++;
          await recordSyncBase(spaceId, localPath, member.instanceId, localEntry.sha256);
        } else if (outcome.kind === 'no-room') {
          withoutRoom.there(localEntry.size);
        } else {
          log.warn(`Push file '${peerText(localPath)}' to ${peerText(member.label)}: HTTP ${outcome.status}${outcome.error !== undefined ? `: ${peerText(outcome.error)}` : ''}`);
          // A refusal of the BYTES is remembered: the same bytes of the same path would be refused again, after the whole file had been sent.
          // A refusal of the PATH (the peer cannot look at it) is remembered for a while only: the peer's operator can mend its disk.
          if (outcome.kind === 'refused') noteRefusedUpload(member.instanceId, spaceId, localPath, offer, outcome.about);
        }
      } catch (err) {
        log.warn(`Push file '${peerText(localPath)}' to ${peerText(member.label)}: ${peerText(err)}`);
      }
    }
    withoutRoom.ended('there', offeredAll);
    } // end doPush
  } catch (err) {
    leg.refused('failed');
    if (isStoreSide(err)) return { ...soFar(), storeFailure: err };
    log.warn(`syncFiles for ${peerText(member.label)} space ${peerText(spaceId)}: ${peerText(err)}`);
  } finally {
    leg.end();
  }
  return soFar();
}

/**
 * Pull the peer's file tombstones, a page at a time, to the end, applying each page through the one apply
 * (`applyPeerFileTombstones`) with the page's `Delivery`: the peer pulled from is the authenticated source, and whether it is
 * this space's upstream is this instance's own knowledge (`sync/deletion-authority.ts`), never the peer's say-so.
 *
 * The first request carries the cursor of the start of time, or the place where the page bound stopped the last cycle:
 * a server with the paged mode answers 500 rows and a `nextCursor`,
 * which is echoed until it is `null`. An older server ignores `cursor`, answers one answer with no `nextCursor` and is read
 * once — and when that answer is as long as such a server ever answers, it may have been cut, which is said, because rows
 * past it are not reachable by an older server's own contract. The pull is still never filtered by `since` (see
 * `sync/file-tombstone-ack.ts`). A stop at the page bound of one cycle is said, and the rest is read next cycle.
 * A kept place that the member does not know any more (`400`) is given up, and the same cycle begins at the start.
 *
 * Answers what became of the exchange ({@link DeletionLeg}). It throws only what ends the cycle's files whoever the member is ({@link applyPage}).
 */
async function pullFileTombstones(
  member: NetworkMember, spaceId: string, remoteSpaceId: string, networkId: string, opts: () => RequestInit, unapplied: UnappliedDeletions, turn?: ExchangeTurn,
): Promise<DeletionLeg> {
  const peer = peerText(member.label);
  const delivery = deliveryOfMember(spaceId, member);
  const where = `sync pull file-tombstones from ${member.label}`;
  const outcome: TransferOutcome = { deliveredThrough: 0, truncated: false };
  const ends = { memberId: member.instanceId, spaceId, remoteSpaceId };
  let cursor = pullPlaces.from(ends);
  for (let pages = 1; ; pages++) {
    if (turn && !turn.mayContinue()) return 'ended';
    const init = opts();
    let answer: { tombstones: unknown[]; nextCursor?: unknown };
    try {
      const tsResp = await peerSafeFetch(
        `${member.url}/api/sync/file-tombstones?spaceId=${encodeURIComponent(remoteSpaceId)}&networkId=${encodeURIComponent(networkId)}&cursor=${cursor}`,
        { ...init, signal: turnSignal(init.signal, turn) },
      );
      if (!tsResp.ok) {
        const verdict = await transferRefusal(tsResp);
        const ended = await refusedLeg(verdict, tsResp);   // it reads the body, so before the body is given up
        await tsResp.body?.cancel().catch(() => {});
        // Only the first page can carry our own kept place; a cursor that the member just named is refused as any page is. The start is never given up.
        if (verdict === 'failed' && tsResp.status === UNKNOWN_CURSOR_STATUS && pages === 1 && cursor !== ISO_START_CURSOR) {
          pullPlaces.ended(ends);
          cursor = ISO_START_CURSOR;
          continue;
        }
        turn?.refusedBy(verdict);
        if (!endsTurn(verdict)) log.warn(`File tombstones from ${peer}: ${tsResp.status}`);
        return ended;
      }
      answer = carrying(await boundedJson<{ tombstones: unknown[]; nextCursor?: unknown } | null>(tsResp, 'sync peer'), 'tombstones');
    } catch (err) {
      log.warn(`File tombstone fetch from ${peer}: ${peerText(err)}`);
      return brokenLeg(turn);
    }
    const { tombstones: page, nextCursor } = answer;
    await applyPage(spaceId, page, part => applyPeerFileTombstones(spaceId, part, delivery, where), unapplied);
    const next = serverCursorOf(nextCursor);
    // The end, an answer without pages, or a member that names the place it was asked for: none of them is a place to go on from.
    if (next === undefined || next === null || next === cursor) pullPlaces.ended(ends);
    if (next === undefined) {
      if (page.length >= LEGACY_FILE_TOMBSTONE_LIMIT) {
        log.warn(`File tombstones from ${peer}: a full answer of ${page.length} with no nextCursor — an older server's answer may be truncated, `
          + 'and the deletions past it are not read until it is upgraded.');
      }
      return 'whole';   // also when it was cut: no later cycle reads the rest either
    }
    if (next === null) return 'whole';
    if (next === cursor) { log.warn(`File tombstones from ${peer}: the peer answered the cursor it was given; stopped.`); return 'whole'; }
    if (stopAtPageBound(outcome, (why) => log.warn(`File tombstones from ${peer} stopped: ${logSafe(why)}; the rest is read next cycle.`), pages, MAX_TRANSFER_PAGES)) {
      pullPlaces.stoppedAt(ends, next);
      return 'whole';
    }
    cursor = next;
  }
}
