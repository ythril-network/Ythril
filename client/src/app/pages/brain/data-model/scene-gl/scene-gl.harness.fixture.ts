/**
 * What the WebGL2 scene's specs share (Q-1118): canvases that answer a fake WebGL2 context (one record per canvas) and a recording 2D context,
 * the scene mounted on the y-flows model with a held routing host, and the reader of what the scene draws.
 *
 * The reader is the scene's `snapshot()` (V8: a synchronous report of every drawn box and line with its states and the painter's own measures,
 * current every frame). Its shape below is the contract these specs hold the build to; the plan names the method and its contents (states sel,
 * end, hit, hit-current, focused, hover, visible; each box's front-face rectangle), and these specs add the drawn line look (width, opacity,
 * colour role) and a point on each line where it is drawn on top, so a spec can hover it.
 *
 * `linesNow` falls back to the CSS 3D page's own line elements while no snapshot exists, so a spec of a routing rule fails on the unchanged scene
 * for that rule (its lines move at once), not only for the missing reader.
 */
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
import { getTranslocoModule } from '../../../../testing/transloco-testing';
import { GlRecord, fakeGl } from '../../../../core/graph-cloud/fake-webgl2.fixture';
import { install2d, type Ctx2dRecord } from '../../../../core/graph-cloud/fake-2d.fixture';
import type { ErModel } from '../../../../core/er-model.types';
import { Scene3dComponent } from '../scene-3d.component';
import { yflowsErModel } from '../er-model.fixture';
import { LOOK } from '../look-defaults';
import { heldRouteSteps, routeStepsProvider } from '../route-steps-harness';
import { stubMotion, stubSceneSize, VIEW_H, VIEW_W } from '../scene-test-harness';

export const EN = JSON.parse(readFileSync(`${process.cwd()}/public/assets/i18n/en.json`, 'utf8')) as Record<string, string>;
export const words = (lang: string): Record<string, string> =>
  JSON.parse(readFileSync(`${process.cwd()}/public/assets/i18n/${lang}.json`, 'utf8')) as Record<string, string>;
export const LANGS = ['en', 'de', 'pl'] as const;

/** A line's width at rest, CSS px: the look's width, never under 0.9 (scene-3d.component.ts:61, :264). */
export const REST_LINE_PX = Math.max(LOOK.lineWidth, 0.9);
/** The picked box of the specs: the y-flows model's most joined type. */
export const PICK = 'Phase';

export interface SnapBox {
  readonly id: string;
  /** The front face's rectangle on the scene, CSS px. */
  readonly x: number; readonly y: number; readonly w: number; readonly h: number;
  /** The opacity drawn now (the hover fade included). */
  readonly opacity: number;
  /** The width of the hover border drawn around it, CSS px; 0 for none. */
  readonly border: number;
  readonly sel: boolean; readonly end: boolean; readonly hit: boolean; readonly hitCurrent: boolean;
  readonly focused: boolean; readonly hover: boolean; readonly visible: boolean;
}
export interface SnapLine {
  readonly key: string; readonly a: string; readonly b: string;
  /** Drawn width, CSS px, and opacity now (a pulse included). */
  readonly width: number; readonly opacity: number;
  /** The colour it is drawn in, by role: the rest colour, the selection's accent, or the hover colour. */
  readonly colour: 'rest' | 'accent' | 'hover';
  readonly hover: boolean;
  /** Drawn as a route (not a straight line), its points as today's `data-pts`, and its motion (shoot, morph, crossfade) or null. */
  readonly route: boolean; readonly pts: string; readonly motion: string | null;
  /** A point on the scene, CSS px, where the line is drawn on top (the pick takes it there); null when it is drawn nowhere on top. */
  readonly at: readonly [number, number] | null;
}
export interface SceneSnapshot {
  readonly boxes: readonly SnapBox[];
  readonly lines: readonly SnapLine[];
  /** The routing is still drawing its first lines (the status says so). */
  readonly routing: boolean;
  /** A routed result is held until the scene is still (D6). */
  readonly held: boolean;
}

/** Every canvas's fake WebGL2 record, by canvas, in the order the canvases were asked; `webgl` false makes every ask answer null. */
export interface Gpu { readonly records: Map<HTMLCanvasElement, GlRecord>; readonly asked: HTMLCanvasElement[]; webgl: boolean; readonly ctx2d: Ctx2dRecord; prepare?: (rec: GlRecord) => void }

export const undo: (() => void)[] = [];

