/**
 * The follower of a space's triple index: it applies the records the space's stream positions to the index, before the write that
 * positioned them answers (bundle-273, Q-764 S1; design-r2 R1, R3, R4, R7).
 *
 * ## The question it answers
 *
 * "Bring this space's index up to the records as they are now." The records stream (`sync/record-position-stream.ts`) calls it after every
 * write it held has settled (`afterSettle`, `util/position-clock.ts`), so a door answers after its statements are indexed, unless the run
 * fails or takes too long ("How long a run may take"). A failure here never fails the write: the clock logs it, and the next run applies
 * what this one did not.
 *
 * ## How
 *
 * One run per space at a time in this process (a second call while one runs waits for the run after it, which reads everything the first
 * missed), and one follower per space across processes (a lease in `rdf_state`, checked again inside each batch). A run reads the settled cap
 * FIRST, then, in batches of at most {@link BATCH_RECORDS} by position, every row of the six record collections and of `tombstones` above
 * where it stands, and applies each record's form now (`store.ts`):
 *
 *  - **R1: every visible record above `appliedPos`, whatever the cap.** A transaction that holds a floor keeps the cap below it for as long as
 *    it runs; a write above the floor that committed is applied anyway. `appliedPos` moves only to `cap - 1` (or to the last row of a batch
 *    that is not the last), so a record below the cap that was not yet visible is read again by the next run. Applying a record twice is a
 *    no-op: the apply diffs against the record's stored row.
 *  - **R3: one form per index.** Each batch takes a snapshot of the space's resolved meta, computes its forms with it, and hands its key to
 *    the apply, which compares it with the stored `formKey` inside the transaction: another form marks the index `stale` and applies nothing.
 *    A rebuild (slice S4) is what makes a stale index ready again.
 *  - **R4: a tombstone is read too.** A record removed with its tombstone never shows its own row again, so the tombstones are read by
 *    position as well, and the record's current row is read for each: absent, its statements are dropped.
 *  - **R7: no row filter.** The record collections are read whole (a fork row, a chunk, a soft delete, a feed marker included): a row the
 *    form leaves out is a record with no statements, and its statements are dropped.
 *
 * ## How long a run may take
 *
 * A run ends at a deadline of its own (`withinWriteBound`, `db/write-bound.ts`), whoever started it. Every positioned write of the space
 * waits for a run, some of them counted as open, and the runs of a space queue behind each other: one call the store never answered held
 * every later write of the space, and a wipe or deletion that waits for the counted ones (Q-1192). The bound stands here and not in the
 * hook, because a run the journal or a query started blocks the same queue. The starter's scope is left first: a request that is nearly
 * over would cut the run off, and one that has ended would bound nothing.
 *
 * A run that is cut off rejects, which frees its place in the queue. What it committed stays, since each batch moves `appliedPos` in its
 * own transaction, and the next run goes on from there; until then the queries read the records.
 *
 * A write that stands in a scope with a deadline (a peer's page has one for all its records) waits for its run only within the
 * share of the scope's time that all its writes have together (`waitForShared`, `db/write-bound.ts`), so what comes after them still has
 * time; the run then goes on as the space's background work.
 *
 * A batch that does not fit the deadline would be cut off by every run, so the run after a failed one takes half as many records, and batches
 * that land quickly grow back (`batch-size.ts`). A run ends before a batch it has no time left for; the next run goes on from there.
 *
 * A space with RDF off has no index and the follower does nothing for it; a space whose RDF is on but unsettled (a contested base, a term
 * clash) is not followed until it is settled. Nor does it start an index: a space whose index has no state row, or one no rebuild wrote, is
 * left alone until the rebuild's swap writes the state (the upkeep builds it), so a write in it does no index work meanwhile (P2).
 */
