/**
 * ONE runner for "do per-space work with a failure or a hang contained" (`Q-274`, bundle-53 G8).
 *
 * ## The question it answers, and the only one
 *
 * Every loop over the spaces outside a request — the TTL sweep, the legacy spill sweep, the claim walks, the scanners, the
 * reindex tick — had its own answer to "what if one space fails?" (a `catch { continue; }`, no catch at all, a per-unit catch that
 * logged on every pass) and none to "what if one operation HANGS?". A space whose operation never returned held the walk, and
 * with it the next tick, for as long as the driver waited. This is that answer, once:
 *
 *  - **isolation.** A space's failure is reported and the walk goes on. Returned, not swallowed: the caller whose correctness
 *    depends on WHICH spaces failed has them (`failed`, with the reason, which `links-convert-on-boot` summarises).
 *  - **the bound.** Each callback runs inside `withinHousekeepingBound` (`db/write-bound.ts`), so every database operation it
 *    issues — the deleters' internal ones included, by `AsyncLocalStorage` inheritance — ends at a figure of its own. A caller
 *    cannot forget it: it is inside the runner. `opMs` is a claim's shorter figure.
 *  - **one verdict.** A failure is asked `walkVerdict` (`util/space-failure.ts`) and nothing else. This file never asks whether a
 *    failure is a timeout or the store's condition itself; a test holds that, because two askers is how a hung space was once read
 *    as a dead store.
 *  - **the store is down.** The walk stops, reports ONE line for the step, and returns `storeDown: true`: a walk that carried on
 *    would pay one bound per space.
 *  - **the store only looks up.** K = 3 consecutive timeouts on distinct spaces, counted per TICK, end the walk (`stalled: true`)
 *    for the store that answers a ping and still stalls every operation. The count is a {@link WalkBudget} that every walk a tick
 *    starts shares through {@link withWalkBudget} (an `AsyncLocalStorage`, so no caller can forget to pass it); a walk outside a tick
 *    makes its own. Five walks of two timeouts must not each look healthy.
 *  - **quarantine.** A space that timed out is not asked again for a while — 60 s doubling to 300 s, reset by its first success,
 *    built on `util/endpoint-cooldown.ts` — by ANY walk, a full scan included: without it, every claim of every space waits one bound
 *    for the one hung space. A space whose position clock alone was not read in time (`clock-timeout`) is `skipped` and not put aside: its
 *    other work does not need the clock. It counts towards K all the same, or a store that answers no reads would cost one wait per space
 *    in every tick. It is waited for once ({@link waitingOnceForAClock}): until its clock has been read, later work that needs a clock of it is
 *    refused at once and counts for nothing, so K such spaces end one tick and not every one. That is for what the callback awaits: work it only
 *    starts says so (`util/one-clock-wait.ts`, "Which of the two a caller inside a walk is") and waits for the clock. Quarantine begins on the FIRST timeout, before the walk's next slot enters. A write to the space
 *    (`markSpaceMayHaveWork`) lifts it for ONE probe ({@link liftQuarantine}), and the probe is single-flight per space. A
 *    quarantined space is neither a success nor a timeout to the tick, and a claim walk neither notes it empty nor claimed.
 *  - **a space whose rename is not over is left out** (`spaceIsMovingAway`, Q-1152): a part of its collections stands under the new id, so a job
 *    would take the records it does not find for deleted ones and use up their embed jobs or delete their review findings. It is `skipped`,
 *    as a quarantined one, so no caller counts it as answered, and the next walk after the rename finds the space under its new id. The few walks
 *    that must reach it say `whileRenamed`: they create or end what the rename waits for, and ask about the rename themselves.
 *
 * ## `eachUnit`: the units inside a space
 *
 * A sub-unit (a collection, an index, a half-step) is isolated INSIDE a space's callback by {@link eachUnit}: an ordinary unit
 * failure is reported and the loop goes on; every other verdict is RETHROWN to the enclosing walk, because the next unit would only pay
 * another bound against the same hung space, or meet the same positions that are not there. A unit failure makes the space `failed` (the caller is told) but
 * not a success (the throttle on its line is kept).
 *
 * ## The claim walk
 *
 * `claimAcross` (`util/work-signal.ts`) is {@link walkSpaces} with `stopAfterFirst` and `opMs: CLAIM_OP_MS`: the outcome of each
 * space is `ok` (with the callback's value: a job, or nothing), `failed` or `skipped`, which is exactly what its `noteEmpty` /
 * `noteClaimed` decision needs. A claim that the bound ended cannot land (a plain write is ended by the SERVER first); what remains
 * is a reply lost on the network, which burns an attempt that the stall reset returns.
 *
 * ## `eachNetwork`: the same promise for work on the CONFIG
 *
 * A per-network job (the vote-round expiry) touches no database: it reads the config, changes it and saves it, in one synchronous
 * step so a reload cannot land between the read and the save. {@link eachNetwork} gives it the half of this file that still
 * applies — isolation (a unit that throws is reported and the walk goes on) and one failure line per label per window — and none
 * of the half that does not: no bound, no quarantine, no store question, because there is no database operation for them to end,
 * and an `await` would open the window a reload lands in.
 *
 * ## What it does not do
 *
 * It does not choose the spaces: the caller passes `concreteSpaces()` or `concreteSpaceIds()`. It does not bound what is not a
 * database operation (a model call, a directory walk), and it does not cover work that has a budget of its own: index builds, the bulk
 * link conversion and the scrape-time collectors. Request routes and the sync engine are not walks of this kind. Space
 * initialisation is: boot (`initAllSpaces`) and a reload (`initAddedSpaces`) both run each space as its own step
 * (`initOwedSpaces`), because a boot that could not initialise one space went on serving anyway, with the rest half initialised.
 *
 * ## What it promises, and no more
 *
 * An error or a hang in one space does not stop the others. Two things do stop a walk, each reported as such: the store is not answering
 * (`storeDown`), and the store is stalled (`stalled`, K spaces in a row timing out in one tick). A space that timed out is passed over
 * until its quarantine ends or a write for it lifts it.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { housekeepingLimit, withinHousekeepingBound } from '../db/write-bound.js';
import { storeAnswers as defaultStoreAnswers } from '../db/store-answers.js';
import { endpointCooldown, type EndpointCooldown } from './endpoint-cooldown.js';
import { signalHousekeeping } from './housekeeping-signals.js';
import { spaceIsMovingAway } from '../spaces/space-lookup.js';
import { log, peerText } from './log.js';
import { mapLimit } from './map-limit.js';
import { waitingOnceForAClock } from './one-clock-wait.js';
import { SKIP_WARNING_WINDOW_MS } from './single-flight.js';
import { warnOnce } from './warn-once.js';
import {
  defaultSpaceFailureReporter, failureReason, walkVerdict, type BoundNote, type SpaceFailureReporter,
} from './space-failure.js';

/** How many spaces in a row, on distinct spaces, may time out before the store is taken to be stalled. Per tick. */
export const STALLED_AFTER_TIMEOUTS = 3;
/** The first quarantine of a space that timed out, ms. */
export const QUARANTINE_BASE_MS = 60_000;
/** The longest a quarantine grows to, ms. */
export const QUARANTINE_MAX_MS = 300_000;

