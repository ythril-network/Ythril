/**
 * The first adversarial review of Q-1115 (round 2), F5 to F9: a step during the wave, a pick with no joins, quick picks and a destroyed scene.
 * Split from scene-3d.route-steps.spec.ts, which ran over the 60 s per-file budget; the harness is shared.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HelpModeService } from '../../../core/help-mode.service';
import { FOCUS_MS, OPEN_MS } from './look-defaults';
import { nudged, withoutKeys } from './route-steps-harness';
import { cardOf, clickBox, traceOf } from './scene-test-harness';
import { SHOT_MS, SETTLE_MS, FRAME_MS, ELECTRON_CAP, HALF_STEP, SMALL_PLANE, SOLO, soloModel, mount, routedKeys, moving, electrons, keysOf, touchesPick, lastCall, tick, pickWithMotion, smallPlane, drawnPts, settledWith, otherTypes, WAVE_MAX_MS, sceneLifecycle } from './scene-route-steps-harness';

describe('a pick draws its lines while they are routed: the first review, F5 to F9 (Q-1115, round 2)', () => {
  sceneLifecycle(beforeEach, afterEach);

  it('F5: a step that changes a line still waiting in the wave leaves it a shot, with its electron, ending on the new route', async () => {
    const { fixture, el, call } = await pickWithMotion();
    const small = smallPlane(call.final(), SMALL_PLANE), keys = keysOf(small);
    call.step(small);
    await tick(fixture, FOCUS_MS + FRAME_MS);
    const delay = (k: string): number => Number(traceOf(el, k).dataset['delay']);
    const waiting = keys.filter((k) => (small.paths.get(k)?.length ?? 0) >= 3).sort((a, b) => delay(b) - delay(a))[0]!;
    expect(delay(waiting), 'premise: a line with an inner point still waits in the wave').toBeGreaterThan(FRAME_MS * 3);
    const changed = nudged(small, waiting, 6);
    call.step(changed);
    await tick(fixture, FRAME_MS);
    expect(traceOf(el, waiting).dataset['motion'], `${waiting}, changed while it waited, is not still a shot`).toBe('shoot');
    const seen = new Set<string>();
    for (let t = 0; t < WAVE_MAX_MS + SHOT_MS; t += FRAME_MS) { electrons(el).forEach((k) => seen.add(k)); await tick(fixture, FRAME_MS); }
    expect(seen.has(waiting), `${waiting} was not shot by an electron`).toBe(true);
    await tick(fixture, SETTLE_MS);
    const ended = drawnPts(el), alone = await settledWith(changed);
    expect(ended.get(waiting), `${waiting} did not end on the changed route`).toBe(alone.get(waiting));
  });

  it('F6: a pick on a box with no joins shows no routing (no pulse) and no status', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const { fixture, el, held } = mount(false, soloModel());
    await tick(fixture, OPEN_MS * 2);
    expect(cardOf(el, SOLO), 'premise: the box with no joins is drawn').toBeTruthy();
    clickBox(el, SOLO);
    fixture.detectChanges();
    expect(held.calls.length, 'premise: the pick started a routing').toBe(1);
    expect(fixture.componentInstance.snapshot().routing, 'the scene says routing (the pulse, Q-1118) for a plane with no joins').toBe(false);
    expect(el.querySelector('[role="status"].route-status')?.textContent?.trim(), 'a status for a plane with no joins').toBe('');
    TestBed.inject(HelpModeService).setPreference('shown');
    await tick(fixture, FOCUS_MS * 2);
    expect(el.querySelector('.route-state'), 'the routing words for a plane with no joins').toBeNull();
  });

  it('the cap on electrons is decided on the plane\'s lines: an early small step on a large plane shoots only the picked box\'s lines with one', async () => {
    const { fixture, el, call } = await pickWithMotion();
    const final = call.final(), keys = keysOf(final);
    expect(keys.length, 'premise: the plane has more lines than the cap').toBeGreaterThan(ELECTRON_CAP);
    const early = withoutKeys(final, [...keys.filter(touchesPick).slice(HALF_STEP), ...keys.filter((k) => !touchesPick(k)).slice(HALF_STEP)]);
    expect(keysOf(early).some((k) => !touchesPick(k)), 'premise: the early step has a line away from the picked box').toBe(true);
    call.step(early);
    await tick(fixture, FOCUS_MS + FRAME_MS * 2);
    const seen = new Set<string>();
    for (let t = 0; t < WAVE_MAX_MS + SHOT_MS; t += FRAME_MS) { electrons(el).forEach((k) => seen.add(k)); await tick(fixture, FRAME_MS); }
    expect(seen.size, 'no line carried an electron').toBeGreaterThan(0);
    expect([...seen].filter((k) => !touchesPick(k)), 'a line away from the picked box carried an electron in an early step of a large plane').toEqual([]);
  });

  it('F9: a pick during a wave leaves only the new pick\'s lines, none of the old pick\'s electrons', async () => {
    const { fixture, el, held, call } = await pickWithMotion();
    call.step(smallPlane(call.final(), SMALL_PLANE));
    await tick(fixture, FOCUS_MS + FRAME_MS * 4);
    expect(moving(el).length, 'premise: the wave is running').toBeGreaterThan(0);
    clickBox(el, otherTypes(el)[0]!);
    fixture.detectChanges();
    expect([routedKeys(el), electrons(el), moving(el)], 'the old pick\'s lines still stand after the new pick').toEqual([[], [], []]);
    call.step(call.final(), true);
    await tick(fixture, FOCUS_MS * 2);
    const now = lastCall(held);
    // the new pick's boxes have landed: its own first lines stand, and none of the old pick's
    expect(routedKeys(el), 'a late step of the old pick was drawn').toEqual(keysOf(now.final()));
    now.step(now.final(), true);
    await tick(fixture, FOCUS_MS + SETTLE_MS);
    expect(routedKeys(el), 'the new pick\'s lines are not the drawn ones').toEqual(keysOf(now.final()));
    expect([electrons(el), moving(el)], 'something still moves').toEqual([[], []]);
  });

  it('F9: three quick picks leave only the last pick\'s lines', async () => {
    const { fixture, el, held, call } = await pickWithMotion();
    call.step(smallPlane(call.final(), SMALL_PLANE));
    await tick(fixture, FOCUS_MS + FRAME_MS * 2);
    const [second, third] = otherTypes(el) as [string, string];
    clickBox(el, second);
    fixture.detectChanges();
    clickBox(el, third);
    fixture.detectChanges();
    expect(held.calls.length, 'three picks started three routings').toBe(3);
    expect(held.calls.slice(0, 2).map((c) => c.signal?.aborted), 'an older pick\'s routing was not ended').toEqual([true, true]);
    for (const old of held.calls.slice(0, 2)) old.step(old.final(), true);
    await tick(fixture, FOCUS_MS * 2);
    const last = lastCall(held);
    // the last pick's boxes have landed: its own first lines stand, and none of an older pick's
    expect(routedKeys(el), 'a late step of an older pick was drawn').toEqual(keysOf(last.final()));
    last.step(last.final(), true);
    await tick(fixture, FOCUS_MS + SETTLE_MS);
    expect(routedKeys(el), 'the last pick\'s lines are not the drawn ones').toEqual(keysOf(last.final()));
    expect([electrons(el), moving(el)], 'something still moves').toEqual([[], []]);
  });

  it('F9: destroying the scene during a wave ends its routing and asks for no frame afterwards', async () => {
    const { fixture, call } = await pickWithMotion();
    call.step(smallPlane(call.final(), SMALL_PLANE));
    await tick(fixture, FOCUS_MS + FRAME_MS * 4);
    fixture.destroy();
    // Angular's own scheduler asks a frame while the view is torn down (its queries go dirty): what the scene asks from here on is counted
    const asked = vi.spyOn(globalThis, 'requestAnimationFrame');
    expect(call.signal?.aborted, 'the routing was not ended').toBe(true);
    call.step(call.final(), true);
    // a late ask (a face page settling, a media change, a signal written after the teardown) is no frame either
    (fixture.componentInstance as unknown as { kick(): void }).kick();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(asked, 'a frame was asked for after the scene was destroyed').not.toHaveBeenCalled();
  });
});
