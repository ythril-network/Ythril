/**
 * Picking a dot of the cloud (Q-1074): the dot under the pointer, read from the dots projected the way the renderer draws them, with no GPU.
 *
 * Each case is a clause of row B1 of the f48 decomposition: the nearest dot under the pointer within its drawn radius, or none; a dot behind a
 * nearer one is not picked, even where it lies closer to the pointer on the screen or comes first; a faded dot (its alpha under the pick
 * threshold) is not picked, and the dot behind it is.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CAMERA, type OrbitCamera } from './camera';
import {
  HIT_SLOP_PX, LINE_HIT_PX, LINE_PICK_ALPHA_MIN, MIN_HIT_PX, PICK_ALPHA_MIN, PROJECTED, PROJECTED_RADIUS, PROJECTED_SX, PROJECTED_SY, pickAt, pickDot, pickLine, projectDots,
} from './pick';
import { MIN_POINT_PX, POINT_VERTEX_SHADER } from './shaders';
import { DENSE_EDGES, baseEdgeAlpha } from './renderer';
import { LIT_EDGE_ALPHA } from './neighbourhood';

describe('the one point-size floor and the offsets of a projected dot', () => {
  it('the dot shader floors the point size at the floor pick draws with, in device pixels', () => {
    expect(POINT_VERTEX_SHADER).toContain(`max(${MIN_POINT_PX.toFixed(1)},`);
  });

  it('a speck is drawn, and picked, at half the floor across its middle, and the offsets address the projected numbers', () => {
    const cam: OrbitCamera = DEFAULT_CAMERA;
    const HEIGHT = 600, WIDTH = 800, MIDDLE = 0.5;
    const projected = projectDots(Float32Array.from([0, 0, 0]), Float32Array.from([0]), cam, WIDTH, HEIGHT);
    expect(projected).toHaveLength(PROJECTED);
    expect(projected[PROJECTED_RADIUS]).toBe(MIN_POINT_PX * MIDDLE);
    expect(projected[PROJECTED_SX]).toBeCloseTo(WIDTH * MIDDLE, 3);
    expect(projected[PROJECTED_SY]).toBeCloseTo(HEIGHT * MIDDLE, 3);
  });
});

const W = 800, H = 600;
/** The camera looks down the z axis at the origin from this far. */
const CAM: OrbitCamera = { ...DEFAULT_CAMERA, target: [0, 0, 0], distance: 400, theta: 0, phi: Math.PI / 2 };
const SIZE = 20;
const OPAQUE = 0.9;

/** Screen x, y, depth and drawn radius of dot `i`. */
const dot = (p: Float32Array, i: number) => ({ x: p[i * 4], y: p[i * 4 + 1], depth: p[i * 4 + 2], radius: p[i * 4 + 3] });

describe('projecting the dots', () => {
  it('puts the target in the middle of the view, a dot above it higher up, and draws a nearer dot larger', () => {
    const pos = Float32Array.of(0, 0, 0, 0, 50, 0, 0, 0, 200);
    const p = projectDots(pos, Float32Array.of(SIZE, SIZE, SIZE), CAM, W, H);
    expect(dot(p, 0).x).toBeCloseTo(W / 2, 3);
    expect(dot(p, 0).y).toBeCloseTo(H / 2, 3);
    expect(dot(p, 1).y).toBeLessThan(dot(p, 0).y);
    expect(dot(p, 2).depth).toBeLessThan(dot(p, 0).depth);
    expect(dot(p, 2).radius).toBeGreaterThan(dot(p, 0).radius);
  });
});

