/**
 * The index the functional guard collides on, declared ONCE, built through ONE function, and said out loud when it cannot be
 * (`Q-439`).
 *
 * ## What it prevents
 *
 * A strict space's functional label allows a subject one edge. Two writers that both count zero edges at `(from, label)` both
 * insert, and only a UNIQUE index can refuse the second: the guard is `_functionalGuard = functionalSubjectKey(from, label)`
 * on an edge inserted under such a label, and this is the index over it. The options are the guard itself — without `unique`
 * nothing collides, and without the partial filter every unmarked edge is one `null` key and the second of them collides — so
 * they live in the declaration next to the keys and no build site writes them by hand (`LINK_INDEXES` is built as
 * `createIndex(ix.keys, ix.unique ? { unique: true } : {})` at two sites: the keys shared, the options spelled twice).
 *
 * The per-space declaration (`spaces/space-indexes.ts`) holds it with these options and builds it through
 * {@link ensureEdgeGuardIndex}, so every builder of a space's indexes does: `initSpace` (an edges collection created now - the
 * build reads every edge, so it is not boot-safe), the background pass (a space whose collection existed before the index did)
 * and the online restore (which drops every collection and so every index, and then requires every unique index to stand).
 *
 * **A restored edge arrives without its marker, by design** (`Q-439`, `sync/arrivals.ts`: the marker is local state, never
 * restored). So after a restore the guard covers a subject once its edge is rewritten; until then a race under the label is
 * refused by the planner's write-time count, not by this index.
 *
 * ## A build that fails, and what the caller is told
 *
 * - **A duplicate marker** (the one failure a build over data can have): two edges holding one guard cannot be indexed, and the
 *   index that refuses the second is what is missing. A marker is a function of the edge carrying it, so the surplus ones are
 *   removable without losing anything: {@link thinGuards} clears every marker that does not name its own `(from, label)`, and
 *   of the markers that do, all but the lowest `_id` per subject. The thinned edges stay; they are unguarded, not deleted, and
 *   the planner's count still refuses a second edge under the label. The thinning is counted and said once through the
 *   housekeeping reporter, and the build is retried once in the same call.
 * - **Anything else** (a store that refused the command, one that stopped answering, an option conflict with an index already
 *   there): it propagates. It is not "a duplicate", and treating it as one would answer a failing build as a built index.
 *
 * It never swallows a failure itself: the declaration's policy for it (`report`) says it where a space initialises, the background
 * pass names it as one of its units, and a restore fails, naming it, and is tried again.
 */
import type { CreateIndexesOptions } from 'mongodb';
import { col, asFilter } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { isDuplicateKeyOnly } from '../db/write-errors.js';
import { declareStep } from '../util/housekeeping-signals.js';
import { reportSpaceFailure } from '../util/space-failure.js';
import { guardFieldNamesItsEdge, type GuardField, type GuardedRow } from '../brain/guard-names-its-edge.js';
import { FUNCTIONAL_GUARD, SYMMETRIC_GUARD } from '../sync/local-only-fields.js';
import { clearStaleWriteGuard } from '../brain/write-plan/commit.js';
import type { EdgeDoc } from '../config/types.js';

/**
 * The step a build that thinned surplus write guards is counted and said under (`ythril_housekeeping_space_failures_total{step}`).
 * A build that FAILED is said under the declaration's own step (`Space indexes`) or the background pass's.
 */
export const EDGE_INDEX_STEP = declareStep('Edge indexes');

/** An index of the edges collection: its keys and the options it is built with, both read by the one builder. */
interface EdgeIndexDeclaration {
  /** The guard field the index is over, which a thinning pass reads and clears. */
  readonly field: GuardField;
  readonly keys: Readonly<Record<string, 1>>;
  readonly options: CreateIndexesOptions;
}

/**
 * The write guard's index. `$type: 'string'` and not `$exists: true`: `$exists` indexes a stored `null`, and every edge whose
 * marker was cleared to `null` would then collide with the next.
 */
export const EDGE_GUARD_INDEXES: readonly EdgeIndexDeclaration[] = [
  { field: FUNCTIONAL_GUARD, keys: { _functionalGuard: 1 }, options: { unique: true, partialFilterExpression: { _functionalGuard: { $type: 'string' } } } },
  // The symmetric pair (pre-ship R1): the two directions of one symmetric relationship share one value, so a second concurrent insert is refused.
  // Thinned like the functional one: two inserts that raced before the index existed hold one value each, and no build could ever pass them.
  { field: SYMMETRIC_GUARD, keys: { _symmetricGuard: 1 }, options: { unique: true, partialFilterExpression: { _symmetricGuard: { $type: 'string' } } } },
];

/**
 * Clear the markers of one guard `field` a unique index could not be built over, and say how many were cleared.
 *
 * A marker is kept when it names its own edge (`guardFieldNamesItsEdge`: the `(from, label)` for the functional guard, the pair of ends and kinds for
 * the symmetric one) AND no edge of a lower `_id` holds it, so the keeper is the same on every run and on every instance. The read is a projected,
 * `_id`-ordered pass over the edges MARKED with that guard only, and each clear is a compare-and-swap (`clearStaleWriteGuard`): an edge relabelled,
 * deleted or already cleared since it was read is left alone. Each index is thinned by its own field: duplicates of one guard say nothing of the other.
 */
async function thinGuards(spaceId: string, field: GuardField): Promise<number> {
  const marked = col<EdgeDoc>(spaceCollection(spaceId, 'edges')).aggregate<Pick<EdgeDoc, '_id' | 'from' | 'to' | 'label' | 'fromKind' | 'toKind'> & GuardedRow>([
    { $match: asFilter<EdgeDoc>({ [field]: { $type: 'string' } }) },
    { $sort: { _id: 1 } },
    { $project: { _id: 1, from: 1, to: 1, label: 1, fromKind: 1, toKind: 1, [field]: 1 } },
  ], { allowDiskUse: true });
  const kept = new Set<string>();
  let cleared = 0;
  for await (const row of marked) {
    const guard = row[field];
    if (typeof guard !== 'string') continue;
    if (guardFieldNamesItsEdge(field, row) && !kept.has(guard)) { kept.add(guard); continue; }
    if (await clearStaleWriteGuard(spaceId, row, field, guard)) cleared++;
  }
  return cleared;
}

/**
 * Build the indexes of {@link EDGE_GUARD_INDEXES} on a space's edges: every one, or only the one over `only` (the per-space declaration builds
 * each guard index as a unit of its own, so a store that refuses one must not stop the other being built). Idempotent: an index already there
 * is a no-op.
 *
 * A build that fails on a duplicate marker thins the markers ({@link thinGuards}, counted and reported) and is tried once more;
 * a second refusal, and every other failure, propagates to the caller.
 */
export async function ensureEdgeGuardIndex(spaceId: string, only?: GuardField): Promise<void> {
  const edges = col(spaceCollection(spaceId, 'edges'));
  for (const ix of EDGE_GUARD_INDEXES) {
    if (only !== undefined && ix.field !== only) continue;
    try {
      await edges.createIndex(ix.keys, ix.options);
    } catch (err) {
      if (!isDuplicateKeyOnly(err)) throw err;
      const cleared = await thinGuards(spaceId, ix.field);
      if (cleared > 0) {
        reportSpaceFailure(EDGE_INDEX_STEP, spaceId,
          new Error('edges held write guards that duplicated another edge\'s or named another subject; the surplus guards were cleared so the index could be built'),
          { unit: 'guard index', count: cleared, when: 'at once' });
      }
      await edges.createIndex(ix.keys, ix.options);
    }
  }
}
