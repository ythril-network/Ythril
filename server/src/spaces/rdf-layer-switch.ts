/**
 * The count of stored fixed edges a network's layer waits on, for the one question it cannot ask the database: may RDF be switched OFF here
 * (Q-769)?
 *
 * ## What it prevents
 *
 * A layer carries `rdf.enabled`, and the effective meta is rebuilt synchronously, from the config alone. The switch-off refusal looks for the
 * `sameAs` and `differentFrom` edges the space stores, which only the store knows, so a layer's ask for RDF off was once applied past them. The
 * first answer kept the result in memory, and that memory misled in three ways: a stored edge written after an old "none" was never seen, a
 * count that failed left the old "none" in place, and after a restart the empty memory read as a cause and turned an applied switch-off back on.
 * So nothing is kept. The decision never reads an earlier answer: while the asked switch differs from what the space runs, the space keeps what
 * it runs, and the ask applies only on the answer of a probe made for it, read by the recompute that probe starts.
 *
 * A probe is an existence check (`fixedEdgesStored`), detached. One that fails is said once per space and leaves the state and the offer as they
 * are; the next layer read, or the next recompute that sees the difference, asks again.
 */
import { log, peerText } from '../util/log.js';
import { SAY_ONCE_WINDOW_MS, warnOnce } from '../util/warn-once.js';

/** Whether the space stores a `sameAs` or `differentFrom` edge, as the store answers now. */
type FixedEdgeProbe = (spaceId: string) => Promise<boolean>;

const running = new Map<string, Promise<void>>();
/** One line per space and failure kind: a probe that fails every cycle is one piece of news. */
const said = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });
/** The probe, or a throw naming what was never wired: an ask for RDF off is then said as not counted and stays refused, never applied on a guess. */
let probe: FixedEdgeProbe = () => { throw new Error('the probe of stored fixed edges was never wired (useFixedEdgeCounter): spaces/rdf-switch-off.ts is not loaded'); };

/**
 * The probe of the stored edges, given by the module that holds the store (`rdf-switch-off.ts`, which registers it as it loads): this module is
 * read by the effective-meta recompute, which sits in the server's largest import cycle, and importing the store here would join the cycle with
 * everything the store imports.
 */
export function useFixedEdgeCounter(count: FixedEdgeProbe): void {
  probe = count;
}

/**
 * Ask whether `spaceId` stores fixed edges now (detached) and call `then` with the answer: the recompute that applies the switch when none is
 * stored. A probe already running for the space is that question, so no second one starts. A failed probe, or a `then` that throws, is said once
 * per space and changes nothing.
 */
export function askFixedEdges(spaceId: string, then: (fixedEdgesHeld: boolean) => void): void {
  if (running.has(spaceId)) return;
  const run: Promise<void> = Promise.resolve().then(() => probe(spaceId)).then(
    (held) => {
      said.forget(`count:${spaceId}`);
      try {
        then(held);
      } catch (err: unknown) {
        said(`apply:${spaceId}`, () => log.warn(`applying a network's RDF switch to space '${peerText(spaceId)}' failed: ${peerText(err instanceof Error ? err.message : String(err))}`));
      }
    },
    (err: unknown) => {
      said(`count:${spaceId}`, () => log.warn(`could not count the sameAs and differentFrom edges of space '${peerText(spaceId)}', so a network's ask to switch its RDF off stays refused: ${peerText(err instanceof Error ? err.message : String(err))}`));
    },
  ).finally(() => { running.delete(spaceId); });
  running.set(spaceId, run);
}

/** Resolves when every probe started so far has settled and its recompute ran: what a test of its own layer waits for. */
export async function edgeChecksSettled(): Promise<void> {
  while (running.size > 0) await Promise.all([...running.values()]);
}
