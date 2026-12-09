/**
 * The Graph tab's lines as the reader points at them (bundle-443, Q-1091; design revision 2: B-F1, B-F2): the kept projection, the line under
 * a click, the line under the pointer, and the names of the lines in focus. Kept out of `GraphCloudComponent`, which the code-size ratchet holds
 * at its limit.
 *
 * ## What it prevents
 *
 * - A projection made per pick: one projection is kept per drawn frame (`project`, the renderer's into this buffer, reused while it fits), and
 *   the labels and every line test read it.
 * - A line test per pointer move: a move only records where the pointer is; `frame` runs the line test at most once per animation frame, from
 *   the kept projection, and only when the pointer moved over no dot.
 * - A link's frozen class label shown as a word: a link line's label is its class word in the reader's language (`graph.edge.link.<label>`), an
 *   edge's its own label.
 */
import type { OrbitCamera } from '../../core/graph-cloud/camera';
import type { GraphCloud } from '../../core/graph-cloud/cloud';
import { PROJECTED, pickLine } from '../../core/graph-cloud/pick';
import { CLICK_SLOP_PX, NO_EDGE } from '../../core/graph-cloud/selection';
import type { CloudRenderer } from '../../core/graph-cloud/renderer';
import { edgeLabelsAt } from './graph-labels';

/** A line's kind in `GraphCloud.edgeKind`: a link record, not an edge. */
export const LINK = 1;
/** No pointer position waiting for its line test. */
const NONE = Number.NaN;

/** One line label as the label layer draws it. */
export interface LineLabel { readonly text: string; readonly x: number; readonly y: number; readonly kind: string }

/** The i18n key of a link line's class word. */
export const linkWordKey = (label: string): string => `graph.edge.link.${label}`;

/** The word a line is shown by: an edge's label, a link's class word through `translate`. */
export function lineWord(cloud: GraphCloud, e: number, translate: (key: string) => string): string {
  const label = cloud.labels[cloud.label[e] ?? -1] ?? '';
  return cloud.edgeKind[e] === LINK ? translate(linkWordKey(label)) : label;
}

export class CloudLines {
  private projected: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private pendingX = NONE;
  private pendingY = NONE;
  /** The line under the pointer as of the last frame that tested it, or `NO_EDGE`. */
  private hovered = NO_EDGE;
  /** The canvas whose cursor is a pointer for `hovered`, so every way off the line can put it back. */
  private marked: HTMLCanvasElement | null = null;

  /** The dots as drawn seen by `camera`, into the kept buffer; the frame's labels and every line test read it. */
  project(r: CloudRenderer, camera: OrbitCamera): Float32Array {
    this.projected = r.project(camera, this.projected);
    return this.projected;
  }

  /** The line under `x`, `y` in the kept projection drawn at `edgeAlpha`, or `NO_EDGE` (no frame drawn yet, or no line there). */
  lineAt(cloud: GraphCloud, edgeAlpha: Float32Array | null, x: number, y: number): number {
    if (!edgeAlpha || this.projected.length < cloud.ids.length * PROJECTED || cloud.src.length === 0) return NO_EDGE;
    return pickLine(this.projected, cloud.src, cloud.dst, edgeAlpha, x, y);
  }

  /**
   * The line a click asks for: `NO_EDGE` when a dot was hit (a dot wins over a line under it) or the press was a drag, else the line under
   * `x`, `y` (`lineAt`).
   */
  clickLine(cloud: GraphCloud | null, edgeAlpha: Float32Array | null, hit: number, travel: number, x: number, y: number): number {
    return hit < 0 && travel < CLICK_SLOP_PX && cloud ? this.lineAt(cloud, edgeAlpha, x, y) : NO_EDGE;
  }

  /** The pointer moved to `x`, `y` over the dot `dot` (or none): its line test waits for the next frame, and none is due over a dot. */
  hoverAt(dot: number, x: number, y: number): void {
    if (dot >= 0) { this.pendingX = NONE; this.unhover(); return; }
    this.pendingX = x; this.pendingY = y;
  }

  /** No line is hovered any more: the canvas goes back to its own cursor, wherever the pointer went (onto a dot, off the canvas, a reset). */
  private unhover(): void {
    this.hovered = NO_EDGE;
    if (this.marked) this.marked.style.cursor = '';
    this.marked = null;
  }

  /** Once per animation frame: the waiting line test, if any; the canvas shows a pointer over a line. */
  frame(canvas: HTMLCanvasElement, cloud: GraphCloud | null, edgeAlpha: Float32Array | null): void {
    if (Number.isNaN(this.pendingX)) return;
    const x = this.pendingX, y = this.pendingY;
    this.pendingX = NONE;
    const e = cloud ? this.lineAt(cloud, edgeAlpha, x, y) : NO_EDGE;
    if (e === this.hovered) return;
    if (e < 0) { this.unhover(); return; }
    this.hovered = e;
    this.marked = canvas;
    canvas.style.cursor = 'pointer';
  }

  /**
   * The labels of `lines` (the focused ones, or none) and of the picked line, placed at their midpoints in the kept projection (`edgeLabelsAt`,
   * at most its cap), each in its word.
   */
  labels(cloud: GraphCloud, lines: ArrayLike<number>, picked: number, width: number, height: number, translate: (key: string) => string): LineLabel[] {
    if (lines.length === 0 && picked < 0) return [];
    const list = picked >= 0 && lines.length === 0 ? [picked] : lines;
    return edgeLabelsAt(cloud, list, this.projected, width, height, picked)
      .map((l) => ({ text: lineWord(cloud, l.edge, translate), x: l.x, y: l.y, kind: l.picked ? 'line picked' : 'line' }));
  }

  /** The cloud went: nothing is kept for the next one. */
  reset(): void {
    this.projected = new Float32Array(0);
    this.pendingX = NONE;
    this.unhover();
  }
}
