/**
 * THE per-guard table (`WRITE_GUARDS`): for each write guard an edge can carry, what it is a function of (`subjectFields`), its value for a row
 * (`keyOf`), whether the value a row holds names that row (`guardFieldNamesItsEdge`), and the counter a lost race is counted in. Every consumer
 * that must know WHAT a guard is reads it here: the heal of a refused write (`write-plan/heal-stale-marker.ts`), the commit's guard list
 * (`write-plan/plan-and-commit.ts`), the index declaration and its thinning (`spaces/edge-guard-index.ts`), the arrival's carry
 * (`sync/arrivals.ts`) and the dry run's phantom check (`spaces/validate-stored-edges.ts`).
 *
 * ## What it prevents
 *
 * Each guard is a pure function of the row it sits on: `_functionalGuard` of `(from, label)`, `_symmetricGuard` of the unordered pair of ends
 * with their kinds and the label, `_inverseFunctionalGuard` of `(to, label)` (Q-773). A marker that is not that function of its row is a
 * phantom: it holds a unique slot for a relationship that is not there. These consumers were hand lists of the guards they knew, and probe-c1
 * showed a third guard in the classification missed by every one of them (B-773-1): the heal would never clear its phantom, the arrival would
 * carry it on `from` and `label` while `to` moved, the dry run would never see it. One table, so a guard is one row.
 *
 * ## The forgettable part, kept inside
 *
 * - The table's keys must equal the classification (`WRITE_GUARD_FIELDS`, `sync/local-only-fields.ts`): the module THROWS at load otherwise,
 *   so a guard can be added to neither alone (`every-write-guard-is-a-row-of-the-one-table` holds it too).
 * - A marker, an end or a label that is not a string names nothing (`keyOf` answers `undefined`, `guardFieldNamesItsEdge` answers `false`),
 *   never a throw: a stored edge's fields may be anything, and this runs on failure paths. An edge with NO marker is not asked about here.
 */
import { FUNCTIONAL_GUARD, SYMMETRIC_GUARD, INVERSE_FUNCTIONAL_GUARD, WRITE_GUARD_FIELDS, type GuardField } from '../sync/local-only-fields.js';
import { functionalSubjectKey } from './functional-subject.js';
import { symmetricPairKey } from './symmetric-pair.js';

export type { GuardField };

/** A stored edge as a guard is judged against it: every field as stored, so possibly not a string. */
export interface GuardedRow { from?: unknown; to?: unknown; label?: unknown; fromKind?: unknown; toKind?: unknown; [field: string]: unknown }

/** Which lost-race counter a guard's races are counted in (`write-plan/heal-stale-marker.ts` holds the counters, so this leaf imports no metrics). */
export type RaceCounter = 'functional' | 'inverse-functional';

/** One write guard: the row fields its value is a function of, that value, and the counter of the races lost on it (none for a guard not counted). */
export interface WriteGuard {
  readonly subjectFields: readonly ('from' | 'to' | 'label' | 'fromKind' | 'toKind')[];
  keyOf(row: GuardedRow): string | undefined;
  readonly raceLost?: RaceCounter;
}

const text = (v: unknown): v is string => typeof v === 'string';
const kindOf = (kind: unknown): string | undefined => (text(kind) ? kind : undefined);

export const WRITE_GUARDS: Readonly<Record<GuardField, WriteGuard>> = {
  [FUNCTIONAL_GUARD]: {
    subjectFields: ['from', 'label'],
    keyOf: (row) => (text(row.from) && text(row.label) ? functionalSubjectKey(row.from, row.label) : undefined),
    raceLost: 'functional',
  },
  [SYMMETRIC_GUARD]: {
    subjectFields: ['from', 'to', 'label', 'fromKind', 'toKind'],
    keyOf: (row) => (text(row.from) && text(row.to) && text(row.label)
      ? symmetricPairKey({ from: row.from, to: row.to, label: row.label, fromKind: kindOf(row.fromKind), toKind: kindOf(row.toKind) }) : undefined),
  },
  [INVERSE_FUNCTIONAL_GUARD]: {
    subjectFields: ['to', 'label'],
    keyOf: (row) => (text(row.to) && text(row.label) ? functionalSubjectKey(row.to, row.label) : undefined),
    raceLost: 'inverse-functional',
  },
};

/** The write guard fields, in the order a heal asks them: the table's. */
export const GUARD_FIELDS: readonly GuardField[] = Object.keys(WRITE_GUARDS) as GuardField[];

{
  const table = [...GUARD_FIELDS].sort().join();
  const classified = [...WRITE_GUARD_FIELDS].sort().join();
  if (table !== classified) throw new Error(`guard-names-its-edge: WRITE_GUARDS (${table}) is not WRITE_GUARD_FIELDS (${classified}): a guard is one row of each`);
}

/** Does the guard `field` of `row` name `row`'s own relationship? */
export function guardFieldNamesItsEdge(field: GuardField, row: GuardedRow): boolean {
  const guard = row[field];
  return text(guard) && WRITE_GUARDS[field].keyOf(row) === guard;
}
