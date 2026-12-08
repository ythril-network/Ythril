/**
 * The count of a space's stored `sameAs` and `differentFrom` edges, and the warning a write that moves the RDF switch answers with (Q-1069):
 * `rdf_switched_off` or `rdf_switched_on`, built by the schema package (`rdfSwitchWarning`) from the declarations the planner found and the
 * count made here, where the store is asked.
 *
 * ## What it prevents
 *
 * - **A warning that names a count nobody made.** The count is the store's, bounded by {@link FIXED_EDGE_READ_BOUND_MS}; one that fails or
 *   runs out is no number: the row says `counted: false` and carries no `storedEdges`.
 * - **A warning that blocks.** Nothing here refuses: the switch applies whatever the count answers (bundle-275 refused it, and held a
 *   network's ask on a detached probe; both are gone).
 * - **A count told past the records area.** The package leaves `storedEdges` out for a caller who may not read records (`nameEdges`).
 */
import { RDF_FIXED_LABELS, rdfSwitchWarning, relationDeclarationsOf, type RdfSwitchWarning } from '@ythril-network/schema/internal';
import { kindHasAllowlist } from './schema-validation.js';
import { col, asFilter } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { CHOSEN_VERSION_ROWS } from '../brain/chosen-versions.js';
import { withinTimeBound } from '../util/time-bound.js';
import type { EdgeDoc, SpaceMeta } from '../config/types.js';

/** The longest the request waits for the count, ms, and the longest the store may spend on one label's count: either ends the read, which is then a count not made. */
const FIXED_EDGE_READ_BOUND_MS = 10_000;

/** How many edges the space stores under each fixed label, every label named (0 included). Throws when the store does not answer. */
export async function storedFixedEdges(spaceId: string): Promise<Record<string, number>> {
  const edges = col<EdgeDoc>(spaceCollection(spaceId, 'edges'));
  // A fork row is not a second relationship: the count is of the relationships the space holds (`CHOSEN_VERSION_ROWS`).
  const counts = await Promise.all(RDF_FIXED_LABELS.map(label =>
    edges.countDocuments(asFilter<EdgeDoc>({ label, ...CHOSEN_VERSION_ROWS } as never), { maxTimeMS: FIXED_EDGE_READ_BOUND_MS })));
  return Object.fromEntries(RDF_FIXED_LABELS.map((label, i) => [label, counts[i] ?? 0]));
}

/** What a write that moves the switch hands over: the direction, the declarations the space runs after it, and who asks. */
export interface RdfSwitchMove {
  direction: 'off' | 'on';
  declarations: readonly string[];
  /** Whether the space after the write closes its edge labels (an allowlist): a new `sameAs` then breaks it while RDF is off. */
  edgeAllowlist: boolean;
}

/** The move of a write that leaves RDF `on` (or off), read from the type schemas the space runs after it (a layer's declaration included). */
export function rdfSwitchMoveOf(on: boolean, runs: SpaceMeta['typeSchemas']): RdfSwitchMove {
  return { direction: on ? 'on' : 'off', declarations: relationDeclarationsOf(runs), edgeAllowlist: kindHasAllowlist(runs, 'edge') };
}

/**
 * The `warnings` row of a write of `spaceId` that moved the switch, or `null` when the space uses nothing of RDF (no declaration, no fixed
 * edge). The count is taken once; a failed one is said as not counted, never thrown. `nameEdges`: the caller may read the space's records.
 */
export async function rdfSwitchWarningOf(
  spaceId: string, move: RdfSwitchMove, nameEdges: boolean,
  /** The count and its bound, a parameter so a spec can hand a store that never answers: the request waits for the count at most `boundMs`. */
  count: (spaceId: string) => Promise<Record<string, number>> = storedFixedEdges, boundMs: number = FIXED_EDGE_READ_BOUND_MS,
): Promise<RdfSwitchWarning | null> {
  const storedEdges = await withinTimeBound(count(spaceId), boundMs, 'the count of stored fixed edges').catch(() => undefined);
  return rdfSwitchWarning(move.direction, {
    declarations: move.declarations, counted: storedEdges !== undefined, edgeAllowlist: move.edgeAllowlist, nameEdges,
    ...(storedEdges !== undefined ? { storedEdges } : {}),
  }, spaceId);
}