/** A space as a walk is handed it: its id, or the config record (`concreteSpaces()`). */
export type SpaceRef = string | { readonly id: string };
const idOf = (space: SpaceRef): string => (typeof space === 'string' ? space : space.id);

/** The `when` of a walk that runs at the start of the server and not again. */
const NOT_REPEATED = 'next boot';

/** What a callback is handed beside the space. `step` may be set to a sub-step, which is what a failure is then reported under. */
export interface WalkContext {
  readonly spaceId: string;
  step: string;
}

class Context implements WalkContext {
  /** Every value `step` has held: a success forgets what a failure under each of them said. */
  readonly visited = new Set<string>();
  private current: string;
  constructor(readonly spaceId: string, step: string) { this.current = step; this.visited.add(step); }
  get step(): string { return this.current; }
  set step(value: string) { this.current = value; this.visited.add(value); }
}

/** One failure, with the step and unit it happened in, and the reason a summary can quote. */
export interface FailedUnit { spaceId: string; step: string; reason: string; unit?: string }
export type WalkStatus = 'ok' | 'failed' | 'skipped';
export interface WalkOutcome<R> { spaceId: string; status: WalkStatus; value?: R }

export interface WalkResult<R> {
  /** Every failure: a space's own, and each unit that failed inside one. */
  failed: FailedUnit[];
  /** One entry per space the walk reached, in the order given: `skipped` for one in quarantine or being renamed. A space after a stop has none. */
  outcomes: WalkOutcome<R>[];
  /** The ids of the spaces that were passed over: in quarantine, or being renamed. */
  skipped: string[];
  /** The walk stopped because the store is not answering. */
  storeDown?: true;
  /** The walk stopped because K spaces timed out in a row. */
  stalled?: true;
}

