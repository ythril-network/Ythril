/**
 * Chunked upload support — Content-Range based.
 *
 * Chunks are stored under /data/.chunks/<spaceId>/<uploadId>/<start>-<length>.bin (a chunk from before F-43 is
 * <start>.bin and still reads — see `chunkSpan`)
 * The uploadId is derived from (spaceId, path, total) for idempotent resume.
 * When the final chunk arrives, all parts are assembled into the target file.
 */

import fs from 'fs/promises';
import { removeTree } from './remove-tree.js';
import path from 'path';
import { createHash } from 'crypto';
import { sha256OfStream } from '../util/sha256-tap.js';
import { getDataRoot } from '../config/loader.js';
import { mkdirPrivate } from '../util/fs-modes.js';
import { writeStored, readStored, statStored, stageStored, commitStaged, isMissingPath } from './stored-bytes.js';
import type { StagedFile } from './files.js';
import { eachSpace, eachUnitOfSpace } from '../util/housekeeping-walk.js';
import { declareStep } from '../util/housekeeping-signals.js';
import { reportSpaceFailure } from '../util/space-failure.js';
import { log, peerText } from '../util/log.js';
import { admitSpaceWrite, assertSpaceTakesWrites, isSpaceNotWritable } from '../spaces/space-write-gate.js';
import { toDocId } from '../util/paths.js';
import { withinFsBound } from '../util/time-bound.js';
import { invalidateUsageCache } from '../quota/quota.js';
import type { RoomHold } from '../quota/room-ledger.js';
import { holdRoom } from '../quota/space-room.js';
import { UploadRooms, type CompleteUpload, type StoredRange, type UploadToStage } from './upload-room.js';

/**
 * The staged ranges of an upload do not make a file: a gap, an overlap, or a range that holds another length than its name records.
 *
 * It is a statement about what is staged, never about the file: ranges of an earlier try that cut the file differently lie among the new ones. So it is no
 * `RequestRefusal`: a member that sends a file reads a `400` as a refusal of the bytes and does not offer them again (`sync/file-push.ts`). The door
 * answers `409` with this `code` and drops the ranges, and the file sent again from its first range is stored.
 */
export class UploadPartsDoNotFit extends Error {
  override readonly name = 'UploadPartsDoNotFit';
  readonly code = 'upload_parts_do_not_fit';
}

/** Deterministic upload ID from (spaceId, path, total). */
export function uploadId(spaceId: string, filePath: string, total: number): string {
  return createHash('sha256')
    .update(`${spaceId}\0${filePath}\0${total}`)
    .digest('hex')
    .slice(0, 32);
}

/**
 * The chunked uploads this process has open, by space and file key, with when a range last arrived (Q-337). The staged directory is named by a
 * hash of the path and the total, so the disk cannot say which path an upload is for; this can. The absent-bytes sweep holds a record whose
 * upload is still arriving (`chunkSessionOpenAt`). In memory only: a restart forgets the sessions until their next range, which only lets the
 * sweep's window (a day at the least) and the finish's own write decide, as for an upload that has not started.
 */
const openSessions = new Map<string, { at: number; id: string }>();
const sessionKey = (spaceId: string, filePath: string): string => `${spaceId}\0${toDocId(filePath)}`;
/** How long a staged upload with no new range still counts as open, and the age past which the stale-chunk cleanup removes it: one figure, so a session reads as open exactly until the cleanup may take it. */
export const STAGED_UPLOAD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** The age past which a staged upload with no new range gives way to a write its space has no room for ({@link dropIdleUploads}). */
export const IDLE_UPLOAD_MS = 60 * 60 * 1000;

/** Whether a chunked upload to `filePath` in `spaceId` has had a range within the last day and has not finished or been discarded. */
export function chunkSessionOpenAt(spaceId: string, filePath: string, nowMs: number = Date.now()): boolean {
  const session = openSessions.get(sessionKey(spaceId, filePath));
  return session !== undefined && nowMs - session.at < STAGED_UPLOAD_MAX_AGE_MS;
}

/** Chunk storage root: /data/.chunks */
function chunksRoot(): string {
  return path.join(getDataRoot(), '.chunks');
}

/** Where the staged uploads of a space stand: /data/.chunks/<spaceId> */
export function stagedUploadsRoot(spaceId: string): string {
  return path.join(chunksRoot(), spaceId);
}