import { randomUUID } from 'node:crypto';
import type { SpaceMeta } from '@ythril-network/schema';
import { getConfig } from '../../config/loader.js';
import { col, asFilter } from '../../db/mongo.js';
import { spaceCollection } from '../../db/space-collection.js';
import { readStoredById } from '../../db/read-by-id.js';
import {
  CLAIM_OP_MS, outsideWriteBound, waitForShared, withinHousekeepingBound, withinWriteBound, writeTimeoutMs,
} from '../../db/write-bound.js';
import { log, peerText } from '../../util/log.js';
import { holdInBackground } from '../../util/background-work.js';
import { warnOnce, SAY_ONCE_WINDOW_MS } from '../../util/warn-once.js';
import { outsideTheWalk } from '../../util/one-clock-wait.js';
import { RDF_READ_FIELDS, recordTriples, type RdfRecordKind } from '../record-triples.js';
import { rdfEraReader, type RecordEra } from '../record-era.js';
import { RDF_KIND_COLLECTIONS, rdfKindCollection } from '../rdf-members.js';
import { rdfSpaceState } from '../rdf-space-state.js';
import { onSettled, settledPositionCap, type SettledHook } from '../../util/position-clock.js';
import { recordPositions } from '../../sync/record-position-stream.js';
import { termKey } from './terms.js';
import {
  applyTripleIndexBatch, formKeyOf, markTripleIndexStale, readTripleIndexState, releaseTripleIndexLease, takeTripleIndexLease,
  type RecordChange, type StatementKeys,
} from './store.js';
import { clearableJournalRows, journalAsksForRebuild, journalRecordWrites } from './journal.js';
import { catchUpTripleIndexWith } from './read.js';
import { BatchSize, FULL_BATCH } from './batch-size.js';

/** The most records one batch applies, in one transaction. */
export const BATCH_RECORDS = FULL_BATCH;
/** The most batches one run applies: a space far behind (records landed in bulk above its rebuild) is caught up over several writes, `catching-up` meanwhile. */
export const BATCHES_PER_RUN = 8;
/** How long a follower's lease lasts; renewed each batch. */
const LEASE_MS = 60_000;
/** This process's name as a lease owner. */
const OWNER = randomUUID();

/**
 * The resolved meta of `spaceId` when its records have an RDF form now (`rdfSpaceState`, the one rule the exports ask); `null` when RDF is
 * off (the space has no index) or its names are not settled (it is not followed until they are). The fingerprint is not asked for.
 */
export function formMetaOf(spaceId: string): SpaceMeta | null {
  const state = rdfSpaceState(getConfig(), spaceId, undefined, () => '');
  return state.ok ? state.meta : null;
}

/** Per space: the run in progress, and the run queued after it (which every caller arriving meanwhile shares). */
const running = new Map<string, Promise<void>>();
const queued = new Map<string, Promise<void>>();

/**
 * Bring `spaceId`'s index up to its records. `settledCap` is the records stream's settled cap for the space (the clock hands it in, so this
 * module does not import the stream). Resolves when a run that started after this call has finished; rejects with that run's failure.
 */
export function followTripleIndex(spaceId: string, settledCap: () => Promise<number>): Promise<void> {
  const waiting = queued.get(spaceId);
  if (waiting) return waiting;
  const before = running.get(spaceId) ?? Promise.resolve();
  const run = before.catch(() => undefined).then(() => {
    queued.delete(spaceId);
    return followOnce(spaceId, settledCap);
  });
  queued.set(spaceId, run);
  const settled = run.catch(() => undefined).finally(() => { if (running.get(spaceId) === settled) running.delete(spaceId); });
  running.set(spaceId, settled);
  return run;
}

/** A settled write's wait for the follower: for its run, or as long as the write's scope allows. The run goes on without it. */
async function followAfterSettle(spaceId: string, settledCap: () => Promise<number>): Promise<void> {
  const run = followTripleIndex(spaceId, settledCap);
  if (!(await waitForShared(`triple index of ${spaceId}`, run)).finished) goOnInBackground(spaceId, run);
}

/** The hook the records stream runs after each settled write: one object, so registering it twice is a no-op. */
const FOLLOW_AFTER_SETTLE: SettledHook<number> = { after: followAfterSettle };

/**
 * Make every settled write of the records stream bring its space's index up before it returns. Called once by the application at its start
 * (`app.ts`, which the server and every in-process test door load), never by the stream itself: the stream is read by every position-paged
 * reader, and a reader must not reach the follower's writes.
 */
