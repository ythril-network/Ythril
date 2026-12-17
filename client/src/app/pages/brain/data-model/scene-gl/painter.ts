/**
 * The Data model scene painter (Q-1118, D2 as amended by V1 and V2, the mockup rounds 5-7 and the green-light): draws one numeric frame on one
 * WebGL2 canvas. The scene (scene-3d.component.ts) writes the frame with {@link createSceneFrame}'s methods, hands the same frame to its pick
 * (scene-gl/pick.ts reads `quads`, `segments`, `boxIds` and `lineKeys`), and calls `draw(frame)` at the end of its own frame.
 *
 * Passes, in order: box faces instanced back to front in the frame's box order (each box's quads, then its state bands), a depth pass where a
 * face is at least half opaque, line ribbons instanced and depth tested, their counts from a digit atlas, the lines lit by a hovered box over a
 * dark casing with their counts, then the electrons.
 *
 * ## What it prevents (the forgettable parts live here, not in the scene)
 *
 * - A state mark lost under another: each box state is a band at its own offset outside the front face ({@link BOX_BANDS}): box hover and line
 *   end, search hit, and the keyboard list's focus ring outermost, so the focus ring is drawn whatever else the box shows (V2).
 * - A selection or hover look the pick does not measure: a segment's `selected` (the 1 px wider draw the screen pick widens by) is written by
 *   the frame from its line's state, and every drawn width, opacity and colour role comes from {@link lineLook} and {@link boxLook}, which the
 *   scene's snapshot calls too.
 * - The hover fade read by the pick: the frame's `opacity` stays the rest opacity the pick reads; the 0.82 fade is applied only to what is drawn.
 * - Per-frame garbage: the frame's arrays and the painter's instance arrays grow by doubling and are reused; no string is built per frame.
 * - A false lost state when the canvas leaves: `dispose` removes the context-lost listener before it calls WEBGL_lose_context (V1); it also
 *   stops following forced colours and reduced motion.
 * - Blurred or oversized drawing buffers: the device pixel ratio is capped at {@link MAX_PIXEL_RATIO}.
 * - Hex copies of the theme: colours are the theme's tokens, read again when the frame's theme epoch or forced colours change; under forced
 *   colours the system colours.
 */
import { createGlKit, loseContext, watchContextLost, WebGl2UnavailableError } from '../../../../core/webgl2/gl-kit';
import { BOX_PICK_OPACITY, SELECTED_LINE_PAD_PX, type PickQuads, type PickSegments } from '../../../../core/webgl2/screen-pick';
import { clampedPixelRatio } from '../../../../core/graph-cloud/renderer';
import { ease } from '../../../../core/graph-cloud/camera';
import { KIND_TOKEN_NAME, readFonts, readThemeColours, readTokenColours, systemColourOf, type Colour4 } from '../../../../core/graph-cloud/kind-palette';
import { watchMedia } from '../../../../core/media-query';
import type { FacePage, FaceSlot } from './face-texture';
import type { ScenePickFrame } from './pick';
import {
  COUNT_ATTR, COUNT_FRAGMENT, COUNT_VERTEX, DOT_ATTR, DOT_FRAGMENT, DOT_VERTEX, LINE_ATTR, LINE_FRAGMENT, LINE_VERTEX, MAX_FACE_PAGES,
  QUAD_ATTR, QUAD_FLAT, QUAD_FRAGMENT, QUAD_FRONT, QUAD_PLANE, QUAD_RING, QUAD_VERTEX,
} from './painter-shaders';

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
/** The selected box's front border, and a line end's front border, CSS px (scene-3d.styles.ts .card.sel, .card.end). */
const SEL_BORDER_PX = 1.5, END_BORDER_PX = 1, DASHED_BORDER_PX = 1, SELF_RING_PX = 1;
/** The undeclared and endpoint boxes' dashed border is the warning colour at this opacity (scene-3d.styles.ts:33). */
const DASHED_AMBER_OPACITY = 0.6;
/** A count's plate is the background at this opacity (scene-3d.styles.ts .lbl). */
const COUNT_PLATE_OPACITY = 0.8;

/** Box states: the frame's `boxes.state` bits. */
export const BOX_SEL = 1, BOX_END = 2, BOX_HIT = 4, BOX_HIT_CURRENT = 8, BOX_FOCUSED = 16, BOX_HOVER = 32, BOX_JOINED = 64, BOX_UNDECLARED = 128,
  BOX_KIND = 256;
