/**
 * The focus plane's lines routed in steps off the page's thread (Q-1114): `routeInSteps` runs the stepped router in a module Web Worker
 * (`route.worker.ts`) through the shared worker host (`worker-stream.ts`) and hands each step to `onStep` as it arrives, so the page draws the
 * first lines at once and stays responsive while the next step is computed. Where no worker can start (no `Worker`, a browser that refuses one,
 * a script that fails to load, a worker gone silent), the same steps run on the page's thread, one step per slice, a turn of the page between two.
 *
 * Cancellation: the caller aborts the previous pick's signal, and a newer call ends the older one on its own channel besides (one channel unless a
 * call names its own). Its worker is terminated at once and a step it had already posted reaches no one, so a superseded pick never draws on the
 * new pick's plane; the promise rejects with the signal's reason.
 *
 * A worker that dies or goes silent mid-run hands over to the page's thread, which goes on from the step after the worker's last, with the router's
 * own indices (the router is seeded, so the same steps come in the same order): the scene never falls back to the first draft. A route worker
 * that never answered is not made again for the page's life; each later pick goes straight to the page's thread.
 *
 * Warm start: one spare worker is kept started ahead (made on the first call, replaced as soon as a call takes it), so a pick does not pay a
 * module worker's start-up inside its first step. The spare is ended after {@link ROUTE_SPARE_IDLE_MS} untaken, or by {@link endSpareRouteWorker}.
 * A spare that failed to load makes the call that takes it fall back to the page's thread.
 *
 * ## What it prevents
 *
 * A slow step of an old pick drawn on the new pick's plane; a page that competes with seconds of routing for its frames; a browser without
 * workers that gets no lines, or a frozen page instead.
 */
import type { FocusPlan } from './focus-plane';
import { pairsOfPlane, type RoutedPlane } from './focus-plane-routes';
import { startRouteRequest, type RouteMessage, type RouteRequest } from './route-request';
import { runInWorker, runSliced, WorkerStartError } from './worker-stream';

/** A step of the routing: the plane as routed so far, its index (growing), and whether it is the last, the plane `routeFocusPlane` gives. */
export type OnRouteStep = (plane: RoutedPlane, index: number, last: boolean) => void;

/**
 * What a call may name beside its plane: the router's step bound, its channel, and `onProgress`, called with the router's index for each step that
 * went on with the state before (nothing new to draw), so a view can show progress between its states; and, while the router sets up its first
 * state, with {@link setupPlace} of its set-up's share, between -1 and 0, growing, never after a step was handed over.
 */
export interface RouteOptions {
  stepCalls?: number; channel?: string; onProgress?: (index: number) => void;
  /** A new state is drawn at most this often, ms ({@link STATE_EVERY_MS} unless given; 0 draws every state the search accepts). */
  stateEveryMs?: number;
}

/**
 * The place `onProgress` is given for the router's set-up progress (a `progress` message, `share` of the set-up done): between -1 and 0, so it
 * comes before the first step's index 0 and a view's progress (route-motion.ts `routeProgressOf`) grows through the set-up and on into the steps.
 */
export const setupPlace = (share: number): number => share - 1;

/** A new state is drawn at most this often, ms: drawing one is the costliest work of a step, and a page can use a few states a second. */
export const STATE_EVERY_MS = 250;

/** How long the spare worker waits untaken before it is ended: a minute without a pick frees its thread. */
export const ROUTE_SPARE_IDLE_MS = 60_000;

const LABEL = 'route worker';

interface Spare { readonly worker: Worker; failed: boolean; readonly idle: ReturnType<typeof setTimeout> }
let spare: Spare | undefined;

const makeWorker = (): Worker => new Worker(new URL('./route.worker', import.meta.url), { type: 'module' });

/** Ends the spare worker now, if there is one (its idle limit does the same). */
export function endSpareRouteWorker(): void {
  const s = spare;
  spare = undefined;
  if (!s) return;
  clearTimeout(s.idle);
  s.worker.onerror = null;
  s.worker.terminate();
}

/** Starts a spare worker if none is waiting; where none can be made, there is no spare and the next call makes its own (or falls back). */
function startSpare(): void {
  if (spare || typeof Worker === 'undefined' || knownUnloadable()) return;
  let worker: Worker;
  try { worker = makeWorker(); } catch { return; }
  const s: Spare = { worker, failed: false, idle: setTimeout(endSpareRouteWorker, ROUTE_SPARE_IDLE_MS) };
  // a load failure before the spare is taken is handled here, and makes the call that takes it fall back
  worker.onerror = (event) => { event.preventDefault(); s.failed = true; };
  spare = s;
}

/** The spare if one is waiting, else a new worker; a spare that failed to load is a start error. */
function takeWorker(): Worker {
  const s = spare;
  spare = undefined;
  if (!s) return makeWorker();
  clearTimeout(s.idle);
  s.worker.onerror = null;
  if (s.failed) {
    s.worker.terminate();
    throw new WorkerStartError(`${LABEL} failed to load or start: the browser gave no reason (its script did not load)`);
  }
  return s.worker;
}

/** The channel of a call that names none. */
const DEFAULT_CHANNEL = '';
/** The call now running on each channel: a newer call on a channel ends it. */
const running = new Map<string, AbortController>();

/** The `Worker` constructor the page has now, or none. */
const workerConstructor = (): unknown => (typeof Worker === 'undefined' ? undefined : Worker);
/**
 * The `Worker` constructor a route worker could not start or load with, before it had said a word, kept for the page's life: a script that does not
 * load does not load the next time either, and each pick would otherwise make a worker that fails again. Keyed by the constructor, so a page that
 * gets a different `Worker` tries again.
 */
