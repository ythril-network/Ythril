import { log } from './util/log.js';
import { afterListening } from './util/after-listening.js';
import { holdInBackground, startInBackground } from './util/background-work.js';

/**
 * Initialise space collections + indexes and start every background service a
 * configured instance needs: the webhook retry worker, sync scheduler, backup
 * scheduler, dedup scanner, stale-chunk cleanup, and the media embedding worker.
 *
 * Called from TWO places so a configured instance always ends up fully running:
 *   1. boot, when the config already exists (`!isFirstRun` in index.ts); and
 *   2. the setup route, immediately after a first-run instance is configured — so a
 *      freshly set-up instance is fully operational WITHOUT a process restart.
 *
 * A process is only ever one of those cases (a first-run boot skips this; the setup
 * route 404s once configured), so this runs exactly once per process. The config
 * must already be loaded before calling — every service below reads it.
 *
 * Structured in two phases on purpose: DB initialisation (phase 1) can hit a
 * transient error (e.g. a MongoDB replica-set election right after boot surfaces
 * "interrupted at shutdown"), and that must NOT stop the background workers (phase 2)
 * from starting. The workers tolerate a not-yet-ready DB — they retry and idle — and
 * the boot path re-runs phase 1 on the next restart, so a one-off phase-1 hiccup
 * self-heals while the instance stays operational in the meantime.
 */
