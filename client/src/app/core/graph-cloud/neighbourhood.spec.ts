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
  FADED_DOT_ALPHA, FADED_EDGE_ALPHA, LIT_EDGE_ALPHA, MAX_DEPTH, MIN_DEPTH, cloudAlpha, neighbourhood, pullForwardLayout, pulledPositions,
  sameEdgesAmong, type Neighbourhood,
} from './neighbourhood';
import { NO_FILTER, cloudVisibility, type CloudVisibility } from './filters';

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

/** Everything shown, and the visibility with the named records hidden (an edge shows when both its ends do), built by hand. */
const ALL: CloudVisibility = cloudVisibility(CHAIN, NO_FILTER);
function hiding(...hidden: string[]): CloudVisibility {
  const dot = new Uint8Array(CHAIN.ids.length).fill(1);
  for (const id of hidden) dot[at(id)] = 0;
  const edge = Uint8Array.from(CHAIN.src, (s, e) => (dot[s] && dot[CHAIN.dst[e]] ? 1 : 0));
  const sum = (a: Uint8Array): number => a.reduce((n, v) => n + v, 0);
  return { dot, edge, shownRecords: sum(dot), shownEdges: sum(edge), totalRecords: dot.length, totalEdges: edge.length };
}
const narrowed = (hood: Neighbourhood | null) => cloudAlpha(CHAIN, { visibility: ALL, hood, matches: null });

describe('sameEdgesAmong (bundle-441 review-d 2)', () => {
  it('reads only the edges between members: a change outside them is the same pull, one inside is not', () => {
    const hood = neighbourhood(CHAIN, at('a'), 1);
    expect(sameEdgesAmong(CHAIN, hood.members, ALL.edge, hiding('z').edge), 'y-z lies outside a-b').toBe(true);
    expect(sameEdgesAmong(CHAIN, hood.members, ALL.edge, Uint8Array.from(ALL.edge)), 'equal masks, two arrays').toBe(true);
    expect(sameEdgesAmong(CHAIN, hood.members, ALL.edge, hiding('b').edge), 'a-b is inside').toBe(false);
  });

  it('refuses a mask that is not one per edge', () => {
    expect(() => sameEdgesAmong(CHAIN, [at('a')], ALL.edge, new Uint8Array(1))).toThrow(RangeError);
  });
});
const edgeName = (e: number): string => `${CHAIN.ids[CHAIN.src[e]]}-${CHAIN.ids[CHAIN.dst[e]]}`;

describe('the alpha of a narrowed cloud', () => {
  it('fades every non-member to 0.05 and keeps the members at full alpha', () => {
    const hood = neighbourhood(CHAIN, at('a'), 1);
    const { dots } = narrowed(hood);
    expect(dots[at('a')]).toBe(1);
    expect(dots[at('b')]).toBe(1);
    for (const id of ['c', 'd', 'e', 'x', 'y', 'z']) expect(dots[at(id)]).toBeCloseTo(FADED_PER_ROW_B3, 6);
    expect(FADED_DOT_ALPHA).toBeCloseTo(FADED_PER_ROW_B3, 6);
  });

  it('lights the edges with both ends inside and fades the rest', () => {
    const hood = neighbourhood(CHAIN, at('a'), 2);
    const { edges } = narrowed(hood);
    let lit = 0;
    for (let e = 0; e < CHAIN.src.length; e++) {
      const inside = hood.hops[CHAIN.src[e]] >= 0 && hood.hops[CHAIN.dst[e]] >= 0;
      if (inside) lit++;
      expect(edges[e], `${CHAIN.ids[CHAIN.src[e]]}-${CHAIN.ids[CHAIN.dst[e]]}`).toBeCloseTo(inside ? LIT_EDGE_ALPHA : FADED_EDGE_ALPHA, 6);
    }
    expect(lit).toBe(3);
  });

  it('with no pick, answers the renderer base alphas', () => {
    for (const matches of [null, new Int32Array(0)]) {
      const { dots, edges } = cloudAlpha(CHAIN, { visibility: ALL, hood: null, matches });
      expect(dots.length).toBe(CHAIN.ids.length);
      expect(Array.from(dots).every((a) => Math.abs(a - BASE_DOT_ALPHA) < 1e-6)).toBe(true);
      expect(Array.from(edges).every((a) => Math.abs(a - baseEdgeAlpha(CHAIN.src.length)) < 1e-6)).toBe(true);
    }
  });
});