export function followRecordWrites(): void {
  onSettled(recordPositions, FOLLOW_AFTER_SETTLE);
  journalRecordWrites(wakeFollower);
  catchUpTripleIndexWith(followTripleIndexNow);
}

/** A failed run no write waits for is said once per window and space: the next write, or the barrier's catch-up, runs it again. */
const unawaitedFailed = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/**
 * Run `spaceId`'s follower up to the records stream's settled cap now: the read side's catch-up (`read.ts`, the query barrier), which
 * resolves when a run that started after this call has finished.
 */
export function followTripleIndexNow(spaceId: string): Promise<void> {
  return followTripleIndex(spaceId, () => settledPositionCap(recordPositions, spaceId));
}

/** Hold a run no write waits for as the space's background work: a wait for the space and the shutdown's drain see the index rows it writes. */
function goOnInBackground(spaceId: string, run: Promise<void>): void {
  holdInBackground('triple-index-follow', spaceId, run.catch((err: unknown) => unawaitedFailed(spaceId,
    () => log.warn(`Triple index of space '${peerText(spaceId)}': an update no write waited for failed; the next one runs it again: ${peerText(String(err))}`))));
}

/**
 * Run `spaceId`'s follower after a journaled write, not awaited: the write has answered, and its rows keep the space outstanding meanwhile. Also when the
 * write was a housekeeping walk's, which would have the run refused at once while the space's position clock is late.
 */
function wakeFollower(spaceId: string): void {
  goOnInBackground(spaceId, outsideTheWalk(() => followTripleIndexNow(spaceId)));
}

/** Per space: how many records its next batch takes, kept from run to run (`batch-size.ts`). A space whose batches are full has no entry. */
const batchSizes = new Map<string, BatchSize>();

/** One run, in a bound of its own: see the module docblock, "How long a run may take". */
async function followOnce(spaceId: string, settledCap: () => Promise<number>): Promise<void> {
  if (formMetaOf(spaceId) === null) return;
  await outsideWriteBound(async () => {
    let leased = false;
    // A take the store carried out and never answered holds the lease too, so the release asks whether one was sent.
    let mayHold = false;
    const size = batchSizes.get(spaceId) ?? new BatchSize();
    try {
      await withinWriteBound(async () => {
        // An index no rebuild built is never read and the upkeep's rebuild replaces it: applying records to one (P2) was work thrown away inside
        // every write of the space until the rebuild landed. The rebuild's swap writes the state; the follower takes over from its `appliedPos`.
        if (typeof (await readTripleIndexState(spaceId))?.buildId !== 'string') return;
        mayHold = true;
        leased = mayHold = await takeTripleIndexLease(spaceId, OWNER, LEASE_MS);
        if (!leased) return;
        // The state is read again under the lease: a swap or a restore may have come between.
        const state = await readTripleIndexState(spaceId);
        if (state === null || typeof state.buildId !== 'string' || state.status === 'stale') return;
        if (!(await followPositions(spaceId, state.appliedPos, settledCap, size))) return;
        await followJournal(spaceId, size);
      });
    } catch (err) {
      // Whatever ended it: a smaller batch costs a healthy store little, and it grows back at once. A run that got no lease applied no batch.
      if (leased) size.shrink();
      throw err;
    } finally {
      if (size.reduced) batchSizes.set(spaceId, size); else batchSizes.delete(spaceId);
      if (mayHold) await giveLeaseBack(spaceId);
    }
  });
}

/** A lease that could not be given back is said once per window and space: it runs out by itself, and this process may take it again at once. */
const releaseFailed = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/**
 * Give this process's lease back after a run, in a bound of its own: the run's deadline may be over, and nothing is sent past one. Never
 * throws, so a failed release cannot stand in for the reason the run ended.
 */
async function giveLeaseBack(spaceId: string): Promise<void> {
  try {
    await withinHousekeepingBound(() => releaseTripleIndexLease(spaceId, OWNER), { opMs: Math.min(CLAIM_OP_MS, writeTimeoutMs()) });
  } catch (err) {
    releaseFailed(spaceId, () => log.warn(
      `Triple index of space '${peerText(spaceId)}': the follower could not give its lease back; it runs out by itself: ${peerText(String(err))}`));
  }
}