/** Directory for a specific upload: /data/.chunks/<spaceId>/<uploadId>/ */
function uploadDir(spaceId: string, id: string): string {
  return path.join(stagedUploadsRoot(spaceId), id);
}

/** Parse Content-Range header. Returns null on invalid format. */
export function parseContentRange(
  header: string | undefined,
): { start: number; end: number; total: number } | null {
  if (!header) return null;
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(header);
  if (!m) return null;
  const start = parseInt(m[1], 10);
  const end = parseInt(m[2], 10);
  const total = parseInt(m[3], 10);
  if (start > end || end >= total) return null;
  return { start, end, total };
}

/**
 * Where a staged chunk sits in the upload and how many PLAINTEXT bytes it holds, read from its NAME.
 *
 * The length is in the name because with a master secret a chunk is ciphertext on disk, and its plaintext size would
 * otherwise cost a file open per chunk on every resume probe and every chunk stored — an upload of N chunks reading
 * N² headers (F-43). A legacy `<start>.bin` has no length in its name and is stat'ed through the file door instead,
 * which is the one place that knows how to size a stored file. `null` for anything that is not a chunk.
 */
async function chunkSpan(dir: string, name: string): Promise<{ start: number; size: number } | null> {
  const m = /^(\d+)(?:-(\d+))?\.bin$/.exec(name);
  if (!m) return null;
  const start = Number(m[1]);
  if (!Number.isSafeInteger(start)) return null;
  if (m[2] !== undefined) {
    const size = Number(m[2]);
    return Number.isSafeInteger(size) ? { start, size } : null;
  }
  return { start, size: (await statStored(path.join(dir, name))).size };
}

/** Sum of the plaintext bytes staged in an upload directory. A chunk removed mid-count is skipped. */
async function stagedBytes(dir: string): Promise<number> {
  let received = 0;
  for (const name of await fs.readdir(dir)) {
    try { received += (await chunkSpan(dir, name))?.size ?? 0; } catch { /* removed by a concurrent cleanup */ }
  }
  return received;
}

/** The uploads that go on: whose turn each is, and the room each is promised. */
const uploadRooms = new UploadRooms({
  hold: holdRoom,
  stagedBytes: ({ spaceId, id }) => orMissing(stagedBytes(uploadDir(spaceId, id)), 0),
  removeStaged: ({ spaceId, id }) => removeStagedFolder(uploadDir(spaceId, id)),
});

/** Remove the ranges of an upload that is not to be completed, so that the next list of the spaces does not count them. */
async function removeStagedFolder(dir: string): Promise<void> {
  await removeTree(dir);
  invalidateUsageCache();
}

/** What a door says of an upload beside its range. */
export interface StatedUpload {
  readonly version?: UploadToStage['version'];
  /** What the whole file brings; its bytes alone when the caller does not know more. */
  readonly growth?: UploadToStage['growth'];
  readonly hasLeft?: UploadToStage['hasLeft'];
}

/**
 * Stage one range of an upload of `total` bytes, once the space has room for all of it. A range that was sent before replaces what it staged then.
 * Requests for one upload run one after another, and the one that gets `complete` has the upload to itself until it ends its room
 * (`files/upload-room.ts`).
 *
 * @throws QuotaError when there is no room. What was staged of the upload goes too, since nothing can complete it.
 * @throws RecordWriteRaceLost when other requests worked on the upload for longer than this one waits.
 */
export async function storeChunk(
  spaceId: string, filePath: string, data: Buffer, start: number, total: number,
  { version, growth = () => ({ files: total }), hasLeft = () => false }: StatedUpload = {},
): Promise<StoredRange> {
  const id = uploadId(spaceId, filePath, total);
  return uploadRooms.storeRange({ id, spaceId, path: filePath, total, version, growth, hasLeft }, () => stageRange(spaceId, filePath, id, data, start));
}

