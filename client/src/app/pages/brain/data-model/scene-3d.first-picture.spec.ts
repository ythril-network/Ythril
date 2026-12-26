/**
 * The first picture of a large space's scene (Q-1121): what it needs is made ready over several turns of the page, and then it is drawn whole.
 *
 * What it prevents: a page that stands still once more after the wait for the places is over. The scene drew the face of every box, handed every
 * page of faces to the graphics and drew the picture in one frame, which held the page for as long as all of that took; and a slice of faces in every
 * frame shared that frame with a part of a list. Each case is a rule:
 * - a turn draws faces for no longer than a slice, or hands over one page of them, and never does both; a frame does neither;
 * - nothing is drawn on the canvas until every face is ready: the reader never sees boxes without their words, and the mark that says the model is
 *   shown is written in the frame that draws it;
 * - while no turn comes, the scene waits and asks for no frame;
 * - the same holds for a new painter after Retry;
 * - a scene that is gone takes no turn, and a failure inside a turn shows the failed state;
 * - a scene that places its boxes itself draws its picture in its first frame and asks for no turn.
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
import { TurnRow } from './turn-row';
import { heldTurns } from './turn-row.fixture';
import type { Vec3 } from './vec3';

/** What a face takes to draw by the spec's clock, and the longest a turn may draw faces for, ms. */
const A_FACE_MS = 5, A_SLICE_MS = 25;
/** A slice ends with the face that uses it up. */
const FACES_A_SLICE = A_SLICE_MS / A_FACE_MS + 1;
/** Enough types for the slices of faces, and enough for two pages of them. */
const SOME = 40, TWO_PAGES = 450;
/** A page of faces is square and this wide, px; the counts' digit strip is not. */
const PAGE_SIDE = 2048;
/** The boxes stand in a grid with room between them. */
const COLUMNS = 24, STEP_X = 260, STEP_Y = 170;
/** No opening of these sizes takes more turns and frames than this. */
const STEPS_AT_MOST = 400;

/** What one turn or one frame did: the faces it drew, the pages it handed over, and whether it drew on the scene's canvas and wrote the mark. */
interface Did { readonly by: 'turn' | 'frame'; readonly faces: number; readonly pages: number; readonly drew: boolean; readonly shown: number }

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

interface Opened {
  readonly fixture: ComponentFixture<Scene3dComponent>; readonly el: HTMLElement; readonly gpu: Gpu;
  /** Run the next turn, or the next frame, and say what it did; null when none was asked for. */
  turn(): Did | null; frame(): Did | null;
  /** The next of both: a turn that was asked for comes before the next frame. */
  next(): Did | null;
}

/** The scene on `model`, with no turn and no frame run yet. */
function open(model: ErModel, placed: PlacedScene | null): Opened {
  const frames = stubFrames(), gpu = installGpu(), turns = heldTurns();
  undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(true), frames.undo);
  // each face is cut out of its page once (`clip`), so the clips count the faces
  const faces = (): number => gpu.ctx2d.named('clip').length;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => 1000 + faces() * A_FACE_MS), shown = countShown();
  undo.push(() => clock.mockRestore());
  TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule()], providers: [routeStepsProvider(syncRouteSteps), turns.provider] });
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
  const step = (by: Did['by'], run: () => boolean) => (): Did | null => {
    const before = { faces: faces(), draws: draws(), shown: shown() };
    if (!run()) return null;
    if (!fixture.componentRef.hostView.destroyed) fixture.detectChanges();
    return { by, faces: faces() - before.faces, pages: newPages(), drew: draws() > before.draws, shown: shown() - before.shown };
  };
  const turn = step('turn', turns.run), frame = step('frame', () => frames.flush() > 0);
  return { fixture, el: fixture.nativeElement as HTMLElement, gpu, turn, frame, next: () => turn() ?? frame() };
}

/** The turns and frames up to and with the frame that draws the picture. */
function untilDrawn(next: () => Did | null): Did[] {
  const all: Did[] = [];
  while (all.length < STEPS_AT_MOST) {
    const did = next();
    if (!did) break;
    all.push(did);
    if (did.drew) break;
  }
  expect(all.at(-1)?.drew, `no picture after ${all.length} turns and frames`).toBe(true);
  return all;
}

const sum = (n: readonly number[]): number => n.reduce((a, b) => a + b, 0);
/** What a frame may not do ahead of the first picture, and in it. */
const madeInAFrame = (did: readonly Did[]): Did[] => did.filter((d) => d.by === 'frame' && d.faces + d.pages > 0);

