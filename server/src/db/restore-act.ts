/**
 * The online restore of a running instance: a set of space acts, one per served space, that replaces each space's data with the backup's
 * under the space's hold, and forgets only what the space RECEIVED (bundle-157, Q-552, Q-554; design rev 2-5).
 *
 * ## What went wrong before it
 *
 * `POST /restore` turned maintenance on and dropped and reloaded every collection inline. Maintenance stops HTTP callers that are not
 * admins and nothing else: an exchange this instance started, a timer's write, an admin's write all landed while collections were dropped
 * and reloaded. A collection the backup held empty kept what arrived after it, a space created after the backup kept its records, the
 * counter came back below seqs already handed out, the receive marks still said "read up to" a seq the database no longer held (so what
 * arrived after the backup was never asked for again), and a crash half-way left nothing on disk saying a restore was owed.
 *
 * ## The shape now
 *
 * - **The door** ({@link planRestore}, {@link startRestore}) checks the backup AT ITS MANIFEST before it registers anything (the manifest, the
 *   files it names, the first line of each: no record is read, so the answer does not wait on the size of the backup - Q-565, D-66),
 *   refuses a backup that names a space this instance does not serve unless the operator leaves it out, and registers a `restore` act on
 *   EVERY served space in one config write (`registerSpaceActSet`). The whole backup is checked by the first act's body, once for the set
 *   ({@link wholeBackupOfSet}), before any space is replaced. From that write every space is held (writes refused, exchanges held) and the instance is in
 *   maintenance (`maintenance.ts`), and both last until the last act ends.
 * - **The body** ({@link restoreSpace}), per space, inside the runner's bound: the whole backup is checked (once per set, awaited by every
 *   member, a broken one failing every member with nothing dropped), the backup is checked again for this space (it can change on
 *   disk), the counter floor is taken after the drain, the space's collections are dropped and created again with every declared index
 *   (`spaces/space-indexes.ts`, the TTL ones included: every collection is created now, so the ones not built at boot are built too; on
 *   empty collections, so the unique indexes refuse a duplicate the backup holds at the insert), the backup's records are loaded, the
 *   counter is written to at least the floor, every declared UNIQUE index is asserted to stand, and the vector indexes are reconciled. A
 *   broken backup or a duplicate is an INPUT failure: not retried, the space stays held until an operator abandons
 *   (`POST /api/admin/data/restore/abandon`, `spaces/act-set-abandon.ts`). A store outage, and a unique index that does not stand (named in
 *   the failure), are retried.
 * - **The file report** ({@link filesReportOfSpace}) closes the body, still under the hold: a backup carries the database and not the bytes under
 *   `<DATA_ROOT>/files`, so the restored rows describe the backup's moment over the bytes of THIS one. Each space's files are read against its
 *   rows (`files/disk-against-rows.ts`, the classifier the pull shares) and the space's report says which no longer match, by class. It reports
 *   and repairs nothing - a tombstone written by a restore would delete a peer's copy - and it can never fail the restore: a check that throws or
 *   outlasts the file-system bound is `files: { checked: false, reasonCode, reason }` and the restore goes on, because a throw would make the runner drop and
 *   reload the space again.
 * - **The completion** is the runner's write: it removes the entry, forgets the RECEIVE marks the registration named (`forgetReceived`),
 *   marks the space done on the set with its index results, and - for the last one - ends the set, after which {@link onRestoreEnd} tells
 *   every cache the database was replaced, restarts the leaked-row scans and writes the outcome's audit row.
 *
 * ## Not restored, on purpose
 *
 * Only space collections and each space's own counter doc - and not the bytes under `<DATA_ROOT>/files`, which the file report above names
 * where they no longer match. The audit log records what happened, the restore included, and rolling it
 * back would erase that record; `space_activity`, the webhook subscriptions and queues and the other instance collections are this
 * instance's own running state.
 */
