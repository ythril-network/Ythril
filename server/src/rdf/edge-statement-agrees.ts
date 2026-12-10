/**
 * Whether a statement of an edge is a statement of one STORED edge: the one reader the RDF translation asks when an edge's address (the space's own,
 * or a source address the edge keeps) is stated with ends and a label.
 *
 * ## What it prevents
 *
 * - **A re-import refused for what the edge is.** A relationship is stored once, in one orientation, and the file may state it from either end of a
 *   symmetric label or under the inverse name (`spellingsOf`, `edge-declared-form.ts`). Comparing the ends and the label as spelled refused the second
 *   import of a file whose reifier states `b knows a` of the edge stored as `a knows b` (`contradicting-kind`, D3 of the final review).
 * - **A guess between two edges.** Only the stored edge's own spellings agree: an address held by an edge of other ends or another label still contradicts.
 * - **The other row of one relationship written.** A relationship can be stored as two rows (06h); a statement at one row's address in the other spelling is
 *   turned into that row's own ends and label ({@link endsOfStoredEdge}) and carries the row's id (`import-plan.ts`: `edgeId`), so the planner, which finds an
 *   edge by its triplet, finds that row and not the other row of the relationship, whatever the label's declared form (M12-1).
 */
import type { SpaceMeta } from '@ythril-network/schema';
import { tripletsToRead } from '../brain/write-plan/edge-declared-form.js';
import { labelReadingsOfEdgeTypes } from '../spaces/schema-closure-memo.js';
import { isRefKind, type RefKind } from '../config/types-knowledge.js';
import { edgeEndpointKind } from '../brain/entity-refs.js';

/** The ends and label of an edge: as stored, or as a statement names them (a stored edge also holds the kinds of its ends, none for an entity). */
export interface EdgeEndsAndLabel { from?: unknown; to?: unknown; label?: unknown; fromKind?: unknown; toKind?: unknown }

/** Whether `stated` is `stored` under one of its spellings: its own, the reverse of a symmetric label, the inverse name. */
export function statesStoredEdge(meta: SpaceMeta, stored: EdgeEndsAndLabel, stated: { from: string; to: string; label: string }): boolean {
  return tripletsToRead(labelReadingsOfEdgeTypes(meta.typeSchemas?.edge), stated)
    .some(t => t.from === stored.from && t.to === stored.to && t.label === stored.label);
}

/**
 * The ends, the kinds of the ends and the label of the stored edge `stored`, as an operation states them: what a statement of that edge (in whatever
 * spelling) is turned into once it agrees with it ({@link statesStoredEdge}), so the planner's lookup by triplet finds THAT row and no other row of the
 * same relationship (M11-1: one relationship stored as two rows, `a knows b` and `b knows a`, 06h "Rows stored before the declaration"). A stored edge holds
 * no kind for an entity end.
 */
export function endsOfStoredEdge(stored: EdgeEndsAndLabel): { from: string; fromKind: RefKind; to: string; toKind: RefKind; label: string } {
  const kind = (k: unknown): RefKind => edgeEndpointKind(isRefKind(k) ? k : undefined);
  return { from: String(stored.from), fromKind: kind(stored.fromKind), to: String(stored.to), toKind: kind(stored.toKind), label: String(stored.label) };
}
