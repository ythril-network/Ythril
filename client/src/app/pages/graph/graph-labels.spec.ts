/**
 * Which dots carry a name label (Q-1075, row B2 of the f48 decomposition): a label for every dot drawn at 14 px or more, for the dot under the
 * pointer, for search matches and for the pick, at most 45, and none at first on the y-flows export laid out and fitted as the tab opens it.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CAMERA, fitCamera } from '../../core/graph-cloud/camera';
import { parseGraphCloud, type GraphCloudAnswer } from '../../core/graph-cloud/cloud';
import { FULL_LAYOUT_TICKS, LAYOUT_SEED, STREAM_EVERY } from '../../core/graph-cloud/layout-cache';
import { runLayoutRequest } from '../../core/graph-cloud/layout.worker';
import { PICK_ALPHA_MIN, PROJECTED, projectDots } from '../../core/graph-cloud/pick';
import { BASE_DOT_ALPHA, dotSize } from '../../core/graph-cloud/renderer';
import yflows from '../../core/graph-cloud/yflows-cloud.fixture.json';
import { chooseLabels, LABEL_CAP, type LabelScene } from './graph-labels';

const WIDTH = 1400, HEIGHT = 1000;
/** The label rule of row B2: a dot drawn this wide or wider is named. */
const B2_MIN_PX = 14;
/** The cap of row B2. */
const B2_CAP = 45;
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
  ...g, width: WIDTH, height: HEIGHT, hover: -1, picked: -1, matches: [], members: null, ...over,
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

describe('the first picture of y-flows', () => {
  it('names no record before anything is hovered, searched or picked', () => {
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
      width: WIDTH, height: HEIGHT, hover: -1, picked: -1, matches: [], members: null,
    };
    expect(labelled(s)).toEqual([]);
    // the control: the same picture hovered names that record, so the empty answer is the rule's and not a picture with nothing on it
    expect(labelled({ ...s, hover: 0 })).toEqual([0]);
  });
});