import { getDb, reportDatabaseReplaced } from './mongo.js';
import { backupIsWhole, backupManifestHolds, backupLoader, backupRecords, BackupNotWhole, type BackupCollection } from './restore.js';
import { refuseOldFacts, refuseOldLinks } from './before-five.js';
import { backupDirOf } from './backup-location.js';
import { parseSpaceCollection, SPACE_COLLECTIONS } from './space-collection.js';
import { isDuplicateKey } from './write-errors.js';
import { configuredSpaces } from '../spaces/space-lookup.js';
import { initSpace } from '../spaces/lifecycle.js';
import { assertUniqueIndexesStand } from '../spaces/space-indexes.js';
import { reconcileSpaceSearchIndexes } from '../spaces/search-index-presence.js';
import { restartLeakedRowScans } from '../files/leaked-rows-repair.js';
import { forgetConvertedKeys } from '../brain/converted-sweep.js';
import { restartAbsentBytesSweeps } from '../files/absent-bytes-sweep.js';
import {
  defineSpaceActBody, defineSpaceActSetHooks, registerSpaceActSet, instanceWideActStanding, entriesOfSet, spaceActSetOf, spaceActKnob,
  SpaceActInputFailure, type SpaceActBodyContext, type SpaceActBodyOutcome,
} from '../spaces/space-act-runner.js';
import { refuseRestoreWhileRenameStands } from '../spaces/space-op-marker.js';
import { getConfig } from '../config/loader.js';
import { startSpaceAct } from '../spaces/door-acts.js';
import type { SpaceActEntry, SpaceActKind, SpaceActSet } from '../config/types.js';
import { currentSeq } from '../util/seq.js';
import { highestVersionBelowCap, raiseVersionTo } from '../util/version-stamp.js';
import { owePositions, finishPositionsOf } from '../sync/positions-owed.js';
import { finishStoredDatesOf, holdStoredDatesOf } from '../sync/stored-dates.js';
import { logInternalAudit } from '../audit/audit.js';
import { RESTORE_ABANDONED_OPERATION, RESTORE_COMPLETED_OPERATION } from '../audit/act-set-operations.js';
import { log, peerText } from '../util/log.js';
import { rereadPositionClocks } from '../util/position-clock.js';
import { storedWithoutAsking } from '../quota/space-room.js';
import { holdInBackground } from '../util/background-work.js';
import { warnOnce } from '../util/warn-once.js';
import { isTimeBoundEnded } from '../util/time-bound.js';
import { readDiskAgainstRows, FILE_MISMATCH_CLASSES, type FileMismatchClass } from '../files/disk-against-rows.js';
import { raiseFileFeedFloorToHead } from '../files/file-feed-floor.js';
import { markFileTombstonesDropped } from '../files/tombstones.js';

const KIND = 'restore' satisfies SpaceActKind;
const COUNTERS = 'ythril_counters';
/** The space collections a restore drops and never loads from its backup: the schema conversion run and its items (Q-746). */
const NEVER_RESTORED: ReadonlySet<string> = new Set([SPACE_COLLECTIONS.schemaConvertRun, SPACE_COLLECTIONS.schemaConvertItems]);

// ── what a restore says about a space's files ───────────────────────────────────────────────────────────────────────

/** The most paths one class of one space names in the report. */
export const REPORT_PATHS_PER_CLASS = 10;
/**
 * The most paths the report of a whole restore names, over every space and class. The report is kept on the restore set in the config file
 * until the next restore, so it is bounded by this and not by the number of spaces: each space's share is this divided by the spaces of the
 * set, which is fixed before any space runs (a share taken from a running total would depend on which space ended first).
 */
export const REPORT_PATHS_PER_RESTORE = 200;
/** The longest one reported path is quoted (`peerText`): a name a peer chose is bounded and its escapes written out. */
const REPORT_PATH_MAX = 256;

/** One class of the files report: how many files, and at most a share of their paths. */
export interface FileClassReport { count: number; paths: string[] }

/**
 * Why a space's files were not checked: `timeout` (the file-system bound ended the check; `limitMs` is that bound) or `failed` (it could not
 * run; the cause is in the server log). A client words each code in its own language; `reason` is the same in English, for a reader of the raw
 * report, and names what to do.
 */
