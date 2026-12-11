/**
 * What a relabel answers when the store refuses its write with a duplicate key (`Q-439`).
 *
 * ## What it prevents
 *
 * A relabel onto a functional label is a write the planner never sees: `updateEdgeById` resolves the subject's other edges
 * once and writes. Two relabels (or a relabel and an insert) that both counted zero both write, and the guard index refuses the
 * second with a raw `E11000` — a driver error that names the internal collection and the key, and tells the caller nothing
 * about what they did. A relabel has no re-plan loop (`planAndCommit` is the create path's), so it is THIS function that turns
 * the store's refusal into one of the answers the door already speaks, and a raw driver error never reaches a caller.
 *
 * ## The order, and why it never reads the message
 *
 * An `E11000` inside a held transaction carries no `keyPattern`, and the driver's text is not a contract, so which index refused
 * is never asked of the error. Any duplicate key on the write runs the same four steps, each cheaper than the next:
 *
 *  1. **heal** (`judgeStaleMarkers`) — a guard may be held by a phantom; clearing it makes the same write land, once;
 *  2. **re-classify** — the ends are resolved again and the schema asked again: the stored winner is now counted, so a
 *     functional breach is refused as the ordinary `SchemaViolationError`, the same class and body as every other door; only that refusal
 *     counts the lost race (`countLostRaces`), since a write the re-classify admits lost none;
 *  3. **identity** — the identity the edge moves onto may be taken by another edge: `EdgeIdentityTaken`, which the doors map;
 *  4. **one more write**, and a duplicate key on THAT is `WriteConflict` (409): something is changing this subject faster than a
 *     write can be answered, which is what 409 says.
 *
 * ## An edge that already broke the rule (Q-1067 C1)
 *
 * A kind correction or a relabel of an edge that ALREADY breaks a functional rule (a peer's, or one written in warn, stored unguarded) restamps
 * guards that a live rival holds: the heal answers `held`, the re-classify admits the write (a breach the edge already had refuses nothing), and
 * the same write would collide again for ever, a 409 on a write that adds no spouse. So whenever the re-classify admits the write, whatever the
 * heal answered (a phantom cleared beside a live rival included: the retry then collides again, and a fresh judgement is taken), step 4 writes
 * WITHOUT the guards a live rival holds (each guard asked alone, `healStaleMarker`): the edge lands unguarded in them, as the peer's edge was, and
 * the planner's count still holds the rule. Still one write: the bound is unchanged. A 409 on that last write is contention and is not counted.
 *
 * Anything that is not a duplicate key is thrown as it came: a store that is down is the door's 503, not a conflict.
 */
import { findSpelledEdge } from '../edge-lookup.js';
import type { LabelReadings } from '@ythril-network/schema/internal';
import { EdgeIdentityTaken } from '../edge-rekey.js';
import { isDuplicateKey } from '../../db/write-errors.js';
import type { RefKind } from '../../config/types-knowledge.js';
import { countLostRaces, healStaleMarker, judgeStaleMarkers } from './heal-stale-marker.js';
import { GUARD_FIELDS } from '../guard-names-its-edge.js';
import { guardsIn } from './plan-edge.js';
import { spellingsOf } from './edge-declared-form.js';
import type { EdgeGuards } from '../../sync/local-only-fields.js';
import type { SpaceMeta } from '../../config/types.js';
import { WriteConflict } from './types.js';

/** The edge as the relabel leaves it: its id (the one it will hold, or keeps), and the identity it moves onto. */
export interface RelabelTarget {
  id: string;
  from: string;
  to: string;
  label: string;
  fromKind?: RefKind | undefined;
  toKind?: RefKind | undefined;
  /** The period the row is left with (Q-879): the start is part of the identity it moves onto, the end decides the cardinality guards. */
  validFrom?: string | undefined;
  validUntil?: string | undefined;
  /** The label readings the target was declared under: what `findSpelledEdge` names the relationship's other spellings by. */
  readings: LabelReadings;
}

