/**
 * The lines of a focus plane, routed (Q-1048, Q-1113): the plane's boxes put on the orthogonal router's grid, its joins listed, routed by
 * `routeOrthogonal` (or in steps by `routeOrthogonalSteps`), and each line's ends moved onto the boxes as the plan draws them.
 *
 * ## What it prevents
 *
 * A line that ends off its card: the router's grid box differs from the drawn card by a few px, and every end is docked onto the drawn face.
 */
import type { FocusPlan } from './focus-plane';
import { MAX_ROUTED_EDGES, routeOrthogonal, routeOrthogonalSteps, stepBoundOf, type RouteBox, type RouteEdge, type RoutePoint, type OnSetup, type RouterWork,type RouteResult, type SideOf } from './orthogonal-router';

/** Half a length: the middle of a box. */
const HALF = 0.5;
/** Joins in the order of their keys. */
const byKey = (p: { key: string }, q: { key: string }): number => (p.key < q.key ? -1 : p.key > q.key ? 1 : 0);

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
  /** The joins of the plane past the router's cap (`MAX_ROUTED_EDGES`), which get no line: a plane that dense is drawn without them, and says how many. */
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
 * The pairs of `pairs` that join two boxes of a plane (its selected box and its boxes), in the order given: the lines a routing of the plane holds,
 * and all the router reads of a scene's pairs. The one place that says which pairs belong to a plane: the host posts the worker these and no
 * others, the scene counts and keys the plane's joins by them, so the three never differ over what a plane's lines are.
 */
export function pairsOfPlane(plane: Pick<FocusPlan['plane'], 'selected' | 'boxes'>, pairs: readonly (readonly [string, string])[]): (readonly [string, string])[] {
  const names = new Set([...(plane.selected ? [plane.selected] : []), ...plane.boxes].map((b) => b.name));
  return pairs.filter(([a, b]) => names.has(a) && names.has(b));
}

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
  const f = planeFrame(plan, pairs);
  return f ? f.onPlane(routeOrthogonal(f.grid, f.edges, f.sideOf, f.width, f.height, PLANE_CELL)) : emptyPlane();
}

/**
 * {@link routeFocusPlane} in steps (Q-1113), through {@link routeOrthogonalSteps}: the lines of the plane at once, each on its shortest route,
 * then better states as the search finds them, the last one, yielded and returned, routeFocusPlane's result. A state the router hands over
 * again is the same RoutedPlane again. A state after the first is one the router accepted, which is not a proof that the lines of all joins
 * together got shorter or crossed less. `opts.stepCalls` is the pair costs a step weighs at most before it hands over a state: a finite whole
 * number above zero, else the first pull throws, a plane of no box included. `opts.work` is the router's {@link RouterWork} for this run.
 * `opts.wantState` is asked before each state after the first is drawn: while it answers false the state before is handed over again (drawing a state
 * is the costliest work of a step); the last state is always drawn.
 */
export function* routeFocusPlaneSteps(plan: { readonly plane: Pick<FocusPlan['plane'], 'selected' | 'boxes'> }, pairs: readonly (readonly [string, string])[], opts: { stepCalls?: number; work?: RouterWork; wantState?: () => boolean; onSetup?: OnSetup } = {}): Generator<RoutedPlane, RoutedPlane> {
  stepBoundOf(opts.stepCalls);
  const f = planeFrame(plan, pairs);
  if (!f) { const empty = emptyPlane(); yield empty; return empty; }
  const steps = routeOrthogonalSteps(f.grid, f.edges, f.sideOf, f.width, f.height, PLANE_CELL, opts);
  let seen: RouteResult | undefined, shown: RoutedPlane | undefined;
  for (;;) {
    const r = steps.next(), out: RoutedPlane = r.value === seen && shown ? shown : f.onPlane(r.value);
    seen = r.value; shown = out;
    if (r.done) return out;
    yield out;
  }
}

/** How far past the outer face of a column a draft line between two boxes of that column turns, px. */
const DRAFT_LOOP = 16;
/**
 * How far inside a grid box's top and bottom a draft line's end stays, px: the grid box lies within this of the drawn card (`planeFrame`'s rounding),
 * so every end stands on the drawn face where it was put and two ends never meet at one point.
 */
const DRAFT_INSET = 8;

/**
 * The page's own first lines for a focus plane (Q-1115, "draw then refine"): every join the router will route, as one elbow from the face the
 * router leaves by to the face it arrives at, computed in a few ms, so the page draws lines the moment the boxes land and the router's first state
 * glides them into place. The lines on one face of a box are spread along its height, ordered by where their other ends stand, so they do not lie
 * on one another. The joins, their order and the ones past the cap are the router's: its first state changes paths, never which lines are drawn.
 * A draft is not a routed plane: its lines may cross boxes.
 *
 * What it prevents: a pick whose lines wait for the router's first state (half a second to two on 120 types) while its boxes have already landed.
 */
