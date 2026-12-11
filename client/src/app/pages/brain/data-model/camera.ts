/**
 * How the Data model tab's 3D camera moves (D-96, row C3), as the green-lit mockup moves it: a turntable with no limit on either axis, a pan, a
 * flight along the view centre, a zoom within its bounds, key steps, the eased move between two cameras, and the framing that fits the drawn boxes.
 *
 * ## What it answers
 *
 * Each function takes a camera and gives the next one. Angles are unwrapped degrees: two whole turns of dragging are two whole turns, and a target
 * is reached by the shorter way round (`towards`). `fitCamera` frames every drawn box from the current turn and tilt with the fit margin.
 *
 * ## What it prevents
 *
 * A camera the component moves by hand in each handler, so one door (a key, a drag, a button) clamps the zoom and another does not: every move
 * goes through `limited`, which keeps the zoom, the pan and the flight inside their bounds.
 */
import { HALF, clamp, type Vec3 } from './vec3';
import {
  DRAG_DEGREES_PER_PX, FLY_BACK, FLY_FORWARD_CAP, FLY_FORWARD_EXTRA, KEY_STEP_DEGREES, PAN_LIMIT_X, PAN_LIMIT_Y, WHEEL_LINE_PX, WHEEL_NOTCH,
  WHEEL_PAGE_PX, WHEEL_STEP, WHEEL_ZOOM_RATE, ZOOM_MAX, ZOOM_MIN,
} from './look-defaults';
import { DIST, framing, type Camera, type Viewport } from './scene-geometry';

const RAD = Math.PI / 180;
const FULL_TURN = 360;
/** WheelEvent.deltaMode: the delta counts lines, or pages. */
const DOM_DELTA_LINE = 1, DOM_DELTA_PAGE = 2;
/** The easing's turning point and its cubic shape, as the mockup eases. */
const EASE_CUBE = 4, EASE_SPAN = 2, EASE_POWER = 3;

/** One press of a zoom key multiplies the zoom by this, or divides it (the green-lit mockup's step). */
const KEY_ZOOM_STEP = 1.15;
const ZOOM_KEYS: Readonly<Record<string, number>> = { '+': KEY_ZOOM_STEP, '=': KEY_ZOOM_STEP, '-': 1 / KEY_ZOOM_STEP, _: 1 / KEY_ZOOM_STEP };

const flyForward = (): number => Math.min(DIST, FLY_FORWARD_CAP) + FLY_FORWARD_EXTRA;

/** The camera with its zoom, pan and flight inside their bounds; the zoom's floor may be lowered (a selection whose plane needs less). */
export function limited(c: Camera, zoomFloor = ZOOM_MIN): Camera {
  return {
    turn: c.turn, tilt: c.tilt, zoom: clamp(c.zoom, Math.min(zoomFloor, ZOOM_MIN), ZOOM_MAX),
    px: clamp(c.px, -PAN_LIMIT_X, PAN_LIMIT_X), py: clamp(c.py, -PAN_LIMIT_Y, PAN_LIMIT_Y), fly: clamp(c.fly, -FLY_BACK, flyForward()), fx: c.fx, fy: c.fy,
  };
}

/** A left drag: turn and tilt with no limit. Past a quarter turn of tilt the picture is upside down, so the sideways drag turns the other way and the boxes still follow the hand. */
export function orbited(c: Camera, dx: number, dy: number): Camera {
  const sign = Math.cos(c.tilt * RAD) < 0 ? -1 : 1;
  return { ...c, turn: c.turn + dx * DRAG_DEGREES_PER_PX * sign, tilt: c.tilt + dy * DRAG_DEGREES_PER_PX };
}

/** A right drag: the view centre moves with the hand. */
export const panned = (c: Camera, dx: number, dy: number, floor?: number): Camera => limited({ ...c, px: c.px + dx, py: c.py + dy }, floor);

/**
 * The camera flown `f` px along the view's centre line (forward when positive): the scene shifts along the view axis, and sideways by the pan times
 * the flight over the zoom times the distance, which keeps every point of the line through the view centre under the view centre.
 */
export function flown(c: Camera, f: number, floor?: number): Camera {
  const fly = clamp(c.fly + f, -FLY_BACK, flyForward()), df = fly - c.fly;
  if (!df) return c;
  return limited({ ...c, fly, fx: c.fx + (c.px * df) / (c.zoom * DIST), fy: c.fy + (c.py * df) / (c.zoom * DIST) }, floor);
}

