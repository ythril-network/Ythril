/**
 * The screen pick (Q-1118, D4 as amended by V4 and the mockup rounds 3-5 and the green-light): which one item the pointer is on, read from what
 * is drawn on the screen, with no GPU and no read-back of pixels. It is shared by the Data model scene (data-model/scene-gl/pick.ts) and the
 * Graph tab's line pick (graph-cloud/pick.ts `pickLine`).
 *
 * `pickScreen` is given every drawn quad of every box (front face, side faces, corner pieces and self-join ring: each a quad the box owns, as a
 * triangle strip of four corners with screen x, y and view depth) and every drawn line segment (screen ends with view depth, rest width in CSS
 * px, selected or not), and answers in the caller's out-buffer:
 * - the item nearest the viewer that draws at the pointer: a box wherever one of its quads covers the pointer, down to opacity
 *   {@link BOX_PICK_OPACITY}; a line wherever its drawn band covers it (half its width plus {@link LINE_EDGE_PX} of edge smoothing, a selected
 *   line {@link SELECTED_LINE_PAD_PX} wider, as the painter draws it: the piece's ribbon, {@link LINE_CAP_PX} past each end and not as far as the
 *   line shader discards it at its edge, so a pixel the picture shows no line on never names one);
 * - within {@link PICK_DEPTH_EPS} view px of the nearest depth the shorter cursor distance wins (a box under the pointer counts 0), then the
 *   lower id; of two boxes the nearer wins and, at one depth, the one drawn later (the higher index), which the painter shows on top;
 * - only where nothing is drawn at the pointer, the line within {@link LINE_REACH_PX} that is itself on top at its own nearest point, by the
 *   same order;
 * - when a line wins, the lines tied with it within the depth epsilon, winner first, in `out.ties` (one entry per owner).
 *
 * A frame whose segments carry a `layer` is picked as it is drawn (Q-1118 drive V2): the painter draws the faces, then the lines over them, a
 * line hidden only by a face that writes depth (`quads.solid`), by the GPU's LEQUAL test: a line behind such a face by more than the depth buffer's
 * resolution; of the lines it draws the later layer and the later segment last, and a segment the line shader discards (`alpha`) is not drawn. The
 * boxes' colour is drawn in the frame's order with no depth test. So the pick answers the line drawn last at the pointer, else the box whose quad
 * is drawn last there, else the line in reach that is nearest the pointer and not hidden, the one drawn last of those as near; the tied lines come
 * back drawn-last first.
 *
 * What it prevents (the defects the owner saw in the mockup rounds):
 * - a line behind a box taking the pick from the box: a box counts by every quad it draws, not by its front rectangle alone (round 5);
 * - a line taking the pick beyond what is drawn: the band is the drawn width, and the 10 px reach applies only where nothing is drawn, and only
 *   to a line not hidden at its own nearest point (rounds 4-5);
 * - a box drawn but not pickable between opacity 0.004 and 0.005 (round 5);
 * - a selected line picked at its rest width though drawn 1 px wider (green-light): the widening lives here, so no caller can drop it;
 * - a pointer move that allocates: a call reads the caller's buffers and writes the caller's out-buffer, and makes no array.
 */
import { DEPTH_AT, QUAD_FLOATS, SEGMENT_END_B, SEGMENT_FLOATS, XYZ_FLOATS } from './frame-sizes';

export const PICK_NONE = 0;
export const PICK_BOX = 1;
export const PICK_LINE = 2;
/** A box is drawn, and pickable, down to this opacity (main's INVISIBLE_OPACITY). */
export const BOX_PICK_OPACITY = 0.005;
/** Two items within this many view px of depth tie, and the cursor distance decides. */
export const PICK_DEPTH_EPS = 0.5;
/**
 * Depths this close are one depth: the same plane read through different barycentric sums, and the depth buffer's own resolution. Two boxes this
 * close are one depth and the box drawn later wins; a line this far behind a face that writes depth is hidden by it (LEQUAL draws a line at the
 * face's own depth), where PICK_DEPTH_EPS applies only to a frame picked by depth alone.
 */
