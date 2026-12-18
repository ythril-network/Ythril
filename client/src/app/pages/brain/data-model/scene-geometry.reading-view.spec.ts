/**
 * Where a reader zooms to keeps its boxes apart (Q-1120): the tab opens on the whole model, the reader presses `+` one step at a time until the
 * smallest name drawn is 7 px high, and there no two box fronts cover more than a quarter of the smaller one.
 *
 * - the walk is the bench's: `keyed('+')` from the opening view with the floor the scene gives it, until the smallest name of the boxes on screen
 *   (the name as it is painted, on the plane behind the front glass: `nameHeightPx`) reaches 7 px, or a step leaves the zoom where it was (the bound);
 * - the overlap is the bench's: of the boxes on screen (every box is drawn: the scene never fades a type under TYPE_MIN_OPACITY), the worst overlap of two front faces, each cut to the view, over the smaller one;
 * - both models the bench measures, at six viewports (the bench's four, 600x440 with a side panel open, 800x1000 tall); the opening's angle is the same at all six, and a second placement is the same as the first.
 *
 * What it prevents: boxes standing behind one another in depth, which the placement judges in its own preliminary view and the opening's angle
 * then shows covering each other (62 % and 28 % at the 7 px zoom on the bench's 120-type and y-flows spaces).
 */
import { describe, expect, it } from 'vitest';
import type { ErModel } from '../../../core/er-model.types';
import { bench120Model } from '../../../core/diagram-layout/bench-120-model.fixture';
import { keyed } from './camera';
import { yflowsErModel } from './er-model.fixture';
import { sceneModelOf, type SceneModel } from './er-scene-model';
import { OPEN_ZOOM_MIN, ZOOM_MAX } from './look-defaults';
import { UNSTACK_VIEW, drawScene, nameHeightPx, openingView, placeScene, type Camera, type Viewport } from './scene-geometry';
import type { Vec3 } from './vec3';

/** The bars of Q-1120: the smallest name a reader zooms to, px, and the most two box fronts may cover. */
const NAME_PX = 7, COVER_MAX = 0.25;
/** The bench's four viewports, then 600x440 (a side panel open) and 800x1000 (a tall view). */
const VIEWPORTS: readonly Viewport[] = [
  { width: 958, height: 440 }, { width: 1300, height: 700 }, { width: 700, height: 440 }, { width: 1600, height: 900 }, { width: 600, height: 440 }, { width: 800, height: 1000 },
];
const SLOW = 180_000;

/** The bench's 120-type space as the server would answer it: undeclared types of 20 records (one row each) and one relationship per pair. */
function benchErModel(): ErModel {
  const m = bench120Model();
  return {
    spaceId: 'bench', entityTypes: m.names.map((type) => ({ type, count: 20, declared: false, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0 } })),
    relationships: m.pairs.map(([from, to]) => ({ from, to, label: 'x', count: 1 })), danglingEdges: 0, truncated: null, totals: { entities: 0, edges: 0 },
  };
}

const MODELS: readonly (readonly [string, () => ErModel])[] = [['the bench 120-type model', benchErModel], ['the y-flows model', yflowsErModel]];

interface Reading { readonly open: Camera; readonly outside: readonly string[]; readonly steps: number; readonly outcome: 'done' | 'bound'; readonly zoom: number; readonly minName: number; readonly worst: number }

/** The boxes whose front face is not wholly inside the view at `cam`, each with the face's sides: the opening shows the whole model when there is none. */
function outsideOf(scene: SceneModel, home: ReadonlyMap<string, Vec3>, cam: Camera, view: Viewport): string[] {
  return drawScene(scene, home, cam, view).boxes
    .filter((b) => b.face.x - b.face.hw < 0 || b.face.x + b.face.hw > view.width || b.face.y - b.face.hh < 0 || b.face.y + b.face.hh > view.height)
    .map((b) => `${b.node.id} (x ${(b.face.x - b.face.hw).toFixed(1)}..${(b.face.x + b.face.hw).toFixed(1)}, y ${(b.face.y - b.face.hh).toFixed(1)}..${(b.face.y + b.face.hh).toFixed(1)})`);
}

