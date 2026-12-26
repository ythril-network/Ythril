/**
 * What a pick costs the page in the opening view's search on a 120-type model (Q-1118, drive 5, D5-1 and D5-2): a pick opens the details panel, the
 * scene is narrowed by its width, and the opening view kept for the width before is no view for the new one, so the pointer-up handler runs
 * `openingView` for it: a search over every turn and tilt the opening tries, each framing every box several times. The drive's trace of the longest
 * frame of a pick put 103 of its 126 ms of handler in that search (`rectOf`, the per-box extent, and `framing`), under the `open` computed that
 * `select` reads, not under Zoom to fit.
 *
 * - the work is counted, never timed: `rotateToView` runs once per box per extent computed, whatever the machine, so the calls of it during one
 *   `openingView` are the number of box extents it computed; a box's turned and tilted position does not depend on the zoom, so one turn of each box
 *   per candidate view is all the search needs;
 * - the unstack's work is counted too: see the last describe;
 * - the cameras are held to what they were before the search was made cheaper: a hash of the opening view at four sizes is pinned, so a cheaper
 *   search cannot move a camera.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { manyTypes } from './er-model-many.fixture';
import { sceneModelOf } from './er-scene-model';
import { MIN_APART_CARDS, MIN_APART_SLACK, placeTypes3d, type Vec3 } from '../../../core/diagram-layout';
import type { ErModel } from '../../../core/er-model.types';
import { cloudOf, openingView, openingViewCache, placeScene, placeSceneCounted } from './scene-geometry';
import { BOX_W, OPEN_MIN_TURN, OPEN_TILT_FROM, OPEN_TILT_STEP, OPEN_TILT_TO, OPEN_TURN_FROM, OPEN_TURN_STEP, OPEN_TURN_TO } from './look-defaults';

const turned = vi.hoisted(() => ({ calls: 0, placements: 0 }));
vi.mock('../../../core/diagram-layout', async (original) => {
  const real = await original<typeof import('../../../core/diagram-layout')>();
  return {
    ...real,
    rotateToView: (...args: Parameters<typeof real.rotateToView>) => { turned.calls++; return real.rotateToView(...args); },
    placeTypes3d: (...args: Parameters<typeof real.placeTypes3d>) => { turned.placements++; return real.placeTypes3d(...args); },
    placeTypes3dSteps: (...args: Parameters<typeof real.placeTypes3dSteps>) => { turned.placements++; return real.placeTypes3dSteps(...args); },
  };
});

/** The scene before a pick, and the scene a pick leaves once the details panel has taken its width (360 px). */
const WIDE = { width: 1280, height: 720 }, NARROW = { width: 920, height: 720 };
/** The sizes whose opening views are held; FNV-1a: its basis, its prime, the radix of the hash text. */
const SIZES = [WIDE, NARROW, { width: 800, height: 600 }, { width: 1920, height: 1080 }];
const FNV_BASIS = 0x811c9dc5, FNV_PRIME = 0x01000193, RADIX = 16;
/**
 * The cameras of `SIZES` the search gave before it was made cheaper, on the placement as it then was: the hashes of the boxes where Q-1120's unstack has since
 * put them. Q-1120 finding 3 moved the hashes (dc0fa0fe, dc0fa0fe, 5b0f0b74, 9d0f7a50 before): the unstack now reads the smallest name where it is painted, on the
 * plane behind the front glass, so it zooms a little further and the boxes stand a little further apart.
 */
const CAMERA_HASHES = ['5454753e', '5454753e', '9c696302', '19ba96c5'];

const scene = sceneModelOf(manyTypes());
const home = placeScene(scene);
const boxes = cloudOf(scene).length;
/** How many turns and tilts the opening tries. */
const turns = Array.from({ length: Math.floor((OPEN_TURN_TO - OPEN_TURN_FROM) / OPEN_TURN_STEP) + 1 }, (_, i) => OPEN_TURN_FROM + i * OPEN_TURN_STEP).filter((t) => Math.abs(t) >= OPEN_MIN_TURN).length;
const tilts = Math.floor((OPEN_TILT_TO - OPEN_TILT_FROM) / OPEN_TILT_STEP) + 1;
const views = turns * tilts;

const hashOf = (cam: object): string => {
  const text = JSON.stringify(cam);
  let h = FNV_BASIS;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), FNV_PRIME) >>> 0;
  return h.toString(RADIX);
};

afterEach(() => vi.restoreAllMocks());

