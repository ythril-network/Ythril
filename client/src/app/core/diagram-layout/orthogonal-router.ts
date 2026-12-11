/**
 * The orthogonal router of the Data model tab: layout B's join router (the green-lit mockup's `router.js`) in typed form (D-96, Q-1048), and
 * the step that routes the lines of a focus plane with it.
 *
 * ## What it answers
 *
 * Given boxes standing in columns and the joins between them, a route per join: a polyline of horizontal and vertical segments from a port on
 * one box's face to a port on the other's. Each join takes the fewest corners its ports allow and, of those routes, the one that crosses the
 * others least; the ports of a side are in the order of where their joins go; a join between boxes more than one column apart leaves its box
 * from the top or bottom edge, through the corridor next to it, sized by how many joins want it.
 *
 * ## What it prevents
 *
 * A line that ends in empty space or runs at a slant: every end is computed from a port on a box face and every segment joins two points that
 * share an x or a y, so the defect cannot be expressed. Nothing is random: the one walk over port patterns uses a fixed-seed generator and a
 * fixed number of steps, so every load draws the same routes.
 *
 * ## Method (from router.js)
 *
 * Plan first, draw last: (1) ports by rule, each side taking the equal-step pattern with the fewest corners; (2) global routing, each join
 * choosing the fewest-corner route that crosses least, in turn until none changes; (1b) the ports searched again on what the routes cross,
 * then a fixed-seed walk that keeps the best state it saw; (3) detail routing per gap: the vertical segments ordered to cross least and put
 * on tracks spread evenly across the gap.
 */
import type { FocusPlan } from './focus-plane';
import { GLIBC_LCG, seededRandom } from './seeded-random';

export interface RouteBox { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
export interface RouteEdge { readonly key: string; readonly src: string; readonly tgt: string }
export interface RoutePoint { readonly x: number; readonly y: number }
/** The side a join leaves `name` by toward `other`, for joins to the next column and within a column. */
export type SideOf = (name: string, other: string) => 'L' | 'R';

export interface RouteResult {
  /** Per join key, its points from the source box to the target box. */
  readonly paths: Map<string, RoutePoint[]>;
  /** The tracks each gap between two columns used. */
  readonly tracks: number[];
  /** The far joins that want each top or bottom edge (`box|T` or `box|B`): the first turns its corridor must hold. */
  readonly exitWant: Map<string, number>;
  /** The keys of the joins left out because more than the cap were given (the ones after the cap, in the order given): they have no path. */
  readonly skipped: string[];
}

type Edge = 'L' | 'R' | 'T' | 'B';
type Dir = 'L' | 'R';
interface Opt { t: 's' | 'u' | 'z' | 'zz'; g?: number; g1?: number; g2?: number; yz?: number; ym?: number }
interface VSeg { g: number; y0: number; y1: number; att: [number, Dir][]; x?: number }
interface HSeg { y: number; g0: number; g1: number; c0: number; c1: number; ca: number; xs: number | undefined; lo: number; hi: number }
interface CSeg { c: number; x: number; y0: number; y1: number }
interface Geom { V: VSeg[]; H: HSeg[]; C: CSeg[]; len: number; corners: number }
interface Pattern { idx: number[]; centred: boolean }
interface SideGroup { key: string; ends: End[]; band: number[]; tb: boolean; edge: Edge; pats: Pattern[] }
interface End { name: string; side: Edge; col: number; exit: boolean; cor: number[]; x: number | undefined; y: number; it: Item; other: End; sd: SideGroup }
interface Item {
  key: string; l: End; r: End; same: boolean; far: boolean; srcIsL: boolean; fc: Map<number, number>; Y: Set<number>;
  opts: Opt[]; geoms: Geom[]; cur: number; allRows: boolean;
}
interface PlacedSeg { J: Item; v: VSeg; i: number; t: number }

/** Half a length: the middle of a box or a row, and half the gap between two. */
const HALF = 0.5;
/** The grid cell the router lays ports and tracks on, px, unless the caller gives one. */
const DEFAULT_CELL = 8;
/** The corners of a join leaving a top or bottom edge: 1 when the target row lies in the corridor, else 3 when one vertical in some gap joins a corridor row to it, else 5. */
const FAR_CORNERS_ONE_GAP = 3, FAR_CORNERS_MOST = 5;
/** The corners of a join between two port rows: a Z (or a U) bends twice, a Z with a middle row four times. */
const CORNERS_Z = 2, CORNERS_ZZ = 4;
/** A side's port patterns stop at the equal split when the ways to share its ports outgrow this. */
const PATTERN_CAP = 1500;
/** The rounds in which every side re-picks its pattern before the pass takes the state it has. */
const PORT_ROUNDS = 30;
/** The rows tried around a wanted row, in cells, nearest first. */
const ROW_OFFSETS = [0, -1, 1, -2, 2];
/** The cost of a vertical over its gap's capacity, per track over: it dwarfs any corner count, so no route takes the breach while another exists. */
const OVERLOAD_COST = 5e4;
/** A route's length counts as its px over this: it breaks a tie between routes of equal corners and crossings, never decides one. */
const LENGTH_UNIT = 1e4;
/** The weight of how far a port stands from the middle of its side, in cells: it too only breaks ties. */
const CENTRE_WEIGHT = 0.05;
/** A cost difference below this is no difference: the walk and the moves take a state only when it is cheaper by more. */
const COST_EPSILON = 1e-6;
/** A side with more port patterns than this is left to the fixed-seed walk, not tried pattern by pattern. */
const MAX_TRIED_PATTERNS = 60;
/** The rounds of choosing a route per join (in turn until none changes): at the start, after a port move, and after the walk. */
const DESCEND_ROUNDS = 8, DESCEND_MOVE_ROUNDS = 3, DESCEND_FINAL_ROUNDS = 4;
/** The rounds in which sides put their ports back in the order of their other ends, and the passes that order the verticals of a gap. */
const RESORT_ROUNDS = 12, ORDER_PASSES = 20;
/** The walk over port patterns: its fixed seed (the day the router was settled), and its number of steps. */
const WALK_SEED = 20261202, WALK_STEPS = 300;
/** A step of the walk moves to a pattern whose port rows differ from the current one by at most this many cells in total. */
const NEAR_L1 = 2;
/** A join of a box to itself is a loop this many cells wide and tall; the first track of the gap on its right is kept for it from the box's top down this many cells. */
const LOOP_CELLS = 2, LOOP_ROWS = 4;
/**
 * The most joins routed in full. Choosing a route per join weighs it against every other join, in rounds, so the work grows with the square of
 * the joins: a hub of 299 neighbours all joined (44,850 joins) would hang the tab. Joins past this many, in the order given, get no route and
 * are named in `skipped`; a plane that dense is not one a reader follows line by line.
 */
export const MAX_ROUTED_EDGES = 300;

const byKey = (p: { key: string }, q: { key: string }): number => (p.key < q.key ? -1 : p.key > q.key ? 1 : 0);

/** Drop the middle points that lie on a straight line between their neighbours. */
function simplifyPts(p: RoutePoint[]): RoutePoint[] {
  return p.filter((q, i) => i === 0 || i === p.length - 1 || !((p[i - 1].x === q.x && q.x === p[i + 1].x) || (p[i - 1].y === q.y && q.y === p[i + 1].y)));
}

/**
 * Routes `allEdges` between `boxes` (name to rectangle; the boxes stand in columns: equal x means one column, the boxes of a column of one width)
 * on a grid of `cell` px inside a drawing of `width` x `height`. `opts.quick` skips the port search and the walk; `opts.maxEdges` (default
 * {@link MAX_ROUTED_EDGES}) is how many of the joins, in the order given, are routed: the rest are named in `skipped`. A join of a box to itself
 * is drawn as a small loop on its right side. Throws when a box is too small to hold one port.
 */
export function routeOrthogonal(boxes: ReadonlyMap<string, RouteBox>, allEdges: readonly RouteEdge[], sideOf: SideOf, width: number, height: number, cell = DEFAULT_CELL, opts: { quick?: boolean; maxEdges?: number } = {}): RouteResult {
  const PICK_NEAR = 3, PICK_EDGE = 2, RUNS = 2, RUNS_REPAIR = 4;
  const CELL = cell, INF = 1e9, SAME = 1000, SLACK = 3, quick = !!opts.quick;
  const limit = opts.maxEdges ?? MAX_ROUTED_EDGES, edges = allEdges.slice(0, limit), skipped = allEdges.slice(limit).map((e) => e.key);
  const box = (n: string): RouteBox => { const b = boxes.get(n); if (!b) throw new Error(`routeOrthogonal: no box ${n}`); return b; };
  const names = [...boxes.keys()];
  const paths = new Map<string, RoutePoint[]>();
  if (!names.length) return { paths, tracks: [], exitWant: new Map(), skipped };
  const colXs = [...new Set(names.map((n) => box(n).x))].sort((a, b) => a - b);
  // the gap right of a column starts where its widest box ends
  const colW = colXs.map((x) => Math.max(...names.filter((n) => box(n).x === x).map((n) => box(n).w)));
  const colOf = (n: string) => colXs.indexOf(box(n).x);
  const colBoxes = colXs.map((x) => names.filter((n) => box(n).x === x).map((n) => box(n)));
  // a row is free in a column when no box of the column covers it (a box blocks its rows from its top to its bottom, both included)
  const clearIn = (c: number, y: number) => colBoxes[c].every((b) => y < b.y || y > b.y + b.h);
  const clearCols = (y: number, c0: number, c1: number) => { for (let c = c0; c <= c1; c++) if (!clearIn(c, y)) return false; return true; };
  const loopNames = new Set(edges.filter((e) => e.src === e.tgt).map((e) => e.src));
  // the port rows of a side: a cell in from each end, and a box with a loop on its right side keeps its top rows for the loop, unless that leaves it no row
  const bandOf = (name: string, side: Edge) => {
    const b = box(name), rows = (first: number) => { const list: number[] = []; for (let y = first; y <= b.y + b.h - CELL; y += CELL) list.push(y); return list; };
    const beside = rows(b.y + CELL * (1 + (side === 'R' && loopNames.has(name) ? 3 : 0))), list = beside.length ? beside : rows(b.y + CELL);
    if (!list.length) throw new Error(`routeOrthogonal: box ${name} is ${b.h} px tall, too short to hold a port`);
    return list;
  };
  const bandX = (name: string) => {
    const b = box(name), list: number[] = [];
    for (let x = b.x + CELL; x <= b.x + b.w - CELL; x += CELL) list.push(x);
    if (!list.length) throw new Error(`routeOrthogonal: box ${name} is ${b.w} px wide, too narrow to hold a port`);
    return list;
  };
  const sideX = (en: End) => { const b = box(en.name); return en.side === 'R' ? b.x + b.w : b.x; };
  const lexLess = (p: number[], q: number[]) => { for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) return p[i] < q[i]; return false; };
  // the free corridor next to a top or bottom edge: the rows between the box and the nearest box of its column above (below) it, a cell clear of both
  function corridorOf(name: string, edge: Edge): number[] {
    const b = box(name), me = colBoxes[colOf(name)], rows: number[] = [];
    if (edge === 'T') {
      const lim = Math.max(0, ...me.filter((o) => o !== b && o.y + o.h <= b.y).map((o) => o.y + o.h)) + CELL;
      for (let y = Math.max(lim, CELL); y <= b.y - CELL; y += CELL) rows.push(y);
    } else {
      const lim = Math.min(height, ...me.filter((o) => o !== b && o.y >= b.y + b.h).map((o) => o.y)) - CELL;
      for (let y = b.y + b.h + CELL; y <= Math.min(lim, height - CELL); y += CELL) rows.push(y);
    }
    return rows;
  }

