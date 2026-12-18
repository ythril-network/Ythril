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
import { getMongo } from '../../db/mongo.js';
import { spaceCollection } from '../../db/space-collection.js';
import { readStoredById } from '../../db/read-by-id.js';
import { log, peerText } from '../../util/log.js';
import { holdInBackground } from '../../util/background-work.js';
import { warnOnce, SAY_ONCE_WINDOW_MS } from '../../util/warn-once.js';
import { inChunks } from '../../util/chunks.js';
import { RDF_READ_FIELDS, recordTriples, type RdfRecordKind } from '../record-triples.js';
import { rdfEraReader, type RecordEra } from '../record-era.js';
import { RDF_KIND_COLLECTIONS, rdfKindCollection } from '../rdf-members.js';
import { rdfSpaceState } from '../rdf-space-state.js';
import { settledPositionCap } from '../../util/position-clock.js';
import { recordPositions } from '../../sync/record-position-stream.js';
import { termKey } from './terms.js';
import {
  applyTripleIndexBatch, formKeyOf, markTripleIndexStale, readTripleIndexState, releaseTripleIndexLease, takeTripleIndexLease,
  type BatchOutcome, type RecordChange, type StatementKeys,
} from './store.js';
import { clearableJournalRows, journalAsksForRebuild, journalRecordWrites } from './journal.js';
import { catchUpTripleIndexWith } from './read.js';
import { clusterTimeNow, commitStream, commitStreamHooks, forgetCommitFeedOf, replayChanges, timeOf, timestampOf, type CommitStream } from './commit-stream.js';

/** The most records one apply transaction writes; a batch of more is applied in chunks held to the same commit range. */
export const BATCH_RECORDS = 500;
/** The most journal batches one run applies. */
export const BATCHES_PER_RUN = 8;
/** How long a follower's lease lasts; renewed each batch. */
const LEASE_MS = 60_000;
/** How long a run for "now" waits for the stream to read past the time it read. */
const CERTIFY_MS = 5_000;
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

/** One run: see the module docblock. */
async function followOnce(spaceId: string, settledCap: () => Promise<number>, goal: RunGoal): Promise<void> {
  // A space with no RDF form has no index to follow: its events are no work and are not kept (a later index starts at its own build time).
  if (formMetaOf(spaceId) === null) { forgetCommitFeedOf(spaceId); return; }
  if (typeof (await readTripleIndexState(spaceId))?.buildId !== 'string') return;
  const stream = await commitStream();
  if (stream === null) return;
  if (!(await takeTripleIndexLease(spaceId, OWNER, LEASE_MS))) return;
  try {
    const state = await readTripleIndexState(spaceId);
    if (state === null || typeof state.buildId !== 'string' || state.status === 'stale') return;
    if (state.appliedTs === undefined) { await markTripleIndexStale(spaceId); return; }
    // R3 on every run, not only on one that applies a commit: an index of another form than the space's now is marked stale (the apply says so for a batch of
    // changes; a form change with no commit after it reached no apply, and the index stayed `ready` under a key no reader takes).
    const form = formMetaOf(spaceId);
    if (form !== null && state.formKey !== formKeyOf(form)) { await markTripleIndexStale(spaceId); return; }
    // The cap first, then the time: every position below the cap committed before the time is read.
    const cap = goal === 'now' ? await settledCap() : null;
    const target = goal === 'now' ? await clusterTimeNow() : null;
    if (!(await followCommits(spaceId, stream, target, cap))) return;
    await followJournal(spaceId);
  } finally {
    await releaseTripleIndexLease(spaceId, OWNER);
  }
}

/** A snapshot read whose time the store no longer (or not yet) serves: the run reads again at a newer time. */
function isSnapshotUnserved(err: unknown): boolean {
  const e = err as { code?: unknown; codeName?: unknown } | null;
  return e?.code === 239 || e?.code === 246 || e?.codeName === 'SnapshotTooOld' || e?.codeName === 'SnapshotUnavailable';
}

