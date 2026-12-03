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
  /** The width of every card, px. Default 208, the card of the Data model tab. */
  readonly cardWidth?: number;
}

export const DEFAULT_CARD_WIDTH = 208;

/** The camera distance the placement's own preliminary view uses; a look setting never changes the placement. */
const DIST0 = 2400;
/** The smallest and largest scale a card is drawn at by its depth. */
const S_MIN = 0.82, S_MAX = 1.6;
/** The preliminary view overlap is judged in: turned and tilted this many degrees. */
const VIEW_TURN = 22, VIEW_TILT = 18;
/** The length of one join in the target distances, px. */
const UNIT = 220;
const RAD = Math.PI / 180;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const perspective0 = (z: number): number => DIST0 / (DIST0 - z);

/** Turn about the vertical axis by `a` degrees. */
function ry(v: Vec3, a: number): Vec3 {
  const c = Math.cos(a * RAD), s = Math.sin(a * RAD);
  return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c];
}
/** Tilt about the horizontal axis by `a` degrees. */
function rx(v: Vec3, a: number): Vec3 {
  const c = Math.cos(a * RAD), s = Math.sin(a * RAD);
  return [v[0], v[1] * c - v[2] * s, v[1] * s + v[2] * c];
}
/** Scene to view: turn about the vertical axis, then tilt about the screen's horizontal axis (CSS conventions). */
export const rotateToView = (p: Vec3, turn: number, tilt: number): Vec3 => rx(ry(p, turn), -tilt);
/** View to scene: the inverse of {@link rotateToView}. */
export const rotateToScene = (v: Vec3, turn: number, tilt: number): Vec3 => ry(rx(v, tilt), -turn);

interface Rect { x: number; y: number; w: number; h: number }

/**
 * One centre per type, in the order of `model.names`. Pure and deterministic: the same model and options give the same output.
 * Throws when a pair names a type that is not in `names`, or the heights do not match the names.
 */