export const FILES_NOT_CHECKED_CODES = ['timeout', 'failed'] as const;
export type FilesNotCheckedCode = typeof FILES_NOT_CHECKED_CODES[number];

/** What a restored space reports of its files. */
export type RestoreFilesReport =
  | { checked: true; classes: Partial<Record<FileMismatchClass, FileClassReport>> }
  | { checked: false; reasonCode: FilesNotCheckedCode; limitMs?: number; reason: string };

/**
 * The per-class report of `classes` within `allowance` paths for the whole space: only the classes that have a file, each with its exact count
 * and an equal share of the allowance (at most {@link REPORT_PATHS_PER_CLASS}), every path quoted bounded. The allowance is shared by class so
 * one large class cannot leave the others naming nothing.
 */
export function filesReportOf(classes: Readonly<Record<FileMismatchClass, readonly string[]>>, allowance: number): RestoreFilesReport {
  const named = FILE_MISMATCH_CLASSES.filter(c => classes[c].length > 0);
  const share = named.length === 0 ? 0 : Math.max(0, Math.min(REPORT_PATHS_PER_CLASS, Math.floor(allowance / named.length)));
  return {
    checked: true,
    classes: Object.fromEntries(named.map(c => [c, {
      count: classes[c].length,
      paths: classes[c].slice(0, share).map(p => peerText(p, { max: REPORT_PATH_MAX })),
    } satisfies FileClassReport])),
  };
}

/** Says once per restore and space why that space's files were not checked: the cause belongs in the log, never in the report. */
const checkFailureSaid = warnOnce<string>({ max: 1_000 });

/**
 * The files report of one restored space, which can never throw: a failure of the check is `checked: false` with a reason of ours (no driver
 * text, which can carry a connection string), the cause said once through {@link checkFailureSaid}.
 */
