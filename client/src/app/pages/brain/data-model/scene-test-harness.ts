/**
 * What the Data model scene's specs share (D-96, rows C2 to C4): a scene element of a known size (jsdom lays nothing out), the reader's motion
 * preference, the scene mounted on the y-flows model, and the numbers the scene writes on its elements read back.
 *
 * ## What it prevents
 *
 * Three specs each stubbing the layout their own way, so one of them measures a scene of another size than it computes the expected view for.
 */
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import { rotateToScene, rotateToView, type Vec3 } from '../../../core/diagram-layout';
import type { ErModel } from '../../../core/er-model.types';
import { Scene3dComponent } from './scene-3d.component';
import { yflowsErModel } from './er-model.fixture';
import { sceneModelOf } from './er-scene-model';
import { openingView, perspectiveScale, placeScene, type Camera, type Viewport } from './scene-geometry';
import { HALF } from './vec3';
import { routeStepsProvider, syncRouteSteps } from './route-steps-harness';
import { setSceneHook } from './scene-hook';
import { GlRecord, fakeGl } from '../../../core/graph-cloud/fake-webgl2.fixture';
import { install2d, type Ctx2dRecord } from '../../../core/graph-cloud/fake-2d.fixture';
import { createScenePainter } from './scene-gl/painter';
import { createFaceAtlas } from './scene-gl/face-texture';
import { FrameWriter } from './scene-gl/frame-writer';
import { ScenePick } from './scene-gl/pick';
import { provideSceneGl } from './scene-gl/scene-gl-modules';
import { createSceneFrame, type SceneFrame } from './scene-gl/scene-frame';

// the painter and the face atlas are a lazy chunk in the app; a spec's scene starts on the same turn, so the specs hand it the modules they import
provideSceneGl({ createScenePainter, createFaceAtlas, createSceneFrame, FrameWriter, ScenePick });

/** The size the specs give the scene, px. */
export const VIEW_W = 1280, VIEW_H = 760;
export const VIEW: Viewport = { width: VIEW_W, height: VIEW_H };

/** The scene element measures w x h; returns the undo. jsdom defines both on Element.prototype; the stubs shadow them on HTMLElement.prototype. */
export function stubSceneSize(w: number, h: number): () => void {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get() { return (this as HTMLElement).classList?.contains('scene') ? w : 0; } });
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get() { return (this as HTMLElement).classList?.contains('scene') ? h : 0; } });
  return () => { delete proto['clientWidth']; delete proto['clientHeight']; };
}

/** The reader asks for reduced motion, or not, as a browser answers `matchMedia`; returns the undo. */
export function stubMotion(reduced: boolean): () => void {
  const w = window as unknown as Record<string, unknown>, before = w['matchMedia'];
  w['matchMedia'] = (query: string) => ({ matches: reduced && query.includes('reduce'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined });
  return () => { if (before === undefined) delete w['matchMedia']; else w['matchMedia'] = before; };
}

/**
 * The animation frames are held by the spec: `flush()` runs every callback asked for since the last flush and returns how many ran, `queued()` how
 * many wait. The scene's own motion is off (`stubMotion(true)`), so what waits here is its per-frame work (size changes, pointer moves). Undo with `undo()`.
 */
export function stubFrames(): { flush: () => number; queued: () => number; undo: () => void } {
  const g = globalThis as unknown as Record<string, unknown>, before = { raf: g['requestAnimationFrame'], caf: g['cancelAnimationFrame'] };
  const waiting = new Map<number, () => void>();
  let next = 0;
  g['requestAnimationFrame'] = (cb: () => void): number => { waiting.set(++next, cb); return next; };
  g['cancelAnimationFrame'] = (id: number): void => { waiting.delete(id); };
  return {
    flush: () => { const run = [...waiting.values()]; waiting.clear(); run.forEach((cb) => cb()); return run.length; },
    queued: () => waiting.size,
    undo: () => { g['requestAnimationFrame'] = before.raf; g['cancelAnimationFrame'] = before.caf; },
  };
}

/** The scene on the y-flows model, its lines routed by the real router at once (`syncRouteSteps`), so a pick's routes are read straight after it. */
export function mountScene(model: ErModel = yflowsErModel()): { fixture: ComponentFixture<Scene3dComponent>; el: HTMLElement } {
  installSceneGl();
  TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule()], providers: [routeStepsProvider(syncRouteSteps)] });
  const fixture = TestBed.createComponent(Scene3dComponent);
  fixture.componentRef.setInput('model', model);
  fixture.detectChanges();
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement };
}

let glInstalled = false;
/**
 * The scene draws on a WebGL2 canvas (Q-1118): jsdom has none, so every canvas of the spec file answers the shared fake WebGL2 context and a
 * recording 2D context (the face atlas draws with it), and the scene renders its test hook (scene-hook.ts), which the readers below read. Once
 * per spec file; a spec that installs its own fakes on top (scene-gl.harness.fixture.ts) undoes to these.
 */
