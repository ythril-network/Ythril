/**
 * The cloud's orbit camera (Q-1074): orbit, zoom, pan, fit to a set and the flight between two views, as pure functions of a camera value, so the
 * Graph tab's moves are asserted without a GPU.
 *
 * Each case is a clause of row B1 of the f48 decomposition: orbit keeps up up and turns round without limit; zoom stays within its bounds; pan moves
 * the target; fit frames every point of a set with a margin, and one point or none without NaN; reduced motion jumps where the flight would ease.
 * A view is judged by projecting through `viewProjection`, the matrix the renderer draws with, so a camera that only looks right fails here.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CAMERA, FIT_MARGIN, MAX_DISTANCE, MIN_DISTANCE, FLY_MS, boundingSphere, ease, eyeOf, fitCamera, flyTo, orbit, pan, viewProjection, zoom, type OrbitCamera, type Vec3,
} from './camera';

describe('the easing the camera flies and the tab pulls with', () => {
  it('starts at 0, ends at 1, is 0.5 at the middle, and never goes back', () => {
    const MIDDLE = 0.5, STEPS = 20;
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    expect(ease(MIDDLE)).toBeCloseTo(MIDDLE, 10);
    for (let k = 1; k <= STEPS; k++) expect(ease(k / STEPS)).toBeGreaterThanOrEqual(ease((k - 1) / STEPS));
  });
});

const WIDE = { width: 1280, height: 720 };
const TALL = { width: 390, height: 780 };
const TURN = 2 * Math.PI;
/** A projected point inside the frame by this share of its half-width at least: fit's margin, seen on the screen. */
const FRAME_SLACK = 0.01;

/** Normalised device coordinates of `p` seen by `cam` in a view of `w` by `h`, with its clip w (the depth before the divide). */
function ndc(cam: OrbitCamera, w: number, h: number, p: Vec3): { x: number; y: number; w: number } {
  const m = viewProjection(cam, w, h);
  const cx = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
  const cy = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
  const cw = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
  return { x: cx / cw, y: cy / cw, w: cw };
}

const close = (a: Vec3, b: Vec3, digits = 6): void => {
  for (let k = 0; k < a.length; k++) expect(a[k]).toBeCloseTo(b[k], digits);
};
const finite = (cam: OrbitCamera): boolean => [...cam.target, cam.distance, cam.theta, cam.phi].every(Number.isFinite);
const at = (pos: Float32Array, i: number): Vec3 => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];

/** A cloud of `n` points spread unevenly round a centre away from the origin, with one far outlier: what fit must frame whole. */
function spread(n: number): Float32Array {
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    out[i * 3] = 300 + 120 * Math.cos(i * 1.7) * (i % 5);
    out[i * 3 + 1] = -80 + 90 * Math.sin(i * 0.9);
    out[i * 3 + 2] = 40 + 60 * Math.cos(i * 2.3) * (i % 3);
  }
  out[(n - 1) * 3] = 2400;
  return out;
}

describe('orbit', () => {
  it('keeps up up: past either pole the camera stops short, and a point above the target still draws above it', () => {
    let cam = DEFAULT_CAMERA;
    for (let k = 0; k < 400; k++) cam = orbit(cam, 0, 0.05);
    expect(cam.phi).toBeGreaterThan(0);
    expect(cam.phi).toBeLessThan(Math.PI);
    expect(ndc(cam, WIDE.width, WIDE.height, [0, 10, 0]).y).toBeGreaterThan(ndc(cam, WIDE.width, WIDE.height, [0, 0, 0]).y);
    for (let k = 0; k < 800; k++) cam = orbit(cam, 0, -0.05);
    expect(cam.phi).toBeGreaterThan(0);
    expect(cam.phi).toBeLessThan(Math.PI);
    expect(ndc(cam, WIDE.width, WIDE.height, [0, 10, 0]).y).toBeGreaterThan(ndc(cam, WIDE.width, WIDE.height, [0, 0, 0]).y);
  });

  it('turns round without limit: any number of whole turns lands where the remainder lands, and the angle stays within one turn', () => {
    const a = 0.7;
    const once = orbit(DEFAULT_CAMERA, a, 0);
    expect(eyeOf(once)[0]).not.toBeCloseTo(eyeOf(DEFAULT_CAMERA)[0], 1);
    const many = orbit(DEFAULT_CAMERA, a + 1000 * TURN, 0);
    close(eyeOf(many), eyeOf(once), 3);
    let spun = DEFAULT_CAMERA;
    for (let k = 0; k < 10_000; k++) spun = orbit(spun, 0.9, 0);
    expect(spun.theta).toBeGreaterThanOrEqual(0);
    expect(spun.theta).toBeLessThan(TURN);
  });
});

describe('zoom', () => {
  it('moves the camera by the factor and stays within its bounds however far it is pushed', () => {
    const half = zoom(DEFAULT_CAMERA, 0.5);
    expect(half.distance).toBeCloseTo(DEFAULT_CAMERA.distance * 0.5, 6);
    let near = DEFAULT_CAMERA, far = DEFAULT_CAMERA;
    for (let k = 0; k < 200; k++) { near = zoom(near, 0.5); far = zoom(far, 2); }
    expect(near.distance).toBe(MIN_DISTANCE);
    expect(far.distance).toBe(MAX_DISTANCE);
    expect(zoom(DEFAULT_CAMERA, Number.NaN).distance).toBe(DEFAULT_CAMERA.distance);
  });
});

