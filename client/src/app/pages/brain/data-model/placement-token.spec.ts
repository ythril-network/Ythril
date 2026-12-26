/**
 * The placement's host is a chunk of its own, loaded when the first large space needs it (Q-1121): a load that never settles is given up on.
 *
 * What it prevents: a tab that says "placing" for good when the download stalls. No worker runs yet, so no silence limit counts, and without a
 * failure there is no reason to read and no Retry to press. And a timer that goes on after the host has arrived.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { WAIT_GIVE_UP_MS } from '../../../core/wait-give-up';
import { manyTypes } from './er-model-many.fixture';
import { sceneModelOf } from './er-scene-model';
import type { PlacedScene, PlaceInStepsHost } from './placement-request';
import { PLACE_IN_STEPS } from './placement-token';

const SCENE = sceneModelOf(manyTypes(2)), VIEW = { width: 1280, height: 720 };
const ANSWER: PlacedScene = { scene: SCENE, points: new Map(), open: { turn: 0, tilt: 0, zoom: 1, px: 0, py: 0, fly: 0, fx: 0, fy: 0 } };

/** Asks the tab's own host, its chunk loading as `load` says; answers how the placement stands, null while it runs. */
function placing(load: () => Promise<unknown>): () => string | null {
  // the token's `import` runs at the call, so a chunk mocked now is the one it loads
  vi.resetModules();
  vi.doMock('./placement-host', load);
  vi.useFakeTimers();
  let stands: string | null = null;
  TestBed.inject(PLACE_IN_STEPS)(SCENE, VIEW, () => undefined, new AbortController().signal).then(() => { stands = 'placed'; }, (e: Error) => { stands = `failed: ${e.message}`; });
  return () => stands;
}

beforeEach(() => { TestBed.resetTestingModule(); });
afterEach(() => { vi.useRealTimers(); vi.doUnmock('./placement-host'); vi.resetModules(); });

describe('the placement host\'s chunk', () => {
  it('that never arrives fails the placement with a reason once the wait is over, and not before', async () => {
    const stands = placing(() => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(WAIT_GIVE_UP_MS - 1000);
    expect(stands(), 'the placement was given up on before the wait was over').toBeNull();
    await vi.advanceTimersByTimeAsync(2000);
    expect(stands(), 'the tab still waits, with nothing said and no Retry').toMatch(/^failed: .*did not arrive in time/);
  });

  it('that arrives places, and its timer ends with it', async () => {
    const placeInSteps: PlaceInStepsHost = () => Promise.resolve(ANSWER);
    const stands = placing(() => Promise.resolve({ placeInSteps }));
    await vi.waitFor(() => expect(stands()).toBe('placed'));
    expect(vi.getTimerCount(), 'a timer goes on after the host has arrived').toBe(0);
  });
});
