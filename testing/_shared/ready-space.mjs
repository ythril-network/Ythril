/**
 * Wait until a new space is saved for good before config.json is edited by hand.
 *
 * The server saves a new space twice: once before it answers the create, and again a few hundred milliseconds later, when its indexes are
 * ready. A test that edits config.json in between races that second save. One of the two writes is then lost, and the test reads the loss as
 * the fault it is about: an edit that the server never saw, or a mark that looks consumed because it is gone.
 */
import { waitFor } from './wait-for.mjs';

/** `readConfig` answers config.json as it is on disk now. Throws, naming the space, when it is not ready in time. */
export const readySpace = (readConfig, spaceId) => waitFor(
  () => readConfig().spaces.find(s => s.id === spaceId)?.indexStatus === 'ready',
  60_000, 100, undefined, { what: `space '${spaceId}' to reach indexStatus=ready in config.json` },
);
