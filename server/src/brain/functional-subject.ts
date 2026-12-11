/**
 * "The other edges at (from, label)" — the ONE definition of what a functional label counts, and the key the write guard
 * collides on (`Q-439`).
 *
 * ## What it prevents
 *
 * A functional label allows a subject at most one edge. Three places counted that, three ways: the planner's read set (a
 * NUL-joined key over distinct `to`), the stored-edge dry run (a length-prefixed key over every row) and the merge's
 * relink warning (a key with no length on the label, over distinct `to`). They agreed while one id lived in one kind and
 * disagreed on a second edge to the same `to` in another kind — and the planner and the store must agree on "another
 * edge", or the loser of a race is refused by the store, re-planned, allowed by a planner that counts zero and refused
 * again: a 409 for a write the rule says is a plain violation.
 *
 * ## The two answers
 *
 * - `functionalSubjectKey(from, label)` — the subject's key. Length-prefixed (`idPart`), so no pair of distinct inputs can
 *   share one, and free of a NUL (which makes git treat a source file as binary). It is the value `_functionalGuard` holds.
 * - `SubjectEdges` / `otherEdgesAtSubject` — how many of the edges held at an edge's subject differ from it IN IDENTITY
 *   (`to`, `fromKind`, `toKind`; an end stated `entity` and one left unstated are one identity, as `edgeIdFor` has them).
 *   The edge itself, however many times it is held, is not its own duplicate. Only an edge whose PERIOD overlaps counts (Q-879, D-84): a
 *   functional label says "at most one at a time", so Ada's job that ended in 2022 is no second edge beside the one she began in 2024, and the
 *   start of a period is part of the identity (`edgeIdFor`), so two periods of one relationship are two edges here as in the store.
 *
 * ## The forgettable part, kept inside
 *
 * **A non-string input throws.** A key built from `undefined` is the string `"undefined"`, and every edge of a missing
 * subject would count as one subject — the silent answer this refuses to give.
 *
 * Callers that count over many subjects (`ReadSet`, the stored-edge dry run, the merge) hold one `SubjectEdges`; a caller
 * asking once uses `otherEdgesAtSubject`. Neither builds a key or compares a `to` by hand.
 */
import { idPart } from '../util/derived-id.js';
import { edgeIdFor } from './edge-id.js';
import { periodsOverlap, type EdgePeriod } from './edge-validity.js';

/**
 * An edge as this question reads it: the subject, the identity and the period. The kinds are absent for an entity end; a bound of the period is
 * absent when open (Q-879: the start is part of the identity, and only edges whose periods overlap count against each other).
 */
export interface SubjectEdge {
  from: string; label: string; to: string; fromKind?: string | undefined; toKind?: string | undefined;
  validFrom?: string | undefined; validUntil?: string | undefined;
}

/** The period of `e` as `periodsOverlap` reads it: a bound that is not a string is open. */
const periodOf = (e: SubjectEdge): EdgePeriod => ({
  ...(typeof e.validFrom === 'string' ? { validFrom: e.validFrom } : {}),
  ...(typeof e.validUntil === 'string' ? { validUntil: e.validUntil } : {}),
});

function assertStrings(what: string, ...parts: unknown[]): void {
  for (const p of parts) {
    if (typeof p !== 'string') throw new TypeError(`${what}: expected a string, got ${p === null ? 'null' : typeof p}`);
  }
}

/** The key of the subject `(from, label)`: injective, so two subjects never share it. */
export function functionalSubjectKey(from: string, label: string): string {
  assertStrings('functionalSubjectKey', from, label);
  return `${idPart(from)}${idPart(label)}`;
}

/** The identity of an edge among the edges at ONE subject — the same identity the store's unique index holds. */
function identityOf(e: SubjectEdge): string {
  assertStrings('an edge at a functional subject', e.from, e.label, e.to);
  return edgeIdFor(e.from, e.to, e.label, e.fromKind, e.toKind, typeof e.validFrom === 'string' ? e.validFrom : undefined);
}

/** The edges held, grouped by subject and counted once each by identity. */
export class SubjectEdges {
  private readonly bySubject = new Map<string, Map<string, SubjectEdge>>();

  constructor(edges: Iterable<SubjectEdge> = []) {
    for (const e of edges) this.add(e);
  }

  /** Hold an edge. The same identity held twice (stored, then planned) is held once. */
  add(e: SubjectEdge): void {
    const key = functionalSubjectKey(e.from, e.label);
    let held = this.bySubject.get(key);
    if (!held) { held = new Map(); this.bySubject.set(key, held); }
    held.set(identityOf(e), e);
  }

  /**
   * How many of the edges held at `edge`'s subject differ from it in identity and overlap it in time; `alsoHeld` are counted as held too,
   * without being kept (an edge of the same write that already passed).
   */
  others(edge: SubjectEdge, alsoHeld: Iterable<SubjectEdge> = []): number {
    return this.otherIdentities(edge, alsoHeld).size;
  }