const BOX_DEPTH_TIE = 1e-3;
/** The line shader discards a fragment drawn under this alpha; float32, as the shader reads it. */
export const LINE_ALPHA_FLOOR = Math.fround(0.003);
/** Where nothing is drawn at the pointer, a line within this many CSS px of it is picked (if it is on top at its own nearest point). */
export const LINE_REACH_PX = 10;
/** A line's band reaches half its drawn width plus this edge smoothing. */
export const LINE_EDGE_PX = 0.5;
/** The painter's ribbon of a line piece reaches this many CSS px past each end along the piece (LINE_VERTEX in scene-gl/painter-shaders.ts). */
export const LINE_CAP_PX = 0.5;
/** A piece shorter than this (screen px) has no direction: the shader runs it along x. */
export const NO_LENGTH = 1e-4;
/** A selected line is drawn, and picked, this many CSS px wider than its rest width. */
export const SELECTED_LINE_PAD_PX = 1;
/** A line is never drawn thinner than this; a thinner one is drawn at it with less coverage. */
export const MIN_DRAWN_LINE_PX = 1;

/** Opacities arrive as float32: 0.005 stored is just under 0.005, and is still drawn. */
const OPACITY_FLOOR = Math.fround(BOX_PICK_OPACITY);
/** Corners per quad, numbers per corner (screen x, screen y, view depth), numbers per segment (two ends of three). */
const CORNER = XYZ_FLOATS, QUAD = QUAD_FLOATS, SEGMENT = SEGMENT_FLOATS;
/** The depth of a corner, and of a segment's first end and its second end (which starts after the first). */
const CORNER_DEPTH = DEPTH_AT, SEGMENT_DEPTH_A = DEPTH_AT, SEGMENT_DEPTH_B = SEGMENT_END_B + DEPTH_AT;
/** The corners of a quad by their local place (x, y) in 0 and 1: the strip is the triangles (00, 10, 01) and (01, 10, 11). */
const CORNER_00 = 0, CORNER_10 = 1, CORNER_01 = 2, CORNER_11 = 3;
/** A triangle thinner than this area (screen px squared) has no barycentric place for a point: it covers nothing. */
const TRIANGLE_AREA_FLOOR = 1e-12;
const HALF = 0.5;
/** A point this close outside a triangle's edge is on it: the two triangles of a strip share an edge, and a pointer on it is in the quad. */
const EDGE_TOLERANCE = -1e-9;

/**
 * The drawn box quads of a frame. `corners` holds 12 numbers per quad: x, y, depth for the corners at local (0,0), (1,0), (0,1), (1,1), drawn
 * as the triangle strip (0,1,2), (2,1,3). `owner` is the box's id. `shape`, when given, holds 3 numbers per quad: the quad's width and height
 * in its own units and the corner radius in those units; a quad with a radius above 0 is not drawn outside its rounded rectangle.
 */
export interface PickQuads {
  count: number;
  owner: Int32Array;
  corners: Float32Array;
  opacity: Float32Array;
  shape?: Float32Array;
  /** 1 for a quad that writes depth, so a line behind it is hidden; 0 for a face drawn under the lines. Absent: every quad hides what is behind it. */
  solid?: Uint8Array;
}

/** The drawn line segments of a frame: `ends` holds ax, ay, adepth, bx, by, bdepth per segment; `width` the rest width in CSS px. */
export interface PickSegments {
  count: number;
  owner: Int32Array;
  ends: Float32Array;
  width: Float32Array;
  selected: Uint8Array;
  /**
   * The layer each segment is drawn in, the segments of a layer in the frame's order, the layers in order: the frame is drawn as it is listed.
   * Given, the pick answers the line drawn last where lines overlap and the line over a face that writes no depth; absent, the nearest by depth.
   */
  layer?: Uint8Array;
  /**
   * What each segment is drawn with, where the caller knows it (the looks widen a hovered, a lit and a selected line and fade a line): `alpha` the
   * drawn alpha, opacity times min(drawn width, 1), under which the line shader discards the line, and `band` the drawn width in CSS px, casing
   * included. Absent: every segment is drawn, at its rest width (one px wider when `selected`).
   */
  alpha?: Float32Array;
  band?: Float32Array;
}

/** The caller's out-buffer: what was picked, and the owners of the lines tied with a line pick, winner first. */
export interface PickOut {
  kind: number;
  id: number;
  ties: Int32Array;
  tieCount: number;
  /** Each tie's cursor distance, kept for the tie order. */
  readonly tieDistance: Float64Array;
}

/** An out-buffer that holds up to `maxTies` tied lines (at least one: the winner). */
export function createPickOut(maxTies: number): PickOut {
  const n = Math.max(1, Math.floor(maxTies));
  return { kind: PICK_NONE, id: -1, ties: new Int32Array(n), tieCount: 0, tieDistance: new Float64Array(n) };
}

