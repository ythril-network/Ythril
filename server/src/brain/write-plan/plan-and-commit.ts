/**
 * Plan a write against a fresh read, commit it, and re-plan it if its record moved in between.
 *
 * Its own module because the re-plan needs both halves — the planner to decide again and the commit to write —
 * and the commit must not import the planners, or every planner would import the commit back. A converge is
 * planned against the seq its record had when it was read and lands only if it still has it (`expectSeq`); a
 * write that lost that race is re-planned against what the record now says, with every rule run again — the
 * refusals, the merge, the link check — and allocated a fresh seq.
 *
 * ## Why there is one loop, for a single write and for a batch item alike
 *
 * The single-record doors and the batch each had their own re-plan, and they had already drifted: a single
 * write that lost twice answered `WriteConflict`, and a batch item that lost twice reported the commit's raw
 * reason and was never re-checked. The guarantee in the write-semantics guide — the same reason on both, the
 * rest of a batch written — is one rule, so `planAndCommit` is the one place that decides when a lost race
 * becomes a conflict.
 */
import { ReadSet, ReadSetMiss, tripletKey, type ReadWant } from './read-set.js';
import { commitPlans } from './commit.js';
import { countLostRaces, judgeStaleMarkers } from './heal-stale-marker.js';
import { GUARD_FIELDS, guardKeys, type RaceCounter } from '../guard-names-its-edge.js';
import type { EdgeGuards, GuardValue } from '../../sync/local-only-fields.js';
import { WriteConflict, type CommitOutcome, type WritePlan } from './types.js';
import { RecordVersionAtCeiling, RECORD_VERSION_AT_CEILING } from '../write-precondition.js';
import { EndpointRemoved, RequestRefusal } from '../../util/errors.js';
import { plannedSizeError, type PlannedInput } from '../record-checks.js';
import { timePhase } from '../../http/phase-timer.js';

/**
 * A single-record door's one size question, asked of the planner input before anything is planned or embedded: the bound the bulk import
 * holds each item to (`record-checks.ts`). A body within the JSON body bound can still hold a record over it (each invalid UTF-8 byte
 * parses to a character of three bytes), so no door is exempt (review F4).
 */
export function refuseOversizeRecord(item: PlannedInput): void {
  const why = plannedSizeError(item);
  if (why) throw new RequestRefusal(why);
}

/**
 * The write guards an INSERT plan carries (`guardsIn`), by field, each as its value (a string, or the both-ends guard's array of keys: a value
 * holding no key, `guardKeys`, is none); none for any other plan. An array dropped here was never healed and its lost race never counted.
 */
function guardsOf(plan: WritePlan): EdgeGuards {
  if (plan.kind !== 'edge' || plan.op !== 'insert' || plan.doc === undefined) return {};
  const out: EdgeGuards = {};
  for (const field of GUARD_FIELDS) {
    const guard = plan.doc[field];
    if (guardKeys(guard).length > 0) out[field] = guard as GuardValue;
  }
  return out;
}

/** A commit outcome, or the conflict a write is answered with once its attempts are spent. */
export type PlannedOutcome = CommitOutcome | { readonly ok: false; readonly reason: string; readonly conflict: WriteConflict };

/**
 * Plan against a fresh read and commit, re-planning on a lost race until `attempts` plans have been tried. The
 * last loss is answered as a `conflict`, never as a stale outcome — a caller cannot mistake it for one it may
 * still re-plan. A refusal the planner throws is the caller's to handle.
 */
export async function planAndCommit<R extends { plan: WritePlan }>(
  spaceId: string,
  want: ReadWant,
  planOne: (view: ReadSet) => Promise<R>,
  attempts: number,
): Promise<{ planned: R; outcome: PlannedOutcome }> {
  /*
   * ONE extra retry, for a write guard that turned out to be a phantom (`Q-439`): clearing it makes the same insert land, which
   * is not a lost race and must not be charged as one. Decided HERE, the one place a lost race becomes a conflict, so the
   * budget of every door is the same: its attempts, plus this one.
   */
  let healed = false;
  /** The counters a rival's win is owed to, judged at each heal and counted once if the write ends refused (never for one that lands). */
  const lost = new Set<RaceCounter>();
  for (let attempt = 1; ; attempt++) {
    const view = new ReadSet(spaceId);
    await timePhase('read', () => view.load(want));
    const planned = await timePhase('decide', () => planOne(view)).catch((err: unknown) => {
      // The re-plan refused the write (or could not be made): it is finally refused, and the race it lost on the way is counted, once.
      countLostRaces(spaceId, [...lost]);
      // A schema save landed between the want (what to read) and the plan (what to judge): the plan asked for a count the want did not. The
      // write is the stale read's own answer, a 409 that says retry, not a 500; asked again, its want is the new schema's.
      if (err instanceof ReadSetMiss) throw new WriteConflict('edge', tripletKey(err.edge));
      throw err;
    });
    const [outcome] = await commitPlans(spaceId, [planned.plan]);
    if (outcome!.ok || !outcome!.stale) return { planned, outcome: outcome! };
    const guards = guardsOf(planned.plan);
    if (Object.keys(guards).length > 0) {
      // Judged here, counted only when the write is finally refused (`heal-stale-marker.ts`): a re-plan that lands lost no race.
      const judged = await judgeStaleMarkers(spaceId, guards, planned.plan.id);
      if (judged.verdict === 'healed' && !healed) {
        healed = true;
        attempt--;
        continue;
      }
      for (const counter of judged.lost) lost.add(counter);
    }
    if (attempt >= attempts) {
      countLostRaces(spaceId, [...lost]);
      const conflict = new WriteConflict(planned.plan.kind, planned.plan.id);
      return { planned, outcome: { ok: false, reason: conflict.message, conflict } };
    }
  }
}

/** One single-record write: plan, commit, re-plan once on a lost race. Returns the planner's answer and the seq. */
export async function planAndCommitOne<R extends { plan: WritePlan }>(
  spaceId: string,
  want: ReadWant,
  planOne: (view: ReadSet) => Promise<R>,
): Promise<R & { seq: number; linksTakenBack: readonly string[] }> {
  const { planned, outcome } = await planAndCommit(spaceId, want, planOne, 2);
  if (outcome.ok) return { ...planned, seq: outcome.seq, linksTakenBack: outcome.linksTakenBack ?? [] };
  if ('conflict' in outcome) throw outcome.conflict;
  // The record's version is at the ceiling: the same typed refusal every other stamping site throws, not a message in a plain `Error`.
  if ('code' in outcome && outcome.code === RECORD_VERSION_AT_CEILING) throw new RecordVersionAtCeiling(planned.plan.id);
  // An edge whose entity end was deleted or merged while it was written, taken back by the commit (Q-305): the typed refusal, 409 on both doors.
  if ('removedEnd' in outcome && outcome.removedEnd) throw new EndpointRemoved(outcome.removedEnd.id, outcome.removedEnd.side);
  throw new Error(outcome.reason);
}
