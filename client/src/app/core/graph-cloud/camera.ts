/**
 * The cloud's orbit camera (Q-1074): where the Graph tab looks from, as a plain value, and every move on it as a pure function, so the moves are
 * asserted without a GPU and the tab keeps one value it can hand to the renderer, a flight or a spec.
 *
 * The camera circles a target at a distance: `theta` turns it round the vertical axis, `phi` is its angle from straight above. This is mockup C's
 * camera (F-48), made pure.
 *
 * What it prevents:
 * - A view turned upside down. `phi` stays {@link POLE_MARGIN} short of either pole, so up on the screen is up in the cloud; `theta` is kept within
 *   one turn, so orbiting for ever neither stops nor loses precision.
 * - A zoom that passes through the target or out of the cloud: the distance stays within {@link MIN_DISTANCE} and {@link MAX_DISTANCE}, and a
 *   factor that is not a positive number leaves it as it was.
 * - A fit that cuts records off, answers NaN, or is shrunk by a few outliers. `fitCamera` frames the smallest sphere round the set's centre that
 *   holds {@link FIT_SHARE} of its points (every point of a set of 33 or fewer), with {@link FIT_MARGIN} to spare, through the narrower of the
 *   two view angles; one point is framed with {@link MIN_FIT_RADIUS} round it, and an empty set leaves the camera where it was.
 * - Motion for a person who asked for none: under reduced motion a flight lands at once.
 */
import { AXIS_X as X, AXIS_Y as Y, AXIS_Z as Z, DIM } from '../diagram-layout/placement-3d';

export type Vec3 = readonly [number, number, number];

export interface OrbitCamera {
  readonly target: Vec3;
  readonly distance: number;
  /** The turn round the vertical axis, radians, within one turn. */
  readonly theta: number;
  /** The angle from straight above, radians, within the poles' margin. */
  readonly phi: number;
  /** The vertical field of view, radians. */
  readonly fov: number;
}

const TURN = 2 * Math.PI;
const HALF = 0.5;
const DEGREES_PER_HALF_TURN = 180;
/** How near either pole the camera may come, radians. */
export const POLE_MARGIN = 0.05;
/** How near the target and how far from it the camera may be. */
export const MIN_DISTANCE = 5;
export const MAX_DISTANCE = 1_000_000;
/** The near and far planes, as a share and a multiple of the distance: the near plane at least one unit away. */
const NEAR_SHARE = 1 / 500;
const FAR_MULTIPLE = 20;
/** Room left round a fitted set, as a factor on the distance that frames it exactly. */
export const FIT_MARGIN = 1.02;
/** The share of a fitted set that is framed, nearest first (mockup C: the 97th percentile): a few far outliers do not shrink the rest. */
export const FIT_SHARE = 0.97;
/** The smallest radius a fit frames: one record with a neighbour or two is framed with some cloud round it. */
export const MIN_FIT_RADIUS = 170;
/** How long a flight between two views takes, ms. */
export const FLY_MS = 750;
/** Mockup C's vertical field of view. */
export const FIELD_OF_VIEW = (50 * Math.PI) / DEGREES_PER_HALF_TURN;

/** Mockup C's first view, before a fit. */
export const DEFAULT_CAMERA: OrbitCamera = Object.freeze({ target: [0, 0, 0] as Vec3, distance: 1000, theta: 0.33, phi: 1.32, fov: FIELD_OF_VIEW });

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const wrap = (a: number): number => ((a % TURN) + TURN) % TURN;

/** Turn the camera round the target: `dTheta` round the vertical axis, `dPhi` towards the pole below (negative: above). */
export function orbit(cam: OrbitCamera, dTheta: number, dPhi: number): OrbitCamera {
  const theta = Number.isFinite(dTheta) ? wrap(cam.theta + dTheta) : cam.theta;
  const phi = Number.isFinite(dPhi) ? clamp(cam.phi + dPhi, POLE_MARGIN, Math.PI - POLE_MARGIN) : cam.phi;
  return { ...cam, theta, phi };
}

