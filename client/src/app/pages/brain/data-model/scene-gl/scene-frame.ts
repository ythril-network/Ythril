/**
 * The Data model scene painter's numbers (Q-1118): the numeric frame the scene writes, the painter draws and the pick reads, with the looks
 * (scene-looks.ts) re-exported beside it.
 *
 * What it prevents: the scene's main chunk carrying what only a painted scene runs. The scene reads looks and states from scene-looks.ts alone;
 * this frame, its writer, the pick, the painter (painter.ts, with its shaders) and the face atlas are one lazy chunk loaded when the scene
 * starts (scene-gl-modules.ts), so the data-model-tab chunk stays under its budget (client/angular.json). painter.ts re-exports all of this, so
 * the painter's callers and specs keep one place to import from.
 */
import { ALPHA, DEPTH_AT, QUAD_FLOATS, RGBA_FLOATS, SEGMENT_END_B, SEGMENT_FLOATS, SHAPE_FLOATS, SHAPE_HEIGHT, SHAPE_RADIUS, SHAPE_WIDTH, UV_FLOATS, UV_U0, UV_U1, UV_V0, UV_V1, XYZ_FLOATS } from '../../../../core/webgl2/frame-sizes';
import { MIN_DRAWN_LINE_PX, type PickQuads, type PickSegments } from '../../../../core/webgl2/screen-pick';
import type { FacePage, FaceSlot } from './face-texture';
import type { ScenePickFrame } from './pick';
import { LINE_HOVER, LINE_LIT, LINE_SEL, MARK_JOINED_PX, MARK_SELF_PX, lineLayer, lineLook, type LineLook } from './scene-looks';

export * from './scene-looks';

/** A face writes depth, so a line behind it is hidden, where it is at least this opaque (its fill's alpha times its opacity); a fainter face is drawn under the lines. */
export const DEPTH_ALPHA = 0.5;
/** A box quad's part, as the scene writes it: a side face, the face plane with its atlas text, the front glass, the self-join ring. */
export const FACE_SIDE = 0, FACE_PLANE = 1, FACE_FRONT = 2, FACE_SELF = 3;

/** Where each band starts outside the front face (CSS px from its edge), and how wide the thin and the heavy bands are. */
const INNER_BAND_AT = 0, END_BAND_AT = 1, HIT_BAND_AT = 3, FOCUS_BAND_AT = 6, LIGHT_BAND_PX = 1, HEAVY_BAND_PX = 2;
/** How far the focus ring's background casing reaches past the accent on each side (CSS px), as a lit line's casing keeps it apart from the lines beside it (D5-5). */
const FOCUS_CASE_PX = 1;
/**
 * The bands outside the front face, CSS px from its edge: each state its own offset, so none hides another (V2). Box hover and a line end
 * share the inner place, as one pointer target never makes a box both; the focus ring is outermost and always drawn, in the accent over a casing
 * in the page's background colour (`focusCase`, drawn first) so it reads against a light ground as well as a dark one (D5-5).
 */
export const BOX_BANDS = {
  hover: { offset: INNER_BAND_AT, width: MARK_SELF_PX }, joined: { offset: INNER_BAND_AT, width: MARK_JOINED_PX }, end: { offset: END_BAND_AT, width: HEAVY_BAND_PX },
  hit: { offset: HIT_BAND_AT, width: LIGHT_BAND_PX }, hitCurrent: { offset: HIT_BAND_AT, width: HEAVY_BAND_PX }, focus: { offset: FOCUS_BAND_AT, width: HEAVY_BAND_PX },
  focusCase: { offset: FOCUS_BAND_AT - FOCUS_CASE_PX, width: HEAVY_BAND_PX + FOCUS_CASE_PX + FOCUS_CASE_PX },
} as const;

// ---- the frame

/** `a` itself when it holds `need` numbers, else a copy of it made by `make`, at least twice as long: a list written to each frame grows by doubling and is kept. */
export function grown<T extends { readonly length: number; set(from: ArrayLike<number>): void }>(a: T, need: number, make: (length: number) => T): T {
  if (need <= a.length) return a;
  const next = make(Math.max(need, a.length * 2));
  next.set(a as unknown as ArrayLike<number>);
  return next;
}
export const growF32 = (a: Float32Array, need: number): Float32Array => grown(a, need, (n) => new Float32Array(n));
const growI32 = (a: Int32Array, need: number): Int32Array => grown(a, need, (n) => new Int32Array(n));
const growU8 = (a: Uint8Array, need: number): Uint8Array => grown(a, need, (n) => new Uint8Array(n));
const growU16 = (a: Uint16Array, need: number): Uint16Array => grown(a, need, (n) => new Uint16Array(n));

