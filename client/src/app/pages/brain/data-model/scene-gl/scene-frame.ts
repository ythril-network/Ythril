/**
 * The Data model scene painter's numbers (Q-1118): the box and line state bits, the looks every drawn width, opacity and band comes from, the
 * pulse and hover-fade clocks, and the numeric frame the scene writes, the painter draws and the pick reads.
 *
 * What it prevents: the scene's main chunk carrying the GL painter. The scene writes frames and reads looks and states from these alone, and
 * answers its hook and snapshot from them; the painter (painter.ts, with its shaders) and the face atlas are one lazy chunk loaded when the scene
 * starts (scene-gl-modules.ts), so the data-model-tab chunk stays under its budget (client/angular.json). painter.ts re-exports all of this, so
 * the painter's callers and specs keep one place to import from.
 */
import { BOX_PICK_OPACITY, MIN_DRAWN_LINE_PX, SELECTED_LINE_PAD_PX, type PickQuads, type PickSegments } from '../../../../core/webgl2/screen-pick';
import { ease } from '../../../../core/graph-cloud/camera';
import type { FacePage, FaceSlot } from './face-texture';
import type { ScenePickFrame } from './pick';

// ---- the looks (mockup rounds 3-7 and the green-light)

/** A hovered line: its rest width times this (round 3). */
export const HOVER_WIDTH = 1.4;
/** A line joined to the hovered box (round 5): this times rest width, never under the floor, at least this opacity, over a dark casing. */
export const LIT_WIDTH = 1.25, LIT_MIN_PX = 1.6, LIT_MIN_OPACITY = 0.9, LIT_CASE_PX = 2, LIT_CASE_OPACITY = 0.85;
/** Box hover (round 6): the hovered box's band and its joined boxes' band, CSS px; the rest fade to this share of their opacity over the time. */
export const MARK_SELF_PX = 2, MARK_JOINED_PX = 1, HOVER_FADE = 0.82, HOVER_FADE_MS = 150;
/** The pulse of the picked box's lines until the first routed result is drawn (round 7): period, depth, ease back. */
export const PULSE_MS = 1000, PULSE_DEPTH = 0.3, PULSE_OUT_MS = 200;
/** The selection's lines are drawn this much wider (green-light); the screen pick measures them at the same width. */
export const SELECTED_PAD_PX = SELECTED_LINE_PAD_PX;

/** Box states: the frame's `boxes.state` bits. */
export const BOX_SEL = 1, BOX_END = 2, BOX_HIT = 4, BOX_HIT_CURRENT = 8, BOX_FOCUSED = 16, BOX_HOVER = 32, BOX_JOINED = 64, BOX_UNDECLARED = 128,
  BOX_KIND = 256;
/** Line states: the frame's `lines.state` bits. SEL: joined to the selected box, or the selected line. LIT: joined to the hovered box. */
export const LINE_SEL = 1, LINE_HOVER = 2, LINE_LIT = 4, LINE_PULSE = 8;
/**
 * The layer a line is drawn in: a resting line 0, the hovered line 1 over it, a line joined to the hovered box 2 over both. The painter draws the
 * layers in this order and the segments of one layer in the frame's order, and the pick answers the last one drawn where lines overlap (V2): one
 * rule, read by both.
 */
export const lineLayer = (state: number): number => (state & LINE_HOVER ? 1 : state & LINE_LIT ? 2 : 0);
/** A face writes depth, so a line behind it is hidden, where it is at least this opaque (its fill's alpha times its opacity); a fainter face is drawn under the lines. */
export const DEPTH_ALPHA = 0.5;
/** A box quad's part, as the scene writes it: a side face, the face plane with its atlas text, the front glass, the self-join ring. */
export const FACE_SIDE = 0, FACE_PLANE = 1, FACE_FRONT = 2, FACE_SELF = 3;

/**
 * The bands outside the front face, CSS px from its edge: each state its own offset, so none hides another (V2). Box hover and a line end
 * share the inner place, as one pointer target never makes a box both; the focus ring is outermost and always drawn.
 */
