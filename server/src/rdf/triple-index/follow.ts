/**
 * The follower of a space's triple index: it applies the space's commits to the index in the store's commit order, as this process's change stream
 * shows them (Q-961 S15; the barrier design's option C, build plan round 1; bundle-273 Q-764 S1 for the stored shape and R3).
 *
 * ## The question it answers
 *
 * "Bring this space's index up to its records at a commit time `S`, every commit at or before `S` whole, none after it." The stream (`commit-stream.ts`)
 * wakes it for every space whose events it read; the query barrier (`read.ts`) and the specs ask it for "now" ({@link followTripleIndexNow}). A
 * write's acknowledgement does not wait for it (owner decision on Q-961): the barrier sends a query to the records, or waits, until the index holds
 * every write acknowledged before the query.
 *
 * ## How
 *
 * One run per space at a time in this process (a second call while one runs waits for the run after it), and one follower per space across processes (a
 * lease in `rdf_state`, checked again inside each batch). A run takes `S`, the last commit time every event of which the stream has read
 * (`CommitStream.certified`; a run for "now" first waits until the stream has read past a time read now, ticking an idle store), reads the stored applied
 * time `A`, and takes the records that changed in `(A, S]`: from the stream's feed, or, when the feed does not reach back to `A` (this process started
 * after it, a swap set `A` back, the feed forgot), from the store's history (`replayChanges`). A history that no longer reaches `A` marks the index stale,
 * and the upkeep rebuilds it. Every one of those records is read at a snapshot of `S` (one snapshot session for the batch), and applied in chunks of
 * {@link BATCH_RECORDS} records, each held to a stored applied time in `[A, S)`, the last writing `appliedTs = S` (`store.ts` `CommitRange`).
 *
 *  - **R3: one form per index.** Each run marks an index of another form than the space's now `stale` and applies nothing, and each batch computes its forms
 *    with the space's resolved meta and hands its key to the apply, which marks one `stale` that changed form since the run began.
 *  - **A transaction whole.** `S` is one tick below the stream's position, never the last event read, so every event of a commit time in the batch is in
 *    it (`commit-feed.ts`); the forms are read at `S` itself, so a commit after `S` is in none of them.
 *  - **A write of several commits whole.** A write outside a transaction commits once per row, so `S` inside it leaves the index holding it
 *    in part. A write of two or more rows writes an open-write marker for its span (`open-writes.ts`), and `S` is cut back to a time no marker is open at;
 *    the run for the write's commits runs when its marker is removed (the stream wakes the follower).
 *  - **An apply in chunks, held.** A chunk but the last leaves the index `catching-up` and `appliedTs` where it was; a swap between the run's read and any
 *    chunk's apply is another build, which no chunk lands on (`TripleIndexBatch.buildId`).
 *  - **No form read after the applied time.** The journal part of a run clears rows and writes no form (`followJournal`).
 *  - **`appliedPos` for the drift verify.** A run for "now" reads the records stream's settled cap before the time it waits for, so every position below
 *    the cap committed at or before `S`, and moves `appliedPos` to one below it.
 *
 * A space with RDF off has no index and the follower does nothing for it; a space whose RDF is on but unsettled (a contested base, a term clash) is not
 * followed until it is settled. Nor does it start an index: a space whose index has no state row, or one no rebuild wrote, is left alone until the
 * rebuild's swap writes the state (the upkeep builds it). An index whose state has no applied time (written before S15) is marked stale and rebuilt.
 */
import { randomBytes } from 'node:crypto';
import type { Timestamp } from 'mongodb';
import type { SpaceMeta } from '@ythril-network/schema';
import { getConfig } from '../../config/loader.js';
import { inReadSession } from '../../db/bounded-transaction.js';
import { spaceCollection } from '../../db/space-collection.js';
import { readStoredById } from '../../db/read-by-id.js';
import { log, peerText } from '../../util/log.js';
import { holdInBackground } from '../../util/background-work.js';
import { warnOnce, SAY_ONCE_WINDOW_MS } from '../../util/warn-once.js';
import { inChunks } from '../../util/chunks.js';
import { RDF_READ_FIELDS, recordTriples, type RdfRecordKind } from '../record-triples.js';
import { rdfEraReader, type RecordEra } from '../record-era.js';
import { rdfKindCollection } from '../rdf-kind-collections.js';
import { rdfSpaceState } from '../rdf-space-state.js';
import { settledPositionCap } from '../../util/position-clock.js';
import { recordPositions } from '../../sync/record-position-stream.js';
import { termKey } from './terms.js';
import {
  applyTripleIndexBatch, formKeyOf, markTripleIndexStale, readTripleIndexState, releaseTripleIndexLease, takeTripleIndexLease,
  type BatchOutcome, type RecordChange, type StatementKeys,
} from './store.js';
import { clearableJournalRows, journalAsksForRebuild, journalRecordWrites } from './journal.js';
import { sweepMarkers, timeWithNoWriteOpen, untilWritesEnded } from './open-writes.js';
import { catchUpTripleIndexWith } from './read.js';
import { clusterTimeNow, commitStream, commitStreamHooks, forgetCommitFeedOf, replayChanges, type CommitStream } from './commit-stream.js';
import { timeOf, timestampOf } from './cluster-time.js';