/** The box quads: the screen pick's (owner = box index, 12 corner numbers, rest opacity, size and radius, solid) plus their part, fill and atlas slot. */
export interface FrameQuads extends PickQuads {
  shape: Float32Array;
  solid: Uint8Array;
  part: Uint8Array;
  fill: Float32Array;
  uv: Float32Array;
  page: Uint8Array;
}
/** The boxes, back to front: state bits, kind (0 none, 1 facts, 2 chrono, 3 files), front-face corners and size, and their quads' range. */
export interface FrameBoxes {
  count: number;
  state: Uint16Array;
  kind: Uint8Array;
  front: Float32Array;
  size: Float32Array;
  first: Int32Array;
  end: Int32Array;
}
/** The line segments: the screen pick's (owner = line index, ends, rest width, selected, layer) plus the opacity each is drawn at. */
export interface FrameSegments extends PickSegments { layer: Uint8Array; opacity: Float32Array; alpha: Float32Array; band: Float32Array }
export interface FrameLines { count: number; state: Uint8Array; kind: Uint8Array }
export interface FrameCounts { count: number; line: Int32Array; at: Float32Array; value: Float32Array; scale: Float32Array; opacity: Float32Array }
export interface FrameDots { count: number; at: Float32Array; radius: Float32Array }

/**
 * One drawn frame, numeric. Positions are CSS px on the scene with view depth (distance from the viewer); `dist` is the camera distance, so a
 * point's perspective divide is depth / dist; `depthFar` bounds the depths for the depth buffer. Written each frame after `reset()`.
 */
export interface SceneFrame extends ScenePickFrame {
  readonly quads: FrameQuads;
  readonly segments: FrameSegments;
  readonly boxIds: string[];
  readonly lineKeys: string[];
  readonly boxes: FrameBoxes;
  readonly lines: FrameLines;
  readonly counts: FrameCounts;
  readonly electrons: FrameDots;
  dist: number;
  depthFar: number;
  /** The frame's time (performance.now()), for the pulse and the hover fade. */
  now: number;
  /** When the picked box's lines began to pulse, and when the first routed result stopped it; NaN for none. */
  pulseSince: number;
  pulseStoppedAt: number;
  /** When the hovered box began to be hovered (the others' fade runs from then); NaN for no start time. */
  hoverSince: number;
  /** The front glass's sheen (the look's light strength); `ThemeService.themeEpoch()`; the face atlas's pages. */
  sheen: number;
  themeEpoch: number;
  /** The reader's settings as the scene read them for this frame: reduced motion (no pulse, no fade) and forced colours (system colours). */
  reduced: boolean;
  forcedColours: boolean;
  pages: readonly FacePage[];
  /** Empty every list; the arrays are kept for the next frame. */
  reset(): void;
  /** A box, drawn after the boxes before it; the quads added next are its own. Its index is its place in `boxIds`. */
  box(id: string, state: number, kind: number, front: ArrayLike<number>, frontAt: number, width: number, height: number, radius: number): number;
  /** A quad of the last box: part, 12 corner numbers from `corners` at `at`, size and radius in its own units, rest opacity, fill, atlas slot. */
  quad(part: number, corners: ArrayLike<number>, at: number, width: number, height: number, radius: number, opacity: number, fill: ArrayLike<number>, slot: FaceSlot | null): void;
  /** A line; its index is its place in `lineKeys`. */
  line(key: string, state: number, kind: number): number;
  /** A drawn piece of line `line`: screen ends with depth, rest width (CSS px) and opacity; `selected` follows the line's state. */
  segment(line: number, ax: number, ay: number, ad: number, bx: number, by: number, bd: number, restPx: number, opacity: number): void;
  /** The count of line `line` at a screen point with depth. */
  count(line: number, x: number, y: number, depth: number, value: number, scale: number, opacity: number): void;
  /** An electron at a screen point with depth. */
  electron(x: number, y: number, depth: number, radius: number): void;
}

export const START = 64;
/** The look `segment()` reads a segment's drawn alpha and band from: kept, so a segment makes no object. */
const drawnLook: LineLook = { width: 0, opacity: 0, colour: 'rest' }, hoveredLook: LineLook = { width: 0, opacity: 0, colour: 'hover' };

