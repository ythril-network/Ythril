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
import type { ErModel } from '../../../core/er-model.types';
import { Scene3dComponent } from './scene-3d.component';
import { yflowsErModel } from './er-model.fixture';
import { FOCUS_MS, OPEN_MS } from './look-defaults';
import { DATA_MODEL_MARKS } from './data-model-marks';
import { focusOf, linePairs, routesOfPlane } from './selection';
import { heldRouteSteps, lastCallOf, nudged, routeStepsProvider, withoutKeys } from './route-steps-harness';
import { SCENE_3D_STYLES } from './scene-3d.styles';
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
/** How many lines of each kind (the picked box's, the others') an early step of a large plane keeps. */
const HALF_STEP = 5;
/** A plane of this many lines stays under the cap. */
const SMALL_PLANE = 12;
const EN = JSON.parse(readFileSync(`${process.cwd()}/public/assets/i18n/en.json`, 'utf8')) as Record<string, string>;
const LANGS = ['en', 'de', 'pl'];
const HELP_PREFERENCE = 'ythril.help';
const STEP_MARK = 'data-model:route-step';
const SETTLED = DATA_MODEL_MARKS.selectionSettled;

/** The y-flows model with one more type that holds records and has no join: it is drawn, and a pick on it has nothing to route. */
const SOLO = 'Solo';
const soloModel = (): ErModel => {
  const m = yflowsErModel();
  return { ...m, entityTypes: [...m.entityTypes, { type: SOLO, count: 5, declared: true, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0 } }] };
};

function mount(reduced: boolean, model: ErModel = yflowsErModel()) {
  undo.push(stubMotion(reduced));
  const held = heldRouteSteps();
  TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule({ translation: { en: EN } })], providers: [routeStepsProvider(held.host)] });
  const fixture = TestBed.createComponent(Scene3dComponent);
  fixture.componentRef.setInput('model', model);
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

const drawnPts = (el: HTMLElement): Map<string, string> =>
  new Map(traces(el).filter((t) => t.dataset['route'] === '1').map((t) => [t.dataset['pair']!, t.dataset['pts']!] as const));

/** The lines drawn (key to points) once `plane` has been the pick's only step and everything has settled, in a scene of its own; ends the scene before. */
async function settledWith(plane: RoutedPlane): Promise<Map<string, string>> {
  while (undo.length) undo.pop()!();
  vi.useRealTimers();
  TestBed.resetTestingModule();
  undo.push(stubSceneSize(VIEW_W, VIEW_H));
  const b = await pickWithMotion();
  b.call.step(plane, true);
  await tick(b.fixture, FOCUS_MS + SETTLE_MS);
  return drawnPts(b.el);
}

/** The scene's size changes under the standing selection, as the page's resize does: its plane is built and routed again. */
function resize(fixture: { componentInstance: unknown; detectChanges(): void }, w: number, h: number): void {
  undo.push(stubSceneSize(w, h));
  (fixture.componentInstance as { measure(): void }).measure();
  fixture.detectChanges();
}

/** `reportError` is a spy for the test: a routing that failed is reported there and never thrown at the page. */
function reportedErrors(): ReturnType<typeof vi.fn> {
  const g = globalThis as { reportError?: unknown }, before = g.reportError, spy = vi.fn();
  g.reportError = spy;
  undo.push(() => { if (before === undefined) delete g.reportError; else g.reportError = before; });
  return spy;
}

/** What the scene draws for each line now: the views its template reads, by line key. */
const viewsOf = (fixture: { componentInstance: unknown }): Map<string, unknown> =>
  new Map((fixture.componentInstance as { lineViews(): { line: { key: string } }[] }).lineViews().map((v) => [v.line.key, v] as const));