describe('the opening view a pick searches for (D5-1, D5-2)', () => {
  it('turns each box once per candidate view, not once per extent of every fitting pass', () => {
    turned.calls = 0;
    openingView(scene, home, NARROW);
    expect(boxes, 'premise: the 120 types and the kinds are drawn').toBeGreaterThanOrEqual(120);
    expect(turned.calls, `the search for ${views} views of ${boxes} boxes turned a box ${turned.calls} times`).toBeLessThanOrEqual(views * boxes);
  });

  it('is searched once for the width a pick leaves, and not again for a width it has already searched', () => {
    const search = vi.fn(openingView), open = openingViewCache(search);
    open(scene, home, WIDE);
    open(scene, home, NARROW);
    open(scene, home, WIDE);
    open(scene, home, NARROW);
    expect(search, 'a width already searched was searched again').toHaveBeenCalledTimes(2);
  });

  it('gives the cameras it gave before the search was made cheaper', () => {
    expect(SIZES.map((size) => hashOf(openingView(scene, home, size)))).toEqual(CAMERA_HASHES);
  });
});

/** The many-types model with kind boxes: a fixed share of its types are linked from facts, from chrono and from files. */
function manyTypesWithKinds(count: number): ErModel {
  const m = manyTypes(count);
  return { ...m, entityTypes: m.entityTypes.map((t, i) => ({ ...t, linkedFrom: { facts: i % 4 === 0 ? 2 : 0, chrono: i % 7 === 0 ? 1 : 0, files: i % 5 === 0 ? 3 : 0 } })) };
}

/** The types of `model` placed by the engine as `placeScene` asks for them, in the order the scene draws them. */
function placedTypes(model: ErModel): Vec3[] {
  const m = sceneModelOf(model), types = cloudOf(m).filter((n) => n.kind !== 'kind'), ids = new Set(types.map((n) => n.id));
  const pairs = m.pairs.filter((p) => !p.self && ids.has(p.a) && ids.has(p.b)).map((p) => [p.a, p.b] as const);
  return placeTypes3d({ names: types.map((n) => n.id), pairs, heights: types.map((n) => n.height) }, { cardWidth: BOX_W });
}

/**
 * A crowd of `count` placed types without placing them all (Q-1165): one real placement of `COPY_OF` types, repeated side by side in a block two wide
 * and two high, a card's least distance between two copies. The unstack starts from placed types; placing 2,000 of them before it took five sixths of
 * these cases' time and is judged by placement-3d.spec.ts. A type never moves for a kind box, so one crowd serves a model with kind boxes too.
 */
const COPY_OF = 250, COPIES_WIDE = 2;
let copied: { readonly centres: readonly Vec3[]; readonly step: Vec3 } | undefined;
function placedCopies(count: number): Vec3[] {
  if (!copied) {
    const centres = placedTypes(manyTypes(COPY_OF));
    const extent = (k: 0 | 1 | 2): number => Math.max(...centres.map((p) => p[k])) - Math.min(...centres.map((p) => p[k])) + MIN_APART_CARDS * BOX_W * MIN_APART_SLACK;
    copied = { centres, step: [extent(0), extent(1), extent(2)] };
  }
  const { centres, step } = copied;
  return Array.from({ length: count }, (_, i): Vec3 => {
    const copy = Math.floor(i / COPY_OF), row = Math.floor(copy / COPIES_WIDE), [x, y, z] = centres[i % COPY_OF]!;
    return [x + step[0] * (copy % COPIES_WIDE), y + step[1] * (row % COPIES_WIDE), z + step[2] * Math.floor(row / COPIES_WIDE)];
  });
}

/**
 * What the unstack (Q-1120) costs the tab's first paint: `placeScene` runs in a computed on the main thread, so its work is bounded and counted, never
 * timed. The count is pair visits (every pair the sorted sweeps look at, overlap and minimum-distance sweeps alike, and every pair the angle search's
 * cover reads); the unstack stops, keeping the best state it reached, when its budget of visits is spent. The bars below are this spec's own: a budget
 * raised in the code to pass fails here.
 */