  // ---- the joins: l is the end in the lower column (its box: a top or bottom edge, or its right side), r the other one
  const items: Item[] = [];
  for (const e of edges) {
    if (e.src === e.tgt) continue;
    const mk = (name: string, other: string) => ({ name, side: sideOf(name, other) as Edge, col: colOf(name), exit: false, cor: [] as number[], x: undefined as number | undefined, y: 0 }) as End;
    const A = mk(e.src, e.tgt), B = mk(e.tgt, e.src);
    const [l, r] = A.col < B.col || (A.col === B.col && A.name <= B.name) ? [A, B] : [B, A];
    const it: Item = { key: e.key, l, r, same: l.col === r.col, far: r.col - l.col >= 2, srcIsL: l === A, fc: new Map(), Y: new Set(), opts: [], geoms: [], cur: 0, allRows: false };
    if (it.far) {
      const S = box(l.name), T = box(r.name);
      l.side = T.y + T.h * HALF <= S.y + S.h * HALF ? 'T' : 'B'; r.side = 'L';
      l.exit = true; l.cor = corridorOf(l.name, l.side); l.x = S.x + S.w * HALF;
    }
    l.it = r.it = it; l.other = r; r.other = l;
    items.push(it);
  }
  items.sort(byKey);
  // the fewest corners of a join leaving a top or bottom edge, to a port on the target's left side at height yt: 1 when the target row lies in
  // the corridor and is free across the columns between; 3 when one vertical in some gap joins a corridor row to it; else 5
  function farCorners(it: Item, yt: number): number {
    let v = it.fc.get(yt);
    if (v !== undefined) return v;
    const a = it.l.col, b = it.r.col, cor = it.l.cor;
    if (cor.includes(yt) && clearCols(yt, a + 1, b - 1)) v = 1;
    else {
      v = FAR_CORNERS_MOST;
      for (let g = a; g < b && v > FAR_CORNERS_ONE_GAP; g++) if (clearCols(yt, g + 1, b - 1) && cor.some((y) => y !== yt && (g === a || clearCols(y, a + 1, g)))) v = FAR_CORNERS_ONE_GAP;
    }
    it.fc.set(yt, v);
    return v;
  }
  // A corridor holds one first turn per row; when more joins want it than it has rows, the ones that gain least from it leave their right side
  const exitWant = new Map<string, number>();
  for (const it of items) if (it.far) { const k = it.l.name + '|' + it.l.side; exitWant.set(k, (exitWant.get(k) ?? 0) + 1); }
  {
    const want = new Map<string, Item[]>();
    for (const it of items) if (it.far) { const k = it.l.col + '|' + it.l.cor[0] + '|' + it.l.cor[it.l.cor.length - 1]; if (!want.has(k)) want.set(k, []); want.get(k)!.push(it); }
    const T0 = (it: Item) => {
      const T = box(it.r.name);
      let m = FAR_CORNERS_MOST;
      for (let y = T.y + CELL; y <= T.y + T.h - CELL; y += CELL) m = Math.min(m, farCorners(it, y));
      return m;
    };
    for (const list of want.values()) {
      const cap = list[0].l.cor.length;
      if (list.length <= cap) continue;
      const give = list.map((x) => [T0(x), x] as const).sort((p, q) => q[0] - p[0] || byKey(p[1], q[1])).slice(0, list.length - cap).map((x) => x[1]);
      for (const it of give) { it.far = false; it.l.exit = false; it.l.side = sideOf(it.l.name, it.r.name); it.l.x = undefined; }
    }
  }

