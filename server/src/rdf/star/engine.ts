/**
 * The star path (Q-961, slice S2): whether a SPARQL query is answered from a space's star snapshot (`snapshot.ts`, `evaluate.ts`) or by the
 * existing engine, under the setting `sparql.starPath`, and how the snapshots are kept current with the index's writes.
 *
 * ## The question it answers
 *
 * "May this query be answered from memory now, exactly as the existing engine would answer it?" `sparql-answer.ts` asks it once per query
 * ({@link readyStar}) when the setting is not `off`, and answers from the snapshot ({@link answerStar}) only on a yes.
 *
 * ## When a snapshot answers (contract rows 1, 3 and 7)
 *
 * All of: the router (`plan.ts`) accepts the query (one member, no CONSTRUCT view, a star form); the member's index verdict
 * (`triple-index/read.ts` `indexVerdict`, one store command, or the one held while the store took no write since: `verdict-mirror.ts`)
 * says the index may be read now, which is the barrier: every write acknowledged
 * before the query started is applied to the index; and the held snapshot was loaded from that build at that write counter. The index's
 * counter rises in the same transaction as every apply, swap and stale mark (`store.ts`), so an equal counter means the snapshot holds what
 * the index holds, and the barrier means the index holds every acknowledged write. The member's rights are the ones `rdfMembers` resolved
 * for the caller: without the files right the snapshot's F layer is never read.
 *
 * ## How a snapshot is brought current
 *
 * By a reload, in the background, never inside a query: a query that finds no snapshot, or one behind the verdict's counter, is answered by
 * the existing engine and starts a load of the whole snapshot (`limits.ts` `SnapshotCache.load`, which shares a running load and is held
 * to the memory limits). A load is started at most once per build, counter and memory limits ({@link starLoadMayStart}): one that failed
 * (a memory limit refused it, the store failed under it) is started again at once when the index or a limit changed, else after a back-off
 * that doubles with each failure at that state, so a refusal never lasts until the index next changes and a failing load is not retried
 * per query. A load the writes land under is accepted when the applies it heard cover every counter from the one it read before its first
 * page to the one it read after its last, with no gap (S13c, `snapshot.ts`, `load-window.ts`): its overlay starts at the first and offers
 * views from the second on. A gap among them refuses it, and the next query starts the next. A swap, a stale mark
 * and a batch that met another form drop the snapshot at once (`triple-index/index-replaced.ts`); a verdict that finds the index stale, of
 * another form, unbuilt or gone drops it too, which covers a change this process did not make.
 *
 * ## Writes after the snapshot (S13b1)
 *
 * A query that finds the index past the held snapshot's counter W is answered from the snapshot's write overlay (`overlay.ts`): the view
 * at exactly W, the snapshot patched by every apply up to W (`view.ts`), so the equal-counter rule above holds for the view. The overlay
 * takes every committed apply this process announces (`triple-index/applied.ts`), heard from before the first load starts; the applies a
 * load heard while it ran are kept by the load (S13c), those heard after it and before an overlay exists here (the last
 * {@link STAR_RECENT_APPLIES}), and both are taken when it is made. With no view at W the existing
 * engine answers: the overlay closed (a gap in the counters, a term neither the snapshot nor the overlay's tail holds, its bound; since S13b2 new subjects and terms are served), which starts a load as
 * above; or W past its head (the commit landed and its event has not), which starts nothing until it lasts {@link STAR_OVERLAY_AHEAD_MS}.
 * Since S13i a read with `starPath` `on` first waits for that event, at most {@link STAR_AHEAD_WAIT_MS} and never past its deadline
 * (`StarOverlay.reached`), and answers from the view at W when it comes. The wait is the request's `ahead` phase, ends with its caller,
 * and follows a fold's swap to the new overlay of the same build, which takes the event ({@link aheadView}); a drop ends it at once.
 *
 * ## Folding the writes in (S13d)
 *
 * After each apply its overlay takes, an overlay past its threshold (`fold.ts` `foldDue`) is folded into a new snapshot in the background
 * (`limits.ts` `SnapshotCache.fold`): admitted against the memory limits first, built in slices, swapped in by one assignment with a new
 * overlay. Reads meanwhile answer from the old snapshot and overlay; a view a read pinned keeps its snapshot. A read whose verdict is
 * below the held snapshot's counter (a fold swapped in between) falls back and starts nothing. A refused fold is tried again once the
 * overlay took {@link FOLD_MIN_STATEMENTS} more or a limit changed; an abandoned one (a gap, the bound) leaves the reload to the next read.
 *
 * ## The modes (`sparql.starPath`, row 4)
 *
 * - `off` (the default): nothing here is called.
 * - `shadow`: the existing engine answers; the snapshot answers too, after it, and the two are compared ({@link shadowCompared}) when the
 *   index is still at the counter the snapshot was used at (the verdict is asked again: a write between the two runs is no difference). A
 *   difference is logged (the space and what differed, never the text) and counted in `ythril_sparql_shadow_differences_total`.
 * - `on`: the snapshot answers when it may; otherwise the existing engine does.
 *
 * ## What it prevents
 *
 * - **A fast answer that misses an acknowledged write.** The counter check and the barrier above, in one place every caller goes through.
 * - **A query that waits for a load.** Loads run in the background; a query never awaits one.
 * - **A load per query.** At most one load runs per space, and one is started per build and counter.
 */