export const BOX_BANDS = {
  hover: { offset: 0, width: MARK_SELF_PX }, joined: { offset: 0, width: MARK_JOINED_PX }, end: { offset: 1, width: 2 },
  hit: { offset: 3, width: 1 }, hitCurrent: { offset: 3, width: 2 }, focus: { offset: 6, width: 2 },
} as const;

/** How a line is drawn now. */
export interface LineLook { width: number; opacity: number; colour: 'rest' | 'accent' | 'hover' }
/** How a box is drawn now: its opacity (the hover fade included) and its hover band, CSS px (0 for none). */
export interface BoxLook { opacity: number; border: number }

/**
 * The look of a line in `state` at rest width `restPx` and opacity `opacity`, the pulse at `pulse` (1 when none): written into `out`.
 * A hovered line: the hover colour, 1.4x. A line joined to the hovered box: the hover colour, 1.25x and at least 1.6 px, at least 0.9 opaque,
 * not pulsing. A line of the selection: the accent, 1 px wider. A line of the picked box pulses.
 */
export function lineLook(state: number, restPx: number, opacity: number, pulse: number, out: LineLook): LineLook {
  if (state & LINE_HOVER) { out.width = restPx * HOVER_WIDTH; out.opacity = opacity; out.colour = 'hover'; return out; }
  if (state & LINE_LIT) { out.width = Math.max(restPx * LIT_WIDTH, LIT_MIN_PX); out.opacity = Math.max(opacity, LIT_MIN_OPACITY); out.colour = 'hover'; return out; }
  const sel = (state & LINE_SEL) !== 0;
  out.width = restPx + (sel ? SELECTED_PAD_PX : 0);
  out.opacity = opacity * (state & LINE_PULSE ? pulse : 1);
  out.colour = sel ? 'accent' : 'rest';
  return out;
}

/**
 * The look of a box in `state` at rest opacity `opacity`, `fade` the share of the hover fade run (0 while no box is hovered): written into `out`.
 * The hovered box gets the 2 px band, a box joined to it 1 px; every other box fades toward 0.82 of its opacity, never below the pick floor if
 * it was drawn at rest.
 */
export function boxLook(state: number, opacity: number, fade: number, out: BoxLook): BoxLook {
  if (state & BOX_HOVER) { out.opacity = opacity; out.border = MARK_SELF_PX; return out; }
  if (state & BOX_JOINED) { out.opacity = opacity; out.border = MARK_JOINED_PX; return out; }
  out.border = 0;
  const f = 1 - (1 - HOVER_FADE) * fade;
  out.opacity = f < 1 && opacity >= BOX_PICK_OPACITY ? Math.max(opacity * f, BOX_PICK_OPACITY) : opacity;
  return out;
}

/**
 * The share of their opacity the picked box's lines are drawn at, `now`: 1 with no pulse (`since` NaN) or under reduced motion; a sine between
 * 1 and 0.7 from `since`; after `stoppedAt` it eases back to 1 over 200 ms.
 */
export function pulseShare(now: number, since: number, stoppedAt: number, reduced: boolean): number {
  if (reduced || !Number.isFinite(since)) return 1;
  const wave = (t: number): number => 1 - PULSE_DEPTH * (1 - Math.cos(2 * Math.PI * (t - since) / PULSE_MS)) / 2;
  if (!Number.isFinite(stoppedAt)) return wave(now);
  const u = (now - stoppedAt) / PULSE_OUT_MS;
  if (u >= 1) return 1;
  const from = wave(stoppedAt);
  return from + (1 - from) * (1 - (1 - Math.max(u, 0)) ** 3);
}

/**
 * The hover fade's share of the other boxes' fade at `now` (0 to 1) for a hover that began at `since`: it runs over HOVER_FADE_MS, eased, and is
 * whole at once under reduced motion or with no start time. The one rule the painter draws by and the scene's snapshot reports by; a caller adds
 * only whether a box is hovered at all.
 */
