/**
 * What a pick costs the page on a 120-type model (Q-1118, drive 4, D4-3): the press handler runs `focusPlane` for the picked type before the
 * next frame, and the trace of one press put its 108.7 ms in the fit inside it (`build`: the screen extent of the selected box and of every
 * plane box, once per zoom the bisection tries, for each of the column counts), not in any scene code.
 *
 * - the work is counted, never timed: every extent update is a `Math.abs`, `Math.max` or `Math.min` call, so the calls of those three during one
 *   `focusPlane` of the busiest hub are the number of box extents it computed, whatever the machine;
 * - the plans are held to what they were before the fit was made cheaper: a hash of each plan (zoom, camera, every box's place and size) is
 *   pinned, so a cheaper fit cannot move a box.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bench120Model } from './bench-120-model.fixture';
import { focusPlane, type FocusInput, type FocusPlan, type FocusSelection } from './focus-plane';
import { placeTypes3d } from './placement-3d';

const CARD = 208, VIEW = { width: 1280, height: 720 };
/** How many hubs are held, and the fold of the hash (FNV-1a: its basis, its prime, and the 32-bit mask). */
const HUBS = 3, FNV_BASIS = 0x811c9dc5, FNV_PRIME = 0x01000193, RADIX = 16;
/** The most the busiest hub's fit may count: a sixth of the 260625 it counted before the fit was made cheaper (the fit that counts 32515 is an eighth). */
const PRE_FIX_COUNT = 260625, BOUND_DIVISOR = 6;
/** The plans of the hubs and of the busiest hub's first join, before the fit was made cheaper. */
const PLAN_HASHES = ['542cf187', 'ab65acac', '8091e67c', 'ee26b33f'];

const model = bench120Model();
const P = placeTypes3d(model, { cardWidth: CARD });
const homes = new Map(model.names.map((n, i) => [n, P[i]!] as const)), heights = new Map(model.names.map((n, i) => [n, model.heights[i]!] as const));
const inputOf = (selection: FocusSelection): FocusInput => ({ homes, heights, pairs: model.pairs, selection, view: VIEW, cardWidth: CARD });
const degree = (n: string): number => model.pairs.filter(([a, b]) => a === n || b === n).length;
const hubs = [...model.names].sort((a, b) => degree(b) - degree(a) || (a < b ? -1 : 1)).slice(0, HUBS);
const selections: FocusSelection[] = [...hubs.map((name) => ({ kind: 'type', name }) as const), { kind: 'pair', a: hubs[0]!, b: model.pairs.find(([a, b]) => a === hubs[0] || b === hubs[0])!.find((n) => n !== hubs[0])! }];

const hashOf = (plan: FocusPlan): string => {
  const text = JSON.stringify({ c: plan.camera, d: plan.distance, z: plan.zoom, p: [...plan.positions], n: plan.neighbours, r: plan.secondRing, l: plan.plane });
  let h = FNV_BASIS;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), FNV_PRIME) >>> 0;
  return h.toString(RADIX);
};

afterEach(() => vi.restoreAllMocks());

describe('the fit inside a pick (D4-3)', () => {
  it('computes few box extents for the busiest hub of the 120-type model', () => {
    const calls = [vi.spyOn(Math, 'abs'), vi.spyOn(Math, 'max'), vi.spyOn(Math, 'min')];
    focusPlane(inputOf(selections[0]!));
    const count = calls.reduce((n, spy) => n + spy.mock.calls.length, 0);
    expect(count, `the fit of ${hubs[0]} made ${count} extent calls`).toBeLessThanOrEqual(PRE_FIX_COUNT / BOUND_DIVISOR);
  });

  it('gives the plans it gave before the fit was made cheaper', () => {
    const hashes = selections.map((s) => hashOf(focusPlane(inputOf(s))));
    expect(hashes).toEqual(PLAN_HASHES);
  });
});
