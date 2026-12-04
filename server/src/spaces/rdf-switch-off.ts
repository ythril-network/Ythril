/**
 * Whether switching a space's RDF off is refused for the edges it stores (Q-769, owner 2026-12-03), answered in the one refusal shape a
 * switch-off takes (`rdfSwitchOffRefusal`, the schema package): the relation declarations, which the planner reads from the schema, and the
 * `sameAs`/`differentFrom` edges, which only the store knows.
 *
 * ## What it prevents
 *
 * With RDF off the fixed labels are no longer declared: in a space with an edge allowlist every stored `sameAs` edge would then break the
 * schema it was written under, and in any space the walk would stop reading it symmetric. The owner treats stored edges as the declarations
 * are treated: the switch-off is refused while they stand, naming the count per label and how to clear it. One indexed count per fixed
 * label (`label` leads an edges index), asked only by a write that switches RDF off.
 */
import { rdfSwitchOffRefusal, RDF_FIXED_LABELS } from '@ythril-network/schema/internal';
import { col, asFilter } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { CHOSEN_VERSION_ROWS } from '../brain/chosen-versions.js';
import type { EdgeDoc } from '../config/types.js';
import type { MetaUpdateRefusal } from './meta-update.js';
import { useFixedEdgeCounter } from './rdf-layer-switch.js';

/** The status a switch-off the space still uses is answered with: understood, and not storable while the causes stand. */
// (The count is also the one a network's ask for RDF off waits on, `rdf-layer-switch.ts`: registered below, where the store is imported.)
const SWITCH_OFF_REFUSED_STATUS = 422 as const;

/** How many edges the space stores under each fixed label, every label named (0 included). */
export async function storedFixedEdges(spaceId: string): Promise<Record<string, number>> {
  const edges = col<EdgeDoc>(spaceCollection(spaceId, 'edges'));
  // A fork row is not a second relationship: the count is of the relationships the space holds (`CHOSEN_VERSION_ROWS`).
  const counts = await Promise.all(RDF_FIXED_LABELS.map(label => edges.countDocuments(asFilter<EdgeDoc>({ label, ...CHOSEN_VERSION_ROWS } as never))));
  return Object.fromEntries(RDF_FIXED_LABELS.map((label, i) => [label, counts[i] ?? 0]));
}

useFixedEdgeCounter(storedFixedEdges);

/**
 * The refusal of switching `spaceId`'s RDF off, with the `declarations` the planner found (`kind:Type.field`) and the fixed edges counted
 * now, or `null` when nothing blocks it.
 */
export async function rdfSwitchOffEdgeRefusal(spaceId: string, declarations: readonly string[]): Promise<MetaUpdateRefusal | null> {
  const refusal = rdfSwitchOffRefusal({ declarations, storedEdges: await storedFixedEdges(spaceId) });
  if (!refusal) return null;
  return { status: SWITCH_OFF_REFUSED_STATUS, body: { error: refusal.message, code: refusal.code, causes: refusal.causes } };
}
