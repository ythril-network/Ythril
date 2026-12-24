/**
 * The placement in steps (Q-1121): `placeTypes3dSteps` does the work of `placeTypes3d` and stops after each round with the share done, so a worker
 * can say how far it is and the page's thread can run it a slice at a time.
 *
 * What it prevents: a placement in steps that stands elsewhere than the placement at once (a space would look different above the size that leaves
 * the page's thread), and a step that runs so long that the worker is taken for dead or the page freezes in its fallback.
 *
 * The positions are pinned by a hash taken before the split: once `placeTypes3d` itself runs the steps to their end, comparing the two would say
 * nothing. The rounds are counted, not timed, so the machine's speed decides nothing here.
 */
import { describe, expect, it } from 'vitest';
import * as engine from './index';
import type { PlacementOptions, TypeModel, Vec3 } from './placement-3d';
import { bench120Model } from './bench-120-model.fixture';
import { syntheticModel } from './synthetic-model.fixture';

/** Read off the engine's index: before Q-1121 it is not there, and each case says so. */
function steps(model: TypeModel, options?: PlacementOptions): Generator<number, Vec3[]> {
  const make = (engine as unknown as { placeTypes3dSteps?: (m: TypeModel, o?: PlacementOptions) => Generator<number, Vec3[]> }).placeTypes3dSteps;
  expect(typeof make, 'the engine exports no placeTypes3dSteps').toBe('function');
  return make!(model, options);
}

/** Every share handed over, and the centres at the end. */
function drain(run: Generator<number, Vec3[]>): { shares: number[]; centres: Vec3[] } {
  const shares: number[] = [];
  for (;;) {
    const r = run.next();
    if (r.done) return { shares, centres: r.value };
    shares.push(r.value);
  }
}

/** FNV-1a over the JSON of the centres: every digit of every number counts. */
function hashOf(centres: readonly Vec3[]): string {
  const text = JSON.stringify(centres);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16);
}

const APART: TypeModel = { names: ['a', 'b', 'c'], pairs: [], heights: [40, 60, 80] };
const MODELS: ReadonlyArray<{ what: string; model: () => TypeModel; hash: string }> = [
  { what: '60 types with 120 joins', model: () => syntheticModel(60, 120), hash: '3d705963' },
  { what: 'the 120 types of the bench', model: bench120Model, hash: '4a77ed84' },
  { what: 'three types that nothing joins', model: () => APART, hash: '3075d8e0' },
];

describe('the placement in steps', () => {
  for (const { what, model, hash } of MODELS) {
    it(`places ${what} where they stood before the split, at once and in steps`, () => {
      expect(hashOf(engine.placeTypes3d(model())), 'at once').toBe(hash);
      expect(hashOf(drain(steps(model())).centres), 'in steps').toBe(hash);
    });
  }

  it('says a share that never falls and stays between 0 and 1', () => {
    const { shares } = drain(steps(bench120Model()));
    expect(shares.length).toBeGreaterThan(0);
    expect(shares.filter((s) => !(s >= 0 && s <= 1))).toEqual([]);
    expect(shares.filter((s, i) => i > 0 && s < shares[i - 1])).toEqual([]);
  });

  it('stops at least once for every sweep of the majorisation and every settling round', () => {
    // 60 sweeps before the pushes, then 80 rounds: a step that held several of them would be seconds long at 2,000 types
    expect(drain(steps(bench120Model())).shares.length).toBeGreaterThanOrEqual(60 + 80);
  });

  it('keeps two runs apart: a run begun and left does not move another', () => {
    const left = steps(APART);
    left.next();
    expect(hashOf(drain(steps(APART)).centres)).toBe('3075d8e0');
  });

  it('answers no type and one type without a step to wait for', () => {
    expect(drain(steps({ names: [], pairs: [], heights: [] })).centres).toEqual([]);
    expect(drain(steps({ names: ['a'], pairs: [], heights: [40] })).centres).toEqual([[0, 0, 0]]);
  });

  it('refuses what the placement at once refuses', () => {
    const bad: TypeModel = { names: ['a', 'b'], pairs: [['a', 'gone']], heights: [40, 40] };
    expect(() => engine.placeTypes3d(bad)).toThrow('names a type that is not in the model');
    const run = steps(bad);
    expect(() => drain(run)).toThrow('names a type that is not in the model');
  });
});