import { getConfig } from '../../config/loader.js';
import { sparqlStarPath, type SparqlStarPath } from '../../config/sparql-limits.js';
import { log, peerText } from '../../util/log.js';
import { warnOnce, SAY_ONCE_WINDOW_MS } from '../../util/warn-once.js';
import { timePhase } from '../../http/phase-timer.js';
import { sparqlShadowDifferences } from '../../metrics/sparql-shadow-metrics.js';
import { sparqlRefusalOf } from '../sparql-refusal.js';
import type { RdfMember } from '../rdf-members.js';
import { indexVerdict, type IndexStamp, type IndexVerdict } from '../triple-index/read.js';
import { onTripleIndexReplaced } from '../triple-index/index-replaced.js';
import { starPlanOf, type StarPlan } from './plan.js';
import { evaluateStar, StarUnsupported, type StarAnswer } from './evaluate.js';
import { SnapshotCache, configuredSnapshotLimits } from './limits.js';
import { starVerdict, type StoreJudgement } from './verdict-mirror.js';
import { nominalBackoffMs } from '../../util/backoff.js';
import { onTripleIndexApplied, type TripleIndexApplied } from '../triple-index/applied.js';
import { StarOverlay } from './overlay.js';
import { entailedPlan } from './entailment.js';
import type { StarSnapshot, StarView } from './snapshot.js';
import { foldDue, FoldAbandoned, FOLD_MIN_STATEMENTS } from './fold.js';
import { countAheadWait, measureStarOverlays, starFallbacksTotal, starFoldsTotal, starLoadsTotal, type OverlaySize } from '../../metrics/star-metrics.js';
import { performance } from 'node:perf_hooks';

/**
 * The snapshots this process holds, under the configured memory limits, each with its write overlay (S13b1; held beside it since S13d),
 * made at the first apply after it (S13b2) or the first query that finds the index past its counter.
 */
