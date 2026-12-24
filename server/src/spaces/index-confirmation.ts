/**
 * Confirm that the search indexes of the spaces whose init landed reach ready, in the background and a few spaces at a time, and confirm a
 * space whose confirmation was deferred again once database search returns.
 *
 * Its own module, out of `lifecycle.ts`, which hands it the ids of the spaces it initialised or created: the confirmation is a walk with its
 * own step, bound and summary line, and asks nothing of the lifecycle but those ids. Each confirmation is held as `index-confirm` background
 * work of every space it confirms (`util/background-work.ts`), so a test and the shutdown wait for it instead of polling `indexStatus`.
 */
import { getConfig } from '../config/loader.js';
import { envInt } from '../config/env-num.js';
import { log, peerList } from '../util/log.js';
import { holdInBackground } from '../util/background-work.js';
import { eachSpace } from '../util/housekeeping-walk.js';
import { declareStep } from '../util/housekeeping-signals.js';
import { finalizeSpaceIndexReady } from './vector-index.js';
import { reconcileSpaceSearchIndexes } from './search-index-presence.js';
import { afterSearchUp } from './search-readiness.js';

/**
 * How long the background pass waits for one space's indexes, in ms.
 *
 * Ten minutes, not the 60 seconds the boot path used. The old ceiling existed because boot was blocked
 * on it, so it had to be short — and being short is exactly why it always expired on a real migration
 * and reported `failed` for indexes that were building perfectly well. Off the boot path nothing is
 * waiting on this but a status label, so it can afford to be long enough to be TRUE.
 */
const STARTUP_INDEX_READY_TIMEOUT_MS = envInt('INDEX_READY_TIMEOUT_MS', 10 * 60_000);

/** How many spaces confirm their index builds at once, once boot has already finished. */
const FINALIZE_CONCURRENCY = 3;

/** The step the confirmation walk reports under (`util/housekeeping-walk.ts`), declared once so its counter starts at 0. */
const INDEX_CONFIRMATION_STEP = declareStep('index confirmation');

/** The step the reconcile of the deferred spaces reports under, once database search is back. */
const LATE_RECONCILE_STEP = declareStep('index reconcile after search returns');

/** How many walks registered a late confirmation: each waits under a key of its own, so a later walk's waiter never replaces an earlier one's. */
let lateWalks = 0;

/**
 * Register the late confirmation of the `deferred` spaces of one walk for the return of database search: ONE waiter for the whole walk, not one per space.
 * Waiters run `EMIT_CONCURRENCY` at a time (`search-readiness.ts`), and this one awaits the confirmation behind it (F1), which polls for up to
 * {@link STARTUP_INDEX_READY_TIMEOUT_MS}: a waiter per space held a slot each for that long, so a fourth deferred space and every waiter after them (the
 * search-index-presence reconcile of a collection) waited behind the polls. The confirmation stays bounded by its own {@link FINALIZE_CONCURRENCY}.
 * A space deleted while it waited is skipped when the waiter runs. It builds first: boot's `initSpace` could not, search was down, and the polling
 * that follows would otherwise wait for an index nobody is going to create.
 */
export function deferConfirmation(deferred: readonly string[]): void {
  if (deferred.length === 0) return;
  afterSearchUp(`confirm-deferred:${++lateWalks}`, async () => {
    const present = (): string[] => deferred.filter(spaceId => getConfig().spaces.some(s => s.id === spaceId));
    await eachSpace(LATE_RECONCILE_STEP, present(), spaceId => reconcileSpaceSearchIndexes(spaceId),
      { limit: FINALIZE_CONCURRENCY, when: 'next boot', whileRenamed: true });
    const confirm = present();
    // Held under each space, so a wait for its confirmation finds it, and awaited, so this waiter ends with the walk.
    if (confirm.length > 0) await confirmIndexesBehind(confirm);
  });
}

/**
 * Start the confirmation of these spaces behind the caller, held as background work of each space: one walk, one entry per space. Answers the walk,
 * which never rejects: a caller that goes on without it says `void`, and the waiter of a deferred space awaits it, so that waiter ends with the walk (F1).
 */
