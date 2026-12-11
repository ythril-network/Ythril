/**
 * One in-flight job per key, with a coalesced rerun.
 *
 * Extracted verbatim in behaviour from `sync/engine.ts`, where it guarded sync cycles per network.
 * Concurrent sync cycles for the same network compete for bcrypt cache, MongoDB connections and peer
 * HTTP sockets, so a trigger arriving mid-cycle must not start a second one — but it must not be
 * dropped either, since the trigger exists because something changed.
 *
 * The contract, and each clause is load-bearing:
 *
 *   - While a job for `key` is in flight, another `run(key, …)` starts NOTHING. It joins the running
 *     job and resolves with its result.
 *   - A trigger that arrives mid-flight schedules exactly ONE follow-up job, however many triggers
 *     arrive. Ten triggers during one cycle produce one rerun, not ten.
 *   - The key is released in a `finally`, so a job that THROWS does not wedge that key forever. This
 *     is the failure with no symptom: the key would simply stop running again, every other key would
 *     be fine, and nothing would ever log.
 *
 * ── Why this is its own module ──────────────────────────────────────────────────────────────────
 *
 * Because it could not be tested where it lived. Both coalescing and rerun-once are invisible from
 * outside `runSyncForNetwork`: the function is `async`, so the in-flight promise it returns is never
 * referentially equal to the one it holds, and a sync cycle with no reachable members resolves in
 * microtasks — the queued rerun begins and ends before any caller's continuation runs. Neither
 * behaviour could be asserted without counting job invocations, and counting requires the job to be
 * injectable. That is the whole reason for this file: `run` takes the work as a parameter, so a test
 * can hand it a counter and a promise it controls.
 *
 * See `testing/standalone/coalescing-runner.test.js` for the two tests that were impossible before.
 */

import { isShuttingDown } from '../lifecycle.js';
import { holdInBackground, trackInBackground, type BackgroundKind } from '../util/background-work.js';
import { detachedFromWriteRequest } from '../util/write-request-scope.js';

/** Optional hooks, used by the sync engine for its debug logging. */
export interface CoalescingRunnerHooks {
  /**
   * The kind of background work this runner's flights are (`util/background-work.ts`): every flight it starts, its queued rerun included, is
   * held under this kind and the run's key, so a test and the shutdown wait for it. Without one the runner counts nothing but its rerun, which
   * nobody awaits and which runs as `coalesced-rerun` work of the instance.
   */
  kind?: BackgroundKind;
  /** A trigger arrived while a job was in flight and a rerun was queued. */
  onQueued?(key: string): void;
  /** A queued rerun is starting. */
  onRerun?(key: string): void;
  /**
   * `false`: a trigger mid-flight joins and queues NOTHING (bundle-268, Q-744 design r3 §5.2). For a read pass, whose joiners want the answer
   * of the flight they joined and have nothing for a rerun to pick up. The release in `finally` holds either way. Default `true`.
   */
  rerun?: boolean;
}

/**
 * What a trigger holds of the job it joined: the result to await, and the PROGRESS HOLDER the runner created for that run (Q-675).
 *
 * The holder is a plain object the job fills in as it goes (the sync cycle writes the members that have finished). A trigger that gives up
 * waiting (a timeout) reads it to say what the cycle had done, and it reads the holder of the run it JOINED: the runner makes a fresh one
 * for every run it starts, the queued rerun included, so a late reader never sees the work of a cycle that is not the one it joined.
 */
export interface CoalescingJoin<T, P extends object> {
  promise: Promise<T>;
  progress: P;
}

export interface CoalescingRunner<T, P extends object = object> {
  /**
   * Run `job` for `key`, unless one is already running — in which case join it and queue a single
   * follow-up.
   *
   * Resolves with the result of the job the caller JOINED, not of the rerun. A caller that needs the
   * later result must call again once this settles; that is the same contract the sync engine had.
   */
  run(key: string, job: (progress: P) => Promise<T>): Promise<T>;
  /**
   * {@link run}, and the progress holder of the run the caller started or joined. The job is handed that holder as its argument.
   */
  join(key: string, job: (progress: P) => Promise<T>): CoalescingJoin<T, P>;
  /** True while a job for `key` is in flight. Cheap and in-memory. */
  isRunning(key: string): boolean;
}

export function createCoalescingRunner<T, P extends object = object>(hooks: CoalescingRunnerHooks = {}): CoalescingRunner<T, P> {
  const running = new Map<string, CoalescingJoin<T, P>>();
  const rerunRequested = new Set<string>();

  /** `asRerun`: the runner's own queued rerun, which the module already holds as started work, so it is not counted a second time. */
  function join(key: string, job: (progress: P) => Promise<T>, asRerun = false): CoalescingJoin<T, P> {
    const inflight = running.get(key);
    if (inflight) {
      // Join the running job and ask for one more pass after it. `add` on a Set is what makes this
      // "one more", not "one more per trigger". A runner made with `rerun: false` only joins.
      if (hooks.rerun !== false) {
        rerunRequested.add(key);
        hooks.onQueued?.(key);
      }
      return inflight;
    }

    // A holder of this run's own: a rerun starts with nothing finished, and a reader of the run that ended keeps reading that run's.
    const progress = {} as P;
    let started: Promise<T>;
    // Outside the write request of the caller that started the pass: a pass is the runner's own work, not part of that request.
    try { started = detachedFromWriteRequest(() => job(progress)); } catch (err) { started = Promise.reject(err); }
    if (hooks.kind !== undefined && !asRerun) started = trackInBackground(hooks.kind, key, started);
    const promise = started.finally(() => {
      // Release FIRST, so the rerun below sees a free key rather than joining the job that is ending.
      running.delete(key);
      // No rerun once shutdown has begun: it would start work after the wait for work in flight has ended, against a store about to close
      // (bundle-39 D5). What it was asked for is picked up by the first cycle after the next start.
      if (rerunRequested.delete(key) && !isShuttingDown()) {
        hooks.onRerun?.(key);
        // Joined at once, so the key is taken before any caller of the ending flight resumes. Nobody awaits the rerun: it is started work,
        // whose failure is logged once, never an unhandled rejection.
        holdInBackground(hooks.kind ?? 'coalesced-rerun', hooks.kind !== undefined ? key : null, join(key, job, true).promise);
      }
    });
    const flight: CoalescingJoin<T, P> = { promise, progress };
    running.set(key, flight);
    return flight;
  }

  return { join, run: (key, job) => join(key, job).promise, isRunning: (key: string) => running.has(key) };
}