const snapshots = new SnapshotCache();
/** S13h0: the overlay gauges read every overlay held now, over every space. */
measureStarOverlays(function* overlaysHeld(): Generator<OverlaySize> {
  for (const space of snapshots.spaces()) {
    const overlay = snapshots.overlayOf(space);
    if (overlay !== undefined) yield overlay;
  }
});
/** The last applies of each space, so an overlay made after its snapshot loaded takes the ones that landed meanwhile. */
const recent = new Map<string, { events: TripleIndexApplied[]; quads: number }>();
/** How many applies, and how many touched rows over them, {@link recent} keeps per space; older ones are dropped (a gap, never a guess). */
export const STAR_RECENT_APPLIES = 64;
export const STAR_RECENT_QUADS = 16_384;
/** How long a counter past an overlay's head may go without its event before the overlay is closed and the snapshot reloaded. */
export const STAR_OVERLAY_AHEAD_MS = 2_000;
onTripleIndexReplaced((spaceId) => {
  snapshots.drop(spaceId);
  recent.delete(spaceId);
});

let listening = false;
/** Take every committed apply from here (S13b1): called before the first load starts, so a snapshot's later applies are all heard. */
function listen(): void {
  if (listening) return;
  listening = true;
  onTripleIndexApplied((event) => {
    const kept = recent.get(event.spaceId) ?? { events: [], quads: 0 };
    kept.events.push(event);
    kept.quads += event.quads.length;
    while (kept.events.length > STAR_RECENT_APPLIES || (kept.quads > STAR_RECENT_QUADS && kept.events.length > 1)) kept.quads -= kept.events.shift()!.quads.length;
    recent.set(event.spaceId, kept);
    // S13b2: the overlay of a held snapshot is made at its first apply, not at the first read after it: more applies than `recent` keeps
    // may land before that read (a burst of writes), and the overlay would open on a gap.
    const snapshot = snapshots.get(event.spaceId);
    const held = snapshots.overlayOf(event.spaceId);
    if (snapshot === undefined) return;
    if (held?.base !== snapshot) overlayOf(event.spaceId, snapshot);
    else held.ingest(event);
    // S13d: an overlay past its fold threshold is folded into a new snapshot in the background.
    maybeFold(event.spaceId);
  });
}

/** The overlay of `snapshot`: the one held, or a new one that takes the applies heard since the snapshot's counter. */
function overlayOf(spaceId: string, snapshot: StarSnapshot): StarOverlay {
  const held = snapshots.overlayOf(spaceId);
  if (held !== undefined && held.base === snapshot) return held;
  const overlay = new StarOverlay(snapshot);
  for (const event of recent.get(spaceId)?.events ?? []) overlay.ingest(event);
  snapshots.holdOverlay(spaceId, overlay);
  return overlay;
}

/** How many folds the engine ran to their swap since the process started (S13d, for the specs and the measurement). */
let foldsDone = 0;
export const starFolds = (): number => foldsDone;
/** A fold refused by a memory limit: tried again on the same overlay only once it took {@link FOLD_MIN_STATEMENTS} more, or a limit changed. */
const foldRefused = new Map<string, { overlay: StarOverlay; statements: number; limits: string }>();
const foldFailed = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/**
 * Start a fold of `spaceId`'s snapshot and overlay when the overlay is past its threshold (`fold.ts` `foldDue`) and no load or fold of it
 * runs. A refused fold leaves the overlay serving until its hard bound; an abandoned one (a gap, the bound) leaves the reload to the next read.
 */
function maybeFold(spaceId: string): void {
  const overlay = snapshots.overlayOf(spaceId);
  if (overlay === undefined || snapshots.loadingOf(spaceId) !== undefined || !foldDue(overlay)) return;
  const limits = limitsNow();
  const refused = foldRefused.get(spaceId);
  if (refused !== undefined && refused.overlay === overlay && refused.limits === limits && overlay.statements < refused.statements + FOLD_MIN_STATEMENTS) return;
  const statements = overlay.statements;
  snapshots.fold(spaceId).then(
    () => { foldsDone++; starFoldsTotal.inc({ outcome: 'swapped' }); foldRefused.delete(spaceId); },
    (err: unknown) => {
      if (err instanceof FoldAbandoned) { starFoldsTotal.inc({ outcome: 'abandoned' }); return; }
      starFoldsTotal.inc({ outcome: 'refused' });
      foldRefused.set(spaceId, { overlay, statements, limits });
      foldFailed(spaceId, () => log.warn(`SPARQL: the in-memory copy of space '${peerText(spaceId)}' could not take in its recent writes; `
        + `they are answered from its write overlay until it is full and the copy is loaded again: ${peerText(String(err))}`));
    },
  );
}

