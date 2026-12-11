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
import { routeInSteps } from '../../../core/diagram-layout';

/** A host shaped like `routeInSteps`: each step to `onStep` in order, the last with `last` true, until `signal` aborts. */
export type RouteStepsHost = typeof routeInSteps;

export const ROUTE_STEPS = new InjectionToken<RouteStepsHost>('ROUTE_STEPS', { providedIn: 'root', factory: () => routeInSteps });