/** Line states: the frame's `lines.state` bits. SEL: joined to the selected box, or the selected line. LIT: joined to the hovered box. */
export const LINE_SEL = 1, LINE_HOVER = 2, LINE_LIT = 4, LINE_PULSE = 8;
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
const growF32 = (a: Float32Array, need: number): Float32Array => grown(a, need, (n) => new Float32Array(n));
const growI32 = (a: Int32Array, need: number): Int32Array => grown(a, need, (n) => new Int32Array(n));
const growU8 = (a: Uint8Array, need: number): Uint8Array => grown(a, need, (n) => new Uint8Array(n));
const growU16 = (a: Uint16Array, need: number): Uint16Array => grown(a, need, (n) => new Uint16Array(n));

/** The box quads: the screen pick's (owner = box index, 12 corner numbers, rest opacity, size and radius) plus their part, fill and atlas slot. */
export interface FrameQuads extends PickQuads {
  shape: Float32Array;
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
/** The line segments: the screen pick's (owner = line index, ends, rest width, selected) plus the opacity each is drawn at. */
export interface FrameSegments extends PickSegments { opacity: Float32Array }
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

const START = 64;

/** An empty frame whose arrays grow as it is written and are kept between frames. */
export function createSceneFrame(): SceneFrame {
  const quads: FrameQuads = { count: 0, owner: new Int32Array(START), corners: new Float32Array(START * 12), opacity: new Float32Array(START), shape: new Float32Array(START * 3), part: new Uint8Array(START), fill: new Float32Array(START * 4), uv: new Float32Array(START * 4), page: new Uint8Array(START) };
  const segments: FrameSegments = { count: 0, owner: new Int32Array(START), ends: new Float32Array(START * 6), width: new Float32Array(START), selected: new Uint8Array(START), opacity: new Float32Array(START) };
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
      quads.shape = growF32(quads.shape, n * 3); quads.part = growU8(quads.part, n); quads.fill = growF32(quads.fill, n * 4);
      quads.uv = growF32(quads.uv, n * 4); quads.page = growU8(quads.page, n);
      quads.owner[i] = b;
      for (let k = 0; k < 12; k++) quads.corners[i * 12 + k] = corners[at + k] ?? 0;
      quads.opacity[i] = opacity;
      quads.shape[i * 3] = width; quads.shape[i * 3 + 1] = height; quads.shape[i * 3 + 2] = radius;
      quads.part[i] = part;
      for (let k = 0; k < 4; k++) quads.fill[i * 4 + k] = fill[k] ?? 0;
      quads.uv[i * 4] = slot?.u0 ?? 0; quads.uv[i * 4 + 1] = slot?.v0 ?? 0; quads.uv[i * 4 + 2] = slot?.u1 ?? 0; quads.uv[i * 4 + 3] = slot?.v1 ?? 0;
      quads.page[i] = slot?.page ?? 0;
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
      segments.selected = growU8(segments.selected, n); segments.opacity = growF32(segments.opacity, n);
      segments.owner[i] = line;
      const e = segments.ends, o = i * 6;
      e[o] = ax; e[o + 1] = ay; e[o + 2] = ad; e[o + 3] = bx; e[o + 4] = by; e[o + 5] = bd;
      segments.width[i] = restPx;
      // the screen pick widens a selected segment as the painter draws it: the bit follows the line's state, so no caller can drop it
      segments.selected[i] = (lines.state[line] ?? 0) & LINE_SEL ? 1 : 0;
      segments.opacity[i] = opacity;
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

// ---- colours

interface Colours { accent: Colour4; hover: Colour4; warning: Colour4; text: Colour4; muted: Colour4; bg: Colour4; kinds: Colour4[] }

/** The theme tokens by role; the system colour each takes under forced colours or when the page does not resolve it is kind-palette.ts's `systemColourOf`. */
const ROLES: readonly (readonly [role: string, token: string])[] = [
  ['accent', '--accent'], ['hover', '--graph-edge-hover'], ['warning', '--warning'], ['text', '--text-secondary'], ['muted', '--text-muted'],
  ['bg', '--bg-primary'], ['facts', KIND_TOKEN_NAME[1]!], ['chrono', KIND_TOKEN_NAME[2]!], ['files', KIND_TOKEN_NAME[3]!],
];
/** What a colour is when neither the token nor the system colour resolves (a page with no styles): light text on a dark ground. */
const UNRESOLVED_TEXT: Colour4 = [0.6, 0.6, 0.6, 1], UNRESOLVED_GROUND: Colour4 = [0, 0, 0, 1];
/** A custom property no page defines: `var(<it>, Highlight)` resolves to the system colour through readTokenColours's own probe. */
const SYSTEM_VIA = '--ythril-scene-system-colour';
const systemVia = (token: string): string => `${SYSTEM_VIA}, ${systemColourOf(token)}`;

function readColours(forced: boolean): Colours {
  const tokens = readThemeColours(ROLES.map((r) => r[1]), forced);
  const system = readTokenColours([...new Set(ROLES.map((r) => systemVia(r[1])))]);
  const of = (role: readonly [string, string]): Colour4 => {
    const c = tokens.get(role[1]) ?? system.get(systemVia(role[1])) ?? null;
    if (c) return [c.r, c.g, c.b, c.a];
    return role[0] === 'bg' ? UNRESOLVED_GROUND : UNRESOLVED_TEXT;
  };
  const [accent, hover, warning, text, muted, bg, facts, chrono, files] = ROLES.map(of) as Colour4[];
  return { accent: accent!, hover: hover!, warning: warning!, text: text!, muted: muted!, bg: bg!, kinds: [text!, facts!, chrono!, files!] };
}

// ---- the painter

export interface ScenePainter {
  /** Draw `frame`; true while the painter needs another frame (the pulse or the hover fade still moving). */
  draw(frame: SceneFrame): boolean;
  /** The scene's size in CSS px and the device pixel ratio (capped by `clampedPixelRatio`). */
  resize(view: { width: number; height: number }, ratio: number): void;
  /** Stop listening, release every GPU object and give the context back. */
  dispose(): void;
}

const CONTEXT_OPTIONS: WebGLContextAttributes = Object.freeze({ antialias: true, premultipliedAlpha: false, alpha: false, powerPreference: 'high-performance' });
const QUAD_CORNERS = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
const RIBBON_CORNERS = new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]);
/** Floats per instance of each batch, and each attribute's location and size, in the order they lie in an instance. */
const QUAD_LAYOUT: readonly (readonly [number, number])[] = [
  [QUAD_ATTR.c0, 3], [QUAD_ATTR.c1, 3], [QUAD_ATTR.c2, 3], [QUAD_ATTR.c3, 3], [QUAD_ATTR.fill, 4], [QUAD_ATTR.border, 4], [QUAD_ATTR.look, 4],
  [QUAD_ATTR.shape, 4], [QUAD_ATTR.uv, 4], [QUAD_ATTR.ring, 2],
];
const LINE_LAYOUT: readonly (readonly [number, number])[] = [[LINE_ATTR.a, 3], [LINE_ATTR.b, 3], [LINE_ATTR.colour, 4], [LINE_ATTR.width, 2]];
const COUNT_LAYOUT: readonly (readonly [number, number])[] = [[COUNT_ATTR.at, 3], [COUNT_ATTR.value, 4], [COUNT_ATTR.colour, 3]];
const DOT_LAYOUT: readonly (readonly [number, number])[] = [[DOT_ATTR.at, 3], [DOT_ATTR.size, 2]];
/** The digit strip: the count font (scene-3d.styles.ts .lbl, 11 px mono), the cell height, the scale it is drawn at, and the most digits drawn. */
const COUNT_FONT_PX = 11, COUNT_CELL_H = 15, DIGIT_SCALE = 3, MAX_DIGITS = 9;
const DIGITS_UNIT = MAX_FACE_PAGES;
const FORCED_QUERY = '(forced-colors: active)', REDUCED_QUERY = '(prefers-reduced-motion: reduce)';

