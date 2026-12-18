/**
 * The Data model scene's test hook (Q-1118, V8): a list that is never shown (display: none), one item per drawn box and line with the data
 * attributes the CSS 3D page carried (screen centre, drawn size, depth, opacity; a line's ends, its route's points and its motion) and the
 * states as attributes, written from what the scene draws. It is rendered only while the switch is on, so the user's page carries no copy of the
 * picture: the specs turn it on through `setSceneHook`, the bench through the page global `ythrilSceneHook = true` (set before the app loads).
 *
 * `SceneHook` writes the list's numbers: the camera, the counts of boxes in motion and not drawn, each box with the point where the pick answers
 * it, each line with a point where it is drawn on top, and `snapshot()` for the specs and the bench.
 *
 * What it prevents: a hook in the user's DOM that grows with the model and is written on every frame of an orbit. The boxes and lines are written
 * only while the scene is still, and only when the switch is on.
 */
import { computed, signal } from '@angular/core';
import { HALF, type Vec3 } from './vec3';
import { frontRect, hoverFadeShare, boxLook, lineLook, pulseShare, BOX_END, FACE_PLANE, BOX_FOCUSED, BOX_HIT, BOX_HIT_CURRENT, BOX_HOVER, BOX_SEL, LINE_HOVER, type BoxLook, type LineLook } from './scene-gl/scene-looks';
import { NAME_FONT_PX } from './scene-gl/face-geometry';
import { BOX_W } from './look-defaults';
import type { Camera, DrawnBox } from './scene-geometry';
import type { SceneFrame } from './scene-gl/scene-frame';
import { QUAD_CORNERS, QUAD_FLOATS, XYZ_FLOATS } from '../../../core/webgl2/frame-sizes';
import type { ScenePick } from './scene-gl/pick';
import type { FrameAssembler } from './scene-frame-assembly';
import type { PainterLifecycle } from './painter-lifecycle';
import { INVISIBLE_OPACITY, type BoxRow, type LineDraw } from './scene-types';

let on = false;

/** Turn the hook on or off for the scenes rendered from now on (the specs' switch); answers the previous state, for an undo. */
export function setSceneHook(value: boolean): boolean {
  const was = on;
  on = value;
  return was;
}

/** Whether the scene renders its hook: the specs' switch, or the bench's page global. */
export function sceneHookOn(): boolean {
  return on || (globalThis as { ythrilSceneHook?: unknown }).ythrilSceneHook === true;
}

/** Digits written for a position (px), an angle or opacity, a scale, and a perspective scale (the specs compare its order across boxes). */
const FINE_DIGITS = 3, SCALE_DIGITS = 4, PERSPECTIVE_DIGITS = 5;
/** A route's points are written to two digits. */
const ROUTE_DIGITS = 2;
export const fineText = (v: number): string => v.toFixed(FINE_DIGITS);
export const scaleText = (v: number): string => v.toFixed(SCALE_DIGITS);
export const perspectiveText = (v: number): string => v.toFixed(PERSPECTIVE_DIGITS);
export const routeText = (pts: readonly (readonly number[])[]): string => JSON.stringify(pts.map((p) => p.map((v) => Number(v.toFixed(ROUTE_DIGITS)))));

/** Where on a box's front face the hook looks for a point the pick answers: the centre, then the middle of the body, then the quarters. */
const BOX_PROBES: readonly (readonly [number, number])[] = [[0.5, 0.5], [0.5, 0.7], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.25, 0.75], [0.75, 0.75], [0.25, 0.25], [0.75, 0.25]];
/** Where along a line's piece (0 at its first end, 1 at its second) the hook looks for a point the pick answers: the middle, the quarters, then near the ends. */
const SEGMENT_PROBES: readonly number[] = [HALF, 0.25, 0.75, 0.1, 0.9];
/** A box whose scene position differs from its goal by more than this (summed over x, y and z, px) is still moving. */
const MOVING_EPSILON = 1e-6;
/** The camera the hook shows before it has been written. */
const NOT_FLOWN_CAMERA: Camera = { turn: 0, tilt: 0, zoom: 1, px: 0, py: 0, fly: 0, fx: 0, fy: 0 };
/** The face of a box that is not in the frame. */
const NO_FACE = { x: 0, y: 0, w: 0, h: 0 };

