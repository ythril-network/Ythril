/**
 * A pick's lines are drawn while they are routed (Q-1115, layout B as the owner green-lit it): the first lines as soon as the boxes have landed and
 * the router's first step is there, each later step as the host hands it over. New lines leave the picked box first and ripple outward, each shot
 * by an electron (only the picked box's own lines above 40 lines); once lines are drawn, a later step waits until the view is still and then
 * crossfades in (Q-1118, V6); a line gone is dropped; the newest step wins. Until the router's first result a status says the lines are still
 * being routed (and the picked box's lines pulse). Under reduced motion each step replaces the last at once.
 *
 * The scene is given a held host through the `ROUTE_STEPS` token (route-steps-harness.ts), so each step arrives when the spec says; the steps are
 * the real router's planes, or one with a line left out or moved.
 */
import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HelpModeService } from '../../../core/help-mode.service';
import { FOCUS_MS } from './look-defaults';
import { CROSSFADE_MS, ROUTE_IDLE_MS } from './scene-3d.component';
import { focusOf, linePairs, routesOfPlane } from './selection';
import { nudged, withoutKeys } from './route-steps-harness';
import { VIEW, VIEW_H, VIEW_W, cards, clickBox, expectedScene, stubFrames, stubSceneSize, traceOf, traces } from './scene-test-harness';
import { undo, PICK, SHOT_MS, SETTLE_MS, FRAME_MS, ELECTRON_CAP, SMALL_PLANE, EN, LANGS, STEP_MARK, SETTLED, SOLO, soloModel, mount, recordMarks, marks, routedKeys, moving, electrons, keysOf, touchesPick, lastCall, tick, pickWithMotion, smallPlane, drawnPts, settledWith, WAVE_MAX_MS, sceneLifecycle } from './scene-route-steps-harness';