afterEach(() => { endScene(); vi.restoreAllMocks(); });

describe('the first picture of a scene whose places are there', () => {
  it('no turn draws faces for longer than a slice, no frame draws any, and the picture comes whole, with its mark, once every face is ready', () => {
    const model = typesAlone(SOME), { next } = open(model, placedInAGrid(model));
    const did = untilDrawn(next);
    expect(Math.max(...did.map((d) => d.faces)), 'a turn drew faces for longer than a slice').toBeLessThanOrEqual(FACES_A_SLICE);
    expect(madeInAFrame(did), 'a frame drew faces or handed a page over, beside what else it holds').toEqual([]);
    expect(sum(did.map((d) => d.faces)), 'a face is missing from the picture, or was drawn twice').toBe(SOME);
    expect(did.map((d) => d.shown), 'the mark is not the drawn frame\'s, or not the only one').toEqual(did.map((d) => (d.drew ? 1 : 0)));
  });

  it('no turn hands over more than one page of faces', () => {
    const model = typesAlone(TWO_PAGES), { next } = open(model, placedInAGrid(model));
    const did = untilDrawn(next), pages = did.map((d) => d.pages);
    expect(sum(pages), 'premise: the faces take more than one page').toBeGreaterThan(1);
    expect(Math.max(...pages), 'a turn handed over several pages').toBe(1);
    expect(did.filter((d) => d.faces > 0 && d.pages > 0), 'a turn drew faces and handed a page over as well').toEqual([]);
  });

  it('while others have the turns it asks for no frame, and it goes on when its turn comes', () => {
    const model = typesAlone(SOME), { frame, next } = open(model, placedInAGrid(model)), waited: Did[] = [];
    for (let did = frame(); did && waited.length < STEPS_AT_MOST; did = frame()) waited.push(did);
    expect(waited.length, 'the scene asks for frame after frame while it waits').toBeLessThan(STEPS_AT_MOST);
    expect(waited.filter((d) => d.faces > 0 || d.drew), 'something was made or drawn without a turn').toEqual([]);
    expect(sum(untilDrawn(next).map((d) => d.faces))).toBe(SOME);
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
    expect(Math.max(...did.map((d) => d.faces)), 'a turn after Retry drew faces for longer than a slice').toBeLessThanOrEqual(FACES_A_SLICE);
    expect(madeInAFrame(did), 'a frame after Retry drew faces or handed a page over').toEqual([]);
    expect(sum(did.map((d) => d.faces)), 'a face is missing from the picture after Retry').toBe(SOME);
  });

  it('a scene that is gone draws no further face, and the turn it waited for goes to the next asker', () => {
    const model = typesAlone(SOME), { fixture, frame, turn, next } = open(model, placedInAGrid(model)), after: Did[] = [], other = vi.fn();
    frame();
    expect(turn()?.faces, 'premise: the scene is being made ready').toBeGreaterThan(0);
    fixture.destroy();
    TestBed.inject(TurnRow).ask(other);
    turn();
    expect(other, 'the scene that is gone used up a turn').toHaveBeenCalledTimes(1);
    for (let did = next(); did && after.length < STEPS_AT_MOST; did = next()) after.push(did);
    expect(after.filter((d) => d.faces + d.pages > 0 || d.drew)).toEqual([]);
  });

  it('a failure while the picture is made ready shows the failed state with Retry', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const model = typesAlone(SOME), { el, gpu, frame, turn } = open(model, placedInAGrid(model));
    frame();
    expect(el.querySelector('.retry-btn'), 'premise: nothing has failed yet').toBeNull();
    for (const record of gpu.records.values()) record.throwOn.add('texImage2D').add('texSubImage2D');
    for (let i = 0; turn() && i < STEPS_AT_MOST; i++) { /* up to the page that cannot be handed over */ }
    expect(el.querySelector('.retry-btn'), 'the scene stands empty and says nothing').not.toBeNull();
  });
});

describe('the first picture of a scene that places its boxes itself', () => {
  it('is drawn in the first frame', () => {
    const { frame, turn } = open(typesAlone(SOME), null);
    expect(untilDrawn(frame)).toEqual([{ by: 'frame', faces: SOME, pages: 1, drew: true, shown: 1 }]);
    expect(turn(), 'a small space asked for a turn').toBeNull();
  });
});
