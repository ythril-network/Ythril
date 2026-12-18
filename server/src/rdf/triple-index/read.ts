/**
 * The read side of a space's triple index (bundle-273, Q-764 S3; design-r2 R1, R8): whether a query may read a member from its index now,
 * and the reads themselves, pattern by pattern or a join's bindings a hundred at a time.
 *
 * ## The question it answers
 *
 * "May this query read this member from its index, and if so, which statements match?" The quad source (`quad-source.ts`) asks it once
 * per member and query ({@link indexVerdict}); a member the verdict refuses is read from its records, which answer the same statements.
 *
 * ## When a member is read from its index (contract row 1)
 *
 * All of: the index has a state row and a build id (a rebuild wrote it: the follower reads by position and never reads a record without a
 * `pos`, so an index no rebuild wrote may miss records and is never read, finding G1), its `status` is `ready`, its `formKey` is the key of the member's form now, and the barrier holds: no
 * visible record or tombstone of the space stands above `appliedPos` (R1: a write that committed above a held floor counts, so a query never
 * sees an acknowledged write's old statements) and no journal row is outstanding (every row, done or not; read with the barrier by {@link barrierRead}).
 * When only the barrier fails and the lag is at most {@link CATCH_UP_MAX_LAG} records, the follower runs once, within
 * {@link CATCH_UP_SHARE} of the time the query has left, and the barrier is asked again. Otherwise the member is read from its records and
 * a follower run is started that the query does not wait for.
 *
 * ## One command for a ready member (bundle-378, Q-976 S2, contract row 2)
 *
 * The verdict reads the state row and the barrier in ONE command ({@link barrierRead}): an aggregate of the state row that looks up, in the
 * same command, the highest `pos` of each record collection and of the tombstones (a descending read of the `(pos, _id)` index, one row
 * each) and whether the journal holds a row. A member is ready when each highest `pos` is at or below `appliedPos` and the journal is
 * empty; only a member that is not ready pays more (the exact lag count, for the catch-up decision).
 *
 * The state row alone cannot keep the barrier, so the second half of the read stays, inside the same command. Nothing in the state row
 * moves when a record is written: the follower moves it after the write, and a write is acknowledged even when its follower did not run
 * (another process holds the lease, the store failed under the follower) and before an unpositioned write's journal row is cleared. Only
 * the records and the journal show such a write. The highest position answers exactly what the old count asked (a row above `appliedPos`
 * exists if and only if the highest one is above it), so a write acknowledged before the query started is either applied (its position
 * is at or below `appliedPos`) or seen (above it, or its journal row is there). The state row's write counter (`writes`, `store.ts`) is
 * not part of the barrier: it says when the index changed, never when the records did; it keys the planner's counts ({@link IndexRead.estimate}).
 *
 * ## One command per space in flight (Q-961 S13h2)
 *
 * Queries of one space share their barrier commands ({@link sharedBarrier}): at most one is running, and one more waits for it; a query
 * takes only a command that started after it arrived ({@link mayJoin}), so the answer holds every write acknowledged before the query
 * started. Under 16 readers this is two commands while one is slow, where every reader sent its own (S13g: 40 822 `sparql_busy`).
 *
 * ## What it prevents
 *
 * - **An answer the records would not give.** A statement is read only where the verdict holds; a term is turned back into the RDF/JS
 *   term the records path writes (`toRdfJsTerm` over the stored key), and a bound literal is looked up under every key the record form
 *   may store it by (a plain string with and without `xsd:string`).
 * - **A statement a caller may not read.** Without `files: read` on the member, only rows a knowledge or link record states (`nK > 0`).
 * - **An unbounded read.** Every quad row read counts against `sparql.maxIndexRowsRead`; the row after the cap ends the query with
 *   `413 sparql_too_much_read`. Every find carries a server deadline inside the query's.
 * - **A find per binding.** {@link IndexRead.matchMany} answers up to {@link IndexRead.BATCH} patterns with one find of `rdf_quads`, and
 *   the ids of the rows read are turned into terms by one find of `rdf_terms` per page, through a cache that lives as long as the query.
 * - **A batch that holds millions of rows (P1).** That one find is read in pages of at most {@link ROWS_PER_CALL} rows; a page is fitted to
 *   the patterns and let go, so a join step holds one page, never the cap. The cap counts every page of every call.
 */
import { Binary, type Document } from 'mongodb';
import { DataFactory } from 'n3';
import type * as N3 from 'n3';
import type { SpaceMeta } from '@ythril-network/schema';
import { col, asFilter } from '../../db/mongo.js';
import { spaceCollection } from '../../db/space-collection.js';
import { log, peerText } from '../../util/log.js';
import { holdInBackground } from '../../util/background-work.js';
import { warnOnce, SAY_ONCE_WINDOW_MS } from '../../util/warn-once.js';
import { inChunks } from '../../util/chunks.js';
import { keptCountKey, keptCount, keepCount } from './kept-counts.js';
import { yieldToEventLoop } from '../../util/yield-to-event-loop.js';
import { languageKeyOf, RDF_LANG_STRING, xsd, type Term } from '../literals.js';
import { toRdfJsTerm, type RdfJsTerm } from '../rdf-js-terms.js';
import { RDF_KIND_COLLECTIONS } from '../rdf-members.js';
import { ANY_LABEL, isBound, type PatternSlot, type PatternTerm } from '../quad-candidates.js';
import { IDS_PER_FIND, MAX_TERM_ID, idsOfStoredKeys, storedKeyOf, type TermRow } from './terms.js';
import { formKeyOf, packStatement, readTripleIndexState, type TripleIndexState } from './store.js';
import { rdfIndexCatchUpWaitsTotal } from '../../metrics/star-metrics.js';
import { judgedAbove, type RowsAbove, type RowAbove } from './in-flight.js';

