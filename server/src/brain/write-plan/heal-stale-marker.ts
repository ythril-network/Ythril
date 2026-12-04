/**
 * What a write that lost on the functional guard asks of the store, and the ONE place a phantom guard is cleared (`Q-439`).
 *
 * ## What it prevents
 *
 * The guard is `_functionalGuard = functionalSubjectKey(from, label)`, and a unique partial index refuses a second edge
 * carrying the same one. Every writer that moves an edge's `from` or `label` drops or restamps it in the same write, so a stored
 * marker always names the edge it sits on. When one does not — a write path that missed it, a backup restored by an older
 * build, a hand edit — it is a PHANTOM: it holds a subject's slot for an edge that is not under that subject, and refuses
 * every legitimate write there, for ever, with a duplicate-key error nobody can explain. This is the one function that asks
 * which it is, so a door cannot treat a phantom as a lost race (answering a conflict for a write nothing contends with), nor
 * a lost race as a phantom (clearing the marker of the edge that rightly won).
 *
 * ## The question, answered from the holder
 *
 * A write whose insert was refused on the guard reads WHO holds it, by the marker, and the answer is one of three:
 *
 *  - `healed` — the holder is not under the subject its marker names. It was cleared (a compare-and-swap, so a holder that
 *    changed since the read is left alone), the heal is counted and said once through the housekeeping reporter, and the
 *    caller may retry at once: the retry is not charged to its attempts.
 *  - `held` — the holder IS under the subject. This write lost a race to a real edge; it is counted
 *    (`ythril_functional_race_lost_total`), and the caller re-plans against what now exists, which refuses it with the
 *    ordinary functional violation.
 *  - `none` — nobody holds the marker any more (a delete or a relabel in flight), the holder is the edge being written
 *    (an identical-triplet race, which converges), or the clear lost its swap. Nothing was healed and nothing was lost to a
 *    peer; the caller's own attempts decide.
 *
 * It never throws: it runs on the failure path of a write, where a second failure would replace the one being answered. A
 * store that does not answer is said through the same reporter, and the caller's next read raises it.
 *
 * The same three answers hold for the symmetric pair's guard (`_symmetricGuard`, `symmetricPairKey`): a phantom there (a kind correction an older
 * build did not restamp) refuses every later write of its pair. Each guard is judged and cleared alone (`guardFieldNamesItsEdge`): healing a
 * phantom functional guard leaves the same row's live symmetric guard on it.
 *
 * The holder is read with an EXPLICIT projection that names the guard: the marker is withheld from every answer
 * (`NEVER_RETURNED_FIELDS`), so a read that wanted it has to say so, and this is one of the two readers that do.
 */
import { col, asFilter } from '../../db/mongo.js';
import { spaceCollection } from '../../db/space-collection.js';
import { declareStep } from '../../util/housekeeping-signals.js';
import { reportSpaceFailure } from '../../util/space-failure.js';
import { functionalRaceLostTotal, inverseFunctionalRaceLostTotal } from '../../metrics/registry.js';
import { guardFieldNamesItsEdge, GUARD_FIELDS, WRITE_GUARDS, type GuardField, type GuardedRow, type RaceCounter } from '../guard-names-its-edge.js';
import type { EdgeGuards } from '../../sync/local-only-fields.js';

/** The counters a guard's row names (`WRITE_GUARDS[field].raceLost`). */
const RACE_LOST = { 'functional': functionalRaceLostTotal, 'inverse-functional': inverseFunctionalRaceLostTotal } as const satisfies Record<RaceCounter, unknown>;
import { clearStaleWriteGuard } from './commit.js';
import type { EdgeDoc } from '../../config/types.js';

/** The step a phantom guard is reported and counted under (`ythril_housekeeping_space_failures_total{step}`). */
const STEP = declareStep('Functional guard heal');

export type GuardVerdict = 'healed' | 'held' | 'none';

/**
 * Who holds `guard` (the value of `field`) in `spaceId`'s edges, and is it a phantom? `ownId` is the id of the edge being written, when the
 * caller has one: a holder with that id is the same edge, not a rival. Only the holder's `field` is judged and cleared: its other guard is its own.
 */
export async function healStaleMarker(spaceId: string, field: GuardField, guard: string, ownId?: string): Promise<GuardVerdict> {
  try {
    // The explicit projection names the guard: it is withheld from every answer, so a read that wants it says so.
    const holder = await col<EdgeDoc>(spaceCollection(spaceId, 'edges'))
      .findOne(asFilter<EdgeDoc>({ [field]: guard }), { projection: { _id: 1, from: 1, to: 1, label: 1, fromKind: 1, toKind: 1, [field]: 1 } }) as
        (Pick<EdgeDoc, '_id' | 'from' | 'to' | 'label' | 'fromKind' | 'toKind'> & GuardedRow) | null;
    if (!holder || holder._id === ownId) return 'none';
    if (guardFieldNamesItsEdge(field, holder)) {
      // The guard's own counter, when its row of the table counts lost races (the functional and the inverse-functional one).
      const counted = WRITE_GUARDS[field].raceLost;
      if (counted !== undefined) RACE_LOST[counted].labels({ space: spaceId }).inc();
      return 'held';
    }
    if (!(await clearStaleWriteGuard(spaceId, holder, field, guard))) return 'none';
    reportSpaceFailure(STEP, spaceId,
      new Error('an edge held a write guard that does not name the edge it is on; the guard was cleared'),
      { unit: holder._id, when: 'at once' });
    return 'healed';
  } catch (err) {
    reportSpaceFailure(STEP, spaceId, err, { when: 'next write' });
    return 'none';
  }
}

/**
 * {@link healStaleMarker} for every guard a write carries (`guards`: the functional one, the symmetric one): the store refuses a duplicate key without
 * saying which index refused, so each guard the write holds is asked. `healed` when any was a phantom and was cleared (the write may be tried again at
 * once), else `held` when any belongs to a live rival (the write lost a race), else `none`.
 */
export async function healStaleMarkers(spaceId: string, guards: EdgeGuards, ownId?: string): Promise<GuardVerdict> {
  const verdicts: GuardVerdict[] = [];
  for (const field of GUARD_FIELDS) {
    const guard = guards[field];
    if (guard !== undefined) verdicts.push(await healStaleMarker(spaceId, field, guard, ownId));
  }
  return verdicts.includes('healed') ? 'healed' : verdicts.includes('held') ? 'held' : 'none';
}
