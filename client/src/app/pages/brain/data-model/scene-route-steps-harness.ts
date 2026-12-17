/**
 * What the four scene-3d.route-steps spec files share (Q-1115): a scene mounted with a held routing host, its marks recorded, the faked clock
 * advanced, and readers of the lines it draws. Split out of one spec file that ran 113 s on CI, over the 60 s per-file budget.
 */
import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import type { RoutedPlane } from '../../../core/diagram-layout';
import type { ErModel } from '../../../core/er-model.types';
import { removeStored } from '../../../core/guarded-storage';
import { Scene3dComponent } from './scene-3d.component';
import { yflowsErModel } from './er-model.fixture';
import { FOCUS_MS, OPEN_MS } from './look-defaults';
import { DATA_MODEL_MARKS } from './data-model-marks';
import { heldRouteSteps, lastCallOf, routeStepsProvider, withoutKeys } from './route-steps-harness';
import { VIEW_H, VIEW_W, cards, clickBox, installSceneGl, stubMotion, stubSceneSize, traces } from './scene-test-harness';

export const undo: (() => void)[] = [];
export const PICK = 'Phase';
/** Layout B's timing: each shot runs 350 ms, the wave's last shot leaves at most 600 ms after the first; a morph runs 250 ms. */
export const SHOT_MS = 350, WAVE_MAX_MS = 600;
/** Long enough for any wave and morph to end. */
export const SETTLE_MS = 1500;
/** A frame of the faked clock, ms. */
export const FRAME_MS = 16;
/** Above this many lines only the picked box's lines carry an electron. */
export const ELECTRON_CAP = 40;
/** How many lines of each kind (the picked box's, the others') an early step of a large plane keeps. */
export const HALF_STEP = 5;
/** A plane of this many lines stays under the cap. */
export const SMALL_PLANE = 12;
export const EN = JSON.parse(readFileSync(`${process.cwd()}/public/assets/i18n/en.json`, 'utf8')) as Record<string, string>;
export const LANGS = ['en', 'de', 'pl'];
export const HELP_PREFERENCE = 'ythril.help';
export const STEP_MARK = 'data-model:route-step';
export const SETTLED = DATA_MODEL_MARKS.selectionSettled;

/** The y-flows model with one more type that holds records and has no join: it is drawn, and a pick on it has nothing to route. */
export const SOLO = 'Solo';
export const soloModel = (): ErModel => {
  const m = yflowsErModel();
  return { ...m, entityTypes: [...m.entityTypes, { type: SOLO, count: 5, declared: true, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0 } }] };
};

export function mount(reduced: boolean, model: ErModel = yflowsErModel()) {
  installSceneGl();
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
export function recordMarks(): string[] {
  const perf = globalThis.performance as unknown as Record<string, unknown>;
  const own = { mark: Object.getOwnPropertyDescriptor(perf, 'mark'), clearMarks: Object.getOwnPropertyDescriptor(perf, 'clearMarks') };
  const log: string[] = [];
  Object.defineProperty(perf, 'mark', { configurable: true, writable: true, value: (name: string) => { log.push(`mark ${name}`); } });
  Object.defineProperty(perf, 'clearMarks', { configurable: true, writable: true, value: (name?: string) => { log.push(`clear ${name}`); } });
  undo.push(() => { for (const k of ['mark', 'clearMarks'] as const) { const d = own[k]; if (d) Object.defineProperty(perf, k, d); else delete perf[k]; } });
  return log;
}
export const marks = (log: readonly string[], name: string): number => log.filter((l) => l === `mark ${name}`).length;

/** The keys drawn as routes now (in flight or settled). */
export const routedKeys = (el: HTMLElement): string[] => traces(el).filter((t) => t.dataset['route'] === '1').map((t) => t.dataset['pair']!).sort();
export const moving = (el: HTMLElement): string[] => traces(el).filter((t) => t.dataset['motion']).map((t) => t.dataset['pair']!);
export const electrons = (el: HTMLElement): string[] => traces(el).filter((t) => t.dataset['electron'] === '1').map((t) => t.dataset['pair']!);
export const keysOf = (plane: RoutedPlane): string[] => plane.edges.filter((e) => (plane.paths.get(e.key)?.length ?? 0) >= 2).map((e) => e.key).sort();
export const touchesPick = (key: string): boolean => key.split('|').includes(PICK);
export const lastCall = lastCallOf;

export async function tick(fixture: { detectChanges(): void }, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  fixture.detectChanges();
}

/** Mount with motion on, the opening finished, and Phase picked; the boxes are on their way. */
export async function pickWithMotion() {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
  const m = mount(false);
  await tick(m.fixture, OPEN_MS * 2);
  const log = recordMarks();
  clickBox(m.el, PICK);
  m.fixture.detectChanges();
  return { ...m, log, call: lastCall(m.held) };
}

/** The picked plane's final plane cut to `n` lines, the picked box's first. */
export function smallPlane(final: RoutedPlane, n: number): RoutedPlane {
  const keys = keysOf(final), keep = [...keys.filter(touchesPick), ...keys.filter((k) => !touchesPick(k))].slice(0, n);
  return withoutKeys(final, keys.filter((k) => !keep.includes(k)));
}

export const drawnPts = (el: HTMLElement): Map<string, string> =>
  new Map(traces(el).filter((t) => t.dataset['route'] === '1').map((t) => [t.dataset['pair']!, t.dataset['pts']!] as const));

/** The lines drawn (key to points) once `plane` has been the pick's only step and everything has settled, in a scene of its own; ends the scene before. */
export async function settledWith(plane: RoutedPlane): Promise<Map<string, string>> {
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
export function resize(fixture: { componentInstance: unknown; detectChanges(): void }, w: number, h: number): void {
  undo.push(stubSceneSize(w, h));
  (fixture.componentInstance as { measure(): void }).measure();
  fixture.detectChanges();
}

/** `reportError` is a spy for the test: a routing that failed is reported there and never thrown at the page. */
export function reportedErrors(): ReturnType<typeof vi.fn> {
  const g = globalThis as { reportError?: unknown }, before = g.reportError, spy = vi.fn();
  g.reportError = spy;
  undo.push(() => { if (before === undefined) delete g.reportError; else g.reportError = before; });
  return spy;
}

/** What the scene draws for each line now: the data it writes into the frame (its drawn route), by line key. */
export const viewsOf = (fixture: { componentInstance: unknown }): Map<string, unknown> =>
  new Map((fixture.componentInstance as { lineDraws(): { line: { key: string } }[] }).lineDraws().map((v) => [v.line.key, v] as const));

/** The pick's types other than `PICK`, in the scene's order. */
export const otherTypes = (el: HTMLElement): string[] => cards(el).map((c) => c.dataset['type']).filter((t): t is string => !!t && t !== PICK);

/** Each describe's own set-up and tear-down: a fresh module at the scene's size, everything stubbed undone after. */
export function sceneLifecycle(beforeEach: (fn: () => void) => void, afterEach: (fn: () => void) => void): void {
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H)); });
  afterEach(() => { while (undo.length) undo.pop()!(); vi.useRealTimers(); removeStored('local', HELP_PREFERENCE); });
}