  // ---- 1. ports
  const sides = new Map<string, SideGroup>();
  for (const it of items) for (const en of [it.l, it.r]) {
    const k = en.name + '|' + en.side;
    if (!sides.has(k)) sides.set(k, { key: k, ends: [], band: en.exit ? bandX(en.name) : bandOf(en.name, en.side), tb: en.exit, edge: en.side, pats: [] });
    const sd = sides.get(k)!;
    sd.ends.push(en); en.sd = sd;
    if (en.exit) en.y = en.side === 'T' ? box(en.name).y : box(en.name).y + box(en.name).h;
  }
  const allSides = [...sides.values()].sort(byKey);
  const sideList = allSides.filter((sd) => !sd.tb), exitList = allSides.filter((sd) => sd.tb);
  // the patterns a side of n joins on K cells may take: indexes into its band, top to bottom
  function patterns(n: number, K: number): Pattern[] {
    if (n > K) { // every cell a port; first the extra joins sharing from the middle outwards, then every other way to share them out
      const size = new Array<number>(K).fill(Math.floor(n / K)), mid = (K - 1) / 2;
      const byMiddle = [...size.keys()].sort((p, q) => Math.abs(p - mid) - Math.abs(q - mid) || q - p);
      for (let i = 0; i < n % K; i++) size[byMiddle[i]]++;
      const toIdx = (sz: number[]): Pattern => { const idx: number[] = []; sz.forEach((s, c) => { for (let i = 0; i < s; i++) idx.push(c); }); return { idx, centred: true }; };
      const out = [toIdx(size)], first = out[0].idx.join();
      let count = 1;
      for (let i = 1; i < K; i++) count = (count * (n - i)) / i; // compositions of n into K parts
      if (count > PATTERN_CAP) return out;
      const walk = (sz: number[], left: number): void => {
        if (sz.length === K - 1) { const p = toIdx([...sz, left]); if (p.idx.join() !== first) out.push(p); return; }
        for (let s = 1; s <= left - (K - 1 - sz.length); s++) walk([...sz, s], left - s);
      };
      walk([], n);
      return out;
    }
    const out: Pattern[] = [], mid = (K - 1) / 2;
    for (let st = 1; st === 1 || (n - 1) * st <= K - 1; st++) {
      for (let s0 = 0; s0 + (n - 1) * st <= K - 1; s0++) out.push({ idx: Array.from({ length: n }, (_, i) => s0 + i * st), centred: Math.abs(s0 + (n - 1) * st * HALF - mid) <= HALF });
      if (n === 1) break;
    }
    return out;
  }
  for (const sd of sideList) {
    sd.pats = patterns(sd.ends.length, sd.band.length);
    const m = sd.band[(sd.band.length - 1) >> 1];
    for (const en of sd.ends) en.y = m;
  }
  // the ports of a top or bottom edge: by the height of the port at the other end, an equal step of two cells (one when there are more than
  // thirteen), centred about the middle of the edge; more joins than cells share, evenly
  const farDist = (en: End) => Math.abs(colXs[en.other.col] - colXs[en.col]);
  function placeExits(): boolean {
    let changed = false;
    for (const sd of exitList) {
      const sign = sd.edge === 'T' ? 1 : -1, n = sd.ends.length, K = sd.band.length;
      const ord = [...sd.ends].sort((p, q) => sign * (p.other.y - q.other.y) || farDist(q) - farDist(p) || byKey(p.it, q.it));
      const step = n === 1 ? 0 : Math.max(1, Math.min(2, Math.floor((K - 1) / (n - 1))));
      const first = Math.floor((K - 1) / 2 - ((n - 1) * step) / 2);
      ord.forEach((en, i) => {
        const x = sd.band[n > K ? Math.min(K - 1, Math.floor((i * K) / n)) : first + i * step];
        if (en.x !== x) { en.x = x; changed = true; }
      });
    }
    return changed;
  }
  placeExits();
  // the rows on which a join can be one straight line: in both bands, free in every column between
  for (const it of items) {
    it.Y = new Set();
    if (it.same || it.far) continue;
    const bl = new Set(it.l.sd.band);
    for (const y of it.r.sd.band) if (bl.has(y) && clearCols(y, it.l.col + 1, it.r.col - 1)) it.Y.add(y);
  }
  // the fewest corners between two port rows, from the boxes alone
  function mc(it: Item, ys: number, yt: number): number {
    if (it.same) return CORNERS_Z;
    if (it.far) return farCorners(it, yt);
    const a = it.l.col, b = it.r.col;
    if (ys === yt && clearCols(ys, a + 1, b - 1)) return 0;
    for (let g = a; g < b; g++) if (clearCols(ys, a + 1, g) && clearCols(yt, g + 1, b - 1)) return CORNERS_Z;
    return CORNERS_ZZ; // a free row above every box always joins the two gaps next to the ends
  }
  const orderOf = (sd: SideGroup) => [...sd.ends].sort((p, q) => p.other.y - q.other.y || farDist(p) - farDist(q) || byKey(p.it, q.it));
  // a side takes, of the patterns the rule allows, the one with the fewest corners (optimistic: a row both ends can share counts as straight)
  function chooseSide(sd: SideGroup, optimistic: boolean): boolean {
    const ord = orderOf(sd);
    let best: Pattern | null = null, bk: number[] | null = null;
    for (const pat of sd.pats) {
      let co = 0, dev = 0;
      const straight: number[] = [];
      ord.forEach((en, i) => {
        const y = sd.band[pat.idx[i]], it = en.it, oy = en.other.y;
        let c = en === it.l ? mc(it, y, oy) : mc(it, oy, y);
        if (c > 0 && optimistic && it.Y.has(y)) c = 0;
        if (c === 0) straight.push(y);
        co += c; dev += Math.abs(y - oy);
      });
      const centreY = (sd.band[pat.idx[0]] + sd.band[pat.idx[pat.idx.length - 1]]) / 2;
      const mirror = pat.centred ? 0 : Math.min(...straight.map((s) => Math.abs(s - centreY)));
      const k = [co, pat.centred ? 0 : 1, mirror, dev];
      if (!bk || lexLess(k, bk)) { bk = k; best = pat; }
    }
    let changed = false;
    if (best) { const b = best; ord.forEach((en, i) => { const y = sd.band[b.idx[i]]; if (en.y !== y) { en.y = y; changed = true; } }); }
    return changed;
  }
  for (const optimistic of [true, false]) {
    for (let round = 0; round < PORT_ROUNDS; round++) { let ch = false; for (const sd of sideList) ch = chooseSide(sd, optimistic) || ch; if (!ch) break; }
  }
  placeExits();

