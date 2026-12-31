/**
 * Take back the bytes a door wrote when the row that records them could not be written — the one answer to "the record failed
 * after the bytes landed, what is on disk now".
 *
 * ## What it prevents
 *
 * Every door that stores a file does it in two steps, bytes and then the row that names them. A failure between the two (a store
 * stall, a refused write) used to leave the bytes with NO row, and the doors answered it three ways: the manifest pull took the
 * bytes back (Q-254), the upload doors (a person's, a peer's, single and chunked) and `storeFile` (MCP `write_file`, the
 * conversation ingest) left them. Bytes with no row are offered by the next manifest, and a peer that fetches them records an
 * authorless seq-0 row, delivered by this instance, for a file nobody here authored. They are skipped as "already held" by the
 * next pull of the same hash, so nothing ever records them rightly. This is the pull's removal, written once, so a door that
 * writes bytes cannot leave out the half that undoes them.
 *
 * The upload doors and `storeFile` no longer reach it (bundle-380, Q-979): they stage the bytes outside the tree and rename them into place
 * only after the row write committed (`recordStoredFile`), so a failed record leaves nothing of theirs in the tree to take back. The manifest
 * pull, which commits its bytes before it records them, is the caller left.
 *
 * ## The rule
 *
 * Called by a door in the `catch` of its record step, for bytes that same call wrote. Bytes somebody else left with no row are not its
 * business: the pull keeps them and asks the peer whose file it is (`sync/record-of-a-held-file.ts`).
 *
 *  - the lookup ANSWERED, and no live row names the path: the bytes are removed (under the stored-bytes door's lock), their cached
 *    hash is forgotten, and the usage cache is invalidated so the next quota check does not charge for the freed disk.
 *  - the lookup answered, and a live row names the path (an OVERWRITE whose row write failed): the bytes are KEPT. Removing them
 *    would leave a row that names a file that is not there, and the next upload of the path rewrites the row; the failure is the
 *    door's to rethrow, which is what the caller does either way.
 *  - the lookup FAILED (the store is not answering): the bytes are KEPT. It cannot prove they are unrecorded, and removing the bytes
 *    of an overwrite whose row exists leaves a row naming absent bytes. Bytes with no row are the lesser harm of the two: a person's
 *    retry of the upload rewrites them, and the next pull whose peer offers the path records them with that peer's record. Said once per
 *    window through the shared reporter.
 *  - the failure that left the bytes unrecorded (`cause`) was ITSELF the store not answering: the bytes are KEPT, as above, and the
 *    store is not asked, and nothing is said here (the caller reports the failure it holds). The lookup would go to the store
 *    that just failed, and a read retries inside its bound until the bound ends, so the door's answer to a failure it already holds waited that bound out; under a fault that fails at once, the retries
 *    spun hot enough to exhaust the process (the store-failure gate's `write_file` door, bundle-48 Full run). The cause is a
 *    required argument so that a door cannot leave it out: one with no failure in hand passes `null`.
 *
 * The question itself, "does a record name these bytes", is {@link recordNaming}: the placing of a conflict's copy asks it too, before it
 * takes a new name off again (`PlacedStep.namedAfter`, `files/stored-bytes.ts`).
 *
 * It answers whether it took the bytes back.
 *
 * The path is resolved HERE (`peerFileKey`) from the caller's spelling, so a caller cannot hand over a key and an absolute path
 * that disagree. A soft-deleted row (`LIVE_FILE_ROW`) is not a record of these bytes.
 *
 * **It never throws.** It runs inside the `catch` of the failure being reported and must not replace it. A failure to look the row
 * up or to remove the bytes is said once per window through the shared reporter, with the path as its unit.
 */
import { deleteStoredIfPresent } from './stored-bytes.js';
import { forgetPathKeyedCache } from './path-keyed-cache.js';
import { getFileMeta, hasLiveFileRecordExactlyAt } from './file-meta.js';
import { peerFileKey } from './sandbox.js';
import { invalidateUsageCache } from '../quota/quota.js';
import { withinWriteBound } from '../db/write-bound.js';
import { storeIsNotAnswering } from '../db/store-condition.js';
import { reportSpaceFailure } from '../util/space-failure.js';
import { declareStep } from '../util/housekeeping-signals.js';

/** The name a failure to take the bytes back is reported under: once per space and path per window. */
const CLEANUP_STEP = declareStep('Unrecorded bytes cleanup');

function sayCleanupFailure(spaceId: string, key: string, err: unknown): void {
  reportSpaceFailure(CLEANUP_STEP, spaceId, err, { unit: key });
}

/**
 * Does a live record name the bytes at `key`, after the step that was to record them failed with `cause` (`null`: no failure in hand)?
 * `unknown` when the store does not say, and when `cause` is already the store not answering, which is then not asked. Never throws: a
 * lookup that fails is said once per window.
 *
 * With `sha256` only a record of these bytes counts: one that names others is another writer's, whose file is not in place yet.
 */
export async function recordNaming(spaceId: string, key: string, cause: unknown, sha256?: string): Promise<'nothing' | 'a-record' | 'unknown'> {
  // Not said here: the failure is the caller's, which rethrows or reports it, and a second line would log the store's text twice.
  if (cause != null && storeIsNotAnswering(cause)) return 'unknown';
  try {
    // A lookup that throws is NOT "no row".
    const named = await withinWriteBound(async () => (
      sha256 === undefined ? hasLiveFileRecordExactlyAt(spaceId, key) : (await getFileMeta(spaceId, key))?.sha256 === sha256));
    return named ? 'a-record' : 'nothing';
  } catch (err) {
    sayCleanupFailure(spaceId, key, err);
    return 'unknown';
  }
}

/**
 * Does the live record at `key` name the bytes `sha256`, which this write recorded a moment ago? Asked under the path lock, immediately
 * before the bytes are put in place (`recordStoredFile`, `files/store-file.ts`; `takeChosenVersion`, `files/chosen-version.ts`): two writers
 * of one path each place only while the record is THEIRS, so the disk ends with the bytes of the last record, whatever the interleaving.
 *
 * A lookup that fails answers `true`: this write's own record committed moments earlier, and a refusal here would leave it over the old bytes.
 */
export async function recordStillNames(spaceId: string, key: string, sha256: string): Promise<boolean> {
  let row;
  try {
    row = await withinWriteBound(() => getFileMeta(spaceId, key));
  } catch {
    return true;
  }
  return row?.sha256 === sha256;
}

/**
 * @param filePath the path as the door was given it (or the pull's key), resolved and symlink-checked here
 * @param cause the failure of the record step that left the bytes unrecorded, or `null` when there is none
 * @returns whether the bytes were taken back: `false` when a live row names the path, and `false` when the lookup (or the removal)
 *   failed, which is said, never thrown, and `false` when the store was not asked because `cause` is the store not answering
 */
export async function removeUnrecordedBytes(spaceId: string, filePath: string, cause: unknown): Promise<boolean> {
  let key = filePath;
  try {
    const resolved = await peerFileKey(spaceId, filePath);
    key = resolved.key;
    if (await recordNaming(spaceId, key, cause) !== 'nothing') return false;
    await deleteStoredIfPresent(resolved.abs);
  } catch (err) {
    sayCleanupFailure(spaceId, key, err);
    return false;
  }
  invalidateUsageCache();   // freed disk: the next quota check must not charge for it
  try {
    await withinWriteBound(() => forgetPathKeyedCache(spaceId, { ids: [key] }));
  } catch (err) {
    sayCleanupFailure(spaceId, key, err);   // a stale cache entry for a missing file is pruned by the next full manifest walk
  }
  return true;
}
