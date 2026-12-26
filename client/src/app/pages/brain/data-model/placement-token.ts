/**
 * The host the Data model tab places a large space through (Q-1121): `placeInSteps` (`placement-host.ts`) by default, loaded in a chunk of its own
 * when the first large space needs it.
 *
 * ## What it prevents
 *
 * A tab whose specs could only wait on a real worker's timing (a spec gives its own host, whose answer comes when the spec says), and a small space
 * that downloads the worker's host for nothing.
 */
import { InjectionToken } from '@angular/core';
import type { PlaceInStepsHost } from './placement-request';

const lazyPlaceInSteps: PlaceInStepsHost = async (scene, view, onProgress, signal) => {
  const { placeInSteps } = await import('./placement-host');
  return placeInSteps(scene, view, onProgress, signal);
};

export const PLACE_IN_STEPS = new InjectionToken<PlaceInStepsHost>('PLACE_IN_STEPS', { providedIn: 'root', factory: () => lazyPlaceInSteps });