/** The most records one apply transaction writes; a batch of more is applied in chunks held to the same commit range. */
export const BATCH_RECORDS = 500;
/** The most journal batches one run applies. */
export const BATCHES_PER_RUN = 8;
/** How long a follower's lease lasts; renewed each batch. */
const LEASE_MS = 60_000;
/** How long a run for "now" waits for the stream to read past the time it read. */
const CERTIFY_MS = 5_000;
/** How long a run for a time read now waits, once, for the writes in flight at that time to end; its lease is renewed every quarter of {@link LEASE_MS} meanwhile. */
const WRITE_WAIT_MS = 1_500;
/** How often a run tries again when another apply or a swap moved the stored applied time between its read and its apply. */
const ATTEMPTS = 4;
/** This process's name as a lease owner. */
const OWNER = `follower-${process.pid}-${randomBytes(6).toString('hex')}`;

/**
 * The resolved meta of `spaceId` when its records have an RDF form now (`rdfSpaceState`, the one rule the exports ask); `null` when RDF is
 * off (the space has no index) or its names are not settled (it is not followed until they are). The fingerprint is not asked for.
 */
export function formMetaOf(spaceId: string): SpaceMeta | null {
  const state = rdfSpaceState(getConfig(), spaceId, undefined, () => '');
  return state.ok ? state.meta : null;
}

/** Whether a run brings the index up to a time read now (`now`), or to what the stream has read so far (`read`: a wake by the stream). */
type RunGoal = 'now' | 'read';

/** Per space: the run in progress, and the run queued after it (which every caller arriving meanwhile shares). */
const running = new Map<string, Promise<void>>();
const queued = new Map<string, { run: Promise<void>; goal: RunGoal }>();

/**
 * Bring `spaceId`'s index up to its records now. `settledCap` is the records stream's settled cap for the space (read before the time the run waits
 * for, so `appliedPos` moves to one below it). Resolves when a run that started after this call has finished; rejects with that run's failure.
 */
export function followTripleIndex(spaceId: string, settledCap: () => Promise<number>, goal: RunGoal = 'now'): Promise<void> {
  const waiting = queued.get(spaceId);
  if (waiting && (waiting.goal === 'now' || goal === 'read')) return waiting.run;
  const before = running.get(spaceId) ?? Promise.resolve();
  const entry: { run: Promise<void>; goal: RunGoal } = { run: Promise.resolve(), goal };
  entry.run = before.catch(() => undefined).then(() => {
    if (queued.get(spaceId) === entry) queued.delete(spaceId);
    return followOnce(spaceId, settledCap, goal);
  });
  queued.set(spaceId, entry);
  const settled = entry.run.catch(() => undefined).finally(() => { if (running.get(spaceId) === settled) running.delete(spaceId); });
  running.set(spaceId, settled);
  return entry.run;
}

/**
 * Follow every space's commits through this process's change stream. Called once by the application at its start (`app.ts`, which the server and every
 * in-process test door load), never by a reader.
 */
export function followRecordWrites(): void {
  commitStreamHooks({ wake: wakeFollower, replaced: indexReplacedUnderIt });
  journalRecordWrites(wakeFollower);
  catchUpTripleIndexWith(followTripleIndexNow);
}

/** A failure of a run nobody waits for is said once per window and space: the next commit, or the barrier's catch-up, runs it again. */
const wakeFailed = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

const capOf = (spaceId: string) => () => settledPositionCap(recordPositions, spaceId);

