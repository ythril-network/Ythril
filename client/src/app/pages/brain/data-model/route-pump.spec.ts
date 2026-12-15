/**
 * What the pump gives a view between two animation frames (Q-1115, round 5): a step drawn as it arrives, outside a frame, is on the page only at the
 * next paint, and that paint comes after the next frame's callbacks. A step held for that frame would be drawn before the same paint, so the first one
 * is never seen: the frame that follows an immediate draw takes nothing, and asks for the one after it.
 *
 * The pump is driven as a view drives it: `step` or `progress` answers true when the view takes at once; each frame calls `frame()`, then `take()` when
 * something is `pending()`.
 */
import { describe, expect, it, vi } from 'vitest';
import type { RoutedPlane } from '../../../core/diagram-layout';
import { RoutePump } from './route-pump';

const plane = (): RoutedPlane => ({ boxes: new Map(), edges: [], unrouted: [], paths: new Map() }) as unknown as RoutedPlane;

describe('the route pump draws one step per paint (Q-1115, round 5)', () => {
  it('a step drawn as it arrives and a step that follows it before the frame: the frame does not take the second, the one after it does', () => {
    const ask = vi.fn();
    const pump = new RoutePump(ask);
    const a = plane(), b = plane();
    expect(pump.step(a, 0, false), 'the idle view did not take the first step as it arrived').toBe(true);
    expect(pump.take().step?.plane, 'the first step was not handed over').toBe(a);
    expect(pump.step(b, 1, false), 'a second step before any frame was taken as it arrived').toBe(false);
    pump.frame();
    expect(pump.pending(), 'the frame before the first step was painted takes the second one').toBe(false);
    const asks = ask.mock.calls.length;
    pump.frame();
    expect(pump.pending(), 'the second step was never given out').toBe(true);
    expect(pump.take().step?.plane, 'the frame after the paint did not hand over the second step').toBe(b);
    expect(asks, 'no frame was asked for the held step').toBeGreaterThan(1);
  });

  it('after a frame that took nothing, a step that arrives is drawn as it arrives and the next frame takes nothing held before it', () => {
    const pump = new RoutePump(() => undefined);
    pump.frame();
    expect(pump.step(plane(), 0, false), 'a step after an idle frame waited for a frame').toBe(true);
    pump.take();
    pump.progress(1);
    pump.frame();
    expect(pump.pending(), 'a progress held behind a step drawn as it arrived was given out in the frame before that step was painted').toBe(false);
  });

  it('a reset forgets what was held and lets the next step through at once', () => {
    const pump = new RoutePump(() => undefined);
    pump.step(plane(), 0, false);
    pump.take();
    pump.step(plane(), 1, false);
    pump.reset();
    expect(pump.pending(), 'a reset left a step held').toBe(false);
    expect(pump.step(plane(), 0, false), 'the first step after a reset waited for a frame').toBe(true);
  });
});