describe('pan', () => {
  it('moves the target with the pointer: a drag to the right brings the target\'s old place to the right on the screen, and the eye keeps its offset', () => {
    const cam = orbit(DEFAULT_CAMERA, 0.4, -0.2);
    const moved = pan(cam, 50, 0, WIDE.height);
    expect(moved.target).not.toEqual(cam.target);
    expect(ndc(moved, WIDE.width, WIDE.height, cam.target).x).toBeGreaterThan(0);
    expect(ndc(moved, WIDE.width, WIDE.height, cam.target).y).toBeCloseTo(0, 6);
    const offset = (c: OrbitCamera): Vec3 => { const e = eyeOf(c); return [e[0] - c.target[0], e[1] - c.target[1], e[2] - c.target[2]]; };
    close(offset(moved), offset(cam));
    const down = pan(cam, 0, 50, WIDE.height);
    expect(ndc(down, WIDE.width, WIDE.height, cam.target).y).toBeLessThan(0);
  });
});

describe('fit to a set', () => {
  for (const view of [WIDE, TALL]) {
    it(`frames every point of the set but the farthest few with a margin, in a ${view.width} by ${view.height} view`, () => {
      const pos = spread(60);
      const cam = fitCamera(orbit(DEFAULT_CAMERA, 1.1, 0.3), pos, null, view.width, view.height);
      for (let i = 0; i < 59; i++) {
        const p = ndc(cam, view.width, view.height, at(pos, i));
        expect(p.w).toBeGreaterThan(0);
        expect(Math.abs(p.x)).toBeLessThan(1 - FRAME_SLACK);
        expect(Math.abs(p.y)).toBeLessThan(1 - FRAME_SLACK);
      }
    });
  }

  it('frames the 97th percentile of the distances, so a few far outliers do not shrink the cloud (mockup C)', () => {
    const pos = spread(100);
    for (const k of [97, 98, 99]) pos[k * 3] = 2400 + k * 100;
    const inside = fitCamera(DEFAULT_CAMERA, pos, null, WIDE.width, WIDE.height);
    const framesAll = boundingSphere(pos, null)?.radius ?? Number.NaN;
    const exact = (framesAll / Math.sin(DEFAULT_CAMERA.fov / 2)) * FIT_MARGIN;
    expect(inside.distance, 'the three outliers are left out of the frame').toBeLessThan(exact * 0.6);
    let framed = 0;
    for (let i = 0; i < 100; i++) {
      const p = ndc(inside, WIDE.width, WIDE.height, at(pos, i));
      if (p.w > 0 && Math.abs(p.x) < 1 && Math.abs(p.y) < 1) framed++;
    }
    expect(framed, 'at least 97 of 100 records are in the frame').toBeGreaterThanOrEqual(97);
  });

  it('frames every record of a small set whole: the percentile leaves out nobody below 34 records', () => {
    const pos = spread(30);
    const cam = fitCamera(DEFAULT_CAMERA, pos, null, WIDE.width, WIDE.height);
    for (let i = 0; i < 30; i++) {
      const p = ndc(cam, WIDE.width, WIDE.height, at(pos, i));
      expect(Math.abs(p.x)).toBeLessThan(1);
      expect(Math.abs(p.y)).toBeLessThan(1);
    }
  });

  it('frames only the indexes it is given, centred on them', () => {
    const pos = spread(60);
    const some = [2, 7, 11];
    const cam = fitCamera(DEFAULT_CAMERA, pos, some, WIDE.width, WIDE.height);
    const outlier = ndc(cam, WIDE.width, WIDE.height, at(pos, 59));
    expect(outlier.w <= 0 || Math.abs(outlier.x) > 1 || Math.abs(outlier.y) > 1).toBe(true);
    for (const i of some) {
      const p = ndc(cam, WIDE.width, WIDE.height, at(pos, i));
      expect(Math.abs(p.x)).toBeLessThan(1 - FRAME_SLACK);
      expect(Math.abs(p.y)).toBeLessThan(1 - FRAME_SLACK);
    }
  });

  it('frames one point with room round it, and leaves the camera as it was for none, with no NaN either way', () => {
    const pos = Float32Array.of(5, 6, 7, 900, 900, 900);
    const one = fitCamera(DEFAULT_CAMERA, pos, [0], WIDE.width, WIDE.height);
    expect(finite(one)).toBe(true);
    close(one.target, [5, 6, 7]);
    expect(one.distance).toBeGreaterThan(MIN_DISTANCE);
    const turned = orbit(DEFAULT_CAMERA, 0.3, 0);
    const none = fitCamera(turned, pos, [], WIDE.width, WIDE.height);
    expect(finite(none)).toBe(true);
    expect(none).toEqual(turned);
    expect(fitCamera(turned, new Float32Array(0), null, WIDE.width, WIDE.height)).toEqual(turned);
  });
});

describe('the flight to a view', () => {
  const to: OrbitCamera = { ...DEFAULT_CAMERA, target: [400, -100, 50], distance: 300 };

  it('eases from the old view to the new one over its time', () => {
    const f = flyTo(DEFAULT_CAMERA, to, false);
    expect(f.at(0)).toEqual(DEFAULT_CAMERA);
    expect(f.done(0)).toBe(false);
    const mid = f.at(FLY_MS / 2);
    expect(mid.distance).toBeLessThan(DEFAULT_CAMERA.distance);
    expect(mid.distance).toBeGreaterThan(to.distance);
    expect(f.at(FLY_MS)).toEqual(to);
    expect(f.done(FLY_MS)).toBe(true);
  });

  it('jumps at once under reduced motion: the first frame is the new view and the flight is over', () => {
    const f = flyTo(DEFAULT_CAMERA, to, true);
    expect(f.at(0)).toEqual(to);
    expect(f.done(0)).toBe(true);
  });
});