/** Run `spaceId`'s follower up to a time read now: the read side's catch-up (`read.ts`) and the specs'. */
export function followTripleIndexNow(spaceId: string): Promise<void> {
  return followTripleIndex(spaceId, capOf(spaceId), 'now');
}

/** Run `spaceId`'s follower up to what the stream has read, not awaited: the stream read commits of the space, or a journaled write answered. */
function wakeFollower(spaceId: string): void {
  // Held as the space's background work, so a wait for the space and the shutdown's drain see the index rows this run writes.
  holdInBackground('triple-index-follow', spaceId, followTripleIndex(spaceId, capOf(spaceId), 'read').catch((err: unknown) => wakeFailed(spaceId,
    () => log.warn(`Triple index of space '${peerText(spaceId)}': the follower failed; the next commit runs it again: ${peerText(String(err))}`))));
}

/** A record collection of `spaceId` was dropped or renamed: no event names what it held, so its index is marked stale and rebuilt. */
function indexReplacedUnderIt(spaceId: string): void {
  if (formMetaOf(spaceId) === null) return;
  holdInBackground('triple-index-follow', spaceId, (async () => {
    if ((await readTripleIndexState(spaceId)) !== null) await markTripleIndexStale(spaceId);
  })().catch((err: unknown) => wakeFailed(spaceId,
    () => log.warn(`Triple index of space '${peerText(spaceId)}': a replaced record collection could not mark the index stale: ${peerText(String(err))}`))));
}

/**
 * End a run that applies nothing: the index is to be rebuilt (`staleOf`: marked stale first, when it names a build), the markers its writes left are cleared, and
 * the events the feed holds of the space are dropped, since a rebuild replays what came after its own start from the store's history.
 */
async function endWithoutApplying(spaceId: string, stream: CommitStream, staleOf?: string): Promise<void> {
  if (staleOf !== undefined) await markTripleIndexStale(spaceId, staleOf);
  await sweepMarkers(spaceId, null, clusterTimeNow);
  stream.feed.forgetUpTo(spaceId, stream.certified);
}

/** One run: see the module docblock. */
async function followOnce(spaceId: string, settledCap: () => Promise<number>, goal: RunGoal): Promise<void> {
  // A space with no RDF form has no index to follow: its events are no work and are not kept (a later index starts at its own build time). A marker its
  // writes left is cleared all the same, in every state the index is in: a marker that nothing sweeps would leak.
  if (formMetaOf(spaceId) === null) { await sweepMarkers(spaceId, null, clusterTimeNow); forgetCommitFeedOf(spaceId); return; }
  const first = await readTripleIndexState(spaceId);
  if (typeof first?.buildId !== 'string' || first.status === 'stale' || first.appliedTs === undefined) await sweepMarkers(spaceId, null, clusterTimeNow);
  const stream = await commitStream();
  if (stream === null) return;
  // A run that returns early applies nothing, so the events the feed holds of the space would stay (every record event of every space enters it): it
  // forgets what nothing will use. An index no rebuild wrote, a stale one or one of another form is rebuilt, and a rebuild replays from the store's history
  // what came after its own start, so the events up to now are no use. What the stored applied time already holds is dropped whoever applied it.
  if (typeof first?.buildId !== 'string') { stream.feed.forgetUpTo(spaceId, stream.certified); return; }
  if (first.appliedTs !== undefined) stream.feed.applied(spaceId, timeOf(first.appliedTs));
  if (!(await takeTripleIndexLease(spaceId, OWNER, LEASE_MS))) return;
  try {
    const state = await readTripleIndexState(spaceId);
    if (state === null || typeof state.buildId !== 'string' || state.status === 'stale') { await endWithoutApplying(spaceId, stream); return; }
    if (state.appliedTs === undefined) { await endWithoutApplying(spaceId, stream, state.buildId); return; }
    // On every run, not only on one that applies a commit: an index of another form than the space's now is marked stale (the apply says so for a batch of
    // changes; a form change with no commit after it reached no apply, and the index stayed `ready` under a key no reader takes).
    const form = formMetaOf(spaceId);
    if (form !== null && state.formKey !== formKeyOf(form)) { await endWithoutApplying(spaceId, stream, state.buildId); return; }
    // The cap first, then the time: every position below the cap committed before the time is read.
    const cap = goal === 'now' ? await settledCap() : null;
    const target = goal === 'now' ? await clusterTimeNow() : null;
    if (!(await followCommits(spaceId, stream, target, cap))) return;
    await followJournal(spaceId);
  } finally {
    await releaseTripleIndexLease(spaceId, OWNER);
  }
}