/** The most records a member may lag behind for a query to wait for its follower. */
export const CATCH_UP_MAX_LAG = 2_000;
/** The share of the time a query has left that it waits for a follower to catch up. */
export const CATCH_UP_SHARE = 0.25;
/** The longest server deadline one find carries, in milliseconds. */
const FIND_MAX_MS = 10_000;
/** Quad rows a streamed match turns into terms at once. */
const ROWS_PER_PAGE = 1_000;
/**
 * The most quad rows a batched read holds at once (P1): the one find of a batch is read in pages of this many rows, each fitted to the
 * patterns and let go, so a join step never holds the millions of rows `sparql.maxIndexRowsRead` allows. Every row of every page counts
 * against that cap. A reader's `rowsPerCall` option overrides it.
 */
export const ROWS_PER_CALL = 100_000;
/**
 * The rows of a streamed match's first page, each next page this factor larger up to {@link ROWS_PER_PAGE}. The engine opens the large side
 * of a join before the batch join drops it unread, and a first page of the full size read and counted a thousand rows nobody asked for.
 */
const FIRST_PAGE_ROWS = 100;
const PAGE_GROWTH = 2;
/** The most entries a query's term cache holds per space and kind: past it a term is looked up again when asked for again (finding G6). */
export const CACHE_TERMS_MAX = 200_000;
/** The row-against-pattern tests of a batched read between two `check()` calls (and a turn of the event loop). */
const FILTER_TESTS_PER_CHECK = 10_000;

/** Why a member is read from its records, or that it is read from its index (with the build and the write counter it was ready at). */
/**
 * `inFlight`: rows stood above `appliedPos` and the in-flight ledger passed them (S13h1). Such a verdict holds for this query only: one of
 * those writes may answer next without moving anything in the store (its follower failed), so it is never kept for a later query.
 */
export type IndexVerdict = { read: 'index'; buildId: string; writes: number; inFlight?: true } | { read: 'records'; why: 'absent' | 'unbuilt' | 'stale' | 'other-form' | 'catching-up' | 'lagging' | 'journal' };

/** The build and the write counter a member was read at: what a kept planning count is keyed by ({@link IndexRead.estimate}). */
export interface IndexStamp { buildId: string; writes: number }

/**
 * The build and the write counter `spaceId`'s index is at now (`null`: no state, or one no rebuild wrote). A query that reads a member from
 * its index find by find pins both in its verdict and asks again at its end (design-r2 R5; Q-961 S13h): another build means a rebuild
 * swapped the collections it read, another counter means a write was applied between two of its finds, and the answer may hold a part of it.
 */
export async function indexStampOf(spaceId: string): Promise<IndexStamp | null> {
  const state = await readTripleIndexState(spaceId);
  return typeof state?.buildId === 'string' ? { buildId: state.buildId, writes: state.writes ?? 0 } : null;
}

/**
 * How a query asks the follower to catch a space up: registered by the application at its start (`follow.ts` `followRecordWrites`), as the
 * follower's other wakes are, so a read door never calls a writer itself. Unregistered (a process that runs no follower), a member that is
 * behind is read from its records.
 */
let catchUp: ((spaceId: string) => Promise<void>) | null = null;
export function catchUpTripleIndexWith(fn: (spaceId: string) => Promise<void>): void { catchUp = fn; }
const caughtUpNow = (spaceId: string): Promise<void> => (catchUp ? catchUp(spaceId) : Promise.reject(new Error('no follower runs in this process')));

/** A follower run started by a query that does not wait for it: its failure is said once per window and space. */
const followFailed = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });
function followInBackground(spaceId: string): void {
  if (!catchUp) return;
  holdInBackground('triple-index-follow', spaceId, caughtUpNow(spaceId).catch((err: unknown) => followFailed(spaceId,
    () => log.warn(`Triple index of space '${peerText(spaceId)}': the follower a query started failed; the next write runs it again: ${peerText(String(err))}`))));
}

/** The time a store call may take: what is left of `deadline`, at most {@link FIND_MAX_MS}, at least 1 ms. */
const msLeft = (deadline: number): number => Math.max(1, Math.min(FIND_MAX_MS, Math.ceil(deadline - Date.now())));

/**
 * How many visible records and tombstones of `spaceId` stand above `appliedPos`, counted up to `CATCH_UP_MAX_LAG + 1`: the barrier's
 * positioned half, which the drift verify (`verify.ts`) asks too.
 */
export async function lagOf(spaceId: string, appliedPos: number, deadline: number): Promise<number> {
  const parts = [...RDF_KIND_COLLECTIONS.map(k => k.collection), 'tombstones' as const];
  let lag = 0;
  for (const part of parts) {
    lag += await col(spaceCollection(spaceId, part)).countDocuments(asFilter({ pos: { $gt: appliedPos } }), { limit: CATCH_UP_MAX_LAG + 1 - lag, maxTimeMS: msLeft(deadline) });
    if (lag > CATCH_UP_MAX_LAG) break;
  }
  return lag;
}

/** The record collections and the tombstones: what the follower reads by position, so what the barrier reads. */
const POSITIONED_PARTS = [...RDF_KIND_COLLECTIONS.map(k => k.collection), 'tombstones' as const];

/**
 * The rows of one part the barrier reads above `appliedPos` (design s13h section 1, K): with one more there, the member takes the strict
 * path (the lag, the catch-up, the records), whatever the in-flight ledger says.
 */
export const ROWS_ABOVE_READ = 64;

