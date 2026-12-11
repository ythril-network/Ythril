/**
 * What a resolution does with the copies a conflict row holds besides its newest, and how it closes the row (bundle-423, Q-83).
 *
 * One row of the queue stands for every copy one peer sent of one file (`recordFileConflict`, `sync/file-agreement.ts`). A resolution reads
 * the row, acts on its newest copy (`executeResolve`, `review/conflict-acts.ts`), and hands each older copy to {@link handleOlderCopies}.
 * It then closes the row through {@link closeHandledCopies}, and only that way.
 *
 * ## What it prevents
 *
 * A copy can arrive while a resolution runs: the writer makes it the row's newest and pushes the one the resolution read into the older
 * copies. A resolution that ended with `deleteOne({ _id })` closed that copy unseen, and its bytes stayed on disk named by nothing. So the
 * row is deleted only where it is still what the resolution read (its newest path and its count of older copies). Otherwise only the copies
 * the resolution handled leave the row, and whatever arrived stays open for the next look.
 *
 * An older copy that cannot be handled (a delete the store refused) stays in the row, and the answer names it. A copy whose DELETE failed
 * is marked delete-only (`deleteOnlyPaths`), so a retry with another action never places a copy the user already chose to drop.
 */
import type { ConflictDoc } from '../config/types.js';
import type { ConflictCopy } from '../config/types-conflicts.js';
import { col, asFilter } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { MAX_OLDER_COPIES } from '../sync/file-agreement.js';

/** An older copy a resolution could not handle: its path, what went wrong, and whether what failed was its deletion. */
export interface OlderCopyFailure { path: string; err: unknown; deleting: boolean }

/** What became of the older copies: the paths handled, and the ones that failed. */
export interface OlderCopiesOutcome { handled: string[]; failed: OlderCopyFailure[] }

/**
 * Handle each older copy on its own: `deleteCopy` for a copy marked delete-only and for an action that drops the copies, else `keepCopy`
 * (which keeps it in place, or places it elsewhere). One copy's failure never stops the next: it is recorded and the loop goes on.
 */
export async function handleOlderCopies(
  older: readonly ConflictCopy[], deleteOnly: ReadonlySet<string>, drops: boolean,
  acts: { deleteCopy: (copy: ConflictCopy) => Promise<void>; keepCopy: (copy: ConflictCopy) => Promise<void> },
): Promise<OlderCopiesOutcome> {
  const outcome: OlderCopiesOutcome = { handled: [], failed: [] };
  for (const copy of older) {
    const deleting = drops || deleteOnly.has(copy.path);
    try {
      await (deleting ? acts.deleteCopy(copy) : acts.keepCopy(copy));
      outcome.handled.push(copy.path);
    } catch (err) {
      outcome.failed.push({ path: copy.path, err, deleting });
    }
  }
  return outcome;
}

/** The copies a stored row names, newest first, as one array inside a pipeline: its newest (when it has one) and its older copies. */
const ALL_COPIES = {
  $concatArrays: [
    { $cond: [{ $ifNull: ['$conflictPath', false] }, [{ path: '$conflictPath', detectedAt: '$detectedAt', size: '$size', sha256: '$sha256' }], []] },
    { $ifNull: ['$olderCopies', []] },
  ],
};

/**
 * Close what a resolution of the row `read` handled. With nothing failed, the row is deleted where it is still what was read; otherwise
 * (or on a miss) the handled copies leave it, the newest left becomes its newest, `failedDeletes` join its delete-only paths, and a row left
 * with no copy is deleted. Each write is one atomic step, so a copy a writer adds between them is never lost.
 */
export async function closeHandledCopies(
  spaceId: string, read: ConflictDoc, handled: readonly string[], failedDeletes: readonly string[], anyFailed: boolean,
): Promise<void> {
  const coll = col<ConflictDoc>(spaceCollection(spaceId, 'conflicts'));
  if (!anyFailed) {
    const asRead = await coll.deleteOne(asFilter<ConflictDoc>({ _id: read._id, conflictPath: read.conflictPath,
      $expr: { $eq: [{ $size: { $ifNull: ['$olderCopies', []] } }, (read.olderCopies ?? []).length] } }));
    if (asRead.deletedCount === 1) return;
  }
  const pipeline: Record<string, unknown>[] = [
    { $set: { _left: { $filter: { input: ALL_COPIES, cond: { $not: [{ $in: ['$$this.path', { $literal: [...handled] }] }] } } } } },
    { $set: { _top: { $arrayElemAt: ['$_left', 0] } } },
    { $set: {
      conflictPath: { $ifNull: ['$_top.path', null] },
      detectedAt: { $ifNull: ['$_top.detectedAt', '$detectedAt'] },
      size: { $ifNull: ['$_top.size', '$$REMOVE'] },
      sha256: { $ifNull: ['$_top.sha256', '$$REMOVE'] },
      olderCopies: { $slice: ['$_left', 1, MAX_OLDER_COPIES] },
      deleteOnlyPaths: { $setIntersection: [{ $setUnion: [{ $ifNull: ['$deleteOnlyPaths', []] }, { $literal: [...failedDeletes] }] }, '$_left.path'] },
    } },
    { $unset: ['_left', '_top'] },
  ];
  await coll.updateOne(asFilter<ConflictDoc>({ _id: read._id }), pipeline);
  // A row whose every copy was handled names none now; one a writer added a copy to since names it, and stays.
  await coll.deleteOne(asFilter<ConflictDoc>({ _id: read._id, conflictPath: null }));
}