/** The store's error codes for a snapshot time it no longer serves (`SnapshotTooOld`) and one it does not serve yet (`SnapshotUnavailable`). */
const SNAPSHOT_TOO_OLD = 239;
const SNAPSHOT_UNAVAILABLE = 246;

/** A snapshot read whose time the store no longer (or not yet) serves: the run reads again at a newer time. */
function isSnapshotUnserved(err: unknown): boolean {
  const e = err as { code?: unknown; codeName?: unknown } | null;
  return e?.code === SNAPSHOT_TOO_OLD || e?.code === SNAPSHOT_UNAVAILABLE || e?.codeName === 'SnapshotTooOld' || e?.codeName === 'SnapshotUnavailable';
}

const replayRefused = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/**
 * The commits of `spaceId` up to the stream's certified time (after `target`, when given), applied (the module docblock). False when the run must stop
 * (the index went stale, the lease was lost, the space lost its form, the stream stopped).
 */
async function followCommits(spaceId: string, stream: CommitStream, target: bigint | null, cap: number | null): Promise<boolean> {
  let wanted = target;
  let waited = false;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (wanted !== null && !(await stream.untilCertified(wanted, Date.now() + CERTIFY_MS))) return false;
    const certified = stream.certified;
    const state = await readTripleIndexState(spaceId);
    if (state === null || state.status === 'stale' || state.appliedTs === undefined) return false;
    const from = timeOf(state.appliedTs);
    // The end of the run is a time no write of several commits is half done at (`open-writes.ts`): a write outside a transaction commits once per row, and an
    // index that stands inside it shows it in part. A write still open holds the run at the time it began; it runs again when the write ends.
    let upTo: bigint;
    let cutBy: string[];
    try {
      ({ at: upTo, cutBy } = await timeWithNoWriteOpen(spaceId, certified, from));
    } catch (err) {
      if (isSnapshotUnserved(err)) continue;
      throw err;
    }
    // A run for a time read now (a query's catch-up) that an open write cuts below that time waits ONCE for the writes in flight at that time, which take
    // milliseconds, and reaches a time after they ended: the query is then answered by the index, not sent to the records for those writes' sake. The wait polls
    // with a backoff and renews the lease, and a write that begins meanwhile is not waited for: what stands below it is applied (a wait per write, polled every
    // 5 ms with the lease held and not renewed, held a query for as many waits as there were writes). A run for what the stream has read (`wanted` null) does not
    // wait: the end of the write wakes it.
    if (wanted !== null && upTo < wanted && cutBy.length > 0 && !waited) {
      waited = true;
      const renew = (): Promise<boolean> => takeTripleIndexLease(spaceId, OWNER, LEASE_MS);
      const outcome = await untilWritesEnded(spaceId, cutBy, Date.now() + WRITE_WAIT_MS, renew, LEASE_MS / 4);
      if (outcome === 'lease-lost' || !(await renew())) return false;
      if (outcome === 'ended') {
        wanted = await clusterTimeNow();
        attempt--;
        continue;
      }
      // The write did not end in time: what stands below it is applied all the same (the query reads the records for the write's sake, and the next run
      // starts from there).
    }
    // A swapped-in build turns `ready` only by an apply that ends at or after the time its fill ended by (`TripleIndexState.readyAfterTs`): the fill read each
    // record at its own time, and only the keys changed in (appliedTs, a time after every read] re-read at one snapshot make the index whole at that time.
    // A run cut between its chunks leaves the same mark at its end time (`store.ts` `applyTripleIndexBatch`).
    const readyAfter = state.status === 'catching-up' && state.readyAfterTs !== undefined ? timeOf(state.readyAfterTs) : null;
    if (readyAfter !== null && upTo < readyAfter) {
      if (!(await stream.untilCertified(readyAfter, Date.now() + CERTIFY_MS))) return false;
      // Cut back by a write still open: the run has nothing to end at until that write does (its end wakes the follower).
      if (certified >= readyAfter) return true;
      continue;
    }
    if (from >= upTo && readyAfter === null) { await markPositionReached(spaceId, state, target, cap, from); stream.feed.applied(spaceId, from); return true; }
    let keys = stream.feed.changedBetween(spaceId, from, upTo);
    const replayed = keys === null;
    if (keys === null) {
      const replay = await replayChanges(spaceId, from, upTo);
      if (typeof replay === 'string') {
        replayRefused(spaceId, () => log.warn(`Triple index of space '${peerText(spaceId)}': its commits since the index's applied time cannot be read again (${replay}); it is rebuilt`));
        await markTripleIndexStale(spaceId, state.buildId);
        return false;
      }
      keys = replay;
    }
    // Nothing of the space changed in (from, upTo]: the index holds its records at upTo already, and the barrier passes on the feed (`read.ts`). A
    // swapped-in build (`catching-up`) is applied anyway, with no change, so its status turns `ready` at a time the index holds whole. So is a range this
    // feed did not hold (a restart, a forgotten space): the applied time moves to `upTo`, or the barrier would never find the feed knowing every event after it
    // and an idle space would read the records for ever after a restart.
    if (keys.length === 0 && state.status === 'ready' && !replayed) { await markPositionReached(spaceId, state, target, cap, upTo); return true; }
    const meta = formMetaOf(spaceId);
    if (meta === null) return false;
    let outcome: BatchOutcome;
    try {
      outcome = await applyInChunks(spaceId, meta, state.buildId, keys, state.appliedTs, upTo, target !== null && cap !== null && upTo >= target ? cap - 1 : 0);
    } catch (err) {
      if (isSnapshotUnserved(err)) continue;
      throw err;
    }
    if (outcome === 'applied') { stream.feed.applied(spaceId, upTo); return true; }
    if (outcome !== 'moved') return false;
  }
  return true;
}