export function placeTypes3d(model: TypeModel, options: PlacementOptions = {}): Vec3[] {
  const names = model.names, n = names.length, heights = model.heights;
  if (heights.length !== n) throw new Error(`placeTypes3d: ${n} names but ${heights.length} heights`);
  const BOX_W = options.cardWidth ?? DEFAULT_CARD_WIDTH;
  if (n === 0) return [];
  if (n === 1) return [[0, 0, 0]];
  const idx = new Map(names.map((x, i) => [x, i] as const));
  const adj: number[][] = names.map(() => []);
  for (const [a, b] of model.pairs) {
    const ia = idx.get(a), ib = idx.get(b);
    if (ia === undefined || ib === undefined) throw new Error(`placeTypes3d: the pair ${a} / ${b} names a type that is not in the model`);
    if (ia === ib) continue;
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
  }
  for (let i = 0; i < n * n; i++) if (D[i] === Infinity) D[i] = maxD + 1;
  const MIN3 = 1.4 * BOX_W * 1.06, MIN3SQ = MIN3 * MIN3;

  // classical MDS: the double-centred squared distances, top three eigenvectors by power iteration with deflation
  const B = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) B[i] = D[i] * D[i] * UNIT * UNIT;
  const rm = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < n; j++) s += B[i * n + j]; rm[i] = s / n; }
  let gm = 0;
  for (let i = 0; i < n; i++) gm += rm[i];
  gm /= n;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) B[i * n + j] = -0.5 * (B[i * n + j] - rm[i] - rm[j] + gm);
  // the centres, flat: type i at X[3i], X[3i + 1], X[3i + 2]
  const X = new Float64Array(3 * n);
  const w = new Float64Array(n);
  for (let k = 0; k < 3; k++) {
    let v = Float64Array.from({ length: n }, (_, i) => Math.sin(i * 1.7 + k * 2.3 + 1));
    // at most 200 steps (the mockup took 500): near-equal eigenvalues converge slowly, the stress majorisation below settles what is left, and
    // the steps are most of the time at 300 types
    for (let it = 0; it < 200; it++) {
      let nr = 0;
      for (let i = 0; i < n; i++) { let s = 0; const row = i * n; for (let j = 0; j < n; j++) s += B[row + j] * v[j]; w[i] = s; nr += s * s; }
      nr = Math.sqrt(nr) || 1;
      const nv = new Float64Array(n);
      let moved = 0, flipped = 0;
      for (let i = 0; i < n; i++) { nv[i] = w[i] / nr; moved += Math.abs(nv[i] - v[i]); flipped += Math.abs(nv[i] + v[i]); }
      v = nv;
      // converged (up to the sign a negative eigenvalue flips each step): a further step moves no centre by a visible amount
      if (Math.min(moved, flipped) < 1e-9 * n) break;
    }
    let ev = 0;
    for (let i = 0; i < n; i++) { let s = 0; const row = i * n; for (let j = 0; j < n; j++) s += B[row + j] * v[j]; ev += v[i] * s; }
    const scale = Math.sqrt(Math.max(ev, 1));
    for (let i = 0; i < n; i++) X[3 * i + k] = v[i] * scale;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) B[i * n + j] -= ev * v[i] * v[j];
  }

  // the target distances and their weights 1 / d^2, once
  const T = new Float64Array(n * n), W = new Float64Array(n * n), WSUM = new Float64Array(n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (i === j) continue;
    const d = D[i * n + j] * UNIT;
    T[i * n + j] = d; W[i * n + j] = 1 / (d * d); WSUM[i] += 1 / (d * d);
  }
  // stress majorisation, one type at a time in the order of the data
  const stress = (iters: number): void => {
    for (let it = 0; it < iters; it++) for (let i = 0; i < n; i++) {
      let a0 = 0, a1 = 0, a2 = 0;
      const xi0 = X[3 * i], xi1 = X[3 * i + 1], xi2 = X[3 * i + 2], row = i * n;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const xj0 = X[3 * j], xj1 = X[3 * j + 1], xj2 = X[3 * j + 2];
        const d0 = xi0 - xj0, d1 = xi1 - xj1, d2 = xi2 - xj2, cur = Math.sqrt(d0 * d0 + d1 * d1 + d2 * d2) || 1e-6;
        const wt = W[row + j], f = T[row + j] / cur;
        a0 += wt * (xj0 + f * d0); a1 += wt * (xj1 + f * d1); a2 += wt * (xj2 + f * d2);
      }
      const sw = WSUM[i];
      X[3 * i] = a0 / sw; X[3 * i + 1] = a1 / sw; X[3 * i + 2] = a2 / sw;
    }
  };
  // push every two centres nearer than MIN3 apart along the line between them; returns how many were too near
  const sepStep = (strength: number): number => {
    let any = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const dx = X[3 * i] - X[3 * j], dy = X[3 * i + 1] - X[3 * j + 1], dz = X[3 * i + 2] - X[3 * j + 2], d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= MIN3SQ) continue;
      any++;
      const d = Math.sqrt(d2);
      const u0 = d > 1e-6 ? dx / d : 1, u1 = d > 1e-6 ? dy / d : 0, u2 = d > 1e-6 ? dz / d : 0, m = ((MIN3 - d) * strength) / 2;
      X[3 * i] += u0 * m; X[3 * i + 1] += u1 * m; X[3 * i + 2] += u2 * m;
      X[3 * j] -= u0 * m; X[3 * j + 1] -= u1 * m; X[3 * j + 2] -= u2 * m;
    }
    return any;
  };
  // each card's rectangle in the preliminary view: centre, width and height, as drawn in perspective
  const RX = new Float64Array(n), RY = new Float64Array(n), RW = new Float64Array(n), RH = new Float64Array(n);
  const rects = (turn: number, tilt: number): void => {
    for (let i = 0; i < n; i++) {
      const v = rotateToView([X[3 * i], X[3 * i + 1], X[3 * i + 2]], turn, tilt), k = perspective0(v[2]), s = clamp(k, S_MIN, S_MAX);
      RX[i] = v[0] * k; RY[i] = v[1] * k; RW[i] = BOX_W * s; RH[i] = heights[i] * s;
    }
  };
  // push two cards apart, in the view, where one covers more than `target` of the other
  const ovStep = (turn: number, tilt: number, target: number): number => {
    rects(turn, tilt);
    let any = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const ax = RX[i], bx = RX[j], ay = RY[i], by = RY[j], aw = RW[i], bw = RW[j], ah = RH[i], bh = RH[j];
      const ox = Math.min(ax + aw / 2, bx + bw / 2) - Math.max(ax - aw / 2, bx - bw / 2);
      if (ox <= 0) continue;
      const oy = Math.min(ay + ah / 2, by + bh / 2) - Math.max(ay - ah / 2, by - bh / 2);
      if (oy <= 0 || (ox * oy) / Math.min(aw * ah, bw * bh) <= target) continue;
      any++;
      const nx = ((aw + bw) / 2) * 0.8 - Math.abs(ax - bx), ny = ((ah + bh) / 2) * 0.8 - Math.abs(ay - by);
      const useX = nx / (aw + bw) < ny / (ah + bh);
      const m = (useX ? nx : ny) / 2 + 2;
      const sg = useX ? Math.sign(ax - bx || 1) : Math.sign(ay - by || 1);
      const dw = rotateToScene(useX ? [sg * m, 0, 0] : [0, sg * m, 0], turn, tilt);
      for (let k = 0; k < 3; k++) { X[3 * i + k] += dw[k]; X[3 * j + k] -= dw[k]; }
    }
    return any;
  };

  stress(60);
  for (let round = 0; round < 80; round++) { stress(2); sepStep(1); ovStep(VIEW_TURN, VIEW_TILT, 0.1); }
  // until nothing is too near or covered; a crowded cloud where the pushes only trade places (not 1% fewer in STALL rounds) stops there, and
  // the last loop below still keeps every two centres apart
  const STALL = 20;
  for (let round = 0, best = Infinity, since = 0; round < 400; round++) {
    const a = sepStep(1.05), b = ovStep(VIEW_TURN, VIEW_TILT, 0.12);
    if (!a && !b) break;
    if (a + b < 0.99 * best) { best = a + b; since = 0; } else if (++since >= STALL) break;
  }
  // the smallest spread is lifted to at least 0.8 of the largest; this only moves cards apart
  for (let pass = 0; pass < 3; pass++) {
    const sd = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      let c = 0;
      for (let i = 0; i < n; i++) c += X[3 * i + k];
      c /= n;
      let s = 0;
      for (let i = 0; i < n; i++) { X[3 * i + k] -= c; s += X[3 * i + k] * X[3 * i + k]; }
      sd[k] = Math.sqrt(s / n);
    }
    const mx = Math.max(...sd);
    for (let k = 0; k < 3; k++) {
      if (sd[k] >= 0.8 * mx) continue;
      for (let i = 0; i < n; i++) X[3 * i + k] = sd[k] < 1e-6 ? (i % 2 ? 1 : -1) * 0.8 * mx : X[3 * i + k] * ((0.8 * mx) / sd[k]);
    }
  }
  for (let round = 0; round < 400; round++) if (!sepStep(1.05)) break;
  return names.map((_, i) => [X[3 * i], X[3 * i + 1], X[3 * i + 2]] as Vec3);
}