export async function startConfiguredInstanceServices(): Promise<void> {
  // The Schema Library entries the product ships (the `conversation` group `ingest` needs). Local state, before
  // the DB, and its own try: a library that cannot be written must not stop the instance starting.
  try {
    const { seedShippedLibraryEntries } = await import('./config/shipped-library-entries.js');
    const added = seedShippedLibraryEntries();
    if (added > 0) log.info(`Schema Library: added ${added} shipped entr${added === 1 ? 'y' : 'ies'}`);
  } catch (err) {
    log.error(`Seeding the shipped Schema Library entries failed: ${err}`);
  }

  // F-46 (R6-4): every stored schema rule compiled, after the library is seeded so a `$ref` type is a definition by now. Starts with
  // the engine's self-test; a dead rule is skipped and reported, a dead ENGINE fails closed. Here, so a fresh install's first
  // configuration (the setup route) runs it as boot does.
  try {
    const { checkStoredRules } = await import('./spaces/schema-rules.js');
    await checkStoredRules();
  } catch (err) {
    log.error(`Checking the stored schema rules failed: ${err}`);
  }

  // Peer tokens whose instance shares no network with us — left by handshakes that applied and never finalized,
  // before those tokens expired with their handshake. Local state, and `revokePeerCredentialsIfOrphaned` re-checks
  // membership before revoking anything, so a live peer is never touched.
  try {
    const { getConfig } = await import('./config/loader.js');
    const { orphanedPeerInstanceIds, revokePeerCredentialsIfOrphaned } = await import('./auth/tokens.js');
    for (const id of orphanedPeerInstanceIds(getConfig())) await revokePeerCredentialsIfOrphaned(id);
  } catch (err) {
    log.error(`Sweeping orphaned peer tokens failed: ${err}`);
  }

  // Peer tokens a newer handshake with the same peer replaced, from before a handshake revoked them itself (Q-163).
  // Only those the peer has provably stopped presenting — see `supersededPeerTokenIds`.
  try {
    const { getConfig } = await import('./config/loader.js');
    const { supersededPeerTokenIds, revokeToken } = await import('./auth/tokens.js');
    const ids = supersededPeerTokenIds(getConfig());
    for (const id of ids) await revokeToken(id);
    if (ids.length > 0) log.info(`Revoked ${ids.length} peer token(s) a newer handshake had replaced`);
  } catch (err) {
    log.error(`Sweeping replaced peer tokens failed: ${err}`);
  }

  // Peer tokens whose handshake expired unfinished (Q-354): unusable, and listed for ever beside the live one until revoked here.
  try {
    const { revokeExpiredHandshakeTokens } = await import('./auth/tokens.js');
    const revoked = await revokeExpiredHandshakeTokens();
    if (revoked > 0) log.info(`Revoked ${revoked} peer token(s) whose handshake expired unfinished`);
  } catch (err) {
    log.error(`Sweeping expired handshake tokens failed: ${err}`);
  }

  // The read-spill TTL index in its OWN try, ahead of phase 1 (Q-92): a failure below would otherwise skip it,
  // and the read-time expiry check would hide the missing index until the instance ceiling refused every spill.
  try {
    const { ensureReadSpillIndexes } = await import('./brain/read-spill-store.js');
    await ensureReadSpillIndexes();
  } catch (err) {
    log.error(`Read-spill indexes could not be ensured (spills will not expire until they are): ${err}`);
  }

  // The webhook retry queue's indexes as a step of their OWN, not awaited (Q-483): a build over a large queue must not hold the boot, and
  // the poll works without them, only slower. The replaced { scheduledAt: 1 } is dropped only once both compounds are listed.
  startInBackground('retry-queue-indexes', null, () => import('./webhooks/dispatcher.js')
    .then(({ initRetryQueueIndexes }) => initRetryQueueIndexes())
    .catch((err: unknown) => { log.warn(`Webhook retry queue indexes could not be ensured (the retry poll reads the queue unindexed until they are): ${err}`); }));

  // ── Phase 1: DB initialisation (best-effort) ──────────────────────────────
  // Every space reads as owing its positions until the re-upgrade detector has run (`sync/positions-owed.ts`): armed here, before anything else can fail, so a
  // phase-1 hiccup leaves the spaces held and the job retries the detector, and never leaves a position a 5.6 build left stale to be served.
  const { holdPositionsUntilDetected, detectReupgradeAtBoot } = await import('./sync/positions-owed.js');
  holdPositionsUntilDetected();
  try {
    // Ensure the built-in general space exists BEFORE initAllSpaces() so its
    // collections get created.
    const { ensureGeneralSpace, initAllSpaces, reconcilePendingSpaceOp } = await import('./spaces/lifecycle.js');
    await ensureGeneralSpace();
    // Complete any space rename/delete interrupted by a crash BEFORE initAllSpaces()
    // — otherwise init could recreate empty collections under the pre-rename id. The start has
    // tried it already, before it asked its spaces for old link lists (`index.ts`): this takes up
    // again what could not be finished there. A rename that is finished leaves no init out here:
    // no space is owed one before initAllSpaces() below, which takes every space of the settings file.
    await reconcilePendingSpaceOp();
    await initAllSpaces();

    const { initAuditCollection } = await import('./audit/audit.js');
    await initAuditCollection();
    // A space id config.json listed twice was dropped before there was a database to audit it in: written now.
    const { writeWaitingDrops } = await import('./config/duplicate-space-rows.js');
    writeWaitingDrops();

    const { initWebhookDeliveryIndexes, retireWebhookSpaceIds } = await import('./webhooks/store.js');
    await initWebhookDeliveryIndexes();
    // 6.0: a subscription that named only retired proxy ids is disabled, never emptied (an empty list means every space).
    await retireWebhookSpaceIds((await import('./config/loader.js')).getConfig().retiredSpaceIds ?? []);

    const { forgetWhatWasReceivedAfterCounterWipe } = await import('./util/seq.js');
    await forgetWhatWasReceivedAfterCounterWipe();

    // Q-556: every space whose counter is above its version mark gets one (a space not written since the upgrade has none), before any loss
    // of the database could leave the counter without a record of where it stood. Local state only; the raise itself happens at the first stamp.
    const { seedVersionMarks } = await import('./util/version-mark.js');
    await seedVersionMarks();

    // What a 5.6 build left (the first carry, or a repair): marked here, done by the owed job. Before the sync scheduler starts and before the server listens.
    await detectReupgradeAtBoot();

    // Per-space usefulness counters: the TTL index above all. An activity log without one becomes the largest
    // collection in the instance, which is the standard way a metrics table stops being worth having.
    const { ensureActivityIndexes } = await import('./metrics/space-activity-store.js');
    await ensureActivityIndexes();

  } catch (err) {
    log.error(`Instance DB initialisation failed (background services will still start): ${err}`);
  }

  // A peer's conflict copies of one file are one record (bundle-423): the records a build before that wrote, one per copy, are folded
  // into one per (path, peer), before the sync scheduler starts so no pull writes beside a record still to fold. Its own try: a fold that
  // fails leaves the records as they were, readable one per copy, and the next boot folds them. A fresh install has nothing to fold.
  try {
    const { foldFileConflicts } = await import('./sync/conflict-fold.js');
    await foldFileConflicts();
  } catch (err) {
    log.error(`Folding the conflict copies of one file and peer into one record failed (retried at the next boot): ${err}`);
  }

  // ── Phase 2: start background services (always) ───────────────────────────
  // Synchronous, non-throwing loop/timer starters that tolerate a not-yet-ready DB,
  // so they must start regardless of any phase-1 hiccup above.
  const { startRetryWorker } = await import('./webhooks/dispatcher.js');
  startRetryWorker();

  // The work every space that owes its positions needs (the first carry, a repair, a failed index build), retried every minute; retries the detector while it is held.
  const { startPositionsOwedJob } = await import('./sync/positions-owed.js');
  startPositionsOwedJob();
  // Every space takes no part in sync until its stored dates were read (Q-631): held here, before the scheduler starts and the server listens.
  const { startStoredDatesJob } = await import('./sync/stored-dates.js');
  startStoredDatesJob();
  // The swap of a space's FULL edge identity index for the partial one that lets a fork edge be stored (Q-624): retried every minute until each space has it.
  const { startEdgeIdentityOwedJob } = await import('./spaces/edge-identity-owed.js');
  startEdgeIdentityOwedJob();
  const { startSyncScheduler } = await import('./sync/scheduler.js');
  startSyncScheduler();
  // Names a hold that has stalled while it is still open (`Q-200`); the release line names it when it ends.
  const { startHorizonHoldWatchdog } = await import('./util/horizon-holds.js');
  startHorizonHoldWatchdog();
  // A vote round past its deadline ends without anyone's cast, relay or sync cycle touching it (`networks/round-expiry.ts`).
  const { startRoundExpiry } = await import('./networks/round-expiry.js');
  startRoundExpiry();
  // Space acts on disk (a deletion, wipe or rename registered and not completed) are finished AFTER listen, each space isolated, never
  // in phase 1: a body that throws there would skip the rest of the boot. Until then their spaces already take no writes.
  const { resumeSpaceActs } = await import('./spaces/space-act-runner.js');
  afterListening(() => { startInBackground('boot-resume', null, () => resumeSpaceActs().catch(err => log.warn('Resume of space acts stopped:', err))); });
  const { startBackupScheduler } = await import('./db/backup-scheduler.js');
  startBackupScheduler();
  const { startDupeScanner } = await import('./brain/dupe-scanner.js');
  startDupeScanner();
  // Its own scheduler, not a rider on the dupe sweep: the contradiction pass may call an NLI model per
  // pair, so it has to be opted into separately. Without this the sweep only ever ran when an admin hit
  // POST /api/contradictions/scan by hand, which left the Review tab's Contradictions view permanently
  // empty on any instance nobody had poked manually.
  const { startContradictionScanner } = await import('./brain/contradiction-scanner.js');
  startContradictionScanner();
  const { startTtlSweep } = await import('./brain/ttl-sweep.js');
  startTtlSweep();
  // Read-path indexes for EVERY space, in the background after the server listens. `initSpace` runs for every space at
  // every boot but BEFORE `listen`, so it creates indexes only on a collection it has just created: a build over an
  // existing collection there is a boot that does not finish. Everything an existing collection is to gain — the seq-keyset
  // compounds among it, with the bare seq index they replace dropped once each is confirmed — is built here.
  // Idempotent — `createIndex` is a no-op when the index exists — and best-effort per space.
  const { ensureQueryIndexes } = await import('./spaces/ensure-query-indexes.js');
  startInBackground('query-indexes', null, () => ensureQueryIndexes().then(n => { if (n > 0) log.debug(`Read-path indexes ensured (${n} calls)`); }));
  // The per-space usefulness counters accumulate in memory at ~19 ns per request and are written down once a
  // minute — one upsert per space that was actually used, so the write cost does not scale with traffic. The
  // timer is unref'd, and `stopSpaceActivityFlush` on the shutdown path writes the last partial minute.
  const { startSpaceActivityFlush } = await import('./metrics/space-activity-store.js');
  startSpaceActivityFlush();
  // Housekeeping for review findings whose records are gone. Deliberately NOT hung off the duplicate or
  // contradiction scanner: both are off by default, so orphans would accumulate on exactly the instances
  // that never enabled them.
  const { startCandidatePrune } = await import('./brain/candidate-prune.js');
  startCandidatePrune();
  // Ends the personal views of an owner that has had no live token for 30 days (Q-531); nothing else notices an owner is gone.
  const { startViewSweep } = await import('./config/views-sweep-job.js');
  startViewSweep();
  // Drops tombstones every peer has confirmed applying. Deliberately NOT hung off the sync engine: a space
  // with no peers never syncs, and that is precisely the space whose whole tombstone collection is droppable.
  const { startTombstonePrune } = await import('./brain/tombstone-prune.js');
  startTombstonePrune();
  // Rebuilds a SPARQL triple index that is missing, stale, of another form or drifted, and verifies a rolling sample of each (Q-764).
  const { startTripleIndexUpkeep } = await import('./rdf/triple-index/verify.js');
  startTripleIndexUpkeep();
  // Redacts the `changes` payload on brain record-edit audit entries past their shorter retention.
  // The entry itself keeps `audit.retentionDays` — only the user content inside it expires early.
  const { startAuditChangeRetention } = await import('./audit/change-retention.js');
  startAuditChangeRetention();

  const { cleanupStaleChunks } = await import('./files/chunks.js');
  holdInBackground('chunk-cleanup', null, cleanupStaleChunks().catch(err => log.error(`Stale chunk cleanup failed: ${err}`)));

  // Stored files (F-43). Orphaned temp files first — nothing has written yet, so any that exist were left by a
  // crash — then the one check that makes every file write fail if it is wrong, then the background pass that
  // encrypts what was stored before a master secret was set.
  try {
    const { sweepStoredTmp, storedTmpSharesFilesystem } = await import('./files/stored-bytes.js');
    const swept = await sweepStoredTmp();
    if (swept > 0) log.info(`Files at rest: removed ${swept} temporary file(s) left by an interrupted write`);
    if (!(await storedTmpSharesFilesystem())) {
      log.error('Files at rest: <DATA_ROOT>/.stored-tmp and <DATA_ROOT>/files are on different filesystems, so every file '
        + 'write will fail (a rename cannot cross them). Mount the data root as one volume, or mount files/ and '
        + '.stored-tmp/ from the same one.');
    }
  } catch (err) {
    log.error(`Files at rest: the boot checks failed: ${err}`);
  }
  const { startAtRestMigration } = await import('./files/at-rest-migration.js');
  startAtRestMigration();

  const { startMediaEmbeddingWorker } = await import('./files/media/worker.js');
  startMediaEmbeddingWorker();

  const { startBrainEmbeddingWorker } = await import('./brain/embed-worker.js');
  startBrainEmbeddingWorker();

  // Vectors a suppression already covers, stored before the sweep reached files, removed the model name, or ran on a
  // network's layer (bundle-30 `R5`): cleared once per start, in the background. Here, because every configured start
  // runs this function; local derived fields only, so it is not a migration of synced data. Once the server listens,
  // one space at a time (bundle-30 I8): a scan per kind of every space must not compete with the boot.
  const { sweepEverySpaceAtBoot } = await import('./brain/suppression-sweep.js');
  afterListening(() => { startInBackground('boot-sweep', null, () => sweepEverySpaceAtBoot().catch(err => log.warn('Boot suppression sweep stopped:', err))); });

  // The converted quantities (Q-992) of every space whose marks or UCUM table changed while it was down: local state only, once the server listens,
  // one space at a time; the sync cycle and the meta-update door run the same pass for a change that lands while it runs.
  const { restampConvertedAtBoot, restampConvertedBehind } = await import('./brain/converted-sweep.js');
  // A meta write that lands while the server runs restamps its space (the writer announces, `spaces/meta-stored-listeners.ts`); the pass never throws.
  const { onSpaceMetaStored } = await import('./spaces/meta-stored-listeners.js');
  onSpaceMetaStored((spaceId) => { restampConvertedBehind(spaceId); });
  afterListening(() => { startInBackground('boot-sweep', null, () => restampConvertedAtBoot().catch(err => log.warn('Boot converted-value sweep stopped:', err))); });

  // Reindex runs this instance had when it stopped: here, beside the worker that rebuilds their records, because
  // every configured start runs this function — a first run included — where the database phase can be skipped.
  const { resumeReindexRuns } = await import('./brain/reindex.js');
  startInBackground('boot-resume', null, () => resumeReindexRuns().catch(err => log.warn('Reindex: could not resume runs:', err)));

  // Schema conversion runs a restart cut short (Q-746): here, beside the reindex resume, for the same reason. Each space is its own unit of the
  // walk inside, so a space that cannot be read is reported there and retried by the watcher's tick; nothing it does is awaited by the boot.
  const { resumeSchemaConvertRuns } = await import('./spaces/schema-convert-run.js');
  startInBackground('boot-resume', null, () => resumeSchemaConvertRuns().catch(err => log.warn('Schema conversion: could not resume runs:', err)));

  // What each space with a storage limit holds (Q-982): said before its first save can be refused, and once the server listens.
  const { sayWhatLimitedSpacesHold } = await import('./spaces/limits-at-start.js');
  afterListening(() => { startInBackground('boot-sweep', null, () => sayWhatLimitedSpacesHold().catch(err => log.warn('The lines about storage limits stopped:', err))); });
}
