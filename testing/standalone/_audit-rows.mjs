/**
 * The audit rows a step left, read once the writer has finished — the question "what did this act audit", asked once for every -db test
 * that asks it.
 *
 * ## Why a module
 *
 * `logAuditEntry` is fire-and-forget and its inserts run concurrently on the pool, so a row written after another can land first and a
 * row written by the act under test can land after the test's read. Each test that counted rows waited for its own reason (a sleep, a
 * barrier row, a count that held still), and a count read too early is a pass for "nothing was audited". The server holds every audit
 * insert as background work of kind `audit-row` (`server/src/util/background-work.ts`, Q-1096); this waits for those to settle, then reads.
 *
 * ## What it does not do
 *
 * It does not wait for a write that has not STARTED: an act that writes its row after an await of its own must have been awaited by the
 * caller first. A test that asserts a row is ABSENT awaits the act, then reads here.
 */
import { backgroundSettled } from '../_shared/background-settled.mjs';

/**
 * Every row of `audit_log` matching `filter`, oldest first, once no audit insert this process started is still running.
 *
 * @param {{ getDb: () => import('mongodb').Db }} mongo  the harness module `openTestMongo` returned
 * @param {object} [filter]
 */
export async function auditRowsOf(mongo, filter = {}) {
  await untilAuditWritesLanded();
  return mongo.getDb().collection('audit_log').find(filter).sort({ timestamp: 1 }).toArray();
}

/**
 * Resolve once no audit insert this process started is still running (the background work of kind `audit-row` has settled); throw naming
 * each insert still running when the bound passes. Every reader of audit rows waits here first: a reader that stops at "a row of this
 * operation exists" takes a row an EARLIER step left for the one it asked about, and reads before its own insert lands (CI run
 * 41329371938: an import act's failed-completion row, read while the earlier test's row stood).
 */
export async function untilAuditWritesLanded() {
  await backgroundSettled({ kind: 'audit-row' }, { what: 'the audit inserts on the wire' });
}
