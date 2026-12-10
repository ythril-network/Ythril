/**
 * The edge labels no declared inverse name may take (Q-765): the labels the server writes (`SERVER_WRITTEN_EDGE_LABELS`) and the synthetic
 * link labels a traversal reads (`chrono.memoryIds` and its siblings). An inverse read under one of them would be read as the server's or
 * the link's edge backwards. The schema package reads no instance, so the server hands this set to it at every save door, at both arrival
 * doors and to the label-readings memo. The list is the schema package's (`RESERVED_EDGE_LABELS`), where the editor reads it too (Q-778: a
 * reserved label is neither end of a label hierarchy, and the editor marks it as the save refuses it); `a-reserved-edge-label-has-one-list`
 * holds its link labels equal to the link table (`brain/link-labels.ts`), which this leaf never imports (the link reader's database graph).
 */
import { SERVER_WRITTEN_EDGE_LABELS, RESERVED_EDGE_LABELS } from '@ythril-network/schema/internal';

/**
 * Edge labels the SERVER itself writes, which an allowlist permits without naming them (the rule is spelled at `schema-validation.ts`, which
 * re-exports this name). Declared in the schema package; kept minimal.
 */
export { SERVER_WRITTEN_EDGE_LABELS };

/** The reserved edge names: the server-written labels and the link labels. */
export function reservedEdgeNames(): ReadonlySet<string> {
  return RESERVED_EDGE_LABELS;
}
