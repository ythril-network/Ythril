/**
 * A picked record's neighbourhood in the cloud (Q-1076): which records lie within a depth of it over the visible edges, how the cloud is faded
 * round it, and where its records stand when it is pulled forward. Pure, so the walk and the alphas are asserted without a GPU (mockup C, F-48).
 *
 * - `neighbourhood` walks breadth first from the pick over the cloud's neighbour index, one ring per depth, each record once, skipping an edge
 *   the caller hides; the depth is held within {@link MIN_DEPTH} and {@link MAX_DEPTH}.
 * - `cloudAlpha` is the picture: of a pick, members at full alpha, every other record at {@link FADED_DOT_ALPHA}, an edge with both ends in
 *   the neighbourhood lit at {@link LIT_EDGE_ALPHA} and every other one at {@link FADED_EDGE_ALPHA}; of a search with matches and no pick, the
 *   matches at full alpha and the rest faded; else the renderer's base picture. A record or edge the filter hides is 0 in every picture, so
 *   it is neither seen nor picked; the open record alone is drawn whatever the filter.
 * - `pullForwardLayout` lays the members out on their own with the force layout, sized to their dots and centred where they stood; and
 *   `pulledPositions` blends the cloud towards that at `t` from 0 (as it stood) to 1 (pulled): each member to its own place, every other record
 *   stepped back from the centre by up to {@link STEP_BACK} of its distance, so the neighbourhood stands clear in front of the rest.
 *
 * What it prevents:
 * - A walk that crosses a hidden edge, or visits a record twice through a pair joined twice: the visited marks are the hops themselves.
 * - A depth past what the tab offers (a slider left at 10 walks a large space whole) or below one (a pick that lights nothing).
 * - A pulled layout that throws for a neighbourhood of one record: a lone member stands at its own place.
 * - A hidden record drawn faded, or picked, because a caller forgot to zero it: `cloudAlpha` requires the visibility and zeroes inside.
 * - A visibility read for the wrong cloud: a bitset that is not one per record or per edge throws a `RangeError`.
 */
import { createForceLayout3d } from '../diagram-layout/force-layout-3d';
import { DIM } from '../diagram-layout/placement-3d';
import { boundingSphere, type Vec3 } from './camera';
import type { GraphCloud } from './cloud';
import { assertPerEdge, assertPerRecord } from './bitset-length';
import type { CloudVisibility } from './filters';
import { BASE_DOT_ALPHA, baseEdgeAlpha, dotSize } from './renderer';

/** The depths the tab offers. */
export const MIN_DEPTH = 1;
export const MAX_DEPTH = 3;
/** A record outside the picked neighbourhood is drawn at this alpha: there, but out of the way. */
export const FADED_DOT_ALPHA = 0.05;
/** An edge inside the neighbourhood, and one outside it. */
export const LIT_EDGE_ALPHA = 0.75;
export const FADED_EDGE_ALPHA = 0.012;
/** How far the rest of the cloud steps back from the neighbourhood's centre when it is pulled forward, as a share of its distance. */
export const STEP_BACK = 1.4;
/**
 * The most records a Pull forward lays out: the force layout runs on the page's own thread, and a hub's depth-3 neighbourhood can be most of a
 * large space. A neighbourhood of more falls back to the fade and the flight, and the tab says so.
 */
export const PULL_MEMBER_CAP = 1200;
/** The pulled layout: mockup C's force settings for a small neighbourhood, fewer ticks for a large one. */
const PULL_LARGE = 600;
const PULL_TICKS_SMALL = 220;
const PULL_TICKS_LARGE = 120;
const PULL_CHARGE = -50;
const PULL_LINK_DISTANCE = 26;
const PULL_GRAVITY = 0.05;
const PULL_SEED = 3;
/** The pulled layout is spread so a typical link is this many typical dots long. */
const DOTS_PER_LINK = 6;
const NOT_REACHED = -1;

