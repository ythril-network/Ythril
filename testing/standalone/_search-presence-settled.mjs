/**
 * Wait until every search-index presence reconcile the server queued on a space's collections has finished: the wait a search-index test makes
 * after a write, a delete or an init (Q-1096 S5, bundle-446).
 *
 * ## What it prevents
 *
 * The reconciles were held by the presence module's own per-collection chain, read through an export of its own that waited without a bound:
 * a reconcile that hung held the test until the runner's timeout, naming nothing. The server now holds each reconcile as background work keyed
 * by its space (`server/src/util/background-work.ts`), so the wait is bounded and a hung one is named by kind, space and age.
 *
 * A reconcile a delete arms on a timer (the delayed emptiness check) is the timer's until it fires: `checkEmptinessNow` runs it at once.
 */
import { backgroundSettled } from '../_shared/background-settled.mjs';

/**
 * @param {string} space the LOCAL space id
 * @param {{ timeout?: number }} [options] the bound; a reconcile that waits for an index to become ready can take a while
 */
export function searchPresenceSettled(space, { timeout = 60_000 } = {}) {
  return backgroundSettled({ space, kind: 'search-presence' }, { what: `the search-index presence reconciles of '${space}'`, timeout });
}
