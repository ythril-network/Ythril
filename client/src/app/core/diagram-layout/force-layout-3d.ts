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
/** The traversal's copy of a cell: numbers per cell in `fm` (centre of mass x, y, z, then mass times charge, then squared width) and in `fk`
 * (first child or first record, then the child count, or LEAF_ONE for a leaf of one record and LEAF_CHAIN for a leaf of records at one place). */
const CM_STRIDE = 5, MASS_AT = 3, WIDTH2_AT = 4;
const FK_STRIDE = 2;
/** A cell with this many records or fewer, or a leaf, is a group of records that the traversal sorts the cells for once. */
const GROUP_MAX = 8;
const LEAF_ONE = -1, LEAF_CHAIN = -2;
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
    return root;
  }

  // The tree as the traversal reads it, laid out by level so a cell's non-empty children stand side by side: per cell `fm` holds its centre of
  // mass, its mass times the charge's heat and its squared width (CM_STRIDE numbers), `fk` its first child and child count, or, for a leaf, its
  // first record and LEAF_ONE / LEAF_CHAIN. A leaf of one record has width 0, so the test that accepts a far cell accepts it and the leaf is
  // one body at its record, as the leaf's own pair would be; at distance 0 (the record itself, or one at its place) the test fails and the
  // leaf is judged as a leaf. A chain of records at one place is never accepted: its records are taken one by one.
  let fm = new Float64Array((cap + 1) * CM_STRIDE), fk = new Int32Array((cap + 1) * FK_STRIDE), from = new Int32Array(cap + 1);
  let cellGroup = new Int32Array(cap + 1);
  // The records, in groups: the records of one small cell (at most GROUP_MAX of them, or a leaf) form a group, and what the whole group would
  // judge alike is judged once. `groupOf` is a record's group, `gLow` and `gHigh` the corners of the box its records stand in.
  const groupOf = new Int32Array(n), gLow = new Float64Array(n * DIM), gHigh = new Float64Array(n * DIM);
  const gBuilt = new Uint8Array(n), gAccFrom = new Int32Array(n), gAccTo = new Int32Array(n), gMixFrom = new Int32Array(n), gMixTo = new Int32Array(n);
  let groups = 0;
  // A group's list of cells that every record of it accepts as one body, and its list of cells the records may judge differently.
  let acc = new Int32Array(STACK_START), accUsed = 0, mix = new Int32Array(STACK_START), mixUsed = 0;
  let stack = new Int32Array(STACK_START);

  function flatten(root: number, w0: number): void {
    if (fk.length < (used + 1) * FK_STRIDE) {
      fm = new Float64Array((cap + 1) * CM_STRIDE); fk = new Int32Array((cap + 1) * FK_STRIDE);
      from = new Int32Array(cap + 1); cellGroup = new Int32Array(cap + 1);
    }
    from[0] = root; cellGroup[0] = NONE; groups = 0;
    let tail = 1;
    for (let q = 0; q < tail; q++) {
      const c = from[q], at = q * CM_STRIDE, count = mm[c], leaf = pt[c] >= 0;
      fm[at] = mx[c] / count; fm[at + Y] = my[c] / count; fm[at + Z] = mz[c] / count;
      fm[at + MASS_AT] = w0 * count;
      const width = ch[c] * WIDTH_PER_HALF;
      fm[at + WIDTH2_AT] = leaf ? 0 : width * width;
      let g = cellGroup[q];
      if (g === NONE && (leaf || count <= GROUP_MAX)) g = groups++;
      if (leaf) {
        fk[q * FK_STRIDE] = pt[c]; fk[q * FK_STRIDE + 1] = count === 1 ? LEAF_ONE : LEAF_CHAIN;
        for (let j = pt[c]; j !== NONE; j = next[j]) groupOf[j] = g;
        continue;
      }
      const first = tail;
      for (let k = 0; k < OCTANTS; k++) { const kk = kid[c * OCTANTS + k]; if (kk >= 0) { cellGroup[tail] = g; from[tail++] = kk; } }
      fk[q * FK_STRIDE] = first; fk[q * FK_STRIDE + 1] = tail - first;
    }
    gLow.fill(Infinity, 0, groups * DIM); gHigh.fill(-Infinity, 0, groups * DIM); gBuilt.fill(0, 0, groups);
    for (let i = 0; i < n; i++) {
      const g = groupOf[i] * DIM;
      for (let k = 0; k < DIM; k++) {
        const v = pos[i * DIM + k];
        if (v < gLow[g + k]) gLow[g + k] = v;
        if (v > gHigh[g + k]) gHigh[g + k] = v;
      }
    }
    accUsed = 0; mixUsed = 0;
  }

  function growTo(a: Int32Array<ArrayBuffer>): Int32Array<ArrayBuffer> { const b = new Int32Array(a.length * GROW); b.set(a); return b; }

  /**
   * Sort the cells for group `g`: a cell whose test passes for every point of the group's box (even the nearest) goes to `acc`, a cell that no
   * point of the box passes (even the farthest) is opened here and its children sorted likewise, and the rest, with every leaf standing in the
   * box, go to `mix` for each record to judge. A record's own judgement of a cell in `acc` would be the same, so the force is the one the plain
   * traversal finds, summed in another order.
   */
  function sortCellsFor(g: number): void {
    const lx = gLow[g * DIM], ly = gLow[g * DIM + Y], lz = gLow[g * DIM + Z];
    const hx = gHigh[g * DIM], hy = gHigh[g * DIM + Y], hz = gHigh[g * DIM + Z];
    const mx0 = (lx + hx) * HALF, my0 = (ly + hy) * HALF, mz0 = (lz + hz) * HALF;
    const ex = (hx - lx) * HALF, ey = (hy - ly) * HALF, ez = (hz - lz) * HALF;
    gAccFrom[g] = accUsed; gMixFrom[g] = mixUsed;
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const q = stack[--sp], at = q * CM_STRIDE, kind = fk[q * FK_STRIDE + 1];
      const ax = Math.abs(fm[at] - mx0), ay = Math.abs(fm[at + Y] - my0), az = Math.abs(fm[at + Z] - mz0);
      const nx = Math.max(ax - ex, 0), ny = Math.max(ay - ey, 0), nz = Math.max(az - ez, 0);
      const fx = ax + ex, fy = ay + ey, fz = az + ez;
      const width2 = fm[at + WIDTH2_AT];
      if (kind !== LEAF_CHAIN && width2 < theta2 * (nx * nx + ny * ny + nz * nz)) {
        if (accUsed >= acc.length) acc = growTo(acc);
        acc[accUsed++] = q;
      } else if (kind > 0 && width2 >= theta2 * (fx * fx + fy * fy + fz * fz)) {
        if (sp + kind > stack.length) stack = growTo(stack);
        const first = fk[q * FK_STRIDE];
        for (let r = first; r < first + kind; r++) stack[sp++] = r;
      } else {
        if (mixUsed >= mix.length) mix = growTo(mix);
        mix[mixUsed++] = q;
      }
    }
    gAccTo[g] = accUsed; gMixTo[g] = mixUsed;
    gBuilt[g] = 1;
  }

  function manyBody(root: number): void {
    const w0 = strength * alpha;
    flatten(root, w0);
    for (let i = 0; i < n; i++) {
      if (pinned?.[i]) continue;
      const g = groupOf[i];
      if (!gBuilt[g]) sortCellsFor(g);
      const px = pos[i * DIM], py = pos[i * DIM + Y], pz = pos[i * DIM + Z];
      let fx = 0, fy = 0, fz = 0;
      const accepted = acc;
      for (let a = gAccFrom[g], end = gAccTo[g]; a < end; a++) {
        const at = accepted[a] * CM_STRIDE;
        const qx = fm[at] - px, qy = fm[at + Y] - py, qz = fm[at + Z] - pz;
        const w = fm[at + MASS_AT] / Math.max(qx * qx + qy * qy + qz * qz, MIN_DISTANCE2);
        fx += qx * w; fy += qy * w; fz += qz * w;
      }
      let sp = 0;
      const mixed = mix, mixCount = gMixTo[g] - gMixFrom[g];
      if (mixCount > stack.length) stack = growTo(stack);
      for (let a = gMixFrom[g], end = gMixTo[g]; a < end; a++) stack[sp++] = mixed[a];
      while (sp > 0) {
        const q = stack[--sp], at = q * CM_STRIDE, k2 = q * FK_STRIDE, kind = fk[k2 + 1];
        if (kind === LEAF_CHAIN) {
          for (let j = fk[k2]; j !== NONE; j = next[j]) {
            if (j === i) continue;
            let qx = pos[j * DIM] - px, qy = pos[j * DIM + Y] - py, qz = pos[j * DIM + Z] - pz;
            let d2 = qx * qx + qy * qy + qz * qz;
            if (d2 === 0) { qx = jiggle(); qy = jiggle(); qz = jiggle(); d2 = qx * qx + qy * qy + qz * qz; }
            const w = w0 / Math.max(d2, MIN_DISTANCE2);
            fx += qx * w; fy += qy * w; fz += qz * w;
          }
          continue;
        }
        let qx = fm[at] - px, qy = fm[at + Y] - py, qz = fm[at + Z] - pz;
        let d2 = qx * qx + qy * qy + qz * qz;
        if (fm[at + WIDTH2_AT] < theta2 * d2) {
          const w = fm[at + MASS_AT] / Math.max(d2, MIN_DISTANCE2);
          fx += qx * w; fy += qy * w; fz += qz * w;
        } else if (kind === LEAF_ONE) {
          if (fk[k2] === i) continue;
          qx = jiggle(); qy = jiggle(); qz = jiggle(); d2 = qx * qx + qy * qy + qz * qz;
          const w = w0 / Math.max(d2, MIN_DISTANCE2);
          fx += qx * w; fy += qy * w; fz += qz * w;
        } else {
          if (sp + kind > stack.length) stack = growTo(stack);
          const first = fk[k2];
          for (let r = first; r < first + kind; r++) stack[sp++] = r;
        }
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