describe('picking', () => {
  it('answers the dot under the pointer within its drawn radius, and none beyond it', () => {
    const pos = Float32Array.of(-100, 0, 0, 100, 0, 0);
    const p = projectDots(pos, Float32Array.of(SIZE, SIZE), CAM, W, H);
    const alpha = Float32Array.of(OPAQUE, OPAQUE);
    const right = dot(p, 1);
    expect(pickDot(p, alpha, right.x + right.radius * 0.5, right.y)).toBe(1);
    expect(pickDot(p, alpha, dot(p, 0).x, dot(p, 0).y)).toBe(0);
    expect(pickDot(p, alpha, W / 2, H / 2)).toBe(-1);
    expect(pickDot(p, alpha, right.x, right.y + right.radius * 4)).toBe(-1);
  });

  it('picks the dot whose centre is nearest the pointer on the screen, not a nearer-to-the-camera dot a few pixels off (mockup C)', () => {
    const pos = Float32Array.of(0, 0, -150, 2, 0, 150);
    const p = projectDots(pos, Float32Array.of(SIZE, SIZE), CAM, W, H);
    const alpha = Float32Array.of(OPAQUE, OPAQUE);
    const behind = dot(p, 0), front = dot(p, 1);
    expect(behind.depth).toBeGreaterThan(front.depth);
    expect(Math.hypot(front.x - behind.x, front.y - behind.y), 'the near dot is within reach of the pointer').toBeGreaterThan(3);
    expect(pickDot(p, alpha, behind.x, behind.y), 'the pointer is on the far dot\'s centre').toBe(0);
    expect(pickDot(p, alpha, front.x, front.y)).toBe(1);
  });

  it('picks an opaque dot before a faded one within reach, and a faded one when no opaque one is, so a click on it moves the pick', () => {
    const pos = Float32Array.of(0, 0, 0, 5, 0, 0);
    const p = projectDots(pos, Float32Array.of(SIZE, SIZE), CAM, W, H);
    const faded = PICK_ALPHA_MIN / 2;
    expect(pickDot(p, Float32Array.of(faded, OPAQUE), dot(p, 0).x, dot(p, 0).y), 'the faded dot is under the pointer').toBe(1);
    expect(pickDot(p, Float32Array.of(OPAQUE, faded), dot(p, 1).x, dot(p, 1).y)).toBe(0);
    expect(pickDot(p, Float32Array.of(faded, faded), dot(p, 0).x, dot(p, 0).y)).toBe(0);
    expect(pickDot(p, Float32Array.of(0, 0), dot(p, 0).x, dot(p, 0).y), 'a dot drawn at no alpha is not there').toBe(-1);
  });

  it('does not pick a dot in front of the near plane, which the renderer clips away', () => {
    const eyeZ = 400;
    const nearZ = eyeZ - 1;
    const inFront = projectDots(Float32Array.of(0, 0, nearZ + 0.5), Float32Array.of(SIZE), CAM, W, H);
    expect(pickDot(inFront, Float32Array.of(OPAQUE), W / 2, H / 2)).toBe(-1);
    const beyond = projectDots(Float32Array.of(0, 0, nearZ - 1), Float32Array.of(SIZE), CAM, W, H);
    expect(pickDot(beyond, Float32Array.of(OPAQUE), W / 2, H / 2)).toBe(0);
  });

  it('does not pick a dot behind the camera', () => {
    const pos = Float32Array.of(0, 0, 900);
    const p = projectDots(pos, Float32Array.of(SIZE), CAM, W, H);
    expect(pickDot(p, Float32Array.of(OPAQUE), W / 2, H / 2)).toBe(-1);
    const front = projectDots(Float32Array.of(0, 0, 0), Float32Array.of(SIZE), CAM, W, H);
    expect(pickDot(front, Float32Array.of(OPAQUE), W / 2, H / 2)).toBe(0);
  });
});

/**
 * bundle-443: picking a line. `pickLine` reads the same projected buffer the dot pick reads (`PROJECTED` numbers per record, screen x and y first),
 * and answers the edge nearest the pointer within LINE_HIT_PX CSS pixels of its segment, passing over a line drawn under LINE_PICK_ALPHA_MIN.
 * The buffer is built by hand in screen pixels: the rule under test is a distance on the screen, not the camera.
 */
