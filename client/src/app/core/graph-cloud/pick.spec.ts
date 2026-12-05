/**
 * Picking a dot of the cloud (Q-1074): the dot under the pointer, read from the dots projected the way the renderer draws them, with no GPU.
 *
 * Each case is a clause of row B1 of the f48 decomposition: the nearest dot under the pointer within its drawn radius, or none; a dot behind a
 * nearer one is not picked, even where it lies closer to the pointer on the screen or comes first; a faded dot (its alpha under the pick
 * threshold) is not picked, and the dot behind it is.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CAMERA, type OrbitCamera } from './camera';
import { PICK_ALPHA_MIN, PROJECTED, PROJECTED_RADIUS, PROJECTED_SX, PROJECTED_SY, pickDot, projectDots } from './pick';
import { MIN_POINT_PX, POINT_VERTEX_SHADER } from './shaders';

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
