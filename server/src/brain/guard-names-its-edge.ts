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
 * with their kinds and the label, `_inverseFunctionalGuard` of `(to, label)` (Q-773), `_bothEndsGuard` of `(from, to, label)`: the sorted,
 * de-duplicated array of both ends' functional keys (Q-1067). A marker that is not that function of its row is a
 * phantom: it holds a unique slot for a relationship that is not there. These consumers were hand lists of the guards they knew, and probe-c1
 * showed a guard in the classification missed by every one of them (B-773-1): the heal would never clear its phantom, the arrival would
 * carry it on `from` and `label` while `to` moved, the dry run would never see it. One table, so a guard is one row.
 *
 * A guard's VALUE is a string or an array of strings ({@link GuardValue}): {@link guardKeys} says which keys a value holds (the unique index
 * refuses a second row sharing any one of them) and {@link sameGuard} when two values are one guard, so no consumer compares a guard with `!==`.
 *
 * ## The forgettable part, kept inside
 *
 * - The table's keys must equal the classification (`WRITE_GUARD_FIELDS`, `sync/local-only-fields.ts`): the module THROWS at load otherwise,
 *   so a guard can be added to neither alone (`every-write-guard-is-a-row-of-the-one-table` holds it too).
 * - A marker, an end or a label that is not a string names nothing (`keyOf` answers `undefined`, `guardFieldNamesItsEdge` answers `false`),
 *   never a throw: a stored edge's fields may be anything, and this runs on failure paths. An edge with NO marker is not asked about here.
 *   `guardKeys` and `sameGuard` are total for the same reason: an array holding a non-string holds no key and is no guard.
 */
import {
  FUNCTIONAL_GUARD, SYMMETRIC_GUARD, INVERSE_FUNCTIONAL_GUARD, BOTH_ENDS_GUARD, WRITE_GUARD_FIELDS, type GuardField, type GuardValue,
} from '../sync/local-only-fields.js';
import { functionalSubjectKey } from './functional-subject.js';
import { symmetricPairKey } from './symmetric-pair.js';
import { isOpenEnded } from './edge-validity.js';

export type { GuardField, GuardValue };

/** A stored edge as a guard is judged against it: every field as stored, so possibly not a string. */
export interface GuardedRow { from?: unknown; to?: unknown; label?: unknown; fromKind?: unknown; toKind?: unknown; [field: string]: unknown }

/** Which lost-race counter a guard's races are counted in (`write-plan/heal-stale-marker.ts` holds the counters, so this leaf imports no metrics). */
export type RaceCounter = 'functional' | 'inverse-functional';

/** One write guard: the row fields its value is a function of, that value, and the counter of the races lost on it (none for a guard not counted). */
export interface WriteGuard {
  /** The row fields the value is a function of. `fromKind`, `toKind`, `validFrom` and `validUntil` read absent as `null`; the others must be strings. */
  readonly subjectFields: readonly ('from' | 'to' | 'label' | 'fromKind' | 'toKind' | 'validFrom' | 'validUntil')[];
  keyOf(row: GuardedRow): GuardValue | undefined;
  readonly raceLost?: RaceCounter;
}

const text = (v: unknown): v is string => typeof v === 'string';
const kindOf = (kind: unknown): string | undefined => (text(kind) ? kind : undefined);

/**
 * The keys a guard value holds: `[value]` for a string, the array for an array of strings, `[]` for anything else (an array holding a
 * non-string included). Total: a hand-edited stored value holds no key, so it names no edge and meets no other.
 */
export function guardKeys(value: unknown): string[] {
  if (text(value)) return [value];
  if (Array.isArray(value) && value.every(text)) return [...value as string[]];
  return [];
}

/** Are `a` and `b` one guard: equal strings, or arrays of strings equal element by element in order? False for anything else. Total. */
export function sameGuard(a: unknown, b: unknown): boolean {
  if (text(a) || text(b)) return a === b;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  if (!a.every(text) || !b.every(text)) return false;
  return a.every((k, i) => k === b[i]);
}