describe('picking a line (bundle-443)', () => {
  /** Four dots at screen positions: a pair 100 px apart on one row, and a second pair 4 px below it. */
  const SCREEN: ReadonlyArray<[number, number]> = [[100, 100], [300, 100], [100, 104], [300, 104], [500, 300]];
  const screen = (spots: ReadonlyArray<[number, number]> = SCREEN): Float32Array => {
    const p = new Float32Array(spots.length * PROJECTED);
    spots.forEach(([x, y], i) => { p[i * PROJECTED + PROJECTED_SX] = x; p[i * PROJECTED + PROJECTED_SY] = y; p[i * PROJECTED + 2] = 1; p[i * PROJECTED + PROJECTED_RADIUS] = 4; });
    return p;
  };
  /** Edge 0 joins dots 0 and 1 (the upper row), edge 1 dots 2 and 3 (4 px lower). */
  const SRC = Int32Array.of(0, 2), DST = Int32Array.of(1, 3);
  const OPAQUE_LINE = Float32Array.of(0.9, 0.9);
  /** The line is `y = 100`: the pointer this far below it, along its middle. */
  const below = (px: number): [number, number] => [200, 100 + px];

  it('picks the line within its hit distance of the segment, and none beyond it', () => {
    const p = screen();
    expect(pickLine(p, Int32Array.of(0), Int32Array.of(1), Float32Array.of(0.9), ...below(0)), 'on the line').toBe(0);
    expect(pickLine(p, Int32Array.of(0), Int32Array.of(1), Float32Array.of(0.9), ...below(LINE_HIT_PX - 0.2)), 'just inside the reach').toBe(0);
    expect(pickLine(p, Int32Array.of(0), Int32Array.of(1), Float32Array.of(0.9), ...below(-(LINE_HIT_PX - 0.2))), 'and on the other side').toBe(0);
    expect(pickLine(p, Int32Array.of(0), Int32Array.of(1), Float32Array.of(0.9), ...below(LINE_HIT_PX + 0.2)), 'just beyond the reach').toBe(-1);
    expect(pickLine(p, Int32Array.of(0), Int32Array.of(1), Float32Array.of(0.9), ...below(40)), 'far from it').toBe(-1);
  });

  it('measures to the segment and not to the line through it: the ends\' reach is round, and past it nothing is hit', () => {
    const p = screen();
    const one = [Int32Array.of(0), Int32Array.of(1), Float32Array.of(0.9)] as const;
    expect(pickLine(p, ...one, 100 - (LINE_HIT_PX - 0.2), 100), 'just before the first end').toBe(0);
    expect(pickLine(p, ...one, 300 + (LINE_HIT_PX - 0.2), 100), 'just past the second end').toBe(0);
    expect(pickLine(p, ...one, 100 - (LINE_HIT_PX + 3), 100), 'on the line\'s extension, past the reach of the end').toBe(-1);
    expect(pickLine(p, ...one, 300 + 60, 100), 'well along the extension').toBe(-1);
    expect(pickLine(p, ...one, 100 - 4, 100 + 4), 'near the end by the diagonal: 5.7 px away').toBe(-1);
  });

  it('answers the nearest of two lines within reach', () => {
    const p = screen();
    expect(pickLine(p, SRC, DST, OPAQUE_LINE, 200, 101), '1 px from the upper, 3 px from the lower').toBe(0);
    expect(pickLine(p, SRC, DST, OPAQUE_LINE, 200, 103), '3 px from the upper, 1 px from the lower').toBe(1);
    expect(pickLine(p, SRC, DST, OPAQUE_LINE, 200, 100 - 3), 'only the upper one is within reach').toBe(0);
    expect(pickLine(p, SRC, DST, OPAQUE_LINE, 200, 104 + 3), 'only the lower one is within reach').toBe(1);
  });

  it('passes over a line drawn under the pick floor, and picks the one beneath it', () => {
    const p = screen();
    const FADED = LINE_PICK_ALPHA_MIN / 2;
    expect(pickLine(p, SRC, DST, Float32Array.of(FADED, 0.9), 200, 100), 'the faded upper line is right under the pointer; the lower is 4 px off').toBe(1);
    expect(pickLine(p, SRC, DST, Float32Array.of(0, 0.9), 200, 100), 'a line drawn at no alpha is not there').toBe(1);
    expect(pickLine(p, SRC, DST, Float32Array.of(FADED, FADED), 200, 100), 'with both faded nothing is picked').toBe(-1);
  });

  // Bought by bundle-443 fix round 3: at 0.03 the floor sat under a dense cloud's base line (0.033), so a click on empty canvas tested two
  // million barely visible lines and the miss path missed its budget; a faint haze line is no click target, a lit or sparse one is.
  it('passes over a dense cloud\'s base line, and picks a sparse cloud\'s base line and a lit line', () => {
    const p = screen();
    const dense = Math.fround(baseEdgeAlpha(DENSE_EDGES + 1)), sparse = Math.fround(baseEdgeAlpha(DENSE_EDGES));
    expect(pickLine(p, SRC, DST, Float32Array.of(dense, dense), 200, 100), 'a dense base line under the pointer').toBe(-1);
    expect(pickLine(p, SRC, DST, Float32Array.of(sparse, sparse), 200, 100), 'a sparse base line under the pointer').toBe(0);
    expect(pickLine(p, SRC, DST, Float32Array.of(Math.fround(LIT_EDGE_ALPHA), dense), 200, 100), 'a lit line under the pointer').toBe(0);
  });

  it('picks a line drawn just over the floor: only what is under it is passed over', () => {
    const faint = Math.fround(LINE_PICK_ALPHA_MIN * 1.1);
    expect(pickLine(screen(), SRC, DST, Float32Array.of(faint, 0.9), 200, 100), 'the faint line is under the pointer, the other 4 px off').toBe(0);
  });

  it('answers -1 for no lines, and passes over a line whose end is behind the camera (no screen position)', () => {
    const p = screen();
    expect(pickLine(p, new Int32Array(0), new Int32Array(0), new Float32Array(0), 200, 100)).toBe(-1);
    p[PROJECTED_SX] = Number.NaN; p[PROJECTED_SY] = Number.NaN;
    expect(pickLine(p, SRC, DST, OPAQUE_LINE, 200, 100), 'the upper line has an end behind the camera; the lower one is 4 px away').toBe(1);
    expect(pickLine(p, Int32Array.of(0), Int32Array.of(1), Float32Array.of(0.9), 200, 100)).toBe(-1);
  });

  it('reads the buffer projectDots makes, so a line between two dots is picked where the renderer draws it', () => {
    const pos = Float32Array.of(-100, 0, 0, 100, 0, 0, 0, 90, 0);
    const p = projectDots(pos, Float32Array.of(SIZE, SIZE, SIZE), CAM, W, H);
    const a = dot(p, 0), b = dot(p, 1);
    const midX = (a.x + b.x) / 2, midY = (a.y + b.y) / 2;
    expect(pickLine(p, Int32Array.of(0, 1), Int32Array.of(1, 2), Float32Array.of(0.9, 0.9), midX, midY)).toBe(0);
    expect(pickLine(p, Int32Array.of(0), Int32Array.of(1), Float32Array.of(0.9), midX, midY + 40)).toBe(-1);
  });
});

