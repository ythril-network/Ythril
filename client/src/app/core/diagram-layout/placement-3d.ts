/**
 * Where each type of a schema stands in the 3D volume of the Data model tab: classical MDS of the join distances, then stress majorisation,
 * then pushes that keep cards apart. A port of the green-lit mockup's placement (D-96, Q-1046).
 *
 * ## What it answers
 *
 * Given the type names, the type pairs and each card's height, one centre per type (x right, y down, z toward the viewer, in px). Joined types
 * stand near each other, the cloud fills a volume (the smallest spread on an axis is lifted to 0.8 of the largest), no two centres are nearer
 * than 1.4 card widths, and no card covers more than an eighth of another in the fixed preliminary view the placement judges overlap in.
 *
 * ## What it prevents
 *
 * A layout that changes from one load to the next: nothing here is random (the power iteration starts from a fixed vector, every loop runs in
 * the order of the data), so the same model gives the same centres on every run and every machine.
 */

/** A point in the scene: x right, y down, z toward the viewer. */
export type Vec3 = [number, number, number];

/** A type model as the placement reads it: `heights[i]` is the card height of `names[i]`; a pair names two types (a type joined to itself is allowed and ignored). */
export interface TypeModel {
  readonly names: readonly string[];
  readonly pairs: readonly (readonly [string, string])[];
  readonly heights: readonly number[];
}

export interface PlacementOptions {
  /** The width of every card, px. Default `DEFAULT_CARD_WIDTH`, the card of the Data model tab. */
  readonly cardWidth?: number;
}

export const DEFAULT_CARD_WIDTH = 208;

/** The index of each axis in a {@link Vec3}, and how many a centre has (the flat array of centres holds `DIM` numbers per type). */
export const AXIS_X = 0, AXIS_Y = 1, AXIS_Z = 2, DIM = 3;

/** The camera distance the placement's own preliminary view uses; a look setting never changes the placement. */
const DIST0 = 2400;
/** The smallest and largest scale a card is drawn at by its depth. */
const S_MIN = 0.82, S_MAX = 1.6;
/** The preliminary view overlap is judged in: turned and tilted this many degrees. */
const VIEW_TURN = 22, VIEW_TILT = 18;
/** The length of one join in the target distances, px. */
const UNIT = 220;
const RAD = Math.PI / 180;
/** Half a length: the middle of a card, and the share of a push each of the two cards takes. */
const HALF = 0.5;
/**
 * No two centres are nearer than this many card widths, with this much slack so the last push does not land on the limit. Exported: the Data model
 * scene's kind boxes keep the same distance from every box (`pages/brain/data-model/scene-geometry.ts`), from these and not from a copy.
 */
export const MIN_APART_CARDS = 1.4, MIN_APART_SLACK = 1.06;
/** The power iteration starts from `sin(i * SEED_STEP + axis * SEED_AXIS_STEP + 1)`, a fixed vector, so no run draws a random number. */
const SEED_STEP = 1.7, SEED_AXIS_STEP = 2.3;
/**
 * At most this many power-iteration steps per axis (the mockup took 500): near-equal eigenvalues converge slowly, the stress majorisation
 * below settles what is left, and the steps are most of the time at 300 types. Converged when a step moves the vector by less than
 * `CONVERGED` of its length.
 */
const POWER_STEPS = 200, CONVERGED = 1e-9;
/** A distance or a spread under this is nothing: a unit vector toward a coincident centre is not defined, and a flat axis has no spread to scale. */
const NEARLY_ZERO = 1e-6;
/** The stress majorisation: sweeps before the pushes begin, then rounds of a few sweeps, a push apart and an overlap push each. */
const STRESS_WARMUP = 60, SETTLE_ROUNDS = 80, STRESS_PER_ROUND = 2;
/** The share of the smaller card another may cover: the settling rounds allow a little less than the finishing rounds, so the finishing ones have little left to move. */
const OVERLAP_SETTLE = 0.1, OVERLAP_FINISH = 0.12;
/** The finishing rounds push apart harder than the settling ones, and are at most `FINISH_ROUNDS`. */
const FINISH_STRENGTH = 1.05, FINISH_ROUNDS = 400;
/** A crowded cloud where the pushes only trade places (not 1% fewer in `STALL` rounds) stops there, and the last loop still keeps every two centres apart. */
const STALL = 20, STALL_PROGRESS = 0.99;
/** The smallest spread is lifted to this part of the largest (a few passes, since lifting one axis moves the centre of the others). */
const SPREAD_FLOOR = 0.8, SPREAD_PASSES = 3;
/** Two cards overlapping are pushed until each clears the other by this part of their mean size, and a further 2 px. */
const CLEARANCE = 0.8, OVERLAP_NUDGE = 2;
/** The centres of a flat axis are told apart by the parity of their index: odd ones one way, even ones the other. */
const PARITY = 2;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const perspective0 = (z: number): number => DIST0 / (DIST0 - z);

