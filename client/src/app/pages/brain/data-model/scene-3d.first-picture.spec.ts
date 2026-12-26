/**
 * The first picture of a large space's scene (Q-1121): what it needs is made ready over several frames, and then it is drawn whole.
 *
 * What it prevents: a page that stands still once more after the wait for the places is over. The scene drew the face of every box, handed every
 * page of faces to the graphics and drew the picture in one frame, which held the page for as long as all of that took. Each case is a rule:
 * - a frame draws faces for no longer than a slice, or hands over one page of them, and never does both;
 * - nothing is drawn on the canvas until every face is ready: the reader never sees boxes without their words, and the mark that says the model is
 *   shown is written in the frame that draws it;
 * - the same holds for a new painter after Retry;
 * - a scene that places its boxes itself draws its picture in its first frame.
 *
 * The clock moves on by a fixed time for each face drawn, so a slice ends after the same face on every runner.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import type { ErModel } from '../../../core/er-model.types';
import type { GlRecord } from '../../../core/graph-cloud/fake-webgl2.fixture';
import { DATA_MODEL_MARKS } from './data-model-marks';
import { manyTypes } from './er-model-many.fixture';
import { sceneModelOf } from './er-scene-model';
import type { PlacedScene } from './placement-request';
import { routeStepsProvider, syncRouteSteps } from './route-steps-harness';
import { Scene3dComponent } from './scene-3d.component';
import { cloudOf, openingViewAt } from './scene-geometry';
import { canvasOf, endScene, installGpu, undo, type Gpu } from './scene-gl/scene-gl.harness.fixture';
import { VIEW, VIEW_H, VIEW_W, stubFrames, stubMotion, stubSceneSize } from './scene-test-harness';
import type { Vec3 } from './vec3';

/** What a face takes to draw by the spec's clock, and the longest a frame may draw faces for, ms. */
const A_FACE_MS = 5, A_SLICE_MS = 50;
/** A slice ends with the face that uses it up. */
const FACES_A_SLICE = A_SLICE_MS / A_FACE_MS + 1;
/** Enough types for the slices of faces, and enough for two pages of them. */
const SOME = 40, TWO_PAGES = 450;
/** A page of faces is square and this wide, px; the counts' digit strip is not. */
const PAGE_SIDE = 2048;
/** The boxes stand in a grid with room between them. */
const COLUMNS = 24, STEP_X = 260, STEP_Y = 170;
/** No opening of these sizes takes more frames than this. */
const FRAMES_AT_MOST = 400;

/** What one frame did: the faces it drew, the pages it handed over, and whether it drew on the scene's canvas and wrote the mark. */
interface Did { readonly faces: number; readonly pages: number; readonly drew: boolean; readonly shown: number }

/** `count` types with no relationship: the faces are what is looked at here. */
const typesAlone = (count: number): ErModel => ({ ...manyTypes(count), relationships: [] });

function placedInAGrid(model: ErModel): PlacedScene {
  const scene = sceneModelOf(model);
  const points = new Map<string, Vec3>(cloudOf(scene).map((n, i) => [n.id, [(i % COLUMNS) * STEP_X, Math.floor(i / COLUMNS) * STEP_Y, 0]]));
  return { scene, points, open: openingViewAt(scene, points, { turn: 0, tilt: 0, zoom: 1, px: 0, py: 0, fly: 0, fx: 0, fy: 0 }, VIEW) };
}

/** Counts the marks written that say the model is shown. */
function countShown(): () => number {
  const own = Object.getOwnPropertyDescriptor(performance, 'mark');
  let shown = 0;
  Object.defineProperty(performance, 'mark', { configurable: true, writable: true, value: (name: string) => { if (name === DATA_MODEL_MARKS.modelShown) shown++; } });
  undo.push(() => { if (own) Object.defineProperty(performance, 'mark', own); else delete (performance as unknown as Record<string, unknown>)['mark']; });
  return () => shown;
}