  // ---- 2. global routing: the routes with the fewest corners, as gaps and rows
  function optionsFrom(it: Item, ys: number, yt: number): Opt[] {
    const a = it.l.col, b = it.r.col, out: Opt[] = [];
    const m = it.far ? (ys === yt ? 0 : null) : mc(it, ys, yt);
    if (m === 0) return [{ t: 's' }];
    let two = false;
    for (let g = a; g < b; g++) if (clearCols(ys, a + 1, g) && clearCols(yt, g + 1, b - 1)) { out.push({ t: 'z', g }); two = true; }
    if (two) return out;
    for (let g1 = a; g1 < b - 1 && clearCols(ys, a + 1, g1); g1++) {
      for (let g2 = g1 + 1; g2 < b; g2++) {
        if (!clearCols(yt, g2 + 1, b - 1)) continue;
        // the free rows across the columns between the two gaps, in runs; per run the rows nearest the two ends
        const runs: [number, number][] = [];
        for (let y = CELL; y <= height - CELL; y += CELL) {
          if (!clearCols(y, g1 + 1, g2)) continue;
          const last = runs[runs.length - 1];
          if (last && last[1] === y - CELL) last[1] = y; else runs.push([y, y]);
        }
        const lo = Math.min(ys, yt), hi = Math.max(ys, yt);
        const detour = (y: number) => Math.max(0, lo - y, y - hi);
        runs.sort((p, q) => detour(Math.min(Math.max(lo, p[0]), p[1])) - detour(Math.min(Math.max(lo, q[0]), q[1])) || p[0] - q[0]);
        for (const [r0, r1] of runs.slice(0, it.allRows ? RUNS_REPAIR : RUNS)) {
          const rows = new Set<number>();
          if (it.allRows) for (let y = r0; y <= r1; y += CELL) rows.add(y); // the repair: every free row of the run
          for (const t of [ys, yt, (ys + yt) * HALF]) {
            const c = Math.min(Math.max(Math.round(t / CELL) * CELL, r0), r1);
            for (const d of ROW_OFFSETS) { const y = c + d * CELL; if (y >= r0 && y <= r1) rows.add(y); }
          }
          for (const yz of [...rows].sort((p, q) => p - q)) out.push({ t: 'zz', g1, g2, yz });
        }
      }
    }
    return out;
  }
  function optionsOf(it: Item): Opt[] {
    const a = it.l.col, b = it.r.col;
    if (it.same) return [{ t: 'u', g: a }];
    if (!it.far) return optionsFrom(it, it.l.y, it.r.y);
    const yt = it.r.y, cor = it.l.cor, edgeY = it.l.y, m = farCorners(it, yt), out: Opt[] = [];
    if (m === 1) return [{ t: 's', ym: yt }];
    // the rows for the first turn: the corridor rows nearest the target row and the ones nearest the box
    const pick = (rows: number[]) => {
      if (it.allRows) return rows; // a join the short list left running along another tries every row of its corridor
      const near = [...rows].sort((p, q) => Math.abs(p - yt) - Math.abs(q - yt) || p - q).slice(0, PICK_NEAR);
      const edge = [...rows].sort((p, q) => Math.abs(p - edgeY) - Math.abs(q - edgeY) || p - q).slice(0, PICK_EDGE);
      return [...new Set([...near, ...edge])];
    };
    if (m === FAR_CORNERS_ONE_GAP) {
      for (let g = a; g < b; g++) {
        if (!clearCols(yt, g + 1, b - 1)) continue;
        for (const ym of pick(cor.filter((y) => y !== yt && (g === a || clearCols(y, a + 1, g))))) out.push({ t: 'z', g, ym });
      }
      return out;
    }
    for (const ym of pick(cor.filter((y) => y !== yt))) for (const o of optionsFrom(it, ym, yt)) if (o.t === 'zz') out.push({ ...o, ym });
    return out;
  }
  // a route as segments: verticals in a gap (att: the horizontals leaving it, towards the left or the right), verticals in a column (the first
  // leg of a join leaving a top or bottom edge), horizontals: the gaps g0..g1 and the columns c0..c1 it crosses whole, and the column ca it
  // crosses from x = xs to the right (-1: none); lo..hi: the same as a range
  interface Stop { k: 'port' | 'side' | 'gv' | 'tl'; v: number; x?: number }
  function geomOf(it: Item, o: Opt): Geom {
    const far = it.far, ys = far ? o.ym! : it.l.y, yt = it.r.y, a = it.l.col, b = it.r.col, V: VSeg[] = [], H: HSeg[] = [], C: CSeg[] = [];
    const vert = (g: number, yA: number, dA: Dir, yB: number, dB: Dir) => V.push({ g, y0: Math.min(yA, yB), y1: Math.max(yA, yB), att: [[yA, dA], [yB, dB]] });
    const start: Stop = far ? { k: 'port', v: a, x: it.l.x } : { k: 'side', v: a };
    const hor = (y: number, s: Stop, e: Stop) => {
      const g0 = s.k === 'gv' ? s.v + 1 : s.v, c0 = s.v + 1, g1 = e.v - 1, c1 = e.k === 'tl' ? e.v - 1 : e.v, ca = s.k === 'port' ? s.v : -1;
      if (g0 > g1 && c0 > c1 && ca < 0) return;
      const lo = Math.min(ca >= 0 ? 2 * ca : INF, c0 <= c1 ? 2 * c0 : INF, g0 <= g1 ? 2 * g0 + 1 : INF);
      const hi = Math.max(c0 <= c1 ? 2 * c1 : -INF, g0 <= g1 ? 2 * g1 + 1 : -INF, ca >= 0 ? 2 * ca : -INF);
      H.push({ y, g0, g1, c0, c1, ca, xs: s.x, lo, hi });
    };
    const tl: Stop = { k: 'tl', v: b };
    if (o.t === 's') hor(ys, start, tl);
    else if (o.t === 'u') vert(a, ys, 'L', yt, 'L');
    else if (o.t === 'z') { hor(ys, start, { k: 'gv', v: o.g! }); vert(o.g!, ys, 'L', yt, 'R'); hor(yt, { k: 'gv', v: o.g! }, tl); }
    else {
      hor(ys, start, { k: 'gv', v: o.g1! }); vert(o.g1!, ys, 'L', o.yz!, 'R'); hor(o.yz!, { k: 'gv', v: o.g1! }, { k: 'gv', v: o.g2! });
      vert(o.g2!, o.yz!, 'L', yt, 'R'); hor(yt, { k: 'gv', v: o.g2! }, tl);
    }
    if (far) C.push({ c: a, x: it.l.x!, y0: Math.min(it.l.y, ys), y1: Math.max(it.l.y, ys) });
    const len = V.reduce((s, v) => s + v.y1 - v.y0, 0) + C.reduce((s, v) => s + v.y1 - v.y0, 0);
    return { V, H, C, len, corners: (o.t === 's' ? 0 : o.t === 'zz' ? CORNERS_ZZ : CORNERS_Z) + (far ? 1 : 0) };
  }
  const ends = (J: Item) => [J.l, J.r];
  // J and K share a port on row y (they run as one line from it)
  const bundle = (J: Item, K: Item, y: number) => ends(J).some((p) => p.y === y && ends(K).some((q) => q.sd === p.sd && q.y === y));
  // J and K leave one box side whose next gap is g (a top or bottom edge has no gap next to it)
  const adjGap = (en: End) => (en.exit ? -99 : en.side === 'R' ? en.col : en.col - 1);
  const sameSide = (J: Item, K: Item, g: number) => ends(J).some((p) => adjGap(p) === g && ends(K).some((q) => q.sd === p.sd));
  const sameExit = (J: Item, K: Item) => J.far && K.far && J.l.sd === K.l.sd;
  // v (of J) on a track left of u (of K), in one gap: the crossings, or INF when a horizontal would run along the other or touch its corner
  function orderCost(J: Item, v: VSeg, K: Item, u: VSeg): number {
    let c = 0;
    for (const [y, d] of v.att) {
      if (d !== 'R') continue;
      if (y > u.y0 && y < u.y1) c++; else if ((y === u.y0 || y === u.y1) && !bundle(J, K, y)) return INF;
    }
    for (const [y, d] of u.att) {
      if (d !== 'L') continue;
      if (y > v.y0 && y < v.y1) c++; else if ((y === v.y0 || y === v.y1) && !bundle(J, K, y)) return INF;
    }
    return c && sameSide(J, K, v.g) ? c * SAME : c;
  }
  // a horizontal of J crossing a gap whole, against a vertical of K in it
  function hvCost(J: Item, h: HSeg, K: Item, v: VSeg): number {
    if (h.g0 > v.g || h.g1 < v.g) return 0;
    if (h.y > v.y0 && h.y < v.y1) return sameSide(J, K, v.g) ? SAME : 1;
    return (h.y === v.y0 || h.y === v.y1) && !bundle(J, K, h.y) ? INF : 0;
  }
  // a horizontal of J against the first leg of K, a vertical in a column
  function hcCost(J: Item, h: HSeg, K: Item, v: CSeg): number {
    if (!((h.c0 <= v.c && v.c <= h.c1) || (h.ca === v.c && h.xs !== undefined && v.x > h.xs))) return 0;
    if (h.y > v.y0 && h.y < v.y1) return sameExit(J, K) ? SAME : 1;
    return (h.y === v.y0 || h.y === v.y1) && !bundle(J, K, h.y) ? INF : 0;
  }
  function pairCost(J: Item, gj: Geom, K: Item, gk: Geom): number {
    let c = 0;
    for (const h of gj.H) {
      for (const v of gk.V) c += hvCost(J, h, K, v);
      for (const v of gk.C) c += hcCost(J, h, K, v);
      for (const k of gk.H) if (h.y === k.y && h.lo <= k.hi && k.lo <= h.hi && !bundle(J, K, h.y)) c += INF;
    }
    for (const h of gk.H) { for (const v of gj.V) c += hvCost(K, h, J, v); for (const v of gj.C) c += hcCost(K, h, J, v); }
    for (const v of gj.V) for (const u of gk.V) if (v.g === u.g) c += Math.min(orderCost(J, v, K, u), orderCost(K, u, J, v));
    return c;
  }
  // a gap holds one track per cell between its two columns: its verticals that overlap in height need a track each
  let ver = 0, builtVer = -1;
  const byGap = new Map<number, [Item, VSeg][]>();
  const capOf = (g: number) => Math.round(((g + 1 < colXs.length ? colXs[g + 1] : width) - colXs[g] - colW[g]) / CELL) - 1;
  // the verticals of the other joins that overlap v in its gap, as a load; one over the cap is a breach no route may take
  function overload(J: Item, gj: Geom): number {
    let c = 0;
    if (builtVer !== ver) {
      byGap.clear();
      for (const K of items) for (const u of K.geoms[K.cur].V) { if (!byGap.has(u.g)) byGap.set(u.g, []); byGap.get(u.g)!.push([K, u]); }
      builtVer = ver;
    }
    for (const v of gj.V) {
      let n = 1;
      for (const [K, u] of byGap.get(v.g) ?? []) if (K !== J && u.y0 <= v.y1 && v.y0 <= u.y1) n++;
      if (n > capOf(v.g) - SLACK) c += OVERLOAD_COST * (n - capOf(v.g) + SLACK);
    }
    return c;
  }
  for (const it of items) {
    it.opts = optionsOf(it);
    it.geoms = it.opts.map((o) => geomOf(it, o));
    let bi = 0;
    it.geoms.forEach((g, i) => { if (g.len < it.geoms[bi].len) bi = i; });
    it.cur = bi;
  }
  const bySpan = [...items].sort((p, q) => q.r.col - q.l.col - (p.r.col - p.l.col) || byKey(p, q));
  function chooseOpt(it: Item): boolean {
    if (it.opts.length <= 1) return false;
    let best = -1, bc = Infinity;
    it.geoms.forEach((g, i) => {
      let c = g.len / LENGTH_UNIT + overload(it, g);
      for (const o of items) if (o !== it) { c += pairCost(it, g, o, o.geoms[o.cur]); if (c >= bc) break; }
      if (c < bc) { bc = c; best = i; }
    });
    if (best === it.cur) return false;
    it.cur = best; ver++;
    return true;
  }
  const descend = (list: Item[], rounds: number) => { for (let round = 0; round < rounds; round++) { let ch = false; for (const it of list) ch = chooseOpt(it) || ch; if (!ch) break; } };
  descend(bySpan, DESCEND_ROUNDS);

