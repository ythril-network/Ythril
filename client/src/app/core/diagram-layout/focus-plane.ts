/**
 * Where every box goes while a type or a pair is selected: the focus plane of the Data model tab. A port of the green-lit mockup's `focusPlan`
 * (D-96, Q-1047), drawn by the desktop focus. The phone view stands its boxes on the one-sided plane instead (`columnPlane`, Q-1060) and shares
 * only the router with it.
 *
 * ## What it answers
 *
 * Seen from the camera that puts the selection on the view axis (x right, y down, z toward the viewer): the selected type stays where it is; its
 * neighbours stand on the plane "neighbours forward" in front of it, split left and right of it by where they were, each side filled in
 * columns (the inner column an odd count when it can be, so its middle box is level with the selection), every column mirrored above and
 * below. A selected pair stands on the plane itself, its two boxes side by side and centred. The zoom is the largest at which the plane, as
 * drawn in perspective, leaves the margin free on every side of the view. The second ring (joined to a neighbour, not to the selection) goes
 * back by "second ring back", half of "others back" unless set; every other box goes back by "others back", each ring behind the one in front.
 *
 * ## What it prevents
 *
 * A focus that depends on the page: the geometry is a pure function of the homes, the pairs, the card sizes, the view size and the look, so
 * the desktop view draws the plane a spec proves.
 */
import { AXIS_X, AXIS_Y, AXIS_Z, DEFAULT_CARD_WIDTH, rotateToScene, rotateToView, type Vec3 } from './placement-3d';

/** The look settings the focus reads, with the owner's tuned defaults. */
export interface FocusLook {
  /** How far the neighbours' plane stands in front of the selected box, px. */
  readonly focusForward: number;
  /** How far every box outside the second ring goes back, px. */
  readonly focusPush: number;
  /** How far the second ring goes back, px; half of `focusPush` when not given. */
  readonly focusSecond?: number;
  /** The spacing between neighbours on the plane, px. */
  readonly focusGap: number;
  /** The free margin around the drawn plane, per cent of the view's width and height. */
  readonly focusMargin: number;
  /** The depth of a box, px. */
  readonly depth: number;
  /** The smallest text size drawn, px: cards are drawn larger when the zoom would put their text under it. */
  readonly textFloor: number;
  /** The perspective strength: the camera stands 2400 px / perspective from the scene's middle. */
  readonly perspective: number;
}

export const DEFAULT_FOCUS_LOOK: FocusLook = { focusForward: 30, focusPush: 360, focusGap: 60, focusMargin: 8, depth: 24, textFloor: 7, perspective: 1.05 };

export type FocusSelection = { readonly kind: 'type'; readonly name: string } | { readonly kind: 'pair'; readonly a: string; readonly b: string };

export interface FocusInput {
  /** Each type's place with nothing selected (from {@link placeTypes3d}). */
  readonly homes: ReadonlyMap<string, Vec3>;
  /** Each type's card height, px. */
  readonly heights: ReadonlyMap<string, number>;
  /** The type pairs that are drawn as lines; a type joined to itself is ignored. */
  readonly pairs: readonly (readonly [string, string])[];
  readonly selection: FocusSelection;
  /** The size of the view the scene is drawn in, px. */
  readonly view: { readonly width: number; readonly height: number };
  readonly look?: Partial<FocusLook>;
  readonly cardWidth?: number;
}

/** A box on the plane: its centre relative to the selection's centre, and its size as seen from the camera, px. */
export interface PlaneBox { readonly name: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number }

export interface FocusPlan {
  /** The camera that puts the selection on the view axis, degrees. */
  readonly camera: { readonly turn: number; readonly tilt: number };
  /** The camera's distance from the scene's middle, px (the perspective of a view depth z is distance / (distance - z)). */
  readonly distance: number;
  readonly zoom: number;
  /** Where every box goes, in scene coordinates. */
  readonly positions: ReadonlyMap<string, Vec3>;
  readonly neighbours: readonly string[];
  readonly secondRing: readonly string[];
  readonly plane: {
    /** The selection's centre in view coordinates; the plane boxes are relative to its x and y. */
    readonly origin: Vec3;
    /** The plane's depth in view coordinates. */
    readonly z: number;
    /** The scale a box on the plane is drawn at, and the selected box (a single type) at its own depth. */
    readonly scale: number;
    readonly selectedScale: number;
    /** The selected type as stood on the plane (its front face as seen); null for a pair, whose boxes are among `boxes`. */
    readonly selected: PlaneBox | null;
    readonly boxes: readonly PlaneBox[];
  };
}