async function stageRange(spaceId: string, filePath: string, id: string, data: Buffer, start: number): Promise<void> {
  // One counted write unit from its check (`admitSpaceWrite`): the staged bytes are space data a deletion removes with the tree, so an act
  // registered while a range is being staged waits for it instead of deleting under it.
  await admitSpaceWrite(spaceId, 'files', async () => {
    const dir = uploadDir(spaceId, id);
    // Staging holds the same bytes as the finished file, so it gets the same protection. A half-uploaded document
    // is not less confidential than a complete one.
    await mkdirPrivate(dir);

    // A re-sent chunk replaces the one at its offset. With the length in the name a resend of a DIFFERENT length would
    // otherwise sit beside the first rather than over it, so any other chunk at this start goes first.
    const name = `${start}-${data.length}.bin`;
    for (const other of await fs.readdir(dir)) {
      if (other !== name && (other === `${start}.bin` || other.startsWith(`${start}-`))) {
        await fs.rm(path.join(dir, other), { force: true });
      }
    }
    // Through the stored-bytes door, so a chunk is ciphertext at rest like the file it becomes (F-43).
    await writeStored(path.join(dir, name), data);
    openSessions.set(sessionKey(spaceId, filePath), { at: Date.now(), id });
  });
}

/**
 * Assemble all chunks into the target file.
 * Returns the sha256 of the assembled file.
 * Cleans up the chunk directory after assembly.
 *
 * Before writing anything, the chunks are verified to tile `[0, total)`
 * exactly — contiguous, no gaps, no overlaps, summing to `total`. Previously
 * only the aggregate byte count was checked (in storeChunk), so a set of
 * chunks with a gap and a compensating overlap could report "complete" and
 * assemble into silently corrupt content.
 *
 * The sha256 is taken by the stored-bytes door's tap (`util/sha256-tap.ts`) on the same bytes that are written, in order, so
 * it always matches the file on disk. With `expectedSha256` (the chunked door's `x-expected-sha256`, bound to the assembly) the tap
 * decides in its `flush`, BEFORE the temp file is renamed: an assembly that is not the bytes it was promised throws a
 * `StreamVerificationError` and stores nothing at the target. The staged chunks are left for the caller, who discards them.
 *
 * `room`: the upload's own, as in {@link stageAssembledChunks}.
 */
export async function assembleChunks(
  spaceId: string,
  filePath: string,
  total: number,
  targetPath: string,
  expectedSha256: string | undefined,
  room: RoomHold | undefined,
): Promise<string> {
  // The assembly writes the target INTO the space's tree, so it is a counted write unit from its own check like every other writer of it
  // (`admitSpaceWrite`): the staging's check was made a request earlier, and a deletion or wipe registered since then must meet this write
  // in its drain, not delete under it.
  return admitSpaceWrite(spaceId, 'files', async () => {
    const staged = await stageAssembledChunks(spaceId, filePath, total, targetPath, expectedSha256, room);
    try {
      await commitStaged(targetPath, staged.file);
      return staged.file.sha256;
    } finally {
      await staged.file.discard();
    }
  });
}

/**
 * Assemble all chunks into a STAGED file outside the tree, for a door that records the file before its bytes reach the tree (`recordStoredFile`,
 * `files/store-file.ts`, bundle-380, Q-979). The chunks are verified to tile `[0, total)` and, with `expectedSha256`, the assembly is checked in
 * the tap's `flush` before anything is staged (a `StreamVerificationError`, the staged ranges left for the caller to discard), exactly as
 * {@link assembleChunks} does; then the staged ranges are removed, so a retry starts from range 0.
 *
 * It holds no lock and admits no write: nothing in the tree is written here. The holder commits the staged file or discards it.
 *
 * `room`: the upload's own, and never left out by a door. The bytes of the ranges are promised in it again before those go, because the file is in no measured
 * place until it is committed.
 */
export async function stageAssembledChunks(
  spaceId: string,
  filePath: string,
  total: number,
  targetPath: string,
  expectedSha256: string | undefined,
  room: RoomHold | undefined,
): Promise<StagedFile> {
  const dir = uploadDir(spaceId, uploadId(spaceId, filePath, total));
  const sized = await tiledChunks(dir, filePath, total);

  // Assemble sequentially: read each chunk, then stream it into the staged file through the tap. One chunk is
  // held in memory at a time (chunk size is bounded by the upload body limit), and the file streams through
  // the stored-bytes door, so a file of any size is encrypted at rest without ever being held whole (F-43).
  const file = await stageStored(targetPath, verifiedChunks(dir, filePath, sized), { expect: { sha256: expectedSha256, size: total } });

  // Clean up chunk directory. One that cannot be removed refuses the upload: a success would leave chunks behind that the next upload of the same
  // path and length meets, and without a promised hash nothing would tell the two apart.
  room?.comesAgain({ files: total });
  try {
    await removeTree(dir);
  } catch (err) {
    await file.discard();
    throw err;
  }
  openSessions.delete(sessionKey(spaceId, filePath));

  return { abs: targetPath, file };
}

