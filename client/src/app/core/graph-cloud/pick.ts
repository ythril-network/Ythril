/**
 * Picking a dot of the cloud (Q-1074): which record is under the pointer, read from the dots projected the way the renderer draws them, with no GPU
 * and no read-back of pixels.
 *
 * `projectDots` answers, per record, its screen position in CSS pixels, its depth (the clip w: larger is farther) and the radius it is drawn at,
 * by the dot shader's own rule (size times the view's pixels per unit at depth one, over the depth, never under {@link MIN_POINT_PX}). A record
 * behind the camera, or in front of its near plane, gets no screen position. `pickDot` answers, of the records whose drawn disc, widened by
 * {@link HIT_SLOP_PX} and never narrower than {@link MIN_HIT_PX}, holds the pointer, the one whose centre is nearest it, an opaque dot (alpha at
 * least {@link OPAQUE_ALPHA}) before any faded one; or -1.
 *
 * What it prevents:
 * - A pick that goes to a dot the pointer is not on: a small dot a few pixels off and nearer the camera used to win over the dot under the
 *   pointer. The nearest centre on the screen wins (mockup C), so the pointer on a dot picks that dot.
 * - A click on a faded record that clears the pick instead of moving it: a faded dot is picked when no opaque dot is within reach, so the pick
 *   moves to it; only a dot drawn at no alpha (hidden) is passed over.
 * - Picking what the renderer does not draw: a record behind the camera or nearer than the near plane has no screen position.
 */
import { DIM, AXIS_X as X, AXIS_Y as Y, AXIS_Z as Z } from '../diagram-layout/placement-3d';
import { nearPlane, viewProjection, type OrbitCamera } from './camera';
import { MIN_POINT_PX } from './shaders';

/** Under this alpha a dot is faded: a pick fades the rest of the cloud well under it, and the labels give a faded dot none. */
export const PICK_ALPHA_MIN = 0.1;
/** From this alpha a dot is opaque, and is picked before a faded one within reach of the pointer (mockup C). */
export const OPAQUE_ALPHA = 0.5;
/** The pick widens each disc by this, and never picks with a radius under the minimum: a small dot stays easy to hit. */
export const HIT_SLOP_PX = 2;
export const MIN_HIT_PX = 7;
/** The numbers kept per dot: screen x, screen y, depth, drawn radius. */
export const PROJECTED = 4;
/** Where each of them sits in a dot's `PROJECTED` numbers, for every reader of `projectDots` (the labels read the screen position and the radius). */
export const PROJECTED_SX = 0, PROJECTED_SY = 1, PROJECTED_DEPTH = 2, PROJECTED_RADIUS = 3;
const SX = PROJECTED_SX, SY = PROJECTED_SY, DEPTH = PROJECTED_DEPTH, RADIUS = PROJECTED_RADIUS;
const HALF = 0.5;

/**
 * Every dot as the renderer draws it in a view `width` by `height` CSS pixels: `PROJECTED` numbers per record (screen x and y from the top left,
 * depth, drawn radius). A record behind the camera has NaN for its screen position.
 */
export function projectDots(positions: Float32Array, sizes: Float32Array, cam: OrbitCamera, width: number, height: number): Float32Array {
  const n = Math.floor(positions.length / DIM);
  const out = new Float32Array(n * PROJECTED);
  const m = viewProjection(cam, width, height);
  const pixelsPerUnit = height / (2 * Math.tan(cam.fov * HALF));
  const near = nearPlane(cam);
  const [m0, m1, , m3, m4, m5, , m7, m8, m9, , m11, m12, m13, , m15] = m;
  for (let i = 0; i < n; i++) {
    const x = positions[i * DIM + X], y = positions[i * DIM + Y], z = positions[i * DIM + Z];
    const w = m3 * x + m7 * y + m11 * z + m15;
    const o = i * PROJECTED;
    out[o + DEPTH] = w;
    if (!(w >= near)) { out[o + SX] = Number.NaN; out[o + SY] = Number.NaN; continue; }
    out[o + SX] = ((m0 * x + m4 * y + m8 * z + m12) / w * HALF + HALF) * width;
    out[o + SY] = (HALF - (m1 * x + m5 * y + m9 * z + m13) / w * HALF) * height;
    out[o + RADIUS] = Math.max(MIN_POINT_PX, (sizes[i] * pixelsPerUnit) / w) * HALF;
  }
  return out;
}

/** The record under the pointer at `x`, `y` (CSS pixels from the top left) among `projected` dots drawn at `alpha`, or -1 for none. */
export function pickDot(projected: Float32Array, alpha: Float32Array, x: number, y: number): number {
  let best = -1, bestFaded = true, bestDistance = Infinity;
  const n = Math.floor(projected.length / PROJECTED);
  for (let i = 0; i < n; i++) {
    if (!(alpha[i] > 0)) continue;
    const o = i * PROJECTED;
    const dx = projected[o + SX] - x, dy = projected[o + SY] - y;
    const reach = Math.max(MIN_HIT_PX, projected[o + RADIUS] + HIT_SLOP_PX);
    const distance = dx * dx + dy * dy;
    if (!(distance <= reach * reach)) continue;
    const faded = alpha[i] < OPAQUE_ALPHA;
    if (best < 0 || (bestFaded && !faded) || (faded === bestFaded && distance < bestDistance)) { best = i; bestFaded = faded; bestDistance = distance; }
  }
  return best;
}
