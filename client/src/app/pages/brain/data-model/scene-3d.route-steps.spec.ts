/**
 * A pick's lines are drawn while they are routed (Q-1115, layout B as the owner green-lit it): the first lines as soon as the boxes have landed and
 * the router's first step is there, each later step as the host hands it over. New lines leave the picked box first and ripple outward, each shot
 * by an electron (only the picked box's own lines above 40 lines); a changed line glides to its new path; a line gone is dropped; the newest step
 * wins. A 2 px hairline and a status say the lines are still being routed. Under reduced motion each step replaces the last at once.
 *
 * The scene is given a held host through the `ROUTE_STEPS` token (route-steps-harness.ts), so each step arrives when the spec says; the steps are
 * the real router's planes, or one with a line left out or moved.
 */
import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import { HelpModeService } from '../../../core/help-mode.service';
import type { RoutedPlane } from '../../../core/diagram-layout';
import { Scene3dComponent } from './scene-3d.component';
import { yflowsErModel } from './er-model.fixture';
import { FOCUS_MS, OPEN_MS } from './look-defaults';
import { DATA_MODEL_MARKS } from './data-model-marks';
import { focusOf, linePairs, routesOfPlane } from './selection';
import { heldRouteSteps, lastCallOf, nudged, routeStepsProvider, withoutKeys } from './route-steps-harness';
import { VIEW, VIEW_H, VIEW_W, cardOf, cards, expectedScene, stubFrames, stubMotion, stubSceneSize, traceOf, traces } from './scene-test-harness';

const undo: (() => void)[] = [];
const PICK = 'Phase';
/** Layout B's timing: each shot runs 350 ms, the wave's last shot leaves at most 600 ms after the first; a morph runs 250 ms. */
const SHOT_MS = 350, WAVE_MAX_MS = 600;
/** Long enough for any wave and morph to end. */
const SETTLE_MS = 1500;
/** A frame of the faked clock, ms. */
const FRAME_MS = 16;
/** Above this many lines only the picked box's lines carry an electron. */
const ELECTRON_CAP = 40;
/** A plane of this many lines stays under the cap. */
const SMALL_PLANE = 12;
const EN = JSON.parse(readFileSync(`${process.cwd()}/public/assets/i18n/en.json`, 'utf8')) as Record<string, string>;
const LANGS = ['en', 'de', 'pl'];
const HELP_PREFERENCE = 'ythril.help';
const STEP_MARK = 'data-model:route-step';
const SETTLED = DATA_MODEL_MARKS.selectionSettled;

function mount(reduced: boolean) {
  undo.push(stubMotion(reduced));
  const held = heldRouteSteps();
  TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule({ translation: { en: EN } })], providers: [routeStepsProvider(held.host)] });
  const fixture = TestBed.createComponent(Scene3dComponent);
  fixture.componentRef.setInput('model', yflowsErModel());
  fixture.detectChanges();
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement, held };
}

/** Record every mark and clear asked of the page's `performance`, keeping its clock; returns the log. */
function recordMarks(): string[] {
  const perf = globalThis.performance as unknown as Record<string, unknown>;
  const own = { mark: Object.getOwnPropertyDescriptor(perf, 'mark'), clearMarks: Object.getOwnPropertyDescriptor(perf, 'clearMarks') };
  const log: string[] = [];
  Object.defineProperty(perf, 'mark', { configurable: true, writable: true, value: (name: string) => { log.push(`mark ${name}`); } });
  Object.defineProperty(perf, 'clearMarks', { configurable: true, writable: true, value: (name?: string) => { log.push(`clear ${name}`); } });
  undo.push(() => { for (const k of ['mark', 'clearMarks'] as const) { const d = own[k]; if (d) Object.defineProperty(perf, k, d); else delete perf[k]; } });
  return log;
}
const marks = (log: readonly string[], name: string): number => log.filter((l) => l === `mark ${name}`).length;

/** The keys drawn as routes now (in flight or settled). */
const routedKeys = (el: HTMLElement): string[] => traces(el).filter((t) => t.dataset['route'] === '1').map((t) => t.dataset['pair']!).sort();
const moving = (el: HTMLElement): string[] => traces(el).filter((t) => t.dataset['motion']).map((t) => t.dataset['pair']!);
const electrons = (el: HTMLElement): string[] => [...el.querySelectorAll<HTMLElement>('.electron')].map((e) => e.dataset['pair']!);
const keysOf = (plane: RoutedPlane): string[] => plane.edges.filter((e) => (plane.paths.get(e.key)?.length ?? 0) >= 2).map((e) => e.key).sort();
const touchesPick = (key: string): boolean => key.split('|').includes(PICK);
const lastCall = lastCallOf;

async function tick(fixture: { detectChanges(): void }, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  fixture.detectChanges();
}

