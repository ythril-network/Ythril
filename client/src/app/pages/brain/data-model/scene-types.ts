/**
 * The shapes, the constants and the measure the parts of the Data model scene share (Q-1118): the scene component (`scene-3d.component.ts`) composes the line
 * builder (`scene-lines.ts`), the frame assembly (`scene-frame-assembly.ts`), the painter's lifecycle (`painter-lifecycle.ts`), the pointer and key
 * input (`scene-input.ts`) and the test hook (`scene-hook.ts`), and each reads the others' results in these shapes.
 *
 * What it prevents: a part importing a shape from the component that composes it, which would make the part and the component each need the other
 * to load.
 */
import type { Vec3 } from './vec3';
import type { Camera, DrawnBox, DrawnLine, Viewport } from './scene-geometry';
import type { LineFrame, MotionRoute } from './route-motion';

/** The size the scene assumes while it has none of its own (not laid out yet, or a test without layout), px. */
export const UNMEASURED: Viewport = { width: 960, height: 600 };
/** Below this a measured side is no size to frame in, px. */
export const MIN_SIDE = 40;
/** The size of an element the scene fills, or `UNMEASURED` while the layout gives it none. */
export const viewportOf = (el: HTMLElement): Viewport => {
  const width = el.clientWidth, height = el.clientHeight;
  return width >= MIN_SIDE && height >= MIN_SIDE ? { width, height } : UNMEASURED;
};
/** Below this opacity a box is not drawn, and not picked (main's INVISIBLE_OPACITY; the screen pick's BOX_PICK_OPACITY). */
export const INVISIBLE_OPACITY = 0.005;

/** The routes a crossfade fades out, and when it began. */
export interface Fade { readonly from: ReadonlyMap<string, MotionRoute<Vec3>>; readonly t0: number }

/** A line that stands still, with everything its drawn data was made from: the same inputs draw the same data, so it is kept as it is. */
export interface StillLine {
  readonly fr: LineFrame<Vec3> | undefined; readonly l: DrawnLine; readonly A: DrawnBox | undefined; readonly B: DrawnBox | undefined; readonly cam: Camera; readonly size: Viewport;
  readonly op: number; readonly out: LineDraw;
}

/** One drawn line: straight between its two boxes, or on its route at its moment of the motion, with what the hook and snapshot read. */
export interface LineDraw {
  readonly line: DrawnLine;
  readonly hidden: boolean;
  /** Its rest opacity: the depth fade, less outside a selection's lines. */
  readonly op: number;
  /** The drawn polyline in the volume; null when hidden. */
  readonly pts: readonly Vec3[] | null;
  /** The route the motion holds for it (uncut), or null for a straight line. */
  readonly route: MotionRoute<Vec3> | null;
  /** Its screen ends, its count's place and depths, as the hook writes them, and its routed screen points. */
  readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly mx: number; readonly my: number;
  readonly z1: number; readonly z2: number;
  readonly screen: readonly (readonly [number, number])[] | null;
  readonly motion: 'shoot' | 'morph' | 'crossfade' | null;
  readonly delay: number;
  /** The share of the new path in a crossfade (1 outside one), and the old path fading out. */
  readonly k: number;
  readonly from: readonly Vec3[] | null;
  /**
   * Where its count stands in the volume, and its view depth; null while it shoots. With `to` it stands at the middle of the drawn piece from `p`
   * to `to` as the screen shows it, not at the volume's middle seen through the perspective.
   */
  readonly count: { readonly p: Vec3; readonly to?: Vec3; readonly z: number } | null;
  readonly electron: Vec3 | null;
}

/** A drawn box as the hook and the snapshot read it. */
export interface BoxRow { readonly b: DrawnBox; readonly state: number; readonly op: number }