export interface Neighbourhood {
  readonly root: number;
  /** The depth walked, within the bounds. */
  readonly depth: number;
  /** The records within `depth` of `root`, the root first, then ring by ring. */
  readonly members: Int32Array;
  /** Per record: its hops from the root, or -1 outside. */
  readonly hops: Int8Array;
}

/**
 * Which way a walk crosses a line (bundle-443): `out` from its `src` to its `dst` only, `in` from its `dst` to its `src` only, `both` either way.
 * The direction is kept at every depth, so an out-walk never turns back along an edge into a record.
 */
export type WalkDirection = 'both' | 'out' | 'in';

/**
 * The records within `depth` of `root` over the edges `edgeVisible` keeps (all when null), crossing each line the way `direction` says; an
 * `edgeVisible` not one per edge throws.
 */
export function neighbourhood(cloud: GraphCloud, root: number, depth: number, edgeVisible: Uint8Array | null = null, direction: WalkDirection = 'both'): Neighbourhood {
  if (edgeVisible) assertPerEdge(cloud, edgeVisible, 'neighbourhood edgeVisible');
  const d = Math.min(MAX_DEPTH, Math.max(MIN_DEPTH, Math.round(depth) || MIN_DEPTH));
  const n = cloud.ids.length;
  const hops = new Int8Array(n).fill(NOT_REACHED);
  if (root < 0 || root >= n) return { root, depth: d, members: new Int32Array(0), hops };
  // the cloud's arrays read once per walk, not once per neighbour; `side` is the end a crossed line must start at (src out, dst in), or null
  const start = cloud.neighbourStart, near = cloud.neighbours, via = cloud.neighbourEdge, notReached = NOT_REACHED;
  const side = direction === 'out' ? cloud.src : direction === 'in' ? cloud.dst : null;
  const order: number[] = [root];
  hops[root] = 0;
  let ringStart = 0;
  for (let ring = 1; ring <= d; ring++) {
    const ringEnd = order.length;
    for (let k = ringStart; k < ringEnd; k++) {
      const u = order[k];
      for (let j = start[u], end = start[u + 1]; j < end; j++) {
        const e = via[j];
        if (edgeVisible && !edgeVisible[e]) continue;
        if (side && side[e] !== u) continue;
        const v = near[j];
        if (hops[v] !== notReached) continue;
        hops[v] = ring;
        order.push(v);
      }
    }
    ringStart = ringEnd;
  }
  return { root, depth: d, members: Int32Array.from(order), hops };
}

export interface CloudAlpha {
  /** One per record. */
  readonly dots: Float32Array;
  /** One per edge. */
  readonly edges: Float32Array;
}

/**
 * What the cloud's picture is drawn from: what the filter shows, the picked neighbourhood (or null), the search's matches (or null) and the
 * picked line (its index, or -1; bundle-443).
 */
export interface CloudScene {
  readonly visibility: CloudVisibility;
  readonly hood: Neighbourhood | null;
  readonly matches: ArrayLike<number> | null;
  readonly edge: number;
}

/** The most lines that get an arrowhead (design B-F10): a hub's neighbourhood can light thousands, and each head is an SVG element. */
export const ARROW_CAP = 300;

/**
 * The lines in focus, those drawn lit (at {@link LIT_EDGE_ALPHA} or more: the lines of a picked neighbourhood, or the picked line), in edge
 * order, at most `cap` of them: the arrowheads' list, built when the alphas change and capped while it is built, never per frame.
 */
export function focusedLines(cloud: GraphCloud, alpha: CloudAlpha, cap = ARROW_CAP): Int32Array {
  const edges = alpha.edges, lit = LIT_EDGE_ALPHA;
  const m = Math.min(cloud.src.length, edges.length);
  let count = 0;
  for (let e = 0; e < m && count < cap; e++) if (edges[e] >= lit) count++;
  const out = new Int32Array(count);
  for (let e = 0, k = 0; e < m && k < count; e++) if (edges[e] >= lit) out[k++] = e;
  return out;
}

/** r2's direction cue: a line fades in from its start at this share of its alpha, and is brightest at its end, this share plus `CUE_TO_LIFT`. */
export const CUE_FROM = 0.12, CUE_TO = 1.9, CUE_TO_LIFT = 0.04;