/** bundle-441: the search's picture (R2), hidden records at no alpha (R15, G3), the open record always drawn (challenge F3), lengths checked (S2). */
describe('cloudAlpha with a search and a filter', () => {
  it('cloudAlpha with matches and no pick lights the matches and dims the rest; with no match it is the base picture', () => {
    const matches = Int32Array.from([at('b'), at('c'), at('y')]);
    const { dots, edges } = cloudAlpha(CHAIN, { visibility: ALL, hood: null, matches });
    for (const id of ['b', 'c', 'y']) expect(dots[at(id)], id).toBe(1);
    for (const id of ['a', 'd', 'e', 'x', 'z']) expect(dots[at(id)], id).toBeCloseTo(FADED_DOT_ALPHA, 6);
    for (let e = 0; e < CHAIN.src.length; e++) {
      const both = edgeName(e) === 'b-c';
      expect(edges[e], edgeName(e)).toBeCloseTo(both ? baseEdgeAlpha(CHAIN.src.length) : FADED_EDGE_ALPHA, 6);
    }
  });

  it('draws a hidden record and every edge at it at no alpha, in the base picture, a pick\'s and a search\'s', () => {
    const v = hiding('c', 'y');
    const pictures = {
      base: cloudAlpha(CHAIN, { visibility: v, hood: null, matches: null }),
      pick: cloudAlpha(CHAIN, { visibility: v, hood: neighbourhood(CHAIN, at('b'), 2, v.edge), matches: null }),
      search: cloudAlpha(CHAIN, { visibility: v, hood: null, matches: Int32Array.from([at('a'), at('d')]) }),
    };
    for (const [name, { dots, edges }] of Object.entries(pictures)) {
      expect(dots[at('c')], `${name}: c`).toBe(0);
      expect(dots[at('y')], `${name}: y`).toBe(0);
      expect(dots[at('a')], `${name}: a is shown`).toBeGreaterThan(0);
      for (let e = 0; e < CHAIN.src.length; e++) {
        const touchesHidden = ['b-c', 'c-d', 'y-z'].includes(edgeName(e));
        if (touchesHidden) expect(edges[e], `${name}: ${edgeName(e)}`).toBe(0);
        else expect(edges[e], `${name}: ${edgeName(e)}`).toBeGreaterThan(0);
      }
    }
  });

  it('draws the open record even when a filter hides its type, and keeps its hidden neighbours at no alpha', () => {
    const v = hiding('b', 'x');
    const hood = neighbourhood(CHAIN, at('b'), 1, null);
    const { dots } = cloudAlpha(CHAIN, { visibility: v, hood, matches: null });
    expect(dots[at('b')], 'the open record is drawn').toBe(1);
    expect(dots[at('x')], 'a hidden member that is not the open record').toBe(0);
    expect(dots[at('a')]).toBe(1);
  });

  it('refuses a visibility of the wrong length, never reading it as "everything shown"', () => {
    const short: CloudVisibility = { ...ALL, dot: new Uint8Array(CHAIN.ids.length - 1).fill(1) };
    expect(() => cloudAlpha(CHAIN, { visibility: short, hood: null, matches: null })).toThrow(RangeError);
    const shortEdges: CloudVisibility = { ...ALL, edge: new Uint8Array(1).fill(1) };
    expect(() => cloudAlpha(CHAIN, { visibility: shortEdges, hood: null, matches: null })).toThrow(RangeError);
  });
});

describe('the walk over a filter\'s edges (R17)', () => {
  it('the walk over a visibility\'s edges skips an edge at a hidden record', () => {
    const v = hiding('c');
    expect(names(neighbourhood(CHAIN, at('a'), 3, v.edge).members), 'c is hidden, so d and e beyond it are not reached').toEqual(['a', 'b', 'x']);
    expect(names(neighbourhood(CHAIN, at('a'), 3, ALL.edge).members)).toEqual(['a', 'b', 'c', 'd', 'x']);
  });

  it('refuses an edge bitset of the wrong length (S2)', () => {
    expect(() => neighbourhood(CHAIN, at('a'), 2, new Uint8Array(CHAIN.src.length + 1).fill(1))).toThrow(RangeError);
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