/**
 * The journal's part of a run (`journal.ts`), after the positioned part: a row `*` marks the index stale; otherwise the rows that may be
 * cleared (done, or abandoned) are read FIRST, then the records they name, and each batch applies those records' current forms and deletes
 * exactly those rows in one transaction. A row read as not done stays for a later run, so a write still in flight is never passed.
 */
async function followJournal(spaceId: string, size: BatchSize): Promise<void> {
  for (let batch = 1; batch <= BATCHES_PER_RUN; batch++) {
    if (await journalAsksForRebuild(spaceId)) { await markTripleIndexStale(spaceId); return; }
    const [limit, began] = [size.records, Date.now()];
    const rows = await clearableJournalRows(spaceId, limit);
    if (rows.length === 0) return;
    const meta = formMetaOf(spaceId);
    if (meta === null) return;
    // Each named record as a re-read (the tombstone path of `currentForms`): its stored row now, or no statements when it is gone.
    const named: PositionedRow[] = [];
    for (const { key } of rows) {
      const cut = key.indexOf(':');
      const kind = key.slice(0, cut) as RdfRecordKind;
      if (cut > 0 && RDF_KIND_COLLECTIONS.some(c => c.kind === kind)) named.push({ pos: 0, kind, id: key.slice(cut + 1), tombstone: true, doc: null });
    }
    const outcome = await applyTripleIndexBatch(spaceId, {
      formKey: formKeyOf(meta), owner: OWNER, changes: await currentForms(spaceId, meta, named), appliedPos: 0, clearJournal: rows.map(r => r._id),
    });
    if (outcome !== 'applied') return;
    const roomForNext = size.landed(began, rows.length);
    if (rows.length < limit || !roomForNext) return;
    if (!(await takeTripleIndexLease(spaceId, OWNER, LEASE_MS))) return;
  }
}

/** The positioned part of a run: false when the run must stop (the index went stale, the lease or the space's form was lost, the time is short). */
async function followPositions(spaceId: string, appliedPos: number, settledCap: () => Promise<number>, size: BatchSize): Promise<boolean> {
  // The cap is read before any row: every record below it was visible when the rows were read.
  const cap = await settledCap();
  let after = appliedPos;
  for (let batch = 1; ; batch++) {
    const meta = formMetaOf(spaceId);
    if (meta === null) return false;
    const [limit, began] = [size.records, Date.now()];
    const read = await changesAfter(spaceId, after, limit);
    // A full batch may have rows after it: `appliedPos` stops at its last row (and below the cap), and the next batch reads on above it.
    // Rows tied at the last position (a legacy band can tie) are left whole to the next batch, or a row of the tie past the cut is never read.
    const full = read.length === limit;
    const rows = full ? withoutTrailingTie(read) : read;
    if (full && rows.length === 0) {
      // Rows of one position land together: a smaller batch than theirs grows until it holds them.
      if (size.reduced) { size.grow(); continue; }
      tiedBatch(spaceId, () => log.warn(`Triple index of space '${peerText(spaceId)}': more than ${BATCH_RECORDS} rows share one position; it stays catching-up until a rebuild`));
      return true;
    }
    const lastPos = rows.length > 0 ? rows[rows.length - 1]!.pos : after;
    const more = full && batch < BATCHES_PER_RUN;
    const outcome = await applyTripleIndexBatch(spaceId, {
      formKey: formKeyOf(meta), owner: OWNER,
      changes: await currentForms(spaceId, meta, rows),
      appliedPos: full ? Math.min(lastPos, cap - 1) : cap - 1,
      status: full ? 'catching-up' : 'ready',
    });
    if (outcome !== 'applied') return false;
    const roomForNext = size.landed(began, read.length);
    if (!more || !roomForNext) return roomForNext;
    after = lastPos;
    if (!(await takeTripleIndexLease(spaceId, OWNER, LEASE_MS))) return false;
  }
}

/** A batch made only of one tied position is said once per window and space. */
const tiedBatch = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/** `rows` (in position order) without the rows that share the last one's position. */
function withoutTrailingTie(rows: readonly PositionedRow[]): PositionedRow[] {
  const last = rows[rows.length - 1]?.pos;
  let end = rows.length;
  while (end > 0 && rows[end - 1]!.pos === last) end--;
  return rows.slice(0, end);
}