/**
 * Each line's alpha at its two ends when the direction is shown (r2): `from` at the start, `to` at the end, never above 1. A line at no alpha
 * stays at no alpha at both ends, so a hidden line gets no cue. The alphas given are not changed.
 */
export function directedEdgeAlphas(edgeAlpha: Float32Array): { from: Float32Array; to: Float32Array } {
  const fromShare = CUE_FROM, toShare = CUE_TO, lift = CUE_TO_LIFT;
  const m = edgeAlpha.length;
  const from = new Float32Array(m), to = new Float32Array(m);
  for (let e = 0; e < m; e++) {
    const a = edgeAlpha[e];
    if (!(a > 0)) continue;
    from[e] = a * fromShare;
    const t = a * toShare + lift;
    to[e] = t > 1 ? 1 : t;
  }
  return { from, to };
}

/**
 * The alpha of every dot and line. With a pick: its members at full alpha, the rest faded, an edge inside lit. Else with matches: each match
 * at full alpha, the rest faded, an edge between two matches at the base alpha. Else the base picture. Then every record and edge the
 * visibility hides is 0, except the open record (the pick's root), which a filter may hide after it was opened from Relations and which is
 * always drawn. A visibility that is not one per record and one per edge throws.
 */
export function cloudAlpha(cloud: GraphCloud, scene: CloudScene): CloudAlpha {
  const { visibility, hood, matches, edge } = scene;
  assertPerRecord(cloud, visibility.dot, 'cloudAlpha visibility.dot');
  assertPerEdge(cloud, visibility.edge, 'cloudAlpha visibility.edge');
  const n = cloud.ids.length, m = cloud.src.length;
  const dots = new Float32Array(n), edges = new Float32Array(m);
  if (hood) {
    for (let i = 0; i < n; i++) dots[i] = hood.hops[i] === NOT_REACHED ? FADED_DOT_ALPHA : 1;
    for (let e = 0; e < m; e++) {
      edges[e] = hood.hops[cloud.src[e]] !== NOT_REACHED && hood.hops[cloud.dst[e]] !== NOT_REACHED ? LIT_EDGE_ALPHA : FADED_EDGE_ALPHA;
    }
  } else if (edge >= 0 && edge < m) {
    // a picked line: its two ends and the line lit, the rest faded
    dots.fill(FADED_DOT_ALPHA);
    edges.fill(FADED_EDGE_ALPHA);
    dots[cloud.src[edge]] = 1;
    dots[cloud.dst[edge]] = 1;
    edges[edge] = LIT_EDGE_ALPHA;
  } else if (matches && matches.length > 0) {
    const matched = new Uint8Array(n);
    dots.fill(FADED_DOT_ALPHA);
    for (let k = 0; k < matches.length; k++) { matched[matches[k]] = 1; dots[matches[k]] = 1; }
    const lit = baseEdgeAlpha(m);
    for (let e = 0; e < m; e++) edges[e] = matched[cloud.src[e]] && matched[cloud.dst[e]] ? lit : FADED_EDGE_ALPHA;
  } else {
    dots.fill(BASE_DOT_ALPHA);
    edges.fill(baseEdgeAlpha(m));
  }
  for (let i = 0; i < n; i++) if (visibility.dot[i] !== 1) dots[i] = 0;
  for (let e = 0; e < m; e++) if (visibility.edge[e] !== 1) edges[e] = 0;
  if (hood && hood.root >= 0 && hood.root < n) dots[hood.root] = 1;
  return { dots, edges };
}

export interface PullForward {
  readonly members: Int32Array;
  /** Three per member, in `members` order: where each stands when pulled. */
  readonly local: Float32Array;
  /** The members' centre where they stood: the pulled layout stands round it, and the rest steps back from it. */
  readonly centre: Vec3;
}

const median = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
};