/**
 * The width, CSS px, of the plane box `b`'s name is painted on (the frame's FACE_PLANE quad, inset behind the front glass; frame-writer.ts `box`):
 * the face is drawn across it, so the name is as tall as the font size scaled by this width over BOX_W. Read from the quad and not from the front
 * glass, which stands nearer the viewer and is wider (0 where the box has no plane quad, as a box not in the frame).
 *
 * What it prevents: a name height read one plane too near, so a name drawn 6.93 px high reads 7.00 px and a bench bar on it passes a view it should not.
 */
function planeWidth(f: SceneFrame, b: number | undefined): number {
  if (b === undefined || b < 0) return 0;
  for (let q = f.boxes.first[b]!; q < f.boxes.end[b]!; q++) {
    if (f.quads.part[q] !== FACE_PLANE) continue;
    const o = q * QUAD_FLOATS, xs = Array.from({ length: QUAD_CORNERS }, (_, corner) => f.quads.corners[o + corner * XYZ_FLOATS]!);
    return Math.max(...xs) - Math.min(...xs);
  }
  return 0;
}

/** A box as the hook lists it: where the pick answers it, its front face's rectangle and the height of its name on the screen, CSS px. */
export interface HookBox extends BoxRow { readonly at: [number, number] | null; readonly face: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }; readonly nameH: number }
export interface HookLine { readonly v: LineDraw; readonly at: [number, number] | null }

/** What the scene draws now, for the specs and the bench (see `SceneHook.snapshot`). */
export interface SceneSnapshot {
  boxes: { id: string; x: number; y: number; w: number; h: number; opacity: number; border: number; sel: boolean; end: boolean; hit: boolean; hitCurrent: boolean; focused: boolean; hover: boolean; visible: boolean }[];
  lines: { key: string; a: string; b: string; width: number; opacity: number; colour: LineLook['colour']; hover: boolean; route: boolean; pts: string; motion: string | null; at: [number, number] | null }[];
  routing: boolean; held: boolean;
}

/**
 * What the specs and the bench read of a scene (they hold the component by a cast, so no source names these members): the numeric frame last
 * drawn, the screen pick over it, the device pixel ratio the pick is read at, and the snapshot.
 */
export interface SceneProbe {
  readonly glFrame: SceneFrame;
  readonly pick: ScenePick;
  ratio(): number;
  snapshot(): SceneSnapshot;
}

/** What the hook reads of the scene that owns it. */
export interface HookHost {
  readonly cam: () => Camera;
  readonly drawn: () => { readonly boxes: readonly DrawnBox[] };
  readonly lineDraws: () => readonly LineDraw[];
  readonly home: () => ReadonlyMap<string, Vec3>;
  readonly positions: () => ReadonlyMap<string, Vec3>;
  readonly boxMove: { readonly to: ReadonlyMap<string, Vec3> | null } | null;
  readonly hoverBox: () => string | null;
  readonly hoverSince: number;
  readonly noMotion: boolean;
  readonly pulseSince: number;
  readonly pulseStoppedAt: number;
  readonly routing: () => boolean;
  readonly held: object | null;
  isAnimating(): boolean;
  isStill(): boolean;
}

