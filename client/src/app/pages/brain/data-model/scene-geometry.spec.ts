/**
 * The kind boxes are placed after the types, as the green-lit mockup places them (D-96, row C2): a kind of record linking to a type never moves a
 * type (the types stand where they stand with no kind box drawn: the layout engine's own, then moved only by each other where they cover in the
 * opening's view); each kind box then stands clear of every box placed before it.
 */
import { describe, it, expect } from 'vitest';
import { MIN_APART_CARDS, MIN_APART_SLACK, placeTypes3d, rotateToScene, rotateToView } from '../../../core/diagram-layout';
import { sceneModelOf } from './er-scene-model';
import { READ_NAME_PX, cloudOf, drawScene, framing, nameHeightPx, openingView, placeScene, placeSceneCounted, readingZoom, ribbonFrame, type Cover, type CoverKey } from './scene-geometry';
import { FrameWriter } from './scene-gl/frame-writer';
import { NAME_FONT_PX } from './scene-gl/face-geometry';
import { FACE_PLANE } from './scene-gl/scene-frame';
import { createSceneFrame } from './scene-gl/painter';
import { QUAD_FLOATS } from '../../../core/webgl2/frame-sizes';
import { yflowsErModel } from './er-model.fixture';
import { manyTypes } from './er-model-many.fixture';
import { BOX_W, LOOK, TEXT_FLOOR_MAX, ZOOM_MAX } from './look-defaults';
import { cross, distance, dot, midpoint, sub, type Vec3 } from './vec3';

const VIEW = { width: 1280, height: 760 };
const CLOSE = 9;

describe('ribbonFrame', () => {
  const length = (v: Vec3): number => Math.hypot(...v);
  /** Three axes of length one, at right angles, right-handed (x cross y is z). */
  function expectFrame(f: ReturnType<typeof ribbonFrame>): void {
    for (const [name, v] of [['ex', f.ex], ['ey', f.ey], ['ez', f.ez]] as const) expect(length(v), `${name} is not a unit vector`).toBeCloseTo(1, CLOSE);
    for (const d of [dot(f.ex, f.ey), dot(f.ey, f.ez), dot(f.ez, f.ex)]) expect(d, 'the axes are not at right angles').toBeCloseTo(0, CLOSE);
    cross(f.ex, f.ey).forEach((v, k) => expect(v, 'the frame is left-handed').toBeCloseTo(f.ez[k]!, CLOSE));
  }

  it('lies along the segment, in its middle, as long as it, and turns its face to the viewer', () => {
    const a: Vec3 = [-120, 40, 30], b: Vec3 = [200, -60, -80], cam = { turn: 25, tilt: 14 };
    const f = ribbonFrame(a, b, cam), toViewer = rotateToScene([0, 0, 1], cam.turn, cam.tilt);
    expect(f.width).toBeCloseTo(distance(a, b), CLOSE);
    expect(f.at).toEqual(midpoint(a, b));
    sub(b, a).forEach((v, k) => expect(v / f.width, 'ex is not along the segment').toBeCloseTo(f.ex[k]!, CLOSE));
    expect(dot(f.ez, toViewer), 'the ribbon turns its back to the viewer').toBeGreaterThan(0);
    expectFrame(f);
  });

  it('a segment of no length still has a frame: along x, with no NaN', () => {
    const f = ribbonFrame([5, 5, 5], [5, 5, 5], { turn: 10, tilt: 10 });
    expect(f.width).toBe(0);
    expect(f.ex).toEqual([1, 0, 0]);
    expectFrame(f);
  });

  it('a segment seen end on (along the line of sight) has a frame, with no NaN', () => {
    const f = ribbonFrame([0, 0, 0], [0, 0, 300], { turn: 0, tilt: 0 });
    expect(f.ex.every(Number.isFinite) && f.ey.every(Number.isFinite) && f.ez.every(Number.isFinite), 'a NaN in the frame').toBe(true);
    expectFrame(f);
  });

  it('an upright segment seen from straight above or below (a quarter turn of tilt) still has a frame', () => {
    for (const tilt of [90, -90]) expectFrame(ribbonFrame([0, 0, 0], [0, 300, 0], { turn: 0, tilt }));
  });
});