/** How many answers (and refusals) the star path gave from a snapshot and its write overlay since the process started (for the specs). */
let overlayAnswered = 0;
export const starOverlayAnswers = (): number => overlayAnswered;

/** The verdicts that say the index the snapshot was loaded from is no longer the one to read: the snapshot is dropped. */
const GONE: ReadonlySet<string> = new Set(['absent', 'unbuilt', 'stale', 'other-form']);

/** The mode in effect, read live. */
export const starPathMode = (): SparqlStarPath => sparqlStarPath(getConfig());

/** The snapshot of `spaceId` held now, or `undefined`. */
export const heldStarSnapshot = (spaceId: string): StarSnapshot | undefined => snapshots.get(spaceId);

/** S13d: the write overlay held beside `spaceId`'s snapshot now, or `undefined` (for the specs and the measurement). */
export const heldStarOverlay = (spaceId: string): StarOverlay | undefined => snapshots.overlayOf(spaceId);

/** The load (or, since S13d, the fold) of `spaceId`'s snapshot running now, or `undefined`. */
export const starSnapshotLoading = (spaceId: string): Promise<StarSnapshot> | undefined => snapshots.loadingOf(spaceId);

/** What the path reads of a judged query. */
export interface StarQuery {
  /** The parsed query (`checkSparqlAlgebra`). */
  algebra: unknown;
  /** The members as `rdfMembers` resolved them for the caller. */
  members: readonly RdfMember[];
  /** The query reads a SPARQL view's CONSTRUCT. */
  constructView: boolean;
  /** Epoch milliseconds. */
  deadline: number;
  /** The query's judgement of the store, shared with its holders lookup (`verdict-mirror.ts`); without it the verdict judges alone. */
  judged?: StoreJudgement;
  /** The caller's abort signal (S13i fix): a caller that goes ends the wait for an ahead overlay at once. */
  signal?: AbortSignal;
}

/**
 * A query the snapshot may answer: its plan, the snapshot at the verdict's counter (`snapshot`: the held one, or a view of it patched by
 * the writes after it, `overlay`), the member, and the build and counter both stand at.
 */
export interface StarReady { plan: StarPlan; snapshot: StarView; member: RdfMember; stamp: IndexStamp; overlay: boolean }

/** Why the existing engine answers. */
export type StarFallback = 'refused' | 'index' | 'none' | 'behind';

/**
 * What the existing engine gets on a fallback: why, and the verdict the door read for the member when it read one (S13h1), so the engine
 * reads the same verdict at the same W and never reads or waits for it a second time (`quad-source.ts` `verdicts`).
 */
export interface StarFallbackOf { fallback: StarFallback; verdict?: { space: string; verdict: IndexVerdict } }

/** A fallback with the reason it is counted under (`ythril_sparql_star_fallbacks_total`, S13h0): finer than {@link StarFallback}. */
interface CountedFallback { fallback: StarFallback; reason: string; verdict?: { space: string; verdict: IndexVerdict } }

/** Run `fn`, as the request's `phase` when `timed`. */
const timed = <T>(on: boolean, phase: 'plan' | 'verdict' | 'ahead', fn: () => T): T => (on ? timePhase(phase, fn) : fn());

/**
 * Whether `q` may be answered from a snapshot now (the module docblock gives the rule). `timedAs`: the request's `plan` and `verdict`
 * phases are recorded (`on`; a shadow run records nothing). Starts a background load when the snapshot is missing or behind.
 *
 * S13h0: every query it sends to the existing engine is counted once in `ythril_sparql_star_fallbacks_total` by its reason, here, around
 * the one function that decides, so no return of it goes uncounted; a failure that is not a refusal counts as `error` (the caller then
 * answers from the existing engine).
 */
