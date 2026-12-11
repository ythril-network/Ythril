/**
 * Find an edge by its identity triplet.
 *
 * ## Its own module because two sides need it and they must not import each other
 *
 * `(from, to, label)` IS an edge's identity — there is no id in an upsert request to signal that a repeat write
 * is an update — so both the write path and the validation path have to resolve it.
 *
 * Since 2026-08-29 `upsertEdge` validates the record it will produce, rather than trusting each caller to have
 * validated first (two doors did; `api/contradictions.ts` and `brain/bulk.ts` did not, and reached the
 * collection around the rule). That made `brain/edges.ts` import `brain/write-validation.ts` — which already
 * imported this lookup back out of `edges.ts`, closing a runtime import cycle that
 * `server-modules-form-no-runtime-import-cycle.test.js` refuses.
 *
 * In ESM such a cycle is legal until one side reads a binding during module evaluation, at which point it is
 * `undefined` and the failure surfaces as a `TypeError` a long way from its cause. So the shared leaf moves
 * here and both sides depend on it instead of on each other — the same reasoning that produced
 * `brain/spill-path.ts`.
 */
import { col, asFilter } from '../db/mongo.js';
import { NEVER_RETURNED_PROJECTION } from './read-projection.js';
import { storedEdgeKind } from './entity-refs.js';
import type { EdgeDoc } from '../config/types.js';
import type { RefKind } from '../config/types-knowledge.js';
import { spaceCollection } from '../db/space-collection.js';
import { CHOSEN_VERSION_ROWS } from './chosen-versions.js';
import { spellingsOf } from './write-plan/edge-declared-form.js';
import type { LabelReadings } from '@ythril-network/schema/internal';

/**
 * The stored edge with this identity, or `null`.
 *
 * Projected through `NEVER_RETURNED_PROJECTION` like every other read: the embedding vector never leaves the
 * database, and a validation path that accidentally carried one would put it into an error response.
 *
 * ## The KINDS are part of the identity too (M-3)
 *
 * Since M-1 an endpoint can be an entity, a fact, a chrono entry or a file, and each collection assigns its
 * own UUIDs — so `(X, Y, mentions)` with Y an entity and the same triplet with Y a fact are two
 * relationships. Filtering on the triplet alone, an upsert would read one of them and write the other.
 *
 * **`null` rather than `undefined`, and that distinction is the whole of the filter.** A `undefined` value is
 * DROPPED by the driver, so it is not a constraint at all — the query would match an edge of any kind and the
 * check would silently pass. `null` matches a missing field, which is what an entity endpoint stores:
 * `storedEdgeKind` normalises `'entity'` to absent so there is exactly one representation to match.
 */
export async function findEdgeByTriplet(
  spaceId: string, from: string, to: string, label: string,
  fromKind?: RefKind, toKind?: RefKind,
): Promise<EdgeDoc | null> {
  return await col<EdgeDoc>(spaceCollection(spaceId, 'edges'))
    .findOne(asFilter<EdgeDoc>({ spaceId, ...tripletClause({ from, to, label, fromKind, toKind }) } as never),
      { projection: NEVER_RETURNED_PROJECTION }) as EdgeDoc | null;
}

/**
 * The stored edge that is the relationship `t` names under ANY of its spellings (the declared triplet, a symmetric reverse, a row stored under
 * the inverse name: `spellingsOf`), other than `exceptId` (the edge asking, which is not its own duplicate), or `null`. One read, one `$or` of
 * the exact clauses `findEdgeByTriplet` reads by, so each clause is one index key. The finder a relabel and every other writer that
 * asks "is this relationship already stored" uses, so none can look under one spelling only.
 */
export async function findSpelledEdge(
  spaceId: string, readings: LabelReadings,
  t: { from: string; to: string; label: string; fromKind?: RefKind | undefined; toKind?: RefKind | undefined; validFrom?: string | undefined },
  exceptId?: string,
): Promise<EdgeDoc | null> {
  const clauses = spellingsOf(readings, t).map(s => tripletClause({ ...s, fromKind: s.fromKind, toKind: s.toKind } as Parameters<typeof tripletClause>[0]));
  return await col<EdgeDoc>(spaceCollection(spaceId, 'edges'))
    .findOne(asFilter<EdgeDoc>({ spaceId, $or: clauses, ...(exceptId !== undefined ? { _id: { $ne: exceptId } } : {}) } as never),
      { projection: NEVER_RETURNED_PROJECTION }) as EdgeDoc | null;
}

/**
 * The exact match for one identity triplet, kinds included, as a filter clause. Shared with the write planners'
 * batched read, which `$or`s one clause per triplet: the `?? null` below is the line a hand-written copy drops,
 * and without it the clause matches an edge of ANY kind (see `findEdgeByTriplet`).
 *
 * **The identity holder is the SUBJECT, never a fork of it** (Q-624): a fork edge carries the same five fields as its subject, so the clause names
 * `forkOf: null` (`CHOSEN_VERSION_ROWS`), which is also the predicate of the partial identity index that serves this read.
 */
export function tripletClause(
  t: { from: string; to: string; label: string; fromKind?: RefKind; toKind?: RefKind; validFrom?: string | undefined },
): Record<string, unknown> {
  return {
    from: t.from, to: t.to, label: t.label,
    fromKind: storedEdgeKind(t.fromKind) ?? null,
    toKind: storedEdgeKind(t.toKind) ?? null,
    // The start of the period is part of the identity (Q-879), `null` for an edge with none for the reason the kinds are: `undefined` is no constraint.
    validFrom: t.validFrom ?? null,
    ...CHOSEN_VERSION_ROWS,
  };
}