let unloadable: { readonly ctor: unknown } | undefined;
const knownUnloadable = (): boolean => unloadable !== undefined && unloadable.ctor === workerConstructor();

/**
 * Routes the lines of `plan`'s plane for `pairs` in steps: each step to `onStep` in order, the last with `last` true, and the final plane as the
 * promise's value (`routeFocusPlane`'s). `options.stepCalls` is the router's step bound. Rejects with `signal`'s reason once it aborts, after which
 * `onStep` is not called again.
 *
 * A call also ends the call before it on the same channel, whether or not the caller aborted it: the older call rejects and its `onStep` is not
 * called again, so two calls that forget to abort do not both draw on one plane. `options.channel` names the channel (one for all calls by default);
 * callers that draw on separate planes give each its own key and run side by side.
 */
export async function routeInSteps(plan: Pick<FocusPlan, 'plane'>, pairs: readonly (readonly [string, string])[], onStep: OnRouteStep, signal?: AbortSignal, options: RouteOptions = {}): Promise<RoutedPlane> {
  const channel = options.channel ?? DEFAULT_CHANNEL, own = new AbortController();
  running.get(channel)?.abort(new DOMException('a newer routing request replaced this one', 'AbortError'));
  running.set(channel, own);
  const forward = (): void => own.abort(signal?.reason);
  if (signal?.aborted) forward();
  else signal?.addEventListener('abort', forward, { once: true });
  try {
    return await routeSteps(plan, pairs, onStep, own.signal, options);
  } finally {
    signal?.removeEventListener('abort', forward);
    if (running.get(channel) === own) running.delete(channel);
  }
}

async function routeSteps(plan: Pick<FocusPlan, 'plane'>, pairs: readonly (readonly [string, string])[], onStep: OnRouteStep, signal: AbortSignal, options: RouteOptions): Promise<RoutedPlane> {
  const { stepCalls, onProgress } = options;
  // only the plane's own pairs cross to the worker: the router reads no others, and a 120-type scene holds hundreds
  const request: RouteRequest = { plan: { plane: { selected: plan.plane.selected, boxes: plan.plane.boxes } }, pairs: pairsOfPlane(plan.plane, pairs), ...(stepCalls === undefined ? {} : { stepCalls }), stateEveryMs: options.stateEveryMs ?? STATE_EVERY_MS };
  let lastPlane: RoutedPlane | undefined, nextIndex = 0, heard = false, setupGiven = -1;
  /** Hands a step or the end to onStep with the router's own index; a step with no new state goes to onProgress. */
  const deliver = (m: RouteMessage): RoutedPlane | undefined => {
    if (m.kind === 'failed' || signal.aborted) return undefined;
    // the set-up's progress, before the first state: a place between -1 and 0 (setupPlace), never one behind a step already handed over
    if (m.kind === 'progress') {
      const place = setupPlace(m.share);
      if (nextIndex === 0 && !lastPlane && place > setupGiven) { setupGiven = place; onProgress?.(place); }
      return lastPlane;
    }
    nextIndex = m.index + 1;
    if (m.kind === 'step' && m.plane === undefined && lastPlane) { onProgress?.(m.index); return lastPlane; }
    const plane = m.plane ?? lastPlane;
    if (!plane) throw new Error(`${LABEL}: done without a plane and no step before it`);
    lastPlane = plane;
    onStep(plane, m.index, m.kind === 'done');
    return plane;
  };
  if (knownUnloadable()) endSpareRouteWorker();
  else {
    try {
      return await runInWorker<RouteMessage, RoutedPlane>({
        label: LABEL,
        create: () => { try { return takeWorker(); } finally { startSpare(); } },
        request,
        signal,
        onStream: (m) => { heard = true; deliver(m); },
        onDone: (m) => { const plane = deliver(m); if (!plane) throw signal.reason; return plane; },
      });
    } catch (e) {
      if (!(e instanceof WorkerStartError)) throw e;
      // a worker that never answered did not load or start: the next pick goes straight to the page's thread. Said once, with the failure's own
      // message and nothing of the user's data, so a user whose worker never loads leaves something to diagnose
      if (!heard) {
        unloadable = { ctor: workerConstructor() };
        endSpareRouteWorker();
        console.warn(`${e.message}; the stepped router runs on the page's thread`);
      }
    }
  }
  // no worker could start, or one died mid-run: the same steps on this thread, one per slice. The router is seeded, so they come in the order the
  // worker's did: those it handed over already are skipped (still counted as the last plane), and the rest go on with their own indices.
  const handedOver = nextIndex;
  lastPlane = undefined;
  let final: RoutedPlane | undefined;
  const run = startRouteRequest(request, (m) => {
    if (m.kind === 'failed') throw new Error(m.message);
    if (m.kind === 'step' && m.index < handedOver) { lastPlane = m.plane ?? lastPlane; return; }
    // a set-up the worker had already got past: its progress lies behind what the view was handed
    if (m.kind === 'progress' && handedOver > 0) return;
    const plane = deliver(m);
    if (m.kind === 'done') final = plane;
  });
  await runSliced(() => run.advance(), signal);
  // an abort that came with the last slice: its reason, not a routing that "ended without a plane"
  if (signal.aborted) throw signal.reason;
  if (!final) throw new Error(`${LABEL}: the routing ended without a plane`);
  return final;
}