  /**
   * The identities {@link others} counts: the edges at `edge`'s subject other than `edge`, whose period overlaps `edge`'s (Q-879: a second job
   * after the first ended is no second edge at a time). The period of each is the one held LAST for its identity, so a planned edge closing a
   * stored period is read as planned.
   */
  otherIdentities(edge: SubjectEdge, alsoHeld: Iterable<SubjectEdge> = []): Set<string> {
    const own = identityOf(edge);
    const key = functionalSubjectKey(edge.from, edge.label);
    const period = periodOf(edge);
    const at = new Map(this.bySubject.get(key) ?? []);
    for (const e of alsoHeld) {
      if (functionalSubjectKey(e.from, e.label) === key) at.set(identityOf(e), e);
    }
    at.delete(own);
    return new Set([...at].filter(([, e]) => periodsOverlap(period, periodOf(e))).map(([identity]) => identity));
  }
}

/** How many of `stored` — any edges, at any subject — are at `edge`'s subject and are not `edge`. */
export function otherEdgesAtSubject(stored: Iterable<SubjectEdge>, edge: SubjectEdge): number {
  return new SubjectEdges(stored).others(edge);
}

/** `e` read from its other end: ends and end kinds swapped. The object of `e` is the subject of its mirror. */
export function mirroredEdge(e: SubjectEdge): SubjectEdge {
  return { from: e.to, to: e.from, label: e.label, fromKind: e.toKind, toKind: e.fromKind, ...periodOf(e) };
}

/** The key of the object `(to, label)` an inverse-functional label counts at, and `_inverseFunctionalGuard` holds: the subject key of the mirror. */
export const inverseFunctionalObjectKey = (to: string, label: string): string => functionalSubjectKey(to, label);

/**
 * The edges held, counted at their OBJECT (Q-773): a {@link SubjectEdges} of the edges mirrored, so "another edge into this object" is the
 * one counting rule read from the other end, never a second rule. An edge is not its own duplicate here either.
 */
export class ObjectEdges {
  private readonly mirrored = new SubjectEdges();

  constructor(edges: Iterable<SubjectEdge> = []) {
    for (const e of edges) this.add(e);
  }

  add(e: SubjectEdge): void {
    this.mirrored.add(mirroredEdge(e));
  }

  /** How many of the edges held at `edge`'s object differ from it in identity; `alsoHeld` counted as held, as {@link SubjectEdges.others}. */
  others(edge: SubjectEdge, alsoHeld: Iterable<SubjectEdge> = []): number {
    return this.mirrored.others(mirroredEdge(edge), [...alsoHeld].map(mirroredEdge));
  }
}

/** The two counts a site can take of the edges held: at an edge's subject and at its object, each excluding the edge itself. */
export interface EndCounts {
  atSubject(edge: SubjectEdge): number;
  atObject(edge: SubjectEdge): number;
}

/** The counts of a page of edges held whole (the dry run, the merge): one {@link SubjectEdges} and one {@link ObjectEdges} over them. */
export function endCountsOf(edges: Iterable<SubjectEdge>): EndCounts {
  const all = [...edges];
  const subjects = new SubjectEdges(all);
  const objects = new ObjectEdges(all);
  return { atSubject: (e) => subjects.others(e), atObject: (e) => objects.others(e) };
}

/** Which counts a label's rules read: `functional` (at the subject; at BOTH ends when `symmetric`) and `inverseFunctional` (at the object). */
export interface CardinalityRules { functional: boolean; inverseFunctional: boolean; symmetric: boolean }

/**
 * The counts `validateEdge` judges `functional` and `inverseFunctional` from, for `edge` under `rules`: THE one place a counting site builds
 * them, so none hands the subject's count and drops the object's (`every-edge-validation-is-handed-its-ends-or-says-why` holds the sites to it).
 *
 * A symmetric functional label holds one edge per END (B-773-4): its count is every other edge at either end, read in both directions (`Ann
 * marriedTo Bob` after `Bob marriedTo Mia` meets Mia's edge at Bob). The reverse of `edge` is the same relationship, so it is excluded where
 * each count excludes `edge` itself. A count a rule does not read is not taken: `counts` may hold nothing for it.
 */
export function edgeCardinalityOf(
  counts: EndCounts, edge: SubjectEdge, rules: CardinalityRules,
): { otherEdgesFromSubject?: number; otherEdgesToObject?: number } {
  const out: { otherEdgesFromSubject?: number; otherEdgesToObject?: number } = {};
  if (rules.functional) {
    const back = mirroredEdge(edge);
    out.otherEdgesFromSubject = rules.symmetric
      ? counts.atSubject(edge) + counts.atObject(back) + counts.atObject(edge) + counts.atSubject(back)
      : counts.atSubject(edge);
  }
  if (rules.inverseFunctional) out.otherEdgesToObject = counts.atObject(edge);
  return out;
}