export async function readyStar(q: StarQuery, timedAs: boolean): Promise<StarReady | StarFallbackOf> {
  let ready: StarReady | CountedFallback;
  try {
    ready = await starReadiness(q, timedAs);
  } catch (err) {
    if (!sparqlRefusalOf(err)) starFallbacksTotal.inc({ reason: 'error' });
    throw err;
  }
  if (!('fallback' in ready)) return ready;
  starFallbacksTotal.inc({ reason: ready.reason });
  return { fallback: ready.fallback, ...(ready.verdict ? { verdict: ready.verdict } : {}) };
}

/** {@link readyStar}'s decision, each fallback with its counted reason; from the verdict on, with the verdict it read. */
async function starReadiness(q: StarQuery, timedAs: boolean): Promise<StarReady | CountedFallback> {
  // No member (a view whose members are all left out) is nothing to read from memory; more than one the router refuses.
  if (q.members.length !== 1) return { fallback: 'refused', reason: 'refused' };
  const decided = timed(timedAs, 'plan', () => starPlanOf(q.algebra, { members: q.members.length, constructView: q.constructView }));
  if ('refused' in decided) return { fallback: 'refused', reason: 'refused' };
  const member = q.members[0]!;
  // Bundle-277: the existing engine reads the statements the member's schema entails. A pattern the snapshot answers that way is marked for it
  // (a type's sub-types and equivalents, an OR of postings); a pattern it cannot (an inverse name, a symmetric label, an unbound type) is the
  // existing engine's, which asks the same rule (`entailment.ts`). Before the verdict: it reads no store.
  const plan = entailedPlan(decided.plan, member);
  if (plan === null) return { fallback: 'refused', reason: 'entails' };
  const verdict = await timed(timedAs, 'verdict', () => starVerdict(member.space, member.meta, q.deadline, q.judged));
  // S13h1: every fallback from here on hands the engine this verdict, so the query reads it once.
  const handed = { verdict: { space: member.space, verdict } };
  if (verdict.read !== 'index') {
    if (GONE.has(verdict.why)) snapshots.drop(member.space);
    return { fallback: 'index', reason: `index:${verdict.why}`, ...handed };
  }
  const snapshot = snapshots.get(member.space);
  const stamp = { buildId: verdict.buildId, writes: verdict.writes };
  if (snapshot === undefined || snapshot.buildId !== verdict.buildId) {
    bringCurrent(member.space, verdict);
    return snapshot === undefined ? { fallback: 'none', reason: 'none', ...handed } : { fallback: 'behind', reason: 'behind', ...handed };
  }
  // S13c: a snapshot whose load the writes landed under is one state only with its overlay, at its counter too.
  if (snapshot.seq === verdict.writes && snapshot.from === snapshot.seq) return { plan,snapshot, member, stamp, overlay: false };
  // S13b1: the snapshot patched by the applies after it, pinned at exactly the verdict's counter.
  listen();
  const overlay = overlayOf(member.space, snapshot);
  const now = Date.now();
  const view = overlay.viewAt(verdict.writes, now);
  if (typeof view === 'object') return { plan,snapshot: view, member, stamp, overlay: true };
  // S13d: a snapshot newer than the verdict (a fold swapped in between the verdict and here, or a load the writes landed under): this read
  // falls back, and nothing is started: the snapshot is current.
  if (view === 'older') return { fallback: 'behind', reason: 'older', ...handed };
  // The commit landed and its event has not: unless the event is overdue (a write no event names), this read waits a bounded time for it
  // (S13i) and answers at the verdict's counter, the barrier's, so it holds every write acknowledged before it; past the wait it falls
  // back and starts nothing. The wait is its own phase (`ahead`), so a read that waited names the verdict once. A fold swapped in during
  // the wait is followed (S13i fix): see `aheadView`.
  if (view === 'ahead' && overlay.aheadFor(now) <= STAR_OVERLAY_AHEAD_MS) {
    const reached = timedAs ? await timed(timedAs, 'ahead', () => aheadView(member.space, overlay, verdict.writes, verdict.buildId, q.deadline, q.signal)) : null;
    if (reached !== null) return { plan,snapshot: reached, member, stamp, overlay: true };
    return { fallback: 'behind', reason: 'ahead', ...handed };
  }
  if (view === 'ahead') overlay.close('silent');
  bringCurrent(member.space, verdict);
  return { fallback: 'behind', reason: 'behind', ...handed };
}

