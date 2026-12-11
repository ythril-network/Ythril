/**
 * The key two local writers of the two directions of ONE symmetric relationship collide on (pre-ship finding R1).
 *
 * ## What it prevents
 *
 * `Mia marriedTo Bob` and `Bob marriedTo Mia` are one relationship (D-75: one stored edge), but they have two ids. A planner that reads before
 * either commits sees no stored edge for either and both insert; no id or index spans both. `symmetricPairKey` is the same string for both
 * directions, stamped on the INSERT as `_symmetricGuard` (`SYMMETRIC_GUARD`) under a unique partial index (`spaces/edge-guard-index.ts`), so the
 * second insert is refused as a duplicate key, answered as a lost race, and re-planned against the winner, where it converges.
 *
 * ## The forgettable parts, kept inside
 *
 * - **The order of the ends does not matter, their kinds do.** The ends are `(kind, id)` pairs ordered as strings, so `Bob, Mia` and `Mia, Bob`
 *   key alike while a fact and an entity that share an id key apart (an edge's identity includes the non-entity end kinds, `edgeIdFor`).
 * - **Injective.** Each part is length-prefixed (`idPart`): no text inside a label or an id can stand for a separator.
 * - **A non-string throws**, as `functionalSubjectKey` does: a key built from `undefined` would make every edge of a missing end one pair.
 * - **Only a symmetric label has one** (`symmetricGuardOf`), whatever the space's validation mode: the rule is one stored edge, not a strict one.
 */
import type { LabelReadings } from '@ythril-network/schema/internal';
import type { RefKind } from '../config/types-knowledge.js';
import { idPart } from '../util/derived-id.js';
import { storedEdgeKind } from './entity-refs.js';
import { periodOf } from './edge-validity.js';

/**
 * An edge as this key reads it. The kinds are absent for an entity end; the period's bounds are absent when open (Q-879). The start is part of the
 * pair's key, as of the edge's identity; the end is read by the cardinality guards (`guardsIn`), never by this key.
 */
export interface PairEdge {
  from: string; to: string; label: string; fromKind?: RefKind | string | undefined; toKind?: RefKind | string | undefined;
  validFrom?: string | undefined; validUntil?: string | undefined;
}

/**
 * The key of the unordered pair of ends and the label: the same for an edge and its reverse, different for any other relationship. The start of
 * the period is appended when set (Q-879): `Ann marriedTo Bob` from 2000 and again from 2010 are two edges, as their ids are, and must not collide
 * here; an edge with no start keys as it always did.
 */
export function symmetricPairKey(e: PairEdge): string {
  for (const part of [e.from, e.to, e.label]) {
    if (typeof part !== 'string') throw new TypeError(`symmetricPairKey: expected a string, got ${part === null ? 'null' : typeof part}`);
  }
  const end = (id: string, kind: PairEdge['fromKind']): string => `${storedEdgeKind(kind as RefKind | undefined) ?? 'entity'}\u0001${id}`;
  const [a, b] = [end(e.from, e.fromKind), end(e.to, e.toKind)].sort();
  const { validFrom } = periodOf(e);
  const start = validFrom !== undefined ? idPart(validFrom) : '';
  return `${idPart(e.label)}${idPart(a!)}${idPart(b!)}${start}`;
}

/** The guard a symmetric edge is stamped with, or `undefined` for a label that does not read symmetric. */
export function symmetricGuardOf(readings: LabelReadings, e: PairEdge): string | undefined {
  return readings.of(e.label)?.symmetric === true ? symmetricPairKey(e) : undefined;
}
