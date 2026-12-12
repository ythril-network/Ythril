/**
 * The focus plane's lines routed off the page's thread (Q-1114): a module Web Worker that runs the stepped router (`routeFocusPlaneSteps`,
 * Q-1113) and posts each step as it is ready.
 *
 * A request names the plane's boxes, its type pairs and, optionally, the step bound (`stepCalls`) and how often a state is drawn (`stateEveryMs`).
 * A step whose state is the one before carries no plane (progress only). The worker answers `step` for each state the
 * router hands over, in order, with an index that grows by one, then one `done`: with the final plane, or with none when the final plane is the
 * last step's (the router hands its final state over as a step and returns it again, and the host then reuses the step it has). A request with
 * no pairs has nothing to step through: it answers one `done` with its plane. A throw answers one `failed` naming the reason.
 *
 * `runRouteRequest` is the handler, exported so it is called directly where there is no worker (the client unit tests); `startRouteRequest`
 * runs it a step at a time, which the page's thread uses where no worker can start (`route-steps.ts`). The listener below is registered only
 * inside a worker scope. The page starts it as `new Worker(new URL('./route.worker', import.meta.url), { type: 'module' })` (`route-steps.ts`).
 */
import type { FocusPlan } from './focus-plane';
import { routeFocusPlane, routeFocusPlaneSteps, type RoutedPlane } from './focus-plane-routes';

export interface RouteRequest {
  /** The plane's boxes as the plan draws them: all the router reads of a plan. */
  readonly plan: { readonly plane: Pick<FocusPlan['plane'], 'selected' | 'boxes'> };
  readonly pairs: readonly (readonly [string, string])[];
  /** The pair costs a step weighs at most before it hands over a state; the router's own bound when absent. */
  readonly stepCalls?: number;
  /**
   * Draw a new state at most this often, ms (the router's `wantState`): drawing a state is the costliest work of a step, 70 % of a 120-type routing, and
   * the page can use a few states a second. Absent, every state the search accepts is drawn. The first and the last state are always drawn.
   */
  readonly stateEveryMs?: number;
}

export type RouteMessage =
  /** A step of the router: `plane` is its new state; a step with none went on with the state before (progress), which is not posted again. */
  | { readonly kind: 'step'; readonly index: number; readonly plane?: RoutedPlane }
  | { readonly kind: 'done'; readonly index: number; readonly plane?: RoutedPlane }
  | { readonly kind: 'failed'; readonly message: string };

export type PostRouteMessage = (message: RouteMessage) => void;

/** A request begun and not yet finished: each `advance` posts one message; true once `done` or `failed` is posted. */
export interface RouteRun { advance(): boolean }

/** Begin `request`: nothing runs until `advance`. */
export function startRouteRequest(request: RouteRequest, post: PostRouteMessage): RouteRun {
  let steps: Generator<RoutedPlane, RoutedPlane> | undefined, last: RoutedPlane | undefined, index = 0, ended = false, drawnAt = 0;
  return {
    advance() {
      if (ended) return true;
      // the routing's own work in the try, the post after it: a post that throws (the page's onStep) is the caller's, not a failed routing
      let message: RouteMessage;
      try {
        if (!request.pairs.length) {
          message = { kind: 'done', index, plane: routeFocusPlane(request.plan, []) };
        } else {
          steps ??= routeFocusPlaneSteps(request.plan, request.pairs, {
            ...(request.stepCalls === undefined ? {} : { stepCalls: request.stepCalls }),
            ...(request.stateEveryMs === undefined ? {} : { wantState: () => performance.now() - drawnAt >= request.stateEveryMs! }),
          });
          const r = steps.next();
          if (r.done) message = r.value === last ? { kind: 'done', index } : { kind: 'done', index, plane: r.value };
          else if (r.value === last) message = { kind: 'step', index: index++ };
          else { last = r.value; drawnAt = performance.now(); message = { kind: 'step', index: index++, plane: r.value }; }
        }
      } catch (e) {
        message = { kind: 'failed', message: e instanceof Error ? e.message : String(e) };
      }
      ended = message.kind !== 'step';
      post(message);
      return ended;
    },
  };
}

/** Run `request` to its end at once, posting each step, then `done`; or `failed` when it throws. */
export function runRouteRequest(request: RouteRequest, post: PostRouteMessage): void {
  const run = startRouteRequest(request, post);
  while (!run.advance()) { /* each advance posts one step */ }
}

/** The part of a dedicated worker's global scope the listener uses (the client compiles against the DOM library, not the worker one). */
interface RouteWorkerScope {
  addEventListener(type: 'message', listener: (event: MessageEvent<RouteRequest>) => void): void;
  postMessage(message: RouteMessage): void;
}

if ('WorkerGlobalScope' in globalThis) {
  const scope = globalThis as unknown as RouteWorkerScope;
  scope.addEventListener('message', (event) => runRouteRequest(event.data, (message) => scope.postMessage(message)));
}