export function draftFocusPlane(plan: { readonly plane: Pick<FocusPlan['plane'], 'selected' | 'boxes'> }, pairs: readonly (readonly [string, string])[]): RoutedPlane {
  const f = planeFrame(plan, pairs);
  if (!f) return emptyPlane();
  const edges = f.edges.slice(0, MAX_ROUTED_EDGES), boxOf = (n: string): RouteBox => f.grid.get(n)!;
  const midOf = (n: string): number => { const b = boxOf(n); return b.y + b.h * HALF; };
  // each end of each line, on the face its box leaves by toward the other end: `${box}|${side}` to the ends there
  const faces = new Map<string, { end: string; other: number }[]>();
  const addEnd = (n: string, o: string, end: string): void => {
    const k = `${n}|${f.sideOf(n, o)}`, list = faces.get(k);
    if (list) list.push({ end, other: midOf(o) }); else faces.set(k, [{ end, other: midOf(o) }]);
  };
  for (const e of edges) { addEnd(e.src, e.tgt, `${e.key}|s`); addEnd(e.tgt, e.src, `${e.key}|t`); }
  const endY = new Map<string, number>();
  for (const [k, list] of faces) {
    const b = boxOf(k.slice(0, k.lastIndexOf('|'))), top = b.y + DRAFT_INSET, span = b.h - 2 * DRAFT_INSET;
    list.sort((p, q) => p.other - q.other || (p.end < q.end ? -1 : p.end > q.end ? 1 : 0));
    list.forEach((p, i) => endY.set(p.end, top + (span * (i + 1)) / (list.length + 1)));
  }
  const paths = new Map<string, RoutePoint[]>();
  for (const e of edges) {
    const a = boxOf(e.src), b = boxOf(e.tgt), sa = f.sideOf(e.src, e.tgt), sb = f.sideOf(e.tgt, e.src);
    const xa = sa === 'R' ? a.x + a.w : a.x, xb = sb === 'R' ? b.x + b.w : b.x, ya = endY.get(`${e.key}|s`)!, yb = endY.get(`${e.key}|t`)!;
    // facing faces meet halfway between them; two faces on one side (a join within a column) loop out past the farther one
    const turn = sa !== sb ? (xa + xb) * HALF : sa === 'R' ? Math.max(xa, xb) + DRAFT_LOOP : Math.min(xa, xb) - DRAFT_LOOP;
    paths.set(e.key, sa !== sb && ya === yb ? [{ x: xa, y: ya }, { x: xb, y: yb }] : [{ x: xa, y: ya }, { x: turn, y: ya }, { x: turn, y: yb }, { x: xb, y: yb }]);
  }
  return f.onPlane({ paths, tracks: [], exitWant: new Map(), skipped: f.edges.slice(MAX_ROUTED_EDGES).map((e) => e.key) });
}

const emptyPlane = (): RoutedPlane => ({ boxes: new Map(), edges: [], unrouted: [], paths: new Map() });

/** A focus plane as the router takes it (its boxes on the grid, its joins, the drawing's size) and the step that turns routes into the plane's lines; null for a plane of no box. */
function planeFrame(plan: { readonly plane: Pick<FocusPlan['plane'], 'selected' | 'boxes'> }, pairs: readonly (readonly [string, string])[]): { grid: Map<string, RouteBox>; edges: RouteEdge[]; sideOf: SideOf; width: number; height: number; onPlane: (routed: RouteResult) => RoutedPlane } | null {
  const sr = (v: number) => Math.sign(v) * Math.round(Math.abs(v)), q8 = (v: number) => Math.sign(v) * Math.round(Math.abs(v) / PLANE_CELL) * PLANE_CELL;
  // nearest, not down: the grid box then lies within 8 px of the drawn card's top and bottom (with the centre's rounding), so a port row is on the card and a corridor row off it
  const h16 = (h: number) => Math.max(32, Math.round(h / 16) * 16);
  const all = [...(plan.plane.selected ? [plan.plane.selected] : []), ...plan.plane.boxes];
  if (!all.length) return null;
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
  const back = (p: RoutePoint): RoutePoint => ({ x: p.x - ox, y: p.y - oy });
  const boxes = new Map([...grid].map(([n, b]) => [n, { ...b, x: b.x - ox, y: b.y - oy }] as const));
  const drawn = new Map(all.map((o) => [o.name, { x: o.x - o.w * HALF, y: o.y - o.h * HALF, w: o.w, h: o.h }] as const));
  const onPlane = (routed: RouteResult): RoutedPlane => {
    const edges = listed.filter((e) => routed.paths.has(e.key)), unrouted = listed.filter((e) => !routed.paths.has(e.key));
    const paths = new Map<string, RoutePoint[]>();
    for (const e of edges) {
      const line = routed.paths.get(e.key)!.map(back);
      paths.set(e.key, dockEnd(dockEnd(line, true, boxes.get(e.a)!, drawn.get(e.a)!), false, boxes.get(e.b)!, drawn.get(e.b)!));
    }
    return { boxes, edges, unrouted, paths };
  };
  return { grid, edges: listed.map((e) => ({ key: e.key, src: e.a, tgt: e.b })), sideOf, width: x1 - x0 + 48, height: y1 - y0 + 48, onPlane };
}
