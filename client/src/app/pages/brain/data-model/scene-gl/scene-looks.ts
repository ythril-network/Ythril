/**
 * The Data model scene's looks (Q-1118): the box and line state bits, the looks every drawn width, opacity and band comes from, the pulse and
 * hover-fade clocks, and the front-face rectangle read from a frame.
 *
 * What it prevents: the scene's own chunk carrying the frame it only writes while a painter draws. The scene reads looks and states from these
 * alone; the numeric frame, its writer and the pick (scene-frame.ts, frame-writer.ts, pick.ts) are in the lazy chunk with the painter
 * (scene-gl-modules.ts), so the data-model-tab chunk stays under its budget (client/angular.json). scene-frame.ts re-exports all of this, so
 * the painter's callers and specs keep one place to import from.
 */
import { BOX_PICK_OPACITY, SELECTED_LINE_PAD_PX } from '../../../../core/webgl2/screen-pick';
import { ease } from '../../../../core/graph-cloud/camera';

/** The theme token of a line joined to the hovered box: its own colour, so the Graph page and the phone view, which read the hover token, keep theirs (D4-5). */
export const LIT_LINE_TOKEN = '--graph-edge-lit';
/** A hovered line: its rest width times this (round 3). */
export const HOVER_WIDTH = 1.4;
/**
 * A line joined to the hovered box (round 5): this times rest width, never under the floor, at least this opacity, over a dark casing. The core is
 * drawn at full strength: at 0.9 it read 2.98:1 against a bluish face beside a hovered hub, and the owner chose full strength over a lighter blue
 * (Q-1120, 2026-12-18).
 */
export const LIT_WIDTH = 1.25, LIT_MIN_PX = 1.6, LIT_MIN_OPACITY = 1, LIT_CASE_PX = 2, LIT_CASE_OPACITY = 0.85;
/** Box hover (round 6): the hovered box's band and its joined boxes' band, CSS px; the rest fade to this share of their opacity over the time. */
export const MARK_SELF_PX = 2, MARK_JOINED_PX = 1, HOVER_FADE = 0.82, HOVER_FADE_MS = 150;
/** The pulse of the picked box's lines until the first routed result is drawn (round 7): period, depth, ease back (over PULSE_OUT_MS, as an ease-out of this power). */
export const PULSE_MS = 1000, PULSE_DEPTH = 0.3, PULSE_OUT_MS = 200, PULSE_OUT_POWER = 3;
/** The selection's lines are drawn this much wider (green-light); the screen pick measures them at the same width. */
export const SELECTED_PAD_PX = SELECTED_LINE_PAD_PX;

/** A box quad's part, as the scene writes it: a side face, the face plane with its atlas text, the front glass, the self-join ring (here, not in scene-frame.ts, so the hook reads a plane's width without the lazy chunk). */
export const FACE_SIDE = 0, FACE_PLANE = 1, FACE_FRONT = 2, FACE_SELF = 3;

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
export const lineLayer = (state: number): number => (state & LINE_HOVER ? LAYER_HOVER : state & LINE_LIT ? LAYER_LIT : LAYER_REST);
/** The layers of {@link lineLayer}, in drawing order. */
export const LAYER_REST = 0, LAYER_HOVER = 1, LAYER_LIT = 2;

/** How a line is drawn now. */
export interface LineLook { width: number; opacity: number; colour: 'rest' | 'accent' | 'lit' }
/** How a box is drawn now: its opacity (the hover fade included) and its hover band, CSS px (0 for none). */
export interface BoxLook { opacity: number; border: number }

/**
 * The look of a line in `state` at rest width `restPx` and opacity `opacity`, the pulse at `pulse` (1 when none): written into `out`.
 * A hovered line: the lit colour, 1.4x, and never narrower than it is drawn unhovered (a line of the selection is 1 px wider there, so a thin one is
 * drawn at rest plus that pad when it is hovered: the screen pick measures the drawn width, and hovering must not leave the pointer off the line).
 * A line joined to the hovered box: the lit colour, 1.25x and at least 1.6 px, fully opaque, not pulsing. A line of the selection: the accent,
 * 1 px wider. A line of the picked box pulses.
 */
export function lineLook(state: number, restPx: number, opacity: number, pulse: number, out: LineLook): LineLook {
  const sel = (state & LINE_SEL) !== 0;
  if (state & LINE_HOVER) { out.width = Math.max(restPx * HOVER_WIDTH, sel ? restPx + SELECTED_PAD_PX : 0); out.opacity = opacity; out.colour = 'lit'; return out; }
  if (state & LINE_LIT) { out.width = Math.max(restPx * LIT_WIDTH, LIT_MIN_PX); out.opacity = Math.max(opacity, LIT_MIN_OPACITY); out.colour = 'lit'; return out; }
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
  return from + (1 - from) * (1 - (1 - Math.max(u, 0)) ** PULSE_OUT_POWER);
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

/**
 * The rectangle a box's front face covers on the scene, CSS px, read from the frame's corners for box `b`. It asks of the frame only its front
 * corners, so this module names no type of scene-frame.ts, which imports it (an import each way is a cycle).
 */
export function frontRect(f: { readonly boxes: { readonly front: Float32Array } }, b: number): { x: number; y: number; w: number; h: number } {
  const c = f.boxes.front, o = b * 12;
  const xs = [c[o]!, c[o + 3]!, c[o + 6]!, c[o + 9]!], ys = [c[o + 1]!, c[o + 4]!, c[o + 7]!, c[o + 10]!];
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
