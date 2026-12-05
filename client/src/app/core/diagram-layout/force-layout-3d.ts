/**
 * A 3D force layout over a Barnes-Hut octree (Q-1072, D-97): where every record of a whole-space cloud stands, joined records nearer.
 *
 * The forces are d3-force's: a many-body charge between every two records, approximated by an octree (a cell far enough away acts as one body at
 * its centre of mass), a spring along every edge (stronger at the less connected end), a weak pull to the centre and a velocity decay. The heat
 * (alpha) falls from its start to {@link ALPHA_MIN} over the ticks asked for, so a run takes a known number of ticks, each O(n log n + edges).
 * The mockup's `force3d.js` (round 3) in typed form; `placement-3d` stays the Data model tab's all-pairs placement of a few hundred types.
 *
 * What it prevents:
 * - A different picture on every open. The seed is the only source of randomness: the start positions, and the nudge that parts two records
 *   standing at one place. The same graph, options and seed give the same positions, bit for bit.
 * - NaN from records at one place. Records at identical coordinates share one octree leaf as a chain instead of splitting it without end, and a
 *   pair at distance zero is parted by a seeded nudge, never divided by zero.
 * - Records that were placed moving when a few are added: a pinned record keeps its position exactly (the cache's local ticks).
 */
import { AXIS_Y, AXIS_Z, DIM as AXES } from './placement-3d';
import { seededRandom } from './seeded-random';

/**
 * The axes, bound once to module constants. Vitest runs modules through vite-node, which rewrites every use of an imported binding into a
 * property read on the imported module's object (`__vite_ssr_import_0__.AXIS_Y`), each time, inside the octree traversal's innermost loop;
 * that cost the client suite's run of this layout CPU time a production bundle, which inlines them, never pays (Q-1072).
 */
const Y = AXIS_Y, Z = AXIS_Z, DIM = AXES;

/** Children per octree cell, and the bit of each axis in a child's index. */
const OCTANTS = 8;
const X_BIT = 1, Y_BIT = 2, Z_BIT = 4;
const HALF = 0.5;
/** A cell index for "no point here" and "an inner cell", and the end of a leaf's chain. */
const EMPTY = -1;
const INNER = -2;
const NONE = -1;
/** Below this depth a leaf splits; at it, records that still share a cell are chained (they differ only in the last bits of a float). */
const MAX_DEPTH = 48;
/** The octree pool starts at this many cells per record and doubles when full; the traversal stack likewise. */
const CELLS_PER_RECORD = 2;
const MIN_CELLS = 64;
const STACK_START = 256;
const GROW = 2;

/** The heat at which a run is over; a run of `ticks` ticks falls from its start alpha to this. */
export const ALPHA_MIN = 0.002;
/** d3-force's defaults, as the mockup used them: the seed, the ticks of a run, the many-body charge, the link length, the Barnes-Hut theta,
 * the centre pull and the share of its velocity a record keeps per tick. */
const DEFAULT_SEED = 7;
const DEFAULT_TICKS = 300;
const DEFAULT_CHARGE = -30;
const DEFAULT_LINK_DISTANCE = 30;
const DEFAULT_THETA = 0.9;
const DEFAULT_GRAVITY = 0.02;
const VELOCITY_KEEP = 0.6;
export const FORCE_LAYOUT_DEFAULTS = Object.freeze({
  seed: DEFAULT_SEED,
  ticks: DEFAULT_TICKS,
  alpha: 1,
  charge: DEFAULT_CHARGE,
  linkDistance: DEFAULT_LINK_DISTANCE,
  theta: DEFAULT_THETA,
  gravity: DEFAULT_GRAVITY,
  velocityKeep: VELOCITY_KEEP,
});
/** Squared distances below this count as this (d3's distanceMin2), so two near records do not fling each other apart. */
const MIN_DISTANCE2 = 1;
/** The size of the seeded nudge that parts two records at one place. */
const JIGGLE = 1e-6;
/** A start ball's radius per cube root of the record count. */
const START_RADIUS_PER_CBRT = 10;
const TAU = 2 * Math.PI;
/** A start direction's z is uniform in [-1, 1): a draw in [0, 1) stretched over this span. */
const SPAN_OF_UNIT_RANGE = 2;
/** A cell's width is twice its half-width. */
const WIDTH_PER_HALF = 2;

