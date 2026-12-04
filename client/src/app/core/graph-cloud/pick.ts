/**
 * Picking a dot of the cloud (Q-1074): which record is under the pointer, read from the dots projected the way the renderer draws them, with no GPU
 * and no read-back of pixels.
 *
 * `projectDots` answers, per record, its screen position in CSS pixels, its depth (the clip w: larger is farther) and the radius it is drawn at,
 * by the dot shader's own rule (size times the view's pixels per unit at depth one, over the depth, never under {@link MIN_POINT_PX}). A record
 * behind the camera gets no screen position. `pickDot` answers the record whose drawn disc, widened by {@link HIT_SLOP_PX} and never narrower than
 * {@link MIN_HIT_PX}, holds the pointer, or -1.
 *
 * What it prevents:
 * - A pick that reaches through a dot: of the discs under the pointer the nearest to the camera wins, as the eye sees it, never the one whose
 *   centre lies closest to the pointer or comes first.
 * - Picking what the person cannot see: a dot whose alpha is under {@link PICK_ALPHA_MIN} (a record faded out by a pick or a filter) is passed
 *   over, and the dot behind it is picked; so is a record behind the camera.
 */
import { DIM, AXIS_X as X, AXIS_Y as Y, AXIS_Z as Z } from '../diagram-layout/placement-3d';
import { viewProjection, type OrbitCamera } from './camera';

/** Under this alpha a dot is faded out and cannot be picked: mockup C draws a record faded by a pick well under it, a searched-past one just over. */
export const PICK_ALPHA_MIN = 0.1;
/** The smallest disc a dot is drawn at, CSS pixels across. */
export const MIN_POINT_PX = 2;
/** The pick widens each disc by this, and never picks with a radius under the minimum: a small dot stays easy to hit. */
export const HIT_SLOP_PX = 2;
export const MIN_HIT_PX = 7;
/** The numbers kept per dot: screen x, screen y, depth, drawn radius. */
export const PROJECTED = 4;
const SX = 0, SY = 1, DEPTH = 2, RADIUS = 3;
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
  const [m0, m1, , m3, m4, m5, , m7, m8, m9, , m11, m12, m13, , m15] = m;
  for (let i = 0; i < n; i++) {
    const x = positions[i * DIM + X], y = positions[i * DIM + Y], z = positions[i * DIM + Z];
    const w = m3 * x + m7 * y + m11 * z + m15;
    const o = i * PROJECTED;
    out[o + DEPTH] = w;
    if (!(w > 0)) { out[o + SX] = Number.NaN; out[o + SY] = Number.NaN; continue; }
    out[o + SX] = ((m0 * x + m4 * y + m8 * z + m12) / w * HALF + HALF) * width;
    out[o + SY] = (HALF - (m1 * x + m5 * y + m9 * z + m13) / w * HALF) * height;
    out[o + RADIUS] = Math.max(MIN_POINT_PX, (sizes[i] * pixelsPerUnit) / w) * HALF;
  }
  return out;
}

/** The record under the pointer at `x`, `y` (CSS pixels from the top left) among `projected` dots drawn at `alpha`, or -1 for none. */
export function pickDot(projected: Float32Array, alpha: Float32Array, x: number, y: number): number {
  let best = -1, bestDepth = Infinity;
  const n = Math.floor(projected.length / PROJECTED);
  for (let i = 0; i < n; i++) {
    if (!(alpha[i] >= PICK_ALPHA_MIN)) continue;
    const o = i * PROJECTED;
    const dx = projected[o + SX] - x, dy = projected[o + SY] - y;
    const reach = Math.max(MIN_HIT_PX, projected[o + RADIUS] + HIT_SLOP_PX);
    if (!(dx * dx + dy * dy <= reach * reach)) continue;
    if (projected[o + DEPTH] < bestDepth) { best = i; bestDepth = projected[o + DEPTH]; }
  }
  return best;
}