export function installSceneGl(): void {
  setSceneHook(true);
  if (glInstalled) return;
  glInstalled = true;
  faces = install2d(() => fakeGl(new GlRecord())).rec;
}
let faces: Ctx2dRecord | null = null;
/** The words the face atlas drew on the boxes' faces so far in this spec file (the recording 2D context's `fillText` calls). */
export const faceTexts = (): string[] => faces?.texts() ?? [];

/**
 * The numeric frame the scene last drew (Q-1118): what the painter was handed, for the specs whose rule is about the drawing itself (faces,
 * depths, the count's place). Written on every paint and on every `snapshot()`.
 */
export function frameOf(fixture: ComponentFixture<Scene3dComponent>): SceneFrame {
  (fixture.componentInstance as unknown as { snapshot(): unknown }).snapshot();
  return (fixture.componentInstance as unknown as { glFrame: SceneFrame }).glFrame;
}

export const num = (e: Element, k: string): number => Number((e as HTMLElement).dataset[k]);
/** The drawn boxes, as the test hook lists them (one item each, with the numbers the CSS 3D page wrote on its boxes). */
export const cards = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('.scene-hook [data-box]')];
export const cardOf = (el: HTMLElement, id: string): HTMLElement => cards(el).find((c) => c.dataset['node'] === id)!;
/** The drawn lines, as the test hook lists them. */
export const traces = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('.scene-hook [data-line]')];
export const traceOf = (el: HTMLElement, key: string): HTMLElement => traces(el).find((t) => t.dataset['pair'] === key)!;

/** A press and release of the left button at (x, y) on the scene's canvas, as a reader's click arrives (the canvas lies at the page's origin in jsdom). */
export function clickAt(el: HTMLElement, x: number, y: number): void {
  const target = el.querySelector<HTMLElement>('canvas') ?? el.querySelector<HTMLElement>('.scene')!;
  target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, buttons: 1, clientX: x, clientY: y }));
  target.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, buttons: 0, clientX: x, clientY: y }));
}
/** The pointer moves to (x, y) on the scene's canvas, no button down. */
export function hoverAt(el: HTMLElement, x: number, y: number): void {
  const target = el.querySelector<HTMLElement>('canvas') ?? el.querySelector<HTMLElement>('.scene')!;
  target.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, buttons: 0, clientX: x, clientY: y }));
}
/** Where the pick answers a hook item (its data-at-x, data-at-y); fails by name when it is drawn nowhere on top. */
export function atOf(item: HTMLElement | undefined, what: string): [number, number] {
  const x = item?.dataset['atX'], y = item?.dataset['atY'];
  if (x === undefined || y === undefined) throw new Error(`${what} is drawn nowhere the pick answers it: ${JSON.stringify({ ...item?.dataset })}`);
  return [Number(x), Number(y)];
}
/** Click box `id` where the pick answers it, as a reader clicks a box on the canvas. */
export function clickBox(el: HTMLElement, id: string): void { const [x, y] = atOf(cardOf(el, id), `box ${id}`); clickAt(el, x, y); }
/** Click line `key` where it is drawn on top. */
export function clickLine(el: HTMLElement, key: string): void { const [x, y] = atOf(traceOf(el, key), `line ${key}`); clickAt(el, x, y); }

/** The camera as the scene reports it (the test hook's camera item). */
export function camOf(el: HTMLElement): Camera {
  const w = el.querySelector<HTMLElement>('.scene-hook [data-camera]')!;
  const n = (k: string): number => Number(w.dataset[k] ?? 0);
  return { turn: n('turn'), tilt: n('tilt'), zoom: n('zoom'), px: n('px'), py: n('py'), fly: n('fly'), fx: n('fx'), fy: n('fy') };
}

/** The scene's model, each box's home and the opening view, as the scene computes them for the y-flows model in the specs' view. */
export function expectedScene(): { scene: ReturnType<typeof sceneModelOf>; home: Map<string, Vec3>; open: Camera } {
  const scene = sceneModelOf(yflowsErModel()), home = placeScene(scene);
  return { scene, home, open: openingView(scene, home, VIEW) };
}

/** Where a box's centre stands in the volume, as the hook writes it (data-wx, data-wy, data-wz). */
export function pointOf(card: HTMLElement): Vec3 {
  return [num(card, 'wx'), num(card, 'wy'), num(card, 'wz')];
}

/** Where a scene point is drawn on the screen by a camera, and its view depth. */
export function project(p: Vec3, c: Camera, view: Viewport = VIEW): { x: number; y: number; z: number } {
  const v = rotateToView(p, c.turn, c.tilt), z = v[2] + (c.fly ?? 0), s = perspectiveScale(z);
  return { x: view.width * HALF + c.px + (v[0] + (c.fx ?? 0)) * s * c.zoom, y: view.height * HALF + c.py + (v[1] + (c.fy ?? 0)) * s * c.zoom, z };
}

/** The scene point drawn at the view's centre at view depth 0 for a camera. */
export function pointUnderCentre(c: Camera): Vec3 {
  return rotateToScene([-c.px / c.zoom - (c.fx ?? 0), -c.py / c.zoom - (c.fy ?? 0), -(c.fly ?? 0)], c.turn, c.tilt);
}