describe('a pick draws its lines while they are routed (Q-1115)', () => {
  sceneLifecycle(beforeEach, afterEach);

  it('no line is drawn before the boxes land; the first step at landing, the settled mark once, when both hold', async () => {
    const { fixture, el, log, call } = await pickWithMotion();
    call.step(call.final());
    await tick(fixture, FOCUS_MS / 2);
    expect(routedKeys(el), 'a line was routed while the boxes still flew').toEqual([]);
    expect(marks(log, SETTLED), 'the settled mark came before the boxes landed').toBe(0);
    await tick(fixture, FOCUS_MS / 2 + FRAME_MS * 2);
    expect(moving(el).length, 'the step that was there at landing was not drawn at landing').toBeGreaterThan(0);
    expect(marks(log, SETTLED), 'landing with a step there wrote no settled mark, or more than one').toBe(1);
    await tick(fixture, SETTLE_MS);
    expect(routedKeys(el), 'the drawn lines are not the step\'s').toEqual(keysOf(call.final()));
    expect(marks(log, SETTLED), 'a second settled mark').toBe(1);
    expect(marks(log, STEP_MARK), 'the drawn step wrote no route-step mark').toBe(1);
  });

  it('boxes that land before the first step: the page\'s own first lines shoot at landing with the settled mark, and the first step glides them', async () => {
    const { fixture, el, log, call } = await pickWithMotion();
    const final = call.final();
    await tick(fixture, FOCUS_MS + FRAME_MS * 2);
    // draw then refine (Q-1115): the boxes have landed and no step has come; the page draws every line of the plane itself, shot from the pick
    expect(routedKeys(el), 'no first lines were drawn at landing with no step').toEqual(keysOf(final));
    expect(traces(el).filter((t) => t.dataset['route'] === '1').every((t) => t.dataset['motion'] === 'shoot'), 'the first lines do not shoot').toBe(true);
    expect(marks(log, SETTLED), 'the first lines at landing wrote no settled mark, or more than one').toBe(1);
    expect(marks(log, STEP_MARK), 'the page\'s own lines wrote a route-step mark: they are no step of the router').toBe(0);
    await tick(fixture, SETTLE_MS);
    call.step(final, true);
    await tick(fixture, FRAME_MS * 2);
    const glides = traces(el).filter((t) => t.dataset['motion']).map((t) => t.dataset['motion']);
    expect(glides.length, 'the router\'s first step moved no first line').toBeGreaterThan(0);
    // lines stand and the view is still: the router's result crossfades in (Q-1118, V6), it never shoots them again
    expect(glides.every((m) => m === 'crossfade'), 'a first line was shot again, not crossfaded, when the router\'s first step came').toBe(true);
    await tick(fixture, SETTLE_MS);
    expect(marks(log, SETTLED), 'the router\'s first step wrote a second settled mark').toBe(1);
    expect(marks(log, STEP_MARK), 'the router\'s step wrote no route-step mark').toBe(1);
    expect(drawnPts(el), 'the lines did not end on the router\'s routes').toEqual(await settledWith(final));
  });

  it('reduced motion: the first lines stand as the boxes land, before any step, with the settled mark; the first step replaces them', () => {
    const { fixture, el, held } = mount(true);
    const log = recordMarks();
    clickBox(el, PICK);
    fixture.detectChanges();
    const call = lastCall(held), final = call.final();
    expect(routedKeys(el), 'no first lines stand as the boxes land').toEqual(keysOf(final));
    expect(marks(log, SETTLED), 'the first lines wrote no settled mark').toBe(1);
    expect(moving(el), 'a line animates under reduced motion').toEqual([]);
    const first = drawnPts(el);
    call.step(final, true);
    fixture.detectChanges();
    expect(routedKeys(el)).toEqual(keysOf(final));
    expect([...drawnPts(el)].filter(([k, p]) => first.get(k) !== p).length, 'the router\'s first step did not move the first lines onto its routes').toBeGreaterThan(0);
    expect(marks(log, SETTLED), 'the router\'s first step wrote a second settled mark').toBe(1);
  });

  it('a pick on a box with no joins draws no line and is settled as its box lands', () => {
    const { fixture, el, held } = mount(true, soloModel());
    const log = recordMarks();
    clickBox(el, SOLO);
    fixture.detectChanges();
    expect(held.calls.length, 'premise: the pick started a routing').toBe(1);
    expect(routedKeys(el), 'a line was drawn for a plane with no joins').toEqual([]);
    expect(marks(log, SETTLED), 'a pick with nothing to route waited for the router to be settled').toBe(1);
  });

  it('new lines shoot in a wave from the picked box, nearest first, the wave at most 600 ms, each with an electron that is gone after', async () => {
    const { fixture, el, call } = await pickWithMotion();
    const step = smallPlane(call.final(), SMALL_PLANE);
    call.step(step);
    await tick(fixture, FOCUS_MS + FRAME_MS * 2);
    const keys = keysOf(step);
    const delay = new Map(keys.map((k) => [k, Number(traceOf(el, k).dataset['delay'])]));
    expect(keys.every((k) => traceOf(el, k).dataset['motion'] === 'shoot'), 'a new line does not shoot').toBe(true);
    // the expected order: each line's nearer end to the picked box, measured in the volume
    const { scene, home } = expectedScene();
    const plan = focusOf(scene, home, { kind: 'type', id: PICK }, VIEW).plan, at = plan.positions.get(PICK)!;
    const routes = routesOfPlane(scene, plan, step);
    const dist = (k: string): number => { const p = routes.get(k)!.pts; return Math.min(Math.hypot(...p[0]!.map((v, i) => v - at[i]!)), Math.hypot(...p[p.length - 1]!.map((v, i) => v - at[i]!))); };
    const byDistance = [...keys].sort((a, b) => dist(a) - dist(b));
    const delays = byDistance.map((k) => delay.get(k)!);
    expect(delays[0], 'the nearest line does not leave first').toBe(0);
    for (let i = 1; i < delays.length; i++) expect(delays[i]!, `${byDistance[i]} leaves before a line nearer the picked box`).toBeGreaterThanOrEqual(delays[i - 1]!);
    expect(Math.max(...delays), 'the wave runs longer than 600 ms').toBeLessThanOrEqual(WAVE_MAX_MS);
    // every line of a plane under the cap carries an electron while it flies
    const seen = new Set<string>();
    for (let t = 0; t < WAVE_MAX_MS + SHOT_MS; t += FRAME_MS) { electrons(el).forEach((k) => seen.add(k)); await tick(fixture, FRAME_MS); }
    expect([...seen].sort(), 'not every new line was shot by an electron').toEqual(keys);
    await tick(fixture, SETTLE_MS);
    expect(electrons(el), 'an electron is left after its shot').toEqual([]);
    expect(moving(el), 'a line still moves after the wave').toEqual([]);
    expect(routedKeys(el)).toEqual(keys);
  });

  // A later step with lines standing is held until the view is still, then crossfades in, new and changed lines alike (Q-1118, V6).
  it('a line new in a later step and a changed line crossfade in with no electron, a line gone is dropped', async () => {
    const { fixture, el, call } = await pickWithMotion();
    const final = call.final(), keys = keysOf(final);
    const kNew = keys.find(touchesPick)!;
    const kMorph = keys.find((k) => k !== kNew && (final.paths.get(k)?.length ?? 0) >= 3)!;
    const kGone = keys.find((k) => k !== kNew && k !== kMorph)!;
    call.step(withoutKeys(final, [kNew]));
    await tick(fixture, FOCUS_MS + SETTLE_MS);
    const before = traceOf(el, kMorph).dataset['pts'];
    const second = withoutKeys(nudged(final, kMorph, 6), [kGone]);
    call.step(second);
    await tick(fixture, FRAME_MS * 2);
    expect(traceOf(el, kNew).dataset['motion'], `${kNew}, new in the step, does not crossfade in`).toBe('crossfade');
    expect(traceOf(el, kMorph).dataset['motion'], `${kMorph}, changed in the step, does not crossfade`).toBe('crossfade');
    expect(traceOf(el, kGone).dataset['route'], `${kGone}, gone from the step, is still drawn as a route`).toBeUndefined();
    const seen = new Set<string>();
    for (let t = 0; t < SHOT_MS; t += FRAME_MS) { electrons(el).forEach((k) => seen.add(k)); await tick(fixture, FRAME_MS); }
    expect(seen.has(kNew), `${kNew} crossfaded in with an electron`).toBe(false);
    expect(seen.has(kMorph), `${kMorph} crossfaded with an electron`).toBe(false);
    await tick(fixture, SETTLE_MS);
    expect(moving(el), 'a line still moves').toEqual([]);
    expect(traceOf(el, kMorph).dataset['pts'], `${kMorph} did not end on its new path`).not.toBe(before);
    // the morph ends on the nudged step's own points: what a pick given that step alone draws
    const ended = drawnPts(el), alone = await settledWith(second);
    expect(ended.get(kMorph), `${kMorph} did not end on the points of the step that changed it`).toBe(alone.get(kMorph));
    expect(ended, 'the lines did not end on the points of the newest step').toEqual(alone);
  });

  it('steps that arrive mid-animation leave only the newest step\'s routes after settling, with no backlog', async () => {
    const a = await pickWithMotion();
    const final = a.call.final(), keys = keysOf(final), kMorph = keys.find((k) => (final.paths.get(k)?.length ?? 0) >= 3)!;
    a.call.step(smallPlane(final, SMALL_PLANE));
    await tick(a.fixture, FOCUS_MS + FRAME_MS * 4);
    a.call.step(nudged(final, kMorph, 6));
    await tick(a.fixture, FRAME_MS * 3);
    a.call.step(final, true);
    // the newest step is held until the view is still, then crossfaded in (V6): settled is after both
    await tick(a.fixture, ROUTE_IDLE_MS + CROSSFADE_MS + SETTLE_MS);
    expect(moving(a.el), 'a step is still being played after the newest one settled').toEqual([]);
    expect(electrons(a.el), 'an electron is left').toEqual([]);
    const drawn = new Map(traces(a.el).filter((t) => t.dataset['route'] === '1').map((t) => [t.dataset['pair']!, t.dataset['pts']!]));
    // the same pick given only the newest step
    while (undo.length) undo.pop()!();
    vi.useRealTimers();
    TestBed.resetTestingModule();
    undo.push(stubSceneSize(VIEW_W, VIEW_H));
    const b = await pickWithMotion();
    b.call.step(final, true);
    await tick(b.fixture, FOCUS_MS + ROUTE_IDLE_MS + CROSSFADE_MS + SETTLE_MS);
    const only = new Map(traces(b.el).filter((t) => t.dataset['route'] === '1').map((t) => [t.dataset['pair']!, t.dataset['pts']!]));
    expect([...drawn.keys()].sort(), 'the lines drawn are not the newest step\'s').toEqual(keys);
    expect(drawn, 'the lines did not end where the newest step alone draws them').toEqual(only);
  });

  it('a new pick aborts the old routing: a late step of the old pick draws nothing', () => {
    const { fixture, el, held } = mount(true);
    clickBox(el, PICK);
    fixture.detectChanges();
    const old = lastCall(held);
    const other = cards(el).map((c) => c.dataset['type']).find((t): t is string => !!t && t !== PICK)!;
    clickBox(el, other);
    fixture.detectChanges();
    expect(held.calls.length, 'the second pick started no routing').toBe(2);
    expect(old.signal?.aborted, 'the old pick\'s routing was not aborted').toBe(true);
    const now = lastCall(held), first = drawnPts(el);
    expect([...first.keys()].sort(), 'premise: the new pick\'s first lines stand').toEqual(keysOf(now.final()));
    old.step(old.final(), true);
    fixture.detectChanges();
    expect(drawnPts(el), 'a late step of the old pick was drawn on the new pick\'s plane').toEqual(first);
    now.step(now.final(), true);
    fixture.detectChanges();
    expect(routedKeys(el), 'the new pick\'s step was not drawn').toEqual(keysOf(now.final()));
  });

  it('reduced motion: each step replaces the last at once, with no electron and no frame asked for', () => {
    const frames = stubFrames();
    undo.push(frames.undo);
    const { fixture, el, held } = mount(true);
    clickBox(el, PICK);
    fixture.detectChanges();
    const call = lastCall(held), final = call.final(), keys = keysOf(final);
    const kMorph = keys.find((k) => (final.paths.get(k)?.length ?? 0) >= 3)!;
    frames.flush();
    call.step(withoutKeys(final, [kMorph]));
    fixture.detectChanges();
    expect(routedKeys(el), 'the first step was not drawn at once').toEqual(keys.filter((k) => k !== kMorph));
    expect(electrons(el), 'an electron under reduced motion').toEqual([]);
    expect(moving(el), 'a line animates under reduced motion').toEqual([]);
    // a step within the frame of the one drawn waits for the next frame (route-pump.ts): the frame is the pacing, the lines still replace at once
    call.step(final);
    frames.flush();
    fixture.detectChanges();
    const first = traceOf(el, kMorph).dataset['pts'];
    call.step(nudged(final, kMorph, 6), true);
    frames.flush();
    fixture.detectChanges();
    expect(routedKeys(el)).toEqual(keys);
    expect(traceOf(el, kMorph).dataset['pts'], 'a changed line did not jump to its new path').not.toBe(first);
    expect(moving(el), 'a line animates under reduced motion').toEqual([]);
    expect(frames.queued(), 'the scene asked for an animation frame under reduced motion').toBe(0);
  });

  it('above 40 lines only the picked box\'s lines carry an electron; the rest are revealed plainly', async () => {
    const { fixture, el, call } = await pickWithMotion();
    const final = call.final(), keys = keysOf(final);
    expect(keys.length, 'premise: the picked plane has no more than 40 lines').toBeGreaterThan(ELECTRON_CAP);
    call.step(final);
    await tick(fixture, FOCUS_MS + FRAME_MS * 2);
    const seen = new Set<string>(), shot = new Set<string>();
    for (let t = 0; t < WAVE_MAX_MS + SHOT_MS; t += FRAME_MS) {
      electrons(el).forEach((k) => seen.add(k));
      traces(el).filter((x) => x.dataset['motion'] === 'shoot').forEach((x) => shot.add(x.dataset['pair']!));
      await tick(fixture, FRAME_MS);
    }
    expect(seen.size, 'no line carried an electron').toBeGreaterThan(0);
    expect([...seen].filter((k) => !touchesPick(k)), 'a line away from the picked box carried an electron').toEqual([]);
    expect([...shot].some((k) => !touchesPick(k)), 'the lines away from the picked box were not revealed').toBe(true);
    expect([...seen].sort(), 'a line of the picked box was shot without an electron').toEqual(keys.filter(touchesPick));
  });

  // No hairline (Q-1118, V6): the routing is said until the router's first result (the picked box's lines pulse meanwhile: route-pulse.spec.ts),
  // and a later, better result is a quiet state, never shown as routing.
  it('a status says the lines are still routed until the router\'s first result; the visible words and help line only in help mode; gone after it', async () => {
    const { fixture, el, call } = await pickWithMotion();
    const final = call.final(), status = (): HTMLElement | null => el.querySelector<HTMLElement>('[role="status"].route-status');
    await tick(fixture, FOCUS_MS + FRAME_MS * 2);
    expect(fixture.componentInstance.snapshot().routing, 'the scene does not say routing before the router\'s first result').toBe(true);
    expect(EN['brain.dataModel.routing'], 'en.json has no brain.dataModel.routing').toBeTruthy();
    expect(status()?.textContent?.trim(), 'the status does not say the lines are being routed').toBe(EN['brain.dataModel.routing']);
    expect(el.querySelector('.route-state'), 'the visible words show with help off').toBeNull();
    expect(el.querySelector('.route-help'), 'the help line shows with help off').toBeNull();
    TestBed.inject(HelpModeService).setPreference('shown');
    await tick(fixture, FRAME_MS * 2);
    expect(el.querySelector('.route-state')?.textContent?.trim(), 'help mode shows no words for the routing').toBe(EN['brain.dataModel.routing']);
    expect(el.querySelector('.route-help')?.textContent?.trim(), 'help mode shows no help line for the routing').toBe(EN['brain.dataModel.routingHelp']);
    call.step(smallPlane(final, SMALL_PLANE));
    await tick(fixture, FRAME_MS * 2);
    expect(fixture.componentInstance.snapshot().routing, 'the scene still says routing after the router\'s first result').toBe(false);
    expect(status(), 'the status region went away: a live region must stay to be read').not.toBeNull();
    expect(status()!.textContent?.trim(), 'the status still says routing after the first result').toBe('');
    expect(el.querySelector('.route-state'), 'the routing words are left after the first result').toBeNull();
    call.step(nudged(final, keysOf(final).find((k) => (final.paths.get(k)?.length ?? 0) >= 3)!, 6));
    await tick(fixture, FRAME_MS * 2);
    expect(status()!.textContent?.trim(), 'a later result was said as routing').toBe('');
    call.step(final, true);
    await tick(fixture, SETTLE_MS);
    expect(status()!.textContent?.trim(), 'the status says routing after the last step').toBe('');
  });

  it('the routing words are in every language', () => {
    for (const lang of LANGS) {
      const words = JSON.parse(readFileSync(`${process.cwd()}/public/assets/i18n/${lang}.json`, 'utf8')) as Record<string, string>;
      for (const key of ['brain.dataModel.routing', 'brain.dataModel.routingHelp']) expect(words[key], `${lang}.json has no ${key}`).toBeTruthy();
    }
  });

  it('the scene routes the pick\'s line pairs', () => {
    const { fixture, el, held } = mount(true);
    clickBox(el, PICK);
    fixture.detectChanges();
    expect(held.calls.length, 'a pick asked the host for no routing').toBe(1);
    expect(lastCall(held).pairs, 'the routing was not asked for the scene\'s line pairs').toEqual(linePairs(expectedScene().scene));
  });
});