/*
 * A cardinality guard ("at most one at a time") sits only on an open-ended edge (`isOpenEnded`, Q-879): two open-ended edges at one subject always
 * overlap, and a closed period is held by the write-time count of overlapping periods, never by a unique slot, which would refuse a second job after
 * the first ended. So the cardinality guards key nothing on a closed row: one found there is a phantom, and the heal clears it.
 */
export const WRITE_GUARDS: Readonly<Record<GuardField, WriteGuard>> = {
  [FUNCTIONAL_GUARD]: {
    subjectFields: ['from', 'label', 'validUntil'],
    keyOf: (row) => (text(row.from) && text(row.label) && isOpenEnded(row) ? functionalSubjectKey(row.from, row.label) : undefined),
    raceLost: 'functional',
  },
  [SYMMETRIC_GUARD]: {
    subjectFields: ['from', 'to', 'label', 'fromKind', 'toKind', 'validFrom'],
    keyOf: (row) => (text(row.from) && text(row.to) && text(row.label)
      ? symmetricPairKey({ from: row.from, to: row.to, label: row.label, fromKind: kindOf(row.fromKind), toKind: kindOf(row.toKind), validFrom: kindOf(row['validFrom']) })
      : undefined),
  },
  [INVERSE_FUNCTIONAL_GUARD]: {
    subjectFields: ['to', 'label', 'validUntil'],
    keyOf: (row) => (text(row.to) && text(row.label) && isOpenEnded(row) ? functionalSubjectKey(row.to, row.label) : undefined),
    raceLost: 'inverse-functional',
  },
  [BOTH_ENDS_GUARD]: {
    subjectFields: ['from', 'to', 'label', 'validUntil'],
    // Sorted, so both directions of one pair hold one value; de-duplicated, so a self-loop holds its one end's key once.
    keyOf: (row) => (text(row.from) && text(row.to) && text(row.label) && isOpenEnded(row)
      ? [...new Set([functionalSubjectKey(row.from, row.label), functionalSubjectKey(row.to, row.label)])].sort() : undefined),
    raceLost: 'functional',
  },
};

/** The write guard fields, in the order a heal asks them: the table's. */
export const GUARD_FIELDS: readonly GuardField[] = Object.keys(WRITE_GUARDS) as GuardField[];

{
  const table = [...GUARD_FIELDS].sort().join();
  const classified = [...WRITE_GUARD_FIELDS].sort().join();
  if (table !== classified) throw new Error(`guard-names-its-edge: WRITE_GUARDS (${table}) is not WRITE_GUARD_FIELDS (${classified}): a guard is one row of each`);
}

/**
 * THE projection of a stored edge a guard is judged on: its id, every guard it can hold, and every field any row of the table keys on
 * (`subjectFields`), so a field added to a row reaches every reader with no edit there. A holder read WITHOUT one of them derives another key than
 * the one it holds and is judged a phantom (or a rival) it is not: the repair of a refused write stripped a live symmetric guard that way when the
 * period's start joined the key (Q-879, R1). The heal's holder read and the guard index's thinning read through it; `a-guard-is-judged-on-a-row-
 * carrying-every-field-it-keys` holds every source that calls {@link guardFieldNamesItsEdge} to it.
 */
export const GUARDED_ROW_PROJECTION: Readonly<Record<string, 1>> = Object.freeze(Object.fromEntries(
  // The identity fields too: the swap of a clear (`clearStaleWriteGuard`) matches on them whatever the table says.
  ['_id', 'from', 'to', 'label', 'fromKind', 'toKind', ...GUARD_FIELDS, ...Object.values(WRITE_GUARDS).flatMap(g => g.subjectFields)].map(f => [f, 1 as const]),
));

/** Does the guard `field` of `row` name `row`'s own relationship? */
export function guardFieldNamesItsEdge(field: GuardField, row: GuardedRow): boolean {
  return sameGuard(row[field], WRITE_GUARDS[field].keyOf(row));
}
