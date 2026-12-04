/**
 * What this instance knows of the fixed edges a space stores, for the one question a network's layer cannot ask the database: may RDF be
 * switched OFF here (Q-769, slice 1 review F3)?
 *
 * ## What it prevents
 *
 * A layer carries `rdf.enabled`, and the effective meta is rebuilt synchronously, from the config alone. The switch-off refusal counts the
 * `sameAs` and `differentFrom` edges the space stores, which only the store knows, so a layer's ask for RDF off was applied past them. The
 * count is taken here, detached and bounded to one indexed count per fixed label, and what it found is read synchronously by the recompute
 * (`fixedEdgesHeldOf`): a space not counted yet is read as holding them, so an ask is never applied on a guess, and the count that settles
 * it recomputes the space once, applying the ask when nothing blocks it. A network's layer is re-read every cycle, so a standing offer is
 * counted again (`storeNetworkLayer`) and a switch that stops being blocked applies by itself.
 *
 * The answer is local state, kept in memory and not written anywhere: a restart reads "not counted" and counts again at the next layer.
 */
import { log, peerText } from '../util/log.js';

/** How many fixed edges a space stores under each fixed label. */
type FixedEdgeCounter = (spaceId: string) => Promise<Record<string, number>>;

const counted = new Map<string, boolean>();
const running = new Set<Promise<void>>();
/** The count, or a throw naming what was never wired: an ask for RDF off is then said as not counted and stays refused, never applied on a guess. */
let counter: FixedEdgeCounter = () => { throw new Error('the count of stored fixed edges was never wired (useFixedEdgeCounter): spaces/rdf-switch-off.ts is not loaded'); };

/**
 * The count of the stored edges, given by the module that holds the store (`rdf-switch-off.ts`, which registers it as it loads): this module is
 * read by the effective-meta recompute, which sits in the server's largest import cycle, and importing the store here would join the cycle
 * with everything the store imports.
 */
export function useFixedEdgeCounter(count: FixedEdgeCounter): void {
  counter = count;
}

/** Whether `spaceId` stored fixed edges when they were last counted, or `undefined` while they have not been. */
export function fixedEdgesHeldOf(spaceId: string): boolean | undefined {
  return counted.get(spaceId);
}

/**
 * Count the fixed edges of `spaceId` (detached) and, when the answer settles, call `then` (the recompute that applies the switch). A failed count
 * is said once per space and leaves the answer as it was: the switch then stays refused as held, never applied on a guess.
 */
export function refreshFixedEdges(spaceId: string, then: () => void): void {
  const run: Promise<void> = Promise.resolve().then(() => counter(spaceId))
    .then((edges) => { counted.set(spaceId, Object.values(edges).some(n => n > 0)); })
    .catch((err: unknown) => {
      log.warn(`could not count the sameAs and differentFrom edges of space '${peerText(spaceId)}', so a network's ask to switch its RDF off stays refused: ${peerText(err instanceof Error ? err.message : String(err))}`);
    })
    .then(() => { if (counted.has(spaceId)) then(); })
    .catch((err: unknown) => { log.warn(`applying a network's RDF switch to space '${peerText(spaceId)}' failed: ${peerText(err instanceof Error ? err.message : String(err))}`); })
    .finally(() => { running.delete(run); });
  running.add(run);
}

/** Resolves when every count started so far has settled and its recompute ran: what a test of its own layer waits for. */
export async function edgeChecksSettled(): Promise<void> {
  while (running.size > 0) await Promise.all([...running]);
}