describe('framing nothing', () => {
  it('gives a camera with a number in every field when no box is drawn (every type on the shelf)', () => {
    const f = framing([], 20, 12, VIEW);
    for (const [k, v] of Object.entries(f.cam)) expect(Number.isFinite(v), `${k} is ${v}`).toBe(true);
    expect([f.cam.turn, f.cam.tilt]).toEqual([20, 12]);
    const cover = f.cover();
    expect(Number.isFinite(cover.worst) && Number.isFinite(cover.sum)).toBe(true);
  });

  it('opens an empty scene on a camera with a number in every field', () => {
    const scene = sceneModelOf({ ...yflowsErModel(), entityTypes: [], relationships: [] });
    expect(cloudOf(scene)).toEqual([]);
    for (const [k, v] of Object.entries(openingView(scene, placeScene(scene), VIEW))) expect(Number.isFinite(v), `${k} is ${v}`).toBe(true);
  });

  it('says null at a key for an empty model exactly when its cover (none) ranks at or above the key', () => {
    const f = framing([], 20, 12, VIEW);
    expect(f.coverBelow([0, 0]), 'an empty model covers nothing: it ranks at the lowest key, not below it').toBeNull();
    expect(f.coverBelow([0, 1])).toEqual({ worst: 0, sum: 0 });
    expect(f.coverBelow([1, 0])).toEqual({ worst: 0, sum: 0 });
  });
});

describe('coverBelow (T-1)', () => {
  const PERCENT = 100;
  const keyOf = (c: Cover): CoverKey => [Math.round(c.worst * PERCENT), c.sum];
  const ranksAtOrAbove = (c: Cover, key: CoverKey): boolean => { const k = keyOf(c); return k[0] > key[0] || (k[0] === key[0] && k[1] >= key[1]); };
  const VIEWS: [number, number][] = [[-30, -10], [-20, 0], [-10, 10], [10, -10], [20, 5], [30, 15], [45, 0], [60, 20]];

  for (const [name, model] of [['the many-types model', manyTypes()], ['the y-flows-sized model', yflowsErModel()]] as const) {
    it(`is null exactly when cover() ranks at or above the key, and the full cover otherwise, on ${name}`, () => {
      const scene = sceneModelOf(model), home = placeScene(scene);
      const boxes = cloudOf(scene).map((n) => ({ p: home.get(n.id)!, h: n.height }));
      const covers = VIEWS.map(([turn, tilt]) => framing(boxes, turn, tilt, VIEW).cover());
      const keys: CoverKey[] = [[0, 0], [PERCENT, Number.POSITIVE_INFINITY], ...covers.map(keyOf), ...covers.map((c): CoverKey => [keyOf(c)[0], keyOf(c)[1] + 1e-6]), ...covers.map((c): CoverKey => [keyOf(c)[0] + 1, 0])];
      let nulls = 0, answers = 0;
      VIEWS.forEach(([turn, tilt], v) => {
        const f = framing(boxes, turn, tilt, VIEW), full = covers[v]!;
        for (const key of keys) {
          const got = f.coverBelow(key);
          if (ranksAtOrAbove(full, key)) { expect(got, `view ${turn}/${tilt}, key ${key.join(',')}: the cover ranks at or above it`).toBeNull(); nulls++; }
          else { expect(got, `view ${turn}/${tilt}, key ${key.join(',')}: the cover ranks below it`).toEqual(full); answers++; }
        }
      });
      expect(nulls, 'premise: some keys are met by a cover').toBeGreaterThan(0);
      expect(answers, 'premise: some keys are not').toBeGreaterThan(0);
    });
  }
});

describe('the depth fade', () => {
  /** The opacities of the first `types` type boxes, each `apart` px behind the one before it as the viewer sees them. */
  const opacities = (types: number, apart: number): number[] => {
    const model = yflowsErModel(), scene = sceneModelOf({ ...model, entityTypes: model.entityTypes.slice(0, types), relationships: [] });
    const home = new Map(cloudOf(scene).map((n, i): [string, Vec3] => [n.id, [i * BOX_W, 0, -i * apart]]));
    return drawScene(scene, home, { ...openingView(scene, home, VIEW), turn: 0, tilt: 0 }, VIEW).boxes.filter((b) => b.node.kind !== 'kind').map((b) => b.op);
  };

  it.each([
    ['the only type box', 1, 0, [LOOK.nearOpacity]],
    ['type boxes that stand at one depth', 2, 0, [LOOK.nearOpacity, LOOK.nearOpacity]],
    ['of type boxes one behind the other, the nearest one and not the farthest', 2, 400, [LOOK.nearOpacity, LOOK.farOpacity]],
  ])('%s: at the brightest step', (_, types, apart, wanted) => {
    expect(opacities(types, apart)).toEqual(wanted);
  });
});

