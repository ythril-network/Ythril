/** The cloud's orbit camera (Q-1074). Interface only: built in the next commit. */
export type Vec3 = readonly [number, number, number];
export interface OrbitCamera { readonly target: Vec3; readonly distance: number; readonly theta: number; readonly phi: number; readonly fov: number }
export const MIN_DISTANCE = 5;
export const MAX_DISTANCE = 1_000_000;
export const FLY_MS = 750;
export const DEFAULT_CAMERA: OrbitCamera = { target: [0, 0, 0], distance: 1000, theta: 0.33, phi: 1.32, fov: 0.87 };
export interface Flight { at(elapsedMs: number): OrbitCamera; done(elapsedMs: number): boolean }
export const orbit = (cam: OrbitCamera, _dTheta: number, _dPhi: number): OrbitCamera => cam;
export const zoom = (cam: OrbitCamera, _factor: number): OrbitCamera => cam;
export const pan = (cam: OrbitCamera, _dx: number, _dy: number, _viewHeight: number): OrbitCamera => cam;
export const eyeOf = (cam: OrbitCamera): Vec3 => cam.target;
export const MATRIX = 16;
export const viewProjection = (_cam: OrbitCamera, _w: number, _h: number): Float32Array => new Float32Array(MATRIX);
export const fitCamera = (cam: OrbitCamera, _p: Float32Array, _i: ArrayLike<number> | null, _w: number, _h: number): OrbitCamera => cam;
export const flyTo = (from: OrbitCamera, _to: OrbitCamera, _reduced: boolean): Flight => ({ at: () => from, done: () => false });