/**
 * The staged chunks of an upload in offset order, verified to tile `[0, total)` exactly — contiguous, no gaps, no overlaps,
 * summing to `total` — before anything is written or hashed. The ONE list-and-tile step: assembly and the hash pass
 * ({@link hashStagedChunks}) both start here, so what one reads the other reads, and a set of chunks that does not tile is refused
 * the same way ({@link UploadPartsDoNotFit}) by either.
 */
async function tiledChunks(dir: string, filePath: string, total: number): Promise<{ name: string; size: number }[]> {
  // List and sort chunk files by their start offset.
  const chunkFiles: { name: string; start: number; size: number }[] = [];
  for (const name of await fs.readdir(dir)) {
    const span = await chunkSpan(dir, name);
    if (span) chunkFiles.push({ name, ...span });
  }
  chunkFiles.sort((a, b) => a.start - b.start);

  let expected = 0;
  const sized: { name: string; size: number }[] = [];
  for (const cf of chunkFiles) {
    if (cf.start !== expected) {
      throw new UploadPartsDoNotFit(
        `Chunk coverage error for '${filePath}': expected a chunk at offset ${expected}, ` +
        `found one at ${cf.start} (gap or overlap).`,
      );
    }
    sized.push({ name: cf.name, size: cf.size });
    expected += cf.size;
  }
  if (expected !== total) {
    throw new UploadPartsDoNotFit(
      `Chunk coverage error for '${filePath}': assembled size ${expected} does not match ` +
      `the declared total ${total}.`,
    );
  }
  return sized;
}

/** The PLAINTEXT of each staged chunk in order, one in memory at a time, each checked against the length its name records. */
async function* verifiedChunks(dir: string, filePath: string, sized: readonly { name: string; size: number }[]): AsyncGenerator<Buffer> {
  for (const cf of sized) {
    const buf = await readStored(path.join(dir, cf.name));
    // The name promised this many bytes; a chunk that decodes to a different length would tile wrongly and
    // assemble a corrupt file whose hash is nonetheless "correct".
    if (buf.length !== cf.size) {
      throw new UploadPartsDoNotFit(`Chunk ${cf.name} of '${filePath}' holds ${buf.length} bytes, not the ${cf.size} its name records.`);
    }
    yield buf;
  }
}

/**
 * The sha256 of what {@link assembleChunks} WOULD write, computed from the staged chunks in one streaming pass and writing
 * nothing — so a door can judge a peer's upload (is this content a delete erased?) BEFORE the target is touched. Assembled first and
 * judged after, the upload overwrote a live file and the answer then deleted it (Q-348). The same tiling and per-chunk checks as
 * assembly, so it refuses what assembly would ({@link UploadPartsDoNotFit}).
 */
export async function hashStagedChunks(spaceId: string, filePath: string, total: number): Promise<string> {
  const dir = uploadDir(spaceId, uploadId(spaceId, filePath, total));
  return (await sha256OfStream(verifiedChunks(dir, filePath, await tiledChunks(dir, filePath, total)))).sha256;
}

/**
 * Drop the staged chunks of an upload that is not to be assembled. `held`: what the caller got with the last chunk. Without it the chunks stay while another
 * request works on the upload, which decides about them. The door's answer is decided by then, so this never throws: a directory that cannot be removed is
 * said as the clean-up says one ({@link CLEANUP_STEP}), which takes it once it is a day old.
 */
export async function discardStagedChunks(spaceId: string, filePath: string, total: number, held?: CompleteUpload): Promise<void> {
  const id = uploadId(spaceId, filePath, total);
  try {
    if (held) await held.discard();
    else if (!await uploadRooms.discard({ id, spaceId })) return;
    openSessions.delete(sessionKey(spaceId, filePath));
  } catch (err) {
    reportSpaceFailure(CLEANUP_STEP, spaceId, err, { unit: id, when: 'once it is a day old' });
  }
}

/** Get total received bytes for an upload. Returns 0 if upload doesn't exist. */
export async function getUploadReceived(
  spaceId: string,
  filePath: string,
  total: number,
): Promise<number> {
  const id = uploadId(spaceId, filePath, total);
  const dir = uploadDir(spaceId, id);

  try {
    return await stagedBytes(dir);
  } catch {
    return 0;
  }
}