/** A wheel turn: with Ctrl it zooms, otherwise one notch flies one wheel step forward (the wheel turned away from the reader). */
export function wheeled(c: Camera, e: { deltaY: number; deltaMode: number; ctrlKey: boolean }, floor?: number): Camera {
  if (e.ctrlKey) return limited({ ...c, zoom: c.zoom * Math.exp(-e.deltaY * WHEEL_ZOOM_RATE) }, floor);
  const dy = e.deltaY * (e.deltaMode === DOM_DELTA_LINE ? WHEEL_LINE_PX : e.deltaMode === DOM_DELTA_PAGE ? WHEEL_PAGE_PX : 1);
  return flown(c, (-dy / WHEEL_NOTCH) * WHEEL_STEP, floor);
}

/**
 * The camera a key moves it to: `]` and `[` turn, PageUp and PageDown tilt, Shift and an arrow turn or tilt, each by the key step; `+` or `=`
 * zooms in by the key zoom step and `-` or `_` out by it, within the zoom bounds and the lowered floor as the wheel zooms (Q-1109, the mockup's
 * keys); null for any other key. Both spellings are taken so a zoom needs no Shift on the common layouts: US and UK QWERTY reach `=` and `-`
 * unshifted, German QWERTZ `+` and `-`, French AZERTY `=`, `-` (on 6) and `_` (on 8, which therefore zooms out there). The key read is the
 * character typed, so another layout zooms wherever it puts these characters.
 */
export function keyed(c: Camera, key: string, shift: boolean, floor?: number): Camera | null {
  // own keys only: `constructor` and `toString` are inherited from the table's prototype, and a function would make the zoom NaN
  if (Object.hasOwn(ZOOM_KEYS, key)) return limited({ ...c, zoom: c.zoom * ZOOM_KEYS[key]! }, floor);
  const s = KEY_STEP_DEGREES;
  const steps: Record<string, [number, number]> = { ']': [s, 0], '[': [-s, 0], PageUp: [0, s], PageDown: [0, -s] };
  const arrows: Record<string, [number, number]> = { ArrowRight: [s, 0], ArrowLeft: [-s, 0], ArrowDown: [0, s], ArrowUp: [0, -s] };
  const own = (table: Record<string, [number, number]>): [number, number] | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);
  const d = own(steps) ?? (shift ? own(arrows) : undefined);
  return d ? { ...c, turn: c.turn + d[0], tilt: c.tilt + d[1] } : null;
}

/** The target's angles moved by whole turns to the equivalent nearest the current ones, so an eased move takes the shorter way round. */
export function towards(from: Camera, to: Camera): Camera {
  const near = (target: number, cur: number): number => target + FULL_TURN * Math.round((cur - target) / FULL_TURN);
  return { ...to, turn: near(to.turn, from.turn), tilt: near(to.tilt, from.tilt) };
}

/** The share of an eased move done at the share `u` of its time: slow, fast, slow. */
export const eased = (u: number): number => (u < HALF ? EASE_CUBE * u * u * u : 1 - Math.pow(-EASE_SPAN * u + EASE_SPAN, EASE_POWER) / EASE_SPAN);

/** The camera between two, at the share `u` of the move's time. */
export function between(a: Camera, b: Camera, u: number): Camera {
  const e = eased(clamp(u, 0, 1)), at = (x: number, y: number): number => x + (y - x) * e;
  return { turn: at(a.turn, b.turn), tilt: at(a.tilt, b.tilt), zoom: at(a.zoom, b.zoom), px: at(a.px, b.px), py: at(a.py, b.py), fly: at(a.fly, b.fly), fx: at(a.fx, b.fx), fy: at(a.fy, b.fy) };
}

/** Zoom to fit: from the current turn and tilt, the zoom (within the zoom bounds) and pan that frame every drawn box with the fit margin; the flight back to none. */
export function fitCamera(c: Camera, boxes: readonly { p: Vec3; h: number }[], view: Viewport): Camera {
  if (!boxes.length) return c;
  return framing(boxes, c.turn, c.tilt, view, ZOOM_MIN, ZOOM_MAX).cam;
}
