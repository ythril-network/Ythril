/**
 * What a selection does to the Data model tab's 3D scene (D-96, row C4), as the green-lit mockup does it: a selected type or line brings its
 * neighbourhood forward onto the focus plane the layout engine computes (`focusPlane`), the lines among the plane's boxes run as the engine's router
 * routes them (`routeFocusPlane`), the second ring and the rest go back, and lines and boxes outside the selection fade.
 *
 * ## What it answers
 *
 * `focusOf`: for a selection, where every box goes, the camera that faces it at the plane's zoom and the boxes it brings forward; the plane is
 * routed in steps off the page's thread (Q-1115). `routesOfPlane`: a step's routed lines as points in the volume (each end run on to its box's
 * centre line, so the drawing can cut it where the box is drawn). `drawRoute`: those points as the camera sees them, cut at the two drawn boxes.
 *
 * ## What it prevents
 *
 * A selection that draws its own plane: the scene and the specs read the one engine, so the plane drawn is the plane the engine's specs prove.
 * The phone view reads the same engine's one-sided plane (`columnPlane`) and the same router.
 */
import { focusPlane, rotateToScene, type FocusPlan, type PlaneBox, type RoutedPlane, type RoutePoint } from '../../../core/diagram-layout';
import { HALF, midpoint, type Vec3 } from './vec3';
import { BOX_W, LOOK } from './look-defaults';
import { kindId, kindOfId, type KindKey, type SceneModel, type SceneNode } from './er-scene-model';
import { kindWordKey } from '../../../core/graph-cloud/record-kinds';
import { recordKindOfBox } from './categories';
import { NOT_FLOWN, cloudOf, screenOf, shareInDepth, type Camera, type DrawnBox, type Viewport } from './scene-geometry';

/**
 * A selection: a type's box, a kind's box, or a line between two boxes. A kind box is a `record-kind` by its key, never a `type` by its id, so a
 * type named like a kind box's id (`kind:facts`) is a box of its own (bundle-431, design 10.6).
 */
export type Selection =
  | { readonly kind: 'type'; readonly id: string }
  | { readonly kind: 'record-kind'; readonly key: KindKey }
  | { readonly kind: 'pair'; readonly key: string; readonly a: string; readonly b: string };

/** A routed line: its two ends' boxes, the first point at `a`, and its points in the volume. */
export interface Route { readonly a: string; readonly b: string; readonly pts: readonly Vec3[] }

export interface Focus {
  readonly plan: FocusPlan;
  /** The camera that faces the selection at the plane's zoom, not panned or flown. */
  readonly camera: Camera;
  /** The selected boxes, and those with their neighbours. */
  readonly core: ReadonlySet<string>;
  readonly near: ReadonlySet<string>;
  /** Empty: the plane is routed in steps off the page's thread (`routeInSteps`), and each step becomes routes through `routesOfPlane` (Q-1115). */
  readonly routes: ReadonlyMap<string, Route>;
}

/** The depth axis of a point; a route has at least this many points. */
const Z = 2, MIN_ROUTE_POINTS = 2;

/** The pairs of the scene that are drawn as lines between two boxes (a type joined to itself is a ring, not a line). */
export const linePairs = (scene: SceneModel): (readonly [string, string])[] => scene.pairs.filter((p) => !p.self).map((p) => [p.a, p.b] as const);

/**
 * A box as a selection: a kind box by its key (`record-kind`), any other box as a type by its id (design 10.6). Shared by the 3D scene and the
 * phone view, so a pick on either selects the same thing; it prevents a second copy that reads a kind box as a type.
 */
export function selectionOfBox(node: SceneNode): Selection {
  return node.kind === 'kind' && node.kindKey ? { kind: 'record-kind', key: node.kindKey } : { kind: 'type', id: node.id };
}

