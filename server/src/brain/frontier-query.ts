/**
 * How a traversal narrows, and the Mongo predicate that applies it.
 *
 * ## Why its own module
 *
 * A-4 moved the recall seed traversal out of `edges.ts`, and this is the piece BOTH halves use: the standalone
 * `traverseGraph` stayed, `traverseFromSeeds` left, and each asks the same question of the same collection.
 *
 * It went sideways rather than travelling with either, for the reason `files-request.ts` records for the file
 * routes: taking a shared helper along leaves a copy behind, and one rule with two implementations is the
 * defect this codebase produces most. `frontierEdgeQuery` exists BECAUSE of that defect — it was written twice
 * and the copies disagreed, the standalone path honouring direction and labels while recall's did neither — so
 * duplicating it again during the extraction that separates its two callers would have been the same mistake a
 * second time.
 *
 * ## Declared labels (Q-766)
 *
 * A label may declare an inverse name or be symmetric (`inverseOf`, `symmetric`, Q-765), and one relationship is still stored once. So the
 * asked labels are not the stored ones: `ownedBy` from a pet is `owns` read from its other end. {@link resolveNarrowing} turns the ask into
 * at most two clauses, one per side, ONCE per member space before a walk's hop loop, from the memoised label readings (no document read);
 * {@link frontierEdgeQuery} writes them as one predicate; {@link clauseOf} is that predicate in memory; {@link neighbourOf} is the one
 * neighbour rule (the end not on the frontier, whatever the direction); {@link answeredEdge} answers an edge under the asked name.
 *
 * A label hierarchy (`subLabelOf`, `equivalentLabel`, Q-778) widens each asked label to its reading (`LabelReadings.readingOf`) inside the
 * same one list per side, so a walk of `relatedTo` follows `owns` edges and sends no extra find; an edge read so answers under its own label.
 */

import type { LinkInclusion } from './link-frontier.js';
import { CHOSEN_VERSION_ROWS } from './chosen-versions.js';
import { readMetaForWrite } from '../spaces/schema-stamp.js';
import { labelReadingsFor } from '../spaces/schema-closure-memo.js';
import type { EdgeDoc } from '../config/types.js';
import type { RefKind } from '../config/types-knowledge.js';
import { eitherSideEdgeQuery, type AnswerSides, type EdgeClause, type ResolvedNarrowing } from './resolved-narrowing.js';
import { validityPredicate, walkDefaultMoment, type ValidityAt } from './edge-validity.js';

// The pure half lives in a leaf the edge readers import without reaching the schema (see `resolved-narrowing.ts`); named here too.
export { answeredEdge, clauseOf } from './resolved-narrowing.js';
export type { AnsweredEdge, AnswerSides, EdgeClause, ResolvedNarrowing, StoredAs } from './resolved-narrowing.js';

/**
 * How a traversal narrows: which edge labels it follows and which way.
 *
 * One shape, shared by the standalone `traverse` and by recall's expansion, because they were two
 * implementations of one rule and recall had the weaker — it followed EVERY edge in BOTH directions, with no
 * way for a caller to say otherwise. On a corpus where a few nodes hold most of the edges, that is the
 * difference between a deliberate neighbourhood and whichever neighbours the node cap happened to keep.
 */
export interface TraverseNarrowing extends LinkInclusion {
  /** Follow only these labels. Absent or empty means every label, which is what it meant before. */
  edgeLabels?: string[] | undefined;
  /** Which way to walk. Defaults to `both`, which is what recall's expansion always did. */
  direction?: 'outbound' | 'inbound' | 'both' | undefined;
  /**
   * The moment or window whose edges are followed (Q-878), `null` for every period. Absent: now, read at resolution (owner decision D-85). A
   * door reads it once per call (`walkValidity`), so every member space of one call walks the same instant.
   */
  at?: ValidityAt | null | undefined;
}

/**
 * The Mongo predicate for "edges touching this frontier, narrowed".
 *
 * Extracted because it was written twice and the copies disagreed: the standalone path applied a label filter
 * and honoured direction, recall's did neither. Writing the rule once is the only fix that cannot drift again —
 * the y-flows convention `convention-find-every-instance` names this exact shape as a defect.
 *
 * **A fork edge is not a neighbour** (Q-624): it carries its subject's endpoints, so following it would walk the same relationship twice. The clause
 * (`CHOSEN_VERSION_ROWS`) is inside this builder, so no traversal can drop it.
 *
 * **It matches an edge's end by id alone, and that is a stated exemption, not a gap** (`an-edge-end-is-matched-by-kind-as-well-as-id`, Q-321): a walk's node
 * is its id throughout (the visited set, the frontier, the neighbour hydration, the shared window's reads), so a kind match here alone would leave the walk
 * conflating a fact with an entity that holds its id. What a walk's node is, is the owner's to change, in all of those places at once.
 */