describe('nameHeightPx (Q-1120, finding 3)', () => {
  it('is the height of the name the painter writes: the font size across the width of the plane the face is painted on, not across the front glass', () => {
    const scene = sceneModelOf(yflowsErModel()), home = placeScene(scene), view = { width: 958, height: 440 }, cam = openingView(scene, home, view);
    const { boxes } = drawScene(scene, home, cam, view), f = createSceneFrame(), w = new FrameWriter();
    w.begin(f, cam, view);
    let checked = 0;
    for (const b of [...boxes].sort((p, q) => p.z - q.z)) {
      const i = w.box(f, b, b.node.id, 0, 0, b.op, null);
      if (i < 0) continue;
      const q = [...Array(f.boxes.end[i]! - f.boxes.first[i]!).keys()].map((k) => f.boxes.first[i]! + k).find((k) => f.quads.part[k] === FACE_PLANE)!;
      const xs = [0, 3, 6, 9].map((o) => f.quads.corners[q * QUAD_FLOATS + o]!), planeW = Math.max(...xs) - Math.min(...xs);
      expect(nameHeightPx(b.z, b.comp, cam.zoom), `${b.node.id}: the name's height`).toBeCloseTo(NAME_FONT_PX * planeW / BOX_W, 3);
      expect(nameHeightPx(b.z, b.comp, cam.zoom), `${b.node.id}: the name is read off the front glass`).toBeLessThan(NAME_FONT_PX * 2 * b.face.hw / BOX_W);
      checked++;
    }
    expect(checked, 'premise: boxes were measured').toBeGreaterThan(10);
  });
});

describe('readingZoom (Q-1120, pre-ship lens, finding 4)', () => {
  /** The smallest name, px at zoom 1, of a box standing at view depth `z` with the text floor at its most: what the unstack's sweep reads for its farthest box. */
  const nameAtOne = (z: number): number => nameHeightPx(z, TEXT_FLOOR_MAX, 1);

  it('is the zoom at which the smallest name reaches the reading size, where the zoom bound lets it', () => {
    for (const z of [-400, -100, 0, 150]) {
      const zoom = readingZoom(nameAtOne(z));
      expect(zoom, `depth ${z}: the zoom is within the bound`).toBeLessThan(ZOOM_MAX);
      expect(nameHeightPx(z, TEXT_FLOOR_MAX, zoom), `depth ${z}: the name at that zoom`).toBeCloseTo(READ_NAME_PX, 9);
    }
  });

  // a model whose smallest box is far enough behind the others that its name needs a zoom the `+` key cannot reach
  it('never asks for a zoom the reader cannot reach: a smallest box that needs more than the zoom bound gets the bound', () => {
    const far = -1e6, needed = READ_NAME_PX / nameAtOne(far);
    expect(needed, 'premise: that box needs more than the zoom bound').toBeGreaterThan(ZOOM_MAX);
    expect(readingZoom(nameAtOne(far))).toBe(ZOOM_MAX);
    expect(readingZoom(nameAtOne(far) / 2), 'a smaller name still gets only the bound').toBe(ZOOM_MAX);
  });

  it('answers 0 when no box is read, as the sweep over no box did', () => {
    expect(readingZoom(Infinity)).toBe(0);
  });
});

/** The engine keeps two centres at least `MIN_APART_CARDS` card widths apart; a kind box keeps the same distance from every box placed before it. */
const MIN_APART = MIN_APART_CARDS * BOX_W;
/** The unstack's own bar for two centres: the engine's minimum with the slack its last push leaves. */
const UNSTACK_MIN_APART = MIN_APART * MIN_APART_SLACK;