/**
 * What the verdict's one command reads: the state row, whether a positioned row stands above its `appliedPos`, the positions of those rows
 * with the write counter read beside them (`null`: too many in a part, or a position that is not a number), whether the journal holds a row.
 */
interface BarrierRead { state: TripleIndexState; above: boolean; rows: RowsAbove | null; journal: boolean }

/**
 * The state row of `spaceId`'s index and its barrier, in one command (the module docblock): `null` when there is no state row. Each part's
 * highest {@link ROWS_ABOVE_READ} + 1 `pos` values are read down the `(pos, _id)` index (S13h1: the in-flight ledger judges the rows above
 * `appliedPos`, `in-flight.ts`); a `pos` that is not a number (no position stored is no row above it in the old count either, but a value
 * of another type is not trusted) counts as above and is never passed, so the doubt sends the member to its records.
 */
async function barrierRead(spaceId: string, deadline: number): Promise<BarrierRead | null> {
  const highest = POSITIONED_PARTS.map((part, i) => ({
    $lookup: { from: spaceCollection(spaceId, part), pipeline: [{ $sort: { pos: -1 } }, { $limit: ROWS_ABOVE_READ + 1 }, { $project: { _id: 0, pos: 1 } }], as: `top${i}` },
  }));
  const rows = await col<Document>(spaceCollection(spaceId, 'rdfState')).aggregate([
    { $match: { _id: 'state' } },
    ...highest,
    { $lookup: { from: spaceCollection(spaceId, 'rdfDirty'), pipeline: [{ $limit: 1 }, { $project: { _id: 1 } }], as: 'journal' } },
  ], { maxTimeMS: msLeft(deadline) }).toArray();
  const row = rows[0];
  if (row === undefined) return null;
  const state = row as unknown as TripleIndexState;
  let above = false;
  let trusted = true;
  const positionsOf: number[][] = [];
  POSITIONED_PARTS.forEach((_part, i) => {
    let inPart = 0;
    const positions: number[] = [];
    positionsOf.push(positions);
    for (const top of (row[`top${i}`] as Array<{ pos?: unknown }> | undefined) ?? []) {
      if (top.pos === undefined || top.pos === null) continue;
      if (typeof top.pos !== 'number') { above = true; trusted = false; continue; }
      if (top.pos <= state.appliedPos) continue;
      above = true;
      positions.push(top.pos);
      if (++inPart > ROWS_ABOVE_READ) trusted = false;
    }
  });
  // The rows are named (their `_id` and stated version) only when something stands above: the covered read above stays what a quiet space pays.
  const named = trusted && above && typeof state.buildId === 'string' ? await rowsAt(spaceId, positionsOf, deadline) : null;
  const judged = trusted && typeof state.buildId === 'string' && (!above || named !== null)
    ? { appliedPos: state.appliedPos, writes: state.writes ?? 0, buildId: state.buildId, by: state.by,
      positions: positionsOf.flatMap((positions, i) => [...new Set(positions)].map(pos => ({ part: POSITIONED_PARTS[i]!, pos }))), rows: named ?? [] } : null;
  return { state, above, rows: judged, journal: (row['journal'] as unknown[] | undefined ?? []).length > 0 };
}

/**
 * The rows that stand at `positionsOf[i]` in part `i`, as the in-flight ledger ties them to a write: position, `_id` and the version the row
 * states beside its position. Read right after the barrier command, with the ledger read after that. `null` when a position holds more than
 * twice the rows it was seen with (a flood of rows on one position is no write of this process: the strict path decides).
 */
const ROWS_PER_POSITION_MAX = 2;
async function rowsAt(spaceId: string, positionsOf: readonly (readonly number[])[], deadline: number): Promise<RowAbove[] | null> {
  const rows: RowAbove[] = [];
  for (const [i, positions] of positionsOf.entries()) {
    if (positions.length === 0) continue;
    const found = await col<Document>(spaceCollection(spaceId, POSITIONED_PARTS[i]!)).find(asFilter({ pos: { $in: positions } }),
      { projection: { _id: 1, pos: 1, posAtSeq: 1 }, limit: positions.length * ROWS_PER_POSITION_MAX + 1, maxTimeMS: msLeft(deadline) }).toArray();
    if (found.length > positions.length * ROWS_PER_POSITION_MAX) return null;
    for (const d of found) rows.push({ part: POSITIONED_PARTS[i]!, pos: d['pos'] as number, id: String(d._id), at: typeof d['posAtSeq'] === 'number' ? d['posAtSeq'] : null });
  }
  return rows;
}

/**
 * What one barrier command answered: its read, whether the ledger passed the rows above `appliedPos` (`judgedAbove`), and, once a query
 * that needs it asked, the lag (counted once for every query that shares the command).
 */
interface BarrierAnswer { read: BarrierRead | null; passed: boolean; lag?: Promise<number> }

/**
 * One barrier command of a space. `startedAt` is its tick on {@link barrierClock} (`null`: it has not started, it waits for the command
 * before it to end), `answer` what it read.
 */
interface BarrierCommand { startedAt: number | null; answer: Promise<BarrierAnswer> }

/** The barrier commands of a space: the one running, and the one that starts when it ends. */
interface SpaceBarrier { running: BarrierCommand | null; next: BarrierCommand | null; waiting: number }

/** Raised at every query's arrival and every command's start, so "started after the query" is a comparison of two ticks. */
let barrierClock = 0;
const barriers = new Map<string, SpaceBarrier>();

/**
 * Whether a query that arrived at tick `arrived` may take the answer of `command` (S13h2, design s13h section 1, option C): only a command
 * that has not started yet, or one that started after the query arrived. A command that started before reads the store as it stood then,
 * which may lack a write acknowledged after it started and before the query did. This is the one place the question is decided; a caller
 * never says it may join.
 */
