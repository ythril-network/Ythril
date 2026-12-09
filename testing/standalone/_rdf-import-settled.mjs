/**
 * Wait for the RDF import work the server started in this process, then hold a condition once: the wait an RDF import test makes instead of
 * polling for the act's end, the removal of its folder or a sweep's last step (Q-1096 S4, bundle-446).
 *
 * ## What it prevents
 *
 * An import test polled the store or the data root on a timer until the act had ended and its folder was gone: run time spent on the
 * interval, and a red build on a loaded runner when the budget was guessed short. The server holds every space act (`space-act`, its
 * follow-up that removes the import's folder included) and the import's sweeps (`rdf-import-sweep`) as background work, so a test waits for
 * that work itself, then reads what it left once. A condition that does not hold then is work the server started untracked, and the
 * failure says so.
 *
 * It waits by kind, not by space: an import's sweeps belong to the instance, and the cases of one file run one after another.
 */
import assert from 'node:assert/strict';
import { backgroundSettled } from '../_shared/background-settled.mjs';

/** The kinds of background work an RDF import starts: its act (and the act's follow-up) and its sweeps. */
export const RDF_IMPORT_WORK = Object.freeze(['space-act', 'rdf-import-sweep']);

/**
 * Wait until the server's RDF import work has settled, then assert `holds` once.
 *
 * @param {string} what names the wait in the timing log and the failure
 * @param {() => boolean | Promise<boolean>} holds the condition the work leaves behind
 * @param {number} [timeout] the bound on the wait, in ms
 */
export async function importWorkSettled(what, holds, timeout = 30_000) {
  await backgroundSettled({ kind: RDF_IMPORT_WORK }, { what, timeout });
  assert.ok(await holds(), `${what}: did not hold once the server's RDF import work settled, so that work was started untracked`);
}
