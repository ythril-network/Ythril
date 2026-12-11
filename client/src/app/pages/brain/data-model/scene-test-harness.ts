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
import { Scene3dComponent } from './scene-3d.component';
import { yflowsErModel } from './er-model.fixture';
import { sceneModelOf } from './er-scene-model';
import { openingView, perspectiveScale, placeScene, type Camera, type Viewport } from './scene-geometry';
import { HALF } from './vec3';
import { routeStepsProvider, syncRouteSteps } from './route-steps-harness';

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
export function mountScene(): { fixture: ComponentFixture<Scene3dComponent>; el: HTMLElement } {
  TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule()], providers: [routeStepsProvider(syncRouteSteps)] });
  const fixture = TestBed.createComponent(Scene3dComponent);
  fixture.componentRef.setInput('model', yflowsErModel());
  fixture.detectChanges();
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement };
}

export const num = (e: Element, k: string): number => Number((e as HTMLElement).dataset[k]);
export const cards = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('.world .card')];
export const cardOf = (el: HTMLElement, id: string): HTMLElement => cards(el).find((c) => c.dataset['node'] === id)!;
export const traces = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('.trace[data-pair]:not(.self)')];
export const traceOf = (el: HTMLElement, key: string): HTMLElement => traces(el).find((t) => t.dataset['pair'] === key)!;

/** The camera as the world writes it. */
export function camOf(el: HTMLElement): Camera {
  const w = el.querySelector<HTMLElement>('.world')!;
  const n = (k: string): number => Number(w.dataset[k] ?? 0);
  return { turn: n('turn'), tilt: n('tilt'), zoom: n('zoom'), px: n('px'), py: n('py'), fly: n('fly'), fx: n('fx'), fy: n('fy') };
}

/** The scene's model, each box's home and the opening view, as the scene computes them for the y-flows model in the specs' view. */
export function expectedScene(): { scene: ReturnType<typeof sceneModelOf>; home: Map<string, Vec3>; open: Camera } {
  const scene = sceneModelOf(yflowsErModel()), home = placeScene(scene);
  return { scene, home, open: openingView(scene, home, VIEW) };
}

/** Where a box's centre stands in the volume, read from its transform (`translate3d(x, y, z)` first). */
export function pointOf(card: HTMLElement): Vec3 {
  const m = /translate3d\((-?[\d.]+)px, (-?[\d.]+)px, (-?[\d.]+)px\)/.exec(card.style.transform), GX = 1, GY = 2, GZ = 3;
  return m ? [Number(m[GX]), Number(m[GY]), Number(m[GZ])] : [NaN, NaN, NaN];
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