const mayJoin = (command: BarrierCommand, arrived: number): boolean => command.startedAt === null || command.startedAt > arrived;

/** Start `command` of `spaceId` now: it is the running one, and ends the space's turn when it settles. */
function startBarrier(spaceId: string, space: SpaceBarrier, command: BarrierCommand, deadline: number): Promise<BarrierAnswer> {
  command.startedAt = ++barrierClock;
  space.running = command;
  if (space.next === command) space.next = null;
  // S13h1: the ledger of this process's writes in flight is read after the command returns, inside `judgedAbove` (`in-flight.ts`).
  const answer = judgedAbove(spaceId, () => barrierRead(spaceId, deadline), r => r?.rows ?? null).then(({ read, passed }) => ({ read, passed }));
  const ended = (): void => {
    if (space.running === command) space.running = null;
    if (space.running === null && space.next === null && space.waiting === 0 && barriers.get(spaceId) === space) barriers.delete(spaceId);
  };
  answer.then(ended, ended);
  return answer;
}

/**
 * The barrier answer for a query of `spaceId` that arrives now, with at most one command per space in flight (S13h2). A query that finds no
 * command running starts one; one that finds one running waits for the next, which every query that arrives meanwhile shares and which
 * starts when the running one ends (the follower's "run after the running one", `follow.ts`). So N readers send at most two commands
 * while one is slow, and every command a query takes started after the query did ({@link mayJoin}). A command's own deadline is its
 * starter's; a command another query started that fails is tried again (the query's own command, or the next one), so a failure is
 * the query's own, never another's deadline.
 */
async function sharedBarrier(spaceId: string, deadline: number): Promise<BarrierAnswer> {
  const arrived = ++barrierClock;
  let space = barriers.get(spaceId);
  if (space === undefined) { space = { running: null, next: null, waiting: 0 }; barriers.set(spaceId, space); }
  space.waiting++;
  try {
    for (;;) {
      const there = space;
      const candidate = [there.next, there.running].find((c): c is BarrierCommand => c !== null && mayJoin(c, arrived));
      if (candidate !== undefined) {
        try { return await withinDeadline(candidate.answer, deadline); } catch (err) { if (err instanceof OwnDeadline) throw err; continue; }
      }
      const command: BarrierCommand = { startedAt: null, answer: Promise.resolve({ read: null, passed: false }) };
      if (there.running === null) {
        command.answer = startBarrier(spaceId, there, command, deadline);
        return await withinDeadline(command.answer, deadline);
      }
      // The next command starts when the running one has ended, whether it answered or failed.
      command.answer = there.running.answer.then(() => undefined, () => undefined).then(() => startBarrier(spaceId, there, command, deadline));
      there.next = command;
      return await withinDeadline(command.answer, deadline);
    }
  } finally {
    space.waiting--;
    if (space.running === null && space.next === null && space.waiting === 0 && barriers.get(spaceId) === space) barriers.delete(spaceId);
  }
}

/** A query's own time ran out while it waited for a barrier command: what the store says when a statement's time limit ends it (`isMaxTimeExpired`). */
const MAX_TIME_MS_EXPIRED = 50;
class OwnDeadline extends Error {
  readonly code = MAX_TIME_MS_EXPIRED;
  constructor() { super('operation exceeded time limit: the query waited for the barrier past its deadline'); }
}

/**
 * `answer`, or {@link OwnDeadline} when `deadline` passes first. A command carries its starter's deadline, so a query that waits for one
 * with a later deadline than its own is not held past its own (S13h2 finding 6: it waited up to `FIND_MAX_MS` more); the command goes on for
 * the queries whose time is not spent.
 */
function withinDeadline<T>(answer: Promise<T>, deadline: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new OwnDeadline()), Math.max(0, deadline - Date.now()));
    timer.unref();
    answer.then((v) => { clearTimeout(timer); resolve(v); }, (err: unknown) => { clearTimeout(timer); reject(err); });
  });
}

/** The lag behind `answer`'s state, counted once for every query that shares the command; counted again by the next query when it failed. */
async function lagBehind(answer: BarrierAnswer, spaceId: string, appliedPos: number, deadline: number): Promise<number> {
  let counted = answer.lag;
  const mine = counted === undefined;
  if (counted === undefined) {
    const own = lagOf(spaceId, appliedPos, deadline);
    answer.lag = own;
    own.catch(() => { if (answer.lag === own) answer.lag = undefined; });
    counted = own;
  }
  try {
    // A count another query started carries ITS deadline: this query waits for it no longer than its own.
    return await withinDeadline(counted, deadline);
  } catch (err) {
    // A count another query started failed on ITS deadline or store error: this query counts it again with its own, and fails only on its own.
    if (mine || err instanceof OwnDeadline) throw err;
    return await lagOf(spaceId, appliedPos, deadline);
  }
}