/** The name a failure of the stale-chunk cleanup is reported, counted and walked under. */
const CLEANUP_STEP = declareStep('Stale chunk cleanup');

/** A directory that is not there is an answer; any other failure to look at it is the caller's to be told. */
const orMissing = async <T>(read: Promise<T>, whenMissing: T): Promise<T> => {
  try { return await read; } catch (err) {
    if (isMissingPath(err)) return whenMissing;
    throw err;
  }
};

/** What a failure is said of that concerns no single space. */
const EVERY_SPACE = 'every space';

/** The longest wait for one look at staged uploads: past it the look has failed, and what waited for it goes on. */
const STAGED_LOOK_MS = 10_000;
/** The same for the removal of one upload, which may be many files. */
const STAGED_REMOVAL_MS = 120_000;

/** The names in a folder of staged uploads: none where there is no folder. */
const stagedNames = (dir: string, of: string): Promise<string[]> => (
  withinFsBound(() => orMissing(fs.readdir(dir), [] as string[]), STAGED_LOOK_MS, `the listing of the staged uploads of ${of}`));

/** Since when a folder of staged uploads is as it is; null where there is none. */
async function stagedFolderSince(dir: string, of: string): Promise<number | null> {
  const stat = await withinFsBound(() => orMissing(fs.stat(dir), null), STAGED_LOOK_MS, `a look at a staged upload of ${of}`);
  return stat?.isDirectory() ? stat.mtimeMs : null;
}

/**
 * Remove the staged uploads of ONE space that have had no new range for `maxAgeMs`, and its folder once it is empty; answers their ids. An upload that
 * cannot be looked at or removed is reported by its id, and the others still go. Whoever sends a range of a removed upload later begins again from its
 * first byte, so one that a request works on now is left alone, however old its last range is.
 */
async function removeUploadsOlderThan(spaceId: string, maxAgeMs: number): Promise<string[]> {
  // A deletion or a wipe that stands for the space clears them itself. No act stands for a space that is no longer configured.
  try { assertSpaceTakesWrites(spaceId, 'files'); } catch (err) { if (!isSpaceNotWritable(err)) throw err; if (err.code) return []; }
  const spaceDir = stagedUploadsRoot(spaceId);
  const uploads = await stagedNames(spaceDir, spaceId);
  const now = Date.now();
  const removed: string[] = [];
  await eachUnitOfSpace(spaceId, CLEANUP_STEP, uploads, id => uploadRooms.whenIdle({ id, spaceId }, async () => {
    const uploadPath = path.join(spaceDir, id);
    const since = await stagedFolderSince(uploadPath, spaceId);
    if (since === null || now - since <= maxAgeMs) return false;   // null: gone since the listing, and `giveBackRoomOfGone` sees to its room
    await withinFsBound(() => removeStagedFolder(uploadPath), STAGED_REMOVAL_MS, `the removal of a staged upload of ${spaceId}`);
    removed.push(id);
    for (const [key, session] of openSessions) if (session.id === id) openSessions.delete(key);
    return true;
  }));

  // One that gained an upload since the listing is not empty, and one already gone is done.
  if ((await stagedNames(spaceDir, spaceId)).length === 0) {
    await withinFsBound(() => fs.rmdir(spaceDir), STAGED_LOOK_MS, `the removal of the empty upload folder of ${spaceId}`).catch((err: unknown) => {
      if (!isMissingPath(err) && (err as NodeJS.ErrnoException | null)?.code !== 'ENOTEMPTY') throw err;
    });
  }
  return removed;
}

/** Give back the room of each upload of the space whose ranges are gone, whoever removed them: a wipe knows nothing of uploads. True when there was one. */
async function giveBackRoomOfGone(spaceId: string): Promise<boolean> {
  let gaveBack = false;
  for (const upload of uploadRooms.promised()) {
    if (upload.spaceId !== spaceId) continue;
    const isGone = await uploadRooms.whenIdle(upload, async () => await stagedFolderSince(uploadDir(spaceId, upload.id), spaceId) === null);
    gaveBack = gaveBack || isGone;
  }
  return gaveBack;
}