/** An empty frame whose arrays grow as it is written and are kept between frames. */
export function createSceneFrame(): SceneFrame {
  const quads: FrameQuads = { count: 0, owner: new Int32Array(START), corners: new Float32Array(START * QUAD_FLOATS), opacity: new Float32Array(START), shape: new Float32Array(START * SHAPE_FLOATS), solid: new Uint8Array(START), part: new Uint8Array(START), fill: new Float32Array(START * RGBA_FLOATS), uv: new Float32Array(START * UV_FLOATS), page: new Uint8Array(START) };
  const segments: FrameSegments = { count: 0, owner: new Int32Array(START), ends: new Float32Array(START * SEGMENT_FLOATS), width: new Float32Array(START), selected: new Uint8Array(START), layer: new Uint8Array(START), opacity: new Float32Array(START), alpha: new Float32Array(START), band: new Float32Array(START) };
  const boxes: FrameBoxes = { count: 0, state: new Uint16Array(START), kind: new Uint8Array(START), front: new Float32Array(START * QUAD_FLOATS), size: new Float32Array(START * SHAPE_FLOATS), first: new Int32Array(START), end: new Int32Array(START) };
  const lines: FrameLines = { count: 0, state: new Uint8Array(START), kind: new Uint8Array(START) };
  const counts: FrameCounts = { count: 0, line: new Int32Array(START), at: new Float32Array(START * XYZ_FLOATS), value: new Float32Array(START), scale: new Float32Array(START), opacity: new Float32Array(START) };
  const electrons: FrameDots = { count: 0, at: new Float32Array(START * XYZ_FLOATS), radius: new Float32Array(START) };
  const frame: SceneFrame = {
    quads, segments, boxes, lines, counts, electrons, boxIds: [], lineKeys: [],
    dist: 1, depthFar: 1, now: 0, pulseSince: Number.NaN, pulseStoppedAt: Number.NaN, hoverSince: Number.NaN, sheen: 0, themeEpoch: 0, reduced: false, forcedColours: false, pages: [],
    reset() {
      quads.count = 0; segments.count = 0; boxes.count = 0; lines.count = 0; counts.count = 0; electrons.count = 0;
      frame.boxIds.length = 0; frame.lineKeys.length = 0;
    },
    box(id, state, kind, front, frontAt, width, height, radius) {
      const b = boxes.count++, n = boxes.count;
      boxes.state = growU16(boxes.state, n); boxes.kind = growU8(boxes.kind, n); boxes.front = growF32(boxes.front, n * QUAD_FLOATS);
      boxes.size = growF32(boxes.size, n * SHAPE_FLOATS); boxes.first = growI32(boxes.first, n); boxes.end = growI32(boxes.end, n);
      boxes.state[b] = state; boxes.kind[b] = kind;
      for (let k = 0; k < QUAD_FLOATS; k++) boxes.front[b * QUAD_FLOATS + k] = front[frontAt + k] ?? 0;
      const sizeAt = b * SHAPE_FLOATS;
      boxes.size[sizeAt + SHAPE_WIDTH] = width; boxes.size[sizeAt + SHAPE_HEIGHT] = height; boxes.size[sizeAt + SHAPE_RADIUS] = radius;
      boxes.first[b] = quads.count; boxes.end[b] = quads.count;
      frame.boxIds[b] = id;
      return b;
    },
    quad(part, corners, at, width, height, radius, opacity, fill, slot) {
      const b = boxes.count - 1;
      if (b < 0) throw new Error('a quad was written before its box');
      const i = quads.count++, n = quads.count;
      quads.owner = growI32(quads.owner, n); quads.corners = growF32(quads.corners, n * QUAD_FLOATS); quads.opacity = growF32(quads.opacity, n);
      quads.shape = growF32(quads.shape, n * SHAPE_FLOATS); quads.solid = growU8(quads.solid, n); quads.part = growU8(quads.part, n); quads.fill = growF32(quads.fill, n * RGBA_FLOATS);
      quads.uv = growF32(quads.uv, n * UV_FLOATS); quads.page = growU8(quads.page, n);
      quads.owner[i] = b;
      for (let k = 0; k < QUAD_FLOATS; k++) quads.corners[i * QUAD_FLOATS + k] = corners[at + k] ?? 0;
      quads.opacity[i] = opacity;
      const shapeAt = i * SHAPE_FLOATS, uvAt = i * UV_FLOATS;
      quads.shape[shapeAt + SHAPE_WIDTH] = width; quads.shape[shapeAt + SHAPE_HEIGHT] = height; quads.shape[shapeAt + SHAPE_RADIUS] = radius;
      quads.part[i] = part;
      for (let k = 0; k < RGBA_FLOATS; k++) quads.fill[i * RGBA_FLOATS + k] = fill[k] ?? 0;
      quads.uv[uvAt + UV_U0] = slot?.u0 ?? 0; quads.uv[uvAt + UV_V0] = slot?.v0 ?? 0; quads.uv[uvAt + UV_U1] = slot?.u1 ?? 0; quads.uv[uvAt + UV_V1] = slot?.v1 ?? 0;
      quads.page[i] = slot?.page ?? 0;
      // the painter's depth pass and the screen pick read this one flag, so what hides a line in the picture hides it for the pointer
      quads.solid[i] = opacity * (fill[ALPHA] ?? 0) >= DEPTH_ALPHA ? 1 : 0;
      boxes.end[b] = n;
    },
    line(key, state, kind) {
      const l = lines.count++, n = lines.count;
      lines.state = growU8(lines.state, n); lines.kind = growU8(lines.kind, n);
      lines.state[l] = state; lines.kind[l] = kind;
      frame.lineKeys[l] = key;
      return l;
    },
    segment(line, ax, ay, ad, bx, by, bd, restPx, opacity) {
      const i = segments.count++, n = segments.count;
      segments.owner = growI32(segments.owner, n); segments.ends = growF32(segments.ends, n * SEGMENT_FLOATS); segments.width = growF32(segments.width, n);
      segments.selected = growU8(segments.selected, n); segments.layer = growU8(segments.layer, n); segments.opacity = growF32(segments.opacity, n);
      segments.alpha = growF32(segments.alpha, n); segments.band = growF32(segments.band, n);
      segments.owner[i] = line;
      segments.layer[i] = lineLayer(lines.state[line] ?? 0);
      const e = segments.ends, o = i * SEGMENT_FLOATS, ob = o + SEGMENT_END_B;
      e[o] = ax; e[o + 1] = ay; e[o + DEPTH_AT] = ad; e[ob] = bx; e[ob + 1] = by; e[ob + DEPTH_AT] = bd;
      segments.width[i] = restPx;
      // the screen pick widens a selected segment as the painter draws it: the bit follows the line's state, so no caller can drop it
      segments.selected[i] = (lines.state[line] ?? 0) & LINE_SEL ? 1 : 0;
      segments.opacity[i] = opacity;
      // what the painter draws the segment with (its look, the pulse aside): the pick discards what the line shader discards and measures the band drawn.
      // Not the widening of a line joined to the hovered box (LINE_LIT): that look follows the hover, and the hover follows the pick, so a pointer on the
      // lit band would hover the line, unlight it and be off the band again, frame after frame. A hovered line's own widening holds: the pointer stays on it.
      // The same for a line of the selection, which hovering draws narrower (1.4 times rest is under rest plus the selection's pad): it is measured at the
      // narrower of the two looks, so a pointer that picks it is still on it once the hover is drawn (D5-4).
      const state = (lines.state[line] ?? 0) & ~LINE_LIT, look = lineLook(state, restPx, opacity, 1, drawnLook), hovered = lineLook(state | LINE_HOVER, restPx, opacity, 1, hoveredLook);
      segments.alpha[i] = Math.min(look.opacity * Math.min(look.width, MIN_DRAWN_LINE_PX), hovered.opacity * Math.min(hovered.width, MIN_DRAWN_LINE_PX));
      segments.band[i] = Math.min(look.width, hovered.width);
    },
    count(line, x, y, depth, value, scale, opacity) {
      const i = counts.count++, n = counts.count;
      counts.line = growI32(counts.line, n); counts.at = growF32(counts.at, n * XYZ_FLOATS); counts.value = growF32(counts.value, n);
      counts.scale = growF32(counts.scale, n); counts.opacity = growF32(counts.opacity, n);
      const at = i * XYZ_FLOATS;
      counts.line[i] = line; counts.at[at] = x; counts.at[at + 1] = y; counts.at[at + DEPTH_AT] = depth;
      counts.value[i] = value; counts.scale[i] = scale; counts.opacity[i] = opacity;
    },
    electron(x, y, depth, radius) {
      const i = electrons.count++, n = electrons.count;
      electrons.at = growF32(electrons.at, n * XYZ_FLOATS); electrons.radius = growF32(electrons.radius, n);
      const at = i * XYZ_FLOATS;
      electrons.at[at] = x; electrons.at[at + 1] = y; electrons.at[at + DEPTH_AT] = depth; electrons.radius[i] = radius;
    },
  };
  return frame;
}