export interface WalkOptions<R> {
  /** How many spaces run at once. Default 1. */
  limit?: number;
  /**
   * When a failed space is tried again, in the words of the line: `next cycle` (default), `next tick`. {@link NOT_REPEATED} says that nothing repeats
   * the walk while the server runs, so its steps wait for a position clock in full (`util/one-clock-wait.ts`).
   */
  when?: string;
  /** The per-operation bound of each callback. Default `housekeepingOpMs()`; a claim passes `CLAIM_OP_MS`. */
  opMs?: number;
  /** Stop after the first space whose value this accepts: a claim walk stops at the first job. Not asked of a failed space. */
  stopAfterFirst?: (value: R, spaceId: string) => boolean;
  /** The tick's budget. Default the ambient one ({@link withWalkBudget}), else a budget of this walk's own. */
  budget?: WalkBudget;
  /** Reach a space whose rename is not over too: for a walk whose callback knows what to do with one. */
  whileRenamed?: true;
}

/**
 * What the walks of ONE tick share: the run of consecutive timeouts on distinct spaces, and whether the store is already known
 * to be down. A space timing out three times is one space; a success (or an ordinary failure: the store answered) clears the run.
 */
export class WalkBudget {
  private readonly timedOut = new Set<string>();
  private trip = false;
  private down: { err: unknown } | undefined;
  constructor(readonly max: number = STALLED_AFTER_TIMEOUTS) {}

  /** A space timed out. True exactly once: when this one is the K-th distinct space in the run. */
  noteTimeout(spaceId: string): boolean {
    if (this.trip) return false;
    this.timedOut.add(spaceId);
    if (this.timedOut.size < this.max) return false;
    this.trip = true;
    return true;
  }

  /** A space answered: the run is broken. */
  noteSuccess(): void { if (!this.trip) this.timedOut.clear(); }

  /** The store was found not to answer: later walks in the tick stop at once instead of paying a bound to learn it again. */
  noteStoreDown(err: unknown): void { this.down ??= { err }; }

  get tripped(): boolean { return this.trip; }
  get storeDown(): { err: unknown } | undefined { return this.down; }
}

const budgets = new AsyncLocalStorage<WalkBudget>();

/**
 * Run `fn` — one tick of a repeating job — with a {@link WalkBudget} that every walk it starts shares. Ambient, so a walk three
 * calls down is counted without anyone passing it.
 */
export function withWalkBudget<T>(fn: () => Promise<T>, budget: WalkBudget = new WalkBudget()): Promise<T> {
  return budgets.run(budget, fn);
}