/**
 * What a relabel leaves an edge as, before any write: the target it moves onto, the guards that row carries (`guardsIn`: the functional subject's and,
 * for a symmetric label, the pair's), and the one refusal a relationship already stored under another spelling gets. A relabel never leaves a
 * relationship stored twice (pre-ship A1, R2): the relationship the edge becomes may already be stored as its symmetric reverse or under the inverse
 * name, which the identity check of the write cannot see, so it is answered `EdgeIdentityTaken` as an exact collision is. Asked only when the label
 * has another spelling at all, so a relabel among undeclared labels reads nothing more.
 *
 * `restamped`: the write changes what the guards are a function of (the label, the ends swapped, or an end KIND: the symmetric guard keys on the
 * kinds), so a kind correction alone restamps them too (second review F1); `declared` holds the ends and kinds the row is LEFT with.
 */
export async function declareRelabel(
  spaceId: string, meta: SpaceMeta | undefined, readings: LabelReadings, existingId: string, restamped: boolean,
  declared: { from: string; to: string; label: string; fromKind?: RefKind | undefined; toKind?: RefKind | undefined; validFrom?: string | undefined; validUntil?: string | undefined },
): Promise<{ target: RelabelTarget; guards: EdgeGuards }> {
  const guards: EdgeGuards = restamped ? guardsIn(meta, readings, declared) : {};
  const target: RelabelTarget = { id: existingId, ...declared, readings };
  if (restamped && spellingsOf(readings, declared).length > 1) {
    const taken = await findSpelledEdge(spaceId, readings, declared, existingId);
    if (taken) throw new EdgeIdentityTaken(taken._id, declared.from, declared.to, declared.label);
  }
  return { target, guards };
}

/** `guards` without each guard a live rival of edge `ownId` holds (asked per guard, `healStaleMarker`, which never throws). */
async function withoutRivalGuards(spaceId: string, guards: EdgeGuards, ownId: string): Promise<EdgeGuards> {
  const out: EdgeGuards = {};
  for (const field of GUARD_FIELDS) {
    const guard = guards[field];
    if (guard === undefined) continue;
    if ((await healStaleMarker(spaceId, field, guard, ownId)).verdict !== 'held') out[field] = guard;
  }
  return out;
}

/**
 * Run `write` (a relabel's one write: the held re-key transaction, or the in-place update, stamping the guards it is handed) and answer a
 * duplicate key on it.
 *
 * @param guards     the guards the relabelled edge is stamped with (`guardsIn`); none for a relabel that leaves it unguarded.
 * @param write      writes the relabel stamped with the guards it is called with, and drops every other guard in the same write.
 * @param reclassify resolves the ends again and THROWS the refusal when the write is now refused — the same classification
 *                   the relabel ran before it wrote.
 */
export async function writeRelabel<T>(
  spaceId: string, target: RelabelTarget, guards: EdgeGuards,
  write: (stamped: EdgeGuards) => Promise<T>, reclassify: () => Promise<void>,
): Promise<T> {
  try {
    return await write(guards);
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
  }
  let judged = Object.keys(guards).length > 0 ? await judgeStaleMarkers(spaceId, guards, target.id) : { verdict: 'none' as const, lost: [] };
  if (judged.verdict === 'healed') {
    try {
      return await write(guards);
    } catch (err) {
      if (!isDuplicateKey(err)) throw err;
    }
    // The heal cleared a phantom and the write collides AGAIN: a live rival holds a guard too. Judged afresh, since a `healed` verdict carries no race.
    judged = await judgeStaleMarkers(spaceId, guards, target.id);
  }
  // The race is counted only when the re-classify refuses the write (`heal-stale-marker.ts`): one it admits beside a live rival lost no race (C1).
  try {
    await reclassify();
  } catch (err) {
    countLostRaces(spaceId, judged.lost);
    throw err;
  }
  // The relationship under ANY spelling (`findSpelledEdge`): the winner of a race may hold it as its symmetric reverse or under the inverse name.
  const taken = await findSpelledEdge(spaceId, target.readings, target, target.id);
  if (taken) throw new EdgeIdentityTaken(taken._id, target.from, target.to, target.label);
  // C1: the re-classify admitted a write a live rival's guard refuses (whatever the first verdict was), so the edge already broke the rule before
  // this write: it lands without the guards a rival holds.
  const stamped = await withoutRivalGuards(spaceId, guards, target.id);
  try {
    return await write(stamped);
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
  }
  throw new WriteConflict('edge', target.id);
}
