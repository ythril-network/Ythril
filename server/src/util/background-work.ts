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
 * ## The two ways in
 *
 * - {@link startInBackground}: the caller lets the work go. Never awaited, never rejecting, forgotten once it settles.
 * - {@link trackInBackground}: the caller already holds the work and awaits it itself (a sync cycle: its caller wants the answer), and it is
 *   counted so a shutdown or a test can wait for it too. Its value or its rejection stays the caller's: nothing is logged here.
 *
 * ## The waits
 *
 * Each takes a filter (a kind, a list of kinds, a key) and a bound, `withinMs`, which every caller states: a shutdown passes its share of the
 * drain, a test its budget. A wait also waits for work its work started in turn, as long as that work was registered before its parent
 * settled; a next round armed on a timer is the timer's, not this wait's. {@link backgroundSettledWithin} answers a verdict and never throws
 * on the bound; {@link untilBackgroundSettled}, the test's shape of the same wait, throws {@link BackgroundStillRunning} naming each job.
 *
 * It grew from the tracker of the push door's linkage check and the dropped file tombstones (bundle-30 I13 to I15), which every kind now shares.
 * In memory only: what it tracks dies with the process, and every kind is resumed from disk or redone after the next start.
 */
import { log, peerText } from './log.js';
import { settledWithin } from './time-bound.js';

/** The kinds of background work, closed: a new kind is a line here. The gate `every-background-start-is-tracked` reads the starts. */
export const BACKGROUND_KINDS = Object.freeze([
  'audit-row', 'kg-snapshot', 'dupe-rules', 'schema-convert', 'schema-recompute', 'unit-stamp', 'converted-restamp',
  'space-act', 'rdf-import-sweep', 'ingest', 'boot-resume', 'boot-sweep', 'suppression-sweep', 'reindex-sweep',
  'index-confirm', 'ttl-index', 'search-presence', 'search-readiness', 'config-reload', 'config-flush', 'network-note',
  'member-notice', 'sync-cycle', 'sync-trigger', 'linkage-check', 'tombstone-drop', 'search-index-drop',
  'webhook-success-check', 'write-observer', 'at-rest-migration', 'retry-queue-indexes', 'query-indexes', 'coalesced-rerun',
] as const);
export type BackgroundKind = typeof BACKGROUND_KINDS[number];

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

/** The jobs as one line names them: `audit-row of 'a' (12ms), sync-cycle (40ms)`. For the shutdown's warning and the test wait's error. */
export function describeBackgroundJobs(jobs: readonly BackgroundJob[]): string {
  return jobs.map(j => `${nameOf(j.kind, j.key)} (${j.ageMs}ms)`).join(', ');
}

/**
 * Run `work` behind the caller: never awaited, never rejecting, forgotten once it settles. `work` is called in a later microtask, so a
 * synchronous throw is caught too. A failure is logged once, at error, naming the kind and the key; a site that words its own failure keeps
 * its `.catch` inside `work`, and this line is the backstop for what a site forgot. Throws only for a kind not in {@link BACKGROUND_KINDS}.
 */
export function startInBackground(kind: BackgroundKind, key: BackgroundKey, work: () => Promise<unknown>): void {
  assertKind(kind);
  const startedAt = Date.now();
  const settled: Promise<void> = Promise.resolve()
    .then(work)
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

function matches(entry: Entry, filter: BackgroundFilter): boolean {
  if (filter.key !== undefined && entry.key !== filter.key) return false;
  if (filter.kind === undefined) return true;
  return typeof filter.kind === 'string' ? entry.kind === filter.kind : filter.kind.includes(entry.kind);
}

const matching = (filter: BackgroundFilter): Entry[] => [...entries].filter(e => matches(e, filter));

/** What runs now, matching `filter`: kind, key and age. For diagnostics and the waits' messages. */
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
