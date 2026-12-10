/**
 * Which dots carry a name label (Q-1075, row B2 of the f48 decomposition): a label for every dot drawn at 14 px or more, for the dot under the
 * pointer, for search matches and for the pick, at most 45, and at first on the y-flows export laid out and fitted as the tab opens it only the few
 * biggest hubs (the fit of the 97th percentile frames the cloud a little tighter than the fit of every point, which named none).
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CAMERA, fitCamera } from '../../core/graph-cloud/camera';
import { parseGraphCloud, type GraphCloudAnswer } from '../../core/graph-cloud/cloud';
import { FULL_LAYOUT_TICKS, LAYOUT_SEED, STREAM_EVERY } from '../../core/graph-cloud/layout-cache';
import { runLayoutRequest } from '../../core/graph-cloud/layout.worker';
import { PICK_ALPHA_MIN, PROJECTED, projectDots } from '../../core/graph-cloud/pick';
import { BASE_DOT_ALPHA, dotSize } from '../../core/graph-cloud/renderer';
import yflows from '../../core/graph-cloud/yflows-cloud.fixture.json';
import { cloudOf, kindsCloudOf, syntheticCloud100k } from '../../core/graph-cloud/synthetic-cloud.fixture';
import { leastThreadCpuMs } from '../../testing/thread-cpu-time';
import { chooseLabels, edgeLabelsAt, LABEL_CAP, type LabelScene, type PlacedLabel } from './graph-labels';

const WIDTH = 1400, HEIGHT = 1000;
/** The label rule of row B2: a dot drawn this wide or wider is named. */
const B2_MIN_PX = 14;
/** The cap of row B2. */
const B2_CAP = 45;
/** The most records the first picture of y-flows names: with the percentile fit the two biggest hubs reach 14 px, where the fit of every point named none. */
const FIRST_PICTURE_HUBS = 4;
/** Dots far enough apart that no two labels collide: a column every this many pixels, a row every that many. */
const COLUMN = 120, ROW = 30, LEFT = 20, TOP = 20, COLUMNS = 10;

/** `n` dots on a grid, each drawn `diameter` pixels wide, all at the base alpha. */
function grid(n: number, diameter: number): { projected: Float32Array; alpha: Float32Array; names: string[]; degree: Int32Array } {
  const projected = new Float32Array(n * PROJECTED);
  for (let i = 0; i < n; i++) {
    projected[i * PROJECTED] = LEFT + (i % COLUMNS) * COLUMN;
    projected[i * PROJECTED + 1] = TOP + Math.floor(i / COLUMNS) * ROW;
    projected[i * PROJECTED + 2] = 1;
    projected[i * PROJECTED + 3] = diameter / 2;
  }
  return { projected, alpha: new Float32Array(n).fill(BASE_DOT_ALPHA), names: Array.from({ length: n }, (_, i) => `record-${i}`), degree: new Int32Array(n) };
}

const scene = (g: ReturnType<typeof grid>, over: Partial<LabelScene> = {}): LabelScene => ({
  ...g, width: WIDTH, height: HEIGHT, hover: -1, picked: -1, matches: [], members: null, labelsAll: false, byDegree: new Int32Array(0), ...over,
});
const labelled = (s: LabelScene): number[] => chooseLabels(s).map((l) => l.index).sort((a, b) => a - b);

describe('the 14 px rule', () => {
  it('names a dot drawn at 14 px and not one drawn just under it', () => {
    const g = grid(2, B2_MIN_PX);
    g.projected[PROJECTED + 3] = (B2_MIN_PX - 0.1) / 2;
    expect(labelled(scene(g))).toEqual([0]);
  });

  it('names nothing when every dot is small', () => {
    expect(labelled(scene(grid(30, B2_MIN_PX - 1)))).toEqual([]);
  });

  it('names a small dot under the pointer, the picked one and the search matches', () => {
    const g = grid(6, 4);
    const placed = chooseLabels(scene(g, { hover: 1, picked: 3, matches: [4, 5] }));
    expect(placed.map((l) => [l.index, l.kind]).sort()).toEqual([[1, 'hover'], [3, 'pick'], [4, 'match'], [5, 'match']]);
    expect(placed.find((l) => l.index === 3)?.text).toBe('record-3');
  });

  it('under a pick names the members and not a large dot outside them', () => {
    const g = grid(4, 4);
    g.projected[2 * PROJECTED + 3] = B2_MIN_PX;
    expect(labelled(scene(g, { picked: 0, members: [0, 1] }))).toEqual([0, 1]);
  });

  it('names no dot behind the camera, even under the pointer, and no faded dot by size', () => {
    const g = grid(3, B2_MIN_PX * 2);
    g.projected[0] = Number.NaN; g.projected[1] = Number.NaN;
    g.alpha[2] = PICK_ALPHA_MIN / 2;
    expect(labelled(scene(g, { hover: 0 }))).toEqual([1]);
  });
});