/** The verdict without catching up: index, or the reason not, with the lag when only the barrier failed. */
async function verdictNow(spaceId: string, meta: SpaceMeta, deadline: number): Promise<{ verdict: IndexVerdict; lag: number }> {
  const answer = await sharedBarrier(spaceId, deadline);
  const { read, passed } = answer;
  if (read === null) return { verdict: { read: 'records', why: 'absent' }, lag: Infinity };
  const { state } = read;
  // G1: the follower reads by position, so it never reads a record without a `pos`; only a rebuild reads every row. An index no rebuild wrote
  // is never served, whatever its status says, and the upkeep (`verify.ts`, reason `missing`) builds it.
  if (typeof state.buildId !== 'string') return { verdict: { read: 'records', why: 'unbuilt' }, lag: Infinity };
  if (state.status === 'stale') return { verdict: { read: 'records', why: 'stale' }, lag: Infinity };
  if (state.formKey !== formKeyOf(meta)) return { verdict: { read: 'records', why: 'other-form' }, lag: Infinity };
  // Behind: the exact lag (bounded) decides whether the query waits for the follower. Read only for a member that is not ready.
  // Rows above that the ledger passes are writes this process has not answered yet, or applied at a counter at most W: no lag.
  const lag = read.above && !passed ? await lagBehind(answer, spaceId, state.appliedPos, deadline) : 0;
  if (lag > 0) return { verdict: { read: 'records', why: 'lagging' }, lag };
  if (read.journal) return { verdict: { read: 'records', why: 'journal' }, lag: 1 };
  if (state.status !== 'ready') return { verdict: { read: 'records', why: 'catching-up' }, lag: 1 };
  return { verdict: { read: 'index', buildId: state.buildId, writes: state.writes ?? 0, ...(read.above ? { inFlight: true as const } : {}) }, lag: 0 };
}

/**
 * Whether a query with `deadline` may read `spaceId` (of form `meta`) from its index now (the module docblock gives the rule). Never throws
 * for the index's sake: a store error is the caller's, as any read's.
 */
export async function indexVerdict(spaceId: string, meta: SpaceMeta, deadline: number): Promise<IndexVerdict> {
  const first = await verdictNow(spaceId, meta, deadline);
  if (first.verdict.read === 'index') return first.verdict;
  const why = first.verdict.why;
  if (why === 'stale' || why === 'unbuilt' || why === 'other-form' || first.lag > CATCH_UP_MAX_LAG) {
    if (why !== 'stale' && why !== 'unbuilt') followInBackground(spaceId);
    return first.verdict;
  }
  const wait = Math.max(0, (deadline - Date.now()) * CATCH_UP_SHARE);
  let timer: NodeJS.Timeout | undefined;
  const caughtUp = await Promise.race([
    caughtUpNow(spaceId).then(() => true, () => false),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), wait); timer.unref(); }),
  ]);
  if (timer) clearTimeout(timer);
  // S13h0: one per wait, by what the query reads after it (a wait the follower did not end in time reads the records).
  if (!caughtUp) {
    rdfIndexCatchUpWaitsTotal.inc({ outcome: 'records' });
    return first.verdict;
  }
  const second = await verdictNow(spaceId, meta, deadline);
  rdfIndexCatchUpWaitsTotal.inc({ outcome: second.verdict.read });
  if (second.verdict.read !== 'index') followInBackground(spaceId);
  return second.verdict;
}

/** The stored keys a ground term may be stored by (a plain string with and without `xsd:string`), or none for a term no record writes. */
export function keysOfTerm(t: PatternTerm): string[] {
  switch (t.termType) {
    case 'NamedNode': return [`I${t.value}`];
    case 'Literal': {
      // The one key of a language (`languageKeyOf`): the engine's lower-cased tag and split direction find the record form's `en-GB`, `ar--rtl`.
      const lang = languageKeyOf(t.language, t.direction);
      const dt = t.datatype?.value ?? '';
      if (lang !== '') return [`L${JSON.stringify([t.value, '', lang])}`, `L${JSON.stringify([t.value, RDF_LANG_STRING, lang])}`];
      if (dt === '' || dt === xsd('string')) return [`L${JSON.stringify([t.value, '', ''])}`, `L${JSON.stringify([t.value, xsd('string'), ''])}`];
      return [`L${JSON.stringify([t.value, dt, ''])}`];
    }
    // A predicate slot of several edge labels (`quad-candidates.ts`): the keys of each, so the read finds the rows of any of them.
    case ANY_LABEL: return (t.of ?? []).flatMap(keysOfTerm);
    case 'Quad': {
      if (!t.subject || !t.predicate || !t.object || !isGround(t)) return [];
      const out: string[] = [];
      for (const s of keysOfTerm(t.subject)) for (const p of keysOfTerm(t.predicate)) for (const o of keysOfTerm(t.object)) out.push(`T${JSON.stringify([s, p, o])}`);
      return out;
    }
    default: return [];
  }
}

/** A slot holds no variable anywhere (a triple term's parts included). */
function isGround(t: PatternTerm): boolean {
  if (t.termType === 'Variable') return false;
  if (t.termType !== 'Quad') return true;
  return [t.subject, t.predicate, t.object].every(x => x !== undefined && isGround(x));
}

/** The record term a stored key stands for (the star evaluator decodes its answer by it too). */
export function termOfKey(key: string): Term {
  const body = key.slice(1);
  switch (key[0]) {
    case 'I': return { kind: 'iri', value: body };
    case 'L': {
      const [value, datatype, language] = JSON.parse(body) as [string, string, string];
      return { kind: 'literal', value, ...(datatype ? { datatype } : {}), ...(language ? { language } : {}) };
    }
    case 'T': {
      const [s, p, o] = (JSON.parse(body) as [string, string, string]).map(termOfKey) as [Term, Term, Term];
      if ((s.kind !== 'iri' && s.kind !== 'blank') || p.kind !== 'iri') throw new Error('the triple index holds a triple term with a subject or predicate no record writes');
      return { kind: 'triple', subject: s, predicate: p, object: o };
    }
    default: throw new Error('the triple index holds a term key of no known kind');
  }
}

/** A row of `rdf_quads` as read. */
interface QuadRow { s: number; p: number; o: number }
/** One pattern's alternatives per slot: `null` is free; an array the ids it may take (empty: the pattern matches nothing). */
type Slots = [number[] | null, number[] | null, number[] | null];