/** The pick's types other than `PICK`, in the scene's order. */
const otherTypes = (el: HTMLElement): string[] => cards(el).map((c) => c.dataset['type']).filter((t): t is string => !!t && t !== PICK);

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
    expect(glides.every((m) => m === 'morph'), 'a first line was shot again, not glided, when the router\'s first step came').toBe(true);
    await tick(fixture, SETTLE_MS);
    expect(marks(log, SETTLED), 'the router\'s first step wrote a second settled mark').toBe(1);
    expect(marks(log, STEP_MARK), 'the router\'s step wrote no route-step mark').toBe(1);
    expect(drawnPts(el), 'the lines did not end on the router\'s routes').toEqual(await settledWith(final));
  });

  it('reduced motion: the first lines stand as the boxes land, before any step, with the settled mark; the first step replaces them', () => {
    const { fixture, el, held } = mount(true);
    const log = recordMarks();
    cardOf(el, PICK).click();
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
    cardOf(el, SOLO).click();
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

  it('a line new in a later step shoots, a changed line morphs with no electron, a line gone is dropped', async () => {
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

  // ---- the review of the first build (Q-1115 round 2)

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
    expect(el.querySelector('.route-hair'), 'the hairline stays after the routing failed').toBeNull();
    expect(el.querySelector('[role="status"].route-status')?.textContent?.trim(), 'the status still says routing after the failure').toBe('');
    expect(reported, 'the failure was not reported').toHaveBeenCalledTimes(1);
  });

  it('F1: after a resize the new plane\'s first step is drawn as a morph of the lines drawn before, not as a new shot', async () => {
    const { fixture, el, held, call } = await pickWithMotion();
    call.step(call.final());
    await tick(fixture, FOCUS_MS + SETTLE_MS);
    resize(fixture, 1000, 640);
    await tick(fixture, FOCUS_MS * 2);
    const again = lastCall(held), final = again.final(), kMorph = keysOf(final).find((k) => (final.paths.get(k)?.length ?? 0) >= 3)!;
    again.step(nudged(final, kMorph, 6), true);
    await tick(fixture, FRAME_MS * 2);
    expect(traceOf(el, kMorph).dataset['motion'], `${kMorph}, changed in the new plane's first step, does not morph`).toBe('morph');
    expect(traces(el).filter((t) => t.dataset['motion'] === 'shoot').map((t) => t.dataset['pair']), 'a line that was drawn before shoots again').toEqual([]);
    await tick(fixture, SETTLE_MS);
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

  it('F6: a pick on a box with no joins shows no hairline and no status', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const { fixture, el, held } = mount(false, soloModel());
    await tick(fixture, OPEN_MS * 2);
    expect(cardOf(el, SOLO), 'premise: the box with no joins is drawn').toBeTruthy();
    cardOf(el, SOLO).click();
    fixture.detectChanges();
    expect(held.calls.length, 'premise: the pick started a routing').toBe(1);
    expect(el.querySelector('.route-hair'), 'a hairline for a plane with no joins').toBeNull();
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
    cardOf(el, otherTypes(el)[0]!).click();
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
    cardOf(el, second).click();
    fixture.detectChanges();
    cardOf(el, third).click();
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
    const asked = vi.spyOn(globalThis, 'requestAnimationFrame');
    fixture.destroy();
    expect(call.signal?.aborted, 'the routing was not ended').toBe(true);
    call.step(call.final(), true);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(asked, 'a frame was asked for after the scene was destroyed').not.toHaveBeenCalled();
  });
});

/**
 * The second adversarial review of Q-1115 (round 5): a failed routing leaves no trace on the page; a pick whose routing fails before its boxes
 * land is still settled; a refocus before the router's first step keeps writing the pick's marks; two steps are never drawn before one paint.
 */
describe('a failed routing, a refocus and a burst of steps (Q-1115, round 5)', () => {
  const PROGRESS = 'data-model:route-progress';
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H)); });
  afterEach(() => { while (undo.length) undo.pop()!(); vi.useRealTimers(); localStorage.removeItem(HELP_PREFERENCE); });

  it('R1: a step held for the frame when the routing fails brings back no hairline, no status words and no progress mark', async () => {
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
    expect(el.querySelector('.route-hair'), 'the hairline came back after the routing failed').toBeNull();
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

  it('R4: two steps that arrive around one frame are drawn in two frames, not both before the one paint', async () => {
    const { fixture, log, call } = await pickWithMotion();
    await tick(fixture, FOCUS_MS * 2);
    const final = call.final();
    call.step(smallPlane(final, SMALL_PLANE));
    call.step(final);
    await tick(fixture, FRAME_MS);
    expect(marks(log, STEP_MARK), 'both steps were drawn before the first paint').toBe(1);
    await tick(fixture, FRAME_MS * 3);
    expect(marks(log, STEP_MARK), 'the second step was never drawn').toBe(2);
  });
});

/**
 * F-UX1 (the pre-ship sweep): at 999 px and below the tab's right panel lies over the scene's right side, so the hairline and the help-mode words,
 * placed at the scene's right edge, ran under it. The tab tells the stage its right inset (`--dm-over`, per panel state: data-model-tab.component.spec.ts)
 * and the two stand clear of it. jsdom lays nothing out, so the rule is read where the styles state it.
 */
describe('the hairline and the routing words stand clear of the panel lying over the scene (F-UX1)', () => {
  const rule = (selector: string): string => {
    const css = SCENE_3D_STYLES.replace(/\s+/g, ' ');
    const at = css.indexOf(`${selector} {`);
    expect(at, `the scene's styles have no ${selector} rule`).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf('}', at));
  };

  it('the hairline ends where the panel begins', () => {
    expect(rule('.route-hair'), 'the hairline still runs to the scene\'s right edge, under the panel').toMatch(/right: var\(--dm-over, 0px\)/);
  });

  it('the routing words stand 12 px left of where the panel begins', () => {
    expect(rule('.route-words'), 'the words stay behind the panel at the scene\'s right edge').toMatch(/right: calc\(12px \+ var\(--dm-over, 0px\)\)/);
  });

  it('the routing words stand at the scene\'s top, clear of the shelf of unjoined kinds that holds the bottom-left corner and opens upward (drive at db7111add: the words lay over its toggle at 1280 and 700 px)', () => {
    expect(rule('.shelf'), 'the shelf no longer holds the bottom-left corner; recheck where the words may stand').toMatch(/left: 12px; bottom: 12px/);
    expect(rule('.route-words'), 'the words are not at the top').toMatch(/(^|[;{\s])top: 10px/);
    expect(rule('.route-words'), 'the words still sit at the bottom, where the shelf is').not.toMatch(/(^|[;{\s])bottom:/);
  });
});

