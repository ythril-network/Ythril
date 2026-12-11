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
import { routeInSteps, type FocusPlan, type OnRouteStep, type RoutedPlane } from '../../../core/diagram-layout';

/**
 * A host shaped like `routeInSteps`: each step to `onStep` in order, the last with `last` true, until `signal` aborts. It reads of a plan only its
 * plane's selected box and boxes, so the phone view's one-sided plane (`columnPlane`) is routed by it as the 3D scene's focus plane is.
 */
export type RouteStepsHost = (
  plan: { readonly plane: Pick<FocusPlan['plane'], 'selected' | 'boxes'> },
  pairs: readonly (readonly [string, string])[],
  onStep: OnRouteStep,
  signal?: AbortSignal,
  options?: { stepCalls?: number; channel?: string },
) => Promise<RoutedPlane>;

// routeInSteps types its plan as a whole focus plan, but builds its request from the plane's selected box and boxes alone (route-steps.ts)
export const ROUTE_STEPS = new InjectionToken<RouteStepsHost>('ROUTE_STEPS', { providedIn: 'root', factory: () => routeInSteps as RouteStepsHost });