describe('projecting into a kept buffer (bundle-443)', () => {
  const pos = Float32Array.of(0, 0, 0, 0, 50, 0, 0, 0, 200, 0, 0, 900);
  const sizes = Float32Array.of(SIZE, SIZE, SIZE, SIZE);

  it('writes into the buffer it is given when it is long enough, and answers that buffer', () => {
    const out = new Float32Array(4 * PROJECTED);
    const p = projectDots(pos, sizes, CAM, W, H, out);
    expect(p).toBe(out);
    expect(Array.from(p)).toEqual(Array.from(projectDots(pos, sizes, CAM, W, H)));
  });

  it('answers what a fresh projection answers whatever the buffer held before: nothing stale is read', () => {
    const fresh = projectDots(pos, sizes, CAM, W, H);
    const out = new Float32Array(4 * PROJECTED).fill(7777);
    projectDots(pos, sizes, CAM, W, H, out);
    for (let i = 0; i < 4; i++) {
      expect(dot(out, i).x, `dot ${i} x`).toEqual(dot(fresh, i).x);
      expect(dot(out, i).y, `dot ${i} y`).toEqual(dot(fresh, i).y);
      expect(dot(out, i).depth, `dot ${i} depth`).toEqual(dot(fresh, i).depth);
      if (Number.isFinite(dot(fresh, i).x)) expect(dot(out, i).radius, `dot ${i} radius`).toEqual(dot(fresh, i).radius);
    }
    expect(Number.isNaN(dot(out, 3).x), 'the dot behind the camera has no screen position, though the buffer held one').toBe(true);
  });

  it('makes a new buffer when the one given is too short, and leaves it alone', () => {
    const short = new Float32Array(2 * PROJECTED).fill(5);
    const p = projectDots(pos, sizes, CAM, W, H, short);
    expect(p).not.toBe(short);
    expect(p).toHaveLength(4 * PROJECTED);
    expect(Array.from(short)).toEqual(new Array(2 * PROJECTED).fill(5));
  });

  it('answers a record count by the positions given, not by the buffer, when the buffer is longer', () => {
    const long = new Float32Array(10 * PROJECTED);
    const p = projectDots(pos, sizes, CAM, W, H, long);
    expect(dot(p, 1).y).toBeLessThan(dot(p, 0).y);
    expect(dot(p, 2).depth).toBeLessThan(dot(p, 0).depth);
  });
});

