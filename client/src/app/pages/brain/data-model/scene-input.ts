/**
 * What the reader does to the Data model scene (Q-1118): the pointer over the canvas (the hover, the cursor and the canvas's title follow the screen
 * pick), a press that drags the camera (turn, or pan with the right button or Shift), a click that selects, the pencil that opens a type's schema,
 * the wheel, and the camera keys and Escape.
 *
 * What it prevents: a click answered on something else than the press began on (V4); a drag that selects on release; a drag's moves each moving the
 * camera before the browser has drawn (they are applied as one move per frame, and the last one is not lost when the press ends between two
 * frames); a hover left standing when the pointer leaves or the scene is dragged, which would hold a route for ever; and a key typed in a field, or
 * with Ctrl, Cmd or Alt, moving the camera.
 */
import type { ElementRef, WritableSignal } from '@angular/core';
import type { Camera, DrawnBox } from './scene-geometry';
import { keyed, orbited, panned, wheeled } from './camera';
import { selectionOfBox, type Selection } from './selection';
import { BOX_W, DRAG_THRESHOLD, HEAD_H, HOME_MS } from './look-defaults';
import { oncePerFrame } from './per-frame';
import { isTextField } from '../../../core/text-field';
import type { SceneNode } from './er-scene-model';
import { penRectOf, rowAtY } from './scene-gl/face-geometry';
import { frontRect } from './scene-gl/scene-looks';
import type { SceneTarget } from './scene-gl/pick';
import type { PainterLifecycle } from './painter-lifecycle';
import type { FrameAssembler } from './scene-frame-assembly';
import type { LineDraw } from './scene-types';
import type { PageTranslator } from '../../../core/page-translator';

/**
 * A part of the page that keeps the camera keys while focus is in it (the Data model tab's side panels mark themselves so): its PageUp,
 * PageDown, Home and arrows scroll it, never the camera. Escape still leaves the selection there.
 */
const KEEPS_KEYS = '[data-keeps-keys]';
/** A mouse button: the right one pans. */
const RIGHT_BUTTON = 2;

/** What the input reads and moves of the scene that owns it. */
export interface InputHost {
  readonly sceneEl: () => ElementRef<HTMLElement>;
  readonly canvasEl: () => ElementRef<HTMLCanvasElement> | undefined;
  readonly hostEl: ElementRef<HTMLElement>;
  readonly keyRoot: () => HTMLElement | null;
  readonly selection: () => Selection | null;
  readonly canEdit: () => boolean;
  readonly cam: () => Camera;
  readonly open: () => Camera;
  readonly drawn: () => { readonly boxes: readonly DrawnBox[]; readonly lines: readonly { readonly key: string; readonly a: string; readonly b: string }[] };
  readonly lineDraws: () => readonly LineDraw[];
  readonly applied: Selection | null;
  readonly hoverBox: WritableSignal<string | null>;
  readonly hoverPair: WritableSignal<string | null>;
  readonly onTarget: WritableSignal<boolean>;
  readonly title: WritableSignal<string | null>;
  readonly editType: { emit(id: string): void };
  readonly say: PageTranslator;
  hoverSince: number;
  labelOf(node: Pick<SceneNode, 'id' | 'kindKey'>): string;
  pickRefs(): readonly unknown[];
  select(sel: Selection | null): void;
  setCam(c: Camera): void;
  animateTo(target: Camera, ms: number, thenOpen?: boolean): void;
  zoomFloor(): number;
  kick(): void;
}

export class SceneInput {
  /** The press being dragged: where the pointer was last, how far it has travelled, and the moves not yet applied to the camera (one update per frame). */
  private drag: { x: number; y: number; moved: number; button: number; pan: boolean; dx: number; dy: number } | null = null;
  private readonly dragFrame = oncePerFrame(() => this.applyDrag());
  /** The last press moved the camera, so the click it ends selects nothing. */
  private dragged = false;
  /** What the press began on: a click is answered only when it ends on the same target. */
  private downTarget: SceneTarget | null = null;
  /** The pointer over the canvas, CSS px from its top left; null while it is elsewhere. */
  private pointer: { x: number; y: number } | null = null;
  /** What the frame the pick reads was last built from (`pickRefs`): a pointer move over a scene that has not changed reads that frame again. */
  private pickBuiltFrom: readonly unknown[] = [];
  /** What the hover was last picked under (the camera, the drawn boxes, the drawn lines): when one changes under a still pointer the pick runs again. */
  private pickedCam: Camera | null = null;
  private pickedDrawn: unknown = null;
  private pickedLines: unknown = null;

  constructor(private readonly host: InputHost, private readonly painting: PainterLifecycle, private readonly frames: FrameAssembler) {}

  /** A drag is moving the camera. */
  get dragging(): boolean { return !!(this.drag && this.dragged); }

  /** The scene is destroyed: a pending drag move is dropped. */
  destroy(): void { this.dragFrame.cancel(); }