/** What `eachUnit` needs to know about the walk it is inside. */
interface Frame {
  readonly ctx: Context;
  readonly spaceId: string;
  readonly when: string;
  readonly storeAnswers: () => Promise<boolean>;
  readonly reporter: SpaceFailureReporter;
  readonly unitFailures: FailedUnit[];
}
const frames = new AsyncLocalStorage<Frame>();

type UnitLabel<U> = (unit: U, index: number) => string;
const unitLabel = <U>(unit: U, index: number): string => {
  if (typeof unit === 'string') return unit;
  const named = unit as { name?: unknown; id?: unknown } | null;
  if (typeof named?.name === 'string') return named.name;
  if (typeof named?.id === 'string') return named.id;
  return `unit ${index}`;
};

/**
 * Run `fn` over the sub-units of the space being walked (collections, indexes, half-steps), isolating an ordinary failure per
 * unit: it is reported under the walk's step with the unit named, and the loop goes on. Every other verdict is RETHROWN, unreported,
 * to the enclosing walk, which reports it once for the space and ends the callback (the next unit would pay another bound against the
 * same hung space).
 *
 * THROWS when called outside a walk's callback: it reports against the space being walked, and with no space there is nothing to
 * report against.
 */
export async function eachUnit<U>(
  units: readonly U[], fn: (unit: U, index: number) => Promise<unknown>, label: UnitLabel<U> = unitLabel,
): Promise<{ failed: { unit: string; reason: string }[] }> {
  const frame = frames.getStore();
  if (!frame) throw new Error('eachUnit must be called inside an eachSpace / walkSpaces callback: it reports against the space being walked');
  const failed: { unit: string; reason: string }[] = [];
  for (const [index, unit] of units.entries()) {
    try {
      await fn(unit, index);
    } catch (err) {
      const verdict = await walkVerdict(err, { storeAnswers: frame.storeAnswers });
      if (verdict !== 'space-failure') throw err;
      const name = label(unit, index);
      frame.reporter.spaceFailure(frame.ctx.step, frame.spaceId, err, { unit: name, when: frame.when });
      const reason = failureReason('space-failure', err);
      failed.push({ unit: name, reason });
      frame.unitFailures.push({ spaceId: frame.spaceId, step: frame.ctx.step, unit: name, reason });
    }
  }
  return { failed };
}

/**
 * {@link eachUnit} for code a walk reaches in production and a caller can also reach on its own — the units of one space, isolated
 * and reported the same way whichever it is. Inside a walk of THIS space it is `eachUnit` (the walk's step, reporter and failures);
 * outside one it runs the units in a frame of its own, under `step`, reporting through the process-wide reporter.
 *
 * It exists so that a step which must keep working when called directly (the file-tombstone settle, run by the TTL sweep's walk and by
 * a request-free caller alike) does not fall back to a bare `catch` for want of a walk above it: `eachUnit` itself still throws
 * outside a walk, because a forgotten walk is a defect everywhere else.
 */
export async function eachUnitOfSpace<U>(
  spaceId: string, step: string, units: readonly U[], fn: (unit: U, index: number) => Promise<unknown>, label: UnitLabel<U> = unitLabel,
): Promise<{ failed: { unit: string; reason: string }[] }> {
  if (frames.getStore()?.spaceId === spaceId) return eachUnit(units, fn, label);
  const frame: Frame = {
    ctx: new Context(spaceId, step), spaceId, when: 'next cycle', storeAnswers: defaultStoreAnswers, reporter: defaultSpaceFailureReporter, unitFailures: [],
  };
  return frames.run(frame, () => eachUnit(units, fn, label));
}

export interface WalkDeps {
  /** The clock, for a test. */
  now?: () => number;
  /** "Does the store answer?": the real ping by default; a test says what it likes. */
  storeAnswers?: () => Promise<boolean>;
  /** Where lines and counters go. Default the process-wide reporter. */
  reporter?: SpaceFailureReporter;
}

