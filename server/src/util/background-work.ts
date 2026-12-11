/**
 * What work has the server started without waiting for it, and has it settled?
 *
 * ## What it prevents
 *
 * - **A rejection nobody awaits.** Work started behind an answer (an audit row, a snapshot, a sweep, a check) has nobody holding its
 *   promise, so a rejection it lets escape is an unhandled rejection, which ends the process by default: an outage turned into a crash by
 *   the code meant to clean up after it. {@link startInBackground} catches it, a synchronous throw included, and logs it once.
 * - **An entry removed only on success**, which leaks: every entry leaves in a `finally`, however the work ends.
 * - **A test with nothing to wait on**, which polls the store on a timer for what the work leaves behind: slow, and red on a loaded runner.
 *   A test waits here instead, for the work of one space or one kind (`testing/_shared/background-settled.mjs`).
 * - **A shutdown that closes the store under work still running**: `runShutdown` waits here, bounded, before `closeMongo`.
 *
 * ## The three ways in
 *
 * - {@link startInBackground}: the caller lets the work go, and the work begins a microtask later. Never awaited, never rejecting, forgotten
 *   once it settles. For work whose first read can wait that long.
 * - {@link holdInBackground}: the work has begun already, in the caller's turn (`const run = f(); holdInBackground(kind, key, run)`), and
 *   the caller does not wait for it. The same guard: never rejecting, a failure logged once, forgotten once it settles. For work whose first
 *   read must happen before the caller goes on (a note read while the network still carries its space, a state a reader asks about at once).
 *   A site that begins the work itself never wraps it in `startInBackground(kind, key, () => run)`: the gate refuses that shape.
 * - {@link trackInBackground}: the caller already holds the work and awaits it itself (a sync cycle: its caller wants the answer), and it is
 *   counted so a shutdown or a test can wait for it too. Its value or its rejection stays the caller's: nothing is logged here, so the
 *   caller logs a failure itself, once, where it handles the result. A promise is registered once: tracked or held, never both.
 *
 * ## The waits
 *
 * Each takes a filter (a kind, a list of kinds, a key) and a bound, `withinMs`, which every caller states: a shutdown passes its share of the
 * drain, a test its budget. A wait also waits for work its work started in turn, as long as that work was registered before its parent
 * settled; a next round armed on a timer is the timer's, not this wait's. {@link backgroundSettledWithin} answers a verdict and never throws
 * on the bound; {@link untilBackgroundSettled}, the test's shape of the same wait, throws {@link BackgroundStillRunning} naming each job.
 *
 * It grew from the tracker of the push door's linkage check and the dropped file tombstones (bundle-30 I13 to I15), which every kind now shares.
 * In memory only: what it tracks dies with the process. A job the close cuts is lost if its kind is one of {@link NOT_RESUMED_KINDS} (its work lives in
 * memory only); a job of {@link FINAL_FLUSH_KINDS} is finished by the final webhook flush, which logs any it loses; the work of every other kind is
 * resumed from disk or started again by its next start, tick, write or sync.
 */
import { log, peerText } from './log.js';
import { settledWithin } from './time-bound.js';
import { detachedFromWriteRequest } from './write-request-scope.js';

/** The kinds of background work, closed: a new kind is a line here. The gate `every-background-start-is-tracked` reads the starts. */
export const BACKGROUND_KINDS = Object.freeze([
  'audit-row', 'kg-snapshot', 'dupe-rules', 'schema-convert', 'schema-recompute', 'unit-stamp', 'converted-restamp',
  'space-act', 'rdf-import-sweep', 'ingest', 'boot-resume', 'boot-sweep', 'suppression-sweep', 'reindex-sweep',
  'index-confirm', 'ttl-index', 'search-presence', 'search-readiness', 'config-reload', 'config-flush', 'network-note',
  'member-notice', 'sync-cycle', 'sync-trigger', 'linkage-check', 'tombstone-drop', 'search-index-drop',
  'webhook-success-check', 'write-observer', 'at-rest-migration', 'retry-queue-indexes', 'query-indexes', 'coalesced-rerun',
  'webhook-emit', 'webhook-retry-write', 'webhook-delivery-record', 'triple-index-follow', 'peer-credential-revoke', 'chunk-cleanup', 'webhook-test-delivery',
] as const);
export type BackgroundKind = typeof BACKGROUND_KINDS[number];

/**
 * The kinds a restart does NOT pick up again: their work lives in memory only, so one cut by the close is lost.
 *
 * - `ingest`: a run lives in memory (`extractor/ingest-runs.ts`).
 * - `audit-row`: the row is inserted by this job and nothing re-inserts it.
 * - `webhook-delivery-record`: the row of a delivery's outcome.
 * - `webhook-test-delivery`: the ping an admin asked for; they ask again.
 * - `member-notice`: the notice sent to members (a pull request, a removal); a member pulls at its next sync, and the notice is not sent again.
 * - `network-note`: a generated note queued for a network's note space.
 * - `dupe-rules`: the insert-time duplicate check of a landed record (`brain/dupe-scanner.ts`); nothing starts it again, and the pairs it would have
 *   found wait for the scheduled scan, when one is enabled.
 *
 * The work the final webhook flush finishes is no kind of this list: see {@link FINAL_FLUSH_KINDS}. Every other kind is resumed from disk or started
 * again by its own next start, tick, write or sync (the schema snapshot by the housekeeping cycle that writes the rows a failed write lost; the
 * success check of a webhook by the next success; the write observer's journal row by the follower that clears an old one; the stale chunk
 * cleanup by its hourly job).
 */