const MIN_FONT = 11.5, NEAR = 300, RING_GAP = 80, RAD = Math.PI / 180;
/** Half a length: a box's centre is half its width from its edge, and a gap is shared by the two boxes either side of it. */
const HALF = 0.5;
/** A column with an even count has no middle box level with the selection, so the inner column gives one up. */
const EVEN_MODULUS = 2;
/** The least and the most columns a side of the plane is split into; a layout with more columns takes over only when it gains `COLUMN_GAIN` of zoom. */
const MIN_COLUMNS = 2, MAX_COLUMNS = 5, COLUMN_GAIN = 0.02;
/** The zoom the plane is drawn at lies between these (the mockup's zoom limits); the fit is a bisection of `BISECT_STEPS` halvings. */
const ZOOM_MIN = 0.05, ZOOM_MAX = 2.5, BISECT_STEPS = 18;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** The neighbours of every type, by the pairs (a type joined to itself is not its own neighbour). */
function neighbourMap(pairs: FocusInput['pairs']): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (a: string, b: string) => { let s = out.get(a); if (!s) out.set(a, (s = new Set())); s.add(b); };
  for (const [a, b] of pairs) if (a !== b) { add(a, b); add(b, a); }
  return out;
}

/** The camera that puts a point on the view axis, nearest the viewer on it: turn until its x is 0, then tilt until its y is 0. */
export function cameraFacing(p: Vec3): { turn: number; tilt: number } {
  const turn = Math.atan2(-p[0], p[2]) / RAD;
  const z1 = -p[0] * Math.sin(turn * RAD) + p[2] * Math.cos(turn * RAD);
  return { turn, tilt: Math.atan2(-p[1], z1) / RAD };
}

interface Entry { name: string; h: number; x: number; y: number }

