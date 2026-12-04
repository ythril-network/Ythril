/** The cloud's WebGL2 renderer (Q-1074). Interface only: built in the next commit. */
import type { OrbitCamera } from './camera';
import type { GraphCloud } from './cloud';
export const BASE_EDGE_ALPHA = 0.11;
export const MAX_PIXEL_RATIO = 2;
export const TYPE_PALETTE: readonly string[] = ['#7c6af7', '#58a6ff', '#3fb950', '#00e5ff', '#f85149', '#e38625', '#9580ff', '#79c0ff', '#56d364', '#ff6eb4'];
export const OTHER_TYPE_COLOUR = '#848c97';
export class WebGl2UnavailableError extends Error {
  constructor(readonly reason: 'no-context' | 'shader', detail: string) { super(detail); this.name = 'WebGl2UnavailableError'; }
}
export interface CloudCanvas { width: number; height: number; getContext(id: 'webgl2', options?: WebGLContextAttributes): WebGL2RenderingContext | null }
export interface CloudRenderer {
  resize(cssWidth: number, cssHeight: number, pixelRatio: number): void;
  setPositions(positions: Float32Array): void;
  draw(camera: OrbitCamera): void;
  pick(camera: OrbitCamera, x: number, y: number): number;
  destroy(): void;
}
export const dotSize = (_degree: number): number => 0;
export const baseEdgeAlpha = (_edges: number): number => 0;
export function createCloudRenderer(_canvas: CloudCanvas, _cloud: GraphCloud, _positions: Float32Array): CloudRenderer {
  return { resize: () => undefined, setPositions: () => undefined, draw: () => undefined, pick: () => -1, destroy: () => undefined };
}