const replayRefused = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/**
 * The commits of `spaceId` up to the stream's certified time (after `target`, when given), applied (the module docblock). False when the run must stop
 * (the index went stale, the lease was lost, the space lost its form, the stream stopped).
 */
async function followCommits(spaceId: string, stream: CommitStream, target: bigint | null, cap: number | null): Promise<boolean> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (target !== null && !(await stream.untilCertified(target, Date.now() + CERTIFY_MS, spaceId))) return false;
    const upTo = stream.certified;
    const state = await readTripleIndexState(spaceId);
    if (state === null || state.status === 'stale' || state.appliedTs === undefined) return false;
    const from = timeOf(state.appliedTs);
    // A swapped-in build turns `ready` only by an apply that ends at or after the time its fill ended by (`TripleIndexState.readyAfterTs`): the fill read each
    // record at its own time, and only the keys changed in (appliedTs, a time after every read] re-read at one snapshot make the index whole at that time.
    const readyAfter = state.status === 'catching-up' && state.readyAfterTs !== undefined ? timeOf(state.readyAfterTs) : null;
    if (readyAfter !== null && upTo < readyAfter) {
      if (!(await stream.untilCertified(readyAfter, Date.now() + CERTIFY_MS, spaceId))) return false;
      continue;
    }
    if (from >= upTo && readyAfter === null) { stream.feed.applied(spaceId, from); return true; }
    let keys = stream.feed.changedBetween(spaceId, from, upTo);
    const replayed = keys === null;
    if (keys === null) {
      const replay = await replayChanges(spaceId, from, upTo);
      if (typeof replay === 'string') {
        replayRefused(spaceId, () => log.warn(`Triple index of space '${peerText(spaceId)}': its commits since the index's applied time cannot be read again (${replay}); it is rebuilt`));
        await markTripleIndexStale(spaceId);
        return false;
      }
      keys = replay;
    }
    // Nothing of the space changed in (from, upTo]: the index holds its records at upTo already, and the barrier passes on the feed (`read.ts`). A
    // swapped-in build (`catching-up`) is applied anyway, with no change, so its status turns `ready` at a time the index holds whole. So is a range this
    // feed did not hold (a restart, a forgotten space): the applied time moves to `upTo`, or the barrier would never find the feed knowing every event after it
    // and an idle space would read the records for ever after a restart.
    if (keys.length === 0 && state.status === 'ready' && !replayed) return true;
    const meta = formMetaOf(spaceId);
    if (meta === null) return false;
    let changes: RecordChange[];
    try {
      changes = await formsAt(spaceId, meta, keys, upTo);
    } catch (err) {
      if (isSnapshotUnserved(err)) continue;
      throw err;
    }
    const outcome = await applyInChunks(spaceId, meta, changes, state.appliedTs, timestampOf(upTo), target !== null && cap !== null && upTo >= target ? cap - 1 : 0);
    if (outcome === 'applied') { stream.feed.applied(spaceId, upTo); return true; }
    if (outcome !== 'moved') return false;
  }
  return true;
}

/** `changes` applied in chunks of {@link BATCH_RECORDS}, each held to the commit range `[from, to)`, the last moving `appliedTs` to `to`. */
async function applyInChunks(spaceId: string, meta: SpaceMeta, changes: readonly RecordChange[], from: Timestamp, to: Timestamp, appliedPos: number): Promise<BatchOutcome> {
  // A range with no change still applies once: a swapped-in build (`catching-up`) turns `ready` and `appliedTs` moves only through an apply. `inChunks` of an
  // empty list is no chunk at all, which left every freshly built index `catching-up` for ever (the first run of the set: 40 specs "not ready after 40 follower runs").
  const chunks: Array<readonly RecordChange[]> = changes.length === 0 ? [[]] : inChunks([...changes], BATCH_RECORDS);
  let outcome: BatchOutcome = 'applied';
  for (const [i, chunk] of chunks.entries()) {
    const last = i === chunks.length - 1;
    outcome = await applyTripleIndexBatch(spaceId, {
      formKey: formKeyOf(meta), owner: OWNER, changes: chunk, commits: { from, to, move: last }, appliedPos: last ? appliedPos : 0, ...(last ? { status: 'ready' as const } : {}),
    });
    if (outcome !== 'applied') return outcome;
    if (!last && !(await takeTripleIndexLease(spaceId, OWNER, LEASE_MS))) return 'lease-lost';
  }
  return outcome;
}