/** The scene on `model`, not run a frame yet, and `next()`: run the next frame and say what it did (null when none was asked for). */
function open(model: ErModel, placed: PlacedScene | null): { fixture: ComponentFixture<Scene3dComponent>; el: HTMLElement; gpu: Gpu; next: () => Did | null } {
  const frames = stubFrames(), gpu = installGpu();
  undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(true), frames.undo);
  // each face is cut out of its page once (`clip`), so the clips count the faces
  const faces = (): number => gpu.ctx2d.named('clip').length;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => 1000 + faces() * A_FACE_MS), shown = countShown();
  undo.push(() => clock.mockRestore());
  TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule()], providers: [routeStepsProvider(syncRouteSteps)] });
  const fixture = TestBed.createComponent(Scene3dComponent);
  fixture.componentRef.setInput('model', model);
  fixture.componentRef.setInput('placed', placed);
  fixture.detectChanges();
  const records = (): GlRecord[] => [...gpu.records.values()];
  const handedOver = new Set<object>();
  const newPages = (): number => {
    const fresh = records().flatMap((r) => [...r.textures.values()]).filter((t) => (t.source as HTMLCanvasElement).width === PAGE_SIDE && !handedOver.has(t));
    fresh.forEach((t) => handedOver.add(t));
    return fresh.length;
  };
  const draws = (): number => records().reduce((n, r) => n + r.draws.length, 0);
  const next = (): Did | null => {
    const before = { faces: faces(), draws: draws(), shown: shown() };
    if (!frames.flush()) return null;
    fixture.detectChanges();
    return { faces: faces() - before.faces, pages: newPages(), drew: draws() > before.draws, shown: shown() - before.shown };
  };
  return { fixture, el: fixture.nativeElement as HTMLElement, gpu, next };
}

/** The frames up to and with the one that draws the picture. */
function untilDrawn(next: () => Did | null): Did[] {
  const all: Did[] = [];
  while (all.length < FRAMES_AT_MOST) {
    const did = next();
    if (!did) break;
    all.push(did);
    if (did.drew) break;
  }
  expect(all.at(-1)?.drew, `no picture after ${all.length} frames`).toBe(true);
  return all;
}

const sum = (n: readonly number[]): number => n.reduce((a, b) => a + b, 0);

afterEach(() => endScene());

describe('the first picture of a scene whose places are there', () => {
  it('no frame draws faces for longer than a slice, and the picture comes whole, with its mark, once every face is ready', () => {
    const model = typesAlone(SOME), { next } = open(model, placedInAGrid(model));
    const did = untilDrawn(next);
    expect(Math.max(...did.map((d) => d.faces)), 'a frame drew faces for longer than a slice').toBeLessThanOrEqual(FACES_A_SLICE);
    expect(sum(did.map((d) => d.faces)), 'a face is missing from the picture, or was drawn twice').toBe(SOME);
    expect(did.map((d) => d.shown), 'the mark is not the drawn frame\'s, or not the only one').toEqual(did.map((d) => (d.drew ? 1 : 0)));
  });

  it('no frame hands over more than one page of faces', () => {
    const model = typesAlone(TWO_PAGES), { next } = open(model, placedInAGrid(model));
    const did = untilDrawn(next), pages = did.map((d) => d.pages);
    expect(sum(pages), 'premise: the faces take more than one page').toBeGreaterThan(1);
    expect(Math.max(...pages), 'a frame handed over several pages').toBe(1);
    expect(did.filter((d) => d.faces > 0 && d.pages > 0), 'a frame drew faces and handed a page over as well').toEqual([]);
  });

  it('a new painter after Retry is made ready the same way', () => {
    const model = typesAlone(SOME), { fixture, el, next } = open(model, placedInAGrid(model));
    untilDrawn(next);
    while (next()) { /* the scene comes to rest */ }
    const first = canvasOf(el);
    first!.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('.retry-btn')!.click();
    fixture.detectChanges();
    expect(canvasOf(el), 'premise: Retry made a new canvas').not.toBe(first);
    const did = untilDrawn(next);
    expect(Math.max(...did.map((d) => d.faces)), 'a frame after Retry drew faces for longer than a slice').toBeLessThanOrEqual(FACES_A_SLICE);
    expect(sum(did.map((d) => d.faces)), 'a face is missing from the picture after Retry').toBe(SOME);
  });
});

describe('the first picture of a scene that places its boxes itself', () => {
  it('is drawn in the first frame', () => {
    const { next } = open(typesAlone(SOME), null);
    expect(untilDrawn(next)).toEqual([{ faces: SOME, pages: 1, drew: true, shown: 1 }]);
  });
});
