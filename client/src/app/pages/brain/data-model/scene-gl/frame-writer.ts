/**
 * Where each box's quads, each line's pieces, its count and an electron land on the scene's canvas (Q-1118, D2): the scene's own projection
 * (scene-geometry.ts: a point at view depth z is drawn at scale `DIST / (DIST - z)`, times the zoom) written into the painter's numeric frame.
 * The painter draws the frame and the scene's pick (pick.ts) reads the same frame, so what is drawn and what is picked are one set of numbers.
 *
 * A box faces the viewer (the camera's turn is turned back on it, as the CSS page did), so in view space its faces are axis aligned: the
 * front glass at half the depth in front of its centre, the body with its text just behind it, and the side faces the eye can see. Everything
 * is scaled by the box's text-floor scale (`comp`), as the CSS page's `scale3d` did.
 *
 * What it prevents: a picture and a pick that disagree (both read these corners), a quad written in another corner order than the screen
 * pick's (local (0,0), (1,0), (0,1), (1,1)), and per-frame garbage (corner scratch is kept; nothing is allocated per box or per piece).
 */
import { DEPTH_AT, QUAD_FLOATS, XYZ_FLOATS } from '../../../../core/webgl2/frame-sizes';
import { BOX_W, LOOK } from '../look-defaults';
import { DIST, projectView as projectScene, screenCentre, viewOf, type Camera, type DrawnBox, type FaceName, type Viewport } from '../scene-geometry';
import { HALF, type Vec3 } from '../vec3';
import type { FaceSlot } from './face-texture';
import { FACE_FRONT, FACE_PLANE, FACE_SELF, FACE_SIDE, type SceneFrame } from './scene-frame';

/** The corner radius of the front glass and the body behind the text, in the box's own px (the CSS page's 6 px). */
export const BOX_RADIUS = 6;
/** The self-join ring: its radius in the box's own px, and how far in front of the front glass it stands. */
const SELF_RING = 14, SELF_LIFT = 2;
/** The body with the text stands this far behind the front glass: a share of the depth, at most so many px (the CSS page's .plane). */
const PLANE_INSET_MAX = 10, PLANE_INSET_SHARE = 0.3;
/** An electron's radius, CSS px (the CSS page's 7 px dot). */
const ELECTRON_PX = 3.5;
/** A point nearer the viewer than this many px of view depth is not drawn (behind or at the eye). */
const NEAR_PX = 1;
/** The depth range is padded by this share beyond the farthest point written, so nothing drawn lies on the far plane. */
const FAR_PAD = 1.05;
/** A full extent in units of the half extent: an axis of a side face runs the box's whole width, height or depth. */
const FULL = 2;
/** Where the corners (1,0), (0,1) and (1,1) of a quad start in its corners' numbers, the corner (0,0) being the first. */
const CORNER_10_AT = XYZ_FLOATS, CORNER_01_AT = 2 * XYZ_FLOATS, CORNER_11_AT = 3 * XYZ_FLOATS;
/** The side faces the eye may see, with the corner each starts at and its two axes, in units of the half extents. */
const SIDES: readonly (readonly [FaceName, Vec3, Vec3, Vec3])[] = [
  // name, origin (x, y, z in half extents), first axis, second axis (in full extents)
  ['right', [1, -1, -1], [0, 0, FULL], [0, FULL, 0]],
  ['left', [-1, -1, -1], [0, 0, FULL], [0, FULL, 0]],
  ['top', [-1, -1, -1], [FULL, 0, 0], [0, 0, FULL]],
  ['bottom', [-1, 1, -1], [FULL, 0, 0], [0, 0, FULL]],
];

/** Writes one frame: `begin`, then boxes far to near, lines, counts and electrons, then `end`. */
export class FrameWriter {
  private cx = 0;
  private cy = 0;
  private zoom = 1;
  private cam: Camera | null = null;
  private far = 1;
  private readonly corners = new Float32Array(QUAD_FLOATS);
  private readonly front = new Float32Array(QUAD_FLOATS);
  /** The last projected point: screen x, y and view depth (distance from the viewer). */
  readonly at = new Float64Array(3);

  begin(f: SceneFrame, cam: Camera, view: Viewport): void {
    f.reset();
    this.cam = cam;
    ({ cx: this.cx, cy: this.cy } = screenCentre(cam, view));
    this.zoom = cam.zoom;
    this.far = 1;
    f.dist = DIST;
  }

  end(f: SceneFrame): void { f.depthFar = this.far * FAR_PAD; }

  /** Project a point in view space into `out` at `o` (x, y, distance from the viewer); false when it is at or behind the eye. */
  private projectView(x: number, y: number, z: number, out: Float32Array | Float64Array, o: number): boolean {
    const d = DIST / projectScene(x, y, z, this.cx, this.cy, this.zoom, out, o);
    if (d > this.far) this.far = d;
    return DIST - z > NEAR_PX;
  }

  /** Project a scene point into `at`; false when it is at or behind the eye. */
  project(p: Vec3): boolean {
    const [x, y, z] = viewOf(p, this.cam!);
    return this.projectView(x, y, z, this.at, 0);
  }