export function installGpu(): Gpu {
  const gpu: Gpu = { records: new Map(), asked: [], webgl: true, ctx2d: undefined as unknown as Ctx2dRecord };
  const { rec, undo: off } = install2d((canvas) => {
    gpu.asked.push(canvas);
    if (!gpu.webgl) return null;
    let r = gpu.records.get(canvas);
    if (!r) { r = new GlRecord(); gpu.prepare?.(r); gpu.records.set(canvas, r); }
    return fakeGl(r);
  });
  (gpu as { ctx2d: Ctx2dRecord }).ctx2d = rec;
  undo.push(off);
  return gpu;
}

/** The scene at the specs' size, on `model`, motion as asked, routed through a held host; fake GPU contexts installed first. */
export function mountGl(reduced: boolean, model: ErModel = yflowsErModel(), gpu: Gpu = installGpu()) {
  undo.push(stubSceneSize(VIEW_W, VIEW_H));
  undo.push(stubMotion(reduced));
  const held = heldRouteSteps();
  TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule({ translation: { en: EN } })], providers: [routeStepsProvider(held.host)] });
  const fixture = TestBed.createComponent(Scene3dComponent);
  fixture.componentRef.setInput('model', model);
  fixture.detectChanges();
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement, held, gpu };
}

export function endScene(): void {
  while (undo.length) undo.pop()!();
  vi.useRealTimers();
  TestBed.resetTestingModule();
}

export function fakeClock(): void {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date', 'setTimeout', 'clearTimeout'] });
}

export async function tick(fixture: { detectChanges(): void }, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  fixture.detectChanges();
}

/** The scene's report of what it draws, or null while it has none. */
export function snap(fixture: ComponentFixture<Scene3dComponent>): SceneSnapshot | null {
  const s = (fixture.componentInstance as unknown as { snapshot?: () => SceneSnapshot }).snapshot;
  return typeof s === 'function' ? s.call(fixture.componentInstance) : null;
}

/** The scene's canvas (the one the painter draws on). */
export const canvasOf = (el: HTMLElement): HTMLCanvasElement | null => el.querySelector('canvas');
/** The scene host: what takes the wheel and keys today and after. */
export const sceneOf = (el: HTMLElement): HTMLElement => el.querySelector<HTMLElement>('.scene')!;

/** The pointer moves to (x, y) on the scene, no button down. */
export function pointerTo(el: HTMLElement, x: number, y: number): void {
  const target = canvasOf(el) ?? sceneOf(el);
  target.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: y, buttons: 0 }));
}
export function pointerLeave(el: HTMLElement): void {
  (canvasOf(el) ?? sceneOf(el)).dispatchEvent(new MouseEvent('pointerleave', { bubbles: false }));
}
/** The wheel turns once over the scene: the camera moves. */
export function wheel(el: HTMLElement): void {
  sceneOf(el).dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40, clientX: VIEW_W / 2, clientY: VIEW_H / 2 }));
}

/** The lines drawn now, by key: from the snapshot, else (the unchanged scene) from its line elements. */
export function linesNow(fixture: ComponentFixture<Scene3dComponent>, el: HTMLElement): Map<string, { route: boolean; pts: string; motion: string | null; opacity: number }> {
  const s = snap(fixture);
  if (s) return new Map(s.lines.map((l) => [l.key, { route: l.route, pts: l.pts, motion: l.motion, opacity: l.opacity }] as const));
  return new Map([...el.querySelectorAll<HTMLElement>('.trace[data-pair]:not(.self)')].map((t) => {
    const seg = t.querySelector<HTMLElement>('.seg');
    const op = Number(t.style.opacity || seg?.style.opacity || '1');
    return [t.dataset['pair']!, { route: t.dataset['route'] === '1', pts: t.dataset['pts'] ?? '', motion: t.dataset['motion'] ?? null, opacity: op }] as const;
  }));
}

/** The routed lines' points now, by key. */
export const routedPts = (fixture: ComponentFixture<Scene3dComponent>, el: HTMLElement): Map<string, string> =>
  new Map([...linesNow(fixture, el)].filter(([, l]) => l.route).map(([k, l]) => [k, l.pts] as const));

export const touches = (key: string, id: string): boolean => key.split('|').includes(id);

/** Pick a type as the tab does: by writing the scene's selection. */
export function pickType(fixture: ComponentFixture<Scene3dComponent>, id: string): void {
  fixture.componentRef.setInput('selection', { kind: 'type', id });
  fixture.detectChanges();
}