const MIN_ID = 0;
const bin = (s: number, p: number, o: number): Binary => new Binary(packStatement(s, p, o));

/** The filter of one combination of ids (each `undefined` free), on the index that serves it; the drift verify's term lookup too (`verify.ts`). */
export function filterOf(s: number | undefined, p: number | undefined, o: number | undefined): Document {
  if (s !== undefined && p !== undefined && o !== undefined) return { _id: bin(s, p, o) };
  if (s !== undefined && p !== undefined) return { _id: { $gte: bin(s, p, MIN_ID), $lte: bin(s, p, MAX_TERM_ID) } };
  if (s !== undefined && o !== undefined) return { o, s };
  if (s !== undefined) return { _id: { $gte: bin(s, MIN_ID, MIN_ID), $lte: bin(s, MAX_TERM_ID, MAX_TERM_ID) } };
  if (p !== undefined && o !== undefined) return { p, o };
  if (p !== undefined) return { p };
  if (o !== undefined) return { o };
  return {};
}

/** The filters of every combination of a pattern's alternatives. */
function filtersOf([subjects, predicates, objects]: Slots): Document[] {
  const alts = (x: number[] | null): Array<number | undefined> => (x === null ? [undefined] : x);
  const out: Document[] = [];
  for (const s of alts(subjects)) for (const p of alts(predicates)) for (const o of alts(objects)) out.push(filterOf(s, p, o));
  return out;
}

/** Does the row fit the slots? */
const rowFits = (row: QuadRow, [s, p, o]: Slots): boolean =>
  (s === null || s.includes(row.s)) && (p === null || p.includes(row.p)) && (o === null || o.includes(row.o));

/** What one query's index reads need from the quad source: its deadline, its row cap, and its own checks. */
export interface IndexReadOptions {
  /** The most quad rows the query may read; the next one throws `tooMuch()`. */
  cap: number;
  deadline: number;
  /** Throws when the query must stop (its caller left, its deadline passed). */
  check(): void;
  /** The refusal the read of row cap+1 throws. */
  tooMuch(): Error;
  /** The most entries each of a space's two term caches holds ({@link CACHE_TERMS_MAX} when absent); a term past it is looked up again. */
  cacheTermsMax?: number;
  /** The most quad rows a batched read holds at once ({@link ROWS_PER_CALL} when absent). */
  rowsPerCall?: number;
}

/** One query's reads of the indexes of its members: the term caches and the row count live as long as the query. */
export class IndexRead {
  /** The most patterns one find answers. */
  static readonly BATCH = 100;
  private readonly idCache = new Map<string, Map<string, number | null>>();
  private readonly termCache = new Map<string, Map<number, RdfJsTerm>>();
  private read = 0;
  private peak = 0;
  private readonly cacheMax: number;
  private readonly rowsPerCall: number;
  constructor(private readonly opts: IndexReadOptions) {
    this.cacheMax = opts.cacheTermsMax ?? CACHE_TERMS_MAX;
    this.rowsPerCall = opts.rowsPerCall ?? ROWS_PER_CALL;
    if (!Number.isInteger(this.rowsPerCall) || this.rowsPerCall < 1) throw new Error(`rowsPerCall must be a positive integer, got ${this.rowsPerCall}`);
  }

  /** Quad rows read so far. */
  rowsRead(): number { return this.read; }

  /** The most quad rows a batched read of this reader held at once (never more than `rowsPerCall`). */
  peakRowsHeld(): number { return this.peak; }

  private ids(space: string): Map<string, number | null> {
    let m = this.idCache.get(space);
    if (!m) { m = new Map(); this.idCache.set(space, m); }
    return m;
  }

  private terms(space: string): Map<number, RdfJsTerm> {
    let m = this.termCache.get(space);
    if (!m) { m = new Map(); this.termCache.set(space, m); }
    return m;
  }

  /** The ids of every stored key of `keys` in `space` (absent keys map to null), looked up once per query. */
  private async lookUpKeys(space: string, keys: readonly string[]): Promise<Map<string, number | null>> {
    const cache = this.ids(space);
    // The answer is the call's own map, so a cache that stopped growing (G6) never takes a key away from the pattern asking for it.
    const found = new Map<string, number | null>();
    const missing: string[] = [];
    for (const k of new Set(keys.map(storedKeyOf))) {
      const hit = cache.get(k);
      if (hit !== undefined) found.set(k, hit); else missing.push(k);
    }
    const ids = await idsOfStoredKeys(spaceCollection(space, 'rdfTerms'), missing, { beforeFind: () => this.opts.check(), findMs: () => msLeft(this.opts.deadline) });
    for (const k of missing) {
      const id = ids.get(k) ?? null;
      found.set(k, id);
      if (cache.size < this.cacheMax) cache.set(k, id);
    }
    return found;
  }

  /** The slots of a pattern, its bound terms looked up already (`found`): an unground triple term is free (the caller filters by its parts). */
  private slotsOf(found: ReadonlyMap<string, number | null>, terms: readonly [PatternSlot, PatternSlot, PatternSlot]): Slots {
    return terms.map((t): number[] | null => {
      if (!isBound(t) || (t.termType === 'Quad' && !isGround(t))) return null;
      return keysOfTerm(t).map(k => found.get(storedKeyOf(k))).filter((id): id is number => typeof id === 'number');
    }) as Slots;
  }

