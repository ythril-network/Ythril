/**
 * The host the Data model tab places a large space through (Q-1121): `placeInSteps` (`placement-host.ts`) by default, loaded in a chunk of its own
 * when the first large space needs it.
 *
 * ## What it prevents
 *
 * A tab whose specs could only wait on a real worker's timing (a spec gives its own host, whose answer comes when the spec says), and a small space
 * that downloads the worker's host for nothing. And a tab that waits for good when that download stalls: no worker runs yet whose silence could be
 * noticed, so the load itself is given up on after the wait every other load gives up after.
 */
import { InjectionToken } from '@angular/core';
import { WAIT_GIVE_UP_MS } from '../../../core/wait-give-up';
import type { PlaceInStepsHost } from './placement-request';

const lazyPlaceInSteps: PlaceInStepsHost = async (scene, view, onProgress, signal) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('the code that places the types did not arrive in time')), WAIT_GIVE_UP_MS); });
  try {
    const { placeInSteps } = await Promise.race([import('./placement-host'), late]);
    return placeInSteps(scene, view, onProgress, signal);
  } finally {
    clearTimeout(timer);
  }
};

export const PLACE_IN_STEPS = new InjectionToken<PlaceInStepsHost>('PLACE_IN_STEPS', { providedIn: 'root', factory: () => lazyPlaceInSteps });