/**
 * The longest a star read waits for its overlay to reach the verdict's counter when the commit landed and its event has not (S13i). The
 * S13h6 profile at 4/5 had a fallback running for 49.4 s of 60.7 s, nearly all `ahead`; the write rate put the event's lag at about 2.7 ms
 * per write, so a quarter second covers it with room, and a read that waits longer would be slower than the fallback it replaces.
 */
export const STAR_AHEAD_WAIT_MS = 250;

/**
 * The view at `writes` (the verdict's counter, the barrier's: the answer holds every write acknowledged before the query) once the space's
 * overlay reaches it, waiting at most {@link STAR_AHEAD_WAIT_MS} in all or until `deadline` (epoch ms) if that comes first; `null` when there
 * is none by then. `first`: the overlay the read met; `buildId`: the build the verdict stands at.
 *
 * What it follows (S13i fix, review finding 1): a fold swaps a new overlay in and a drop takes the space's out, and either closes the one a
 * read waits on, so the read wakes at once. A swap's overlay stands over a snapshot of the same build and takes the event of `writes` (the
 * listener feeds the space's overlay, not the one the read met): the read looks the space's overlay up and goes on waiting on it for the time
 * left, the view it takes still the barrier's counter. Only an overlay of the same build may serve it. A drop leaves none, and the read falls
 * back at once. `signal`: a caller that goes ends the wait at once, so its slot is free.
 *
 * Counted once by how it ended and its time observed (`ythril_sparql_star_ahead_waits_total`, `..._ahead_wait_seconds`): `served` with a
 * view, `closed` when no overlay was left to serve it (a gap, the bound, a drop, a newer snapshot, the caller gone), else `timeout`.
 */
async function aheadView(spaceId: string, first: StarOverlay, writes: number, buildId: string, deadline: number, signal: AbortSignal | undefined): Promise<StarView | null> {
  const started = performance.now();
  const left = (): number => Math.min(STAR_AHEAD_WAIT_MS - (performance.now() - started), deadline - Date.now());
  let on = first;
  let outcome: 'served' | 'closed' | 'timeout';
  let served: StarView | null = null;
  for (;;) {
    await on.reached(writes, left(), signal);
    const view = on.viewAt(writes);
    if (typeof view === 'object') { served = view; outcome = 'served'; break; }
    if (on.closed === 'replaced') {
      // Invariant (S13i fix 7, review T3): an overlay is replaced only by `holdOverlay`, called at a fold's swap (`limits.ts` `fold`, which
      // keeps the build: `fold.ts`) and by `overlayOf` above, which finds a held overlay over another snapshot than the cache's; the cache
      // sets a snapshot and its overlay together (`fold`'s swap) or drops both first (`load`), so that second case does not arise. The build
      // test is a guard against a future caller that breaks it, no spec reaches it. The caller test is reached: a swap and an abort in one turn.
      const next = snapshots.overlayOf(spaceId);
      if (next !== undefined && next !== on && next.base.buildId === buildId && signal?.aborted !== true && left() > 0) { on = next; continue; }
    }
    outcome = on.closed !== null || view === 'older' || signal?.aborted === true ? 'closed' : 'timeout';
    break;
  }
  countAheadWait(outcome, performance.now() - started);
  return served;
}

