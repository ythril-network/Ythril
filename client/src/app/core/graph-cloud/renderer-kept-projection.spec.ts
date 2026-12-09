/**
 * One projection per camera and size, shared by the frame's labels and the dot pick (bundle-443, design B-F1; review of 2026-12-09, B1).
 *
 * A pick used to project every dot again (`pickAt`: one pass, but the same work as `projectDots`), so a click at 100k records paid for the
 * frame's projection and its own, and a pointer move paid for one on every move. Now `pick` reads the projection `project` kept for the same
 * camera, view size, positions and dot sizes, and projects (into a buffer of its own, once) only when one of those has moved since.
 * What it prevents: a hover that costs a projection per pointer move, and a pick answered from a projection of another view (a stale one
 * would pick the dot where it WAS).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CAMERA, type OrbitCamera } from './camera';
import { parseGraphCloud } from './cloud';
import { GlRecord, fakeGl } from './fake-webgl2.fixture';
import * as pick from './pick';
import { createCloudRenderer, type CloudRenderer } from './renderer';

vi.mock('./pick', async (importOriginal) => {
  const real = await importOriginal<typeof import('./pick')>();
  return { ...real, projectDots: vi.fn(real.projectDots) };
});

const RECORDS = 6;
const WIDTH = 800, HEIGHT = 600;
const ids = Array.from({ length: RECORDS }, (_, i) => `r${i}`);
const cloud = parseGraphCloud({
  space: 's', revision: 'r', members: ['s'], memberRecords: [RECORDS], ids, names: ids, types: ['T'], type: ids.map(() => 0),
  labels: ['joins'], edges: [0, 1, 0, 2], edgeLabel: [0, 0], edgesLeftOut: 0,
});
/** Record i on the x axis, 100 apart, record 0 at the origin. */
const spread = (step: number): Float32Array => Float32Array.from({ length: RECORDS * 3 }, (_, k) => (k % 3 === 0 ? (k / 3) * step : 0));
const projections = (): number => vi.mocked(pick.projectDots).mock.calls.length;

let r: CloudRenderer;
/** The projection itself, not the spied one: where the case looks for a dot is not a projection the renderer made. */
const real = await vi.importActual<typeof import('./pick')>('./pick');
/** Where dot `i` is on the screen in `camera`, by the same projection the renderer keeps. */
const screenOf = (camera: OrbitCamera, i: number, positions = spread(100)): [number, number] => {
  const p = real.projectDots(positions, new Float32Array(RECORDS).fill(2), camera, WIDTH, HEIGHT);
  return [p[i * real.PROJECTED], p[i * real.PROJECTED + 1]];
};

beforeEach(() => {
  vi.mocked(pick.projectDots).mockClear();
  r = createCloudRenderer({ width: 0, height: 0, getContext: () => fakeGl(new GlRecord()) }, cloud, spread(100));
  r.resize(WIDTH, HEIGHT, 1);
});

describe('the dot pick and the kept projection', () => {
  it('reads the projection the frame kept for the same camera: a pick after it projects nothing', () => {
    const kept = new Float32Array(RECORDS * pick.PROJECTED);
    r.project(DEFAULT_CAMERA, kept);
    const [x, y] = screenOf(DEFAULT_CAMERA, 2);
    const asked = projections();
    expect(r.pick(DEFAULT_CAMERA, x, y)).toBe(2);
    expect(projections() - asked, 'the pick projected the dots again').toBe(0);
  });

  it('projects once for a run of picks at one camera, as a hover moving over the canvas asks them', () => {
    const [x, y] = screenOf(DEFAULT_CAMERA, 3);
    const start = projections();
    for (let move = 0; move < 20; move++) expect(r.pick(DEFAULT_CAMERA, x + (move % 3), y)).toBe(3);
    expect(projections() - start, 'twenty pointer moves, one projection').toBe(1);
  });

  it('projects again once the camera, the positions, a dot\'s size or the view\'s size has moved, and answers what is there now', () => {
    const [x, y] = screenOf(DEFAULT_CAMERA, 2);
    expect(r.pick(DEFAULT_CAMERA, x, y)).toBe(2);
    const turned: OrbitCamera = { ...DEFAULT_CAMERA, theta: DEFAULT_CAMERA.theta + 1 };
    const [tx, ty] = screenOf(turned, 2);
    let count = projections();
    expect(r.pick(turned, tx, ty), 'the camera turned: the dot is where the new view puts it').toBe(2);
    expect(projections() - count, 'a new camera, a new projection').toBe(1);

    const moved = spread(260);
    const [mx, my] = screenOf(DEFAULT_CAMERA, 2, moved);
    count = projections();
    r.setPositions(moved);
    expect(r.pick(DEFAULT_CAMERA, mx, my), 'the positions moved: the dot is where it is now').toBe(2);
    expect(projections() - count).toBe(1);

    count = projections();
    r.setEmphasis(-1, 2);
    r.pick(DEFAULT_CAMERA, mx, my);
    expect(projections() - count, 'a hovered dot is drawn larger: its reach is another').toBe(1);

    count = projections();
    r.resize(WIDTH + 100, HEIGHT, 1);
    r.pick(DEFAULT_CAMERA, mx, my);
    expect(projections() - count, 'the view changed size').toBe(1);
  });
});