  /** The pointer's place on the canvas, CSS px from its top left. */
  private local(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = (this.host.canvasEl()?.nativeElement ?? this.host.sceneEl().nativeElement).getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** What is drawn at a point of the canvas: the one item nearest the viewer (the screen pick over the frame as it stands now). */
  private targetAt(p: { x: number; y: number }): SceneTarget | null {
    if (this.painting.unavailable() || !this.painting.gl) return null;
    // pointer moves come faster than frames, and the frame is the same until something it is built from changes: it is built once for a burst (L-P2)
    const from = this.host.pickRefs();
    if (from.length !== this.pickBuiltFrom.length || from.some((r, i) => r !== this.pickBuiltFrom[i])) {
      this.frames.build(performance.now(), false);
      this.pickBuiltFrom = from;
    }
    return this.painting.pick.at(this.painting.frame, p.x, p.y, this.painting.ratio());
  }

  /** Whether `p` is on the pencil of type box `id` (only where the box offers it). */
  private onPencil(id: string, p: { x: number; y: number }): boolean {
    const local = this.faceLocal(id, p);
    if (!local || !this.host.canEdit() || local.node.kind !== 'type') return false;
    const pen = penRectOf();
    return local.x >= pen.x && local.x <= pen.x + pen.w && local.y >= pen.y && local.y <= pen.y + pen.h;
  }

  /** Where `p` falls on box `id`'s front face, in the face's own px; null when the box is not drawn. */
  private faceLocal(id: string, p: { x: number; y: number }): { x: number; y: number; node: SceneNode } | null {
    const i = this.frames.boxIndex.get(id), node = this.host.drawn().boxes.find((b) => b.node.id === id)?.node;
    if (i === undefined || i < 0 || !node) return null;
    const r = frontRect(this.painting.frame, i);
    if (r.w <= 0 || r.h <= 0) return null;
    return { x: ((p.x - r.x) / r.w) * BOX_W, y: ((p.y - r.y) / r.h) * node.height, node };
  }

  /** The pointer moved, or the camera moved under it: the hover, the cursor and the canvas's title follow the pick. */
  private updateHover(): void {
    const host = this.host;
    this.pickedCam = host.cam();
    this.pickedDrawn = host.drawn();
    this.pickedLines = host.lineDraws();
    const p = this.pointer, t = p ? this.targetAt(p) : null;
    const box = t?.kind === 'box' ? t.id : null, pair = t?.kind === 'line' ? t.key : null;
    if (box !== host.hoverBox()) { host.hoverBox.set(box); host.hoverSince = performance.now(); }
    if (pair !== host.hoverPair()) host.hoverPair.set(pair);
    host.onTarget.set(t !== null);
    host.title.set(box && p ? this.titleAt(box, p) : null);
  }

  /** The camera, the boxes or the lines moved under a still pointer: what it is on is picked again. */
  repick(): void {
    const host = this.host;
    if (this.pointer && !this.drag && (this.pickedCam !== host.cam() || this.pickedDrawn !== host.drawn() || this.pickedLines !== host.lineDraws())) this.updateHover();
  }

  /** The canvas's title on box `id` at `p`: the pencil's action, a field row's name, else the box's name (the CSS page's tooltips). */
  private titleAt(id: string, p: { x: number; y: number }): string | null {
    const local = this.faceLocal(id, p);
    if (!local) return null;
    const n = local.node;
    if (this.onPencil(id, p)) return `${this.host.say(n.declared ? 'brain.dataModel.editSchema' : 'brain.dataModel.declareSchema')} ${n.id}`;
    const row = rowAtY(local.y);
    if (local.y > HEAD_H && row >= 0 && row < n.props.length) return n.props[row]!.name;
    return this.host.labelOf(n);
  }

  /** Nothing stays hovered: the pointer, what the hover was picked under, the hovered box and line, the cursor and the title. */
  clearHover(): void {
    const host = this.host;
    this.pointer = null;
    this.pickedCam = null;
    this.pickedDrawn = null;
    this.pickedLines = null;
    if (host.hoverBox() !== null) host.hoverBox.set(null);
    if (host.hoverPair() !== null) host.hoverPair.set(null);
    host.onTarget.set(false);
    host.title.set(null);
  }

  onDown(e: PointerEvent | MouseEvent): void {
    if ((e.target as Element | null)?.closest?.('.shelf, .unavailable')) return;
    this.drag = { x: e.clientX, y: e.clientY, moved: 0, button: e.button, pan: e.button === RIGHT_BUTTON || e.shiftKey, dx: 0, dy: 0 };
    this.dragged = false;
    this.downTarget = this.targetAt(this.local(e));
  }

  onMove(e: PointerEvent | MouseEvent): void {
    const d = this.drag;
    if (!d) {
      if ((e.target as Element | null)?.closest?.('.shelf, .unavailable')) { this.clearHover(); return; }
      this.pointer = this.local(e);
      this.updateHover();
      return;
    }
    // no button is down: the press was let go outside the scene and no release reached it, so it is no drag any more
    if (e.buttons === 0) { this.dragFrame.flush(); this.drag = null; this.grabbing(false); this.host.kick(); this.pointer = this.local(e); this.updateHover(); return; }
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    d.moved += Math.abs(dx) + Math.abs(dy);
    d.x = e.clientX;
    d.y = e.clientY;
    if (d.moved < DRAG_THRESHOLD) return;
    if (!this.dragged) {
      this.dragged = true;
      this.grabbing(true);
      this.clearHover();
      const id = (e as PointerEvent).pointerId;
      if (id !== undefined) try { this.host.sceneEl().nativeElement.setPointerCapture(id); } catch { /* a synthetic pointer has nothing to capture */ }
    }
    d.dx += dx;
    d.dy += dy;
    this.dragFrame.ask();
  }

  /**
   * The grabbing cursor, on the scene only while a drag moves: set on the element itself, so a press that is a click restyles nothing (a state rule
   * changed an inherited property at each press, before the click was handled: Q-1115).
   */
  private grabbing(on: boolean): void { this.host.sceneEl().nativeElement.classList.toggle('grabbing', on); }

  /** The moves since the last camera update, as one move (the pointer moves faster than the browser draws). */
  private applyDrag(): void {
    const d = this.drag;
    if (!d || (!d.dx && !d.dy)) return;
    const { dx, dy } = d, c = this.host.cam();
    d.dx = 0;
    d.dy = 0;
    this.host.setCam(d.pan ? panned(c, dx, dy, this.host.zoomFloor()) : orbited(c, dx, dy));
  }

  onUp(e: PointerEvent | MouseEvent): void {
    const d = this.drag, host = this.host;
    if (!d) return;
    this.dragFrame.flush();
    this.drag = null;
    this.grabbing(false);
    // the drag is over, so the scene may be still: the frame that finds it so writes the hook
    host.kick();
    if (this.dragged || d.button !== 0) return;
    // a picture not drawn (its chunk still loads, or it is unavailable) has nothing under the pointer: the click picks and clears nothing
    if (!this.painting.drawing()) return;
    // a click: answered only when the press ends on what it began on (V4)
    const p = this.local(e), t = this.targetAt(p), was = this.downTarget;
    this.downTarget = null;
    const same = (t === null && was === null) || (t !== null && was !== null && (t.kind === 'box' ? was.kind === 'box' && was.id === t.id : was.kind === 'line' && was.key === t.key));
    if (!same) return;
    if (t === null) { host.hoverPair.set(null); host.select(null); return; }
    if (t.kind === 'box') {
      if (this.onPencil(t.id, p)) { host.editType.emit(t.id); return; }
      const node = host.drawn().boxes.find((b) => b.node.id === t.id)?.node;
      if (node) host.select(selectionOfBox(node));
      return;
    }
    const l = host.drawn().lines.find((x) => x.key === t.key);
    if (!l) return;
    const s = host.applied;
    host.select(s?.kind === 'pair' && s.key === l.key ? null : { kind: 'pair', key: l.key, a: l.a, b: l.b });
  }

  /** The press was cancelled (a touch became a scroll, the window lost the pointer): no click, and nothing stays hovered. */
  onCancel(): void {
    if (this.drag) { this.dragFrame.flush(); this.drag = null; this.grabbing(false); this.host.kick(); }
    this.downTarget = null;
    this.clearHover();
  }

  /** The pointer left the canvas: nothing stays hovered, so a hover cannot hold a route for ever. */
  onLeave(): void { if (!this.drag) this.clearHover(); }

  onWheel(e: WheelEvent): void {
    e.preventDefault();
    this.host.setCam(wheeled(this.host.cam(), e, this.host.zoomFloor()));
  }

  /** The scene never scrolls: a focus move inside it may scroll the hidden overflow, and the picture would stand shifted with no way back. */
  keepStill(): void {
    const s = this.host.sceneEl().nativeElement;
    if (s.scrollTop || s.scrollLeft) { s.scrollTop = 0; s.scrollLeft = 0; }
  }

  /** The camera keys and Escape, unless the reader is typing in a field or working elsewhere on the page. */
  onKey(e: KeyboardEvent): void {
    const host = this.host, a = document.activeElement as HTMLElement | null;
    if (a && a !== document.body && !(host.keyRoot() ?? host.hostEl.nativeElement).contains(a)) return;
    // a key a field took (the search's Escape that emptied it) or one sent to a field is the field's, wherever the focus stands
    if (isTextField(a) || e.defaultPrevented || (e.target instanceof HTMLElement && isTextField(e.target))) return;
    if (e.key === 'Escape') { if (host.selection() || host.hoverPair()) { host.hoverPair.set(null); host.select(null); e.preventDefault(); } return; }
    // the camera keys stay with a part of the page that scrolls by them (a side panel, design 8.5 m8): PageUp, PageDown and Home scroll it
    if (a?.closest(KEEPS_KEYS)) return;
    if (e.key === 'Home') { e.preventDefault(); host.animateTo(host.open(), HOME_MS, true); return; }
    // a key with Ctrl, Cmd or Alt is a browser shortcut (Ctrl and + zooms the page; Alt and an arrow goes back): never the camera's
    const next = e.ctrlKey || e.metaKey || e.altKey ? null : keyed(host.cam(), e.key, e.shiftKey, host.zoomFloor());
    if (!next) return;
    e.preventDefault();
    host.setCam(next);
  }
}
