/**
 * What the Data model specs give the scene and the phone view as their routing host (Q-1115): the `ROUTE_STEPS` injection token takes a host
 * shaped like `routeInSteps` (Q-1114), so a spec decides when each step arrives.
 *
 * - `syncRouteSteps`: the real stepped router run at once on the page's thread, every step and then the final plane marked last, as the worker
 *   host hands them over (the final plane twice, once with `last` false and once with `last` true). The specs that read a pick's lines straight
 *   after the click use it, as they read the routes `focusOf` drew at once before.
 * - `heldRouteSteps`: a host that hands over nothing by itself: each call is kept with its plan, pairs, `onStep` and signal, and the spec hands
 *   over the planes it chooses, when it chooses, or fails the call (`fail`). It ignores its signal on purpose, so a spec can show that the caller drops a late step itself.
 * - `withoutKeys` and `nudged`: a plane with some lines left out, or one line's inner points moved, for a step that adds, changes or drops a line.
 *
 * ## What it prevents
 *
 * Each spec faking the host its own way, so one fake hands over steps the real host never would (no final plane twice, an index that does not grow).
 */
import type { Provider } from '@angular/core';
import { runRouteRequest, type OnRouteStep, type RoutePoint, type RoutedPlane } from '../../../core/diagram-layout';
import { ROUTE_STEPS, type RouteStepsHost } from './route-steps-token';

type Pairs = readonly (readonly [string, string])[];
/** What a host reads of a plan: its plane's selected box and boxes. */
type Plan = Parameters<RouteStepsHost>[0];

/** The planes the real stepped router hands over for `plan`, in order, the final plane last (repeated where the router repeats it). */
export function stepsOf(plan: Plan, pairs: Pairs, stepCalls?: number): RoutedPlane[] {
  const out: RoutedPlane[] = [];
  runRouteRequest({ plan: { plane: { selected: plan.plane.selected, boxes: plan.plane.boxes } }, pairs, ...(stepCalls === undefined ? {} : { stepCalls }) }, (m) => {
    if (m.kind === 'failed') throw new Error(m.message);
    // the set-up's progress before the first state is no step
    if (m.kind === 'progress') return;
    const plane = m.plane ?? out[out.length - 1];
    if (!plane) throw new Error('the router ended without a plane');
    out.push(plane);
  });
  return out;
}

/** The real router at once: each step to `onStep`, the last with `last` true, unless the signal is aborted first. */
export const syncRouteSteps: RouteStepsHost = (plan, pairs, onStep, signal) => {
  const planes = stepsOf(plan, pairs);
  planes.forEach((p, i) => { if (!signal?.aborted) onStep(p, i, i === planes.length - 1); });
  return Promise.resolve(planes[planes.length - 1]!);
};

/** One call of the held host: what it was asked, and `step` to hand over a plane with the next index. */
export interface HeldCall {
  readonly plan: Plan;
  readonly pairs: Pairs;
  readonly signal: AbortSignal | undefined;
  readonly onStep: OnRouteStep;
  /** What the view passed beside its steps: its progress callback and channel. */
  readonly options: Parameters<RouteStepsHost>[4];
  /** The router went on one step with nothing new to draw: the host's progress as the real host hands it over; fails by name when the view gave no callback. */
  progress(index: number): void;
  /** The plane the real router ends on for this call. */
  final(): RoutedPlane;
  /** Hand over `plane` as the next step (`last` marks the end). */
  step(plane: RoutedPlane, last?: boolean): void;
  /** End the call as a routing that failed: the host's promise rejects with `error`, as the real host's does when its worker and its fallback both fail. */
  fail(error: unknown): void;
}

export function heldRouteSteps(): { host: RouteStepsHost; calls: HeldCall[] } {
  const calls: HeldCall[] = [];
  const host: RouteStepsHost = (plan, pairs, onStep, signal, options) => {
    let index = 0, final: RoutedPlane | undefined, reject: (e: unknown) => void = () => undefined;
    const ended = new Promise<RoutedPlane>((_, no) => { reject = no; });
    calls.push({
      plan, pairs, signal, onStep, options,
      progress: (index) => { if (!options?.onProgress) throw new Error('the view gave the routing host no onProgress'); options.onProgress(index); },
      final: () => (final ??= stepsOf(plan, pairs).pop()!),
      step: (plane, last = false) => onStep(plane, index++, last),
      fail: (error) => reject(error),
    });
    return ended;
  };
  return { host, calls };
}

/** The held host's latest call; a view that never asked the host fails here, by name, rather than on a missing call later. */
export function lastCallOf(held: { readonly calls: readonly HeldCall[] }): HeldCall {
  const call = held.calls[held.calls.length - 1];
  if (!call) throw new Error('the view asked the routing host (ROUTE_STEPS) for no routing');
  return call;
}

/** A browser's worker that never answers: the stand-in for the real host's own workers where a spec watches only whether one is ended. */
export class IdleWorker {
  static made: IdleWorker[] = [];
  terminated = false;
  onmessage: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor() { IdleWorker.made.push(this); }
  postMessage(): void { /* never answers */ }
  terminate(): void { this.terminated = true; }
}

/**
 * Leaves the real routing host (`routeInSteps`, the chunk the views load) holding one warm spare worker, an `IdleWorker`, and answers it: a call is
 * made through a worker that says nothing, and aborted, which ends its own worker and keeps the spare. `Worker` is stubbed by the caller's `vi.stubGlobal`.
 */
export async function leaveSpareWorker(): Promise<IdleWorker> {
  const { routeInSteps, endSpareRouteWorker } = await import('../../../core/diagram-layout/route-steps');
  endSpareRouteWorker();
  IdleWorker.made = [];
  const ctl = new AbortController();
  const ended = routeInSteps({ plane: { selected: null, boxes: [] } } as never, [], () => undefined, ctl.signal).catch(() => undefined);
  ctl.abort(new Error('left the page'));
  await ended;
  const spare = IdleWorker.made[1];
  if (!spare) throw new Error('the routing host kept no spare worker');
  return spare;
}

/** The provider that gives a component `host` as its routing host. */
export const routeStepsProvider = (host: RouteStepsHost): Provider => ({ provide: ROUTE_STEPS, useValue: host });

/** `plane` with the lines of `keys` left out. */
export function withoutKeys(plane: RoutedPlane, keys: readonly string[]): RoutedPlane {
  const drop = new Set(keys);
  return { ...plane, edges: plane.edges.filter((e) => !drop.has(e.key)), paths: new Map([...plane.paths].filter(([k]) => !drop.has(k))) };
}

/** `plane` with the inner points of line `key` moved by (d, d): its two ends stay on their boxes. */
export function nudged(plane: RoutedPlane, key: string, d: number): RoutedPlane {
  const P = plane.paths.get(key);
  if (!P || P.length < 3) throw new Error(`${key} has no inner point to move`);
  const moved: RoutePoint[] = P.map((p, i) => (i === 0 || i === P.length - 1 ? p : { x: p.x + d, y: p.y + d }));
  return { ...plane, paths: new Map([...plane.paths].map(([k, v]) => [k, k === key ? moved : v] as const)) };
}