/**
 * A run for "now" that finds the index holding everything up to `covered`, at or after the time it read after `cap`, and nothing to apply: the stream's own wake
 * applied the writes first, and `appliedPos` stood where an earlier run left it, so the drift verify read an idle space as behind for ever. Every position
 * below `cap` committed before `target`, which the index holds, so `appliedPos` moves to one below it, with no change and no commit range.
 */
async function markPositionReached(spaceId: string, state: { status: string; appliedPos: number; buildId?: string | undefined }, target: bigint | null, cap: number | null, covered: bigint): Promise<void> {
  if (target === null || cap === null || covered < target || state.status !== 'ready' || cap - 1 <= state.appliedPos) return;
  const meta = formMetaOf(spaceId);
  if (meta === null) return;
  await applyTripleIndexBatch(spaceId, { formKey: formKeyOf(meta), owner: OWNER, changes: [], appliedPos: cap - 1, ...(typeof state.buildId === 'string' ? { buildId: state.buildId } : {}) });
}

/**
 * The records `keys` name, read at a snapshot of `upTo` and applied in chunks of {@link BATCH_RECORDS}: each chunk's forms are read when its turn comes, so a run
 * holds one chunk's records and statements at a time, whatever the feed's cap lets it name (200 000 keys for a held-back bulk import). Each chunk is held to the
 * commit range `[from, upTo)` and to the build `buildId` the run read (a swap that came between its read and its apply is another index: the apply does not
 * land, `store.ts`), the last moving `appliedTs` to `upTo`. A chunk but the last leaves the index `catching-up`: it holds the first chunk's records and not the
 * next's, and a verdict that re-reads the state under an earlier read time (the second look after a catch-up, `read.ts`) must not take it.
 */
async function applyInChunks(spaceId: string, meta: SpaceMeta, buildId: string | undefined, keys: readonly string[], from: Timestamp, upTo: bigint, appliedPos: number): Promise<BatchOutcome> {
  // A range with no change still applies once: a swapped-in build (`catching-up`) turns `ready` and `appliedTs` moves only through an apply. `inChunks` of an
  // empty list is no chunk at all, which left every freshly built index `catching-up` for ever (the first run of the set: 40 specs "not ready after 40 follower runs").
  const chunks: Array<readonly string[]> = keys.length === 0 ? [[]] : inChunks([...keys], BATCH_RECORDS);
  const to = timestampOf(upTo);
  let outcome: BatchOutcome = 'applied';
  for (const [i, chunk] of chunks.entries()) {
    const last = i === chunks.length - 1;
    const changes = chunk.length === 0 ? [] : await formsAt(spaceId, meta, chunk, upTo);
    outcome = await applyTripleIndexBatch(spaceId, {
      formKey: formKeyOf(meta), owner: OWNER, changes, commits: { from, to, move: last }, appliedPos: last ? appliedPos : 0,
      status: last ? 'ready' : 'catching-up', ...(buildId !== undefined ? { buildId } : {}),
    });
    if (outcome !== 'applied') return outcome;
    if (!last && !(await takeTripleIndexLease(spaceId, OWNER, LEASE_MS))) return 'lease-lost';
  }
  return outcome;
}

