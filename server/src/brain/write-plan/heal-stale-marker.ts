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
 *  - `held` — the holder IS under the subject. This write lost a race to a real edge (counted in `ythril_functional_race_lost_total` when the
 *    write is finally refused, below), and the caller re-plans against what now exists, which refuses it with the ordinary functional violation.
 *  - `none` — nobody holds the marker any more (a delete or a relabel in flight), the holder is the edge being written
 *    (an identical-triplet race, which converges), or the clear lost its swap. Nothing was healed and nothing was lost to a
 *    peer; the caller's own attempts decide.
 *
 * It never throws: it runs on the failure path of a write, where a second failure would replace the one being answered. A
 * store that does not answer is said through the same reporter, and the caller's next read raises it.
 *
 * The same three answers hold for every other guard of the table (`WRITE_GUARDS`): a phantom symmetric pair's guard (a kind correction an older
 * build did not restamp) refuses every later write of its pair. Each guard is judged and cleared alone (`guardFieldNamesItsEdge`): healing a
 * phantom functional guard leaves the same row's live symmetric guard on it.
 *
 * ## A guard that holds several keys (Q-1067)
 *
 * The both-ends guard holds an array of keys, and the index refuses a second row sharing ANY one of them, so the holder is asked per KEY of the
 * write's value (`guardKeys`): each key may be held by a different row, a live rival or a phantom. A phantom is cleared by the EXACT value read from
 * its holder, never by the key it was found through: the swap's filter matches a stored array by element, so a holder restamped to a live array
 * sharing that key between the read and the swap would lose its live guard.
 *
 * ## The lost race: judged at the heal, counted once, only when the write is finally refused
 *
 * ONE rule for every door (the create path, `planAndCommit`, and the relabel, `writeRelabel`):
 *
 *  - the heal JUDGES ({@link judgeStaleMarkers}): which counters a rival's win would be counted in, each once for the whole write, never once per
 *    guard (a write refused on the functional and the both-ends guard together lost ONE race);
 *  - the door COUNTS ({@link countLostRaces}) only when the write is finally refused: its re-plan or re-classify refuses it, or its attempts run
 *    out; once per refused write, however many times it lost on the way. A write that lands is never counted, whatever the first verdict was (the
 *    rival may be gone by the re-plan, or the rule may already have been broken by the edge before the write).
 *
 * A holder that is the SAME relationship as the write is no rival: the write converges on the re-plan, and nothing is judged lost to it. Two
 * rows are one relationship only when a guard that is a function of both ends AND their kinds (`subjectFields`: the symmetric pair's) holds the
 * write's own value; the both-ends guard does not decide it, for it keys no kind, and a rival that differs in an end kind is another relationship.
 *
 * The holder is read with an EXPLICIT projection that names the guards: the marker is withheld from every answer
 * (`NEVER_RETURNED_FIELDS`), so a read that wanted it has to say so, and this is one of the two readers that do.
 */
import { col, asFilter } from '../../db/mongo.js';
import { spaceCollection } from '../../db/space-collection.js';
import { declareStep } from '../../util/housekeeping-signals.js';
import { reportSpaceFailure } from '../../util/space-failure.js';
import { functionalRaceLostTotal, inverseFunctionalRaceLostTotal } from '../../metrics/registry.js';
import {
  guardFieldNamesItsEdge, guardKeys, sameGuard, GUARD_FIELDS, GUARDED_ROW_PROJECTION, WRITE_GUARDS, type GuardField, type GuardedRow, type RaceCounter,
} from '../guard-names-its-edge.js';
import type { EdgeGuards, GuardValue } from '../../sync/local-only-fields.js';

/** The counters a guard's row names (`WRITE_GUARDS[field].raceLost`). */
const RACE_LOST = { 'functional': functionalRaceLostTotal, 'inverse-functional': inverseFunctionalRaceLostTotal } as const satisfies Record<RaceCounter, unknown>;
import { clearStaleWriteGuard } from './commit.js';
import type { EdgeDoc } from '../../config/types.js';

/** The step a phantom guard is reported and counted under (`ythril_housekeeping_space_failures_total{step}`). */
const STEP = declareStep('Functional guard heal');

export type GuardVerdict = 'healed' | 'held' | 'none';

/** A stored edge that holds a guard key, as the heal reads it: its identity and every guard it carries. */
export type GuardHolder = Pick<EdgeDoc, '_id' | 'from' | 'to' | 'label' | 'fromKind' | 'toKind'> & GuardedRow;

/** What {@link healStaleMarker} found: its verdict, and for `held` the live rival that holds the guard. */
export interface GuardAnswer { readonly verdict: GuardVerdict; readonly holder?: GuardHolder }

/**
 * The holder's projection: the one a guard is judged on (`GUARDED_ROW_PROJECTION`): its identity, EVERY guard (the heal judges the one it was found
 * by, and the count asks the rest) and every field a guard keys on, the period included. A holder read without its start or end is judged against
 * another key than the one it holds (Q-879, R1).
 */
const HOLDER_PROJECTION = GUARDED_ROW_PROJECTION;

/**
 * Who holds `guard` (the value of `field`: one key, or several) in `spaceId`'s edges, and is it a phantom? Asked per KEY the value holds
 * (`guardKeys`): `healed` when a phantom holding any key was cleared, else `held` (with the holder) when a live rival holds one, else `none`.
 * `ownId` is the id of the edge being written, when the caller has one: a holder with that id is the same edge, not a rival. Only the holder's
 * `field` is judged and cleared: its other guards are its own. Counts nothing: {@link healStaleMarkers} counts once per write. Never throws.
 */
export async function healStaleMarker(spaceId: string, field: GuardField, guard: GuardValue, ownId?: string): Promise<GuardAnswer> {
  try {
    let healed = false;
    let rival: GuardHolder | undefined;
    for (const key of guardKeys(guard)) {
      // The explicit projection names the guards: they are withheld from every answer, so a read that wants them says so. A key matches a
      // stored string equal to it and a stored array holding it.
      const holder = await col<EdgeDoc>(spaceCollection(spaceId, 'edges'))
        .findOne(asFilter<EdgeDoc>({ [field]: key }), { projection: HOLDER_PROJECTION }) as GuardHolder | null;
      if (!holder || holder._id === ownId) continue;
      if (guardFieldNamesItsEdge(field, holder)) { rival ??= holder; continue; }
      // By the EXACT value read (`holder[field]`), never the key it was found through: the swap's filter matches a stored array by element, so a
      // holder restamped meanwhile to a live array sharing that key would be matched, and its live guard unset.
      if (!(await clearStaleWriteGuard(spaceId, holder, field, holder[field]))) continue;
      reportSpaceFailure(STEP, spaceId,
        new Error('an edge held a write guard that does not name the edge it is on; the guard was cleared'),
        { unit: holder._id, when: 'at once' });
      healed = true;
    }
    if (healed) return { verdict: 'healed' };
    return rival ? { verdict: 'held', holder: rival } : { verdict: 'none' };
  } catch (err) {
    reportSpaceFailure(STEP, spaceId, err, { when: 'next write' });
    return { verdict: 'none' };
  }
}

/**
 * Is `holder` the SAME relationship as the write carrying `guards`: does it hold the write's own value of a guard that is a function of both ends
 * AND their kinds (its row's `subjectFields` name `from`, `to`, `fromKind` and `toKind`)? Then the write converges on its re-plan, and lost no race
 * to it. A guard that keys the ends without the kinds (the both-ends guard) cannot say it: two relationships that differ in a kind share it.
 */
function sameRelationship(holder: GuardHolder, guards: EdgeGuards): boolean {
  return GUARD_FIELDS.some(f => {
    const subject = WRITE_GUARDS[f].subjectFields;
    return (['from', 'to', 'fromKind', 'toKind'] as const).every(s => subject.includes(s)) && guards[f] !== undefined && sameGuard(holder[f], guards[f]);
  });
}

/**
 * {@link healStaleMarker} for every guard a write carries (`guards`): the store refuses a duplicate key without saying which index refused, so each
 * guard the write holds is asked. `healed` when any was a phantom and was cleared (the write may be tried again at once), else `held` when any belongs
 * to a live rival (the write lost a race), else `none`.
 *
 * Judges AND counts at once: for a caller that learns of no later verdict on the write (a probe of the heal's answer). The doors that do
 * (`planAndCommit`, `writeRelabel`) judge with {@link judgeStaleMarkers} and count with {@link countLostRaces} when the write is finally refused.
 * Each counter a lost guard's row names (`WRITE_GUARDS[field].raceLost`) is counted at most once for the whole write, and none for a rival that is
 * the same relationship as the write: counting per guard would charge one race twice to a write refused on the functional and the both-ends guard
 * together. Never throws: each guard's heal does not, and the count is a metric.
 */
export async function healStaleMarkers(spaceId: string, guards: EdgeGuards, ownId?: string): Promise<GuardVerdict> {
  const judged = await judgeStaleMarkers(spaceId, guards, ownId);
  countLostRaces(spaceId, judged.lost);
  return judged.verdict;
}

/** What {@link judgeStaleMarkers} found: the verdict, and for `held` the counters a lost race of this write is counted in (each once). */
export interface StaleMarkersJudged { readonly verdict: GuardVerdict; readonly lost: readonly RaceCounter[] }

/**
 * {@link healStaleMarkers} without the count: for a door that learns only AFTER the heal whether the write lost a race (the rule in this module's
 * docblock). A write the re-plan or re-classify admits lost none (a rival gone by then; an edge that broke the rule before the write, Q-1067 C1);
 * one it refuses, or one whose attempts run out, did, and the door counts `lost` through {@link countLostRaces} then. Never throws.
 */
export async function judgeStaleMarkers(spaceId: string, guards: EdgeGuards, ownId?: string): Promise<StaleMarkersJudged> {
  const answers: { field: GuardField; answer: GuardAnswer }[] = [];
  for (const field of GUARD_FIELDS) {
    const guard = guards[field];
    if (guard !== undefined) answers.push({ field, answer: await healStaleMarker(spaceId, field, guard, ownId) });
  }
  if (answers.some(a => a.answer.verdict === 'healed')) return { verdict: 'healed', lost: [] };
  const held = answers.filter(a => a.answer.verdict === 'held');
  if (held.length === 0) return { verdict: 'none', lost: [] };
  const counters = new Set<RaceCounter>();
  for (const { field, answer } of held) {
    const counted = WRITE_GUARDS[field].raceLost;
    if (counted !== undefined && answer.holder !== undefined && !sameRelationship(answer.holder, guards)) counters.add(counted);
  }
  return { verdict: 'held', lost: [...counters] };
}

/** Count one lost race in each of `lost`'s counters for `spaceId` (the set {@link judgeStaleMarkers} answered, so each at most once per write). */
export function countLostRaces(spaceId: string, lost: readonly RaceCounter[]): void {
  for (const counted of lost) RACE_LOST[counted].labels({ space: spaceId }).inc();
}