interface Quarantine { cooldown: EndpointCooldown; lifted: boolean; probing: boolean }

export interface HousekeepingWalk {
  walkSpaces<S extends SpaceRef, R>(
    step: string, spaces: readonly S[], fn: (space: S, ctx: WalkContext) => Promise<R>, opts?: WalkOptions<R>,
  ): Promise<WalkResult<R>>;
  eachSpace<S extends SpaceRef>(
    step: string, spaces: readonly S[], fn: (space: S, ctx: WalkContext) => Promise<unknown>, opts?: Omit<WalkOptions<void>, 'stopAfterFirst'>,
  ): Promise<WalkResult<void>>;
  eachUnit: typeof eachUnit;
  /** A write marked the space: let ONE probe through its quarantine now. A space not in quarantine is left alone. */
  liftQuarantine(spaceId: string): void;
  /** The spaces in quarantine right now. */
  quarantinedSpaces(): string[];
}

/**
 * A walk runner with a quarantine map, clock, store question and reporter of its own. The process has ONE (the module's exports),
 * so every walk shares its quarantine; a test makes its own so nothing is shared between cases.
 */
export function createHousekeepingWalk(
  { now = Date.now, storeAnswers = defaultStoreAnswers, reporter = defaultSpaceFailureReporter }: WalkDeps = {},
): HousekeepingWalk {
  const quarantine = new Map<string, Quarantine>();

  const quarantinedSpaces = (): string[] =>
    [...quarantine].filter(([, q]) => q.cooldown.coolingDown(now())).map(([id]) => id);
  const gauge = (): void => signalHousekeeping({ type: 'quarantined-spaces', count: quarantinedSpaces().length });

  /** May this space be run now? A quarantined one may not, except for the one probe once its window is over or a write lifted it. */
  const admit = (spaceId: string): boolean => {
    const q = quarantine.get(spaceId);
    if (!q) return true;
    if (q.probing) return false;
    if (q.cooldown.coolingDown(now()) && !q.lifted) return false;
    q.lifted = false;
    q.probing = true;
    return true;
  };

  /** The space timed out: begin (or double) its quarantine. Returns its length in seconds. */
  const startQuarantine = (spaceId: string): number => {
    let q = quarantine.get(spaceId);
    if (!q) {
      q = { cooldown: endpointCooldown(`Housekeeping quarantine (space '${peerText(spaceId)}')`, { baseMs: QUARANTINE_BASE_MS, maxMs: QUARANTINE_MAX_MS }), lifted: false, probing: false };
      quarantine.set(spaceId, q);
    }
    q.lifted = false;
    q.probing = false;
    const at = now();
    q.cooldown.failed(at);
    gauge();
    return Math.round(((q.cooldown.until() ?? at) - at) / 1000);
  };

  /**
   * A probe of a quarantined space ended without saying whether the space is hung (the store was down, or the space owes its
   * positions): the quarantine stands, and the next probe is allowed once its window ends or a write lifts it.
   *
   * What it prevents: a space refused for ever. `admit` lets one probe through and marks it; a branch that returns without
   * ending the probe leaves the mark, and `admit` refuses a marked space on every walk, claims included (Q-729).
   */
  const endProbe = (spaceId: string): void => {
    const held = quarantine.get(spaceId);
    if (held) held.probing = false;
  };

  /** The space answered: it is not hung. */
  const endQuarantine = (spaceId: string): void => {
    const q = quarantine.get(spaceId);
    if (!q) return;
    q.cooldown.succeeded();
    quarantine.delete(spaceId);
    gauge();
  };

  async function walkSpaces<S extends SpaceRef, R>(
    step: string, spaces: readonly S[], fn: (space: S, ctx: WalkContext) => Promise<R>, opts: WalkOptions<R> = {},
  ): Promise<WalkResult<R>> {
    const { limit = 1, when = 'next cycle', opMs, stopAfterFirst, whileRenamed } = opts;
    const budget = opts.budget ?? budgets.getStore() ?? new WalkBudget();
    const failed: FailedUnit[] = [];
    const slots: (WalkOutcome<R> | undefined)[] = new Array(spaces.length);
    const result: WalkResult<R> = { failed, outcomes: [], skipped: [] };

    const finish = (): WalkResult<R> => {
      result.outcomes = slots.filter((o): o is WalkOutcome<R> => o !== undefined);
      result.skipped = result.outcomes.filter(o => o.status === 'skipped').map(o => o.spaceId);
      return result;
    };

    // A tick that already knows must not spend a bound to learn it again.
    if (budget.storeDown) { reporter.storeDown(step, budget.storeDown.err); result.storeDown = true; return finish(); }
    if (budget.tripped) { reporter.storeStalled(step, budget.max); result.stalled = true; return finish(); }

    const bound: BoundNote = opMs === undefined ? housekeepingLimit() : { ms: opMs };
    let stopped = false;

    await mapLimit(spaces, limit, async (space, index) => {
      if (stopped) return;
      const spaceId = idOf(space);
      // Asked before `admit`, whose one probe of a quarantined space must not be spent on a space that is then left out.
      if ((!whileRenamed && spaceIsMovingAway(spaceId)) || !admit(spaceId)) { slots[index] = { spaceId, status: 'skipped' }; return; }

      const ctx = new Context(spaceId, step);
      const frame: Frame = { ctx, spaceId, when, storeAnswers, reporter, unitFailures: [] };
      let value: R | undefined;
      let thrown: { err: unknown } | undefined;
      try {
        const work = (): Promise<R> => withinHousekeepingBound(() => fn(space, ctx), opMs === undefined ? undefined : { opMs });
        value = await frames.run(frame, () => (when === NOT_REPEATED ? work() : waitingOnceForAClock(work)));
      } catch (err) {
        thrown = { err };
      }
      failed.push(...frame.unitFailures);

      if (!thrown) {
        // The space answered. A unit that failed inside it is the caller's to know, and keeps its throttle (not a recovery).
        endQuarantine(spaceId);
        budget.noteSuccess();
        if (frame.unitFailures.length > 0) { slots[index] = { spaceId, status: 'failed', value }; return; }
        for (const visited of ctx.visited) reporter.recovered(visited, spaceId);
        slots[index] = { spaceId, status: 'ok', value };
        if (stopAfterFirst?.(value as R, spaceId)) stopped = true;
        return;
      }

      const { err } = thrown;
      slots[index] = { spaceId, status: 'failed' };
      const verdict = await walkVerdict(err, { storeAnswers });
      /** A timeout of this space is one of the run that ends the walk. */
      const countTimeout = (): void => {
        if (!budget.noteTimeout(spaceId)) return;
        reporter.storeStalled(step, budget.max);
        result.stalled = true;
        stopped = true;
      };
      if (verdict === 'space-not-ready' || verdict === 'clock-timeout') {
        // Skipped this tick and said once per window: the space has no positions to work with. No quarantine is begun and a standing one is not
        // ended; its probe is over all the same. One that OWES its positions (`PositionsBuilding`), or was refused without a wait, counts for
        // nothing; one whose clock was not read in time cost a wait, so it counts as a timeout does.
        endProbe(spaceId);
        slots[index] = { spaceId, status: 'skipped' };
        reporter.spaceFailure(ctx.step, spaceId, err, { kind: verdict, when });
        if (verdict === 'clock-timeout') countTimeout();
        return;
      }
      if (verdict === 'store-down') {
        endProbe(spaceId);
        failed.push({ spaceId, step: ctx.step, reason: failureReason(verdict, err) });
        reporter.storeDown(step, err);
        budget.noteStoreDown(err);
        result.storeDown = true;
        stopped = true;
        return;
      }
      failed.push({ spaceId, step: ctx.step, reason: failureReason(verdict, err, bound) });
      if (verdict === 'space-timeout') {
        const quarantineSec = startQuarantine(spaceId);
        reporter.spaceFailure(ctx.step, spaceId, err, { kind: verdict, when, quarantineSec, bound });
        countTimeout();
        return;
      }
      endQuarantine(spaceId);
      budget.noteSuccess();
      reporter.spaceFailure(ctx.step, spaceId, err, { kind: verdict, when });
    });

    return finish();
  }

  return {
    walkSpaces,
    eachSpace: (step, spaces, fn, opts) => walkSpaces(step, spaces, async (space, ctx) => { await fn(space, ctx); }, opts),
    eachUnit,
    liftQuarantine(spaceId) {
      const q = quarantine.get(spaceId);
      if (q) q.lifted = true;
    },
    quarantinedSpaces,
  };
}