  /** The quad from view-space origin `o` along axes `u` and `v`, projected into `corners`; false when a corner is at or behind the eye. */
  private quadOf(out: Float32Array, ox: number, oy: number, oz: number, ux: number, uy: number, uz: number, vx: number, vy: number, vz: number): boolean {
    let ok = this.projectView(ox, oy, oz, out, 0);
    ok = this.projectView(ox + ux, oy + uy, oz + uz, out, CORNER_10_AT) && ok;
    ok = this.projectView(ox + vx, oy + vy, oz + vz, out, CORNER_01_AT) && ok;
    return this.projectView(ox + ux + vx, oy + uy + vy, oz + uz + vz, out, CORNER_11_AT) && ok;
  }

  /**
   * A box: its front face, then its side faces, the body with the text (atlas `slot`), the front glass and its self-join ring as quads. Answers
   * the box's index in the frame, or -1 when it stands at or behind the eye and is not drawn.
   */
  box(f: SceneFrame, b: DrawnBox, id: string, state: number, kind: number, opacity: number, slot: FaceSlot | null): number {
    const v = viewOf(b.p, this.cam!), k = b.comp, h = b.node.height;
    const hw = BOX_W * HALF * k, hh = h * HALF * k, hd = LOOK.depth * HALF * k, [x, y, z] = v;
    if (!this.quadOf(this.front, x - hw, y - hh, z + hd, FULL * hw, 0, 0, 0, FULL * hh, 0)) return -1;
    const index = f.box(id, state, kind, this.front, 0, BOX_W, h, BOX_RADIUS);
    for (const [name, o, a, c] of SIDES) {
      const fill = b.faces[name];
      if (!fill) continue;
      const [ox, oy, oz] = o, [ax, ay, az] = a, [cx, cy, cz] = c;
      this.quadOf(this.corners, x + ox * hw, y + oy * hh, z + oz * hd, ax * hw, ay * hh, az * hd, cx * hw, cy * hh, cz * hd);
      const across = name === 'top' || name === 'bottom' ? BOX_W : LOOK.depth, down = name === 'top' || name === 'bottom' ? LOOK.depth : h;
      f.quad(FACE_SIDE, this.corners, 0, across, down, 0, opacity, fill, null);
    }
    const inset = Math.min(PLANE_INSET_MAX, LOOK.depth * PLANE_INSET_SHARE), zp = z + (LOOK.depth * HALF - inset) * k;
    this.quadOf(this.corners, x - hw, y - hh, zp, FULL * hw, 0, 0, 0, FULL * hh, 0);
    f.quad(FACE_PLANE, this.corners, 0, BOX_W, h, BOX_RADIUS, opacity, b.faces.fill ?? NO_FILL, slot);
    f.quad(FACE_FRONT, this.front, 0, BOX_W, h, BOX_RADIUS, opacity, b.faces.front ?? NO_FILL, null);
    if (b.selfCount) {
      const r = SELF_RING * k;
      this.quadOf(this.corners, x + hw - r, y - hh - r, z + (LOOK.depth * HALF + SELF_LIFT) * k, FULL * r, 0, 0, 0, FULL * r, 0);
      f.quad(FACE_SELF, this.corners, 0, FULL * SELF_RING, FULL * SELF_RING, SELF_RING, opacity, NO_FILL, null);
    }
    return index;
  }

  /** A piece of line `line` between scene points `a` and `b`; false when an end is at or behind the eye (nothing is written). */
  segment(f: SceneFrame, line: number, a: Vec3, b: Vec3, restPx: number, opacity: number): boolean {
    if (!this.project(a)) return false;
    const ax = this.at[0]!, ay = this.at[1]!, ad = this.at[DEPTH_AT]!;
    if (!this.project(b)) return false;
    f.segment(line, ax, ay, ad, this.at[0]!, this.at[1]!, this.at[DEPTH_AT]!, restPx, opacity);
    return true;
  }

  /**
   * The count of line `line` at scene point `p`; with `to`, at the middle of the screen piece from `p` to `to` (the middle a reader sees: the
   * perspective carries the volume's middle off it), at the two ends' mean depth.
   */
  count(f: SceneFrame, line: number, p: Vec3, value: number, scale: number, opacity: number, to?: Vec3): void {
    if (!this.project(p)) return;
    if (!to) { f.count(line, this.at[0]!, this.at[1]!, this.at[DEPTH_AT]!, value, scale, opacity); return; }
    const x = this.at[0]!, y = this.at[1]!, d = this.at[DEPTH_AT]!;
    if (this.project(to)) f.count(line, (x + this.at[0]!) * HALF, (y + this.at[1]!) * HALF, (d + this.at[DEPTH_AT]!) * HALF, value, scale, opacity);
  }

  /** An electron at scene point `p`. */
  electron(f: SceneFrame, p: Vec3): void {
    if (this.project(p)) f.electron(this.at[0]!, this.at[1]!, this.at[DEPTH_AT]!, ELECTRON_PX);
  }
}

const NO_FILL = [0, 0, 0, 0] as const;

export { frontRect } from './scene-looks';