/** The walk the bench takes, in numbers: from the opening view, `+` until the smallest name on screen is `NAME_PX`, and the worst front overlap there. */
function walk(scene: SceneModel, home: ReadonlyMap<string, Vec3>, view: Viewport): Reading {
  const open = openingView(scene, home, view);
  const read = (cam: Camera): { minName: number; worst: number } => {
    const drawn = drawScene(scene, home, cam, view).boxes
      .filter((b) => b.face.x + b.face.hw > 0 && b.face.x - b.face.hw < view.width && b.face.y + b.face.hh > 0 && b.face.y - b.face.hh < view.height)
      .map((b) => ({ z: b.z, comp: b.comp, c: { l: Math.max(0, b.face.x - b.face.hw), r: Math.min(view.width, b.face.x + b.face.hw), t: Math.max(0, b.face.y - b.face.hh), b: Math.min(view.height, b.face.y + b.face.hh) } }));
    let worst = 0;
    for (let i = 0; i < drawn.length; i++) for (let k = i + 1; k < drawn.length; k++) {
      const a = drawn[i]!.c, c = drawn[k]!.c, ox = Math.min(a.r, c.r) - Math.max(a.l, c.l), oy = Math.min(a.b, c.b) - Math.max(a.t, c.t);
      if (ox > 0 && oy > 0) worst = Math.max(worst, (ox * oy) / Math.min((a.r - a.l) * (a.b - a.t), (c.r - c.l) * (c.b - c.t)));
    }
    return { minName: Math.min(...drawn.map((b) => nameHeightPx(b.z, b.comp, cam.zoom))), worst };
  };
  const outside = outsideOf(scene, home, open, view);
  let cam = open, steps = 0, r = read(cam);
  for (;;) {
    if (r.minName >= NAME_PX) return { open, outside, steps, outcome: 'done', zoom: cam.zoom, ...r };
    const next = keyed(cam, '+', false, Math.min(OPEN_ZOOM_MIN, open.zoom))!;
    if (next.zoom === cam.zoom) return { open, outside, steps, outcome: 'bound', zoom: cam.zoom, ...r };
    cam = next; steps++; r = read(cam);
  }
}

describe('where a reader zooms to (Q-1120)', () => {
  it('the angle is searched for the first of the six viewports, which is the one the bench opens on', () => {
    expect(UNSTACK_VIEW).toEqual(VIEWPORTS[0]);
  });

  for (const [name, build] of MODELS) {
    const scene = sceneModelOf(build()), home = placeScene(scene);
    const readings = VIEWPORTS.map((view) => ({ view, reading: walk(scene, home, view) }));

    for (const { view, reading } of readings) {
      it(`${name}, ${view.width}x${view.height}: the walk reaches a ${NAME_PX} px name before the zoom bound, and no two box fronts there cover over ${COVER_MAX * 100} %`, () => {
        const where = `after ${reading.steps} steps at zoom ${reading.zoom.toFixed(4)} (bound ${ZOOM_MAX}), smallest name ${reading.minName.toFixed(2)} px`;
        expect(reading.outcome, `the walk stopped at the zoom bound: ${where}`).toBe('done');
        expect(reading.worst, `the worst overlap of two box fronts, ${where}`).toBeLessThanOrEqual(COVER_MAX);
      }, SLOW);
    }

    for (const { view, reading } of readings) {
      it(`${name}, ${view.width}x${view.height}: the opening shows every box, whole, inside the view (the tab opens on the whole model)`, () => {
        expect(reading.outside, `boxes not wholly inside ${view.width}x${view.height} at the opening (zoom ${reading.open.zoom.toFixed(4)}, bound ${OPEN_ZOOM_MIN})`).toEqual([]);
      }, SLOW);
    }

    it(`${name}: the opening's angle is the same at all six viewports`, () => {
      const angles = readings.map(({ view, reading }) => `${view.width}x${view.height}: turn ${reading.open.turn}, tilt ${reading.open.tilt}`);
      expect(new Set(readings.map(({ reading }) => `${reading.open.turn},${reading.open.tilt}`)).size, angles.join('; ')).toBe(1);
    }, SLOW);

    it(`${name}: a second placement of the same model puts every box where the first did`, () => {
      expect([...placeScene(scene)]).toEqual([...home]);
    }, SLOW);
  }
});
