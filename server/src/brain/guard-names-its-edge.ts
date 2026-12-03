/**
 * "Does the write guard a stored edge holds name the edge it sits on?" for either guard: THE one answer to "is this marker a phantom", asked by the
 * heal of a refused write (`write-plan/heal-stale-marker.ts`) and the index build's thinning (`spaces/edge-guard-index.ts`).
 *
 * ## What it prevents
 *
 * Each guard is a pure function of the row it sits on: `_functionalGuard` of `(from, label)` (`guardNamesItsEdge`), `_symmetricGuard` of the
 * unordered pair of ends with their kinds and the label (`symmetricPairKey`). A marker that is not that function of its row is a phantom: it
 * holds a unique slot for a relationship that is not there. The heal and the thinning each cleared only the functional one, so a symmetric
 * phantom (a kind correction that left the pair key behind) refused every later write of its pair for ever, and duplicate symmetric guards
 * failed the index build on every retry. A third guard is one more row of {@link NAMES_ITS_EDGE}, and both callers cover it.
 *
 * ## The forgettable part, kept inside
 *
 * A marker, an end or a label that is not a string names nothing (`false`), never a throw: a stored edge's fields may be anything, and this runs
 * on a failure path. An edge with NO marker is not asked about here.
 */
import { FUNCTIONAL_GUARD, SYMMETRIC_GUARD } from '../sync/local-only-fields.js';
import { guardNamesItsEdge } from './functional-subject.js';
import { symmetricPairKey } from './symmetric-pair.js';

/** The write guard fields, in the order a heal asks them. */
export type GuardField = typeof FUNCTIONAL_GUARD | typeof SYMMETRIC_GUARD;
export const GUARD_FIELDS: readonly GuardField[] = [FUNCTIONAL_GUARD, SYMMETRIC_GUARD];

/** A stored edge as a guard is judged against it: every field as stored, so possibly not a string. */
export interface GuardedRow { from?: unknown; to?: unknown; label?: unknown; fromKind?: unknown; toKind?: unknown; [field: string]: unknown }

const kindOf = (kind: unknown): string | undefined => (typeof kind === 'string' ? kind : undefined);

const NAMES_ITS_EDGE: Record<GuardField, (row: GuardedRow) => boolean> = {
  [FUNCTIONAL_GUARD]: (row) => guardNamesItsEdge(row),
  [SYMMETRIC_GUARD]: (row) => {
    const guard = row[SYMMETRIC_GUARD];
    return typeof guard === 'string' && typeof row.from === 'string' && typeof row.to === 'string' && typeof row.label === 'string'
      && symmetricPairKey({ from: row.from, to: row.to, label: row.label, fromKind: kindOf(row.fromKind), toKind: kindOf(row.toKind) }) === guard;
  },
};

/** Does the guard `field` of `row` name `row`'s own relationship? */
export function guardFieldNamesItsEdge(field: GuardField, row: GuardedRow): boolean {
  return NAMES_ITS_EDGE[field](row);
}