  // ---- 1b. ports again, now that the routes are known: a side moves its pattern (or a join's two sides meet on a straight row) when the
  // joins it changes then route with fewer corners, or with fewer crossings at the same corners; after a move every side puts its joins back
  // in the order of their other ends on its own rows. BENT: a join with a clear straight row between its two sides that is drawn bent costs
  // two corners and a little more.
  const BIG = 1e5, BENT = 2 * BIG + 1, allEnds = items.flatMap((it) => [it.l, it.r]);
  // a tie between two equally good states goes to the one nearer the middle of its sides
  const offCentre = (en: End) => { const b = en.sd.band; return Math.abs(en.y - (b[0] + b[b.length - 1]) / 2) / CELL; };
  function costOf(C: Item[]): number {
    const inC = new Set(C);
    let c = 0;
    for (const j of C) {
      const gj = j.geoms[j.cur];
      c += BIG * gj.corners + (j.Y.size && gj.corners > 0 ? BENT : 0) + gj.len / LENGTH_UNIT + overload(j, gj) + CENTRE_WEIGHT * ((j.l.exit ? 0 : offCentre(j.l)) + offCentre(j.r));
      for (const k of items) if (k !== j && !(inC.has(k) && k.key < j.key)) c += pairCost(j, gj, k, k.geoms[k.cur]);
    }
    return c;
  }
  function resortAll(): boolean {
    for (let r = 0; r < RESORT_ROUNDS; r++) {
      let ch = false;
      for (const sd of sideList) {
        const rows = sd.ends.map((e) => e.y).sort((a, b) => a - b);
        orderOf(sd).forEach((en, i) => { if (en.y !== rows[i]) { en.y = rows[i]; ch = true; } });
      }
      ch = placeExits() || ch;
      if (!ch) return true;
    }
    return false;
  }
  // centring is the lowest rule: a pattern still holds one port per join on an equal step, or every cell when there are more joins than cells
  const legal = (sd: SideGroup) => {
    if (sd.tb || sd.ends.length > sd.band.length) return true;
    const ys = sd.ends.map((e) => e.y).sort((a, b) => a - b), step = ys.length > 1 ? ys[1] - ys[0] : CELL;
    return step >= CELL && ys.every((y, i) => i === 0 || y - ys[i - 1] === step);
  };
  function tryMove(apply: () => void, slack = 0): number | null {
    const before = new Map(allEnds.map((e) => [e, [e.y, e.x] as const]));
    apply();
    const settled = resortAll();
    const moved = allEnds.filter((e) => e.y !== before.get(e)![0] || e.x !== before.get(e)![1]);
    if (!moved.length) return null;
    const after = new Map(moved.map((e) => [e, [e.y, e.x] as const]));
    const C = [...new Set(moved.map((e) => e.it))];
    const ok = settled && [...new Set(moved.map((e) => e.sd))].every(legal);
    const undo = () => { for (const e of allEnds) { const [y, x] = before.get(e)!; e.y = y; e.x = x; } };
    undo();
    if (!ok) return null;
    const was = costOf(C), saved = C.map((it) => [it, it.opts, it.geoms, it.cur] as const);
    for (const [e, [y, x]] of after) { e.y = y; e.x = x; }
    for (const it of C) { it.opts = optionsOf(it); it.geoms = it.opts.map((o) => geomOf(it, o)); it.cur = 0; }
    ver++;
    descend(C, DESCEND_MOVE_ROUNDS);
    const now = costOf(C);
    if (now < was - COST_EPSILON + slack) return now - was;
    undo();
    for (const [it, o, g, c] of saved) { it.opts = o; it.geoms = g; it.cur = c; }
    ver++;
    return null;
  }
  const setPattern = (sd: SideGroup, pat: Pattern) => { orderOf(sd).forEach((en, i) => { en.y = sd.band[pat.idx[i]]; }); };
  for (let pass = 0; pass < (quick ? 0 : 1); pass++) {
    let improved = false;
    // a join that could be one straight line: both its sides meet on the row
    for (const it of items) {
      if (!it.Y.size || it.geoms[it.cur].corners === 0) continue;
      for (const y of it.Y) {
        if (tryMove(() => {
          for (const en of [it.l, it.r]) {
            const sd = en.sd, keep = en.other.y;
            en.other.y = y;
            const i = orderOf(sd).indexOf(en);
            en.other.y = keep;
            const pat = sd.pats.find((p) => sd.band[p.idx[i]] === y);
            if (pat) setPattern(sd, pat);
          }
          it.l.y = it.r.y = y;
        }) !== null) { improved = true; break; }
      }
    }
    // the sides of the joins that cross next to a side they share, and of the joins those reach
    const hot = new Set<SideGroup>();
    for (let i = 0; i < items.length; i++) for (let k = i + 1; k < items.length; k++) {
      if (pairCost(items[i], items[i].geoms[items[i].cur], items[k], items[k].geoms[items[k].cur]) < SAME) continue;
      for (const it of [items[i], items[k]]) for (const en of [it.l, it.r]) { hot.add(en.sd); for (const o of en.sd.ends) hot.add(o.other.sd); }
    }
    for (const sd of sideList) {
      if (!hot.has(sd) || sd.pats.length <= 1 || sd.pats.length > MAX_TRIED_PATTERNS) continue; // a side with many ways to share its ports is left to the walk below
      for (const pat of sd.pats) if (tryMove(() => setPattern(sd, pat)) !== null) improved = true;
    }
    if (!improved) break;
  }
  // then a walk that may take a worse state for a while (simulated annealing with a fixed seed and a fixed number of steps, so every load
  // draws the same), keeping the best state it passed
  const snapshot = () => ({ ys: allEnds.map((e) => [e.y, e.x] as const), its: items.map((it) => [it.opts, it.geoms, it.cur] as const) });
  const restore = (S: ReturnType<typeof snapshot>) => { allEnds.forEach((e, i) => { [e.y, e.x] = S.ys[i]; }); items.forEach((it, i) => { [it.opts, it.geoms, it.cur] = S.its[i]; }); ver++; };
  let total = costOf(items), bestTotal = total, bestState = snapshot();
  const step = seededRandom(WALK_SEED, GLIBC_LCG);
  const movable = sideList.filter((sd) => sd.pats.length > 1);
  const STEPS = quick ? 0 : WALK_STEPS;
  // a step moves one side to a neighbouring pattern: one port a cell up or down, or one join handed to the next shared port
  const nearPats = (sd: SideGroup) => {
    const rows = sd.ends.map((e) => e.y).sort((a, b) => a - b), cur = rows.map((y) => sd.band.indexOf(y));
    return sd.pats.filter((p) => { let l1 = 0; for (let i = 0; i < cur.length; i++) l1 += Math.abs(p.idx[i] - cur[i]); return l1 > 0 && l1 <= NEAR_L1; });
  };
  for (let k = 0; movable.length && k < STEPS; k++) {
    const sd = movable[Math.floor(step() * movable.length)], nb = nearPats(sd);
    if (!nb.length) continue;
    const pat = nb[Math.floor(step() * nb.length)];
    const slack = -2000 * (1 - k / STEPS) * Math.log(Math.max(step(), 1e-9));
    const d = tryMove(() => setPattern(sd, pat), slack);
    if (d !== null) { total += d; if (total < bestTotal - COST_EPSILON) { bestTotal = total; bestState = snapshot(); } }
  }
  restore(bestState);
  descend(bySpan, DESCEND_FINAL_ROUNDS);
  // repair: a join whose route still runs along another one or touches it takes every row of its corridor
  const blocked = (it: Item) => { const g = it.geoms[it.cur]; for (const o of items) if (o !== it && pairCost(it, g, o, o.geoms[o.cur]) >= INF) return true; return false; };
  for (const it of items) {
    if (!blocked(it)) continue;
    it.allRows = true; it.opts = optionsOf(it); it.geoms = it.opts.map((o) => geomOf(it, o)); it.cur = 0; ver++;
    chooseOpt(it);
  }

