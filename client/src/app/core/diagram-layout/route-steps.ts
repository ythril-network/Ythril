/**
 * The focus plane's lines routed in steps off the page's thread (Q-1114): `routeInSteps` runs the stepped router in a module Web Worker
 * (`route.worker.ts`) through the shared worker host (`worker-stream.ts`) and hands each step to `onStep` as it arrives, so the page draws the
 * first lines at once and stays responsive while the next step is computed. Where no worker can start (no `Worker`, a browser that refuses one,
 * a script that fails to load, a worker gone silent), the same steps run on the page's thread, one step per slice, a turn of the page between two.
 *
 * Cancellation: the caller aborts the previous pick's signal. Its worker is terminated at once and a step it had already posted reaches no one,
 * so a superseded pick never draws on the new pick's plane; the promise rejects with the signal's reason.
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
import type { RoutedPlane } from './focus-plane-routes';
import { startRouteRequest, type RouteMessage, type RouteRequest } from './route.worker';
import { runInWorker, runSliced, WorkerStartError } from './worker-stream';

/** A step of the routing: the plane as routed so far, its index (growing), and whether it is the last, the plane `routeFocusPlane` gives. */
export type OnRouteStep = (plane: RoutedPlane, index: number, last: boolean) => void;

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
  if (spare || typeof Worker === 'undefined') return;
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

/**
 * Routes the lines of `plan`'s plane for `pairs` in steps: each step to `onStep` in order, the last with `last` true, and the final plane as the
 * promise's value (`routeFocusPlane`'s). `options.stepCalls` is the router's step bound. Rejects with `signal`'s reason once it aborts, after which
 * `onStep` is not called again.
 */
export async function routeInSteps(plan: Pick<FocusPlan, 'plane'>, pairs: readonly (readonly [string, string])[], onStep: OnRouteStep, signal?: AbortSignal, options: { stepCalls?: number } = {}): Promise<RoutedPlane> {
  const request: RouteRequest = { plan: { plane: { selected: plan.plane.selected, boxes: plan.plane.boxes } }, pairs, ...(options.stepCalls === undefined ? {} : { stepCalls: options.stepCalls }) };
  let lastPlane: RoutedPlane | undefined, nextIndex = 0, offset = 0;
  /** Hands a step or the end to onStep; a fallback that takes over from a worker gone silent goes on counting from the worker's last index. */
  const deliver = (m: RouteMessage): RoutedPlane | undefined => {
    if (m.kind === 'failed' || signal?.aborted) return undefined;
    const plane = m.plane ?? lastPlane;
    if (!plane) throw new Error(`${LABEL}: done without a plane and no step before it`);
    lastPlane = plane;
    nextIndex = m.index + offset + 1;
    onStep(plane, m.index + offset, m.kind === 'done');
    return plane;
  };
  try {
    return await runInWorker<RouteMessage, RoutedPlane>({
      label: LABEL,
      create: () => { try { return takeWorker(); } finally { startSpare(); } },
      request,
      signal,
      onStream: (m) => { deliver(m); },
      onDone: (m) => { const plane = deliver(m); if (!plane) throw signal?.reason; return plane; },
    });
  } catch (e) {
    if (!(e instanceof WorkerStartError)) throw e;
  }
  // no worker could start: the same steps on this thread, one per slice
  lastPlane = undefined;
  offset = nextIndex;
  let final: RoutedPlane | undefined;
  const run = startRouteRequest(request, (m) => {
    if (m.kind === 'failed') throw new Error(m.message);
    const plane = deliver(m);
    if (m.kind === 'done') final = plane;
  });
  await runSliced(() => run.advance(), signal);
  if (!final) throw new Error(`${LABEL}: the routing ended without a plane`);
  return final;
}