export const NOT_RESUMED_KINDS: readonly BackgroundKind[] = Object.freeze([
  'ingest', 'audit-row', 'webhook-delivery-record', 'webhook-test-delivery', 'member-notice', 'network-note', 'dupe-rules',
] as const);

/**
 * The kinds the shutdown's final webhook flush (`drainFirstDeliveries`, `webhooks/dispatcher.ts`) finishes, after the wait for background work and
 * before the database closes. At the warning of that wait such a job is neither lost nor resumed: it is handed to the flush, which logs any delivery
 * it cannot write ("those deliveries are lost") within its own bound.
 *
 * - `webhook-emit`: an event waits in the emit queue until it is resolved; the flush resolves the ones still queued into retry rows.
 * - `webhook-retry-write`: a batch of retry rows waits to be written; the flush waits for the write and for the single-row requeues.
 */
export const FINAL_FLUSH_KINDS: readonly BackgroundKind[] = Object.freeze([
  'webhook-emit', 'webhook-retry-write',
] as const);

/** Who the work is about: the LOCAL space id, or null for work that belongs to the instance. */
export type BackgroundKey = string | null;

/** Which work a wait or a listing reads: a kind or a list of kinds, a key, or both. `{}` is everything: the shutdown's question only. */
export interface BackgroundFilter {
  kind?: BackgroundKind | readonly BackgroundKind[];
  key?: string;
}

/** One job running now, as a wait names it. */
export interface BackgroundJob {
  kind: BackgroundKind;
  key: BackgroundKey;
  ageMs: number;
}

/** What a bounded wait answers: everything matching settled, or what still runs. */
export type BackgroundVerdict = { finished: true } | { finished: false; pending: readonly BackgroundJob[] };

interface Entry {
  readonly kind: BackgroundKind;
  readonly key: BackgroundKey;
  readonly startedAt: number;
  /** Resolves once the work settled and the entry left; never rejects, and holds no value of the work. */
  readonly settled: Promise<void>;
}

const entries = new Set<Entry>();
const KNOWN_KINDS: ReadonlySet<string> = new Set(BACKGROUND_KINDS);
const ignore = (): void => undefined;

function assertKind(kind: string): void {
  if (!KNOWN_KINDS.has(kind)) throw new TypeError(`'${peerText(kind)}' is not a kind of background work: one of ${BACKGROUND_KINDS.join(', ')}`);
}

function assertBound(withinMs: unknown): void {
  if (typeof withinMs !== 'number' || !Number.isFinite(withinMs) || withinMs < 0) {
    throw new TypeError(`a wait for background work needs its bound in ms, a finite number of 0 or more; got ${peerText(String(withinMs))}`);
  }
}

/** `audit-row of 'space'`, or the kind alone for instance work. */
const nameOf = (kind: BackgroundKind, key: BackgroundKey): string => (key === null ? kind : `${kind} of '${peerText(key)}'`);

/** How many jobs the line of {@link describeBackgroundJobs} names: an audit row is a job per write, so the list grows with the load. */
const JOBS_NAMED_MAX = 20;

/**
 * The jobs as one line names them: `audit-row of 'a' (12ms), sync-cycle (40ms)`. For the shutdown's warning and the test wait's error. The first
 * {@link JOBS_NAMED_MAX} are named; the rest are counted by kind (`and 80 more (audit-row x60, kg-snapshot x20)`), so the line is bounded.
 */
export function describeBackgroundJobs(jobs: readonly BackgroundJob[]): string {
  const named = jobs.slice(0, JOBS_NAMED_MAX).map(j => `${nameOf(j.kind, j.key)} (${j.ageMs}ms)`).join(', ');
  if (jobs.length <= JOBS_NAMED_MAX) return named;
  const more = new Map<BackgroundKind, number>();
  for (const j of jobs.slice(JOBS_NAMED_MAX)) more.set(j.kind, (more.get(j.kind) ?? 0) + 1);
  return `${named}, and ${jobs.length - JOBS_NAMED_MAX} more (${[...more].map(([kind, n]) => `${kind} x${n}`).join(', ')})`;
}

/**
 * Run `work` behind the caller: never awaited, never rejecting, forgotten once it settles. `work` is called in a later microtask, so a
 * synchronous throw is caught too, and it runs outside the write request of the code that started it (`detachedFromWriteRequest`: it is no part of that request,
 * and writes in a request of its own). A failure is logged once, at error, naming the kind and the key; a site that words its own failure keeps
 * its `.catch` inside `work`, and this line is the backstop for what a site forgot. Throws only for a kind not in {@link BACKGROUND_KINDS}.
 */