/** Turn about the vertical axis by `a` degrees. */
function ry(v: Vec3, a: number): Vec3 {
  const c = Math.cos(a * RAD), s = Math.sin(a * RAD);
  return [v[AXIS_X] * c + v[AXIS_Z] * s, v[AXIS_Y], -v[AXIS_X] * s + v[AXIS_Z] * c];
}
/** Tilt about the horizontal axis by `a` degrees. */
function rx(v: Vec3, a: number): Vec3 {
  const c = Math.cos(a * RAD), s = Math.sin(a * RAD);
  return [v[AXIS_X], v[AXIS_Y] * c - v[AXIS_Z] * s, v[AXIS_Y] * s + v[AXIS_Z] * c];
}
/** Scene to view: turn about the vertical axis, then tilt about the screen's horizontal axis (CSS conventions). */
export const rotateToView = (p: Vec3, turn: number, tilt: number): Vec3 => rx(ry(p, turn), -tilt);
/** View to scene: the inverse of {@link rotateToView}. */
export const rotateToScene = (v: Vec3, turn: number, tilt: number): Vec3 => ry(rx(v, tilt), -turn);

/** A step ends after about this many pairs of types were looked at: some 10 ms of work, whatever the number of types. */
const PAIRS_PER_STEP = 500_000;
/** The search for the distances looks at a join from both of its types. */
const ENDS_PER_JOIN = 2;
/** The share of the whole work done when each stage ends, from its measured time at 2,000 types: distances, axes, warm-up, settling, finishing. */
const DONE_DISTANCES = 0.03, DONE_AXES = 0.15, DONE_WARMUP = 0.25, DONE_SETTLED = 0.65, DONE_FINISHED = 0.9;

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * One centre per type, in the order of `model.names`. Pure and deterministic: the same model and options give the same output, and the same
 * schema gives each type the same centre whatever order its names are listed in (the placement runs on the names sorted, and the centres are
 * handed back in the caller's order).
 * Throws when a pair names a type that is not in `names`, the heights do not match the names, a height is not a finite number of at least 0, or
 * `cardWidth` is not a finite number above 0.
 */
export function placeTypes3d(model: TypeModel, options: PlacementOptions = {}): Vec3[] {
  return drained(placeTypes3dSteps(model, options));
}

/** Runs steps to their end at once. */
export function drained<T>(steps: Generator<number, T>): T {
  for (;;) { const r = steps.next(); if (r.done) return r.value; }
}

/**
 * {@link placeTypes3d} in steps: the same work in the same order, stopped after about `PAIRS_PER_STEP` pairs and after each sweep, each time with the
 * share of the work done (0 to 1, never falling). The share is an estimate: how many finishing rounds a model needs is known only at the end.
 */
export function* placeTypes3dSteps(model: TypeModel, options: PlacementOptions = {}): Generator<number, Vec3[]> {
  const names = model.names, n = names.length, heights = model.heights;
  if (heights.length !== n) throw new Error(`placeTypes3d: ${n} names but ${heights.length} heights`);
  const BOX_W = options.cardWidth ?? DEFAULT_CARD_WIDTH;
  if (!Number.isFinite(BOX_W) || BOX_W <= 0) throw new Error(`placeTypes3d: cardWidth must be a finite number above 0, not ${BOX_W}`);
  heights.forEach((h, i) => { if (!Number.isFinite(h) || h < 0) throw new Error(`placeTypes3d: the card height of ${names[i]} must be a finite number of at least 0, not ${h}`); });
  if (n === 0) return [];
  if (n === 1) return [[0, 0, 0]];
  const order = names.map((_, i) => i).sort((i, j) => byName(names[i], names[j]) || i - j);
  const sorted = yield* placeInNameOrder(order.map((i) => names[i]), model.pairs, order.map((i) => heights[i]), BOX_W);
  const out = new Array<Vec3>(n);
  order.forEach((original, k) => { out[original] = sorted[k]; });
  return out;
}

/** The placement proper, for names already in sorted order: every loop below runs in the order of the data, so that order is the names'. */
function* placeInNameOrder(names: readonly string[], pairs: TypeModel['pairs'], heights: readonly number[], BOX_W: number): Generator<number, Vec3[]> {
  const n = names.length;
  /** Pairs looked at since the last stop; `due` counts one more row of `cost` pairs and says whether to stop here. */
  let looked = 0;
  const due = (cost = n): boolean => { looked += cost; if (looked < PAIRS_PER_STEP) return false; looked = 0; return true; };
  const between = (from: number, to: number, part: number): number => from + (to - from) * Math.min(1, part);
  const idx = new Map(names.map((x, i) => [x, i] as const));
  const adj: number[][] = names.map(() => []);
  const joined = new Set<number>();
  for (const [a, b] of pairs) {
    const ia = idx.get(a), ib = idx.get(b);
    if (ia === undefined || ib === undefined) throw new Error(`placeTypes3d: the pair ${a} / ${b} names a type that is not in the model`);
    const key = Math.min(ia, ib) * n + Math.max(ia, ib);
    if (ia === ib || joined.has(key)) continue; // a join listed twice, or from both ends, is one join
    joined.add(key);
    adj[ia].push(ib);
    adj[ib].push(ia);
  }
  // join distances by breadth-first search; types in different components are one join farther apart than the farthest joined two
  const D = new Float64Array(n * n).fill(Infinity);
  let maxD = 1;
  const q = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    D[s * n + s] = 0;
    let head = 0, tail = 0;
    q[tail++] = s;
    while (head < tail) {
      const u = q[head++], du = D[s * n + u];
      for (const j of adj[u]) if (D[s * n + j] === Infinity) { D[s * n + j] = du + 1; q[tail++] = j; if (du + 1 > maxD) maxD = du + 1; }
    }
    if (due(n + ENDS_PER_JOIN * joined.size)) yield between(0, DONE_DISTANCES, s / n);
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) if (D[i * n + j] === Infinity) D[i * n + j] = maxD + 1;
    if (due()) yield DONE_DISTANCES;
  }
  const MIN3 = MIN_APART_CARDS * BOX_W * MIN_APART_SLACK, MIN3SQ = MIN3 * MIN3;

  // classical MDS: the double-centred squared distances, top three eigenvectors by power iteration with deflation
  const B = new Float64Array(n * n);
  const rm = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) s += (B[i * n + j] = D[i * n + j] * D[i * n + j] * UNIT * UNIT);
    rm[i] = s / n;
    if (due()) yield DONE_DISTANCES;
  }
  let gm = 0;
  for (let i = 0; i < n; i++) gm += rm[i];
  gm /= n;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) B[i * n + j] = -HALF * (B[i * n + j] - rm[i] - rm[j] + gm);
    if (due()) yield DONE_DISTANCES;
  }
  // the centres, flat: type i at X[DIM * i], X[DIM * i + 1], X[DIM * i + 2]
  const X = new Float64Array(DIM * n);
  const w = new Float64Array(n);
  /** Row `i` of B times `v`. */
  const rowDot = (i: number, v: Float64Array): number => {
    const row = i * n;
    let s = 0;
    for (let j = 0; j < n; j++) s += B[row + j] * v[j];
    return s;
  };
  for (let k = 0; k < DIM; k++) {
    let v = Float64Array.from({ length: n }, (_, i) => Math.sin(i * SEED_STEP + k * SEED_AXIS_STEP + 1));
    for (let it = 0; it < POWER_STEPS; it++) {
      let nr = 0;
      for (let i = 0; i < n; i++) {
        const s = rowDot(i, v);
        w[i] = s;
        nr += s * s;
        if (due()) yield between(DONE_DISTANCES, DONE_AXES, (k + it / POWER_STEPS) / DIM);
      }
      nr = Math.sqrt(nr) || 1;
      const nv = new Float64Array(n);
      let moved = 0, flipped = 0;
      for (let i = 0; i < n; i++) { nv[i] = w[i] / nr; moved += Math.abs(nv[i] - v[i]); flipped += Math.abs(nv[i] + v[i]); }
      v = nv;
      // converged (up to the sign a negative eigenvalue flips each step): a further step moves no centre by a visible amount
      if (Math.min(moved, flipped) < CONVERGED * n) break;
    }
    let ev = 0;
    for (let i = 0; i < n; i++) ev += v[i] * rowDot(i, v);
    const scale = Math.sqrt(Math.max(ev, 1));
    for (let i = 0; i < n; i++) X[DIM * i + k] = v[i] * scale;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) B[i * n + j] -= ev * v[i] * v[j];
      if (due()) yield between(DONE_DISTANCES, DONE_AXES, (k + 1) / DIM);
    }
  }

  // the target distances and their weights 1 / d^2, once
  const T = new Float64Array(n * n), W = new Float64Array(n * n), WSUM = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const d = D[i * n + j] * UNIT;
      T[i * n + j] = d;
      W[i * n + j] = 1 / (d * d);
      WSUM[i] += 1 / (d * d);
    }
    if (due()) yield DONE_AXES;
  }
  // stress majorisation, one type at a time in the order of the data: type i moves to where its distances to all others ask for it
  const stressRow = (i: number): void => {
    let a0 = 0, a1 = 0, a2 = 0;
    const xi0 = X[DIM * i + AXIS_X], xi1 = X[DIM * i + AXIS_Y], xi2 = X[DIM * i + AXIS_Z], row = i * n;
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const xj0 = X[DIM * j + AXIS_X], xj1 = X[DIM * j + AXIS_Y], xj2 = X[DIM * j + AXIS_Z];
      const d0 = xi0 - xj0, d1 = xi1 - xj1, d2 = xi2 - xj2, cur = Math.sqrt(d0 * d0 + d1 * d1 + d2 * d2) || NEARLY_ZERO;
      const wt = W[row + j], f = T[row + j] / cur;
      a0 += wt * (xj0 + f * d0);
      a1 += wt * (xj1 + f * d1);
      a2 += wt * (xj2 + f * d2);
    }
    const sw = WSUM[i];
    X[DIM * i + AXIS_X] = a0 / sw;
    X[DIM * i + AXIS_Y] = a1 / sw;
    X[DIM * i + AXIS_Z] = a2 / sw;
  };
  function* stress(iters: number, share: number): Generator<number, void> {
    for (let it = 0; it < iters; it++) for (let i = 0; i < n; i++) { stressRow(i); if (due()) yield share; }
  }
  // push type i and every later one nearer than MIN3 apart along the line between them; answers how many were too near
  const sepRow = (i: number, strength: number): number => {
    let any = 0;
    for (let j = i + 1; j < n; j++) {
      const dx = X[DIM * i + AXIS_X] - X[DIM * j + AXIS_X], dy = X[DIM * i + AXIS_Y] - X[DIM * j + AXIS_Y], dz = X[DIM * i + AXIS_Z] - X[DIM * j + AXIS_Z];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= MIN3SQ) continue;
      any++;
      const d = Math.sqrt(d2);
      const u0 = d > NEARLY_ZERO ? dx / d : 1, u1 = d > NEARLY_ZERO ? dy / d : 0, u2 = d > NEARLY_ZERO ? dz / d : 0, m = (MIN3 - d) * strength * HALF;
      X[DIM * i + AXIS_X] += u0 * m;
      X[DIM * i + AXIS_Y] += u1 * m;
      X[DIM * i + AXIS_Z] += u2 * m;
      X[DIM * j + AXIS_X] -= u0 * m;
      X[DIM * j + AXIS_Y] -= u1 * m;
      X[DIM * j + AXIS_Z] -= u2 * m;
    }
    return any;
  };
  function* sepStep(strength: number, share: number): Generator<number, number> {
    let any = 0;
    for (let i = 0; i < n; i++) { any += sepRow(i, strength); if (due(n - i)) yield share; }
    return any;
  }
  // each card's rectangle in the preliminary view: centre, width and height, as drawn in perspective
  const RX = new Float64Array(n), RY = new Float64Array(n), RW = new Float64Array(n), RH = new Float64Array(n);
  const rects = (turn: number, tilt: number): void => {
    for (let i = 0; i < n; i++) {
      const v = rotateToView([X[DIM * i + AXIS_X], X[DIM * i + AXIS_Y], X[DIM * i + AXIS_Z]], turn, tilt), k = perspective0(v[AXIS_Z]), s = clamp(k, S_MIN, S_MAX);
      RX[i] = v[AXIS_X] * k;
      RY[i] = v[AXIS_Y] * k;
      RW[i] = BOX_W * s;
      RH[i] = heights[i] * s;
    }
  };
  // push card i and every later one apart, in the view, where one covers more than `target` of the other
  const ovRow = (i: number, turn: number, tilt: number, target: number): number => {
    let any = 0;
    for (let j = i + 1; j < n; j++) {
      const ax = RX[i], bx = RX[j], ay = RY[i], by = RY[j], aw = RW[i], bw = RW[j], ah = RH[i], bh = RH[j];
      const ox = Math.min(ax + aw * HALF, bx + bw * HALF) - Math.max(ax - aw * HALF, bx - bw * HALF);
      if (ox <= 0) continue;
      const oy = Math.min(ay + ah * HALF, by + bh * HALF) - Math.max(ay - ah * HALF, by - bh * HALF);
      if (oy <= 0 || (ox * oy) / Math.min(aw * ah, bw * bh) <= target) continue;
      any++;
      const nx = ((aw + bw) * HALF) * CLEARANCE - Math.abs(ax - bx), ny = ((ah + bh) * HALF) * CLEARANCE - Math.abs(ay - by);
      const useX = nx / (aw + bw) < ny / (ah + bh);
      const m = (useX ? nx : ny) * HALF + OVERLAP_NUDGE;
      const sg = useX ? Math.sign(ax - bx || 1) : Math.sign(ay - by || 1);
      const dw = rotateToScene(useX ? [sg * m, 0, 0] : [0, sg * m, 0], turn, tilt);
      for (let k = 0; k < DIM; k++) {
        X[DIM * i + k] += dw[k];
        X[DIM * j + k] -= dw[k];
      }
    }
    return any;
  };
  function* ovStep(turn: number, tilt: number, target: number, share: number): Generator<number, number> {
    rects(turn, tilt);
    let any = 0;
    for (let i = 0; i < n; i++) { any += ovRow(i, turn, tilt, target); if (due(n - i)) yield share; }
    return any;
  }

  for (let sweep = 0; sweep < STRESS_WARMUP; sweep++) {
    const share = between(DONE_AXES, DONE_WARMUP, sweep / STRESS_WARMUP);
    yield* stress(1, share);
    yield share;
  }
  for (let round = 0; round < SETTLE_ROUNDS; round++) {
    const share = between(DONE_WARMUP, DONE_SETTLED, round / SETTLE_ROUNDS);
    yield* stress(STRESS_PER_ROUND, share);
    yield* sepStep(1, share);
    yield* ovStep(VIEW_TURN, VIEW_TILT, OVERLAP_SETTLE, share);
    yield share;
  }
  // until nothing is too near or covered
  for (let round = 0, best = Infinity, since = 0; round < FINISH_ROUNDS; round++) {
    const share = between(DONE_SETTLED, DONE_FINISHED, round / FINISH_ROUNDS);
    const a = yield* sepStep(FINISH_STRENGTH, share), b = yield* ovStep(VIEW_TURN, VIEW_TILT, OVERLAP_FINISH, share);
    yield share;
    if (!a && !b) break;
    if (a + b < STALL_PROGRESS * best) { best = a + b; since = 0; } else if (++since >= STALL) break;
  }
  // the smallest spread is lifted to at least SPREAD_FLOOR of the largest; this only moves cards apart
  for (let pass = 0; pass < SPREAD_PASSES; pass++) {
    const sd = [0, 0, 0];
    for (let k = 0; k < DIM; k++) {
      let c = 0;
      for (let i = 0; i < n; i++) c += X[DIM * i + k];
      c /= n;
      let s = 0;
      for (let i = 0; i < n; i++) {
        X[DIM * i + k] -= c;
        s += X[DIM * i + k] * X[DIM * i + k];
      }
      sd[k] = Math.sqrt(s / n);
    }
    const mx = Math.max(...sd);
    for (let k = 0; k < DIM; k++) {
      if (sd[k] >= SPREAD_FLOOR * mx) continue;
      for (let i = 0; i < n; i++) X[DIM * i + k] = sd[k] < NEARLY_ZERO ? (i % PARITY ? 1 : -1) * SPREAD_FLOOR * mx : X[DIM * i + k] * ((SPREAD_FLOOR * mx) / sd[k]);
    }
  }
  for (let round = 0; round < FINISH_ROUNDS; round++) if (!(yield* sepStep(FINISH_STRENGTH, between(DONE_FINISHED, 1, round / FINISH_ROUNDS)))) break;
  return names.map((_, i) => [X[DIM * i + AXIS_X], X[DIM * i + AXIS_Y], X[DIM * i + AXIS_Z]] as Vec3);
}