/** The ids of the boxes a selection names: a type's or a kind's box, or a line's two ends. */
export function coreIdsOf(selection: Selection): readonly string[] {
  if (selection.kind === 'type') return [selection.id];
  if (selection.kind === 'record-kind') return [kindId(selection.key)];
  return [selection.a, selection.b];
}

/**
 * A selection as a reader names it: a type by its name, a kind by its word in the reader's language, a line by its two ends (a kind end by its
 * word). The one naming both side panels' headings use (bundle-431, Q-1058), so the two never name one selection differently.
 */
export function selectionName(selection: Selection, say: (key: string) => string): string {
  const nameOf = (id: string): string => {
    const k = kindOfId(id);
    return k ? say(kindWordKey(recordKindOfBox(k))) : id;
  };
  if (selection.kind === 'type') return selection.id;
  if (selection.kind === 'record-kind') return say(kindWordKey(recordKindOfBox(selection.key)));
  return `${nameOf(selection.a)} – ${nameOf(selection.b)}`;
}

/** Two selections are the same box (of the same kind), or the same line, or both none. */
export function sameSelection(a: Selection | null, b: Selection | null): boolean {
  if (!a || !b) return !a && !b;
  if (a.kind === 'type') return b.kind === 'type' && a.id === b.id;
  if (a.kind === 'record-kind') return b.kind === 'record-kind' && a.key === b.key;
  return b.kind === 'pair' && a.key === b.key;
}

/** The focus of a selection, from every box's home: its plane and camera, not yet routed (the caller routes `plan` in steps). */
export function focusOf(scene: SceneModel, home: ReadonlyMap<string, Vec3>, selection: Selection, view: Viewport): Focus {
  const cloud = cloudOf(scene), pairs = linePairs(scene), ids = coreIdsOf(selection);
  const plan = focusPlane({
    homes: home, heights: new Map(cloud.map((n) => [n.id, n.height])), pairs, view, cardWidth: BOX_W,
    selection: selection.kind === 'pair' ? { kind: 'pair', a: selection.a, b: selection.b } : { kind: 'type', name: ids[0]! },
    look: { depth: LOOK.depth, textFloor: LOOK.textFloor, perspective: LOOK.perspective },
  });
  const core = new Set(ids);
  return {
    plan, core, near: new Set([...core, ...plan.neighbours]), routes: new Map(),
    camera: { turn: plan.camera.turn, tilt: plan.camera.tilt, zoom: plan.zoom, px: 0, py: 0, ...NOT_FLOWN },
  };
}

const pairIndexes = new WeakMap<SceneModel['pairs'], ReadonlyMap<string, SceneModel['pairs'][number]>>();
/**
 * A scene's pair by its key, through a map built once per scene: a pick's routing hands over a step every few hundred ms, each step looks up every
 * join, and a search of the pairs per join cost 259 ms per pick on the 120-type model (the profile of review round 2). The map is kept by the
 * scene's own pair list, so a changed scene builds its own and no caller can forget to rebuild it.
 */
function pairLookup(scene: SceneModel): (key: string) => SceneModel['pairs'][number] | undefined {
  let index = pairIndexes.get(scene.pairs);
  if (!index) { index = new Map(scene.pairs.map((p) => [p.key, p] as const)); pairIndexes.set(scene.pairs, index); }
  return (key) => index.get(key);
}

/**
 * How many of `pairs` join two boxes of a plane: the lines its routing will hold. A plane that holds none has nothing to wait for (no hairline, no
 * status), and one that holds many is routed in steps whose early ones are small (the electron cap goes by this count).
 */
export function joinsOfPlane(plane: Pick<FocusPlan['plane'], 'selected' | 'boxes'>, pairs: readonly (readonly [string, string])[]): number {
  const names = new Set([...(plane.selected ? [plane.selected] : []), ...plane.boxes].map((b) => b.name));
  return pairs.filter(([a, b]) => names.has(a) && names.has(b)).length;
}

/**
 * Whether two plans give a routing the same job and turn its steps into the same routes: the same boxes (name, place, size), origin, depth and camera
 * angles. The zoom and the view's size are no part of it, so a refocus that changed only those leaves the routing running (a pick routes once).
 */
