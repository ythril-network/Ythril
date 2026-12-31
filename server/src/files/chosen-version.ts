/**
 * The version of a member that a person chose in a conflict takes the file's place (`keep-incoming`), and its record goes with it.
 *
 * ## The rule
 *
 * The bytes are the member's and not this person's work, so they are recorded as every version that a member sends
 * (`recordArrivedBytes`): hash and size of what stands there now, no excerpt, vector or parts of the earlier bytes, a queued analysis of the
 * new ones, no new version of the record and no event. The description, the tags and the properties stay.
 *
 * ## The order
 *
 * The record first, the file second, as an upload does it (`recordStoredFile`, `files/store-file.ts`). The file is placed under its path
 * lock, and only while the record names the chosen bytes ({@link recordStillNames}). So an upload of the same file at the same moment ends
 * with one of the two versions under its own record: the upload's commit asks the same question under the same lock. When the upload's
 * record is the later one, nothing is placed and the choice is refused (`RecordWriteRaceLost`), with the copy and the conflict as they were.
 *
 * ## What is left when it stops between the two
 *
 * A record that names bytes which still lie in the copy. The same choice finishes it: the record is right already, and its analysis is
 * queued because none is under way. Every other choice keeps the file that stands there, so it asks {@link recordTheFileThatStays} first.
 * A placing that fails asks it at once, so a caller that is told "not done" leaves a record of the file as it is, and none where the file
 * had been deleted. A member that sends the version meanwhile is judged by the file, not by that record (`api/files-upload.ts`).
 */
import type { AuthorRef } from '../config/types.js';
import { recordArrivedBytes } from './bytes-arrived.js';
import { getFileMeta } from './file-meta.js';
import { storedAbsOf } from './held-spelling.js';
import { hashStoredFile, storedHashOf } from './manifest.js';
import { lstatIfPresent, withPathLock } from './stored-bytes.js';
import { recordStillNames } from './unrecorded-bytes.js';
import { removeFileHere } from './remove-file-here.js';
import { storeIsNotAnswering } from '../db/store-condition.js';
import { RecordWriteRaceLost } from '../util/errors.js';
import { declareStep } from '../util/housekeeping-signals.js';
import { reportSpaceFailure } from '../util/space-failure.js';

/** The name under which a record is reported that could not be brought back to the file that stands there. */
const STAYS_STEP = declareStep('File record after a refused placing');

/** The member's version that was chosen, and the file whose place it takes. */
export interface ChosenVersion {
  /** Where the member's version lies: the copy of the conflict. */
  copyAbs: string;
  /** The member the version came from: the author of a record that is new here. */
  from: AuthorRef;
  /** Moves the copy over the file under both path locks while `stillValid` says so; answers whether it did. The act's, which owns the replacing. */
  place: (stillValid: () => Promise<boolean>) => Promise<boolean>;
}

/**
 * Record the chosen version at `key` and put it in place.
 *
 * @throws RecordWriteRaceLost when another write of the file came later: nothing was placed
 * @throws what the record or the placing threw: nothing was placed, and the record names the file that stands there
 */
export async function takeChosenVersion(spaceId: string, key: string, { copyAbs, from, place }: ChosenVersion): Promise<void> {
  const { sha256, size } = await hashStoredFile(copyAbs);
  let placed = false;
  try {
    await recordArrivedBytes(spaceId, key, {
      sizeBytes: size, sha256, door: 'resolution', from,
      placeBytes: async () => (placed = await place(() => recordStillNames(spaceId, key, sha256))),
    });
  } catch (err) {
    // The failure is the caller's to answer and must not be replaced. A store that does not answer is not asked again: the next choice does it.
    if (!placed && !storeIsNotAnswering(err)) {
      await recordTheFileThatStays(spaceId, key, new Set([sha256])).catch((failed: unknown) => {
        reportSpaceFailure(STAYS_STEP, spaceId, failed, { unit: key });
      });
    }
    throw err;
  }
  if (!placed) throw new RecordWriteRaceLost(key, 1, 'was changed by another write while the chosen version was put in its place');
}

/** Does the record of the file at `key` name what stands there, or is there none? Then no choice stopped between the record and the file. */
export async function recordNamesItsFile(spaceId: string, key: string): Promise<boolean> {
  const row = await getFileMeta(spaceId, key);
  return row?.sha256 === undefined || await storedHashOf(spaceId, key, row.sizeBytes) === row.sha256;
}

/**
 * The file at `key` stays. Does its record name a version that was `chosen` for its place and never came there? Then record the file that
 * stands there, with a new analysis: the record of the chosen version took the marks of the earlier one with it.
 * Where no file stands there, one was deleted here before the choice: the record goes again, as the deletion left it.
 *
 * It touches nothing else. A record that names any other bytes belongs to a write of its own, whose file may not be in place yet.
 */
export async function recordTheFileThatStays(spaceId: string, key: string, chosen: ReadonlySet<string>): Promise<void> {
  const namesAChosenOne = async (): Promise<string | undefined> => {
    const named = (await getFileMeta(spaceId, key))?.sha256;
    return named !== undefined && chosen.has(named) ? named : undefined;
  };
  if (await namesAChosenOne() === undefined) return;
  // Under whichever spelling of its name it lies: a file that is looked for under one alone could stand there and count as deleted.
  const fileAbs = await storedAbsOf(spaceId, key);
  await withPathLock(fileAbs, async () => {
    const found = await lstatIfPresent(fileAbs);
    if (found !== null && !found.isFile()) return;
    const stands = found === null ? null : await hashStoredFile(fileAbs);
    // Asked again after the reading, which can be long: an upload may have written its own record meanwhile.
    const named = await namesAChosenOne();
    if (named === undefined || named === stands?.sha256) return;
    if (stands === null) { await removeFileHere(spaceId, key, { failure: 'throw', retireOnlyIf: { sha256: named } }); return; }
    await recordArrivedBytes(spaceId, key, { sizeBytes: stands.size, sha256: stands.sha256, door: 'resolution', repair: 'stale_row' });
  });
}
