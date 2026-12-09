/**
 * Wait for the conversion work a schema change starts in a space: the wait a conversion test makes instead of polling the run document
 * (Q-1096 S3, bundle-446).
 *
 * ## What it prevents
 *
 * A test of a conversion run polled the run document on a timer until it read `complete`: run time spent on the interval, and a red build on a
 * loaded runner when the budget was guessed short. The server holds the run's passes, a rerun queued behind a pass, the unit-stamp start that
 * starts a run and the restamp of the converted quantities as background work keyed by the space, so a test waits for that work itself, then
 * reads what it left once. A run still `running` then is one the server started untracked, and the test says so.
 *
 * ## Why a module of its own
 *
 * `_schema-convert.mjs` and `_schema-doors.mjs` both need it, and neither may import the other: `_schema-convert.mjs` reaches `_b81c-door.mjs`,
 * which sets `CONFIG_PATH` when it is imported, and would move the instance `_schema-doors.mjs` boots. This file imports nothing that does.
 */
import { backgroundSettled } from '../_shared/background-settled.mjs';

/**
 * The kinds of background work a schema change starts in a space (`server/src/util/background-work.ts`): the conversion run (its passes and a
 * coalesced rerun), the unit-stamp start that starts one, and the restamp of the converted quantities.
 */
export const CONVERSION_KINDS = Object.freeze(['schema-convert', 'unit-stamp', 'converted-restamp']);

/**
 * Wait until the conversion work the server started in `space` has settled, a run a unit-stamp start began and a rerun queued behind a pass
 * included. It reads nothing; the caller reads what the work left, once, and asserts it.
 *
 * @param {string} space the LOCAL space id
 * @param {{ what?: string, timeout?: number }} [options] `what` names the wait in the timing log and the failure
 */
export function conversionSettled(space, { what = `the conversion work of ${space}`, timeout } = {}) {
  return backgroundSettled({ space, kind: CONVERSION_KINDS }, { what, ...(timeout !== undefined ? { timeout } : {}) });
}
