/**
 * The first adversarial review of Q-1115 (round 2), F1 to F4: a resize, a failed routing, the views of settled lines and marks written once.
 * Split from scene-3d.route-steps.spec.ts, which ran over the 60 s per-file budget; the harness is shared.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FOCUS_MS } from './look-defaults';
import { CROSSFADE_MS, ROUTE_IDLE_MS } from './scene-3d.component';
import { nudged } from './route-steps-harness';
import { traceOf, traces } from './scene-test-harness';
import { SETTLE_MS, FRAME_MS, ELECTRON_CAP, STEP_MARK, SETTLED, marks, routedKeys, moving, keysOf, lastCall, tick, pickWithMotion, resize, reportedErrors, viewsOf, sceneLifecycle } from './scene-route-steps-harness';

describe('a pick draws its lines while they are routed: the first review, F1 to F4 (Q-1115, round 2)', () => {
  sceneLifecycle(beforeEach, afterEach);

  it('F1: a resize after a drawn step draws no line of the old plane until the new plane\'s first step, and none after its routing fails', async () => {
    const { fixture, el, held, call } = await pickWithMotion();
    const reported = reportedErrors();
    call.step(call.final());
    await tick(fixture, FOCUS_MS + SETTLE_MS);
    expect(routedKeys(el), 'premise: the pick\'s lines are drawn').toEqual(keysOf(call.final()));
    // a refocus that changes the plane (the Memories box, a neighbour of Phase, is switched off): a resize that leaves the plane as it was routes
    // nothing again (scene-3d.perf.spec.ts), so the changed plane is made by the switch
    fixture.componentRef.setInput('hidden', new Set(['fact']));
    fixture.detectChanges();
    expect(held.calls.length, 'the refocus started no routing').toBe(2);
    await tick(fixture, FOCUS_MS * 2);
    expect(routedKeys(el), 'lines of the old plane are drawn against the resized plane').toEqual([]);
    lastCall(held).fail(new Error('the routing failed'));
    await tick(fixture, SETTLE_MS);
    expect(routedKeys(el), 'lines of the old plane are drawn after the new routing failed').toEqual([]);
    expect(fixture.componentInstance.snapshot().routing, 'the scene still says routing (the pulse, Q-1118) after the routing failed').toBe(false);
    expect(el.querySelector('[role="status"].route-status')?.textContent?.trim(), 'the status still says routing after the failure').toBe('');
    expect(reported, 'the failure was not reported').toHaveBeenCalledTimes(1);
  });

  it('F1: after a resize the new plane\'s first step is drawn as a crossfade from the lines drawn before, not as a new shot or a cut', async () => {
    const { fixture, el, held, call } = await pickWithMotion();
    call.step(call.final());
    await tick(fixture, FOCUS_MS + SETTLE_MS);
    resize(fixture, 1000, 640);
    await tick(fixture, FOCUS_MS * 2);
    const again = lastCall(held), final = again.final(), kMorph = keysOf(final).find((k) => (final.paths.get(k)?.length ?? 0) >= 3)!;
    again.step(nudged(final, kMorph, 6), true);
    // the better route is held until the view is still (V6), then fades in over the lines drawn before: every frame up to its end is a
    // crossfade or the lines as they stood, and none is a shot of a line that was drawn before
    const motions = new Set<string | undefined>(), shot: string[] = [];
    for (let t = 0; t < ROUTE_IDLE_MS + CROSSFADE_MS + SETTLE_MS; t += FRAME_MS) {
      await tick(fixture, FRAME_MS);
      motions.add(traceOf(el, kMorph).dataset['motion']);
      shot.push(...traces(el).filter((x) => x.dataset['motion'] === 'shoot').map((x) => x.dataset['pair']!));
    }
    expect(motions.has('crossfade'), `${kMorph}, changed in the new plane's first step, is never crossfaded (frames showed ${[...motions]})`).toBe(true);
    expect(motions.has('morph'), 'a changed line glides: after a pick settles a better route fades in').toBe(false);
    expect(shot, 'a line that was drawn before shoots again').toEqual([]);
    expect(routedKeys(el)).toEqual(keysOf(final));
  });

  it('F2: during a wave on a plane of many lines with one line moving, the settled lines\' views are the same objects frame to frame', async () => {
    const { fixture, el, call } = await pickWithMotion();
    const final = call.final(), keys = keysOf(final), kMorph = keys.find((k) => (final.paths.get(k)?.length ?? 0) >= 3)!;
    expect(keys.length, 'premise: the plane has many lines').toBeGreaterThan(ELECTRON_CAP);
    call.step(final);
    await tick(fixture, FOCUS_MS + SETTLE_MS);
    call.step(nudged(final, kMorph, 6));
    await tick(fixture, FRAME_MS);
    expect(moving(el), 'premise: one line moves').toEqual([kMorph]);
    let before = viewsOf(fixture), rebuilt = 0, changedMover = false;
    for (let t = 0; t < FRAME_MS * 8; t += FRAME_MS) {
      await tick(fixture, FRAME_MS);
      const now = viewsOf(fixture);
      for (const [k, v] of now) { if (k !== kMorph && before.get(k) !== v) rebuilt++; if (k === kMorph && before.get(k) !== v) changedMover = true; }
      before = now;
    }
    expect(changedMover, 'the moving line was not redrawn').toBe(true);
    expect(rebuilt, 'views of lines that stand still were built again').toBe(0);
  });

  it('F3: the final plane handed over twice writes one route-step mark for it', async () => {
    const { fixture, log, call } = await pickWithMotion();
    await tick(fixture, FOCUS_MS * 2);
    call.step(call.final());
    call.step(call.final(), true);
    await tick(fixture, SETTLE_MS);
    expect(marks(log, STEP_MARK), 'the same plane twice wrote two route-step marks').toBe(1);
  });

  it('F4: a resize writes no route-step mark and no settled mark', async () => {
    const { fixture, held, log, call } = await pickWithMotion();
    call.step(call.final());
    await tick(fixture, FOCUS_MS + SETTLE_MS);
    expect([marks(log, STEP_MARK), marks(log, SETTLED)], 'premise: the pick wrote its marks').toEqual([1, 1]);
    resize(fixture, 1000, 640);
    await tick(fixture, FOCUS_MS * 2);
    const again = lastCall(held);
    again.step(again.final());
    again.step(again.final(), true);
    await tick(fixture, SETTLE_MS);
    expect(marks(log, STEP_MARK), 'the resize wrote a route-step mark').toBe(1);
    expect(marks(log, SETTLED), 'the resize wrote a settled mark').toBe(1);
  });

  it('F4: a routing that failed before its first step, then a resize, writes no settled mark', async () => {
    const { fixture, held, log, call } = await pickWithMotion();
    reportedErrors();
    await tick(fixture, FOCUS_MS * 2);
    call.fail(new Error('the routing failed'));
    await tick(fixture, FRAME_MS);
    resize(fixture, 1000, 640);
    await tick(fixture, FOCUS_MS * 2);
    const again = lastCall(held);
    again.step(again.final(), true);
    await tick(fixture, SETTLE_MS);
    // the pick was settled as its boxes landed, with the page's own first lines (Q-1115): the resize after the failure writes no second mark
    expect(marks(log, SETTLED), 'a resize after a failed pick wrote a second settled mark').toBe(1);
    expect(marks(log, STEP_MARK), 'a resize after a failed pick wrote a route-step mark').toBe(0);
  });
});