export class SceneHook {
  /** The test hook is rendered: read once, as the scene opens. */
  readonly on = sceneHookOn();
  /** Raised by the frame that ends a motion the hook was not written in, and when the scene's modules are made: the hook's computeds read it, so they run again. */
  readonly tick = signal(0);
  /** The hook was held back by a motion since it was last written: the frame that ends the motion raises `tick`. */
  private stale = false;
  /**
   * What the hook says while the scene moves (D2-5): how many boxes are between where they were and where a pick or Escape sends them, how many are
   * not drawn (behind the camera, or at nothing), how many are. Written each frame from the frame just painted, by counting: no pick, no point lookup,
   * so it is current in the motion the hook's boxes and lines wait out (D8).
   */
  readonly counts = signal({ moving: 0, undrawn: 0, shown: 0 });
  private last: { readonly boxes: readonly HookBox[]; readonly lines: readonly HookLine[] } = { boxes: [], lines: [] };
  private lastCam: Camera = NOT_FLOWN_CAMERA;
  private readonly lineLookOut: LineLook = { width: 0, opacity: 0, colour: 'rest' };
  private readonly boxLookOut: BoxLook = { opacity: 0, border: 0 };
  /**
   * The hook's camera: the camera as it stands, except while a camera or box move runs, when it is the one last written (a drag's camera is cheap
   * and current at each frame; its boxes and lines wait for the drag's end).
   */
  readonly cam = computed(() => {
    this.tick();
    if (!this.on) return this.lastCam;
    if (this.host.isAnimating()) { this.stale = true; return this.lastCam; }
    return (this.lastCam = this.host.cam());
  });
  /**
   * The hook's boxes and lines (V8): each box with the point where the pick answers it (a spec clicks it as a reader would), its front face and its
   * name's height, each line with a point where it is drawn on top. Built only while the hook is on, and only while the scene is still: in a motion
   * this reads no frame signal, so a frame's change does not run it, and answers what it last wrote.
   */
  private readonly rows = computed(() => {
    this.tick();
    if (!this.on || !this.painting.gl) return this.last;
    if (!this.host.isStill()) { this.stale = true; return this.last; }
    this.stale = false;
    const rows = this.frames.boxRows(), draws = this.host.lineDraws();
    this.frames.build(performance.now(), false);
    const f = this.painting.frame, byLine = this.segmentsByLine(), index = new Map(f.lineKeys.map((k, i) => [k, i] as const));
    const boxes = rows.map((r) => {
      const i = this.frames.boxIndex.get(r.b.node.id), face = i === undefined ? NO_FACE : frontRect(f, i);
      return { ...r, at: this.boxAt(r.b.node.id), face, nameH: NAME_FONT_PX * planeWidth(f, i) / BOX_W };
    });
    const lines = draws.map((v) => ({ v, at: v.hidden ? null : this.onTopAt(byLine[index.get(v.line.key) ?? -1], v.line.key) }));
    return (this.last = { boxes, lines });
  });
  readonly boxes = computed(() => this.rows().boxes);
  readonly lines = computed(() => this.rows().lines);

  constructor(private readonly host: HookHost, private readonly painting: PainterLifecycle, private readonly frames: FrameAssembler) {}

  /** Counted each frame while the hook is on, and the hook's own list written once the motion it was held back in has ended (`rows`). */
  frame(): void {
    if (this.on) this.countHook();
    if (this.stale && this.host.isStill()) this.tick.update((n) => n + 1);
  }

  private countHook(): void {
    const host = this.host, move = host.boxMove, to = move ? move.to ?? host.home() : null, at = host.positions();
    let moving = 0, undrawn = 0, shown = 0;
    for (const b of host.drawn().boxes) {
      const i = this.frames.boxIndex.get(b.node.id);
      if (i === undefined || i < 0 || this.frames.opOf(b) < INVISIBLE_OPACITY) undrawn++; else shown++;
      const goal = to?.get(b.node.id), now = at.get(b.node.id);
      if (goal && now) {
        const [gx, gy, gz] = goal, [nx, ny, nz] = now;
        if (Math.abs(gx - nx) + Math.abs(gy - ny) + Math.abs(gz - nz) > MOVING_EPSILON) moving++;
      }
    }
    const c = this.counts();
    if (c.moving !== moving || c.undrawn !== undrawn || c.shown !== shown) this.counts.set({ moving, undrawn, shown });
  }

  /** One pass over the frame's segments: each line's, by the line's index in the frame. */
  private segmentsByLine(): (readonly number[] | undefined)[] {
    const s = this.painting.frame.segments, out: number[][] = [];
    for (let j = 0; j < s.count; j++) (out[s.owner[j]!] ??= []).push(j);
    return out;
  }