  // ---- 3. detail routing: per gap, the order of the verticals and their tracks
  const gaps = new Map<number, PlacedSeg[]>(), tracks = colXs.slice(1).map(() => 0);
  for (const it of items) for (const v of it.geoms[it.cur].V) { if (!gaps.has(v.g)) gaps.set(v.g, []); gaps.get(v.g)!.push({ J: it, v, i: 0, t: 0 }); }
  for (const [g, segs] of gaps) {
    const C = segs.map((s) => segs.map((t) => (s === t ? 0 : orderCost(s.J, s.v, t.J, t.v))));
    segs.forEach((s, i) => { s.i = i; });
    const placeCost = (ord: PlacedSeg[], s: PlacedSeg, p: number) => { let c = 0; for (let k = 0; k < ord.length; k++) c += k < p ? C[ord[k].i][s.i] : C[s.i][ord[k].i]; return c; };
    const bestPos = (ord: PlacedSeg[], s: PlacedSeg): [number, number] => { let bp = 0, bc = Infinity; for (let p = 0; p <= ord.length; p++) { const c = placeCost(ord, s, p); if (c < bc) { bc = c; bp = p; } } return [bp, bc]; };
    let ord: PlacedSeg[] = [];
    for (const s of [...segs].sort((p, q) => p.v.y0 - q.v.y0 || p.v.y1 - q.v.y1 || byKey(p.J, q.J))) ord.splice(bestPos(ord, s)[0], 0, s);
    for (let pass = 0; pass < ORDER_PASSES; pass++) {
      let moved = false;
      for (const s of [...ord]) {
        const at = ord.indexOf(s), rest = ord.filter((x) => x !== s), now = placeCost(rest, s, at), [bp, bc] = bestPos(rest, s);
        if (bc < now) { rest.splice(bp, 0, s); ord = rest; moved = true; }
      }
      if (!moved) break;
    }
    // tracks: each segment the first track right of every earlier one it overlaps; a loop on the left box keeps the first two cells
    const x0 = colXs[g] + colW[g], x1 = g + 1 < colXs.length ? colXs[g + 1] : width;
    const placed: { y0: number; y1: number; t: number }[] = [];
    for (const b of colBoxes[g]) for (const nm of loopNames) if (boxes.get(nm) === b) placed.push({ y0: b.y, y1: b.y + LOOP_ROWS * CELL, t: 1 });
    for (const s of ord) {
      let t = 0;
      for (const p of placed) if (s.v.y0 <= p.y1 && p.y0 <= s.v.y1) t = Math.max(t, p.t + 1);
      s.t = t; placed.push({ y0: s.v.y0, y1: s.v.y1, t });
    }
    const T = Math.max(0, ...placed.map((p) => p.t)) + 1, cells = Math.round((x1 - x0) / CELL) - 1;
    tracks[g] = T;
    for (const s of ord) s.v.x = x0 + CELL * Math.min(cells, Math.round(((s.t + 1) * (cells + 1)) / (T + 1)));
  }