/** Move the camera towards the target (factor under one) or away from it, within the distance bounds. */
export function zoom(cam: OrbitCamera, factor: number): OrbitCamera {
  if (!(factor > 0) || !Number.isFinite(factor)) return cam;
  return { ...cam, distance: clamp(cam.distance * factor, MIN_DISTANCE, MAX_DISTANCE) };
}

/** Where the camera stands. */
export function eyeOf(cam: OrbitCamera): Vec3 {
  const { target: t, distance: d, theta, phi } = cam;
  return [t[X] + d * Math.sin(phi) * Math.sin(theta), t[Y] + d * Math.cos(phi), t[Z] + d * Math.sin(phi) * Math.cos(theta)];
}

/** The screen's right and up, in the cloud. */
function screenAxes(cam: OrbitCamera): { right: Vec3; up: Vec3 } {
  const { theta, phi } = cam;
  return {
    right: [Math.cos(theta), 0, -Math.sin(theta)],
    up: [-Math.cos(phi) * Math.sin(theta), Math.sin(phi), -Math.cos(phi) * Math.cos(theta)],
  };
}

/**
 * Move the target with a drag of `dx`, `dy` CSS pixels in a view `viewHeight` pixels high: the cloud follows the pointer at the target's depth,
 * and the camera keeps its angle and distance.
 */
export function pan(cam: OrbitCamera, dx: number, dy: number, viewHeight: number): OrbitCamera {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !(viewHeight > 0)) return cam;
  const perPixel = (cam.distance * 2 * Math.tan(cam.fov * HALF)) / viewHeight;
  const { right, up } = screenAxes(cam);
  const step = (k: number): number => (-dx * right[k] + dy * up[k]) * perPixel;
  return { ...cam, target: [cam.target[X] + step(X), cam.target[Y] + step(Y), cam.target[Z] + step(Z)] };
}

/** A column-major 4x4 product `a * b`. */
function multiply(a: Float32Array, b: Float32Array): Float32Array {
  const SIDE = 4;
  const out = new Float32Array(SIDE * SIDE);
  for (let c = 0; c < SIDE; c++) {
    for (let r = 0; r < SIDE; r++) {
      let s = 0;
      for (let k = 0; k < SIDE; k++) s += a[k * SIDE + r] * b[c * SIDE + k];
      out[c * SIDE + r] = s;
    }
  }
  return out;
}

function perspective(fov: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fov * HALF);
  const depth = (far + near) / (near - far);
  const twoFarNear = (2 * far * near) / (near - far);
  return Float32Array.of(
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, depth, -1,
    0, 0, twoFarNear, 0,
  );
}

function lookAt(eye: Vec3, cam: OrbitCamera): Float32Array {
  const { right: x, up: y } = screenAxes(cam);
  const z: Vec3 = [Math.sin(cam.phi) * Math.sin(cam.theta), Math.cos(cam.phi), Math.sin(cam.phi) * Math.cos(cam.theta)];
  const dot = (v: Vec3): number => v[X] * eye[X] + v[Y] * eye[Y] + v[Z] * eye[Z];
  return Float32Array.of(
    x[X], y[X], z[X], 0,
    x[Y], y[Y], z[Y], 0,
    x[Z], y[Z], z[Z], 0,
    -dot(x), -dot(y), -dot(z), 1,
  );
}

/** The column-major view-projection matrix the renderer draws with, for a view `width` by `height`. */
export function viewProjection(cam: OrbitCamera, width: number, height: number): Float32Array {
  const aspect = width > 0 && height > 0 ? width / height : 1;
  return multiply(perspective(cam.fov, aspect, nearPlane(cam), cam.distance * FAR_MULTIPLE), lookAt(eyeOf(cam), cam));
}

/** How far in front of the eye the view starts: a point nearer than this is clipped away, drawn nowhere, so it cannot be picked either. */
export function nearPlane(cam: OrbitCamera): number {
  return Math.max(1, cam.distance * NEAR_SHARE);
}