describe('placeScene', () => {
  // D-96, row C2, held in Q-1120's unstack: a kind box is pushed clear of a type, never the type of the kind box
  it('adding the kind boxes moves no type: the types stand where they stand with every kind box left out, on the y-flows model', () => {
    const scene = sceneModelOf(yflowsErModel()), kindIds = cloudOf(scene).filter((n) => n.kind === 'kind').map((n) => n.id);
    expect(kindIds.length, 'premise: the y-flows model draws kind boxes').toBeGreaterThan(0);
    const withKinds = placeScene(scene), without = placeScene({ ...scene, shelf: [...scene.shelf, ...kindIds] });
    for (const n of cloudOf(scene).filter((m) => m.kind !== 'kind')) expect(withKinds.get(n.id), `${n.id} moved for a kind box`).toEqual(without.get(n.id));
  });

  // Q-1120: the boxes that cover each other where a reader zooms to are moved across the opening's view, so a type no longer stands where the engine alone
  // put it; what stays is the depth it has in that view, and the engine's minimum between every two boxes.
  it('moves a type only across the opening\'s view: its depth there is the depth the engine gave it, and a kind box never moves a type in depth', () => {
    const scene = sceneModelOf(yflowsErModel());
    const home = placeScene(scene);
    const types = cloudOf(scene).filter((n) => n.kind !== 'kind');
    const typeIds = new Set(types.map((n) => n.id));
    const alone = placeTypes3d({
      names: types.map((n) => n.id),
      pairs: scene.pairs.filter((p) => !p.self && typeIds.has(p.a) && typeIds.has(p.b)).map((p) => [p.a, p.b] as const),
      heights: types.map((n) => n.height),
    }, { cardWidth: BOX_W });
    const open = openingView(scene, home, { width: 958, height: 440 });
    let moved = 0;
    types.forEach((n, i) => {
      const was = rotateToView(alone[i]!.map((v) => v * LOOK.spread) as Vec3, open.turn, open.tilt), now = rotateToView(home.get(n.id)!, open.turn, open.tilt);
      expect(now[2], `${n.id} changed its depth in the opening's view`).toBeCloseTo(was[2], 6);
      if (Math.hypot(now[0] - was[0], now[1] - was[1]) > 1) moved++;
    });
    expect(moved, 'no type moved: the y-flows model has boxes in a line of sight that the unstack is for').toBeGreaterThan(0);
  });

  // Q-1120 finding 2: the unstack's rounds end after a round's pushes, so a model whose rounds stop early (300 types: 2 pairs, 600: 22) was left with centres nearer than the minimum
  it('keeps every two centres at least the minimum apart after the last round, on 300 types, where the rounds stop with pushes still to make', () => {
    const scene = sceneModelOf(manyTypes(300)), { points: home, work } = placeSceneCounted(scene), cloud = cloudOf(scene), near: string[] = [];
    expect(work.stop, 'premise: the rounds stop on a stall, with boxes still covering').toBe('stall');
    for (let i = 0; i < cloud.length; i++) for (let k = i + 1; k < cloud.length; k++) {
      const p = home.get(cloud[i]!.id)!, q = home.get(cloud[k]!.id)!, d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) / LOOK.spread;
      if (d < UNSTACK_MIN_APART - 1e-6) near.push(`${cloud[i]!.id} and ${cloud[k]!.id} at ${d.toFixed(2)} of ${UNSTACK_MIN_APART.toFixed(2)}`);
    }
    expect(near, 'pairs of centres nearer than the placement\'s minimum').toEqual([]);
  }, 60_000);

  for (const [name, model, kinds] of [['the y-flows model', yflowsErModel(), true], ['the many-types model', manyTypes(), false]] as const) {
    it(`keeps every two boxes, kind boxes among them, at least the engine's minimum apart, on ${name}`, () => {
      const scene = sceneModelOf(model), home = placeScene(scene), cloud = cloudOf(scene);
      expect(cloud.some((n) => n.kind === 'kind'), `premise: the model's kind boxes are ${kinds ? '' : 'not '}drawn`).toBe(kinds);
      for (let i = 0; i < cloud.length; i++) for (let k = i + 1; k < cloud.length; k++) {
        const p = home.get(cloud[i]!.id)!, q = home.get(cloud[k]!.id)!;
        expect(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) / LOOK.spread, `${cloud[i]!.id} and ${cloud[k]!.id} stand too near`).toBeGreaterThanOrEqual(MIN_APART - 1e-6);
      }
    });
  }
});