/**
 * Whether two visible-edge masks show the same edges among `members`: the only edges `pullForwardLayout` reads. A filter that hides a label
 * no edge of the neighbourhood carries changes the cloud's mask but not the pull's layout, so the layout and the camera stay (vet g2 P2,
 * bundle-441 review-d 2).
 */
export function sameEdgesAmong(cloud: GraphCloud, members: ArrayLike<number>, a: Uint8Array, b: Uint8Array): boolean {
  assertPerEdge(cloud, a, 'sameEdgesAmong a');
  assertPerEdge(cloud, b, 'sameEdgesAmong b');
  if (a === b) return true;
  const inHood = new Uint8Array(cloud.ids.length);
  for (let k = 0; k < members.length; k++) inHood[members[k]] = 1;
  for (let e = 0; e < cloud.src.length; e++) {
    if (inHood[cloud.src[e]] === 1 && inHood[cloud.dst[e]] === 1 && a[e] !== b[e]) return false;
  }
  return true;
}

/** The members of `hood` laid out on their own over the visible edges between them, centred where they stood in `positions`. */
export function pullForwardLayout(cloud: GraphCloud, positions: Float32Array, hood: Neighbourhood, edgeVisible: Uint8Array | null = null): PullForward {
  if (edgeVisible) assertPerEdge(cloud, edgeVisible, 'pullForwardLayout edgeVisible');
  const members = hood.members;
  const k = members.length;
  const centre = boundingSphere(positions, members)?.centre ?? ([0, 0, 0] as Vec3);
  const at = new Map<number, number>();
  members.forEach((i, j) => at.set(i, j));
  const src: number[] = [], dst: number[] = [];
  for (let e = 0; e < cloud.src.length; e++) {
    if (edgeVisible && !edgeVisible[e]) continue;
    const a = at.get(cloud.src[e]), b = at.get(cloud.dst[e]);
    if (a !== undefined && b !== undefined) { src.push(a); dst.push(b); }
  }
  const layout = createForceLayout3d(k, Int32Array.from(src), Int32Array.from(dst), {
    ticks: k > PULL_LARGE ? PULL_TICKS_LARGE : PULL_TICKS_SMALL, charge: PULL_CHARGE, linkDistance: PULL_LINK_DISTANCE, gravity: PULL_GRAVITY, seed: PULL_SEED,
  });
  const local = layout.run();
  const linkLengths = src.map((a, q) => Math.hypot(local[a * DIM] - local[dst[q] * DIM], local[a * DIM + 1] - local[dst[q] * DIM + 1], local[a * DIM + 2] - local[dst[q] * DIM + 2]));
  const typicalLink = median(linkLengths);
  const typicalDot = median(Array.from(members, (i) => dotSize(cloud.degree[i])));
  const spread = typicalLink > 0 ? Math.max(1, (DOTS_PER_LINK * typicalDot) / typicalLink) : 1;
  const own = boundingSphere(local, null)?.centre ?? ([0, 0, 0] as Vec3);
  for (let j = 0; j < k; j++) {
    for (let d = 0; d < DIM; d++) local[j * DIM + d] = (local[j * DIM + d] - own[d]) * spread + centre[d];
  }
  return { members, local, centre };
}

/** The cloud at `t` between as it stood in `base` (0) and with `pull` pulled forward (1), written into `out`. */
export function pulledPositions(base: Float32Array, pull: PullForward, t: number, out: Float32Array = new Float32Array(base.length)): Float32Array {
  const k = Math.min(1, Math.max(0, t));
  if (!(k > 0)) { out.set(base); return out; }
  const c = pull.centre;
  const n = Math.floor(base.length / DIM);
  for (let i = 0; i < n; i++) {
    for (let d = 0; d < DIM; d++) out[i * DIM + d] = c[d] + (base[i * DIM + d] - c[d]) * (1 + STEP_BACK * k);
  }
  pull.members.forEach((i, j) => {
    for (let d = 0; d < DIM; d++) {
      const g = base[i * DIM + d];
      out[i * DIM + d] = g + (pull.local[j * DIM + d] - g) * k;
    }
  });
  return out;
}
