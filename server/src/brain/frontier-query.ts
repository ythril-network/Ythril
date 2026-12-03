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
 */

import type { LinkInclusion } from './link-frontier.js';
import { CHOSEN_VERSION_ROWS } from './chosen-versions.js';
import { readMetaForWrite } from '../spaces/schema-stamp.js';
import { labelReadingsFor } from '../spaces/schema-closure-memo.js';
import type { EdgeDoc } from '../config/types.js';
import type { RefKind } from '../config/types-knowledge.js';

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
  const labelOf = (c: EdgeClause) => (c.labels === null ? {} : { label: { $in: [...c.labels] } });
  const [first, second] = resolved.clauses;
  if (first === undefined) throw new Error('frontierEdgeQuery: a resolved narrowing holds no clause');
  if (second === undefined) return { spaceId, [first.side]: { $in: frontier }, ...labelOf(first), ...CHOSEN_VERSION_ROWS };
  // One label set on both sides is today's shape exactly, the label beside the `$or`; two sets put each inside its branch.
  if (sameLabels(first.labels, second.labels)) {
    return { spaceId, $or: [{ from: { $in: frontier } }, { to: { $in: frontier } }], ...labelOf(first), ...CHOSEN_VERSION_ROWS };
  }
  return {
    spaceId,
    $or: [{ [first.side]: { $in: frontier }, ...labelOf(first) }, { [second.side]: { $in: frontier }, ...labelOf(second) }],
    ...CHOSEN_VERSION_ROWS,
  };
}

/** One side of a resolved read: edges whose `side` is on the frontier, under `labels` (`null`: every label). */
export interface EdgeClause {
  readonly side: 'from' | 'to';
  readonly labels: readonly string[] | null;
}

/** The stored form of an edge answered under another name: its stored label and ends. */
export interface StoredAs {
  readonly label: string;
  readonly from: string;
  readonly to: string;
}

/** An edge as a walk is handed it: the stored edge, or the edge under the asked name with `storedAs` beside it. */
export type AnsweredEdge = EdgeDoc & { storedAs?: StoredAs };

/**
 * A narrowing resolved against one space's label readings: the clauses of its read (one or two, at most one per side, the `from` side
 * first, which is the order the walk sorts its reads in: `edgeReadOrder`), the stored labels answered under an asked name (`answerAs`), and a key two
 * resolutions share exactly when they read and answer alike. Only {@link resolveNarrowing} makes one.
 */
export interface ResolvedNarrowing {
  readonly spaceId: string;
  readonly clauses: readonly EdgeClause[];
  readonly answerAs: ReadonlyMap<string, string>;
  readonly key: string;
}

/** The resolutions `resolveNarrowing` made: a hand-built one could name clauses no reading gives. */
const made = new WeakSet<object>();

function sameLabels(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every(l => b.includes(l));
}

/**
 * Resolve what a walk asked for against what `spaceId`'s schema declares, once per member space before the hop loop.
 *
 * For each asked label L on each walked side: L itself; a symmetric L on the other side too; an inverse name L as its stored label on the
 * other side; and a declared label L's inverse name on the other side (rows stored under that name before the declaration). With no labels
 * asked, every label on each walked side, and on a one-way walk the symmetric labels on the other. A space that declares nothing resolves to
 * exactly the read it made before. The readings come from the per-schema-version memo: no document is read here.
 */
export function resolveNarrowing(spaceId: string, narrowing: TraverseNarrowing | undefined): ResolvedNarrowing {
  const readings = labelReadingsFor(readMetaForWrite(spaceId));
  const direction = narrowing?.direction ?? 'both';
  const sides: Array<'from' | 'to'> = direction === 'outbound' ? ['from'] : direction === 'inbound' ? ['to'] : ['from', 'to'];
  const other = (s: 'from' | 'to'): 'from' | 'to' => (s === 'from' ? 'to' : 'from');
  const bySide = new Map<'from' | 'to', string[] | null>();
  const add = (side: 'from' | 'to', label: string | null): void => {
    const held = bySide.get(side);
    if (label === null) { bySide.set(side, null); return; }
    if (held === null) return;
    if (held === undefined) bySide.set(side, [label]);
    else if (!held.includes(label)) held.push(label);
  };
  const asked = [...new Set(narrowing?.edgeLabels ?? [])];
  const answerAs = new Map<string, string>();
  if (asked.length === 0) {
    for (const s of sides) add(s, null);
    if (sides.length === 1) for (const l of readings.symmetricLabels()) add(other(sides[0]!), l);
  } else {
    for (const l of asked) {
      const reading = readings.of(l);
      const inverse = reading && !reading.flipped ? readings.inverseNameOf(l) : undefined;
      for (const s of sides) {
        add(s, l);
        if (reading?.symmetric) add(other(s), l);
        if (reading?.flipped) add(other(s), reading.stored);
        if (inverse !== undefined) add(other(s), inverse);
      }
      // Answered under the asked name unless the stored name was asked too: then the edge answers as stored.
      if (reading?.flipped && !asked.includes(reading.stored)) answerAs.set(reading.stored, l);
      if (inverse !== undefined && !asked.includes(inverse)) answerAs.set(inverse, l);
    }
  }
  const clauses: EdgeClause[] = (['from', 'to'] as const)
    .filter(s => bySide.has(s))
    .map(s => ({ side: s, labels: bySide.get(s) ?? null }));
  const key = JSON.stringify([clauses, [...answerAs]]);
  const resolved: ResolvedNarrowing = Object.freeze({ spaceId, clauses: Object.freeze(clauses), answerAs, key });
  made.add(resolved);
  return resolved;
}

/** The index of the first clause `edge` matches on this frontier, or -1: the predicate {@link frontierEdgeQuery} states, in memory. */
export function clauseOf(edge: EdgeDoc, frontier: ReadonlySet<string>, resolved: ResolvedNarrowing): number {
  return resolved.clauses.findIndex(c => frontier.has(edge[c.side]) && (c.labels === null || c.labels.includes(edge.label)));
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

/**
 * The edge as the walk answers it: under the asked name when that name reads the stored label backwards (`answerAs`), its ends and their
 * kinds swapped and `storedAs` naming the stored row; otherwise the stored edge itself. A copy, never the stored object changed.
 */
export function answeredEdge<E extends EdgeDoc>(edge: E, resolved: ResolvedNarrowing): E & { storedAs?: StoredAs } {
  const asked = resolved.answerAs.get(edge.label);
  if (asked === undefined) return edge;
  const out: E & { storedAs?: StoredAs } = {
    ...edge, label: asked, from: edge.to, to: edge.from, storedAs: { label: edge.label, from: edge.from, to: edge.to },
  };
  delete out.fromKind;
  delete out.toKind;
  if (edge.toKind !== undefined) out.fromKind = edge.toKind;
  if (edge.fromKind !== undefined) out.toKind = edge.fromKind;
  return out;
}

/** Whether a walk over `memberIds` asking `edgeLabels` follows only transitive labels: every asked label reads transitive in every member. */
export function transitiveWalk(memberIds: readonly string[], edgeLabels: readonly string[] | undefined): boolean {
  if (!edgeLabels || edgeLabels.length === 0 || memberIds.length === 0) return false;
  return memberIds.every(mid => {
    const readings = labelReadingsFor(readMetaForWrite(mid));
    return edgeLabels.every(l => readings.of(l)?.transitive === true);
  });
}