export function sameRoutingPlan(a: FocusPlan, b: FocusPlan): boolean {
  const p = a.plane, q = b.plane;
  const same = (x: PlaneBox | null | undefined, y: PlaneBox | null | undefined): boolean => (x == null || y == null ? x == y : x.name === y.name && x.x === y.x && x.y === y.y && x.w === y.w && x.h === y.h);
  return p.z === q.z && p.origin[0] === q.origin[0] && p.origin[1] === q.origin[1] && a.camera.turn === b.camera.turn && a.camera.tilt === b.camera.tilt
    && same(p.selected, q.selected) && p.boxes.length === q.boxes.length && p.boxes.every((x, i) => same(x, q.boxes[i]));
}

/** The joins of a plane as one string, in the order `linePairs` lists them: what a routing of the plane is asked to route. */
export function planeJoinsKey(plane: Pick<FocusPlan['plane'], 'selected' | 'boxes'>, pairs: readonly (readonly [string, string])[]): string {
  const names = new Set([...(plane.selected ? [plane.selected] : []), ...plane.boxes].map((b) => b.name));
  return pairs.filter(([a, b]) => names.has(a) && names.has(b)).map(([a, b]) => `${a}|${b}`).join('\n');
}

/** How far a point on the plane stands outside a plane box (0 on or inside it). */
const offBox = (p: RoutePoint, b: PlaneBox): number =>
  Math.hypot(Math.max(0, Math.abs(p.x - b.x) - b.w * HALF), Math.max(0, Math.abs(p.y - b.y) - b.h * HALF));

/**
 * Each line a routing step of `plan` routed, as points in the volume, its first point at the pair's `a`; each end run on to its box's centre line.
 * The one place a step becomes the scene's routes (Q-1115): every step the host hands over, and the last, which is the plane `routeFocusPlane` routes.
 */
export function routesOfPlane(scene: SceneModel, plan: FocusPlan, routed: RoutedPlane): Map<string, Route> {
  const { origin, z } = plan.plane, pairOf = pairLookup(scene);
  const boxes = new Map<string, PlaneBox>((plan.plane.selected ? [plan.plane.selected, ...plan.plane.boxes] : plan.plane.boxes).map((b) => [b.name, b]));
  const toScene = (x: number, y: number): Vec3 => rotateToScene([origin[0] + x, origin[1] + y, z], plan.camera.turn, plan.camera.tilt);
  // a port on a left or right face is met by a level piece: the end runs on to the box's centre column; a top or bottom port to its centre row
  const runOn = (end: RoutePoint, next: RoutePoint, box: PlaneBox): [number, number] => (end.y === next.y ? [box.x, end.y] : [end.x, box.y]);
  const out = new Map<string, Route>();
  for (const join of routed.edges) {
    const P = routed.paths.get(join.key), pair = pairOf(join.key);
    if (!P || P.length < MIN_ROUTE_POINTS ||!boxes.has(join.a) || !boxes.has(join.b) || !pair) continue;
    // which end a path starts at is read from where its first point stands, not assumed: the box whose face it is nearer
    const n = P.length, first = offBox(P[0]!, boxes.get(join.a)!) <= offBox(P[0]!, boxes.get(join.b)!) ? join.a : join.b, last = first === join.a ? join.b : join.a;
    const flat: [number, number][] = [runOn(P[0]!, P[1]!, boxes.get(first)!), ...P.slice(1, -1).map((p) => [p.x, p.y] as [number, number]), runOn(P[n - 1]!, P[n - 2]!, boxes.get(last)!)];
    const pts = flat.map(([x, y]) => toScene(x, y));
    out.set(join.key, pair.a === first ? { a: first, b: last, pts } : { a: last, b: first, pts: pts.reverse() });
  }
  return out;
}