async function filesReportOfSpace(ctx: SpaceActBodyContext, spaceId: string): Promise<RestoreFilesReport> {
  try {
    const spaces = Object.keys(spaceActSetOf(KIND)?.members ?? {}).length;
    const classes = await readDiskAgainstRows(spaceId, ctx.fileTree);
    const report = filesReportOf(classes, Math.floor(REPORT_PATHS_PER_RESTORE / Math.max(1, spaces)));
    await countFilesOutOfStep(classes);
    return report;
  } catch (err) {
    checkFailureSaid(`${ctx.entry.setId ?? ctx.entry.id}\0${spaceId}`,
      () => log.warn(`restore: the file check of space '${peerText(spaceId)}' failed: ${peerText(err)}`));
    const again = 'restoring the backup again repeats the check';
    if (isTimeBoundEnded(err)) {
      const ms = spaceActKnob('SPACE_ACT_FS_MS');
      return { checked: false, reasonCode: 'timeout', limitMs: ms, reason: `the check of the files took longer than ${ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`} `
        + `and was left unfinished, so the files of this space were not compared with its restored records; ${again}` };
    }
    return { checked: false, reasonCode: 'failed', reason: 'the check of the files could not run (the server log names the cause), so the files of this '
      + `space were not compared with its restored records; ${again}` };
  }
}

/** Count the files of each class (`ythril_restore_files_out_of_step_total`); the registry is loaded here, as the runner loads it, never at import. */
async function countFilesOutOfStep(classes: Readonly<Record<FileMismatchClass, readonly string[]>>): Promise<void> {
  const { restoreFilesOutOfStepTotal } = await import('../metrics/registry.js');
  for (const c of FILE_MISMATCH_CLASSES) if (classes[c].length > 0) restoreFilesOutOfStepTotal.labels({ class: c }).inc(classes[c].length);
}

/** The space a backup collection belongs to, or null for an instance collection. */
const spaceOfCollection = (name: string): string | null => parseSpaceCollection(name)?.spaceId ?? null;

// ── the door ────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the door decided before registering anything. */
export type RestorePlan =
  | { ok: true; backupId: string; spaces: string[]; emptied: string[]; leftOut: string[] }
  /** The backup holds spaces this instance does not serve and the request did not leave them out. */
  | { ok: false; unserved: string[] };

/**
 * Plan a restore of backup `backupId` in `dir`: THROWS {@link BackupNotWhole} when the backup does not hold at its manifest
 * ({@link backupManifestHolds}: nothing is registered; no record is read, so the answer's time does not grow with the backup), and
 * answers which spaces it restores, which it empties (served, not in the backup) and which it leaves out (in the backup, not served, and
 * named in `leaveOut`). A space the backup holds that this instance does not serve was renamed or deleted after the backup: restoring
 * "equal to the backup" cannot place its data, so it is refused unless the operator acknowledges that it is not restored. A backup whose
 * facts lie under the name from before 5.0 is refused too, by its manifest (`before-five.ts`).
 */
export async function planRestore(backupId: string, dir: string, leaveOut: readonly string[]): Promise<RestorePlan> {
  const manifest = await backupManifestHolds(dir);
  const served = configuredSpaces().map(s => s.id);
  // A served space is restored whatever `leaveOut` says of it.
  refuseOldFacts(manifest.collections, s => served.includes(s) || !leaveOut.includes(s));
  const inBackup = new Set(manifest.collections.map(c => spaceOfCollection(c.name)).filter((s): s is string => s !== null));
  const unserved = [...inBackup].filter(s => !served.includes(s)).sort();
  const notLeft = unserved.filter(s => !leaveOut.includes(s));
  if (notLeft.length > 0) return { ok: false, unserved: notLeft };
  return {
    ok: true, backupId, spaces: [...served],
    emptied: served.filter(s => !inBackup.has(s)).sort(),
    leftOut: unserved,
  };
}

/** The answer of a restore the door registered. */
export interface RestoreStarted { restoreId: string; backupId: string; spaces: string[]; emptied: string[]; leftOut: string[] }

/**
 * Register the planned restore as one act per served space and start them; null when an instance-wide act stands (asked again here, in
 * the same turn as the registration, because the plan awaited the backup check). Throws `SpaceHeldByRenameError` while a rename is not over.
 */
export function startRestore(plan: Extract<RestorePlan, { ok: true }>): RestoreStarted | null {
  if (instanceWideActStanding() !== null) return null;
  refuseRestoreWhileRenameStands(getConfig());
  const { set, entryIds } = registerSpaceActSet({
    kind: KIND, localIds: plan.spaces, backupId: plan.backupId, emptied: plan.emptied, leftOut: plan.leftOut,
  });
  for (const id of entryIds) startSpaceAct(id);
  return { restoreId: set.id, backupId: plan.backupId, spaces: plan.spaces, emptied: plan.emptied, leftOut: plan.leftOut };
}

// ── the end ────────────────────────────────────────────────────────────────────────────────────────────────────
// (The report of a restore is the act-set report, `spaces/act-set-report.ts`, and its abandon the act-set abandon,
// `spaces/act-set-abandon.ts`; a migrate shares both.)

/**
 * When the set ends, once: every cache is told the database was replaced (`Q-95`), the leaked-row scan of every space starts again (the
 * rows now there were never read), and the outcome is one audit row naming the backup.
 */
function onRestoreEnd(set: Readonly<SpaceActSet>): void {
  wholeBackupChecks.delete(set.id);
  reportDatabaseReplaced();
  restartLeakedRowScans(Object.keys(set.members));
  // The raw load lands rows without their converted quantities (Q-992): the next pass of each space restamps them.
  forgetConvertedKeys(Object.keys(set.members));
  // Every record now there waits the longest window for its bytes, and no stamp from before the restore ages it (Q-337).
  // No door answers here, so a store failure is said; the restore stands, and `filesRestoredAt` already holds every row to the longest window.
  holdInBackground('boot-sweep', null, restartAbsentBytesSweeps(Object.keys(set.members))
    .catch(err => log.warn(`Restore: the absent-bytes sweep could not clear its stamps after the restore: ${peerText(err)}`)));
  logInternalAudit({
    method: 'RESTORE', path: `internal:restore:${set.backupId ?? ''}:${set.id}`,
    operation: set.outcome === 'abandoned' ? RESTORE_ABANDONED_OPERATION : RESTORE_COMPLETED_OPERATION,
    startedAt: Date.parse(set.startedAt),
  });
  const left = Object.entries(set.members).filter(([, m]) => m.state === 'abandoned').map(([id]) => id);
  if (set.outcome === 'abandoned') {
    log.warn(`restore of backup '${peerText(set.backupId ?? '')}' abandoned; not completed, so possibly half restored unless renamed since: ${left.map(s => `'${peerText(s)}'`).join(', ') || 'none'}`);
  } else {
    const out = filesOutOfStepOf(set);
    log.info(`restore of backup '${peerText(set.backupId ?? '')}' completed for ${Object.keys(set.members).length} space(s); files out of step with their records: ${out.total}`
      + (out.total > 0 ? ` (${FILE_MISMATCH_CLASSES.filter(c => out.byClass[c] > 0).map(c => `${c} ${out.byClass[c]}`).join(', ')})` : ''));
    if (out.notChecked.length > 0) {
      log.warn(`restore of backup '${peerText(set.backupId ?? '')}': files not checked for ${out.notChecked.length} space(s): ${out.notChecked.map(s => `'${peerText(s)}'`).join(', ')}; the report names the reason of each`);
    }
  }
}

/** What the members' file reports add up to: the files out of step by class and in all, and the spaces whose files were not checked. */
function filesOutOfStepOf(set: Readonly<SpaceActSet>): { total: number; byClass: Record<FileMismatchClass, number>; notChecked: string[] } {
  const byClass = Object.fromEntries(FILE_MISMATCH_CLASSES.map(c => [c, 0])) as Record<FileMismatchClass, number>;
  const notChecked: string[] = [];
  for (const [id, member] of Object.entries(set.members)) {
    const files = member.report?.['files'] as RestoreFilesReport | undefined;
    if (!files) continue;
    if (!files.checked) { notChecked.push(id); continue; }
    for (const c of FILE_MISMATCH_CLASSES) byClass[c] += files.classes[c]?.count ?? 0;
  }
  return { total: FILE_MISMATCH_CLASSES.reduce((n, c) => n + byClass[c], 0), byClass, notChecked };
}

// ── the body ───────────────────────────────────────────────────────────────────────────────────────────────────

/** An input failure, in our words, from what the backup check or the load said. */
function inputFailure(err: unknown, collection?: string): SpaceActInputFailure | null {
  if (err instanceof BackupNotWhole) return new SpaceActInputFailure(err.message.endsWith('.') ? err.message : `${err.message}.`);
  if (isDuplicateKey(err)) {
    return new SpaceActInputFailure(`the backup holds records of collection '${collection ?? ''}' that one of its unique indexes refuses.`);
  }
  return null;
}

/** The whole-backup check of each restore set that has begun, by set id: one read of every record per set, however many spaces it has. */
const wholeBackupChecks = new Map<string, Promise<void>>();

/**
 * Is the whole backup readable, once per restore SET: every record of every collection decrypts and parses, every count is the manifest's, and
 * no space that the set has yet to restore would lose links (`refuseOldLinks`) or facts (`refuseOldFacts`: the door asks that too, but it
 * never asked an act that an earlier version registered). A space that is done is not asked: this check runs again when a restore goes on
 * after a restart, and what that space got from the backup is no longer this act's to refuse.
 * Every member's body awaits this before its own check, so no space is replaced over a backup that a later space would find broken, and a
 * backup found broken fails EVERY member alike through {@link inputFailure} (the one verdict is cached under the set id, so the members do not
 * each read the backup again).
 *
 * ## What it prevents
 *
 * The door used to read every record inside the request (Q-565). The door now checks the manifest only, so this is the check that
 * guarantees "checked whole before anything is replaced" (decision 13, section 2, D-66). Without the set level, the per-space check alone
 * would replace the spaces that sort before a broken one and fail only the rest. A failure that is NOT the backup's (a file-system error)
 * is not cached, so the next member or attempt reads again.
 */
function wholeBackupOfSet(setId: string, dir: string): Promise<void> {
  let check = wholeBackupChecks.get(setId);
  if (!check) {
    const standing = new Set(entriesOfSet(setId).map(e => e.localId));
    const yetToRestore = (s: string): boolean => standing.has(s);
    check = backupIsWhole(dir, { check: refuseOldLinks(yetToRestore) }).then(manifest => refuseOldFacts(manifest.collections, yetToRestore));
    wholeBackupChecks.set(setId, check);
    check.catch((err: unknown) => { if (!(err instanceof BackupNotWhole) && wholeBackupChecks.get(setId) === check) wholeBackupChecks.delete(setId); });
  }
  return check;
}

/** The counter the backup holds for `spaceId` (0 when none): one doc of `ythril_counters`, never the collection. */
async function backupCounterOf(dir: string, counters: BackupCollection | undefined, spaceId: string): Promise<number> {
  if (!counters) return 0;
  let found = 0;
  // One doc per space, so the file is small; its wholeness was checked with the space's own files.
  for await (const doc of backupRecords(dir, counters.name)) {
    if (doc['_id'] === spaceId && typeof doc['seq'] === 'number') found = Math.max(found, doc['seq']);
  }
  return found;
}

/**
 * Refuse to replace a space that got another id since the restore was asked for (Q-1211): the rename's commit gave this act the new id, the backup knows the
 * space by the old one, and the act would empty it and load nothing. The id is read from the live config: the rename can have ended while the backup was
 * checked, which can take minutes, and the body holds a copy of its entry from before.
 */
function assertSpaceKeptItsId(entry: Readonly<SpaceActEntry>): void {
  const set = spaceActSetOf(KIND);
  if (!set || set.id !== entry.setId) return;
  const idNow = entriesOfSet(set.id).find(e => e.id === entry.id)?.localId ?? entry.localId;
  if (idNow === entry.localId && Object.hasOwn(set.members, idNow)) return;
  throw new SpaceActInputFailure(`a rename gave it the id '${idNow}' after the restore was asked for, and the backup is read by the earlier id; nothing was replaced.`);
}

/**
 * Replace one space's data with the backup's. See the module header for the order; every store operation is bounded by the runner.
 */
async function restoreSpace(ctx: SpaceActBodyContext): Promise<SpaceActBodyOutcome> {
  const spaceId = ctx.entry.localId;
  const dir = ctx.entry.backupId ? backupDirOf(ctx.entry.backupId) : null;
  if (!dir) throw new SpaceActInputFailure(`backup '${ctx.entry.backupId ?? ''}' is no longer in the backups directory.`);
  const mine = (name: string): boolean => spaceOfCollection(name) === spaceId;

  // The whole backup, once for the set and before any space of it is replaced (the door checked the manifest only); then the backup again,
  // for this space: it can have changed on disk since. Nothing is dropped before both hold.
  let manifest;
  try {
    await wholeBackupOfSet(ctx.entry.setId ?? ctx.entry.id, dir);
    const own = (s: string): boolean => s === spaceId;
    manifest = await backupIsWhole(dir, { only: n => mine(n) || n === COUNTERS, check: refuseOldLinks(own) });
    refuseOldFacts(manifest.collections, own);
  } catch (err) { throw inputFailure(err) ?? err; }

  // The floor, after the drain: no write of this space is in flight now, so no version above it can still be handed out. The counter and the
  // highest version stored at or below the cap (`highestVersionBelowCap`); a version a record holds above the cap is never the counter's.
  const floor = Math.max(await currentSeq(spaceId), await highestVersionBelowCap(spaceId));

  const db = getDb();
  const present = (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name).filter(mine);
  const fromBackup = manifest.collections.filter(c => mine(c.name));
  // A rename that failed part way has this space under two names. The door refused such a restore; one registered before that waits here, and stays owed.
  refuseRestoreWhileRenameStands(getConfig());
  assertSpaceKeptItsId(ctx.entry);
  // The file deletions on record go with the rest, as in a wipe: a deletion judged before this and stored after it would stand beside a restored file.
  markFileTombstonesDropped(spaceId);
  // The restored rows may carry no position (a pre-6.0 backup, or one taken mid-carry) or no `writtenHere`, and entries of a backup from before 7.0 hold
  // dates in another form. So the space owes its carry and the reading of its dates (Q-631), noted before its rows go: a restore that is abandoned
  // half-way leaves a space that owes both, and the jobs do them. Until then every sync door answers `positions_building`.
  await owePositions(spaceId, 'carry');
  holdStoredDatesOf(spaceId);
  for (const name of new Set([...present, ...fromBackup.map(c => c.name)])) await db.collection(name).drop();

  // Every collection of the space again, empty, with every index - the unique ones included, so the load below meets them.
  await initSpace(spaceId, { waitForVectorReady: false });

  const load = backupLoader();
  // The schema conversion run and its items describe the records as they were, toward a fingerprint and at versions the restored records do not
  // have: dropped above with the rest and never loaded, so a restored database never resumes a run toward the restored bits (Q-746, design S10).
  try {
    for (const c of fromBackup.filter(c => !NEVER_RESTORED.has(parseSpaceCollection(c.name)?.suffix ?? ''))) {
      try { await load(db, dir, c); }
      catch (err) { throw inputFailure(err, c.name) ?? err; }
    }
  } finally {
    // A restored position can lie above this process's clocks: they are read again before anything of the space is placed. And a restore is never refused
    // for want of room: the next write is measured against what it loaded. Both also after a load that failed, whose rows stay when it is abandoned.
    rereadPositionClocks(spaceId);
    storedWithoutAsking(spaceId);
  }

  // The counter: at least the floor, the backup's own counter and every version now stored (never above the cap: `raiseVersionTo`, which also
  // records the version this build has seen and keeps every other field of the counter doc).
  const counters = manifest.collections.find(c => c.name === COUNTERS);
  const target = Math.max(floor, await backupCounterOf(dir, counters, spaceId), await highestVersionBelowCap(spaceId));
  await raiseVersionTo(spaceId, target);

  // What the space owes since its rows went (above), inline, before the hold lifts. A 6.0 backup keeps its own positions (the carry fills only rows that have
  // none). No mark moves: a restore forgets receive marks and keeps the rest (`KEPT_ON_RESTORE`), and the carry's marks are the first boot's. A failure leaves
  // the marker, and the job finishes it.
  await finishPositionsOf(spaceId);
  await finishStoredDatesOf(spaceId);
  // The files are now the backup's: files written since are gone unreported and files deleted since are back below a client's cursor. The change feed's
  // floor (outside every restored collection, so a purge's floor is kept) goes to the head: every cursor from before the restore re-lists.
  await raiseFileFeedFloorToHead(spaceId);

  // Every declared unique index stands before the hold lifts (`Q-439`, `Q-445`): built on the empty collections above, asserted
  // here. One that does not is a plain error naming it - not an input failure: the act stays owed, the space held, and it is
  // tried again.
  await assertUniqueIndexesStand(spaceId);

  // The vector indexes of each collection that now holds a record (`Q-165`); a failure is reported, never a failed restore.
  let vectorIndexes: 'rebuilding' | 'failed';
  try {
    await reconcileSpaceSearchIndexes(spaceId, { waitForReady: false, force: true });
    vectorIndexes = 'rebuilding';
  } catch (err) {
    log.error(`restore: failed to rebuild vector indexes for space '${peerText(spaceId)}': ${peerText(err)}`);
    vectorIndexes = 'failed';
  }

  // The files against the restored rows: last, so nothing after it can fail the body (a retry drops and loads the space again).
  const files = await filesReportOfSpace(ctx, spaceId);
  // `edgeIndexes: { failed: [] }` says every declared unique index stood on the restored space: one that did not failed the act
  // above, so a completed restore never names one. Kept under its name for the callers that read it.
  return { report: { edgeIndexes: { failed: [] }, vectorIndexes, files } };
}

defineSpaceActBody(KIND, restoreSpace);
defineSpaceActSetHooks(KIND, { onSetEnd: onRestoreEnd });