const shared = createHousekeepingWalk();

/** {@link HousekeepingWalk.walkSpaces} on the process-wide runner. */
export const walkSpaces: HousekeepingWalk['walkSpaces'] = shared.walkSpaces;
/** {@link HousekeepingWalk.eachSpace} on the process-wide runner. */
export const eachSpace: HousekeepingWalk['eachSpace'] = shared.eachSpace;
/** {@link HousekeepingWalk.liftQuarantine} on the process-wide runner: `markSpaceMayHaveWork` calls it. */
export const liftQuarantine: HousekeepingWalk['liftQuarantine'] = shared.liftQuarantine;
/** {@link HousekeepingWalk.quarantinedSpaces} on the process-wide runner. */
export const quarantinedSpaces: HousekeepingWalk['quarantinedSpaces'] = shared.quarantinedSpaces;

/** One line per label per window, however many units fail under it: the failures are counted by the caller, the line is the explanation. */
const unitFailureSaid = warnOnce<string>({ max: 200, every: SKIP_WARNING_WINDOW_MS });

/** A unit as its failure line names it: the text itself, or a record's `label`, `name`, `id` or `roundId`. */
function configUnitName(unit: unknown, index: number): string {
  if (typeof unit === 'string') return unit;
  const named = unit as { label?: unknown; name?: unknown; id?: unknown; roundId?: unknown } | null;
  for (const v of [named?.label, named?.name, named?.id, named?.roundId]) if (typeof v === 'string' && v) return v;
  return `unit ${index}`;
}