export function confirmIndexesBehind(spaceIds: readonly string[]): Promise<void> {
  const confirmation = confirmSpaceIndexesInBackground(spaceIds);
  for (const spaceId of spaceIds) holdInBackground('index-confirm', spaceId, confirmation);
  return confirmation;
}

/**
 * Confirm index readiness after boot, a few spaces at a time.
 *
 * Bounded because the alternative is unbounded: one `finalizeSpaceIndexReady` per space, each polling
 * every collection's index once a second. Thirteen spaces would be ~65 pollers hitting
 * `listSearchIndexes` every second for as long as the builds take — replacing a startup stall with a
 * self-inflicted load spike on the database that is doing the building.
 *
 * Deliberately not awaited by the caller, and deliberately never throwing: nothing downstream of boot
 * depends on the outcome, and an unhandled rejection here would take down a process whose only pending
 * work is a status label.
 */
async function confirmSpaceIndexesInBackground(spaceIds: readonly string[]): Promise<void> {
  const failed: string[] = [];
  const deferred: string[] = [];
  /*
   * One walk, `FINALIZE_CONCURRENCY` spaces at a time (`eachSpace`, `limit`): a space's failure is reported in the walk's own
   * line and the others are still confirmed, and a store that is not answering ends the pass once instead of costing one
   * bound per space. The POLLING inside `finalizeSpaceIndexReady` keeps its own deadline (`STARTUP_INDEX_READY_TIMEOUT_MS`) —
   * it waits on a build, which is not an operation a per-op bound can be right for — and `listSearchIndexes` / `createIndex`
   * are the stated exemptions to the housekeeping bound (`db/write-bound.ts`).
   */
  const walk = await eachSpace(INDEX_CONFIRMATION_STEP, spaceIds, async (spaceId) => {
    const verdict = await finalizeSpaceIndexReady(spaceId, { timeoutMs: STARTUP_INDEX_READY_TIMEOUT_MS });
    if (verdict === 'deferred') deferred.push(spaceId);
    else if (!verdict) failed.push(spaceId);
  }, { limit: FINALIZE_CONCURRENCY, when: 'next boot', whileRenamed: true });
  // A space that threw, was in quarantine, or sat behind a stop was not confirmed: it did not reach ready.
  const answered = new Set(walk.outcomes.filter(o => o.status === 'ok').map(o => o.spaceId));
  for (const spaceId of spaceIds) if (!answered.has(spaceId) && !failed.includes(spaceId)) failed.push(spaceId);

  /*
   * A space whose confirmation was DEFERRED (database search was not answering, Q-113) is neither confirmed nor
   * failed: it stays `building` and is confirmed again when the service returns. The late run is THIS function,
   * so it goes through the same `eachSpace(…, { limit: FINALIZE_CONCURRENCY })` walk, as ONE waiter for all the deferred
   * spaces of this walk (`deferConfirmation`); it runs on the same `STARTUP_INDEX_READY_TIMEOUT_MS`, which therefore
   * starts at the confirmation and not at boot (a service back after eleven minutes must not find every waiting space
   * already past its window).
   */
  deferConfirmation(deferred);

  // Say what happened, rather than announcing success unconditionally.
  //
  // This line used to read `Vector index readiness confirmed for all spaces.` no matter the outcome —
  // and on a deployment where every space failed it printed IMMEDIATELY AFTER the lines saying so. A
  // reporter quoted all three together. Two log lines a paragraph apart that contradict each other do
  // not just fail to inform; they teach an operator that this log is not worth reading.
  if (deferred.length > 0) {
    log.warn(
      `Vector index readiness is deferred for ${deferred.length} of ${spaceIds.length} space(s): database search is `
      + 'not answering yet. They stay "building" and are confirmed by themselves when it returns.'
      + (failed.length > 0 ? ` ${failed.length} other(s) did not reach ready: ${peerList(failed, ', ')}.` : ''),
    );
  } else if (failed.length === 0) {
    log.info(`Vector index readiness confirmed for all ${spaceIds.length} space(s).`);
  } else {
    log.warn(
      `Vector indexes did not reach ready for ${failed.length} of ${spaceIds.length} space(s): ` +
      `${peerList(failed, ', ')}. Recall may still work — check the per-index lines above for what was ` +
      'actually observed, and Settings → Space → Danger Zone can rebuild them.',
    );
  }
}