/** The parameter t in [0, 1] of the point of segment a-b nearest (x, y); 0 for a segment of no length. */
export function nearestOnSegment(ax: number, ay: number, bx: number, by: number, x: number, y: number): number {
  const dx = bx - ax, dy = by - ay, length2 = dx * dx + dy * dy;
  const t = length2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / length2 : 0;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

// What the last measure found beyond its answer: module scratch, so a call returns several numbers without making an object.
let lastDistance = 0, lastX = 0, lastY = 0;

/** The depth at which triangle i0 i1 i2 of the quad at `o` covers (x, y), or NaN; leaves the local corner position in lastX, lastY. */
function triangleDepth(c: Float32Array, o: number, i0: number, i1: number, i2: number, x: number, y: number): number {
  const a = o + i0 * CORNER, b = o + i1 * CORNER, k = o + i2 * CORNER;
  const ax = c[a], ay = c[a + 1], bx = c[b], by = c[b + 1], cx = c[k], cy = c[k + 1];
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (!(Math.abs(area) > TRIANGLE_AREA_FLOOR)) return Number.NaN;
  const l0 = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area;
  const l1 = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area;
  const l2 = 1 - l0 - l1;
  if (!(l0 >= EDGE_TOLERANCE && l1 >= EDGE_TOLERANCE && l2 >= EDGE_TOLERANCE)) return Number.NaN;
  // corner k sits at local (k & 1, k >> 1)
  lastX = l0 * (i0 & 1) + l1 * (i1 & 1) + l2 * (i2 & 1);
  lastY = l0 * (i0 >> 1) + l1 * (i1 >> 1) + l2 * (i2 >> 1);
  return l0 * c[a + CORNER_DEPTH] + l1 * c[b + CORNER_DEPTH] + l2 * c[k + CORNER_DEPTH];
}

/** Signed distance from local (px, py) to a rounded rectangle of half extents hx, hy and radius r centred on the origin. */
function roundedDistance(px: number, py: number, hx: number, hy: number, r: number): number {
  const qx = Math.abs(px) - hx + r, qy = Math.abs(py) - hy + r;
  const ox = qx > 0 ? qx : 0, oy = qy > 0 ? qy : 0;
  return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - r;
}

/** The depth at which quad i draws at (x, y), or NaN where it draws nothing (outside, below the opacity floor, or outside its rounded shape). */
function quadDepth(q: PickQuads, i: number, x: number, y: number): number {
  if (!(q.opacity[i] >= OPACITY_FLOOR)) return Number.NaN;
  const c = q.corners, o = i * QUAD;
  const x0 = c[o], x1 = c[o + 3], x2 = c[o + 6], x3 = c[o + 9];
  if (x < x0 && x < x1 && x < x2 && x < x3) return Number.NaN;
  if (x > x0 && x > x1 && x > x2 && x > x3) return Number.NaN;
  const y0 = c[o + 1], y1 = c[o + 4], y2 = c[o + 7], y3 = c[o + 10];
  if (y < y0 && y < y1 && y < y2 && y < y3) return Number.NaN;
  if (y > y0 && y > y1 && y > y2 && y > y3) return Number.NaN;
  let depth = triangleDepth(c, o, CORNER_00, CORNER_10, CORNER_01, x, y);
  if (depth !== depth) depth = triangleDepth(c, o, CORNER_01, CORNER_10, CORNER_11, x, y);
  if (depth !== depth) return Number.NaN;
  const shape = q.shape;
  if (shape) {
    const s = i * 3, sx = shape[s], sy = shape[s + 1], r = shape[s + 2];
    if (r > 0 && roundedDistance(lastX * sx - sx * HALF, lastY * sy - sy * HALF, sx * HALF, sy * HALF, r) > 0) return Number.NaN;
  }
  return depth;
}

/**
 * Half the band segment i is drawn with, CSS px: half its drawn width (1 px wider when selected) plus the edge smoothing, less the edge the line
 * shader discards: it discards a fragment under {@link LINE_ALPHA_FLOOR} of alpha, and the coverage of a fragment falls to 0 at the band's edge,
 * so the outer sliver of the band, as wide as the floor is of the segment's alpha, is not drawn (a pixel there was named a line the picture lacks).
 */
function halfBand(s: PickSegments, i: number): number {
  const w = s.band ? s.band[i] : s.width[i] + (s.selected[i] ? SELECTED_LINE_PAD_PX : 0);
  const edge = (w > MIN_DRAWN_LINE_PX ? w : MIN_DRAWN_LINE_PX) * HALF + LINE_EDGE_PX;
  return s.alpha ? edge - LINE_ALPHA_FLOOR / s.alpha[i] : edge;
}

/**
 * The depth of segment i at its point nearest (x, y) when that point is within `reach` (or, with reach < 0, where the painter draws it: the piece's
 * ribbon, the band wide and {@link LINE_CAP_PX} past each end along the piece, no round cap), else NaN.
 * Leaves the distance in lastDistance and the nearest point in lastX, lastY.
 */
function segmentDepth(s: PickSegments, i: number, x: number, y: number, reach: number): number {
  if (s.alpha && !(s.alpha[i] >= LINE_ALPHA_FLOOR)) return Number.NaN;
  const e = s.ends, o = i * SEGMENT;
  const r = reach < 0 ? halfBand(s, i) : reach;
  // the box holds every point the ribbon draws: its square end reaches LINE_CAP_PX past the piece's end, and at a corner of that end the point lies past the end on both axes (R5-F1)
  const pad = reach < 0 ? r + LINE_CAP_PX : r;
  const ax = e[o], bx = e[o + 3];
  if (ax < bx ? !(x >= ax - pad && x <= bx + pad) : !(x >= bx - pad && x <= ax + pad)) return Number.NaN;
  const ay = e[o + 1], by = e[o + 4];
  if (ay < by ? !(y >= ay - pad && y <= by + pad) : !(y >= by - pad && y <= ay + pad)) return Number.NaN;
  const t = nearestOnSegment(ax, ay, bx, by, x, y);
  const px = ax + t * (bx - ax), py = ay + t * (by - ay), dx = px - x, dy = py - y;
  const distance = Math.sqrt(dx * dx + dy * dy);
  // the band is the piece's ribbon, whose edge draws nothing (its coverage is 0 there); the reach is round and includes its own edge
  if (reach < 0 ? !inRibbon(ax, ay, bx, by, x, y, r) : !(distance <= r)) return Number.NaN;
  lastDistance = distance; lastX = px; lastY = py;
  return e[o + SEGMENT_DEPTH_A] + t * (e[o + SEGMENT_DEPTH_B] - e[o + SEGMENT_DEPTH_A]);
}

/**
 * Whether (x, y) is on the ribbon the painter draws for piece a-b: less than `half` from its centre line and no further past either end along it
 * than {@link LINE_CAP_PX} (a square end, where the nearest-point distance makes a round one: it reached further than the picture at the end of a
 * piece and at the outer corner of a bend, and not as far into the square's corners). A piece of no length runs along x.
 */
function inRibbon(ax: number, ay: number, bx: number, by: number, x: number, y: number, half: number): boolean {
  const dx = bx - ax, dy = by - ay, length = Math.sqrt(dx * dx + dy * dy);
  const ux = length > NO_LENGTH ? dx / length : 1, uy = length > NO_LENGTH ? dy / length : 0;
  const along = (x - ax) * ux + (y - ay) * uy, across = Math.abs((y - ay) * ux - (x - ax) * uy);
  return along >= -LINE_CAP_PX && along <= length + LINE_CAP_PX && across < half;
}

/** The depth of the nearest quad drawn at (x, y), or Infinity; with `solidOnly`, of the nearest that writes depth (a face drawn under the lines hides nothing). */
function quadsTop(q: PickQuads, x: number, y: number, solidOnly: boolean): number {
  let top = Infinity;
  for (let i = 0; i < q.count; i++) {
    if (solidOnly && q.solid !== undefined && q.solid[i] === 0) continue;
    const d = quadDepth(q, i, x, y);
    if (d < top) top = d;
  }
  return top;
}

/** The depth of the nearest item drawn at (x, y), or Infinity where nothing is drawn (a frame picked by depth alone). */
function topDepth(q: PickQuads, s: PickSegments, x: number, y: number): number {
  let top = quadsTop(q, x, y, false);
  for (let i = 0; i < s.count; i++) { const d = segmentDepth(s, i, x, y, -1); if (d < top) top = d; }
  return top;
}

/** Keep `owner` at cursor distance `d` in the tie list, ordered by distance then id, one entry per owner, as many as the buffer holds. */
function addTie(out: PickOut, owner: number, d: number): void {
  const ties = out.ties, dist = out.tieDistance, max = ties.length;
  let n = out.tieCount;
  for (let j = 0; j < n; j++) {
    if (ties[j] !== owner) continue;
    if (!(d < dist[j])) return;
    for (let k = j; k < n - 1; k++) { ties[k] = ties[k + 1]; dist[k] = dist[k + 1]; }
    n--;
    break;
  }
  let p = 0;
  while (p < n && (dist[p] < d || (dist[p] === d && ties[p] < owner))) p++;
  if (p >= max) { out.tieCount = n; return; }
  for (let k = (n < max ? n : max - 1); k > p; k--) { ties[k] = ties[k - 1]; dist[k] = dist[k - 1]; }
  ties[p] = owner; dist[p] = d;
  out.tieCount = n < max ? n + 1 : max;
}

/** Whether a candidate of `kind`, `id` at cursor distance `d` comes before the out-buffer's current pick (a box before a line on a full tie). */
function before(out: PickOut, bestDistance: number, kind: number, id: number, d: number): boolean {
  if (out.kind === PICK_NONE) return true;
  if (d !== bestDistance) return d < bestDistance;
  if (id !== out.id) return id < out.id;
  return kind < out.kind;
}

/** The one item at (x, y), CSS px from the top left, by the rules in the module docblock; written into `out` and `out` answered. */
export function pickScreen(quads: PickQuads, segments: PickSegments, x: number, y: number, out: PickOut): PickOut {
  const eps = PICK_DEPTH_EPS, layer = segments.layer;
  out.kind = PICK_NONE; out.id = -1; out.tieCount = 0;
  let bestDistance = Infinity;
  if (layer) {
    // a frame drawn as it is listed: a line not hidden by a solid face is drawn over every face, and of the lines the one drawn last is on top (a
    // later layer, then a later segment); the others tie behind it, drawn-last first (the tie key is the draw order, negated)
    // (the depth test is LEQUAL against the buffer's resolution: a line at the face's own depth is drawn, one behind it is not)
    const limit = quadsTop(quads, x, y, true) + BOX_DEPTH_TIE;
    let last = -1;
    for (let i = 0; i < segments.count; i++) {
      if (!(segmentDepth(segments, i, x, y, -1) <= limit)) continue;
      addTie(out, segments.owner[i], -(layer[i] * (segments.count + 1) + i));
      if (last < 0 || layer[i] >= layer[last]) last = i;
    }
    if (last >= 0) { out.kind = PICK_LINE; out.id = segments.owner[last]; return out; }
    if (pickBox(quads, x, y, Infinity, out, true)) return out;
    reachDrawn(quads, segments, x, y, out);
    return out;
  } else {
    const top = topDepth(quads, segments, x, y);
    if (top < Infinity) {
      const limit = top + eps;
      if (pickBox(quads, x, y, limit, out)) bestDistance = 0;
      for (let i = 0; i < segments.count; i++) {
        if (!(segmentDepth(segments, i, x, y, -1) <= limit)) continue;
        const id = segments.owner[i], d = lastDistance;
        addTie(out, id, d);
        if (before(out, bestDistance, PICK_LINE, id, d)) { out.kind = PICK_LINE; out.id = id; bestDistance = d; }
      }
      if (out.kind !== PICK_LINE) out.tieCount = 0;
      return out;
    }
  }
  // nothing drawn at the pointer: the lines within reach, each where it is nearest the pointer and on top there
  const reach = LINE_REACH_PX;
  let nearest = Infinity;
  for (let i = 0; i < segments.count; i++) {
    const d = reachedDepth(quads, segments, i, x, y, reach);
    if (d < nearest) nearest = d;
  }
  if (!(nearest < Infinity)) return out;
  const limit = nearest + eps;
  for (let i = 0; i < segments.count; i++) {
    if (!(reachedDepth(quads, segments, i, x, y, reach) <= limit)) continue;
    const id = segments.owner[i], d = lastDistance;
    addTie(out, id, d);
    if (before(out, bestDistance, PICK_LINE, id, d)) { out.kind = PICK_LINE; out.id = id; bestDistance = d; }
  }
  return out;
}

/**
 * The box drawn at (x, y) within `limit` of depth, written into `out`; true when there is one. The nearer wins, and at one depth the box drawn
 * last (the highest index: the frame is far to near and the painter draws in its order, so it covers the earlier ones); a box's own deeper quad
 * never counts against it.
 */
function pickBox(quads: PickQuads, x: number, y: number, limit: number, out: PickOut, byDraw = false): boolean {
  let boxDepth = Infinity;
  for (let i = 0; i < quads.count; i++) {
    const depth = quadDepth(quads, i, x, y);
    if (!(depth <= limit)) continue;
    const id = quads.owner[i];
    if (out.kind === PICK_BOX && id === out.id) { if (depth < boxDepth) boxDepth = depth; continue; }
    // (`byDraw`, a frame drawn as it is listed: the boxes' colour is drawn in the frame's order with no depth test, so the last quad covering the pointer wins)
    const wins = byDraw || out.kind !== PICK_BOX || depth < boxDepth - BOX_DEPTH_TIE || (depth <= boxDepth + BOX_DEPTH_TIE && id > out.id);
    if (wins) { out.kind = PICK_BOX; out.id = id; boxDepth = depth; }
  }
  return out.kind === PICK_BOX;
}

/** The depth of segment i at its point nearest (x, y) when that point is within `reach` and the segment is on top there; else NaN (a frame picked by depth alone). */
function reachedDepth(q: PickQuads, s: PickSegments, i: number, x: number, y: number, reach: number): number {
  const depth = segmentDepth(s, i, x, y, reach);
  if (depth !== depth) return Number.NaN;
  const distance = lastDistance, px = lastX, py = lastY;
  const top = topDepth(q, s, px, py);
  lastDistance = distance;
  return depth <= top + PICK_DEPTH_EPS ? depth : Number.NaN;
}

/**
 * Where nothing is drawn at the pointer, in a frame drawn as it is listed: the lines within {@link LINE_REACH_PX} that no solid face hides at
 * their own nearest point, the nearer to the pointer first, and of lines reaching the pointer as near the one drawn last (a later layer, then a
 * later segment), which is the one on top where they meet. Depth plays no part: nothing is drawn at the pointer for it to order.
 */
function reachDrawn(q: PickQuads, s: PickSegments, x: number, y: number, out: PickOut): void {
  const layer = s.layer!, n = s.count;
  let best = Infinity, last = -1;
  for (let i = 0; i < n; i++) {
    const depth = segmentDepth(s, i, x, y, LINE_REACH_PX);
    if (depth !== depth) continue;
    const distance = lastDistance, px = lastX, py = lastY;
    if (distance > best || depth > quadsTop(q, px, py, true) + BOX_DEPTH_TIE) continue;
    // a line nearer the pointer drops the ties kept so far
    if (distance < best) { best = distance; out.tieCount = 0; last = -1; }
    addTie(out, s.owner[i], -(layer[i] * (n + 1) + i));
    if (last < 0 || layer[i] >= layer[last]) last = i;
  }
  if (last >= 0) { out.kind = PICK_LINE; out.id = s.owner[last]; }
}

/**
 * The line under the pointer at `x`, `y` among lines between projected points (the Graph tab's pick, moved here from graph-cloud/pick.ts):
 * of the lines `src[e]`-`dst[e]` drawn at `alpha[e]` of at least `alphaFloor`, the one whose segment between its two projected ends is
 * nearest the pointer, within `reach` CSS px; or -1. `projected` holds `stride` numbers per point, screen x and y first. It makes no array; a
 * line is passed over before its segment is measured when the pointer is outside the box of its ends widened by the reach, and a line with an
 * end without a screen position (NaN) is never picked.
 */
export function pickProjectedLine(projected: Float32Array, stride: number, src: Int32Array, dst: Int32Array, alpha: Float32Array, alphaFloor: number, reach: number, x: number, y: number): number {
  const reach2 = reach * reach;
  const m = Math.min(src.length, dst.length, alpha.length);
  let best = -1, bestDistance = Infinity;
  for (let e = 0; e < m; e++) {
    if (!(alpha[e] >= alphaFloor)) continue;
    const a = src[e] * stride, b = dst[e] * stride;
    const ax = projected[a], bx = projected[b];
    // outside the widened box of the ends: not near the segment (a NaN end fails each comparison, so it is passed over too)
    if (ax < bx ? !(x >= ax - reach && x <= bx + reach) : !(x >= bx - reach && x <= ax + reach)) continue;
    const ay = projected[a + 1], by = projected[b + 1];
    if (ay < by ? !(y >= ay - reach && y <= by + reach) : !(y >= by - reach && y <= ay + reach)) continue;
    const t = nearestOnSegment(ax, ay, bx, by, x, y);
    const qx = ax + t * (bx - ax) - x, qy = ay + t * (by - ay) - y;
    const distance = qx * qx + qy * qy;
    if (distance <= reach2 && distance < bestDistance) { best = e; bestDistance = distance; }
  }
  return best;
}