/**
 * Run `fn` over each of `units` — networks, or the rounds inside one — with a failure contained, SYNCHRONOUSLY: it has returned
 * when `eachNetwork` does, so a caller reads the config and saves it with no `await` between (see the section above).
 *
 * What a hand-written `for` with a `try` drops, and this does not let a caller drop: the `try` PER UNIT (one poison unit never stops
 * the rest), the failure line (said once per `label` per window, naming the unit and the reason, through `peerText` because both are
 * written by peers), and the answer — the failures are RETURNED, so the caller that counts them has them and a failed unit is never
 * mistaken for a quiet one. `label` is the head of the line and the key of the throttle: put what must be said separately in it
 * (the network, when the units are its rounds).
 */
export function eachNetwork<U>(
  label: string, units: readonly U[], fn: (unit: U, index: number) => void,
): { failed: { unit: string; reason: string }[] } {
  const failed: { unit: string; reason: string }[] = [];
  for (const [index, unit] of units.entries()) {
    try {
      fn(unit, index);
    } catch (err) {
      const name = configUnitName(unit, index);
      const reason = peerText(err);
      failed.push({ unit: name, reason });
      unitFailureSaid(label, () => log.error(`${peerText(label)} failed for ${peerText(name)}: ${reason}; the other units were done, and it is tried again next tick`));
    }
  }
  return { failed };
}
