/**
 * The look of the Data model tab's 3D scene: the owner's tuned settings from the green-lit mockup (D-96, "Copy settings" of his fifth review),
 * as constants. No control changes them; a look control ships only when the owner asks for one (F-45 seam, Q9 9c).
 *
 * ## What it prevents
 *
 * The same look value written in two places that drift apart: the scene's geometry, its face colours and its styles read every number from here.
 */

import LOOK_VALUES from './look-defaults.json';
import { KIND_TOKEN } from '../../../core/graph-cloud/kind-palette';

/** The look settings, by the names the mockup's control panel gave them. */
export interface Look {
  /** The placement's points are scaled by this about the centre of the cloud. */
  readonly spread: number;
  /** The depth of a box (the glass slab), px. */
  readonly depth: number;
  /** Card opacity runs linearly from `nearOpacity` at the nearest type box to `farOpacity` at the farthest. */
  readonly nearOpacity: number;
  readonly farOpacity: number;
  /** Glass transparency: 0 is opaque, 1 clear. */
  readonly glass: number;
  /** The glass tint's hue, degrees. */
  readonly tint: number;
  /** One light fixed to the viewer: around (0 from the viewer, positive to the right) and up (0 horizontal), degrees; its strength and the ambient light. */
  readonly lightAround: number;
  readonly lightUp: number;
  readonly lightStrength: number;
  readonly ambient: number;
  /** Perspective strength: the camera distance is `PERSPECTIVE_BASE / perspective`. */
  readonly perspective: number;
  /** Line width, px, and how much a line fades with depth (0 not at all, 1 to nothing at the back). */
  readonly lineWidth: number;
  readonly lineFade: number;
  /** A card whose smallest text would be drawn under this size, px, is scaled up about its centre (at most `TEXT_FLOOR_MAX` times). */
  readonly textFloor: number;
}

/** The values are the owner's, exactly as "Copy settings" gave them, so they stay data (look-defaults.json) and not literals in the source. */
export const LOOK: Look = Object.freeze(LOOK_VALUES);

/** The camera distance at perspective strength 1, px (the placement's own preliminary view uses the same). */
export const PERSPECTIVE_BASE = 2400;

/** A card: its width, its head, one row per declared property (at most `MAX_ROWS`, then one row saying how many are left out), its padding, px. */
export const BOX_W = 208;
export const HEAD_H = 26;
export const ROW_H = 15;
export const MAX_ROWS = 8;
export const BODY_PAD_TOP = 8;
export const BODY_PAD_BOTTOM = 4;
/**
 * A card's height, px, for `bodyRows` body rows (the more line counts as one; never fewer than one). The scene model and the face atlas both
 * size cards with it, so a face texture is never drawn taller or shorter than the box the layout placed.
 */
export const boxHeightOf = (bodyRows: number): number => HEAD_H + BODY_PAD_TOP + Math.max(1, bodyRows) * ROW_H + BODY_PAD_BOTTOM;
/** The smallest text on a card, px, and how far the text floor may scale a card up. The floor aims 4% over itself: text near a card's edge is drawn a little smaller. */
export const MIN_FONT = 11.5;
export const TEXT_FLOOR_MAX = 1.8;
export const TEXT_FLOOR_AIM = 1.04;

/** The opening view: the turn and tilt, degrees, whose framing makes the boxes cover each other least (a turn under `OPEN_MIN_TURN` either way is not tried). */
export const OPEN_TURN_FROM = -45, OPEN_TURN_TO = 45, OPEN_TURN_STEP = 5, OPEN_MIN_TURN = 10;
export const OPEN_TILT_FROM = 6, OPEN_TILT_TO = 40, OPEN_TILT_STEP = 2;
/** The opening framing's zoom stays within these, and leaves this margin on every side of the drawn boxes, px. */
export const OPEN_ZOOM_MIN = 0.5, OPEN_ZOOM_MAX = 1.25;
export const FIT_MARGIN = 28;
/** The framing is refined this many times (each pass rescales by how far the boxes overflow or fall short). */
export const FIT_PASSES = 6;
/** A kind box never fades below this opacity: its colour tells the kinds apart and needs its contrast at the back of the volume too. */
export const KIND_MIN_OPACITY = 0.85;
/**
 * A type box never fades below this opacity: the depth fade runs from `nearOpacity` to `farOpacity` (0 in look-defaults.json) and a box at nothing is
 * neither drawn nor picked, so the farthest type of a space was on no canvas. At this a box is dim at the back of the volume and still there.
 */
export const TYPE_MIN_OPACITY = 0.1;
/** A line keeps at least this share of its opacity for its count label. */
export const LABEL_MIN_SHARE = 0.3;

/** The colour of each kind box (Memories, Chrono, Files): the kind tokens, the colours the Graph tab's cloud draws the same kinds in (kind-palette.ts). */
export const KIND_COLOUR = { facts: KIND_TOKEN[1], chrono: KIND_TOKEN[2], files: KIND_TOKEN[3] } as const;

/** The glass colour: saturation and lightness of the tint, and how much of the glass setting reaches a face's alpha. */
export const TINT_SATURATION = 0.42, TINT_LIGHTNESS = 0.36, GLASS_TO_ALPHA = 0.93;
/** The front pane's alpha: a base and a share that the glass setting takes away. */
export const FRONT_ALPHA_BASE = 0.12, FRONT_ALPHA_GLASS = 0.2;
/** A face that looks away is this much darker and this much more transparent. */
export const AWAY_DARKER = 0.7, AWAY_ALPHA = 0.55;

/** The camera (row C3), as the mockup moves it: degrees of turn and tilt per dragged px, degrees per key press, and the zoom's bounds. */
export const DRAG_DEGREES_PER_PX = 0.25, KEY_STEP_DEGREES = 5;
export const ZOOM_MIN = 0.5, ZOOM_MAX = 2.5;
/** A press that moves the pointer less than this, px, is a click, not a drag. */
export const DRAG_THRESHOLD = 4;
/** One wheel notch (a delta of `WHEEL_NOTCH`) flies the camera `WHEEL_STEP` px along the view centre; a line or a page of delta counts as so many px. */
export const WHEEL_NOTCH = 100, WHEEL_STEP = 160, WHEEL_LINE_PX = 33, WHEEL_PAGE_PX = 400;
/** Ctrl and the wheel zoom by e to the power of minus this times the delta. */
export const WHEEL_ZOOM_RATE = 0.002;
/** The pan stays within these, px; the flight goes back at most `FLY_BACK` and forward at most the camera distance (capped at `FLY_FORWARD_CAP`) plus `FLY_FORWARD_EXTRA`, px. */
export const PAN_LIMIT_X = 1800, PAN_LIMIT_Y = 1300, FLY_BACK = 1500, FLY_FORWARD_CAP = 3600, FLY_FORWARD_EXTRA = 500;
/** How long each eased move takes, ms: the opening turn into the opening view, Home and Reset view, Zoom to fit, a selection's move. */
export const OPEN_MS = 1200, HOME_MS = 400, FIT_MS = 500, FOCUS_MS = 700;

/** The selection (row C4): a line that does not touch the selection keeps this share of its opacity, a box outside the neighbourhood this share. */
export const OTHER_LINE_SHARE = 0.15, OUTSIDE_BOX_SHARE = 0.35;