export interface ForceLayout3dOptions {
  /** The only source of randomness. Default {@link FORCE_LAYOUT_DEFAULTS}.seed. */
  readonly seed?: number;
  /** The ticks of a run: alpha falls from `alpha` to {@link ALPHA_MIN} over exactly this many. */
  readonly ticks?: number;
  /** The starting heat: 1 for a full run; a local placement starts cooler, so the new records settle and nothing flies. */
  readonly alpha?: number;
  /** The many-body strength (negative repels). */
  readonly charge?: number;
  readonly linkDistance?: number;
  /** The Barnes-Hut accuracy: a cell of width w at distance d acts as one body when w / d is below this. Below 1. */
  readonly theta?: number;
  /** The pull towards the centre, per tick and unit of alpha. */
  readonly gravity?: number;
  /** Start positions, three per record. The layout moves them in place: this array is {@link ForceLayout3d.positions}. */
  readonly init?: Float32Array;
  /** One per record: a record flagged non-zero keeps its position exactly; the others move. */
  readonly pinned?: Uint8Array;
}

export interface ForceLayout3d {
  /** Three per record (x, y, z), moved by every tick. */
  readonly positions: Float32Array;
  readonly alpha: number;
  /** The ticks run so far. */
  readonly ticks: number;
  /** Run one tick; answers the alpha after it. */
  tick(): number;
  /** Whether the ticks asked for have run. */
  done(): boolean;
  /** Run the remaining ticks (or at most `maxTicks` of them) and answer the positions. */
  run(maxTicks?: number): Float32Array;
}

function checkInput(count: number, src: Int32Array, dst: Int32Array, options: ForceLayout3dOptions): void {
  if (!Number.isInteger(count) || count < 0) throw new RangeError(`force layout: count ${count} is not a number of records`);
  if (src.length !== dst.length) throw new RangeError(`force layout: src holds ${src.length} edge ends and dst ${dst.length}`);
  for (let e = 0; e < src.length; e++) {
    const a = src[e], b = dst[e];
    if (a < 0 || a >= count || b < 0 || b >= count) throw new RangeError(`force layout: edge ${e} has an end (${a}, ${b}) outside the ${count} records`);
  }
  if (options.init && options.init.length !== count * DIM) throw new RangeError(`force layout: init holds ${options.init.length} coordinates, not ${count * DIM}`);
  if (options.pinned && options.pinned.length !== count) throw new RangeError(`force layout: pinned holds ${options.pinned.length} flags, not ${count}`);
  const ticks = options.ticks ?? FORCE_LAYOUT_DEFAULTS.ticks;
  if (!Number.isInteger(ticks) || ticks < 0) throw new RangeError(`force layout: ticks ${ticks} is not a whole number`);
  const theta = options.theta ?? FORCE_LAYOUT_DEFAULTS.theta;
  if (!(theta > 0 && theta < 1)) throw new RangeError(`force layout: theta ${theta} is not between 0 and 1`);
}

/**
 * A force layout of `count` records joined by the edges `src[e]`–`dst[e]`. Throws a RangeError naming the field for an edge end outside the
 * records, ends of unequal count, or `init`/`pinned` of the wrong length.
 */