export function hoverFadeShare(now: number, since: number, reduced: boolean): number {
  if (reduced || !Number.isFinite(since)) return 1;
  return ease(Math.min(1, Math.max(0, (now - since) / HOVER_FADE_MS)));
}

/** Whether the picked box's lines pulse at `now`: from `since` until the first routed result stopped it at `stoppedAt`, and for the ease back after. */
export function pulseActive(now: number, since: number, stoppedAt: number, reduced: boolean): boolean {
  return !reduced && Number.isFinite(since) && (!Number.isFinite(stoppedAt) || now - stoppedAt < PULSE_OUT_MS);
}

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
const drawnLook: LineLook = { width: 0, opacity: 0, colour: 'rest' };

/** An empty frame whose arrays grow as it is written and are kept between frames. */
export function createSceneFrame(): SceneFrame {
  const quads: FrameQuads = { count: 0, owner: new Int32Array(START), corners: new Float32Array(START * 12), opacity: new Float32Array(START), shape: new Float32Array(START * 3), solid: new Uint8Array(START), part: new Uint8Array(START), fill: new Float32Array(START * 4), uv: new Float32Array(START * 4), page: new Uint8Array(START) };
  const segments: FrameSegments = { count: 0, owner: new Int32Array(START), ends: new Float32Array(START * 6), width: new Float32Array(START), selected: new Uint8Array(START), layer: new Uint8Array(START), opacity: new Float32Array(START), alpha: new Float32Array(START), band: new Float32Array(START) };
  const boxes: FrameBoxes = { count: 0, state: new Uint16Array(START), kind: new Uint8Array(START), front: new Float32Array(START * 12), size: new Float32Array(START * 3), first: new Int32Array(START), end: new Int32Array(START) };
  const lines: FrameLines = { count: 0, state: new Uint8Array(START), kind: new Uint8Array(START) };
  const counts: FrameCounts = { count: 0, line: new Int32Array(START), at: new Float32Array(START * 3), value: new Float32Array(START), scale: new Float32Array(START), opacity: new Float32Array(START) };
  const electrons: FrameDots = { count: 0, at: new Float32Array(START * 3), radius: new Float32Array(START) };
  const frame: SceneFrame = {
    quads, segments, boxes, lines, counts, electrons, boxIds: [], lineKeys: [],
    dist: 1, depthFar: 1, now: 0, pulseSince: Number.NaN, pulseStoppedAt: Number.NaN, hoverSince: Number.NaN, sheen: 0, themeEpoch: 0, pages: [],
    reset() {
      quads.count = 0; segments.count = 0; boxes.count = 0; lines.count = 0; counts.count = 0; electrons.count = 0;
      frame.boxIds.length = 0; frame.lineKeys.length = 0;
    },
    box(id, state, kind, front, frontAt, width, height, radius) {
      const b = boxes.count++, n = boxes.count;
      boxes.state = growU16(boxes.state, n); boxes.kind = growU8(boxes.kind, n); boxes.front = growF32(boxes.front, n * 12);
      boxes.size = growF32(boxes.size, n * 3); boxes.first = growI32(boxes.first, n); boxes.end = growI32(boxes.end, n);
      boxes.state[b] = state; boxes.kind[b] = kind;
      for (let k = 0; k < 12; k++) boxes.front[b * 12 + k] = front[frontAt + k] ?? 0;
      boxes.size[b * 3] = width; boxes.size[b * 3 + 1] = height; boxes.size[b * 3 + 2] = radius;
      boxes.first[b] = quads.count; boxes.end[b] = quads.count;
      frame.boxIds[b] = id;
      return b;
    },
    quad(part, corners, at, width, height, radius, opacity, fill, slot) {
      const b = boxes.count - 1;
      if (b < 0) throw new Error('a quad was written before its box');
      const i = quads.count++, n = quads.count;
      quads.owner = growI32(quads.owner, n); quads.corners = growF32(quads.corners, n * 12); quads.opacity = growF32(quads.opacity, n);
      quads.shape = growF32(quads.shape, n * 3); quads.solid = growU8(quads.solid, n); quads.part = growU8(quads.part, n); quads.fill = growF32(quads.fill, n * 4);
      quads.uv = growF32(quads.uv, n * 4); quads.page = growU8(quads.page, n);
      quads.owner[i] = b;
      for (let k = 0; k < 12; k++) quads.corners[i * 12 + k] = corners[at + k] ?? 0;
      quads.opacity[i] = opacity;
      quads.shape[i * 3] = width; quads.shape[i * 3 + 1] = height; quads.shape[i * 3 + 2] = radius;
      quads.part[i] = part;
      for (let k = 0; k < 4; k++) quads.fill[i * 4 + k] = fill[k] ?? 0;
      quads.uv[i * 4] = slot?.u0 ?? 0; quads.uv[i * 4 + 1] = slot?.v0 ?? 0; quads.uv[i * 4 + 2] = slot?.u1 ?? 0; quads.uv[i * 4 + 3] = slot?.v1 ?? 0;
      quads.page[i] = slot?.page ?? 0;
      // the painter's depth pass and the screen pick read this one flag, so what hides a line in the picture hides it for the pointer
      quads.solid[i] = opacity * (fill[3] ?? 0) >= DEPTH_ALPHA ? 1 : 0;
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
      segments.owner = growI32(segments.owner, n); segments.ends = growF32(segments.ends, n * 6); segments.width = growF32(segments.width, n);
      segments.selected = growU8(segments.selected, n); segments.layer = growU8(segments.layer, n); segments.opacity = growF32(segments.opacity, n);
      segments.alpha = growF32(segments.alpha, n); segments.band = growF32(segments.band, n);
      segments.owner[i] = line;
      segments.layer[i] = lineLayer(lines.state[line] ?? 0);
      const e = segments.ends, o = i * 6;
      e[o] = ax; e[o + 1] = ay; e[o + 2] = ad; e[o + 3] = bx; e[o + 4] = by; e[o + 5] = bd;
      segments.width[i] = restPx;
      // the screen pick widens a selected segment as the painter draws it: the bit follows the line's state, so no caller can drop it
      segments.selected[i] = (lines.state[line] ?? 0) & LINE_SEL ? 1 : 0;
      segments.opacity[i] = opacity;
      // what the painter draws the segment with (its look, the pulse aside): the pick discards what the line shader discards and measures the band drawn.
      // Not the widening of a line joined to the hovered box (LINE_LIT): that look follows the hover, and the hover follows the pick, so a pointer on the
      // lit band would hover the line, unlight it and be off the band again, frame after frame. A hovered line's own widening holds: the pointer stays on it.
      const look = lineLook((lines.state[line] ?? 0) & ~LINE_LIT, restPx, opacity, 1, drawnLook);
      segments.alpha[i] = look.opacity * Math.min(look.width, MIN_DRAWN_LINE_PX);
      segments.band[i] = look.width;
    },
    count(line, x, y, depth, value, scale, opacity) {
      const i = counts.count++, n = counts.count;
      counts.line = growI32(counts.line, n); counts.at = growF32(counts.at, n * 3); counts.value = growF32(counts.value, n);
      counts.scale = growF32(counts.scale, n); counts.opacity = growF32(counts.opacity, n);
      counts.line[i] = line; counts.at[i * 3] = x; counts.at[i * 3 + 1] = y; counts.at[i * 3 + 2] = depth;
      counts.value[i] = value; counts.scale[i] = scale; counts.opacity[i] = opacity;
    },
    electron(x, y, depth, radius) {
      const i = electrons.count++, n = electrons.count;
      electrons.at = growF32(electrons.at, n * 3); electrons.radius = growF32(electrons.radius, n);
      electrons.at[i * 3] = x; electrons.at[i * 3 + 1] = y; electrons.at[i * 3 + 2] = depth; electrons.radius[i] = radius;
    },
  };
  return frame;
}