/**
 * The journal's part of a run (`journal.ts`): a row `*` marks the index stale; otherwise the rows that may be cleared (done, or abandoned) are deleted,
 * each batch in one transaction. A row read as not done stays for a later run, so a write still in flight is never passed. The change stream shows the
 * same writes to the follower, which applies them at their commit time (`followCommits`), so this part writes no form: a form read now, newer than the applied
 * time, left the index holding a later commit in part (one record of a transaction, not the other). It only clears
 * the rows the barrier still reads (round 2 of the design removes it): a write whose event is not yet applied is found by the barrier in the feed.
 */
async function followJournal(spaceId: string): Promise<void> {
  for (let batch = 1; batch <= BATCHES_PER_RUN; batch++) {
    if (await journalAsksForRebuild(spaceId)) { await markTripleIndexStale(spaceId); return; }
    const rows = await clearableJournalRows(spaceId, BATCH_RECORDS);
    if (rows.length === 0) return;
    const meta = formMetaOf(spaceId);
    if (meta === null) return;
    const outcome = await applyTripleIndexBatch(spaceId, {
      formKey: formKeyOf(meta), owner: OWNER, changes: [], appliedPos: 0, clearJournal: rows.map(r => r._id),
    });
    if (outcome !== 'applied' || rows.length < BATCH_RECORDS) return;
    if (!(await takeTripleIndexLease(spaceId, OWNER, LEASE_MS))) return;
  }
}

/** The fields a record's statements read, and its position: what the follower, a rebuild and the verify read of a record. */
export const projectionOf = (kind: RdfRecordKind): Record<string, 1> => Object.fromEntries([...RDF_READ_FIELDS[kind], 'pos'].map(f => [f, 1 as const]));

/**
 * The statements of each record `keys` names (`<kind>:<id>`), read at a snapshot of the commit time `at` (one snapshot session for all of them). A record
 * absent there states nothing, so its statements are dropped.
 */
async function formsAt(spaceId: string, meta: SpaceMeta, keys: readonly string[], at: bigint): Promise<RecordChange[]> {
  const byKind = new Map<RdfRecordKind, string[]>();
  for (const key of keys) {
    const cut = key.indexOf(':');
    const kind = key.slice(0, cut) as RdfRecordKind;
    const ids = byKind.get(kind);
    if (ids) ids.push(key.slice(cut + 1)); else byKind.set(kind, [key.slice(cut + 1)]);
  }
  // A snapshot read at `at` (`inReadSession` sets the session's `snapshotTime` before its first read).
  return inReadSession(async (session) => {
    const eras = rdfEraReader(spaceId, meta);
    const changes: RecordChange[] = [];
    for (const [kind, ids] of byKind) {
      const docs = await readStoredById<Record<string, unknown>>(spaceCollection(spaceId, rdfKindCollection(kind)), ids, projectionOf(kind), { session });
      const eraOf = await eras.eraOf(kind, [...docs.values()]);
      for (const id of ids) {
        const doc = docs.get(id) ?? null;
        changes.push({ kind, id, pos: typeof doc?.['pos'] === 'number' ? doc['pos'] : 0, statements: doc === null ? [] : statementsOf(meta, kind, doc, eraOf(doc)) });
      }
    }
    return changes;
  }, timestampOf(at));
}

/**
 * The statements of one stored record, as the export's mapper gives them (RDF 1.2 edge details, no agent memory), with the record's era (Q-1002,
 * read through `record-era.ts` for its page, as the export reads it).
 */
export function statementsOf(meta: SpaceMeta, kind: RdfRecordKind, doc: Record<string, unknown>, era: RecordEra): StatementKeys[] {
  const form = recordTriples(meta, kind, doc, { edgeDetails: 'rdf12', era });
  if (form.leftOut !== undefined) return [];
  return form.quads.map(q => [termKey(q.subject), termKey(q.predicate), termKey(q.object)] as const);
}
