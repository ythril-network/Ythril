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
  FADED_DOT_ALPHA, FADED_EDGE_ALPHA, LIT_EDGE_ALPHA, MAX_DEPTH, MIN_DEPTH, cloudAlpha, directedEdgeAlphas, focusedLines, neighbourhood, pullForwardLayout,
  pulledPositions, sameEdgesAmong, type Neighbourhood,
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
const narrowed = (hood: Neighbourhood | null) => cloudAlpha(CHAIN, { visibility: ALL, hood, matches: null, edge: -1 });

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
      const { dots, edges } = cloudAlpha(CHAIN, { visibility: ALL, hood: null, matches, edge: -1 });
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
    const { dots, edges } = cloudAlpha(CHAIN, { visibility: ALL, hood: null, matches, edge: -1 });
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
      base: cloudAlpha(CHAIN, { visibility: v, hood: null, matches: null, edge: -1 }),
      pick: cloudAlpha(CHAIN, { visibility: v, hood: neighbourhood(CHAIN, at('b'), 2, v.edge), matches: null, edge: -1 }),
      search: cloudAlpha(CHAIN, { visibility: v, hood: null, matches: Int32Array.from([at('a'), at('d')]), edge: -1 }),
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
    const { dots } = cloudAlpha(CHAIN, { visibility: v, hood, matches: null, edge: -1 });
    expect(dots[at('b')], 'the open record is drawn').toBe(1);
    expect(dots[at('x')], 'a hidden member that is not the open record').toBe(0);
    expect(dots[at('a')]).toBe(1);
  });

  it('refuses a visibility of the wrong length, never reading it as "everything shown"', () => {
    const short: CloudVisibility = { ...ALL, dot: new Uint8Array(CHAIN.ids.length - 1).fill(1) };
    expect(() => cloudAlpha(CHAIN, { visibility: short, hood: null, matches: null, edge: -1 })).toThrow(RangeError);
    const shortEdges: CloudVisibility = { ...ALL, edge: new Uint8Array(1).fill(1) };
    expect(() => cloudAlpha(CHAIN, { visibility: shortEdges, hood: null, matches: null, edge: -1 })).toThrow(RangeError);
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

/**
 * bundle-443: a directed walk. An edge runs from its `src` to its `dst`; `out` follows each edge from its src to its dst, `in` from its dst to its
 * src, `both` (the default, today's walk) either way. Everything else the walk keeps: each record once, the depth held within its bounds, a hidden
 * edge crossed by none.
 */
describe('the directed walk (bundle-443)', () => {
  /** a>b, b>c, c>d, x>b, b>y: b has two edges in (from a and x) and two out (to c and y); d is a sink and a a source; z is alone. */
  const DIRECTED = cloudOf({
    ids: ['a', 'b', 'c', 'd', 'x', 'y', 'z'],
    edges: [['a', 'b'], ['b', 'c'], ['c', 'd'], ['x', 'b'], ['b', 'y']],
  }, 'r1');
  const dAt = (id: string): number => DIRECTED.ids.indexOf(id);
  const reach = (root: string, depth: number, direction?: 'out' | 'in' | 'both', visible: Uint8Array | null = null): string[] =>
    Array.from(neighbourhood(DIRECTED, dAt(root), depth, visible, direction).members, (i) => DIRECTED.ids[i]).sort();

  it('out follows each edge from its start to its end: from b, depth 1, the records b points to', () => {
    expect(reach('b', 1, 'out')).toEqual(['b', 'c', 'y']);
  });

  it('in follows each edge from its end to its start: from b, depth 1, the records that point at b', () => {
    expect(reach('b', 1, 'in')).toEqual(['a', 'b', 'x']);
  });

  it('both follows either way, and is the walk when no direction is given', () => {
    expect(reach('b', 1, 'both')).toEqual(['a', 'b', 'c', 'x', 'y']);
    expect(reach('b', 1)).toEqual(['a', 'b', 'c', 'x', 'y']);
    expect(reach('b', 1, undefined)).toEqual(['a', 'b', 'c', 'x', 'y']);
  });

  it('out and in go on along the same direction at each depth, and never turn back', () => {
    expect(reach('a', 2, 'out')).toEqual(['a', 'b', 'c', 'y']);
    expect(reach('a', 3, 'out')).toEqual(['a', 'b', 'c', 'd', 'y']);
    expect(reach('d', 2, 'in')).toEqual(['b', 'c', 'd']);
    expect(reach('d', 3, 'in')).toEqual(['a', 'b', 'c', 'd', 'x']);
    expect(reach('a', 3, 'in'), 'a is a source: nothing points at it').toEqual(['a']);
    expect(reach('d', 3, 'out'), 'd is a sink: it points at nothing').toEqual(['d']);
  });

  it('records the hops along the direction walked, and -1 for the rest', () => {
    const hood = neighbourhood(DIRECTED, dAt('a'), 3, null, 'out');
    const hops = Object.fromEntries(DIRECTED.ids.map((id, i) => [id, hood.hops[i]]));
    expect(hops).toEqual({ a: 0, b: 1, c: 2, y: 2, d: 3, x: -1, z: -1 });
    expect(hood.members[0], 'the root first').toBe(dAt('a'));
  });

  it('crosses no hidden edge, in either direction', () => {
    const visible = new Uint8Array(DIRECTED.src.length).fill(1);
    visible[1] = 0; // b>c
    expect(reach('a', 3, 'out', visible)).toEqual(['a', 'b', 'y']);
    expect(reach('d', 3, 'in', visible)).toEqual(['c', 'd']);
  });

  it('keeps the depth within its bounds and a pair joined both ways once, as the undirected walk does', () => {
    const loop = cloudOf({ ids: ['p', 'q', 'r'], edges: [['p', 'q'], ['q', 'p'], ['q', 'r']] }, 'r1');
    const from = (direction: 'out' | 'in'): string[] => Array.from(neighbourhood(loop, 0, 9, null, direction).members, (i) => loop.ids[i]);
    expect(from('out')).toEqual(['p', 'q', 'r']);
    expect(from('in')).toEqual(['p', 'q']);
    expect(neighbourhood(DIRECTED, dAt('a'), 0, null, 'out').depth).toBe(MIN_DEPTH);
  });
});

describe('the picture of a picked edge (bundle-443)', () => {
  const edgeAt = (name: string): number => Array.from(CHAIN.src).findIndex((_, e) => edgeName(e) === name);
  const pickedEdge = (name: string, visibility: CloudVisibility = ALL) => cloudAlpha(CHAIN, { visibility, hood: null, matches: null, edge: edgeAt(name) });

  it('lights the picked line and its two ends, and fades every other dot and line', () => {
    const { dots, edges } = pickedEdge('b-c');
    for (const id of ['b', 'c']) expect(dots[at(id)], `end ${id}`).toBe(1);
    for (const id of ['a', 'd', 'e', 'x', 'y', 'z']) expect(dots[at(id)], id).toBeCloseTo(FADED_DOT_ALPHA, 6);
    for (let e = 0; e < CHAIN.src.length; e++) expect(edges[e], edgeName(e)).toBeCloseTo(edgeName(e) === 'b-c' ? LIT_EDGE_ALPHA : FADED_EDGE_ALPHA, 6);
  });

  it('draws a record or line the filter hides at no alpha, as in every picture, and keeps the picked line lit', () => {
    const { dots, edges } = pickedEdge('a-b', hiding('x'));
    expect(dots[at('x')]).toBe(0);
    expect(edges[edgeAt('b-x')]).toBe(0);
    expect(dots[at('a')]).toBe(1);
    expect(dots[at('b')]).toBe(1);
    expect(edges[edgeAt('a-b')]).toBeCloseTo(LIT_EDGE_ALPHA, 6);
    expect(dots[at('c')]).toBeCloseTo(FADED_DOT_ALPHA, 6);
  });

  it('with no edge picked (-1) is the picture it was: the base alphas', () => {
    const { dots, edges } = cloudAlpha(CHAIN, { visibility: ALL, hood: null, matches: null, edge: -1 });
    expect(Array.from(dots).every((a) => Math.abs(a - BASE_DOT_ALPHA) < 1e-6)).toBe(true);
    expect(Array.from(edges).every((a) => Math.abs(a - baseEdgeAlpha(CHAIN.src.length)) < 1e-6)).toBe(true);
  });
});

describe('the lines in focus, for the arrowheads (bundle-443)', () => {
  const lit = (hood: Neighbourhood | null, edge = -1) => cloudAlpha(CHAIN, { visibility: ALL, hood, matches: null, edge });

  it('are the lit lines of a picked neighbourhood, in edge order', () => {
    const picture = lit(neighbourhood(CHAIN, at('a'), 2));
    expect(Array.from(focusedLines(CHAIN, picture))).toEqual([0, 1, 4]);
  });

  it('are the one picked line when an edge is picked', () => {
    const e = Array.from(CHAIN.src).findIndex((_, k) => edgeName(k) === 'c-d');
    expect(Array.from(focusedLines(CHAIN, lit(null, e)))).toEqual([e]);
  });

  it('are none in the base picture, and none among the lines a filter hides', () => {
    expect(focusedLines(CHAIN, lit(null)), 'nothing picked').toHaveLength(0);
    const v = hiding('c');
    const picture = cloudAlpha(CHAIN, { visibility: v, hood: neighbourhood(CHAIN, at('b'), 1, v.edge), matches: null, edge: -1 });
    expect(Array.from(focusedLines(CHAIN, picture)), 'b-c is hidden with c').toEqual([0, 4]);
  });

  describe('of a hub', () => {
    const LEAVES = 500;
    const STAR = cloudOf({ ids: ['hub', ...Array.from({ length: LEAVES }, (_, i) => `leaf-${i}`)], edges: Array.from({ length: LEAVES }, (_, i) => ['hub', `leaf-${i}`] as [string, string]) }, 'r1');
    const hubPicture = cloudAlpha(STAR, { visibility: cloudVisibility(STAR, NO_FILTER), hood: neighbourhood(STAR, 0, 1), matches: null, edge: -1 });

    it('stop at the arrowhead cap, 300, the first lit lines in edge order', () => {
      const list = focusedLines(STAR, hubPicture);
      expect(list).toHaveLength(300);
      expect(Array.from(list)).toEqual(Array.from({ length: 300 }, (_, i) => i));
    });

    it('stop at the cap the caller gives, and hold every line when it is larger than the lit ones', () => {
      expect(Array.from(focusedLines(STAR, hubPicture, 7))).toEqual([0, 1, 2, 3, 4, 5, 6]);
      expect(focusedLines(STAR, hubPicture, LEAVES + 100)).toHaveLength(LEAVES);
    });
  });
});

describe('the direction cue of a line (bundle-443, r2\'s factors)', () => {
  const ALPHAS = Float32Array.of(0, 0.012, 0.11, 0.3, 0.75, 1);

  it('fades a line in from its start at 0.12 of its alpha, and brightens it at its end to 1.9 of its alpha plus 0.04, never above 1', () => {
    const { from, to } = directedEdgeAlphas(ALPHAS);
    expect(from).toHaveLength(ALPHAS.length);
    expect(to).toHaveLength(ALPHAS.length);
    for (let i = 1; i < ALPHAS.length; i++) {
      expect(from[i], `from ${ALPHAS[i]}`).toBeCloseTo(ALPHAS[i] * 0.12, 6);
      expect(to[i], `to ${ALPHAS[i]}`).toBeCloseTo(Math.min(1, ALPHAS[i] * 1.9 + 0.04), 6);
    }
    expect(to[5], 'a lit line is capped at 1').toBe(1);
  });

  it('keeps a line drawn at no alpha at no alpha at both ends: a hidden line gets no cue', () => {
    const { from, to } = directedEdgeAlphas(ALPHAS);
    expect(from[0]).toBe(0);
    expect(to[0]).toBe(0);
  });

  it('does not change the alphas it is given', () => {
    const given = Float32Array.from(ALPHAS);
    directedEdgeAlphas(given);
    expect(Array.from(given)).toEqual(Array.from(ALPHAS));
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