/**
 * The journal's part of a run (`journal.ts`): a row `*` marks the index stale; otherwise the rows that may be cleared (done, or abandoned) are read
 * FIRST, then the records they name, and each batch applies those records' current forms and deletes exactly those rows in one transaction. A row
 * read as not done stays for a later run, so a write still in flight is never passed. The stream applies the same commits in its own order; this
 * part only clears the rows the barrier still reads (round 2 of the design removes it).
 */
async function followJournal(spaceId: string): Promise<void> {
  for (let batch = 1; batch <= BATCHES_PER_RUN; batch++) {
    if (await journalAsksForRebuild(spaceId)) { await markTripleIndexStale(spaceId); return; }
    const rows = await clearableJournalRows(spaceId, BATCH_RECORDS);
    if (rows.length === 0) return;
    const meta = formMetaOf(spaceId);
    if (meta === null) return;
    const keys = rows.map(r => r.key).filter((key) => {
      const cut = key.indexOf(':');
      return cut > 0 && RDF_KIND_COLLECTIONS.some(c => c.kind === key.slice(0, cut));
    });
    const outcome = await applyTripleIndexBatch(spaceId, {
      formKey: formKeyOf(meta), owner: OWNER, changes: await formsAt(spaceId, meta, keys, null), appliedPos: 0, clearJournal: rows.map(r => r._id),
    });
    if (outcome !== 'applied' || rows.length < BATCH_RECORDS) return;
    if (!(await takeTripleIndexLease(spaceId, OWNER, LEASE_MS))) return;
  }
}

/** The fields a record's statements read, and its position: what the follower, a rebuild and the verify read of a record. */
export const projectionOf = (kind: RdfRecordKind): Record<string, 1> => Object.fromEntries([...RDF_READ_FIELDS[kind], 'pos'].map(f => [f, 1 as const]));

/**
 * The statements of each record `keys` names (`<kind>:<id>`), read at a snapshot of the commit time `at` (one snapshot session for all of them), or now
 * when `at` is `null` (the journal's part). A record absent there states nothing, so its statements are dropped.
 */
async function formsAt(spaceId: string, meta: SpaceMeta, keys: readonly string[], at: bigint | null): Promise<RecordChange[]> {
  const byKind = new Map<RdfRecordKind, string[]>();
  for (const key of keys) {
    const cut = key.indexOf(':');
    const kind = key.slice(0, cut) as RdfRecordKind;
    const ids = byKind.get(kind);
    if (ids) ids.push(key.slice(cut + 1)); else byKind.set(kind, [key.slice(cut + 1)]);
  }
  const session = at === null ? null : getMongo().startSession({ snapshot: true });
  // The driver reads at `snapshotTime` when it is set before the session's first read (`atClusterTime`), and sets it from the first answer otherwise.
  if (session !== null && at !== null) (session as unknown as { snapshotTime?: Timestamp }).snapshotTime = timestampOf(at);
  try {
    const eras = rdfEraReader(spaceId, meta);
    const changes: RecordChange[] = [];
    for (const [kind, ids] of byKind) {
      const docs = await readStoredById<Record<string, unknown>>(spaceCollection(spaceId, rdfKindCollection(kind)), ids, projectionOf(kind),
        session !== null ? { session } : {});
      const eraOf = await eras.eraOf(kind, [...docs.values()]);
      for (const id of ids) {
        const doc = docs.get(id) ?? null;
        changes.push({ kind, id, pos: typeof doc?.['pos'] === 'number' ? doc['pos'] : 0, statements: doc === null ? [] : statementsOf(meta, kind, doc, eraOf(doc)) });
      }
    }
    return changes;
  } finally {
    await session?.endSession();
  }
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