/** The first wait before a load that failed at one index state and limits is started again; it doubles per failure. */
export const STAR_LOAD_RETRY_MS = 30_000;
/** The longest such wait. */
export const STAR_LOAD_RETRY_MAX_MS = 15 * 60_000;

/**
 * The last load started for a space: the build and counter (`at`) and the memory limits (`limits`) it was started at, and, once it failed,
 * how many times in a row at that state and limits and when it last did (`failedAt`, epoch ms).
 */
export interface StartedLoad { at: string; limits: string; failures: number; failedAt: number | null }

/**
 * Whether a load may start at index state `at` and limits `limits` at `now`, after `prev` (the module docblock): at once when nothing was
 * started, or the index or a limit changed since; never again while the one started there has not failed; after it failed, once the
 * back-off of its failures has passed (from {@link STAR_LOAD_RETRY_MS}, doubling, at most {@link STAR_LOAD_RETRY_MAX_MS}).
 */
export function starLoadMayStart(prev: StartedLoad | undefined, at: string, limits: string, now: number): boolean {
  if (prev === undefined || prev.at !== at || prev.limits !== limits) return true;
  if (prev.failedAt === null) return false;
  return now >= prev.failedAt + nominalBackoffMs(prev.failures - 1, STAR_LOAD_RETRY_MS, STAR_LOAD_RETRY_MAX_MS);
}

/** The loads started per space: one per index state and limits, again after a back-off when it failed (the module docblock). */
const started = new Map<string, StartedLoad>();
const loadFailed = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/** The memory limits in effect, as one text: a change of either is a new chance for a refused load. */
const limitsNow = (): string => { const l = configuredSnapshotLimits(); return `${l.spaceBytes}:${l.totalBytes}`; };

/** Start a load of `spaceId`'s snapshot in the background, unless one runs or {@link starLoadMayStart} says not yet. */
function bringCurrent(spaceId: string, verdict: Extract<IndexVerdict, { read: 'index' }>): void {
  if (snapshots.loadingOf(spaceId) !== undefined) return;
  listen();
  const at = `${verdict.buildId}:${verdict.writes}`;
  const limits = limitsNow();
  const prev = started.get(spaceId);
  if (!starLoadMayStart(prev, at, limits, Date.now())) return;
  const failures = prev !== undefined && prev.at === at && prev.limits === limits ? prev.failures : 0;
  const mine: StartedLoad = { at, limits, failures, failedAt: null };
  started.set(spaceId, mine);
  snapshots.load(spaceId).then(
    () => { starLoadsTotal.inc({ outcome: 'loaded' }); if (started.get(spaceId) === mine) started.delete(spaceId); },
    (err: unknown) => {
      starLoadsTotal.inc({ outcome: 'failed' });
      if (started.get(spaceId) === mine) started.set(spaceId, { ...mine, failures: failures + 1, failedAt: Date.now() });
      loadFailed(spaceId, () => log.warn(`SPARQL: the in-memory copy of space '${peerText(spaceId)}' could not be loaded; `
        + `its queries are answered from the index until a later load succeeds: ${peerText(String(err))}`));
    },
  );
}

const evaluateFailed = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/**
 * The snapshot's answer to a ready query within `deadline`, reading at most `cap` statements: `null` when the evaluator cannot answer it
 * exactly (the existing engine answers). A refusal (the deadline, the cap) is thrown, as the existing engine's is; any other failure is
 * logged once per space and window (its class, never its message) and answers `null`. `bound`, the door's row bound: an unordered answer
 * is bound up to bound + 1 rows, enough for the door to refuse it (`evaluate.ts` `EvaluateOptions.bound`). `ids`: a SELECT is answered as
 * term ids beside the snapshot's dictionary, no name read (`EvaluateOptions.ids`, S11b1).
 */