export function frontierEdgeQuery(
  spaceId: string,
  frontier: string[],
  resolved: ResolvedNarrowing,
): Record<string, unknown> {
  if (!made.has(resolved)) throw new Error('frontierEdgeQuery: the narrowing was not made by resolveNarrowing');
  if (resolved.spaceId !== spaceId) {
    throw new Error(`frontierEdgeQuery: the narrowing was resolved for space '${resolved.spaceId}', not for space '${spaceId}'`);
  }
  // The period (Q-878) is a residual filter on the same index-led read: ANDed here, so no walk can read an edge outside its moment and none
  // pays a second find for it. `walk-reads.ts` `edgeTouchesFrontier` is the same rule in memory (`holdsAt`).
  const period = resolved.at === null ? {} : validityPredicate(resolved.at);
  const labelOf = (c: EdgeClause) => (c.labels === null ? {} : { label: { $in: [...c.labels] } });
  const [first, second] = resolved.clauses;
  if (first === undefined) throw new Error('frontierEdgeQuery: a resolved narrowing holds no clause');
  if (second === undefined) return { spaceId, [first.side]: { $in: frontier }, ...labelOf(first), ...CHOSEN_VERSION_ROWS, ...period };
  // One label set on both sides is today's shape exactly, the label beside the `$or`; two sets put each inside its branch.
  if (sameLabels(first.labels, second.labels)) return { ...eitherSideEdgeQuery(spaceId, frontier, first.labels), ...period };
  return {
    spaceId,
    $or: [{ [first.side]: { $in: frontier }, ...labelOf(first) }, { [second.side]: { $in: frontier }, ...labelOf(second) }],
    ...CHOSEN_VERSION_ROWS,
    ...period,
  };
}

let resolutions = 0;
/** How many narrowings were resolved. For the test that holds a recall's rows to resolving once per space, not once per row. */
export function _resolutionsMade(): number { return resolutions; }

/** The resolutions `resolveNarrowing` made: a hand-built one could name clauses no reading gives. */
const made = new WeakSet<object>();

function sameLabels(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every(l => b.includes(l));
}

/**
 * Resolve what a walk asked for against what `spaceId`'s schema declares, once per member space before the hop loop.
 *
 * For each asked label L on each walked side, each member M of L's reading (`readingOf`: L, its equivalents and every sub-label of either,
 * Q-778) on that side; for an inverse name L, each member of its stored label's reading on the other side. Then, per member: on the other
 * side too when M, or a label above M within the asked reading, is symmetric (A2: a sub-label of a symmetric label is read from both ends);
 * and M's own inverse name on the opposite side (rows stored under that name before the declaration). With no labels asked, every label on
 * each walked side, and on a one-way walk the reading of each symmetric label on the other. A space that declares nothing resolves to
 * exactly the read it made before. The readings come from the per-schema-version memo: no document is read here.
 *
 * The cost rule (D-75): however many labels a hierarchy adds, each side stays ONE clause and one `label: {$in}`, a Set per side, so a walk
 * sends the finds it sends with no declaration. A row answers under its own stored label, except under an asked inverse name on the side
 * that name put it on, or under a member whose inverse name it is stored under (`answerAs`, keyed by side, A3); a stored label asked
 * itself always answers as stored.
 */
