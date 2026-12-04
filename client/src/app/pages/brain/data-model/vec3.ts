/**
 * The small arithmetic the Data model scene shares (D-96, the Q-1053 review): the one half, the one clamp, and the 3-vector functions the camera,
 * the geometry, the selection and the scene all need.
 *
 * ## What it answers
 *
 * Scalars and 3-vectors only, no camera and no scene: `clamp`, `HALF`, and `sub`, `scaled`, `dot`, `cross`, `unit`, `lerp3`, `midpoint`, `distance` on
 * `[x, y, z]`.
 *
 * ## What it prevents
 *
 * A copy of `clamp`, `dot`, `lerp` or `HALF` in each file that needed one: the copies agree until one is fixed (a zero vector that gave NaN) and the
 * others are not. `unit` of a zero vector is a zero vector here, so no caller can forget the guard.
 */
import type { Vec3 } from '../../../core/diagram-layout';

export type { Vec3 };

/** Half a length: the middle of a box, a pair, a segment. */
export const HALF = 0.5;

export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scaled = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** The vector at length one in the same direction; a zero vector stays a zero vector. */
export const unit = (a: Vec3): Vec3 => scaled(a, 1 / (Math.hypot(...a) || 1));
/** The point the share `t` of the way from `a` to `b`. */
export const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const midpoint = (a: Vec3, b: Vec3): Vec3 => [(a[0] + b[0]) * HALF, (a[1] + b[1]) * HALF, (a[2] + b[2]) * HALF];
export const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