export function startInBackground(kind: BackgroundKind, key: BackgroundKey, work: () => Promise<unknown>): void {
  assertKind(kind);
  holdInBackground(kind, key, detachedFromWriteRequest(() => Promise.resolve().then(work)));
}

/**
 * Hold work the caller has already begun, in its own turn, and does not wait for: registered at once, never rejecting, forgotten once it settles.
 * A failure is logged once, at error, naming the kind and the key (a site that words its own failure keeps its `.catch` on the promise it holds).
 * The one place the log-once guard and the removal live: {@link startInBackground} is this over a promise that begins a microtask later. Throws
 * only for a kind not in {@link BACKGROUND_KINDS}; a promise that rejected before the call is handled here, so it cannot become an unhandled rejection.
 */
export function holdInBackground(kind: BackgroundKind, key: BackgroundKey, work: Promise<unknown>): void {
  assertKind(kind);
  const startedAt = Date.now();
  const settled: Promise<void> = Promise.resolve(work)
    .then(ignore, (err: unknown) => { log.error(`${nameOf(kind, key)} failed: ${peerText(err)}`); })
    .finally(() => { entries.delete(entry); });
  const entry: Entry = { kind, key, startedAt, settled };
  entries.add(entry);
}

/**
 * Count work a caller already holds and awaits itself, so a shutdown or a test can wait for it. Returns the work's own outcome, its value
 * or its rejection, to that caller, and forgets it the moment it settles, BEFORE the caller resumes: a caller that reads
 * {@link backgroundWorkInFlight} right after its await sees the work gone. Nothing is logged here: the rejection is the caller's.
 */
export function trackInBackground<T>(kind: BackgroundKind, key: BackgroundKey, work: Promise<T>): Promise<T> {
  assertKind(kind);
  const tracked: Promise<T> = work.finally(() => { entries.delete(entry); });
  const entry: Entry = { kind, key, startedAt: Date.now(), settled: tracked.then(ignore, ignore) };
  entries.add(entry);
  return tracked;
}

/** A filter's kinds are checked like a start's: a typo'd kind would match nothing, and a wait on it would pass without waiting. */
function assertFilter(filter: BackgroundFilter): void {
  if (filter.kind === undefined) return;
  for (const kind of typeof filter.kind === 'string' ? [filter.kind] : filter.kind) assertKind(kind);
}

function matches(entry: Entry, filter: BackgroundFilter): boolean {
  if (filter.key !== undefined && entry.key !== filter.key) return false;
  if (filter.kind === undefined) return true;
  return typeof filter.kind === 'string' ? entry.kind === filter.kind : filter.kind.includes(entry.kind);
}

const matching = (filter: BackgroundFilter): Entry[] => { assertFilter(filter); return [...entries].filter(e => matches(e, filter)); };

/** What runs now, matching `filter`: kind, key and age. For diagnostics and the waits' messages. Throws for a kind not in {@link BACKGROUND_KINDS}. */
export function backgroundWorkInFlight(filter: BackgroundFilter = {}): readonly BackgroundJob[] {
  const now = Date.now();
  return matching(filter).map(e => ({ kind: e.kind, key: e.key, ageMs: now - e.startedAt }));
}

/** Resolves once no matching work runs, work started in turn before its parent settled included. Unbounded: only the waits below call it. */
async function allSettled(filter: BackgroundFilter): Promise<void> {
  for (let now = matching(filter); now.length > 0; now = matching(filter)) await Promise.all(now.map(e => e.settled));
}

/**
 * Wait at most `withinMs` until no matching work runs, including work it started in turn. Never throws on the bound: answers what still runs.
 * The work goes on when the bound wins; only this wait ends. Answers at once, with no timer, when nothing matches.
 */
export async function backgroundSettledWithin(filter: BackgroundFilter, withinMs: number): Promise<BackgroundVerdict> {
  assertBound(withinMs);
  if (matching(filter).length === 0) return { finished: true };
  if ((await settledWithin(allSettled(filter), withinMs)).finished) return { finished: true };
  const pending = backgroundWorkInFlight(filter);
  return pending.length === 0 ? { finished: true } : { finished: false, pending };
}

/** What {@link untilBackgroundSettled} throws when its bound passed: every job still running, named. */
export class BackgroundStillRunning extends Error {
  override readonly name = 'BackgroundStillRunning';
  constructor(readonly pending: readonly BackgroundJob[], withinMs: number) {
    super(`background work still running after ${withinMs}ms: ${describeBackgroundJobs(pending)}`);
  }
}

/** {@link backgroundSettledWithin} for a test: throws {@link BackgroundStillRunning} naming every pending job when the bound passes. */
export async function untilBackgroundSettled(filter: BackgroundFilter, withinMs: number): Promise<void> {
  const verdict = await backgroundSettledWithin(filter, withinMs);
  if (!verdict.finished) throw new BackgroundStillRunning(verdict.pending, withinMs);
}
