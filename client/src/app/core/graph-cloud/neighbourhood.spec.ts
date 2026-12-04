/**
 * A picked record's neighbourhood (Q-1076, row B3 of the f48 decomposition): the walk to depth 1, 2 and 3 over the visible edges, the alpha of
 * members and non-members (a pick fades the rest to 0.05 and lights the edges inside), and Pull forward laying the members out on their own
 * while the rest of the cloud steps back, and back again.
 */
import { describe, expect, it } from 'vitest';
import { DIM } from '../diagram-layout/placement-3d';
import { boundingSphere } from './camera';
import { cloudOf } from './synthetic-cloud.fixture';
import { BASE_DOT_ALPHA, baseEdgeAlpha } from './renderer';
import {
  FADED_DOT_ALPHA, FADED_EDGE_ALPHA, LIT_EDGE_ALPHA, MAX_DEPTH, MIN_DEPTH, narrowedAlpha, neighbourhood, pullForwardLayout, pulledPositions,
} from './neighbourhood';

/** A chain a-b-c-d-e with a side branch b-x, and an island y-z joined to nothing else. */
const CHAIN = cloudOf({
  ids: ['a', 'b', 'c', 'd', 'e', 'x', 'y', 'z'],
  edges: [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'e'], ['b', 'x'], ['y', 'z']],
}, 'r1');
const at = (id: string): number => CHAIN.ids.indexOf(id);
const names = (members: Int32Array): string[] => Array.from(members, (i) => CHAIN.ids[i]).sort();
/** The alpha a faded record is drawn at, as row B3 states it. */
const FADED_PER_ROW_B3 = 0.05;

describe('the depth walk', () => {
  it('reaches the records within depth 1, 2 and 3 of the pick, each once, and nothing past it', () => {
    expect(names(neighbourhood(CHAIN, at('a'), 1).members)).toEqual(['a', 'b']);
    expect(names(neighbourhood(CHAIN, at('a'), 2).members)).toEqual(['a', 'b', 'c', 'x']);
    expect(names(neighbourhood(CHAIN, at('a'), 3).members)).toEqual(['a', 'b', 'c', 'd', 'x']);
  });

  it('records the hops of each member and -1 for every other record', () => {
    const hood = neighbourhood(CHAIN, at('a'), 2);
    expect(hood.hops[at('a')]).toBe(0);
    expect(hood.hops[at('b')]).toBe(1);
    expect(hood.hops[at('x')]).toBe(2);
    expect(hood.hops[at('d')]).toBe(-1);
    expect(hood.hops[at('y')]).toBe(-1);
  });

  it('keeps the depth within 1 to 3', () => {
    expect(neighbourhood(CHAIN, at('a'), 0).depth).toBe(MIN_DEPTH);
    expect(neighbourhood(CHAIN, at('a'), 9).depth).toBe(MAX_DEPTH);
    expect(names(neighbourhood(CHAIN, at('a'), 9).members)).toEqual(['a', 'b', 'c', 'd', 'x']);
  });

  it('walks visible edges only: a hidden edge cuts the walk there', () => {
    const visible = new Uint8Array(CHAIN.src.length).fill(1);
    const bc = Array.from(CHAIN.src).findIndex((s, e) => CHAIN.ids[s] === 'b' && CHAIN.ids[CHAIN.dst[e]] === 'c');
    visible[bc] = 0;
    expect(names(neighbourhood(CHAIN, at('a'), 3, visible).members)).toEqual(['a', 'b', 'x']);
  });
});

describe('the alpha of a narrowed cloud', () => {
  it('fades every non-member to 0.05 and keeps the members at full alpha', () => {
    const hood = neighbourhood(CHAIN, at('a'), 1);
    const { dots } = narrowedAlpha(CHAIN, hood);
    expect(dots[at('a')]).toBe(1);
    expect(dots[at('b')]).toBe(1);
    for (const id of ['c', 'd', 'e', 'x', 'y', 'z']) expect(dots[at(id)]).toBeCloseTo(FADED_PER_ROW_B3, 6);
    expect(FADED_DOT_ALPHA).toBeCloseTo(FADED_PER_ROW_B3, 6);
  });

  it('lights the edges with both ends inside and fades the rest', () => {
    const hood = neighbourhood(CHAIN, at('a'), 2);
    const { edges } = narrowedAlpha(CHAIN, hood);
    let lit = 0;
    for (let e = 0; e < CHAIN.src.length; e++) {
      const inside = hood.hops[CHAIN.src[e]] >= 0 && hood.hops[CHAIN.dst[e]] >= 0;
      if (inside) lit++;
      expect(edges[e], `${CHAIN.ids[CHAIN.src[e]]}-${CHAIN.ids[CHAIN.dst[e]]}`).toBeCloseTo(inside ? LIT_EDGE_ALPHA : FADED_EDGE_ALPHA, 6);
    }
    expect(lit).toBe(3);
  });

  it('with no pick, answers the renderer base alphas', () => {
    const { dots, edges } = narrowedAlpha(CHAIN, null);
    expect(dots.length).toBe(CHAIN.ids.length);
    expect(Array.from(dots).every((a) => Math.abs(a - BASE_DOT_ALPHA) < 1e-6)).toBe(true);
    expect(Array.from(edges).every((a) => Math.abs(a - baseEdgeAlpha(CHAIN.src.length)) < 1e-6)).toBe(true);
  });
});

describe('Pull forward', () => {
  /** Every record on the x axis, 100 apart. */
  const STEP = 100;
  const base = Float32Array.from({ length: CHAIN.ids.length * DIM }, (_, k) => (k % DIM === 0 ? (k / DIM) * STEP : 0));
  const hood = neighbourhood(CHAIN, at('b'), 1);
  const pull = pullForwardLayout(CHAIN, base, hood);

  it('lays out the members on their own, at the centre of where they stood, and nothing else', () => {
    expect(names(pull.members)).toEqual(['a', 'b', 'c', 'x']);
    expect(pull.local.length).toBe(pull.members.length * DIM);
    expect(pull.local.every(Number.isFinite)).toBe(true);
    const sphere = boundingSphere(base, pull.members);
    expect(pull.centre[0]).toBeCloseTo(sphere?.centre[0] ?? Number.NaN, 3);
  });

  it('at 0 is the cloud as it stood, at 1 the members stand at their own layout and the rest step back from the centre', () => {
    expect(Array.from(pulledPositions(base, pull, 0))).toEqual(Array.from(base));
    const lifted = pulledPositions(base, pull, 1);
    expect(pull.members.length).toBeGreaterThan(0);
    pull.members.forEach((i, k) => {
      for (let d = 0; d < DIM; d++) expect(lifted[i * DIM + d]).toBeCloseTo(pull.local[k * DIM + d], 3);
    });
    const outside = at('z');
    const before = Math.abs(base[outside * DIM] - pull.centre[0]);
    expect(Math.abs(lifted[outside * DIM] - pull.centre[0])).toBeGreaterThan(before);
  });
});
