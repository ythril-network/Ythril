/**
 * The host the Data model tab routes a pick's lines through (Q-1115): `routeInSteps` (Q-1114) by default, which runs the stepped router in a
 * module worker and hands over each step. The 3D scene and the phone view inject it, so a spec gives them a host whose steps arrive when the spec
 * says (route-steps-harness.ts).
 *
 * ## What it prevents
 *
 * A view that calls the worker host directly, so its specs could only wait on a real worker's timing, or would mock the module instead.
 */
import { InjectionToken } from '@angular/core';
import type { FocusPlan, OnRouteStep, RoutedPlane } from '../../../core/diagram-layout';

/**
 * A host shaped like `routeInSteps`: each step to `onStep` in order, the last with `last` true, until `signal` aborts. It reads of a plan only its
 * plane's selected box and boxes, so the phone view's one-sided plane (`columnPlane`) is routed by it as the 3D scene's focus plane is.
 */
export type RouteStepsHost = (
  plan: { readonly plane: Pick<FocusPlan['plane'], 'selected' | 'boxes'> },
  pairs: readonly (readonly [string, string])[],
  onStep: OnRouteStep,
  signal?: AbortSignal,
  options?: { stepCalls?: number; channel?: string; onProgress?: (index: number) => void },
) => Promise<RoutedPlane>;

let loaded: typeof import('../../../core/diagram-layout/route-steps').routeInSteps | undefined;
let loading: Promise<void> | undefined;

/**
 * Loads the routing host's chunk now (the 3D scene and the phone view ask when they open), so the first pick does not wait for its download or
 * for a task behind its own frame. A failed load is tried again by the next call, and the pick that needed it fails as `import` fails.
 */
export function preloadRouteSteps(): Promise<void> {
  loading ??= import('../../../core/diagram-layout/route-steps').then((m) => { loaded = m.routeInSteps; }, (e: unknown) => { loading = undefined; throw e; });
  return loading;
}

/** Whether the routing host is loaded: a pick then calls it at once. */
export const routeStepsReady = (): boolean => loaded !== undefined;

/**
 * The default host: `routeInSteps`, loaded in a chunk of its own (`preloadRouteSteps` when the view opens, else on the first pick). The stepped router, its worker host and its same-thread
 * fallback stay out of the tab's chunk, which has an error budget in angular.json, and a tab nobody picks in never needs them. A pick that is
 * ended before the chunk arrives ends with its signal's reason, as `routeInSteps` ends one.
 */
const lazyRouteInSteps: RouteStepsHost = async (plan, pairs, onStep, signal, options) => {
  // once loaded the call is made in the caller's own task: a dynamic import of a loaded chunk still resolves in a later task, behind the frame a
  // pick makes (1.8 s on the 120-type model), so a pick that awaited it posted its request after that frame
  const routeInSteps = loaded ?? (await import('../../../core/diagram-layout/route-steps')).routeInSteps;
  signal?.throwIfAborted();
  // routeInSteps types its plan as a whole focus plan, but builds its request from the plane's selected box and boxes alone (route-steps.ts)
  return routeInSteps(plan as Pick<FocusPlan, 'plane'>, pairs, onStep, signal, options);
};

export const ROUTE_STEPS = new InjectionToken<RouteStepsHost>('ROUTE_STEPS', { providedIn: 'root', factory: () => lazyRouteInSteps });
