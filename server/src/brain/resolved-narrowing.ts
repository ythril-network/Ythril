/**
 * The shape of a resolved narrowing (Q-766), and the two pure questions every edge read asks of one: which clause an edge is read
 * through, and how an edge answers under the asked name.
 *
 * ## Why its own module
 *
 * `frontier-query.ts` resolves a narrowing against a space's schema, so it reads the schema (`schema-stamp.ts`). `walk-reads.ts` only
 * matches and answers edges, and modules inside the server's largest import cycle read through it (the by-id reads, the endpoint names):
 * importing the resolver there pulled the walk's reads into that cycle. This leaf imports types only, so a reader of edges asks these two
 * questions without reaching the schema. `frontier-query.ts` re-exports both; resolving stays there, and only it makes a narrowing.
 */
import type { EdgeDoc } from '../config/types.js';
import { CHOSEN_VERSION_ROWS } from './chosen-versions.js';
import type { ValidityAt } from './edge-validity.js';

/**
 * The Mongo predicate for edges touching `frontier` on EITHER side under one label set (`null`: every label), a fork row excluded: the shape
 * `frontierEdgeQuery` writes when both sides read the same labels, and the one the identity walk reads its symmetric fixed labels by (Q-774)
 * from inside the server's largest import cycle, where the resolver may not be imported. One builder, so the fork clause cannot be dropped.
 */
export function eitherSideEdgeQuery(spaceId: string, frontier: readonly string[], labels: readonly string[] | null): Record<string, unknown> {
  return { spaceId, $or: [{ from: { $in: [...frontier] } }, { to: { $in: [...frontier] } }], ...(labels === null ? {} : { label: { $in: [...labels] } }), ...CHOSEN_VERSION_ROWS };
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
 * How a stored label answers, by the side of the read that reached it (the clause's side: the edge's end on the frontier): under that
 * name, or `null` as stored. Keyed by side (Q-778, A3), because one stored label may be read on one side as itself (a sub-label of an asked
 * label) and on the other as an asked inverse name: a row answers under the inverse name only when that name put it on the side it was read on.
 */
export type AnswerSides = Readonly<Partial<Record<'from' | 'to', string | null>>>;

/**
 * A narrowing resolved against one space's label readings: the clauses of its read (one or two, at most one per side, the `from` side
 * first, which is the order the walk sorts its reads in: `edgeReadOrder`), the stored labels answered under an asked name (`answerAs`),
 * and a key two resolutions share exactly when they read and answer alike. Only `resolveNarrowing` (`frontier-query.ts`) makes one.
 */
export interface ResolvedNarrowing {
  readonly spaceId: string;
  readonly clauses: readonly EdgeClause[];
  readonly answerAs: ReadonlyMap<string, AnswerSides>;
  /** The moment or window whose edges the walk follows (Q-878), or `null` for every period. Part of `key`: two walks at two moments share no read. */
  readonly at: ValidityAt | null;
  readonly key: string;
}

/** The index of the first clause `edge` matches on this frontier, or -1: the predicate `frontierEdgeQuery` states, in memory. */
export function clauseOf(edge: EdgeDoc, frontier: ReadonlySet<string>, resolved: ResolvedNarrowing): number {
  // A plain loop, not `findIndex` with a closure: asked once per row of every frontier read, so the closure was the walk's own cost.
  const { clauses } = resolved;
  for (let i = 0; i < clauses.length; i++) {
    const c = clauses[i]!;
    if (frontier.has(edge[c.side]) && (c.labels === null || c.labels.includes(edge.label))) return i;
  }
  return -1;
}

/**
 * The name a stored label answers under, read through `frontier` (the side of the first clause the edge matches, as {@link clauseOf} reads
 * it). Without a frontier only a label that answers alike on every side it is read on is answered; one that answers by side throws, so a
 * reader that drops the frontier cannot answer a row under a name its side never asked.
 */
function askedNameOf(edge: EdgeDoc, sides: AnswerSides, resolved: ResolvedNarrowing, frontier: ReadonlySet<string> | undefined): string | null {
  if (frontier !== undefined) {
    const side = resolved.clauses[clauseOf(edge, frontier, resolved)]?.side;
    return side === undefined ? null : sides[side] ?? null;
  }
  const names = new Set(Object.values(sides));
  if (names.size > 1) throw new Error(`answeredEdge: ${JSON.stringify(edge.label)} answers by the side it is read on; hand in the frontier`);
  return [...names][0] ?? null;
}

/**
 * The edge as the walk answers it: under the asked name when that name reads the stored label backwards on the side the edge was read
 * through (`answerAs`), its ends and their kinds swapped and `storedAs` naming the stored row; otherwise the stored edge itself. A copy,
 * never the stored object changed.
 */
export function answeredEdge<E extends EdgeDoc>(edge: E, resolved: ResolvedNarrowing, frontier?: ReadonlySet<string>): E & { storedAs?: StoredAs } {
  const sides = resolved.answerAs.get(edge.label);
  if (sides === undefined) return edge;
  const asked = askedNameOf(edge, sides, resolved, frontier);
  if (asked === null) return edge;
  const out: E & { storedAs?: StoredAs } = {
    ...edge, label: asked, from: edge.to, to: edge.from, storedAs: { label: edge.label, from: edge.from, to: edge.to },
  };
  delete out.fromKind;
  delete out.toKind;
  if (edge.toKind !== undefined) out.fromKind = edge.toKind;
  if (edge.fromKind !== undefined) out.toKind = edge.fromKind;
  return out;
}