  /** A point, at the centre of a device pixel, where the pick answers box `id` (its front face's centre or a quarter point); null where none does. */
  private boxAt(id: string): [number, number] | null {
    const i = this.frames.boxIndex.get(id);
    if (i === undefined || i < 0) return null;
    const f = this.painting.frame, r = frontRect(f, i), ratio = this.painting.ratio();
    for (const [u, v] of BOX_PROBES) {
      const x = (Math.floor((r.x + r.w * u) * ratio) + HALF) / ratio, y = (Math.floor((r.y + r.h * v) * ratio) + HALF) / ratio;
      const hit = this.painting.pick.at(f, x, y, ratio);
      if (hit?.kind === 'box' && hit.id === id) return [x, y];
    }
    return null;
  }

  /** A point, at the centre of a device pixel, where line `key`, drawn as the frame's segments `own`, is what the pick answers; null where it is drawn nowhere on top. */
  private onTopAt(own: readonly number[] | undefined, key: string): [number, number] | null {
    if (!own) return null;
    const f = this.painting.frame, s = f.segments, ratio = this.painting.ratio();
    for (const j of own) {
      const e = s.ends, o = j * 6;
      for (const t of SEGMENT_PROBES) {
        const x = (Math.floor((e[o]! + (e[o + 3]! - e[o]!) * t) * ratio) + HALF) / ratio, y = (Math.floor((e[o + 1]! + (e[o + 4]! - e[o + 1]!) * t) * ratio) + HALF) / ratio;
        const hit = this.painting.pick.at(f, x, y, ratio);
        if (hit?.kind === 'line' && hit.key === key) return [x, y];
      }
    }
    return null;
  }

  /**
   * What the scene draws now, for the specs and the bench (V8): each box with its front face's rectangle, drawn opacity, hover band and states;
   * each drawn line with its drawn width, opacity, colour role, route points (in the volume, so a camera move does not change them), motion and
   * a point where it is drawn on top; whether the routing is still drawing its first lines, and whether a route is held. Current at each call.
   */
  snapshot(): SceneSnapshot {
    const host = this.host, now = performance.now(), f = this.painting.frame;
    this.frames.build(now, false);
    const fade = host.hoverBox() === null ? 0 : hoverFadeShare(now, host.hoverSince, host.noMotion), pulse = pulseShare(now, host.pulseSince, host.pulseStoppedAt, host.noMotion);
    const boxes = this.frames.boxRows().map((r) => {
      const i = this.frames.boxIndex.get(r.b.node.id) ?? -1, rect = i >= 0 ? frontRect(f, i) : { x: 0, y: 0, w: 0, h: 0 };
      const look = boxLook(r.state, r.op, fade, this.boxLookOut);
      return {
        id: r.b.node.id, ...rect, opacity: look.opacity, border: look.border,
        sel: !!(r.state & BOX_SEL), end: !!(r.state & BOX_END), hit: !!(r.state & BOX_HIT), hitCurrent: !!(r.state & BOX_HIT_CURRENT),
        focused: !!(r.state & BOX_FOCUSED), hover: !!(r.state & BOX_HOVER), visible: i >= 0 && look.opacity >= INVISIBLE_OPACITY,
      };
    });
    const lineIndex = new Map(f.lineKeys.map((k, i) => [k, i] as const)), byLine = this.segmentsByLine();
    const lines = host.lineDraws().filter((v) => !v.hidden && v.pts).map((v) => {
      const state = this.frames.lineState(v.line, now), look = lineLook(state, this.frames.lineWidth, v.op * v.k, pulse, this.lineLookOut);
      return {
        key: v.line.key, a: v.line.a, b: v.line.b, width: look.width, opacity: look.opacity, colour: look.colour, hover: !!(state & LINE_HOVER),
        route: v.route !== null, pts: v.route ? routeText(v.route.pts) : '', motion: v.motion, at: this.onTopAt(byLine[lineIndex.get(v.line.key) ?? -1], v.line.key),
      };
    });
    return { boxes, lines, routing: host.routing(), held: host.held !== null };
  }
}