/** One positioned row: a record row (its kind and id) or a tombstone of one. */
interface PositionedRow { pos: number; kind: RdfRecordKind; id: string; tombstone: boolean; doc: Record<string, unknown> | null }

/** The fields a record's statements read, and its position: what the follower, a rebuild and the verify read of a record. */
export const projectionOf = (kind: RdfRecordKind): Record<string, 1> => Object.fromEntries([...RDF_READ_FIELDS[kind], 'pos'].map(f => [f, 1 as const]));
/** The tombstone types are the record kinds a tombstone buries (never `file`: a deleted file is a feed marker row, read with the files). */
const TOMBSTONE_KINDS: ReadonlySet<string> = new Set<RdfRecordKind>(['entity', 'fact', 'chrono', 'edge', 'link']);

/**
 * The first `limit` rows above `after`, by position, over the record collections (no row filter: R7) and the tombstones
 * (R4). Each source is read in its `pos` order with the same limit, so the merge holds the true first rows.
 */
async function changesAfter(spaceId: string, after: number, limit: number): Promise<PositionedRow[]> {
  const rows: PositionedRow[] = [];
  for (const { kind, collection } of RDF_KIND_COLLECTIONS) {
    const docs = await col<Record<string, unknown> & { _id: string }>(spaceCollection(spaceId, collection))
      .find(asFilter({ pos: { $gt: after } }), { projection: projectionOf(kind), sort: { pos: 1 }, limit }).toArray();
    for (const doc of docs) rows.push({ pos: doc['pos'] as number, kind, id: String(doc._id), tombstone: false, doc });
  }
  const tombs = await col<{ _id: string; type: string; pos: number }>(spaceCollection(spaceId, 'tombstones'))
    .find(asFilter({ pos: { $gt: after } }), { projection: { _id: 1, type: 1, pos: 1 }, sort: { pos: 1 }, limit }).toArray();
  for (const t of tombs) {
    if (TOMBSTONE_KINDS.has(t.type)) rows.push({ pos: t.pos, kind: t.type as RdfRecordKind, id: String(t._id), tombstone: true, doc: null });
  }
  rows.sort((a, b) => a.pos - b.pos);
  return rows.slice(0, limit);
}

/**
 * Each record of `rows` once, with its statements now: a record a tombstone of the batch names is read again (after the tombstones were
 * read, so a removal the row read missed is seen), a row the form leaves out states nothing.
 */
async function currentForms(spaceId: string, meta: SpaceMeta, rows: readonly PositionedRow[]): Promise<RecordChange[]> {
  const latest = new Map<string, PositionedRow>();
  for (const row of rows) latest.set(`${row.kind}:${row.id}`, row);
  const buried = new Map<RdfRecordKind, string[]>();
  for (const row of rows) {
    if (!row.tombstone) continue;
    const ids = buried.get(row.kind);
    if (ids) ids.push(row.id); else buried.set(row.kind, [row.id]);
  }
  const now = new Map<string, Record<string, unknown> | null>();
  for (const [kind, ids] of buried) {
    const docs = await readStoredById<Record<string, unknown>>(spaceCollection(spaceId, rdfKindCollection(kind)), ids, projectionOf(kind));
    for (const id of ids) now.set(`${kind}:${id}`, docs.get(id) ?? null);
  }
  const docs = [...latest].map(([key, row]) => ({ row, doc: now.has(key) ? now.get(key)! : row.doc }));
  // Q-1002: each record's era, read once per kind for the batch.
  const eras = rdfEraReader(spaceId, meta);
  const eraOf = new Map<RdfRecordKind, (row: object) => RecordEra>();
  for (const kind of new Set(docs.map(d => d.row.kind))) {
    eraOf.set(kind, await eras.eraOf(kind, docs.filter(d => d.row.kind === kind && d.doc !== null).map(d => d.doc!)));
  }
  return docs.map(({ row, doc }) => ({
    kind: row.kind, id: row.id, pos: row.pos, statements: doc === null ? [] : statementsOf(meta, row.kind, doc, eraOf.get(row.kind)!(doc)),
  }));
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