  /** The RDF/JS terms of `ids` in `space`, read by one find per thousand ids not in the query's cache. The answer is the call's own map. */
  private async termsOf(space: string, ids: Iterable<number>): Promise<Map<number, RdfJsTerm>> {
    const cache = this.terms(space);
    const result = new Map<number, RdfJsTerm>();
    const missing: number[] = [];
    for (const id of new Set(ids)) {
      const hit = cache.get(id);
      if (hit !== undefined) result.set(id, hit); else missing.push(id);
    }
    for (const chunk of inChunks(missing, IDS_PER_FIND)) {
      this.opts.check();
      const rows = await col<TermRow>(spaceCollection(space, 'rdfTerms')).find(asFilter<TermRow>({ _id: { $in: chunk } }), { projection: { _id: 1, k: 1, v: 1 }, maxTimeMS: msLeft(this.opts.deadline) }).toArray();
      // A term read here is known by its key too: a later batch binding it (a join's next side) needs no lookup of it.
      const keys = this.ids(space);
      for (const row of rows) {
        const term = toRdfJsTerm(termOfKey(row.v ?? row.k));
        result.set(row._id, term);
        if (cache.size < this.cacheMax) cache.set(row._id, term);
        if (keys.size < this.cacheMax) keys.set(row.k, row._id);
      }
    }
    return result;
  }

  /**
   * The rows of `filters` (one find; an `$or` when several) as pages of at most `rowsPerCall` rows, each row counted against the cap as it is
   * read. A page is handed on and let go before the next one is read, so no more than a page is held (P1). The count is the whole call's: the cap
   * ends a read whose pages add up past it. `firstPage` rows make the first page and each next one is {@link PAGE_GROWTH} times larger, up to
   * `maxPage` (default `rowsPerCall`; a reader that may stop early starts small and keeps its pages small, as {@link IndexRead.match} does). The
   * cursor is closed when the reader leaves.
   */
  private async *pagesOf(space: string, files: boolean, filters: readonly Document[], firstPage: number = this.rowsPerCall, maxPage: number = this.rowsPerCall): AsyncGenerator<QuadRow[], void, undefined> {
    if (filters.length === 0) return;
    this.opts.check();
    const where: Document = filters.length === 1 ? { ...filters[0] } : { $or: filters };
    const filter = files ? where : { $and: [where, { nK: { $gt: 0 } }] };
    const left = this.opts.cap - this.read + 1;
    const cursor = col<QuadRow & Document>(spaceCollection(space, 'rdfQuads')).find(asFilter(filter), { projection: { _id: 0, s: 1, p: 1, o: 1 }, limit: left, maxTimeMS: msLeft(this.opts.deadline), batchSize: ROWS_PER_PAGE });
    let page: QuadRow[] = [];
    let pageRows = Math.min(firstPage, maxPage);
    try {
      for await (const row of cursor) {
        this.read++;
        if (this.read > this.opts.cap) throw this.opts.tooMuch();
        page.push({ s: row.s, p: row.p, o: row.o });
        if (page.length % ROWS_PER_PAGE === 0) this.opts.check();
        if (page.length < pageRows) continue;
        this.peak = Math.max(this.peak, page.length);
        yield page;
        page = [];
        pageRows = Math.min(pageRows * PAGE_GROWTH, maxPage);
      }
      if (page.length > 0) {
        this.peak = Math.max(this.peak, page.length);
        yield page;
      }
    } finally {
      await cursor.close().catch(() => undefined);
    }
  }

  /** The pages of {@link IndexRead.pagesOf}, each handed to `onPage` and let go before the next is read. */
  private async rowsInPages(space: string, files: boolean, filters: readonly Document[], onPage: (rows: QuadRow[]) => Promise<void>): Promise<void> {
    for await (const rows of this.pagesOf(space, files, filters)) await onPage(rows);
  }

  /** The quads of `rows` in `graph`, their ids turned into terms. */
  private async quadsOf(space: string, graph: N3.NamedNode, rows: readonly QuadRow[]): Promise<N3.Quad[]> {
    const terms = await this.termsOf(space, rows.flatMap(r => [r.s, r.p, r.o]));
    return rows.map((r) => {
      const [s, p, o] = [terms.get(r.s), terms.get(r.p), terms.get(r.o)];
      if (!s || !p || !o) throw new Error(`the triple index of space '${space}' holds a statement whose term is in no dictionary row`);
      return DataFactory.quad(s as N3.Quad_Subject, p as N3.Quad_Predicate, o as unknown as N3.Quad_Object, graph);
    });
  }

  /**
   * Every statement of `space` (read into `graph`) that matches the bound terms of the pattern, streamed a page of rows at a time from one
   * find. A slot left free here (an unbound one, an unground triple term) is matched by the caller.
   */
  async *match(space: string, files: boolean, graph: N3.NamedNode, terms: readonly [PatternSlot, PatternSlot, PatternSlot]): AsyncGenerator<N3.Quad, void, undefined> {
    const bound = terms.filter((t): t is PatternTerm => isBound(t) && isGround(t)).flatMap(keysOfTerm);
    const found = await this.lookUpKeys(space, bound);
    const slots = this.slotsOf(found, terms);
    if (!slots.every(x => x === null || x.length > 0)) return;
    const filters = filtersOf(slots);
    for await (const rows of this.pagesOf(space, files, filters, FIRST_PAGE_ROWS, Math.min(ROWS_PER_PAGE, this.rowsPerCall))) {
      this.opts.check();
      yield* await this.quadsOf(space, graph, rows);
    }
  }

