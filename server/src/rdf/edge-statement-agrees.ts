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
 */
import type { SpaceMeta } from '@ythril-network/schema';
import { tripletsToRead } from '../brain/write-plan/edge-declared-form.js';
import { labelReadingsOfEdgeTypes } from '../spaces/schema-closure-memo.js';

/** The ends and label of an edge: as stored, or as a statement names them. */
export interface EdgeEndsAndLabel { from?: unknown; to?: unknown; label?: unknown }

/** Whether `stated` is `stored` under one of its spellings: its own, the reverse of a symmetric label, the inverse name. */
export function statesStoredEdge(meta: SpaceMeta, stored: EdgeEndsAndLabel, stated: { from: string; to: string; label: string }): boolean {
  return tripletsToRead(labelReadingsOfEdgeTypes(meta.typeSchemas?.edge), stated)
    .some(t => t.from === stored.from && t.to === stored.to && t.label === stored.label);
}