/** A routed line as drawn: its points on the screen and in the volume, cut where it leaves its two drawn boxes; null when it never leaves them. */
export interface DrawnRoute { readonly screen: readonly [number, number][]; readonly pts: readonly Vec3[]; readonly z: readonly number[] }

/** The share of the way from `p` (inside the box's drawn rectangle) toward `q` where the segment leaves it: 0 when `p` is outside, null when `q` is inside too. */
function leaves(p: { x: number; y: number }, q: { x: number; y: number }, box: DrawnBox): number | null {
  const x0 = box.sx - box.w * HALF, x1 = box.sx + box.w * HALF, y0 = box.sy - box.h * HALF, y1 = box.sy + box.h * HALF;
  const inside = (x: number, y: number): boolean => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  if (!inside(p.x, p.y)) return 0;
  if (inside(q.x, q.y)) return null;
  const dx = q.x - p.x, dy = q.y - p.y;
  const tx = dx > 0 ? (x1 - p.x) / dx : dx < 0 ? (x0 - p.x) / dx : Infinity, ty = dy > 0 ? (y1 - p.y) / dy : dy < 0 ? (y0 - p.y) / dy : Infinity;
  return Math.min(tx, ty);
}

/**
 * Where a polyline leaves a box, walking from point `from` in steps of `dir`: the index of the last point inside and the share of the way to the
 * next point; null when every point is inside.
 */
function exitOf(S: readonly { x: number; y: number }[], from: number, dir: number, box: DrawnBox): { i: number; t: number } | null {
  for (let i = from; i + dir >= 0 && i + dir < S.length; i += dir) {
    const t = leaves(S[i]!, S[i + dir]!, box);
    if (t !== null) return { i, t };
  }
  return null;
}

export function drawRoute(route: Route, A: DrawnBox, B: DrawnBox, cam: Camera, view: Viewport): DrawnRoute | null {
  const P = route.pts, n = P.length, S = P.map((p) => screenOf(p, cam, view));
  const s = exitOf(S, 0, 1, A), e = exitOf(S, n - 1, -1, B);
  // the two cuts must leave a piece between them: the start's cut before the end's on the polyline
  if (!s || !e || s.i >= e.i || (e.i - s.i === 1 && s.t + e.t >= 1)) return null;
  const cut = (i: number, j: number, t: number): Vec3 => {
    const k = shareInDepth(t, S[i]!.z, S[j]!.z), a = P[i]!, b = P[j]!;
    return [0, 1, Z].map((c) => a[c]! + (b[c]! - a[c]!) * k) as Vec3;
  };
  const pts = [cut(s.i, s.i + 1, s.t), ...P.slice(s.i + 1, e.i), cut(e.i, e.i - 1, e.t)];
  const D = pts.map((p) => screenOf(p, cam, view));
  return { pts, screen: D.map((d) => [d.x, d.y] as [number, number]), z: D.map((d) => d.z) };
}

/**
 * The index of a polyline's longest piece (the first of equals): where a routed line's count stands, in the 3D scene and the phone view alike.
 * It prevents the two drawings putting one line's count on different pieces.
 */
export function longestPieceOf(points: readonly (readonly [number, number])[]): number {
  let best = -1, at = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const d = Math.hypot(points[i + 1]![0] - points[i]![0], points[i + 1]![1] - points[i]![1]);
    if (d > best) { best = d; at = i; }
  }
  return at;
}

/** Where a routed line's count stands: the middle of its longest drawn piece, on the screen and in the volume. */
export function routeMiddle(r: DrawnRoute): { x: number; y: number; p: Vec3; z: number } {
  const at = longestPieceOf(r.screen);
  const p = midpoint(r.pts[at]!, r.pts[at + 1]!);
  return { x:(r.screen[at]![0] + r.screen[at + 1]![0]) * HALF, y: (r.screen[at]![1] + r.screen[at + 1]![1]) * HALF, p, z: (r.z[at]! + r.z[at + 1]!) * HALF };
}
