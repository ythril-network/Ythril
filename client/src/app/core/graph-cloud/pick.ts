/** Picking a dot of the cloud (Q-1074). Interface only: built in the next commit. */
import type { OrbitCamera } from './camera';
export const PICK_ALPHA_MIN = 0.1;
export const PROJECTED = 4;
export const projectDots = (p: Float32Array, _s: Float32Array, _c: OrbitCamera, _w: number, _h: number): Float32Array => new Float32Array((p.length / 3) * PROJECTED);
export const pickDot = (_p: Float32Array, _a: Float32Array, _x: number, _y: number): number => -1;