export async function answerStar(r: StarReady, deadline: number, cap: number, bound?: number, ids = false): Promise<StarAnswer | null> {
  try {
    const answer = await evaluateStar(r.plan, r.snapshot, { files: r.member.files, deadline, cap, ids, ...(bound !== undefined ? { bound } : {}) });
    if (r.overlay) overlayAnswered++;
    return answer;
  } catch (err) {
    if (sparqlRefusalOf(err)) {
      if (r.overlay) overlayAnswered++;
      throw err;
    }
    if (!(err instanceof StarUnsupported)) {
      const name = err instanceof Error ? err.constructor.name : typeof err;
      evaluateFailed(r.member.space, () => log.warn(`SPARQL: the in-memory path failed on a query over space '${peerText(r.member.space)}' `
        + `(${peerText(name)}); the engine answered it`));
    }
    return null;
  }
}

/** An answer as both paths hand it to the comparison: an ASK's boolean, or a SELECT's variables and rows (SPARQL results JSON terms). */
export interface ComparedAnswer { boolean?: boolean; vars?: readonly string[]; rows?: ReadonlyArray<Readonly<Record<string, unknown>>> }

/** What differed between two answers, or `null` (see {@link shadowCompared}). */
export function answersDiffer(plan: StarPlan, ours: ComparedAnswer, theirs: ComparedAnswer): 'boolean' | 'variables' | 'rows' | 'order' | null {
  if (ours.boolean !== undefined || theirs.boolean !== undefined) return ours.boolean === theirs.boolean ? null : 'boolean';
  const vars = theirs.vars ?? [];
  if (JSON.stringify(ours.vars ?? []) !== JSON.stringify(vars)) return 'variables';
  const text = (row: Readonly<Record<string, unknown>>): string => JSON.stringify(vars.map(v => row[v] ?? null));
  const a = (ours.rows ?? []).map(text);
  const b = (theirs.rows ?? []).map(text);
  if (a.length !== b.length) return 'rows';
  const sliced = plan.limit !== null || plan.offset > 0;
  // An ordered slice may take either of two rows that tie on the key: only the keys at each position are the answer's. Otherwise the rows
  // are compared as bags, and an ordered answer's keys position by position too.
  if (plan.order === null || !sliced) {
    const sa = [...a].sort();
    const sb = [...b].sort();
    if (sa.some((x, i) => x !== sb[i])) return 'rows';
  }
  if (plan.order !== null) {
    const keys = plan.order.keys.map(k => k.variable).filter((v): v is string => v !== null && vars.includes(v));
    const keyOf = (row: Readonly<Record<string, unknown>>): string => JSON.stringify(keys.map(k => row[k] ?? null));
    const ka = (ours.rows ?? []).map(keyOf);
    const kb = (theirs.rows ?? []).map(keyOf);
    if (ka.some((x, i) => x !== kb[i])) return 'order';
  }
  return null;
}

const shadowSaid = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/**
 * Shadow mode's comparison of the snapshot's answer `ours` with the existing engine's `theirs`: counted and logged as a difference only when
 * the index still stands at the build and counter the snapshot was used at (asked again now: a write between the two runs is no
 * difference). Answers whether a difference was counted.
 */
export async function shadowCompared(r: StarReady, ours: ComparedAnswer, theirs: ComparedAnswer, deadline: number): Promise<boolean> {
  const differs = answersDiffer(r.plan, ours, theirs);
  if (differs === null) return false;
  const after = await indexVerdict(r.member.space, r.member.meta, deadline);
  if (after.read !== 'index' || after.buildId !== r.stamp.buildId || after.writes !== r.stamp.writes) return false;
  sparqlShadowDifferences.inc();
  shadowSaid(r.member.space, () => log.warn(`SPARQL shadow: the in-memory answer of a query over space '${peerText(r.member.space)}' differed from `
    + `the engine's (${differs}); the engine's was answered`));
  return true;
}
