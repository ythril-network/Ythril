/**
 * Whether switching a space's RDF off is refused for the edges it stores (Q-769), answered in the one refusal shape a switch-off takes
 * (`rdfSwitchOffRefusal`, the schema package): the relation declarations, which the planner reads from the schema, and the
 * `sameAs`/`differentFrom` edges, which only the store knows.
 *
 * ## What it prevents
 *
 * With RDF off the fixed labels are no longer declared: in a space with an edge allowlist every stored `sameAs` edge would then break the
 * schema it was written under, and in any space the walk would stop reading it symmetric. Stored edges are treated as the declarations are: the
 * switch-off is refused while they stand, naming the count per label and how to clear it.
 *
 * Two questions, two reads, so neither pays for the other's answer:
 * - a network's layer, and the answer that shows a refused switch, ask only whether ANY fixed edge exists ({@link fixedEdgesStored}): one
 *   seek of the `{label, pos, _id}` index that stops at the first, which a recompute may ask every cycle;
 * - a write that switches RDF off names the count per label ({@link storedFixedEdges}), once, bounded by the store.
 */
import { rdfSwitchOffRefusal, RDF_FIXED_LABELS } from '@ythril-network/schema/internal';
import { col, asFilter } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { CHOSEN_VERSION_ROWS } from '../brain/chosen-versions.js';
import type { EdgeDoc } from '../config/types.js';
import type { MetaUpdateRefusal } from './meta-update.js';
import { useFixedEdgeCounter } from './rdf-layer-switch.js';

/** The status a switch-off the space still uses is answered with: understood, and not storable while the causes stand. */
const SWITCH_OFF_REFUSED_STATUS = 422 as const;

/** The longest the store may spend on one of these reads, ms: a slow store ends the read, which is then a failed count and keeps the state. */
const FIXED_EDGE_READ_BOUND_MS = 10_000;

/**
 * The existence probe: any chosen edge under a fixed label (a fork row is not a second relationship, `CHOSEN_VERSION_ROWS`). `label` leads the
 * `{label, pos, _id}` index of the edges, so the probe seeks it, never scans, and reads a document only to look past a fork row: at most one in
 * the usual case (asserted from its query plan).
 */
export const FIXED_EDGE_PROBE = Object.freeze({
  labels: Object.freeze([...RDF_FIXED_LABELS]),
  projection: Object.freeze({ _id: 1 as const }),
  maxTimeMS: FIXED_EDGE_READ_BOUND_MS,
});

/** Whether the space stores a `sameAs` or `differentFrom` edge, as the store answers now. */
export async function fixedEdgesStored(spaceId: string): Promise<boolean> {
  const { labels, projection, maxTimeMS } = FIXED_EDGE_PROBE;
  const hit = await col<EdgeDoc>(spaceCollection(spaceId, 'edges'))
    .find(asFilter<EdgeDoc>({ label: { $in: [...labels] }, ...CHOSEN_VERSION_ROWS } as never), { projection: { ...projection }, maxTimeMS }).limit(1).toArray();
  return hit.length > 0;
}

/** How many edges the space stores under each fixed label, every label named (0 included). */
export async function storedFixedEdges(spaceId: string): Promise<Record<string, number>> {
  const edges = col<EdgeDoc>(spaceCollection(spaceId, 'edges'));
  // A fork row is not a second relationship: the count is of the relationships the space holds (`CHOSEN_VERSION_ROWS`).
  const counts = await Promise.all(RDF_FIXED_LABELS.map(label =>
    edges.countDocuments(asFilter<EdgeDoc>({ label, ...CHOSEN_VERSION_ROWS } as never), { maxTimeMS: FIXED_EDGE_READ_BOUND_MS })));
  return Object.fromEntries(RDF_FIXED_LABELS.map((label, i) => [label, counts[i] ?? 0]));
}

// The probe is also the one a network's ask for RDF off waits on (`rdf-layer-switch.ts`): registered here, where the store is imported.
useFixedEdgeCounter(fixedEdgesStored);

/**
 * The refusal of switching `spaceId`'s RDF off, with the `declarations` the planner found (`kind:Type.field`) and the fixed edges counted
 * now, or `null` when nothing blocks it.
 */
export async function rdfSwitchOffEdgeRefusal(spaceId: string, declarations: readonly string[]): Promise<MetaUpdateRefusal | null> {
  const refusal = rdfSwitchOffRefusal({ declarations, storedEdges: await storedFixedEdges(spaceId) });
  if (!refusal) return null;
  return { status: SWITCH_OFF_REFUSED_STATUS, body: { error: refusal.message, code: refusal.code, causes: refusal.causes } };
}
