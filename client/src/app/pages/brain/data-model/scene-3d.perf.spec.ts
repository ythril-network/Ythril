/**
 * The speed rules of a pick's routing in the 3D scene (Q-1115, the speed round of bundle-455): the owner asked for lines at once, then refined, with
 * progress seen each second or less. The 120-type pick measured the opposite (first lines after 0.9 to 2.8 s, steps up to 3.9 s apart, frames up to 6 s).
 *
 * - a pick routes once: a refocus whose plane and joins are the same asks the host nothing;
 * - the page draws at most one step per animation frame, the newest, and converts only the steps it draws (an older step of the same frame is
 *   poisoned in the case below: converting it throws);
 * - progress shows even when no new drawable step comes: the host's progress writes a `data-model:route-progress` mark, and until the first result
 *   the scene says it is routing (the picked box's lines pulse, Q-1118);
 * - the first pick does not wait for the routing host's chunk: it is loaded when the scene opens.
 */
import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import type { RoutedPlane } from '../../../core/diagram-layout';
import { Scene3dComponent } from './scene-3d.component';
import { yflowsErModel } from './er-model.fixture';
import { heldRouteSteps, lastCallOf, routeStepsProvider } from './route-steps-harness';
import * as routeStepsToken from './route-steps-token';
import { SCENE_3D_STYLES } from './scene-3d.styles';
import { VIEW_H, VIEW_W, clickBox, installSceneGl, stubFrames, stubMotion, stubSceneSize, traces } from './scene-test-harness';

const undo: (() => void)[] = [];
const PICK = 'Phase';
const EN = JSON.parse(readFileSync(`${process.cwd()}/public/assets/i18n/en.json`, 'utf8')) as Record<string, string>;
const STEP_MARK = 'data-model:route-step', PROGRESS_MARK = 'data-model:route-progress';
/** A plane keeps this many lines in an early step. */
const EARLY_LINES = 5;

/** The scene under reduced motion (each step is drawn at once), the held host, and the animation frames held by the spec. */
function mount() {
  installSceneGl();
  undo.push(stubMotion(true));
  const frames = stubFrames();
  undo.push(frames.undo);
  const held = heldRouteSteps();
  TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule({ translation: { en: EN } })], providers: [routeStepsProvider(held.host)] });
  const fixture = TestBed.createComponent(Scene3dComponent);
  fixture.componentRef.setInput('model', yflowsErModel());
  fixture.detectChanges();
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement, held, frames };
}

/** Every mark and clear asked of the page's `performance`, kept in a log, its clock kept. */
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
/** Whether the scene says its lines are still routed (its snapshot, V8). */
const routingNow = (fixture: { componentInstance: Scene3dComponent }): boolean => fixture.componentInstance.snapshot().routing;
const routedKeys = (el: HTMLElement): string[] => traces(el).filter((t) => t.dataset['route'] === '1').map((t) => t.dataset['pair']!).sort();
const keysOf = (plane: RoutedPlane): string[] => plane.edges.filter((e) => (plane.paths.get(e.key)?.length ?? 0) >= 2).map((e) => e.key).sort();
/** The plane cut to its first `n` lines. */
const cut = (plane: RoutedPlane, n: number): RoutedPlane => {
  const keep = new Set(keysOf(plane).slice(0, n));
  return { ...plane, edges: plane.edges.filter((e) => keep.has(e.key)), paths: new Map([...plane.paths].filter(([k]) => keep.has(k))) };
};
/** A plane whose lines cannot be read: turning it into lines throws, so a step that is converted without being drawn fails the case. */
const poisoned = (plane: RoutedPlane): RoutedPlane => ({ ...plane, get edges(): never { throw new Error('a step that was not drawn was converted into lines'); } }) as RoutedPlane;

