/**
 * Wait for the background work of one space, or of one kind, the server started in THIS process: the wait a test makes instead of polling for
 * what that work leaves behind (Q-1096, bundle-446).
 *
 * ## What it prevents
 *
 * A test that needs a background job done (an audit row, a snapshot, a conversion run) polled the store on a timer for its result: run time
 * spent on the interval, and a red build on a loaded runner when the guess of the budget was short. The server holds every such job in
 * `server/src/util/background-work.ts`, so the test waits for the job itself, and a job that never ends fails the wait naming its kind, key
 * and age rather than "timed out".
 *
 * ## What it holds inside
 *
 * - **A filter.** A wait with neither `space` nor `kind` is refused: everything running in the process is the shutdown's question, and a test
 *   that waited for it would wait for every other test's work too.
 * - **A bound.** `timeout` defaults to `waitFor`'s 15 s; the module requires one on every wait.
 * - **The timing log.** Each wait is recorded through `recordWait` (`wait-for.mjs`), so the setup, waits and work split of the timing report
 *   sees it as it sees a `waitFor`.
 *
 * It imports the BUILT module (`server/dist`), the same instance the app the test drives runs. A test that imports `server/src` gets a
 * second instance whose registry is empty: such a test cannot use this helper.
 */
import { recordWait } from './wait-for.mjs';

const MODULE = '../../server/dist/util/background-work.js';

/**
 * @param {{ space?: string, kind?: string | readonly string[] }} filter the LOCAL space id the work is about, a kind, or both
 * @param {{ what: string, timeout?: number }} options `what` names the wait in the timing log and the failure
 * @returns {Promise<void>} resolves when no matching work runs; rejects with `BackgroundStillRunning` naming each pending job
 */
export async function backgroundSettled({ space, kind } = {}, { what, timeout = 15_000 } = {}) {
  if (space === undefined && kind === undefined) {
    throw new TypeError(`backgroundSettled(${what ? `'${what}'` : ''}) names neither a space nor a kind: name a space or a kind; everything running is the shutdown's wait`);
  }
  const { untilBackgroundSettled } = await import(MODULE);
  const filter = { ...(space !== undefined ? { key: space } : {}), ...(kind !== undefined ? { kind } : {}) };
  const start = Date.now();
  try {
    await untilBackgroundSettled(filter, timeout);
  } catch (error) {
    recordWait({ what, ms: Date.now() - start, held: false });
    throw error;
  }
  recordWait({ what, ms: Date.now() - start, held: true });
}