export function createForceLayout3d(count: number, src: Int32Array, dst: Int32Array, options: ForceLayout3dOptions = {}): ForceLayout3d {
  checkInput(count, src, dst, options);
  const d = FORCE_LAYOUT_DEFAULTS;
  const n = count, m = src.length;
  const strength = options.charge ?? d.charge, dist = options.linkDistance ?? d.linkDistance;
  const theta = options.theta ?? d.theta, theta2 = theta * theta, gravity = options.gravity ?? d.gravity;
  const totalTicks = options.ticks ?? d.ticks;
  let alpha = options.alpha ?? d.alpha;
  const alphaDecay = totalTicks > 0 && alpha > ALPHA_MIN ? 1 - Math.pow(ALPHA_MIN / alpha, 1 / totalTicks) : 1;
  const rnd = seededRandom(options.seed ?? d.seed);
  const jiggle = (): number => (rnd() - HALF) * JIGGLE;
  const pinned = options.pinned;

  const pos = options.init ?? new Float32Array(n * DIM);
  if (!options.init) {
    const r0 = START_RADIUS_PER_CBRT * Math.cbrt(n);
    for (let i = 0; i < n; i++) {
      const u = rnd() * SPAN_OF_UNIT_RANGE - 1, t = rnd() * TAU, r = r0 * Math.cbrt(rnd()), s = Math.sqrt(1 - u * u);
      pos[i * DIM] = r * s * Math.cos(t); pos[i * DIM + Y] = r * s * Math.sin(t); pos[i * DIM + Z] = r * u;
    }
  }
  const vel = new Float32Array(n * DIM);

  const deg = new Float32Array(n);
  for (let e = 0; e < m; e++) { deg[src[e]]++; deg[dst[e]]++; }
  const linkStrength = new Float32Array(m), linkBias = new Float32Array(m);
  for (let e = 0; e < m; e++) {
    const a = deg[src[e]], b = deg[dst[e]];
    linkStrength[e] = 1 / Math.min(a, b); linkBias[e] = a / (a + b);
  }

  // The octree, as parallel arrays over a pool of cells: centre and half-width, mass and its centre (a sum until the tree is built), the first
  // record of a leaf (EMPTY, a record, or INNER) and eight children. Records at one leaf are chained through `next`.
  let cap = Math.max(MIN_CELLS, n * CELLS_PER_RECORD);
  let cx = new Float64Array(cap), cy = new Float64Array(cap), cz = new Float64Array(cap), ch = new Float64Array(cap);
  let mx = new Float64Array(cap), my = new Float64Array(cap), mz = new Float64Array(cap), mm = new Float64Array(cap);
  let pt = new Int32Array(cap), kid = new Int32Array(cap * OCTANTS);
  const next = new Int32Array(n);
  let used = 0;

  function grow(): void {
    cap *= GROW;
    const f = (a: Float64Array<ArrayBuffer>): Float64Array<ArrayBuffer> => { const b = new Float64Array(cap); b.set(a); return b; };
    cx = f(cx); cy = f(cy); cz = f(cz); ch = f(ch); mx = f(mx); my = f(my); mz = f(mz); mm = f(mm);
    const p = new Int32Array(cap); p.set(pt); pt = p;
    const k = new Int32Array(cap * OCTANTS); k.set(kid); kid = k;
  }

  function cell(x: number, y: number, z: number, h: number): number {
    if (used >= cap) grow();
    const c = used++;
    cx[c] = x; cy[c] = y; cz[c] = z; ch[c] = h; mx[c] = 0; my[c] = 0; mz[c] = 0; mm[c] = 0; pt[c] = EMPTY;
    kid.fill(NONE, c * OCTANTS, (c + 1) * OCTANTS);
    return c;
  }

  function octant(c: number, x: number, y: number, z: number): number {
    return (x > cx[c] ? X_BIT : 0) | (y > cy[c] ? Y_BIT : 0) | (z > cz[c] ? Z_BIT : 0);
  }

  function child(c: number, o: number): number {
    const h = ch[c] * HALF;
    const k = cell(cx[c] + (o & X_BIT ? h : -h), cy[c] + (o & Y_BIT ? h : -h), cz[c] + (o & Z_BIT ? h : -h), h);
    kid[c * OCTANTS + o] = k;
    return k;
  }

  function insert(root: number, i: number): void {
    const x = pos[i * DIM], y = pos[i * DIM + Y], z = pos[i * DIM + Z];
    let c = root;
    for (let depth = 0; ; depth++) {
      const first = pt[c];
      if (first === EMPTY && mm[c] === 0) {
        mx[c] = x; my[c] = y; mz[c] = z; mm[c] = 1; pt[c] = i; next[i] = NONE;
        return;
      }
      if (first >= 0) {
        const fx = pos[first * DIM], fy = pos[first * DIM + Y], fz = pos[first * DIM + Z];
        if (depth >= MAX_DEPTH || (fx === x && fy === y && fz === z)) {
          mx[c] += x; my[c] += y; mz[c] += z; mm[c] += 1; next[i] = first; pt[c] = i;
          return;
        }
        // Split: the leaf's chain (all at one place) moves down whole into one child.
        const o = octant(c, fx, fy, fz), k = child(c, o);
        mx[k] = mx[c]; my[k] = my[c]; mz[k] = mz[c]; mm[k] = mm[c]; pt[k] = first;
        pt[c] = INNER;
      }
      mx[c] += x; my[c] += y; mz[c] += z; mm[c] += 1;
      const o = octant(c, x, y, z);
      c = kid[c * OCTANTS + o] >= 0 ? kid[c * OCTANTS + o] : child(c, o);
    }
  }

  function build(): number {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = pos[i * DIM], y = pos[i * DIM + Y], z = pos[i * DIM + Z];
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    used = 0;
    const root = cell((x0 + x1) * HALF, (y0 + y1) * HALF, (z0 + z1) * HALF, Math.max(x1 - x0, y1 - y0, z1 - z0) * HALF + 1);
    for (let i = 0; i < n; i++) insert(root, i);
    for (let c = 0; c < used; c++) if (mm[c] > 0) { mx[c] /= mm[c]; my[c] /= mm[c]; mz[c] /= mm[c]; }
    return root;
  }

  let stack = new Int32Array(STACK_START);

  function manyBody(root: number): void {
    const w0 = strength * alpha;
    for (let i = 0; i < n; i++) {
      if (pinned?.[i]) continue;
      const px = pos[i * DIM], py = pos[i * DIM + Y], pz = pos[i * DIM + Z];
      let fx = 0, fy = 0, fz = 0, sp = 0;
      stack[sp++] = root;
      while (sp > 0) {
        const c = stack[--sp];
        if (mm[c] === 0) continue;
        if (pt[c] >= 0) {
          for (let j = pt[c]; j !== NONE; j = next[j]) {
            if (j === i) continue;
            let qx = pos[j * DIM] - px, qy = pos[j * DIM + Y] - py, qz = pos[j * DIM + Z] - pz;
            let d2 = qx * qx + qy * qy + qz * qz;
            if (d2 === 0) { qx = jiggle(); qy = jiggle(); qz = jiggle(); d2 = qx * qx + qy * qy + qz * qz; }
            const w = w0 / Math.max(d2, MIN_DISTANCE2);
            fx += qx * w; fy += qy * w; fz += qz * w;
          }
          continue;
        }
        const qx = mx[c] - px, qy = my[c] - py, qz = mz[c] - pz;
        const d2 = qx * qx + qy * qy + qz * qz;
        const width = ch[c] * WIDTH_PER_HALF;
        if (width * width < theta2 * d2) {
          const w = (w0 * mm[c]) / Math.max(d2, MIN_DISTANCE2);
          fx += qx * w; fy += qy * w; fz += qz * w;
          continue;
        }
        if (sp + OCTANTS > stack.length) { const s = new Int32Array(stack.length * GROW); s.set(stack); stack = s; }
        for (let k = 0; k < OCTANTS; k++) { const kk = kid[c * OCTANTS + k]; if (kk >= 0) stack[sp++] = kk; }
      }
      vel[i * DIM] += fx; vel[i * DIM + Y] += fy; vel[i * DIM + Z] += fz;
    }
  }

  function links(): void {
    for (let e = 0; e < m; e++) {
      const s = src[e] * DIM, t = dst[e] * DIM;
      let dx = pos[t] + vel[t] - pos[s] - vel[s];
      let dy = pos[t + Y] + vel[t + Y] - pos[s + Y] - vel[s + Y];
      let dz = pos[t + Z] + vel[t + Z] - pos[s + Z] - vel[s + Z];
      if (dx === 0 && dy === 0 && dz === 0) { dx = jiggle(); dy = jiggle(); dz = jiggle(); }
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const k = ((l - dist) / l) * alpha * linkStrength[e];
      dx *= k; dy *= k; dz *= k;
      const b = linkBias[e];
      vel[t] -= dx * b; vel[t + Y] -= dy * b; vel[t + Z] -= dz * b;
      vel[s] += dx * (1 - b); vel[s + Y] += dy * (1 - b); vel[s + Z] += dz * (1 - b);
    }
  }

  const velocityKeep = d.velocityKeep;
  let ticksRun = 0;

  function tick(): number {
    if (n > 0) {
      const root = build();
      links();
      manyBody(root);
      const pull = gravity * alpha;
      for (let i = 0; i < n; i++) {
        const at = i * DIM;
        if (pinned?.[i]) { vel[at] = 0; vel[at + Y] = 0; vel[at + Z] = 0; continue; }
        for (let k = 0; k < DIM; k++) {
          vel[at + k] = (vel[at + k] - pos[at + k] * pull) * velocityKeep;
          pos[at + k] += vel[at + k];
        }
      }
    }
    alpha -= alpha * alphaDecay;
    ticksRun++;
    return alpha;
  }

  return {
    positions: pos,
    get alpha() { return alpha; },
    get ticks() { return ticksRun; },
    tick,
    done: () => ticksRun >= totalTicks,
    run(maxTicks = Infinity): Float32Array {
      for (let q = 0; q < maxTicks && ticksRun < totalTicks; q++) tick();
      return pos;
    },
  };
}