interface Batch { readonly vao: WebGLVertexArrayObject; readonly buffer: WebGLBuffer; readonly floats: number; data: Float32Array; count: number; bytes: number }

/** The painter of the scene's canvas. Throws {@link WebGl2UnavailableError} when the canvas gives no WebGL2 or the GPU will not build its shaders. */
export function createScenePainter(canvas: HTMLCanvasElement, onContextLost: () => void): ScenePainter {
  const gl = canvas.getContext('webgl2', CONTEXT_OPTIONS) as WebGL2RenderingContext | null;
  if (!gl) throw new WebGl2UnavailableError('no-context', 'the canvas gave no webgl2 context');
  const kit = createGlKit(gl);

  const batch = (layout: readonly (readonly [number, number])[], corners: Float32Array): Batch => {
    const floats = layout.reduce((s, [, n]) => s + n, 0);
    const vao = kit.vertexArray();
    kit.buffer(QUAD_ATTR.corner, corners, 2);
    const data = new Float32Array(START * floats);
    const first = layout[0]!;
    const buffer = kit.buffer(first[0], data, first[1], 1);
    let off = 0;
    for (const [loc, n] of layout) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, n, gl.FLOAT, false, floats * 4, off * 4);
      gl.vertexAttribDivisor(loc, 1);
      off += n;
    }
    gl.bindVertexArray(null);
    return { vao, buffer, floats, data, count: 0, bytes: data.byteLength };
  };
  const build = () => {
    const quadProgram = kit.program(QUAD_VERTEX, QUAD_FRAGMENT), lineProgram = kit.program(LINE_VERTEX, LINE_FRAGMENT);
    const countProgram = kit.program(COUNT_VERTEX, COUNT_FRAGMENT), dotProgram = kit.program(DOT_VERTEX, DOT_FRAGMENT);
    return {
      quadProgram, lineProgram, countProgram, dotProgram,
      quads: batch(QUAD_LAYOUT, QUAD_CORNERS), rest: batch(LINE_LAYOUT, RIBBON_CORNERS), lit: batch(LINE_LAYOUT, RIBBON_CORNERS),
      restCounts: batch(COUNT_LAYOUT, QUAD_CORNERS), litCounts: batch(COUNT_LAYOUT, QUAD_CORNERS), dots: batch(DOT_LAYOUT, QUAD_CORNERS),
    };
  };
  let built: ReturnType<typeof build>;
  try { built = build(); } catch (e) { kit.release(); throw e; }
  const { quadProgram, lineProgram, countProgram, dotProgram, quads: Q, rest: L, lit: L2, restCounts: C, litCounts: C2, dots: D } = built;
  const uniform = (p: WebGLProgram, name: string): WebGLUniformLocation | null => gl.getUniformLocation(p, name);
  const U = {
    quad: { view: uniform(quadProgram, 'uView'), dist: uniform(quadProgram, 'uDist'), depth: uniform(quadProgram, 'uDepthScale'), depthPass: uniform(quadProgram, 'uDepthPass'), pages: [0, 1, 2, 3].map((p) => uniform(quadProgram, `uPage${p}`)) },
    line: { view: uniform(lineProgram, 'uView'), dist: uniform(lineProgram, 'uDist'), depth: uniform(lineProgram, 'uDepthScale') },
    count: { view: uniform(countProgram, 'uView'), dist: uniform(countProgram, 'uDist'), depth: uniform(countProgram, 'uDepthScale'), cell: uniform(countProgram, 'uCell'), digits: uniform(countProgram, 'uDigits'), digU: uniform(countProgram, 'uDigU'), plate: uniform(countProgram, 'uPlate') },
    dot: { view: uniform(dotProgram, 'uView'), dist: uniform(dotProgram, 'uDist'), depth: uniform(dotProgram, 'uDepthScale'), accent: uniform(dotProgram, 'uAccent') },
  };

  let destroyed = false, lost = false;
  let cssW = Math.max(1, canvas.width), cssH = Math.max(1, canvas.height);
  // the browser took the context away: nothing more is drawn, and the scene is told (it shows the lost state)
  const unwatchLost = watchContextLost(canvas, () => { lost = true; onContextLost(); });
  let forced = false, reduced = false, coloursFor = Number.NaN, colours: Colours | null = null;
  const forcedWatch = watchMedia(FORCED_QUERY, (m) => { forced = m; coloursFor = Number.NaN; });
  const reducedWatch = watchMedia(REDUCED_QUERY, (m) => { reduced = m; });
  forced = forcedWatch.matches; reduced = reducedWatch.matches;

  // the atlas pages as uploaded: texture and version, by page index
  const pageTextures: (WebGLTexture | null)[] = new Array<WebGLTexture | null>(MAX_FACE_PAGES).fill(null);
  const pageVersions = new Float64Array(MAX_FACE_PAGES).fill(-1);
  const pageCanvases: (HTMLCanvasElement | null)[] = new Array<HTMLCanvasElement | null>(MAX_FACE_PAGES).fill(null);
  let digits: { texture: WebGLTexture; cellW: number; width: number } | null = null;
  // the digit strip is drawn in the mono font as it is when the first count is drawn: the fonts finishing loading make it stale (drawn again, on the same texture)
  let digitsStale = false;
  const onFonts = (): void => { digitsStale = true; };
  const fontSet = (document as Document & { fonts?: EventTarget }).fonts;
  fontSet?.addEventListener('loadingdone', onFonts);
  // the share of the hover fade run in the frame being drawn
  let fade = 0;
  const look: LineLook = { width: 0, opacity: 0, colour: 'rest' };
  const boxL: BoxLook = { opacity: 0, border: 0 };

  const upload = (b: Batch): void => {
    gl.bindBuffer(gl.ARRAY_BUFFER, b.buffer);
    if (b.data.byteLength > b.bytes) { b.bytes = b.data.byteLength; gl.bufferData(gl.ARRAY_BUFFER, b.bytes, gl.DYNAMIC_DRAW); }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, b.data, 0, b.count * b.floats);
  };
  /** The offset of a new instance in `b.data`, grown as needed; read `b.data` after this call. */
  const slot = (b: Batch): number => { const o = b.count * b.floats; b.data = growF32(b.data, o + b.floats); b.count++; return o; };
  const texParams = (): void => {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };
  const uploadImage = (source: HTMLCanvasElement): void => {
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    texParams();
  };
  const uploadPages = (pages: readonly FacePage[]): void => {
    const n = Math.min(pages.length, MAX_FACE_PAGES);
    for (let p = 0; p < n; p++) {
      const page = pages[p]!;
      if (pageVersions[p] === page.version && pageCanvases[p] === page.canvas) continue;
      gl.activeTexture(gl.TEXTURE0 + p);
      const t = pageTextures[p] ?? kit.texture();
      pageTextures[p] = t;
      gl.bindTexture(gl.TEXTURE_2D, t);
      uploadImage(page.canvas);
      pageVersions[p] = page.version; pageCanvases[p] = page.canvas;
    }
  };
  /** The digits 0-9 in one strip, drawn once by a 2D context when the first count is drawn. */
  const digitStrip = (): { texture: WebGLTexture; cellW: number; width: number } => {
    if (digits && !digitsStale) return digits;
    digitsStale = false;
    const strip = document.createElement('canvas'), ctx = strip.getContext('2d');
    if (!ctx) throw new WebGl2UnavailableError('no-2d', 'the browser gave no 2D context to draw the line counts with');
    const mono = readFonts().mono;
    ctx.font = `${COUNT_FONT_PX}px ${mono}`;
    const cellW = Math.ceil((ctx.measureText('0').width || COUNT_FONT_PX * 0.6) * 100) / 100;
    strip.width = Math.ceil((cellW + 2) * DIGIT_SCALE * 10); strip.height = Math.ceil(COUNT_CELL_H * DIGIT_SCALE);
    const cellPx = strip.width / 10;
    ctx.font = `${COUNT_FONT_PX * DIGIT_SCALE}px ${mono}`; ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle';
    for (let d = 0; d < 10; d++) ctx.fillText(String(d), d * cellPx + DIGIT_SCALE, strip.height / 2 + 0.5 * DIGIT_SCALE);
    gl.activeTexture(gl.TEXTURE0 + DIGITS_UNIT);
    let texture = digits?.texture;
    if (texture) gl.bindTexture(gl.TEXTURE_2D, texture); else texture = kit.texture();
    uploadImage(strip);
    digits = { texture, cellW, width: strip.width };
    return digits;
  };

  const colourOf = (role: LineLook['colour'], kind: number, c: Colours): Colour4 => (role === 'hover' ? c.hover : role === 'accent' ? c.accent : c.kinds[kind] ?? c.text);
  const digitCount = (v: number): number => { let n = 1, p = 10; while (n < MAX_DIGITS && v >= p) { n++; p *= 10; } return n; };

  /** A quad instance of the box batch. */
  const putQuad = (corners: Float32Array, at: number, fill: Colour4 | null, fillAt: Float32Array | null, fillI: number, border: Colour4 | null, borderAlpha: number,
    radius: number, borderPx: number, sheen: number, mode: number, w: number, h: number, opacity: number, dashed: boolean, uv: Float32Array | null, uvI: number, ring: number, page: number): void => {
    const o = slot(Q), d = Q.data;
    for (let k = 0; k < 12; k++) d[o + k] = corners[at + k]!;
    for (let k = 0; k < 4; k++) d[o + 12 + k] = fillAt ? fillAt[fillI + k]! : fill ? fill[k]! : 0;
    for (let k = 0; k < 3; k++) d[o + 16 + k] = border ? border[k]! : 0;
    d[o + 19] = border ? borderAlpha : 0;
    d[o + 20] = radius; d[o + 21] = borderPx; d[o + 22] = sheen; d[o + 23] = mode;
    d[o + 24] = w; d[o + 25] = h; d[o + 26] = opacity; d[o + 27] = dashed ? 1 : 0;
    for (let k = 0; k < 4; k++) d[o + 28 + k] = uv ? uv[uvI + k]! : 0;
    d[o + 32] = ring; d[o + 33] = page;
  };
  const band = (f: SceneFrame, b: number, colour: Colour4, offset: number, width: number, dashed: boolean): void => {
    const s = f.boxes.size;
    putQuad(f.boxes.front, b * 12, null, null, 0, colour, colour[3], s[b * 3 + 2]!, width, 0, QUAD_RING, s[b * 3]!, s[b * 3 + 1]!, 1, dashed, null, 0, offset, 0);
  };

  const fillBoxes = (f: SceneFrame, c: Colours): void => {
    const q = f.quads, bx = f.boxes;
    Q.count = 0;
    for (let b = 0; b < bx.count; b++) {
      const state = bx.state[b]!, kindColour = c.kinds[bx.kind[b]!] ?? c.muted;
      for (let i = bx.first[b]!; i < bx.end[b]!; i++) {
        const shown = boxLook(state, q.opacity[i]!, fade, boxL).opacity;
        if (shown < BOX_PICK_OPACITY) continue;
        const part = q.part[i]!, w = q.shape[i * 3]!, h = q.shape[i * 3 + 1]!, r = q.shape[i * 3 + 2]!;
        if (part === FACE_PLANE) {
          putQuad(q.corners, i * 12, null, q.fill, i * 4, null, 0, r, 0, 0, QUAD_PLANE, w, h, shown, false, q.uv, i * 4, 0, q.page[i]!);
        } else if (part === FACE_FRONT) {
          const sel = (state & BOX_SEL) !== 0, end = (state & BOX_END) !== 0, kind = (state & BOX_KIND) !== 0, amber = (state & BOX_UNDECLARED) !== 0;
          const border = sel ? c.accent : end ? c.hover : amber ? c.warning : kind ? kindColour : null;
          const alpha = sel || end || kind ? 1 : DASHED_AMBER_OPACITY;
          const px = sel ? SEL_BORDER_PX : end ? END_BORDER_PX : border ? DASHED_BORDER_PX : 0;
          putQuad(q.corners, i * 12, null, q.fill, i * 4, border, alpha, r, px, kind ? 0 : f.sheen, QUAD_FRONT, w, h, shown, !sel && !end && border !== null, null, 0, 0, 0);
        } else if (part === FACE_SELF) {
          putQuad(q.corners, i * 12, null, null, 0, state & BOX_SEL ? c.accent : c.text, 1, r, SELF_RING_PX, 0, QUAD_FRONT, w, h, shown, false, null, 0, 0, 0);
        } else {
          putQuad(q.corners, i * 12, null, q.fill, i * 4, null, 0, r, 0, 0, QUAD_FLAT, w, h, shown, false, null, 0, 0, 0);
        }
      }
      // the state bands, each at its own offset; drawn even round a box faded out, so every marked box shows where it is
      if (state & BOX_HOVER) band(f, b, c.hover, BOX_BANDS.hover.offset, BOX_BANDS.hover.width, false);
      else if (state & BOX_JOINED) band(f, b, c.hover, BOX_BANDS.joined.offset, BOX_BANDS.joined.width, false);
      if (state & BOX_END) band(f, b, c.hover, BOX_BANDS.end.offset, BOX_BANDS.end.width, false);
      if (state & BOX_HIT_CURRENT) band(f, b, c.warning, BOX_BANDS.hitCurrent.offset, BOX_BANDS.hitCurrent.width, false);
      else if (state & BOX_HIT) band(f, b, c.warning, BOX_BANDS.hit.offset, BOX_BANDS.hit.width, true);
      if (state & BOX_FOCUSED) band(f, b, c.accent, BOX_BANDS.focus.offset, BOX_BANDS.focus.width, false);
    }
  };

  const putLine = (b: Batch, e: Float32Array, i: number, col: Colour4, alpha: number, width: number, pad: number): void => {
    const o = slot(b), d = b.data;
    for (let k = 0; k < 6; k++) d[o + k] = e[i * 6 + k]!;
    d[o + 6] = col[0]; d[o + 7] = col[1]; d[o + 8] = col[2]; d[o + 9] = alpha; d[o + 10] = width; d[o + 11] = pad;
  };
  const fillLines = (f: SceneFrame, c: Colours, pulse: number): void => {
    const s = f.segments, lines = f.lines;
    L.count = 0; L2.count = 0;
    // resting lines, then the hovered line over them; the casing of every lit line, then the lit lines, in their own later batch
    for (let pass = 0; pass < 4; pass++) {
      for (let i = 0; i < s.count; i++) {
        const l = s.owner[i]!, state = lines.state[l]!;
        const hovered = (state & LINE_HOVER) !== 0, lit = !hovered && (state & LINE_LIT) !== 0;
        if ((pass === 0 && (hovered || lit)) || (pass === 1 && !hovered) || (pass >= 2 && !lit)) continue;
        lineLook(state, s.width[i]!, s.opacity[i]!, pulse, look);
        if (pass === 2) putLine(L2, s.ends, i, c.bg, LIT_CASE_OPACITY * look.opacity, look.width, 2 * LIT_CASE_PX);
        else putLine(pass === 3 ? L2 : L, s.ends, i, colourOf(look.colour, lines.kind[l]!, c), look.opacity, look.width, 0);
      }
    }
  };
  const fillCounts = (f: SceneFrame, c: Colours): void => {
    const n = f.counts;
    C.count = 0; C2.count = 0;
    for (let i = 0; i < n.count; i++) {
      const l = n.line[i]!, state = f.lines.state[l] ?? 0, lit = (state & (LINE_LIT | LINE_HOVER)) === LINE_LIT;
      lineLook(state, 1, n.opacity[i]!, 1, look);
      const col = colourOf(look.colour, f.lines.kind[l] ?? 0, c), b = lit ? C2 : C;
      const o = slot(b), d = b.data, v = Math.max(0, Math.round(n.value[i]!));
      d[o] = n.at[i * 3]!; d[o + 1] = n.at[i * 3 + 1]!; d[o + 2] = n.at[i * 3 + 2]!;
      d[o + 3] = v; d[o + 4] = digitCount(v); d[o + 5] = n.scale[i]!; d[o + 6] = look.opacity;
      d[o + 7] = col[0]; d[o + 8] = col[1]; d[o + 9] = col[2];
    }
  };
  const fillDots = (f: SceneFrame): void => {
    const e = f.electrons;
    D.count = 0;
    for (let i = 0; i < e.count; i++) {
      const o = slot(D), d = D.data;
      d[o] = e.at[i * 3]!; d[o + 1] = e.at[i * 3 + 1]!; d[o + 2] = e.at[i * 3 + 2]!; d[o + 3] = e.radius[i]!; d[o + 4] = 1;
    }
  };

  /** Whether a box of the frame is hovered: the others' fade runs while one is. */
  const hoverIn = (f: SceneFrame): boolean => {
    for (let b = 0; b < f.boxes.count; b++) if (f.boxes.state[b]! & BOX_HOVER) return true;
    return false;
  };

  const common = (u: { view: WebGLUniformLocation | null; dist: WebGLUniformLocation | null; depth: WebGLUniformLocation | null }, f: SceneFrame): void => {
    gl.uniform2f(u.view, cssW, cssH); gl.uniform1f(u.dist, Math.max(f.dist, 1e-3)); gl.uniform1f(u.depth, 1 / Math.max(f.depthFar, 1e-3));
  };
  const drawBatch = (b: Batch): void => { upload(b); gl.bindVertexArray(b.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, b.count); };
  const drawCounts = (b: Batch, f: SceneFrame, c: Colours): void => {
    if (!b.count) return;
    const strip = digitStrip();
    gl.useProgram(countProgram); common(U.count, f);
    gl.activeTexture(gl.TEXTURE0 + DIGITS_UNIT); gl.bindTexture(gl.TEXTURE_2D, strip.texture);
    gl.uniform1i(U.count.digits, DIGITS_UNIT);
    gl.uniform2f(U.count.cell, strip.cellW, COUNT_CELL_H);
    const cellPx = strip.width / 10;
    gl.uniform3f(U.count.digU, cellPx / strip.width, DIGIT_SCALE / strip.width, (strip.cellW * DIGIT_SCALE) / strip.width);
    gl.uniform4f(U.count.plate, c.bg[0], c.bg[1], c.bg[2], COUNT_PLATE_OPACITY);
    drawBatch(b);
  };

  return {
    draw(f: SceneFrame): boolean {
      if (destroyed || lost) return false;
      if (!colours || coloursFor !== f.themeEpoch) { colours = readColours(forced); coloursFor = f.themeEpoch; }
      const c = colours;
      uploadPages(f.pages);
      const pulse = pulseShare(f.now, f.pulseSince, f.pulseStoppedAt, reduced);
      const hovered = hoverIn(f);
      fade = hovered ? hoverFadeShare(f.now, f.hoverSince, reduced) : 0;
      fillBoxes(f, c); fillLines(f, c, pulse); fillCounts(f, c); fillDots(f);

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(c.bg[0], c.bg[1], c.bg[2], 1); gl.clearDepth(1); gl.depthMask(true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (Q.count) {
        // 1. the box faces far to near, 2. their depth where a face is at least half opaque
        gl.useProgram(quadProgram); common(U.quad, f);
        for (let p = 0; p < MAX_FACE_PAGES; p++) {
          gl.activeTexture(gl.TEXTURE0 + p); gl.bindTexture(gl.TEXTURE_2D, pageTextures[p] ?? null); gl.uniform1i(U.quad.pages[p] ?? null, p);
        }
        gl.uniform1f(U.quad.depthPass, 0);
        gl.disable(gl.DEPTH_TEST); gl.depthMask(false);
        drawBatch(Q);
        gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true); gl.colorMask(false, false, false, false);
        gl.uniform1f(U.quad.depthPass, 1);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, Q.count);
        gl.colorMask(true, true, true, true);
      }
      // 3. lines, 4. their counts, 5. the hovered box's lines and counts over every resting count, 6. electrons: depth tested against the boxes
      gl.enable(gl.DEPTH_TEST); gl.depthMask(false); gl.depthFunc(gl.LEQUAL);
      if (L.count) { gl.useProgram(lineProgram); common(U.line, f); drawBatch(L); }
      drawCounts(C, f, c);
      if (L2.count) { gl.useProgram(lineProgram); common(U.line, f); drawBatch(L2); }
      drawCounts(C2, f, c);
      if (D.count) { gl.useProgram(dotProgram); common(U.dot, f); gl.uniform3f(U.dot.accent, c.accent[0], c.accent[1], c.accent[2]); drawBatch(D); }
      gl.bindVertexArray(null);

      return pulseActive(f.now, f.pulseSince, f.pulseStoppedAt, reduced) || (hovered && fade < 1);
    },
    resize(view: { width: number; height: number }, ratio: number): void {
      if (destroyed) return;
      const r = clampedPixelRatio(ratio);
      cssW = Math.max(1, view.width); cssH = Math.max(1, view.height);
      canvas.width = Math.round(cssW * r); canvas.height = Math.round(cssH * r);
      gl.viewport(0, 0, canvas.width, canvas.height);
    },
    dispose(): void {
      if (destroyed) return;
      destroyed = true;
      // the listener goes first: losing the context ourselves must not read as the browser taking it (V1)
      unwatchLost();
      fontSet?.removeEventListener('loadingdone', onFonts);
      forcedWatch.stop();
      reducedWatch.stop();
      kit.release();
      loseContext(gl);
    },
  };
}
