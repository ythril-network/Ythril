/**
 * The opening view is kept per scene width (bundle-431, Q-1057; design 10.3): a second ask at a width already seen does not search the turns
 * and tilts again, at most four widths are kept per scene object (the oldest goes first), and a new scene object starts with none.
 *
 * `openingViewCache(compute)` takes the function it keeps the answers of, so the spec counts the searches with a counting copy of `openingView`.
 */
import { describe, it, expect, vi } from 'vitest';
import { yflowsErModel } from './er-model.fixture';
import { sceneModelOf } from './er-scene-model';
import { openingView, openingViewCache, placeScene, type Viewport } from './scene-geometry';

const HEIGHT = 700;
const at = (width: number): Viewport => ({ width, height: HEIGHT });

describe('openingViewCache (Q-1057, design 10.3)', () => {
  const scene = sceneModelOf(yflowsErModel());
  const home = placeScene(scene);

  it('a second ask at the same width answers the same camera without searching again', () => {
    const compute = vi.fn(openingView);
    const cached = openingViewCache(compute);
    const first = cached(scene, home, at(1200));
    const second = cached(scene, home, at(1200));
    expect(compute).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(first).toEqual(openingView(scene, home, at(1200)));
    cached(scene, home, at(900));
    expect(compute, 'another width was answered from the cache').toHaveBeenCalledTimes(2);
  });

  it('keeps four widths: a fifth drops the oldest, and the newest four are still kept', () => {
    const compute = vi.fn(openingView);
    const cached = openingViewCache(compute);
    for (const w of [1000, 1100, 1200, 1300, 1400]) cached(scene, home, at(w));
    expect(compute.mock.calls.map(([, , v]) => v.width)).toEqual([1000, 1100, 1200, 1300, 1400]);
    for (const w of [1100, 1200, 1300, 1400]) cached(scene, home, at(w));
    expect(compute, 'one of the newest four widths was searched again').toHaveBeenCalledTimes(5);
    cached(scene, home, at(1000));
    expect(compute.mock.calls.map(([, , v]) => v.width), 'the oldest width was kept past four').toEqual([1000, 1100, 1200, 1300, 1400, 1000]);
  });

  it('a new scene object starts with nothing kept, even at a width the old one had', () => {
    const compute = vi.fn(openingView);
    const cached = openingViewCache(compute);
    cached(scene, home, at(1200));
    const next = sceneModelOf(yflowsErModel());
    const nextHome = placeScene(next);
    cached(next, nextHome, at(1200));
    expect(compute).toHaveBeenCalledTimes(2);
    expect(compute.mock.calls[1]![0], 'the new scene was not the one searched').toBe(next);
  });
});