/** The spaces with a folder of staged uploads, and those room is still promised in: a space that was removed or renamed has no folder here any more. */
async function spacesWithUploads(): Promise<string[]> {
  const folders = await stagedNames(chunksRoot(), EVERY_SPACE);
  return [...new Set([...folders, ...uploadRooms.promised().map(upload => upload.spaceId)])];
}

/**
 * Make room for a write that has none: remove the staged uploads that nobody has continued for {@link IDLE_UPLOAD_MS}, and name each in the log. Those of
 * the space whose limit has no room or, for a limit of the instance (`null`), of every space.
 *
 * They would go after a day in any case (`cleanupStaleChunks`); until then their bytes count, and the room for the rest of them is promised. True when
 * one went, or when room was still promised to one that a wipe had removed. It never throws: the write that asks has no room, and that is its
 * answer, whatever kept this from looking.
 */
export async function dropIdleUploads(of: string | null): Promise<boolean> {
  if (of !== null) return dropIdleUploadsOf(of);
  const spaceIds = await spacesWithUploads().catch((err: unknown) => { reportSpaceFailure(CLEANUP_STEP, EVERY_SPACE, err); return []; });
  let freed = false;
  for (const spaceId of spaceIds) if (await dropIdleUploadsOf(spaceId)) freed = true;
  return freed;
}

/** The cleanings that run, by space. Who needs room meanwhile waits for one and gets its answer: a second would find the uploads in hand, and nothing to free. */
const cleanings = new Map<string, Promise<boolean>>();

function dropIdleUploadsOf(spaceId: string): Promise<boolean> {
  let cleaning = cleanings.get(spaceId);
  if (!cleaning) {
    cleaning = cleanIdleUploads(spaceId).finally(() => { cleanings.delete(spaceId); });
    cleanings.set(spaceId, cleaning);
  }
  return cleaning;
}

async function cleanIdleUploads(spaceId: string): Promise<boolean> {
  try {
    const removed = await removeUploadsOlderThan(spaceId, IDLE_UPLOAD_MS);
    for (const id of removed) {
      log.info(`Removed the staged upload ${peerText(id)} of space ${peerText(spaceId)}: no part of it came for an hour, and there was no room for a write`);
    }
    const gaveBack = await giveBackRoomOfGone(spaceId);
    return removed.length > 0 || gaveBack;
  } catch (err) {
    reportSpaceFailure(CLEANUP_STEP, spaceId, err);
    return false;
  }
}

/**
 * Clean up stale chunk directories older than maxAge (ms).
 * Intended to run on startup + periodic (hourly, `intervalJob` in `index.ts`).
 *
 * ## One bad directory is that directory's (`Q-274`)
 *
 * Every space DIRECTORY under `.chunks` is walked through `eachSpace` (`util/housekeeping-walk.ts`), and every upload
 * directory inside it is a unit of its space (`eachUnitOfSpace`). A space whose listing fails is reported once, by name,
 * and the next is still cleaned; an upload that cannot be examined or removed is reported by its id, retried next
 * cycle, and the others of its space still go. This used to be one `try` whose `catch {}` read every failure as
 * "the `.chunks` directory may not exist yet", so the first failure ended the pass in silence for everything after
 * it, every hour.
 *
 * "Not there" is `isMissingPath` and nothing else: a missing `.chunks` root is a clean pass, an upload that vanished
 * between the listing and the `stat` is already cleaned, and a root that fails to list for any other reason THROWS
 * to the caller (the boot call and the interval job both say it) rather than answering "nothing to clean".
 *
 * **A hung network mount.** The walk's own bound is for database operations and ends no look at the file system, so each look and each removal here has
 * its own (`withinFsBound`). What it ends is reported as any other failure, and the pass goes on.
 */
export async function cleanupStaleChunks(maxAgeMs = STAGED_UPLOAD_MAX_AGE_MS): Promise<number> {
  let cleaned = 0;

  await eachSpace(CLEANUP_STEP, await spacesWithUploads(), async (spaceId) => {
    // A space no longer configured is exactly what this sweep is for.
    const isThere = await stagedFolderSince(stagedUploadsRoot(spaceId), spaceId) !== null;
    if (isThere) cleaned += (await removeUploadsOlderThan(spaceId, maxAgeMs)).length;
    await giveBackRoomOfGone(spaceId);
  });

  if (cleaned > 0) {
    log.info(`Cleaned up ${cleaned} stale chunk upload(s)`);
  }

  return cleaned;
}