describe('the cap', () => {
  it(`names at most ${B2_CAP} dots, the most connected first`, () => {
    const n = 100;
    const g = grid(n, B2_MIN_PX * 2);
    for (let i = 0; i < n; i++) g.degree[i] = i;
    const names = labelled(scene(g));
    expect(names.length).toBe(B2_CAP);
    expect(LABEL_CAP).toBe(B2_CAP);
    expect(names[0]).toBe(n - B2_CAP);
  });
});

/**
 * bundle-443, the Labels toggle: with `labelsAll` on, no pick and no search, every dot drawn at PICK_ALPHA_MIN or more is a candidate, walked in
 * the cloud's `byDegree` order (most connected first, ties by index) and stopped at the cap of 45 placed labels, whatever its size on screen. A
 * pick or a search keeps its own rule, and the hovered and picked dots are named first as ever. Off, the 14 px rule is back.
 */
describe('the Labels toggle: every dot, most connected first (bundle-443)', () => {
  /** The cloud's own order: highest degree first, ties by index, as `parseGraphCloud` builds `byDegree`. */
  const orderOf = (degree: Int32Array): Int32Array =>
    Int32Array.from(Array.from(degree, (_, i) => i).sort((a, b) => degree[b] - degree[a] || a - b));
  /** `grid(n, 4)`: every dot far under the 14 px rule, its degree its index, so the most connected is the last. */
  function tiny(n: number): ReturnType<typeof grid> {
    const g = grid(n, 4);
    for (let i = 0; i < n; i++) g.degree[i] = i;
    return g;
  }
  const all = (g: ReturnType<typeof grid>, over: Partial<LabelScene> = {}): LabelScene => scene(g, { labelsAll: true, byDegree: orderOf(g.degree), ...over });
  const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

  it('names dots drawn far under 14 px, where without the toggle none is named', () => {
    const g = tiny(30);
    expect(labelled(all(g))).toEqual(range(0, 29));
    expect(labelled(scene(g, { labelsAll: false, byDegree: orderOf(g.degree) })), 'the toggle off is the 14 px rule again').toEqual([]);
  });

  it('keeps the cap of 45 and takes the 45 most connected, in the order of byDegree', () => {
    const g = tiny(100);
    const placed = chooseLabels(all(g));
    expect(placed).toHaveLength(45);
    expect(placed.map((l) => l.index), 'the most connected first').toEqual(range(55, 99).reverse());
  });

  it('walks past a dot drawn under PICK_ALPHA_MIN, and names one drawn just over it', () => {
    const g = tiny(60);
    for (let i = 50; i < 60; i++) g.alpha[i] = PICK_ALPHA_MIN / 2;
    g.alpha[49] = PICK_ALPHA_MIN * 1.05;
    expect(labelled(all(g)), 'the ten faded dots are passed over and the walk goes on to fill the cap').toEqual(range(5, 49));
  });

  it('walks past a dot behind the camera, which has no screen position', () => {
    const g = tiny(50);
    for (let i = 45; i < 50; i++) { g.projected[i * PROJECTED] = Number.NaN; g.projected[i * PROJECTED + 1] = Number.NaN; }
    expect(labelled(all(g))).toEqual(range(0, 44));
  });

  it('still places no two labels over each other: the dot that collides is passed over and the cap is counted in labels placed', () => {
    const g = tiny(4);
    g.projected[PROJECTED] = g.projected[0]; g.projected[PROJECTED + 1] = g.projected[1];
    g.degree.set([3, 2, 1, 0]);
    expect(labelled(all(g))).toEqual([0, 2, 3]);
  });

  it('leaves a pick and a search their own rule: the members, or the matches, are named and not every dot', () => {
    const g = tiny(10);
    expect(labelled(all(g, { picked: 3, members: [3, 4] }))).toEqual([3, 4]);
    expect(labelled(all(g, { matches: [7] }))).toEqual([7]);
  });

  it('names the dot under the pointer first, within the cap, and fills the rest from the walk', () => {
    const g = tiny(100);
    const placed = chooseLabels(all(g, { hover: 0 }));
    expect(placed).toHaveLength(45);
    expect(placed[0]).toMatchObject({ index: 0, kind: 'hover' });
    expect(placed.map((l) => l.index).sort((a, b) => a - b)).toEqual([0, ...range(56, 99)]);
  });

  it('chooses 45 labels among 100k dots too small for the 14 px rule within 8 ms, walking the head of byDegree and not sorting the cloud', () => {
    // 8 ms: choosing by a pool of every dot sorted by degree costs 26 ms here (measured: 112,324 indexes, node, comparator sort, three runs 26.1 to 26.5 ms);
    // the lazy walk reads about a hundred entries of the byDegree order (the 45 placed and the few that collide), so a few ms is generous for it.
    // The cloud is the kinds cloud of the budgets at 100k (core/graph-cloud/budgets.spec.ts), on its 1280 x 800 canvas, its dots scattered as there.
    const LABELS_ALL_MS = 8, TOO_SMALL_RADIUS = 3, PLACED_RANK_CEILING = 600, W = 1280, H = 800;
    const kinds = syntheticCloud100k({ kinds: true });
    const total = kinds.ids.length;
    let seed = 7;
    const next = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 - 0.5; };
    const positions = Float32Array.from({ length: total * 3 }, () => next() * 4000);
    const sizes = Float32Array.from(kinds.degree, (d) => dotSize(d));
    const cam = fitCamera(DEFAULT_CAMERA, positions, null, W, H);
    const projected = projectDots(positions, sizes, cam, W, H);
    for (let i = 0; i < total; i++) projected[i * PROJECTED + 3] = TOO_SMALL_RADIUS;
    const big: LabelScene = {
      projected, alpha: new Float32Array(total).fill(BASE_DOT_ALPHA), names: kinds.names, degree: kinds.degree, byDegree: kinds.byDegree,
      width: W, height: H, hover: -1, picked: -1, matches: [], members: null, labelsAll: true,
    };
    let placed: PlacedLabel[] = [];
    // the walk reads about a hundred entries and costs well under a millisecond: 20 passes a reading still read 0 on a clock that ticks in 10 ms
    // (testing/thread-cpu-time.ts), so a reading times 500 (each tick then counts 0.02 ms)
    const { ms } = leastThreadCpuMs(() => { placed = chooseLabels(big); }, undefined, undefined, 500);
    expect(placed, 'the cap, with no dot big enough for the 14 px rule').toHaveLength(45);
    const rank = new Int32Array(total);
    kinds.byDegree.forEach((record, k) => { rank[record] = k; });
    const ranks = placed.map((l) => rank[l.index]);
    expect(ranks, 'in the order of byDegree').toEqual([...ranks].sort((a, b) => a - b));
    expect(ranks[ranks.length - 1], 'from the head of it').toBeLessThan(PLACED_RANK_CEILING);
    expect(ms, `labelsAll ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(LABELS_ALL_MS);
  });
});

describe('the labels of the lines (bundle-443)', () => {
  /** A hundred and twenty dots in pairs on a grid, each pair joined by an edge 60 px long and the pairs 120 px apart: sixty lines whose labels collide with none. */
  const PAIRS = 60;
  const lines = cloudOf({
    ids: Array.from({ length: PAIRS * 2 }, (_, i) => `n${i}`),
    edges: Array.from({ length: PAIRS }, (_, k) => [`n${k * 2}`, `n${k * 2 + 1}`] as [string, string]),
  }, 'r1');
  const spread = (): Float32Array => {
    const p = new Float32Array(PAIRS * 2 * PROJECTED);
    for (let k = 0; k < PAIRS; k++) {
      const x = LEFT + (k % COLUMNS) * COLUMN, y = TOP + Math.floor(k / COLUMNS) * ROW;
      for (const [dot, dx] of [[k * 2, 0], [k * 2 + 1, 60]] as const) { p[dot * PROJECTED] = x + dx; p[dot * PROJECTED + 1] = y; p[dot * PROJECTED + 2] = 1; p[dot * PROJECTED + 3] = 2; }
    }
    return p;
  };
  const everyLine = Array.from({ length: PAIRS }, (_, e) => e);

  it('names at most 40 lines, the first 40 of the list it is given, each with its label', () => {
    const placed = edgeLabelsAt(lines, everyLine, spread(), WIDTH, HEIGHT, -1);
    expect(placed).toHaveLength(40);
    expect(placed.map((l) => l.edge)).toEqual(everyLine.slice(0, 40));
    expect(placed.every((l) => l.text === 'joins')).toBe(true);
  });

  it('writes the label of the line\'s own kind of join: an edge its label, a link its class word', () => {
    const c = kindsCloudOf({
      records: [{ id: 'e0', kind: 'entity' }, { id: 'e1', kind: 'entity' }, { id: 'f0', kind: 'fact' }],
      edges: [[0, 1]], links: [[2, 0]],
    });
    const p = new Float32Array(3 * PROJECTED);
    [[100, 100], [300, 100], [200, 300]].forEach(([x, y], i) => { p[i * PROJECTED] = x; p[i * PROJECTED + 1] = y; p[i * PROJECTED + 2] = 1; p[i * PROJECTED + 3] = 4; });
    const placed = edgeLabelsAt(c, [0, 1], p, WIDTH, HEIGHT, -1);
    expect(placed.map((l) => [l.edge, l.text])).toEqual([[0, 'joins'], [1, 'about']]);
  });

  it('passes over a line with an end behind the camera, or whose middle lies outside the view', () => {
    const p = spread();
    p[0] = Number.NaN; p[1] = Number.NaN; // line 0: its first end has no screen position
    p[(2 * 2) * PROJECTED] = WIDTH + 400; p[(2 * 2 + 1) * PROJECTED] = WIDTH + 500; // line 2: both ends far right of the view
    const placed = edgeLabelsAt(lines, [0, 1, 2, 3], p, WIDTH, HEIGHT, -1);
    expect(placed.map((l) => l.edge)).toEqual([1, 3]);
  });
});

describe('the first picture of y-flows', () => {
  it('names up to four records, each by the 14 px rule, before anything is hovered, searched or picked', () => {
    const cloud = parseGraphCloud(yflows as unknown as GraphCloudAnswer);
    let positions: Float32Array = new Float32Array(0);
    runLayoutRequest({ count: cloud.ids.length, src: cloud.src, dst: cloud.dst, seed: LAYOUT_SEED, ticks: FULL_LAYOUT_TICKS, every: STREAM_EVERY }, (m) => {
      if (m.kind === 'done') positions = m.positions;
    });
    const sizes = Float32Array.from(cloud.degree, (d) => dotSize(d));
    const camera = fitCamera(DEFAULT_CAMERA, positions, null, WIDTH, HEIGHT);
    const projected = projectDots(positions, sizes, camera, WIDTH, HEIGHT);
    const s: LabelScene = {
      projected, alpha: new Float32Array(cloud.ids.length).fill(BASE_DOT_ALPHA), names: cloud.names, degree: cloud.degree,
      width: WIDTH, height: HEIGHT, hover: -1, picked: -1, matches: [], members: null, labelsAll: false, byDegree: cloud.byDegree,
    };
    // the fit frames the 97th percentile (Q-1075, mockup C), a little tighter than every point: the few biggest hubs reach the rule's 14 px, no other dot
    const first = labelled(s);
    expect(first.length, `the first picture names at most ${FIRST_PICTURE_HUBS}: the biggest hubs`).toBeLessThanOrEqual(FIRST_PICTURE_HUBS);
    for (const i of first) expect(projected[i * PROJECTED + 3] * 2, `record ${i} is named by the 14 px rule`).toBeGreaterThanOrEqual(B2_MIN_PX);
    // the control: a record that is not named at first is named once hovered, so the answer above is the rule's and not a picture with nothing on it
    const unnamed = cloud.ids.findIndex((_, i) => !first.includes(i));
    expect(labelled({ ...s, hover: unnamed })).toContain(unnamed);
  });
});