describe('a pick\'s routing is paced for the page (Q-1115, speed round)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H)); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  it('a pick routes once: a refocus whose plane and joins are the same asks the host nothing', () => {
    const { fixture, el, held } = mount();
    clickBox(el, PICK);
    fixture.detectChanges();
    expect(held.calls.length, 'premise: the pick asked the host once').toBe(1);
    // a kind switched off that the plane does not hold: the shown scene changes, the selection is brought forward again, the plane is what it was
    fixture.componentRef.setInput('hidden', new Set(['chrono']));
    fixture.detectChanges();
    expect(held.calls.length, 'a refocus with the same plane and joins routed the plane again').toBe(1);
  });

  it('steps that arrive within one frame are drawn as one, the newest; the older step is not converted', () => {
    const { fixture, el, held, frames } = mount();
    const log = recordMarks();
    clickBox(el, PICK);
    fixture.detectChanges();
    const call = lastCallOf(held), final = call.final();
    call.step(cut(final, EARLY_LINES));
    fixture.detectChanges();
    expect(routedKeys(el).length, 'the first step was not drawn as it arrived').toBeGreaterThan(0);
    call.step(poisoned(cut(final, EARLY_LINES * 2)));
    call.step(final, true);
    // the first frame comes before the paint of the step drawn as it arrived and takes nothing; the next one takes the newest
    frames.flush();
    frames.flush();
    fixture.detectChanges();
    expect(routedKeys(el), 'the lines drawn are not the newest step\'s').toEqual(keysOf(final));
    expect(marks(log, STEP_MARK), 'a step of the same frame was drawn besides the newest').toBe(2);
  });

  // The scene has no hairline (Q-1118, V6): the picked box's lines pulse until the router's first result, routing ends there, and the host's
  // progress keeps writing route-progress marks for the bench while later results are routed and held.
  it('progress with no new step writes a route-progress mark and no step mark, after the first result as before it', () => {
    const { fixture, el, held, frames } = mount();
    const log = recordMarks();
    clickBox(el, PICK);
    fixture.detectChanges();
    const call = lastCallOf(held);
    call.step(cut(call.final(), EARLY_LINES));
    frames.flush();
    fixture.detectChanges();
    const steps = marks(log, STEP_MARK), progress = marks(log, PROGRESS_MARK);
    expect(routingNow(fixture), 'the scene still says routing after the router\'s first result').toBe(false);
    call.progress(7);
    frames.flush();
    frames.flush();
    fixture.detectChanges();
    expect(marks(log, PROGRESS_MARK), 'the progress wrote no route-progress mark').toBe(progress + 1);
    expect(marks(log, STEP_MARK), 'progress with no new step wrote a route-step mark').toBe(steps);
  });

  it('the router\'s set-up progress before its first step (a place between -1 and 0) writes a route-progress mark while the scene says routing, and the first step ends it (Q-1115, perf round 4)', () => {
    const { fixture, el, held, frames } = mount();
    const log = recordMarks();
    clickBox(el, PICK);
    fixture.detectChanges();
    const call = lastCallOf(held);
    const progress = marks(log, PROGRESS_MARK);
    call.progress(-0.5);
    frames.flush();
    fixture.detectChanges();
    expect(routingNow(fixture), 'the scene does not say routing while the router sets up').toBe(true);
    expect(marks(log, PROGRESS_MARK), 'the set-up\'s progress wrote no route-progress mark').toBe(progress + 1);
    call.step(cut(call.final(), EARLY_LINES));
    frames.flush();
    fixture.detectChanges();
    expect(routingNow(fixture), 'the router\'s first result did not end the routing').toBe(false);
  });

  it('the routing host\'s chunk is loaded when the scene opens, so the first pick does not wait for its download', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule({ translation: { en: EN } })] });
    const ready = (routeStepsToken as unknown as { routeStepsReady?: () => boolean }).routeStepsReady;
    expect(typeof ready, 'the token module exports no routeStepsReady').toBe('function');
    const fixture = TestBed.createComponent(Scene3dComponent);
    fixture.componentRef.setInput('model', yflowsErModel());
    fixture.detectChanges();
    await vi.dynamicImportSettled();
    expect(ready!(), 'the host is not loaded after the scene opened').toBe(true);
  });

  it('a press restyles nothing: the grab cursor is the scene\'s only while a drag moves, never a state rule on the scene (a 120-type pick restyled the whole scene before its click)', () => {
    // a pointer state rule (:active, :hover) on the scene changes an inherited property on the root of every box and line at each press; the
    // keyboard's :focus-visible outline is the scene's own and does not change at a press
    const css = SCENE_3D_STYLES.replace(/\s+/g, ' ');
    expect(css.match(/\.scene[.:\s{]/g)?.length ?? 0, 'premise: the styles hold no rule on the scene to read').toBeGreaterThan(0);
    const stateRules = css.match(/\.scene:(active|hover)[^{]*\{/g) ?? [];
    expect(stateRules, 'a state rule on the scene restyles every box and line at a press').toEqual([]);
    const { fixture, el } = mount(), scene = el.querySelector<HTMLElement>('.scene')!;
    const at = { clientX: 200, clientY: 200, button: 0, buttons: 1, bubbles: true };
    scene.dispatchEvent(new MouseEvent('pointerdown', at));
    expect(scene.classList.contains('grabbing'), 'a press with no move shows the grab cursor').toBe(false);
    scene.dispatchEvent(new MouseEvent('pointermove', { ...at, clientX: 260, clientY: 240 }));
    fixture.detectChanges();
    expect(scene.classList.contains('grabbing'), 'a drag that moves shows no grabbing cursor').toBe(true);
    scene.dispatchEvent(new MouseEvent('pointerup', { ...at, clientX: 260, clientY: 240, buttons: 0 }));
    expect(scene.classList.contains('grabbing'), 'the grabbing cursor stays after the drag').toBe(false);
  });
});