  /**
   * The statements of each of `patterns` (at most {@link IndexRead.BATCH}) in `space`: one lookup of every bound term, one find of
   * `rdf_quads` for them all, and one lookup of the terms the rows hold. Answers per pattern, in order.
   */
  async matchMany(space: string, files: boolean, graph: N3.NamedNode, patterns: ReadonlyArray<readonly [PatternSlot, PatternSlot, PatternSlot]>): Promise<N3.Quad[][]> {
    if (patterns.length > IndexRead.BATCH) throw new Error(`one index read answers at most ${IndexRead.BATCH} patterns`);
    const bound = patterns.flatMap(p => p.filter((t): t is PatternTerm => isBound(t) && isGround(t)).flatMap(keysOfTerm));
    const found = await this.lookUpKeys(space, bound);
    const slots = patterns.map(p => this.slotsOf(found, p));
    const live = slots.filter(s => s.every(x => x === null || x.length > 0));
    const filters = live.flatMap(filtersOf);
    const answers: N3.Quad[][] = slots.map(() => []);
    // Rows times patterns tests: the loop checks for a caller that left, and gives the event loop a turn, as the reads do (finding G6).
    let tested = 0;
    const fitPage = async (rows: QuadRow[]): Promise<void> => {
      const quads = await this.quadsOf(space, graph, rows);
      for (let k = 0; k < slots.length; k++) {
        const s = slots[k]!;
        if (!s.every(x => x === null || x.length > 0)) continue;
        for (let i = 0; i < rows.length; i++) {
          if (rowFits(rows[i]!, s)) answers[k]!.push(quads[i]!);
          if (++tested % FILTER_TESTS_PER_CHECK === 0) { this.opts.check(); await yieldToEventLoop(); }
        }
      }
    };
    await this.rowsInPages(space, files, filtersToRead(filters), fitPage);
    return answers;
  }

  /**
   * {@link IndexRead.matchMany} streamed (Q-1099, Q2): the statements of each of `patterns` (at most {@link IndexRead.BATCH}) as `[k, quad]`, `k`
   * the pattern's place, yielded as the pages of the one find are read, the first page small ({@link FIRST_PAGE_ROWS}). A reader that stops early
   * (a LIMIT) leaves the find and reads no more rows than the pages it took; the cap counts every row read, as `matchMany` counts.
   */
  async *matchManyStream(space: string, files: boolean, graph: N3.NamedNode, patterns: ReadonlyArray<readonly [PatternSlot, PatternSlot, PatternSlot]>): AsyncGenerator<readonly [number, N3.Quad], void, undefined> {
    if (patterns.length > IndexRead.BATCH) throw new Error(`one index read answers at most ${IndexRead.BATCH} patterns`);
    const bound = patterns.flatMap(p => p.filter((t): t is PatternTerm => isBound(t) && isGround(t)).flatMap(keysOfTerm));
    const found = await this.lookUpKeys(space, bound);
    const slots = patterns.map(p => this.slotsOf(found, p));
    const live = slots.filter(s => s.every(x => x === null || x.length > 0));
    for await (const rows of this.pagesOf(space, files, filtersToRead(live.flatMap(filtersOf)), FIRST_PAGE_ROWS)) {
      this.opts.check();
      const quads = await this.quadsOf(space, graph, rows);
      for (let i = 0; i < rows.length; i++) {
        for (let k = 0; k < slots.length; k++) {
          const s = slots[k]!;
          if (s.every(x => x === null || x.length > 0) && rowFits(rows[i]!, s)) yield [k, quads[i]!];
        }
      }
    }
  }

  /**
   * An estimate of the statements of a pattern in `space`, for the engine's planner: a count bounded by the cap, kept in this process under
   * the index's build and write counter (`at`, from the verdict) and reused while they are the same ({@link keptCount}). A count is a true
   * count of the index at a counter at or after `at`; the quad source never answers the engine 0 for a pattern a find can answer.
   */
  async estimate(space: string, files: boolean, terms: readonly [PatternSlot, PatternSlot, PatternSlot], at: IndexStamp): Promise<number> {
    const key = keptCountKey(space, [at.buildId, at.writes, files, terms.map(t => (!isBound(t) || (t.termType === 'Quad' && !isGround(t)) ? null : keysOfTerm(t)))]);
    const kept = keptCount(key);
    if (kept !== undefined) return kept;
    const n = await this.countNow(space, files, terms);
    keepCount(key, n);
    return n;
  }

  /** The count of a pattern's statements in `space` now: a term lookup and one count of `rdf_quads`. */
  private async countNow(space: string, files: boolean, terms: readonly [PatternSlot, PatternSlot, PatternSlot]): Promise<number> {
    const bound = terms.filter((t): t is PatternTerm => isBound(t) && isGround(t)).flatMap(keysOfTerm);
    const found = await this.lookUpKeys(space, bound);
    const slots = this.slotsOf(found, terms);
    if (!slots.every(x => x === null || x.length > 0)) return 0;
    const filters = filtersOf(slots);
    const where: Document = filters.length === 1 ? filters[0]! : { $or: filters };
    const coll = col<Document>(spaceCollection(space, 'rdfQuads'));
    if (files && Object.keys(where).length === 0) return coll.estimatedDocumentCount({ maxTimeMS: msLeft(this.opts.deadline) });
    return coll.countDocuments(asFilter(files ? where : { $and: [where, { nK: { $gt: 0 } }] }), { limit: this.opts.cap, maxTimeMS: msLeft(this.opts.deadline) });
  }
}

/** The filters one batched find reads: a free pattern reads every row, so no other filter narrows it; else each filter once. */
function filtersToRead(filters: readonly Document[]): Document[] {
  return filters.some(f => Object.keys(f).length === 0) ? [{}] : dedupe(filters);
}

/** Filters once each (two bindings of one join may ask the same lookup). */
function dedupe(filters: readonly Document[]): Document[] {
  const seen = new Map<string, Document>();
  for (const f of filters) seen.set(JSON.stringify(f), f);
  return [...seen.values()];
}
