/**
 * The edge labels no declared inverse name may take (Q-765): the labels the server writes (`SERVER_WRITTEN_EDGE_LABELS`) and the synthetic
 * link labels a traversal reads (`chrono.memoryIds` and its siblings). An inverse read under one of them would be read as the server's or
 * the link's edge backwards. The schema package reads no instance, so the server hands this set to it at every save door, at both arrival
 * doors and to the label-readings memo. The link labels are read from their leaf (`brain/link-labels.ts`), never from the link reader,
 * whose database graph would pull every door that asks into one import cycle.
 */
import { SERVER_WRITTEN_EDGE_LABELS } from './schema-validation.js';
import { LINK_TARGETS, linkLabelOf, type LinkFromKind } from '../brain/link-labels.js';

let reserved: ReadonlySet<string> | undefined;

/** The reserved edge names, built on first ask. */
export function reservedEdgeNames(): ReadonlySet<string> {
  reserved ??= new Set([
    ...SERVER_WRITTEN_EDGE_LABELS,
    ...(Object.entries(LINK_TARGETS) as [LinkFromKind, readonly string[]][]).flatMap(([kind, targets]) =>
      targets.map(to => linkLabelOf(kind, to as Parameters<typeof linkLabelOf>[1]))),
  ]);
  return reserved;
}