describe('the one-pass pick the renderer runs', () => {
  it('answers what pickDot over projectDots answers: hidden, faded and opaque dots, dots behind the camera, and pointers at a reach\'s edge', () => {
    let seed = 11;
    const next = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const DOTS = 3000, SPREAD = 900, PROBES = 400;
    // a dense scatter, some of it behind the camera (z past its distance), sizes from a speck to large
    const pos = Float32Array.from({ length: DOTS * 3 }, () => (next() - 0.5) * SPREAD);
    const sizes = Float32Array.from({ length: DOTS }, () => next() * SIZE * 2);
    const alpha = Float32Array.from({ length: DOTS }, (_, i) => [0, PICK_ALPHA_MIN, OPAQUE][i % 3]);
    const p = projectDots(pos, sizes, CAM, W, H);
    let hits = 0, edges = 0;
    for (let k = 0; k < PROBES; k++) {
      const i = Math.floor(next() * DOTS);
      const d = dot(p, i);
      if (!Number.isFinite(d.x)) continue;
      // on a centre, and exactly at the reach's edge to the right, where a rounding difference would show
      const reach = Math.max(MIN_HIT_PX, d.radius + HIT_SLOP_PX);
      for (const [x, y] of [[d.x, d.y], [d.x + reach, d.y]] as const) {
        const want = pickDot(p, alpha, x, y);
        expect(pickAt(pos, sizes, alpha, CAM, W, H, x, y), `pointer at ${x}, ${y}`).toBe(want);
        if (want >= 0) hits++;
      }
      edges++;
    }
    expect(edges, 'the probes reached drawn dots').toBeGreaterThan(PROBES / 2);
    expect(hits, 'the probes picked something').toBeGreaterThan(edges / 2);
  });
});