/** Mount with motion on, the opening finished, and Phase picked; the boxes are on their way. */
async function pickWithMotion() {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
  const m = mount(false);
  await tick(m.fixture, OPEN_MS * 2);
  const log = recordMarks();
  cardOf(m.el, PICK).click();
  m.fixture.detectChanges();
  return { ...m, log, call: lastCall(m.held) };
}

/** The picked plane's final plane cut to `n` lines, the picked box's first. */
function smallPlane(final: RoutedPlane, n: number): RoutedPlane {
  const keys = keysOf(final), keep = [...keys.filter(touchesPick), ...keys.filter((k) => !touchesPick(k))].slice(0, n);
  return withoutKeys(final, keys.filter((k) => !keep.includes(k)));
}

describe('a pick draws its lines while they are routed (Q-1115)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H)); });
  afterEach(() => { while (undo.length) undo.pop()!(); vi.useRealTimers(); localStorage.removeItem(HELP_PREFERENCE); });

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

  it('boxes that land before the first step: the settled mark waits for the step, and comes once', async () => {
    const { fixture, el, log, call } = await pickWithMotion();
    await tick(fixture, FOCUS_MS * 2);
    expect(routedKeys(el), 'a line was routed with no step').toEqual([]);
    expect(marks(log, SETTLED), 'the settled mark came with no line to draw').toBe(0);
    call.step(smallPlane(call.final(), SMALL_PLANE));
    fixture.detectChanges();
    expect(marks(log, SETTLED), 'the first step after landing wrote no settled mark').toBe(1);
    call.step(call.final(), true);
    await tick(fixture, SETTLE_MS);
    expect(marks(log, SETTLED), 'a later step wrote a second settled mark').toBe(1);
    expect(marks(log, STEP_MARK), 'each drawn step writes one route-step mark').toBe(2);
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

  it('a line new in a later step shoots, a changed line morphs with no electron, a line gone is dropped', async () => {
    const { fixture, el, call } = await pickWithMotion();
    const final = call.final(), keys = keysOf(final);
    const kNew = keys.find(touchesPick)!;
    const kMorph = keys.find((k) => k !== kNew && (final.paths.get(k)?.length ?? 0) >= 3)!;
    const kGone = keys.find((k) => k !== kNew && k !== kMorph)!;
    call.step(withoutKeys(final, [kNew]));
    await tick(fixture, FOCUS_MS + SETTLE_MS);
    const before = traceOf(el, kMorph).dataset['pts'];
    call.step(withoutKeys(nudged(final, kMorph, 6), [kGone]));
    await tick(fixture, FRAME_MS * 2);
    expect(traceOf(el, kNew).dataset['motion'], `${kNew}, new in the step, does not shoot`).toBe('shoot');
    expect(traceOf(el, kMorph).dataset['motion'], `${kMorph}, changed in the step, does not morph`).toBe('morph');
    expect(traceOf(el, kGone).dataset['route'], `${kGone}, gone from the step, is still drawn as a route`).toBeUndefined();
    const seen = new Set<string>();
    for (let t = 0; t < SHOT_MS; t += FRAME_MS) { electrons(el).forEach((k) => seen.add(k)); await tick(fixture, FRAME_MS); }
    expect(seen.has(kNew), `${kNew} was shot without an electron`).toBe(true);
    expect(seen.has(kMorph), `${kMorph} morphed with an electron`).toBe(false);
    await tick(fixture, SETTLE_MS);
    expect(moving(el), 'a line still moves').toEqual([]);
    expect(traceOf(el, kMorph).dataset['pts'], `${kMorph} did not end on its new path`).not.toBe(before);
  });

  it('steps that arrive mid-animation leave only the newest step\'s routes after settling, with no backlog', async () => {
    const a = await pickWithMotion();
    const final = a.call.final(), keys = keysOf(final), kMorph = keys.find((k) => (final.paths.get(k)?.length ?? 0) >= 3)!;
    a.call.step(smallPlane(final, SMALL_PLANE));
    await tick(a.fixture, FOCUS_MS + FRAME_MS * 4);
    a.call.step(nudged(final, kMorph, 6));
    await tick(a.fixture, FRAME_MS * 3);
    a.call.step(final, true);
    await tick(a.fixture, SETTLE_MS);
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
    await tick(b.fixture, FOCUS_MS + SETTLE_MS);
    const only = new Map(traces(b.el).filter((t) => t.dataset['route'] === '1').map((t) => [t.dataset['pair']!, t.dataset['pts']!]));
    expect([...drawn.keys()].sort(), 'the lines drawn are not the newest step\'s').toEqual(keys);
    expect(drawn, 'the lines did not end where the newest step alone draws them').toEqual(only);
  });

  it('a new pick aborts the old routing: a late step of the old pick draws nothing', () => {
    const { fixture, el, held } = mount(true);
    cardOf(el, PICK).click();
    fixture.detectChanges();
    const old = lastCall(held);
    const other = cards(el).map((c) => c.dataset['type']).find((t): t is string => !!t && t !== PICK)!;
    cardOf(el, other).click();
    fixture.detectChanges();
    expect(held.calls.length, 'the second pick started no routing').toBe(2);
    expect(old.signal?.aborted, 'the old pick\'s routing was not aborted').toBe(true);
    old.step(old.final(), true);
    fixture.detectChanges();
    expect(routedKeys(el), 'a late step of the old pick was drawn on the new pick\'s plane').toEqual([]);
    const now = lastCall(held);
    now.step(now.final(), true);
    fixture.detectChanges();
    expect(routedKeys(el), 'the new pick\'s step was not drawn').toEqual(keysOf(now.final()));
  });

  it('reduced motion: each step replaces the last at once, with no electron and no frame asked for', () => {
    const frames = stubFrames();
    undo.push(frames.undo);
    const { fixture, el, held } = mount(true);
    cardOf(el, PICK).click();
    fixture.detectChanges();
    const call = lastCall(held), final = call.final(), keys = keysOf(final);
    const kMorph = keys.find((k) => (final.paths.get(k)?.length ?? 0) >= 3)!;
    frames.flush();
    call.step(withoutKeys(final, [kMorph]));
    fixture.detectChanges();
    expect(routedKeys(el), 'the first step was not drawn at once').toEqual(keys.filter((k) => k !== kMorph));
    expect(electrons(el), 'an electron under reduced motion').toEqual([]);
    expect(moving(el), 'a line animates under reduced motion').toEqual([]);
    call.step(final);
    fixture.detectChanges();
    const first = traceOf(el, kMorph).dataset['pts'];
    call.step(nudged(final, kMorph, 6), true);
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

  it('a hairline and a status say the lines are still routed; the visible words and help line only in help mode; gone after the last step', async () => {
    const { fixture, el, call } = await pickWithMotion();
    const final = call.final(), status = (): HTMLElement | null => el.querySelector<HTMLElement>('[role="status"].route-status');
    call.step(smallPlane(final, SMALL_PLANE));
    await tick(fixture, FOCUS_MS + FRAME_MS * 2);
    const hair = (): HTMLElement | null => el.querySelector<HTMLElement>('.route-hair');
    expect(hair(), 'no hairline while steps still come').not.toBeNull();
    const p0 = Number(hair()!.dataset['progress']);
    expect(EN['brain.dataModel.routing'], 'en.json has no brain.dataModel.routing').toBeTruthy();
    expect(status()?.textContent?.trim(), 'the status does not say the lines are being routed').toBe(EN['brain.dataModel.routing']);
    expect(el.querySelector('.route-state'), 'the visible words show with help off').toBeNull();
    expect(el.querySelector('.route-help'), 'the help line shows with help off').toBeNull();
    call.step(nudged(final, keysOf(final).find((k) => (final.paths.get(k)?.length ?? 0) >= 3)!, 6));
    TestBed.inject(HelpModeService).setPreference('shown');
    await tick(fixture, FRAME_MS * 2);
    expect(Number(hair()!.dataset['progress']), 'the hairline did not grow with the step').toBeGreaterThan(p0);
    expect(el.querySelector('.route-state')?.textContent?.trim(), 'help mode shows no words for the routing').toBe(EN['brain.dataModel.routing']);
    expect(el.querySelector('.route-help')?.textContent?.trim(), 'help mode shows no help line for the routing').toBe(EN['brain.dataModel.routingHelp']);
    call.step(final, true);
    await tick(fixture, SETTLE_MS);
    expect(hair(), 'the hairline is left after the last step').toBeNull();
    expect(status(), 'the status region went away: a live region must stay to be read').not.toBeNull();
    expect(status()!.textContent?.trim(), 'the status still says routing after the last step').toBe('');
    expect(el.querySelector('.route-state'), 'the routing words are left after the last step').toBeNull();
  });

  it('the routing words are in every language', () => {
    for (const lang of LANGS) {
      const words = JSON.parse(readFileSync(`${process.cwd()}/public/assets/i18n/${lang}.json`, 'utf8')) as Record<string, string>;
      for (const key of ['brain.dataModel.routing', 'brain.dataModel.routingHelp']) expect(words[key], `${lang}.json has no ${key}`).toBeTruthy();
    }
  });

  it('the scene routes the pick\'s line pairs', () => {
    const { fixture, el, held } = mount(true);
    cardOf(el, PICK).click();
    fixture.detectChanges();
    expect(held.calls.length, 'a pick asked the host for no routing').toBe(1);
    expect(lastCall(held).pairs, 'the routing was not asked for the scene\'s line pairs').toEqual(linePairs(expectedScene().scene));
  });
});
