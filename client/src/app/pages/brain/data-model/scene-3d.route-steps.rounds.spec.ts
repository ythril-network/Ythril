/**
 * Q-1115's later rounds: the second adversarial review (round 5) and the pre-ship sweep's F-UX1. Split from scene-3d.route-steps.spec.ts,
 * which ran over the 60 s per-file budget; the harness is shared.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FOCUS_MS } from './look-defaults';
import { SCENE_3D_STYLES } from './scene-3d.styles';
import { CROSSFADE_MS, ROUTE_IDLE_MS } from './scene-3d.component';
import { SETTLE_MS, FRAME_MS, SMALL_PLANE, STEP_MARK, SETTLED, marks, routedKeys, lastCall, tick, pickWithMotion, smallPlane, reportedErrors, sceneLifecycle } from './scene-route-steps-harness';

/**
 * The second adversarial review of Q-1115 (round 5): a failed routing leaves no trace on the page; a pick whose routing fails before its boxes
 * land is still settled; a refocus before the router's first step keeps writing the pick's marks; two steps are never drawn before one paint.
 */
describe('a failed routing, a refocus and a burst of steps (Q-1115, round 5)', () => {
  const PROGRESS = 'data-model:route-progress';
  sceneLifecycle(beforeEach, afterEach);

  it('R1: a step held for the frame when the routing fails brings back no routing (no pulse), no status words and no progress mark', async () => {
    const { fixture, el, log, call } = await pickWithMotion();
    reportedErrors();
    await tick(fixture, FOCUS_MS * 2);
    const final = call.final();
    // the first step is drawn as it arrives, the second is held for the next frame: it is what the failure leaves behind
    call.step(smallPlane(final, SMALL_PLANE));
    call.step(final);
    call.fail(new Error('the routing failed'));
    await Promise.resolve();
    await Promise.resolve();
    const progressBefore = marks(log, PROGRESS);
    await tick(fixture, FRAME_MS * 4);
    expect(fixture.componentInstance.snapshot().routing, 'the routing (the pulse, Q-1118) came back after the routing failed').toBe(false);
    expect(el.querySelector('[role="status"].route-status')?.textContent?.trim(), 'the status words came back after the routing failed').toBe('');
    expect(marks(log, PROGRESS), 'a progress mark was written after the routing failed').toBe(progressBefore);
  });

  it('R2: a routing that fails before the boxes land still settles the pick once, and leaves no draft elbows', async () => {
    const { fixture, el, log, call } = await pickWithMotion();
    reportedErrors();
    call.fail(new Error('the routing failed'));
    await Promise.resolve();
    await Promise.resolve();
    await tick(fixture, FOCUS_MS * 2 + SETTLE_MS);
    expect(marks(log, SETTLED), 'the pick whose routing failed before landing wrote no settled mark').toBe(1);
    expect(routedKeys(el), 'the draft elbows of a failed routing stay drawn').toEqual([]);
    expect(marks(log, STEP_MARK), 'a failed routing wrote a route-step mark').toBe(0);
  });

  it('R3: a refocus after the draft settled, before the router\'s first step, still writes the pick\'s route-step and progress marks', async () => {
    const { fixture, held, log, call } = await pickWithMotion();
    await tick(fixture, FOCUS_MS * 2);
    expect(marks(log, SETTLED), 'premise: the draft settled the pick').toBe(1);
    fixture.componentRef.setInput('hidden', new Set(['fact']));
    fixture.detectChanges();
    expect(held.calls.length, 'premise: the refocus started a second routing').toBe(2);
    await tick(fixture, FOCUS_MS * 2);
    const again = lastCall(held);
    again.step(again.final(), true);
    await tick(fixture, SETTLE_MS);
    expect(call.signal?.aborted, 'premise: the first routing was replaced').toBe(true);
    expect(marks(log, STEP_MARK), 'the first router step of the pick wrote no route-step mark after a refocus').toBe(1);
    expect(marks(log, PROGRESS), 'the first router step of the pick wrote no progress mark after a refocus').toBeGreaterThan(0);
  });

  it('R4: two steps that arrive around one frame are taken in two frames, not both before the one paint, and the hold then draws the newest once', async () => {
    const { fixture, log, call } = await pickWithMotion();
    await tick(fixture, FOCUS_MS * 2);
    const final = call.final();
    call.step(smallPlane(final, SMALL_PLANE));
    call.step(final);
    await tick(fixture, FRAME_MS);
    // a better route is held until the view is still (V6): what each frame takes is the router's progress, one step a frame
    expect(marks(log, PROGRESS), 'both steps were taken before the first paint').toBe(1);
    expect(marks(log, STEP_MARK), 'a step was drawn while the view was not still').toBe(0);
    await tick(fixture, FRAME_MS * 3);
    expect(marks(log, PROGRESS), 'the second step was never taken').toBe(2);
    await tick(fixture, ROUTE_IDLE_MS + CROSSFADE_MS + SETTLE_MS);
    expect(marks(log, STEP_MARK), 'the newest step was not drawn once the view was still, or it was drawn more than once').toBe(1);
  });
});

/**
 * F-UX1 (the pre-ship sweep): at 999 px and below the tab's right panel lies over the scene's right side, so the help-mode words, placed at the
 * scene's right edge, ran under it. The tab tells the stage its right inset (`--dm-over`, per panel state: data-model-tab.component.spec.ts) and
 * the words stand clear of it. jsdom lays nothing out, so the rule is read where the styles state it. (The hairline that stood there too is gone:
 * the picked box's lines pulse instead, Q-1118.)
 */
describe('the routing words stand clear of the panel lying over the scene (F-UX1)', () => {
  const rule = (selector: string): string => {
    const css = SCENE_3D_STYLES.replace(/\s+/g, ' ');
    const at = css.indexOf(`${selector} {`);
    expect(at, `the scene's styles have no ${selector} rule`).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf('}', at));
  };

  it('the routing words stand 12 px left of where the panel begins', () => {
    expect(rule('.route-words'), 'the words stay behind the panel at the scene\'s right edge').toMatch(/right: calc\(12px \+ var\(--dm-over, 0px\)\)/);
  });

  it('the routing words stand at the scene\'s top, clear of the shelf of unjoined kinds that holds the bottom-left corner and opens upward (drive at db7111add: the words lay over its toggle at 1280 and 700 px)', () => {
    expect(rule('.shelf'), 'the shelf no longer holds the bottom-left corner; recheck where the words may stand').toMatch(/left: 12px; bottom: 12px/);
    expect(rule('.route-words'), 'the words are not at the top').toMatch(/(^|[;{\s])top: 10px/);
    expect(rule('.route-words'), 'the words still sit at the bottom, where the shelf is').not.toMatch(/(^|[;{\s])bottom:/);
  });
});