export function resolveNarrowing(spaceId: string, narrowing: TraverseNarrowing | undefined): ResolvedNarrowing {
  resolutions++;
  const readings = labelReadingsFor(readMetaForWrite(spaceId));
  const direction = narrowing?.direction ?? 'both';
  const sides: Array<'from' | 'to'> = direction === 'outbound' ? ['from'] : direction === 'inbound' ? ['to'] : ['from', 'to'];
  const other = (s: 'from' | 'to'): 'from' | 'to' => (s === 'from' ? 'to' : 'from');
  const bySide = new Map<'from' | 'to', Set<string> | null>();
  const add = (side: 'from' | 'to', label: string | null): void => {
    const held = bySide.get(side);
    if (label === null) { bySide.set(side, null); return; }
    if (held === null) return;
    if (held === undefined) bySide.set(side, new Set([label]));
    else held.add(label);
  };
  const asked = [...new Set(narrowing?.edgeLabels ?? [])];
  /** Stored label -> side -> the name it answers under there: set once, the first asked label that turns it wins. */
  const turned = new Map<string, Map<'from' | 'to', string>>();
  const turn = (side: 'from' | 'to', stored: string, as: string): void => {
    if (asked.includes(stored)) return;
    const held = turned.get(stored) ?? turned.set(stored, new Map()).get(stored)!;
    if (!held.has(side)) held.set(side, as);
  };
  /** Each member of `reading` on `side`, from both ends when it is symmetric within the reading, its own inverse name turned. */
  const readMembers = (side: 'from' | 'to', reading: readonly string[]): void => {
    for (const m of reading) {
      add(side, m);
      if (readings.readFromBothEnds(m, reading)) add(other(side), m);
      const inverse = readings.of(m)?.flipped === false ? readings.inverseNameOf(m) : undefined;
      if (inverse !== undefined) { add(other(side), inverse); turn(other(side), inverse, m); }
    }
  };
  if (asked.length === 0) {
    for (const s of sides) add(s, null);
    if (sides.length === 1) for (const l of readings.symmetricLabels()) for (const m of readings.readingOf(l)) add(other(sides[0]!), m);
  } else {
    for (const l of asked) {
      const reading = readings.of(l);
      for (const s of sides) {
        if (reading?.flipped) {
          // Rows stored under the inverse name itself answer as they are; the stored label's reading is read turned round.
          add(s, l);
          readMembers(other(s), readings.readingOf(reading.stored));
          turn(other(s), reading.stored, l);
        } else {
          readMembers(s, readings.readingOf(l));
        }
      }
    }
  }
  const answerAs = new Map<string, AnswerSides>();
  for (const [stored, bySideName] of turned) {
    const sidesOf: Partial<Record<'from' | 'to', string | null>> = {};
    for (const s of ['from', 'to'] as const) {
      const read = bySide.get(s);
      if (bySideName.has(s)) sidesOf[s] = bySideName.get(s)!;
      else if (read === null || read?.has(stored)) sidesOf[s] = null;
    }
    answerAs.set(stored, Object.freeze(sidesOf));
  }
  const clauses: EdgeClause[] = (['from', 'to'] as const)
    .filter(s => bySide.has(s))
    .map(s => { const held = bySide.get(s); return { side: s, labels: held ? [...held] : null }; });
  // Absent: now (D-85). A door names it once per call, so this default is only an in-process caller's.
  const at: ValidityAt | null = narrowing?.at === undefined ? walkDefaultMoment() : narrowing.at;
  const key = JSON.stringify([clauses, [...answerAs], at]);
  const resolved: ResolvedNarrowing = Object.freeze({ spaceId, clauses: Object.freeze(clauses), answerAs, at, key });
  made.add(resolved);
  return resolved;
}

/**
 * The neighbour an edge leads to from this frontier: the end NOT on it, with that end's declared kind and the frontier end it leaves
 * from. `null` when both ends are on the frontier (a same-level edge or a self-loop), which introduces no new node.
 *
 * Direction-free, and that is the rule: a resolved read returns, for an outbound ask, edges whose `to` is on the frontier too (an inverse
 * name, a symmetric label), so "outbound means `edge.to`" would pick the frontier node itself. The one neighbour rule both walks use.
 */
export function neighbourOf(
  edge: Pick<EdgeDoc, 'from' | 'to' | 'fromKind' | 'toKind'>, frontier: ReadonlySet<string>,
): { id: string; kind: RefKind | undefined; via: string } | null {
  const fromOn = frontier.has(edge.from);
  if (fromOn && frontier.has(edge.to)) return null;
  return fromOn ? { id: edge.to, kind: edge.toKind, via: edge.from } : { id: edge.from, kind: edge.fromKind, via: edge.to };
}

/** Whether a walk over `memberIds` asking `edgeLabels` follows only transitive labels: every asked label reads transitive in every member. */
export function transitiveWalk(memberIds: readonly string[], edgeLabels: readonly string[] | undefined): boolean {
  if (!edgeLabels || edgeLabels.length === 0 || memberIds.length === 0) return false;
  return memberIds.every(mid => {
    const readings = labelReadingsFor(readMetaForWrite(mid));
    return edgeLabels.every(l => readings.of(l)?.transitive === true);
  });
}