  // ---- the lines
  for (const e of edges) {
    if (e.src !== e.tgt) continue;
    const b = box(e.src), y = b.y + CELL, x = b.x + b.w, reach = LOOP_CELLS * CELL;
    paths.set(e.key, [{ x, y }, { x: x + reach, y }, { x: x + reach, y: y + reach }, { x, y: y + reach }]);
  }
  for (const it of items) {
    const o = it.opts[it.cur], G = it.geoms[it.cur], yt = it.r.y, xr = sideX(it.r);
    const far = it.far, ys = far ? o.ym! : it.l.y, xl = far ? it.l.x! : sideX(it.l);
    let pts: [number, number][];
    if (o.t === 's') pts = [[xl, ys], [xr, yt]];
    else if (o.t === 'zz') pts = [[xl, ys], [G.V[0].x!, ys], [G.V[0].x!, o.yz!], [G.V[1].x!, o.yz!], [G.V[1].x!, yt], [xr, yt]];
    else pts = [[xl, ys], [G.V[0].x!, ys], [G.V[0].x!, yt], [xr, yt]];
    if (far) pts.unshift([xl, it.l.y]);
    const line = simplifyPts(pts.map(([x, y]) => ({ x, y })));
    paths.set(it.key, it.srcIsL ? line : line.reverse());
  }
  return { paths, tracks, exitWant, skipped };
}

/** A join of two types on a focus plane: `key` is `a|b` with the two names sorted (a pair listed from either end, or twice, is one join), `a` is where its points start. */
export interface PlaneJoin { readonly key: string; readonly a: string; readonly b: string }

/** The lines of a focus plane, routed: the boxes as the router saw them and each line's points, in the plane's coordinates. */
export interface RoutedPlane {
  /**
   * Each box of the plane (the selected type included) on the router's grid, relative to the selection's centre. The grid is not the drawing: a
   * line's ends stand on the boxes the plan draws (`plan.plane.boxes`, `plan.plane.selected`), which these differ from by a couple of px.
   */
  readonly boxes: ReadonlyMap<string, RouteBox>;
  /** The lines routed: every join of two different types that both stand on the plane, the selection's joins first, then by key. */
  readonly edges: readonly PlaneJoin[];
  /** The joins of the plane past {@link MAX_ROUTED_EDGES}, which get no line: a plane that dense is drawn without them, and says how many. */
  readonly unrouted: readonly PlaneJoin[];
  readonly paths: ReadonlyMap<string, RoutePoint[]>;
}