describe('the unstack\'s work (Q-1120, finding 4)', () => {
  /** Pair visits the unstack may count, by the number of types, whether the model draws kind boxes, and whether its budget is what stops it: it is not at 120 types, and is at 2,000. */
  const VISITS_MAX: readonly (readonly [number, boolean, number, boolean])[] = [[120, false, 500_000, false], [2000, false, 8_000_000, true], [2000, true, 6_000_000, true]];
  for (const [types, kinds, bar, spent] of VISITS_MAX) {
    it(`counts at most ${bar.toLocaleString('en-US')} pair visits on ${types} types${kinds ? ' with kind boxes' : ''}, and ${spent ? 'is stopped by its budget' : 'is not stopped by it'}`, () => {
      const crowd = sceneModelOf(kinds ? manyTypesWithKinds(types) : manyTypes(types));
      // where the budget is what stops it, the types stand placed already (placedCopies)
      const { work } = placeSceneCounted(crowd, undefined, spent ? placedCopies(types) : undefined);
      expect(work.visits, `the unstack looked at ${work.visits} pairs on ${types} types (stopped: ${work.stop}, ${work.overlapping} overlapping and ${work.near} too near left)`).toBeLessThanOrEqual(bar);
      expect(work.visits, 'premise: the unstack did work').toBeGreaterThan(0);
      // adversarial round, finding 3: the angle search is counted, and bounded by every view reading every pair
      const drawn = cloudOf(crowd).length;
      expect(work.angle, 'the angle search read no pair, or was not counted').toBeGreaterThan(0);
      expect(work.angle, 'the angle search read more pairs than every view reading every pair').toBeLessThanOrEqual(views * drawn * (drawn - 1) / 2);
      expect(work.stop === 'budget', `the unstack stopped: ${work.stop}`).toBe(spent);
      // adversarial round, finding 5: the state a budget stop leaves is the best round's, not the half-pushed round the budget cut
      if (spent) expect(work.overlapping, `${work.overlapping} pairs overlapping left against the ${work.first.overlapping} the first round found`).toBeLessThanOrEqual(work.first.overlapping);
      if (spent) expect(work.first.overlapping, 'premise: the crowd overlaps before the unstack').toBeGreaterThan(0);
    }, 60_000);
  }

  it('starts from placed types where it is given them: it places none itself and ends where it ends after placing them', () => {
    const given = placedTypes(manyTypes());
    turned.placements = 0;
    const { points } = placeSceneCounted(scene, undefined, given);
    expect(turned.placements, 'the types were placed again').toBe(0);
    expect([...points]).toEqual([...home]);
  });
});

/** The visits of the whole unstack, whatever the model: one budget, shared out between the angle search, each pass and the counting sweeps (adversarial round, findings 1 to 3). */
describe('the unstack\'s budget holds for the whole of its work (Q-1120)', () => {
  const BUDGET = 2_000_000;

  // finding 1: the kind pass's visits were checked against the same absolute budget as the type pass's, so a type pass that spent it left the kind boxes unpushed
  it('gives the kind pass its own budget: where the type pass spends its budget, the kind boxes are still pushed clear, and the stop names the budget', () => {
    const { work } = placeSceneCounted(sceneModelOf(manyTypesWithKinds(300)), BUDGET);
    expect(work.stops.types, 'premise: the type pass is stopped by its budget').toBe('budget');
    expect(work.stops.kinds, 'the kind pass ran out of budget before it pushed a kind box: it was counted against the type pass\'s visits').not.toBe('budget');
    expect(work.stop, 'the stop reason names the budget the type pass spent').toBe('budget');
  }, 60_000);

  // findings 2 and 3: the finishing sweep's exit never fired at the limit, and the angle search and the counting sweeps were outside the budget
  for (const [name, model, budget] of [['300 types with kind boxes', manyTypesWithKinds(300), BUDGET], ['120 types', manyTypes(), 300_000], ['300 types', manyTypes(300), BUDGET]] as const) {
    it(`counts no more than its budget of ${budget.toLocaleString('en-US')} pair visits on ${name}, the angle search and the counting sweeps included`, () => {
      const { work } = placeSceneCounted(sceneModelOf(model), budget);
      expect(work.visits, `the unstack counted ${work.visits} sweep visits against a budget of ${budget} (stopped: ${work.stop})`).toBeLessThanOrEqual(budget);
    }, 60_000);
  }

  // findings 4 and 5: the round kept is the one with the fewest overlapping pairs counted on its own start, and a budget stop puts that round back
  it('leaves, where the budget stops the rounds, no more pairs overlapping than the first round found', () => {
    const { work } = placeSceneCounted(sceneModelOf(manyTypes(300)), BUDGET);
    expect(work.stop, 'premise: the budget stops the rounds').toBe('budget');
    expect(work.overlapping, `${work.overlapping} pairs overlapping left against the ${work.first.overlapping} the first round found`).toBeLessThanOrEqual(work.first.overlapping);
    expect(work.overlapping, 'premise: the rounds made progress before the budget cut them').toBeLessThan(work.first.overlapping);
  }, 60_000);

  it('counts the pairs its angle search reads, and reads fewer than every view reading every pair', () => {
    const tally = { visits: 0 };
    openingView(scene, home, NARROW, tally);
    expect(tally.visits, 'the search counted no pair').toBeGreaterThan(0);
    expect(tally.visits, 'the search read more pairs than every view reading every pair').toBeLessThanOrEqual(views * boxes * (boxes - 1) / 2);
  });
});
