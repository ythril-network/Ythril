/**
 * A picked record's neighbourhood in the cloud (Q-1076): which records lie within a depth of it over the visible edges, how the cloud is faded
 * round it, and where its records stand when it is pulled forward. Pure, so the walk and the alphas are asserted without a GPU.
 */
import type { Vec3 } from './camera';
import type { GraphCloud } from './cloud';

export const MIN_DEPTH = 1;
export const MAX_DEPTH = 3;
export const FADED_DOT_ALPHA = 0.05;
export const LIT_EDGE_ALPHA = 0.75;
export const FADED_EDGE_ALPHA = 0.012;

export interface Neighbourhood {
  readonly root: number;
  readonly depth: number;
  readonly members: Int32Array;
  readonly hops: Int8Array;
}

export function neighbourhood(cloud: GraphCloud, root: number, depth: number, _edgeVisible: Uint8Array | null = null): Neighbourhood {
  return { root, depth, members: new Int32Array(0), hops: new Int8Array(cloud.ids.length).fill(-1) };
}

export interface CloudAlpha {
  readonly dots: Float32Array;
  readonly edges: Float32Array;
}

export function narrowedAlpha(cloud: GraphCloud, _hood: Neighbourhood | null): CloudAlpha {
  return { dots: new Float32Array(cloud.ids.length), edges: new Float32Array(cloud.src.length) };
}

export interface PullForward {
  readonly members: Int32Array;
  readonly local: Float32Array;
  readonly centre: Vec3;
}

export function pullForwardLayout(_cloud: GraphCloud, _positions: Float32Array, hood: Neighbourhood, _edgeVisible: Uint8Array | null = null): PullForward {
  return { members: hood.members, local: new Float32Array(0), centre: [0, 0, 0] };
}

export function pulledPositions(base: Float32Array, _pull: PullForward, _t: number, out: Float32Array = new Float32Array(base.length)): Float32Array {
  return out;
}