/** Half the router's cell: how far outside its box a line that had to be moved along a face turns away from it, px. */
const TURN_OFF_FACE = 4;

/**
 * Moves one end of a line from its face of the router's grid box onto the same face of the box as drawn: along the line's own first (last)
 * segment, which stays straight. When the drawn face is shorter than the grid's (a card of no height) and the end would stand off it, the line
 * turns twice just outside the face to meet it on the face, so the end always lies on the drawn box.
 */
function dockEnd(pts: RoutePoint[], atStart: boolean, grid: RouteBox, drawn: RouteBox): RoutePoint[] {
  const at = atStart ? 0 : pts.length - 1, e = pts[at], next = pts[atStart ? 1 : at - 1];
  const horizontal = next.y === e.y; // a left or right face is met by a horizontal segment, a top or bottom face by a vertical one
  const [along, across] = horizontal ? [e.x, e.y] : [e.y, e.x];
  const [gridFrom, gridLength, drawnFrom, drawnLength] = horizontal ? [grid.x, grid.w, drawn.x, drawn.w] : [grid.y, grid.h, drawn.y, drawn.h];
  const [acrossFrom, acrossLength] = horizontal ? [drawn.y, drawn.h] : [drawn.x, drawn.w];
  const nearSide = Math.abs(along - gridFrom) <= Math.abs(along - (gridFrom + gridLength));
  const face = nearSide ? drawnFrom : drawnFrom + drawnLength;
  const onFace = Math.min(Math.max(across, acrossFrom), acrossFrom + acrossLength);
  const at2 = (a: number, c: number): RoutePoint => (horizontal ? { x: a, y: c } : { x: c, y: a });
  const turn = (nearSide ? Math.min(along, face) - TURN_OFF_FACE : Math.max(along, face) + TURN_OFF_FACE);
  const docked = onFace === across ? [at2(face, across)] : [at2(face, onFace), at2(turn, onFace), at2(turn, across)];
  return atStart ? [...docked, ...pts.slice(1)] : [...pts.slice(0, -1), ...docked.reverse()];
}

/** The router's grid on a focus plane, px. */
const PLANE_CELL = 8;

/**
 * Routes the lines between the selection and its neighbours, and between two neighbours, on the focus plane in its own 2D coordinates. The
 * plane's boxes are put on the router's grid: centres on the cell step by a sign-symmetric rounding (so mirror boxes stay mirror boxes), heights
 * to the nearest whole 16 px (at least 32), each box at its own width. Then each line's two ends are moved onto the boxes as the plan draws
 * them, so no line ends off its card. Joins are keyed by their sorted ends (`a|b`, `a` the lesser name), deduplicated, and listed with the selection's
 * first. The key is not a direction: the router is given `a` as the source and `b` as the target, and on every y-flows plane (the spec in
 * orthogonal-router.spec.ts) every path starts at `a`; the router's own left-to-right orientation (`it.l`, `it.r`) is by column, not by name, so a
 * caller that needs the start reads it from the path's first point rather than from the key (the scene does).
 */
export function routeFocusPlane(plan: { readonly plane: Pick<FocusPlan['plane'], 'selected' | 'boxes'> }, pairs: readonly (readonly [string, string])[]): RoutedPlane {
  const sr = (v: number) => Math.sign(v) * Math.round(Math.abs(v)), q8 = (v: number) => Math.sign(v) * Math.round(Math.abs(v) / PLANE_CELL) * PLANE_CELL;
  // nearest, not down: the grid box then lies within 8 px of the drawn card's top and bottom (with the centre's rounding), so a port row is on the card and a corridor row off it
  const h16 = (h: number) => Math.max(32, Math.round(h / 16) * 16);
  const all = [...(plan.plane.selected ? [plan.plane.selected] : []), ...plan.plane.boxes];
  if (!all.length) return { boxes: new Map(), edges: [], unrouted: [], paths: new Map() };
  const cen = new Map(all.map((o) => [o.name, { cx: sr(o.x), cy: q8(o.y), w: 2 * Math.round(o.w / 2), h: h16(o.h) }] as const));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of cen.values()) {
    x0 = Math.min(x0, c.cx - c.w * HALF);
    x1 = Math.max(x1, c.cx + c.w * HALF);
    y0 = Math.min(y0, c.cy - c.h * HALF);
    y1 = Math.max(y1, c.cy + c.h * HALF);
  }
  // the router draws in a frame whose top left is (0, 0): a margin of 16 px left and 24 px above the boxes
  const ox = 16 - x0, oy = 24 - y0, grid = new Map<string, RouteBox>();
  for (const [n, c] of cen) grid.set(n, { x: c.cx - c.w * HALF + ox, y: c.cy - c.h * HALF + oy, w: c.w, h: c.h });
  const selected = plan.plane.selected?.name, joins = new Map<string, PlaneJoin>();
  for (const [p, q] of pairs) {
    if (p === q || !grid.has(p) || !grid.has(q)) continue;
    const [a, b] = p < q ? [p, q] : [q, p], key = `${a}|${b}`;
    if (!joins.has(key)) joins.set(key, { key, a, b });
  }
  const ofSelection = (j: PlaneJoin) => (j.a === selected || j.b === selected ? 0 : 1);
  const listed = [...joins.values()].sort((j, k) => ofSelection(j) - ofSelection(k) || byKey(j, k));
  const xs = [...new Set([...grid.values()].map((b) => b.x))].sort((a, b) => a - b), colOf = (n: string) => xs.indexOf(grid.get(n)!.x);
  const sideOf: SideOf = (n, other) => (colOf(other) < colOf(n) ? 'L' : 'R');
  const routed = routeOrthogonal(grid, listed.map((e) => ({ key: e.key, src: e.a, tgt: e.b })), sideOf, x1 - x0 + 48, y1 - y0 + 48, PLANE_CELL);
  const back = (p: RoutePoint): RoutePoint => ({ x: p.x - ox, y: p.y - oy });
  const boxes = new Map([...grid].map(([n, b]) => [n, { ...b, x: b.x - ox, y: b.y - oy }] as const));
  const drawn = new Map(all.map((o) => [o.name, { x: o.x - o.w * HALF, y: o.y - o.h * HALF, w: o.w, h: o.h }] as const));
  const edges = listed.filter((e) => routed.paths.has(e.key)), unrouted = listed.filter((e) => !routed.paths.has(e.key));
  const paths = new Map<string, RoutePoint[]>();
  for (const e of edges) {
    const line = routed.paths.get(e.key)!.map(back);
    paths.set(e.key, dockEnd(dockEnd(line, true, boxes.get(e.a)!, drawn.get(e.a)!), false, boxes.get(e.b)!, drawn.get(e.b)!));
  }
  return { boxes, edges, unrouted, paths };
}