/** The focus plane of a selection. Pure: the same input gives the same plan. Throws when the selection names a type that has no home. */
export function focusPlane(input: FocusInput): FocusPlan {
  const L = { ...DEFAULT_FOCUS_LOOK, ...input.look };
  const push = L.focusPush, second = L.focusSecond ?? push / 2;
  const BOX_W = input.cardWidth ?? DEFAULT_CARD_WIDTH, VW = input.view.width, VH = input.view.height;
  const D = L.perspective < 0.03 ? 1e6 : 2400 / L.perspective;
  const persp = (z: number) => D / (D - Math.min(z, 0.92 * D));
  const compOf = (zoom: number, s: number) => clamp((L.textFloor * 1.04) / MIN_FONT / (zoom * s), 1, 1.8);
  const home = (n: string): Vec3 => { const p = input.homes.get(n); if (!p) throw new Error(`focusPlane: no home for ${n}`); return p; };
  const heightOf = (n: string): number => { const h = input.heights.get(n); if (h === undefined) throw new Error(`focusPlane: no card height for ${n}`); return h; };
  const nbOf = neighbourMap(input.pairs);
  const sel = input.selection, isPair = sel.kind === 'pair';
  if (sel.kind === 'pair' && sel.a === sel.b) throw new Error(`focusPlane: a pair selection names two different types, not ${sel.a} twice`);
  const core = sel.kind === 'pair' ? [sel.a, sel.b] : [sel.name];
  const name = core[0];
  const selPoint: Vec3 = sel.kind === 'pair' ? [0, 1, 2].map((k) => (home(sel.a)[k] + home(sel.b)[k]) / 2) as Vec3 : home(sel.name);
  const cam = cameraFacing(selPoint);
  const view = (n: string) => rotateToView(home(n), cam.turn, cam.tilt);
  const vs = rotateToView(selPoint, cam.turn, cam.tilt);
  const zp = Math.min(vs[2] + L.focusForward, D - 2 * NEAR), sp = persp(zp), ss = persp(vs[2]);
  const selH = isPair ? 0 : heightOf(name);

  const nbNames = new Set(core.flatMap((c) => [...(nbOf.get(c) ?? [])]));
  for (const c of core) nbNames.delete(c);
  const nbs: Entry[] = [...nbNames].map((n) => { const v = view(n); return { name: n, h: heightOf(n), x: v[0] - vs[0], y: v[1] - vs[1] }; });
  const pairBoxes: Entry[] = isPair ? core.map((n) => ({ name: n, h: heightOf(n), x: view(n)[0], y: 0 })).sort((p, q) => p.x - q.x) : [];
  nbs.sort((a, b) => a.x - b.x || a.y - b.y || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const half = Math.floor(nbs.length / 2), sides = [nbs.slice(0, half), nbs.slice(half)];

  // split a side into c columns: nearest the selected box first, the inner column an odd count when it can be
  const colsOf = (list: Entry[], c: number): Entry[][] => {
    const m = list.length;
    if (!m) return [];
    let inner = Math.ceil(m / c);
    if (c > 1 && inner % EVEN_MODULUS === 0 && inner > 1) inner--;
    inner = Math.min(inner, m);
    const others = c - 1, out: Entry[][] = [];
    const byX = list.slice().sort((a, b) => Math.abs(a.x) - Math.abs(b.x) || a.y - b.y);
    let at = 0;
    out.push(byX.slice(at, (at += inner)));
    for (let i = 0; i < others && at < m; i++) { const take = Math.ceil((m - at) / (others - i)); out.push(byX.slice(at, (at += take))); }
    return out.map((col) => col.sort((a, b) => a.y - b.y));
  };
  interface Placed { e: Entry; x: number; y: number }
  // The split of a side into columns depends on the column count alone, never on the zoom: it is made once per count, not once per zoom the
  // bisection tries (D4-3: each layout is built about 20 times, and a pick waited on every sort).
  interface Column { side: number; index: number; list: Entry[]; tallest: number }
  const splits = new Map<number, Column[]>();
  const columnsOf = (c: number): Column[] => {
    let out = splits.get(c);
    if (!out) {
      out = sides.flatMap((side, si) => colsOf(side, c).map((list, index) => ({ side: si, index, list, tallest: Math.max(...list.map((e) => e.h)) })));
      splits.set(c, out);
    }
    return out;
  };
  const hd = L.depth / 2;
  const build = (c: number, zoom: number) => {
    const cs = compOf(zoom, ss), cn = compOf(zoom, sp), BW = BOX_W * cn, g = L.focusGap, pad = (L.depth * 600) / Math.max(D - zp, 200);
    const pg = Math.max(g + pad, 100); // a pair: the gap between its two boxes, room for the line and its count
    const innerX = isPair ? BW + pg / 2 + BW / 2 + g + pad : (BOX_W / 2) * cn + ((BOX_W / 2) * cs * ss) / sp + g + pad;
    const out: Placed[] = [];
    pairBoxes.forEach((e, i) => out.push({ e, x: (i ? 1 : -1) * (BW * HALF + pg * HALF), y: 0 }));
    for (const { side, index, list, tallest } of columnsOf(c)) {
      const x = index === 0 ? innerX : innerX + index * (BW + g + pad), pitch = tallest * cn + g + pad;
      list.forEach((e, i) => out.push({ e, x: side === 0 ? -x : x, y: (i - (list.length - 1) * HALF) * pitch }));
    }
    // The zoom at which this layout fits: the 8 corners of the selected box and of every plane box, in perspective, against the view less the margin.
    // A box's corners lie at two depths, front and back, and every plane box shares them: their perspective scales are taken once per layout, and
    // a box is its two x and two y extents scaled by them (the same 8 corners as before, without an array or a perspective per corner).
    let ex = 0, ey0 = 0, ey1 = 0;
    const corners = (cx: number, cy: number, hw: number, hh: number, k: number, near: number, far: number) => {
      const xl = Math.abs(cx - hw * k), xr = Math.abs(cx + hw * k), yl = cy - hh * k, yh = cy + hh * k;
      ex = Math.max(ex, xl * near, xr * near, xl * far, xr * far);
      ey0 = Math.min(ey0, yl * near, yh * near, yl * far, yh * far);
      ey1 = Math.max(ey1, yl * near, yh * near, yl * far, yh * far);
    };
    if (!isPair) corners(vs[AXIS_X], vs[AXIS_Y], BOX_W * HALF, selH * HALF, cs, persp(vs[AXIS_Z] - hd * cs), persp(vs[AXIS_Z] + hd * cs));
    const near = persp(zp - hd * cn), far = persp(zp + hd * cn);
    for (const o of out) corners(vs[0] + o.x, vs[1] + o.y, BOX_W * HALF, o.e.h * HALF, cn, near, far);
    const mx = (L.focusMargin / 100) * VW, my = (L.focusMargin / 100) * VH;
    const zf = Math.min((VW / 2 - mx - 1) / ex, ey0 < 0 ? (VH / 2 - my - 1) / -ey0 : Infinity, ey1 > 0 ? (VH / 2 - my - 1) / ey1 : Infinity);
    return { out, zoom: zf, cn, cs };
  };
  // the largest zoom at which the layout made for that zoom still fits: bisection between 0.05 and 2.5
  const solve = (c: number) => {
    const top = build(c, ZOOM_MAX);
    if (top.zoom >= ZOOM_MAX) return { ...top, zoom: ZOOM_MAX };
    let lo = ZOOM_MIN, hi = ZOOM_MAX;
    for (let it = 0; it < BISECT_STEPS; it++) { const mid = (lo + hi) * HALF; if (build(c, mid).zoom >= mid) lo = mid; else hi = mid; }
    return { ...build(c, lo), zoom: lo };
  };
  let best = solve(1);
  for (let c = MIN_COLUMNS; c <= MAX_COLUMNS; c++) { const r = solve(c); if (r.zoom > best.zoom + COLUMN_GAIN) best = r; }

  const positions = new Map<string, Vec3>();
  for (const { e, x, y } of best.out) positions.set(e.name, rotateToScene([vs[0] + x, vs[1] + y, zp], cam.turn, cam.tilt));
  // the rest go back along the view axis: the second ring by "second ring back", every other box by "others back", each ring at least
  // RING_GAP behind the one in front of it
  const nbSet = new Set(nbs.map((e) => e.name)), ring = new Set<string>();
  for (const n of nbSet) for (const m of nbOf.get(n) ?? []) if (!core.includes(m) && !nbSet.has(m)) ring.add(m);
  const zFront = zp - RING_GAP, z2 = new Map<string, number>();
  let zMin2 = Infinity;
  for (const n of [...ring].sort()) { const z = Math.min(view(n)[AXIS_Z] - second, zFront); z2.set(n, z); zMin2 = Math.min(zMin2, z); }
  for (const n of input.homes.keys()) {
    if (positions.has(n)) continue;
    if (n === name && !isPair) { positions.set(n, [...home(n)] as Vec3); continue; }
    const v = view(n), z = z2.get(n) ?? Math.min(v[2] - push, zFront, zMin2 - RING_GAP);
    positions.set(n, rotateToScene([v[0], v[1], z], cam.turn, cam.tilt));
  }
  // the plane as the routes see it: each box's front face is nearer than the plane, so as seen from the camera it is larger and farther out
  const kSel = persp(vs[2] + (L.depth / 2) * best.cs) / sp, kNb = persp(zp + (L.depth / 2) * best.cn) / sp;
  const zoom = nbs.length || isPair ? clamp(best.zoom, 0.05, 2.5) : 1;
  return {
    camera: cam,
    distance: D,
    zoom,
    positions,
    neighbours: nbs.map((e) => e.name),
    secondRing: [...ring].sort(),
    plane: {
      origin: vs,
      z: zp,
      scale: best.cn,
      selectedScale: best.cs,
      selected: isPair ? null : { name, x: 0, y: 0, w: BOX_W * best.cs * kSel, h: selH * best.cs * kSel },
      boxes: best.out.map((o) => ({ name: o.e.name, x: o.x * kNb, y: o.y * kNb, w: BOX_W * best.cn * kNb, h: o.e.h * best.cn * kNb })),
    },
  };
}