/**
 * The centre of the points at `indices` (all when null) and the distance from it to the farthest of them; null for no point. With a `share` under
 * one the radius is the distance that holds that share of the points (nearest rank: of 100 points a share of 0.97 leaves out the farthest 3, and
 * a set of 33 or fewer leaves out none), so a few outliers do not set it.
 */
export function boundingSphere(positions: Float32Array, indices: ArrayLike<number> | null, share = 1): { centre: Vec3; radius: number } | null {
  const n = indices ? indices.length : Math.floor(positions.length / DIM);
  if (n === 0) return null;
  const at = (k: number): number => (indices ? indices[k] : k) * DIM;
  let cx = 0, cy = 0, cz = 0;
  for (let k = 0; k < n; k++) { const i = at(k); cx += positions[i + X]; cy += positions[i + Y]; cz += positions[i + Z]; }
  cx /= n; cy /= n; cz /= n;
  const distances = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const i = at(k);
    distances[k] = Math.hypot(positions[i + X] - cx, positions[i + Y] - cy, positions[i + Z] - cz);
  }
  const r = share >= 1 ? distances.reduce((far, d) => Math.max(far, d), 0) : distances.sort()[Math.max(0, Math.ceil(share * n) - 1)];
  if (![cx, cy, cz, r].every(Number.isFinite)) return null;
  return { centre: [cx, cy, cz], radius: r };
}

/**
 * The camera turned to frame the points at `indices` (all when null) in a view `width` by `height`: same angles, the target at their centre, and
 * the distance at which their bounding sphere fits the narrower view angle with {@link FIT_MARGIN} to spare. No point: the camera as it was.
 */
export function fitCamera(cam: OrbitCamera, positions: Float32Array, indices: ArrayLike<number> | null, width: number, height: number): OrbitCamera {
  const sphere = boundingSphere(positions, indices, FIT_SHARE);
  if (!sphere) return cam;
  const aspect = width > 0 && height > 0 ? width / height : 1;
  const angle = aspect < 1 ? 2 * Math.atan(Math.tan(cam.fov * HALF) * aspect) : cam.fov;
  const distance = (Math.max(sphere.radius, MIN_FIT_RADIUS) / Math.sin(angle * HALF)) * FIT_MARGIN;
  return { ...cam, target: sphere.centre, distance: clamp(distance, MIN_DISTANCE, MAX_DISTANCE) };
}

/** A flight from one view to another: the camera at each moment of it, and whether it has landed. */
export interface Flight {
  at(elapsedMs: number): OrbitCamera;
  done(elapsedMs: number): boolean;
}

/**
 * Ease in and out over `t` from 0 to 1 (slow off, fast between, slow on): the camera's flight, the tab's pull forward, and the Data model's
 * route motion, hover fade and crossfade move by it.
 */
export const ease = (t: number): number => (t < HALF ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;

/** The flight from `from` to `to` over {@link FLY_MS}; under reduced motion it has landed at its first frame. */
export function flyTo(from: OrbitCamera, to: OrbitCamera, reducedMotion: boolean): Flight {
  if (reducedMotion) return { at: () => to, done: () => true };
  /** The turn round the vertical axis the short way: never more than half a turn. */
  const turnBetween = wrap(to.theta - from.theta + Math.PI) - Math.PI;
  return {
    at(elapsedMs: number): OrbitCamera {
      const t = clamp(elapsedMs / FLY_MS, 0, 1);
      if (t >= 1) return to;
      if (!(t > 0)) return from;
      const k = ease(t);
      return {
        target: [lerp(from.target[X], to.target[X], k), lerp(from.target[Y], to.target[Y], k), lerp(from.target[Z], to.target[Z], k)],
        distance: lerp(from.distance, to.distance, k), theta: wrap(from.theta + turnBetween * k), phi: lerp(from.phi, to.phi, k), fov: lerp(from.fov, to.fov, k),
      };
    },
    done: (elapsedMs: number): boolean => elapsedMs >= FLY_MS,
  };
}
