/**
 * The Data model tab's 3D scene (D-96, rows C2 to C4): the space's types as glass boxes in a volume, facing the camera, farther ones smaller and
 * dimmer, one line per pair with its count at its middle, the kinds of record as dashed boxes in their colours, and a shelf for what has nothing
 * to draw. The camera turns, pans and flies without limit (C3, `camera.ts`); a selected box or line brings its neighbourhood forward onto the
 * focus plane with routed lines (C4, `selection.ts`).
 *
 * The browser does the 3D drawing: the scene carries the perspective, the world carries the camera as one transform, and each box turns back
 * exactly what the camera turned, so it always faces the viewer. The lines stand in the same 3D space as flat ribbons turned to the viewer, so
 * the browser draws a line behind a nearer box below it. Where everything lands is computed in `scene-geometry.ts`, and each element carries
 * those numbers as data attributes (screen centre, drawn size, depth, scale, opacity; a line's two ends), which is what the specs read.
 */
import {
  ChangeDetectionStrategy, Component, ElementRef, HostListener, computed, inject, input, output, signal, viewChild, type AfterViewInit, type OnDestroy,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { rotateToScene, type Vec3 } from '../../../core/diagram-layout';
import { ActiveLanguage } from '../../../core/active-language';
import type { ErModel } from '../../../core/er-model.types';
import { PluralPipe } from '../../../core/plural.pipe';
import { PhIconComponent } from '../../../shared/ph-icon.component';
import { sceneModelOf } from './er-scene-model';
import {
  DIST, cloudOf, drawScene, labelScaleAt, openingView, perspectiveScale, placeScene, type Camera, type DrawnBox, type DrawnLine, type FaceName, type Viewport,
} from './scene-geometry';
import { between, eased, fitCamera, keyed, limited, orbited, panned, towards, wheeled } from './camera';
import { drawRoute, focusOf, routeMiddle, type Focus, type Selection } from './selection';
import {
  BOX_W, DRAG_THRESHOLD, FIT_MS, FOCUS_MS, HOME_MS, KIND_COLOUR, LOOK, OPEN_MS, OTHER_LINE_SHARE, OUTSIDE_BOX_SHARE, ZOOM_MIN,
} from './look-defaults';
import { SCENE_3D_STYLES } from './scene-3d.styles';

/** The size the scene assumes while it has none of its own (not laid out yet, or a test without layout), px. */
const UNMEASURED: Viewport = { width: 960, height: 600 };
/** Below this a measured side is no size to frame in, px. */
const MIN_SIDE = 40;
/** The sheen on the front pane grows with the light, up to this strength. */
const SHEEN_BASE = 0.04, SHEEN_PER_LIGHT = 0.08, SHEEN_LIGHT_MAX = 1.5;
/** A line is never drawn thinner than this, px. */
const MIN_LINE_PX = 0.9;
const HALF = 0.5;
/** Digits written for a position (px), an angle or opacity, a scale, and a perspective scale (the specs compare its order across boxes). */
const POS_DIGITS = 1, FINE_DIGITS = 3, SCALE_DIGITS = 4, PERSPECTIVE_DIGITS = 5;
/** A route's screen points are written to two digits. */
const ROUTE_DIGITS = 2;
/** Below this opacity a box is hidden outright (see `invisible`). */
const INVISIBLE_OPACITY = 0.005;
/** The sheen is rounded to hundredths. */
const SHEEN_STEPS = 100;
/** A segment shorter than this has no direction of its own; a direction shorter than this is none. */
const TINY = 1e-6, TINY_AXIS = 1e-3;
/** A mouse button: the right one pans. */
const RIGHT_BUTTON = 2;
const MATRIX_DIGITS = 5;
const f1 = (v: number): string => v.toFixed(POS_DIGITS);
const f3 = (v: number): string => v.toFixed(FINE_DIGITS);
const f4 = (v: number): string => v.toFixed(SCALE_DIGITS);
const f5 = (v: number): string => v.toFixed(PERSPECTIVE_DIGITS);
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/**
 * Whether every move should jump: the reader asks for reduced motion, or the page cannot animate or cannot tell (no `matchMedia` or no
 * `requestAnimationFrame`), which is then no motion rather than a move that never ends.
 */
function prefersNoMotion(): boolean {
  const w = globalThis as { matchMedia?: (q: string) => { matches: boolean }; requestAnimationFrame?: unknown };
  return typeof w.matchMedia !== 'function' || typeof w.requestAnimationFrame !== 'function' || w.matchMedia(REDUCED_MOTION).matches;
}

/** The world's transform: the camera as one CSS transform (to the view centre and pan, zoom on x and y, the flight, tilt, turn). */
function cameraTransform(c: Camera, size: Viewport): string {
  const cx = size.width * HALF + c.px, cy = size.height * HALF + c.py;
  return `translate(${f1(cx)}px, ${f1(cy)}px) scale3d(${f4(c.zoom)}, ${f4(c.zoom)}, 1) translate3d(${f1(c.fx)}px, ${f1(c.fy)}px, ${f1(c.fly)}px) rotateX(${f3(-c.tilt)}deg) rotateY(${f3(c.turn)}deg)`;
}

type V3 = Vec3;
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scaled = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const unit = (a: V3): V3 => scaled(a, 1 / (Math.hypot(...a) || 1));
const lerp = (a: V3, b: V3, k: number): V3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

/** One flat ribbon of a line in the world, from a to b, turned about its own axis toward the viewer. */
interface Ribbon { readonly width: number; readonly transform: string }

/** A line as the template draws it: its straight ribbon, or the ribbons of its route, and its count. */
interface LineView {
  readonly line: DrawnLine;
  readonly hidden: boolean;
  readonly ribbon: Ribbon | null;
  readonly segs: readonly Ribbon[];
  readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly mx: number; readonly my: number;
  readonly z1: number; readonly z2: number;
  readonly route: string | null;
  readonly op: number;
  readonly labelTransform: string;
}

interface CameraMove { readonly from: Camera; readonly to: Camera; readonly t0: number; readonly ms: number; readonly thenOpen: boolean }
interface BoxMove { readonly from: ReadonlyMap<string, Vec3>; readonly to: ReadonlyMap<string, Vec3> | null; readonly t0: number; readonly ms: number }

@Component({
  selector: 'app-scene-3d',
  standalone: true,
  imports: [TranslocoPipe, PluralPipe, PhIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [SCENE_3D_STYLES],
  template: `
    <div class="scene" #scene role="img" [attr.aria-label]="'brain.dataModel.sceneLabel' | transloco"
         [style.perspective.px]="dist" [style.perspective-origin]="origin()"
         (pointerdown)="onDown($event)" (pointermove)="onMove($event)" (pointerup)="onUp($event)" (pointercancel)="onUp($event)"
         (wheel)="onWheel($event)" (contextmenu)="$event.preventDefault()">
      <div class="world" [style.transform]="worldTransform()" [attr.data-turn]="cam().turn" [attr.data-tilt]="cam().tilt" [attr.data-zoom]="f4(cam().zoom)"
           [attr.data-px]="f3(cam().px)" [attr.data-py]="f3(cam().py)" [attr.data-fly]="f3(cam().fly)" [attr.data-fx]="f3(cam().fx)" [attr.data-fy]="f3(cam().fy)"
           [style.--d.px]="depth" [style.--sheen]="sheen" [style.--lw.px]="lineWidth">
        @for (b of drawn().boxes; track b.node.id) {
          <div class="card" [class.kindbox]="b.node.kind === 'kind'" [class.endpoint]="b.node.kind === 'endpoint'" [class.undeclared]="b.node.kind === 'type' && !b.node.declared"
               [class.sel]="isCore(b.node.id)" [class.end]="isHoverEnd(b.node.id)"
               [attr.data-node]="b.node.id" [attr.data-type]="b.node.kind === 'type' ? b.node.id : null" [attr.data-kind]="b.node.kindKey ?? null"
               [attr.data-sx]="f3(b.sx)" [attr.data-sy]="f3(b.sy)" [attr.data-w]="f3(b.w)" [attr.data-h]="f3(b.h)"
               [attr.data-depth]="f3(b.z)" [attr.data-s]="f5(b.s)" [attr.data-op]="f4(b.op)" [attr.data-comp]="f4(b.comp)"
               [style.width.px]="boxW" [style.height.px]="b.node.height" [style.left.px]="-boxW / 2" [style.top.px]="-b.node.height / 2"
               [style.visibility]="b.op < invisible ? 'hidden' : null" [style.transform]="cardTransform(b)" [style.--kc]="b.node.kindKey ? kindColour[b.node.kindKey] : null"
               (click)="onBoxClick(b.node.id, $event)">
            <div class="fc" data-face="front" aria-hidden="true" [style.--fc]="b.faces.front" [style.opacity]="opOf(b)"></div>
            @for (f of sideFaces; track f) {
              <div class="fc" [attr.data-face]="f" aria-hidden="true" [style.--fc]="b.faces[f]" [style.display]="b.faces[f] ? null : 'none'" [style.opacity]="opOf(b)"></div>
            }
            @if (b.selfCount) { <span class="trace self" aria-hidden="true" [attr.data-pair]="b.node.id + '|' + b.node.id" [style.opacity]="opOf(b)"></span> }
            <div class="plane fc" data-face="fill" [style.--fc]="b.faces.fill" [style.opacity]="opOf(b)">
              <div class="face" role="group" [attr.aria-label]="b.node.count | plural:'brain.dataModel.records':{ name: labelOf(b.node.id, b.node.kindKey) }">
                <span class="head">
                  <span class="nm" [attr.title]="labelOf(b.node.id, b.node.kindKey)">{{ labelOf(b.node.id, b.node.kindKey) }}</span>
                  @if (b.selfCount) {
                    <span class="selfj" aria-hidden="true" [attr.title]="b.selfCount | plural:'brain.dataModel.selfJoin'">↻{{ b.selfCount }}</span>
                  }
                  <span class="cnt">{{ b.node.count }}</span>
                  @if (canEdit() && b.node.kind === 'type') {
                    <button type="button" class="pen" (click)="editType.emit(b.node.id)" (keydown.enter)="$event.preventDefault(); editType.emit(b.node.id)"
                            [attr.aria-label]="((b.node.declared ? 'brain.dataModel.editSchema' : 'brain.dataModel.declareSchema') | transloco) + ' ' + b.node.id"
                            [attr.title]="((b.node.declared ? 'brain.dataModel.editSchema' : 'brain.dataModel.declareSchema') | transloco) + ' ' + b.node.id">
                      <ph-icon [name]="b.node.declared ? 'pencil-simple' : 'plus'" [size]="12" />
                    </button>
                  }
                </span>
                <span class="rows">
                  @if (b.node.kind === 'kind') {
                    <span class="note">{{ 'brain.dataModel.linkedRecords' | transloco }}</span>
                  } @else if (!b.node.props.length) {
                    <span class="note" [class.warn]="!b.node.declared">{{ (b.node.declared ? 'brain.dataModel.noProps' : 'brain.dataModel.notDeclared') | transloco }}</span>
                  }
                  @for (r of b.node.props; track r.name) {
                    <span class="row"><span class="pn" [attr.title]="r.name">{{ r.name }}</span>@if (r.required) {<span class="rq">*</span>}@if (r.enumValues) {<span class="en">enum</span>}<span class="pt">{{ r.type ?? '' }}</span></span>
                  }
                  @if (b.node.more) { <span class="more">{{ 'brain.dataModel.more' | transloco: { count: b.node.more } }}</span> }
                </span>
              </div>
            </div>
          </div>
        }
        @for (v of lineViews(); track v.line.key) {
          <div class="trace" aria-hidden="true" [class.routed]="!!v.route" [class.hover]="hoverPair() === v.line.key" [class.focused]="isFocusedLine(v.line)"
               [attr.data-pair]="v.line.key" [attr.data-a]="v.line.a" [attr.data-b]="v.line.b" [attr.data-link]="v.line.link ?? null" [attr.data-count]="v.line.count"
               [attr.data-x1]="f3(v.x1)" [attr.data-y1]="f3(v.y1)" [attr.data-x2]="f3(v.x2)" [attr.data-y2]="f3(v.y2)" [attr.data-z1]="f3(v.z1)" [attr.data-z2]="f3(v.z2)"
               [attr.data-hidden]="v.hidden ? '1' : '0'" [attr.data-route]="v.route ? '1' : null" [attr.data-pts]="v.route"
               [style.display]="v.hidden ? 'none' : null" [style.width.px]="v.ribbon?.width ?? null" [style.left.px]="v.ribbon ? -v.ribbon.width / 2 : null"
               [style.transform]="v.ribbon?.transform ?? null" [style.opacity]="v.route ? null : f3(v.op)"
               (pointerenter)="hoverPair.set(v.line.key)" (pointerleave)="hoverPair.set(null)" (click)="onLineClick(v.line, $event)">
            @for (s of v.segs; track $index) {
              <!-- the opacity sits on each piece: on the route's holder it would flatten the pieces into its own plane -->
              <div class="seg" [style.width.px]="s.width" [style.left.px]="-s.width / 2" [style.transform]="s.transform" [style.opacity]="f3(v.op)"></div>
            }
          </div>
          <div class="lbl" aria-hidden="true" [class.hover]="hoverPair() === v.line.key" [class.focused]="isFocusedLine(v.line)"
               [attr.data-pair]="v.line.key" [attr.data-link]="v.line.link ?? null" [attr.data-mx]="f3(v.mx)" [attr.data-my]="f3(v.my)"
               [style.display]="v.hidden ? 'none' : null" [style.opacity]="f3(v.op)" [style.transform]="v.labelTransform">{{ v.line.count }}</div>
        }
      </div>
      @if (shelf().length) {
        <div class="shelf">
          <button type="button" class="shelf-toggle" [attr.aria-expanded]="shelfOpen()" aria-controls="dm-shelf" (click)="shelfOpen.set(!shelfOpen())">
            {{ 'brain.dataModel.shelf' | transloco: { count: shelf().length } }}
          </button>
          <div class="shelf-box" id="dm-shelf" [hidden]="!shelfOpen()">
            <ul>
              @for (id of shelf(); track id) { <li class="shelf-chip" [attr.data-node]="id">{{ shelfLabel(id) }}</li> }
            </ul>
          </div>
        </div>
      }
    </div>
  `,
})
export class Scene3dComponent implements AfterViewInit, OnDestroy {
  readonly model = input.required<ErModel>();
  /** Whether the token holds the schema right on the space: each type's box then carries the pencil that opens its schema. */
  readonly canEdit = input(false);
  readonly editType = output<string>();

  private readonly sceneEl = viewChild.required<ElementRef<HTMLElement>>('scene');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly size = signal<Viewport>(UNMEASURED);
  protected readonly shelfOpen = signal(false);

  protected readonly dist = DIST;
  protected readonly depth = LOOK.depth;
  protected readonly boxW = BOX_W;
  protected readonly kindColour = KIND_COLOUR;
  protected readonly lineWidth = Math.max(LOOK.lineWidth, MIN_LINE_PX);
  protected readonly sheen = String(Math.round((SHEEN_BASE + SHEEN_PER_LIGHT * Math.min(SHEEN_LIGHT_MAX, LOOK.lightStrength)) * SHEEN_STEPS) / SHEEN_STEPS);
  /** The faces of the slab besides the front and the body behind the text, each drawn only while it faces the eye. */
  protected readonly sideFaces: readonly FaceName[] = ['back', 'left', 'right', 'top', 'bottom'];
  /**
   * A box faded below this opacity is hidden outright: Edge drew the farthest box (opacity 0, the look's far opacity) as a pale slab, its faces'
   * opacity 0 not honoured inside the 3D context.
   */
  protected readonly invisible = INVISIBLE_OPACITY;
  protected readonly f1 = f1;
  protected readonly f3 = f3;
  protected readonly f4 = f4;
  protected readonly f5 = f5;

  private readonly scene = computed(() => sceneModelOf(this.model()));
  private readonly home = computed(() => placeScene(this.scene()));
  private readonly open = computed(() => openingView(this.scene(), this.home(), this.size()));
  /** The camera the reader moved to; null while it is the opening view, which then follows the scene's size. */
  private readonly userCam = signal<Camera | null>(null);
  protected readonly cam = computed(() => this.userCam() ?? this.open());
  /** Where the boxes stand while they are not at home (a selection, or a move back). */
  private readonly moved = signal<ReadonlyMap<string, Vec3> | null>(null);
  private readonly positions = computed(() => this.moved() ?? this.home());
  private readonly selection = signal<Selection | null>(null);
  private readonly focus = signal<Focus | null>(null);
  /** The selection's routes are drawn once its boxes have arrived; while they move the lines are straight. */
  private readonly routesOn = signal(false);
  protected readonly hoverPair = signal<string | null>(null);

  protected readonly drawn = computed(() => drawScene(this.scene(), this.positions(), this.cam(), this.size()));
  protected readonly lineViews = computed(() => this.viewLines());
  protected readonly shelf = computed(() => this.scene().shelf);
  protected readonly origin = computed(() => `${f1(this.size().width * HALF + this.cam().px)}px ${f1(this.size().height * HALF + this.cam().py)}px`);
  protected readonly worldTransform = computed(() => cameraTransform(this.cam(), this.size()));

  private readonly noMotion = prefersNoMotion();
  private camMove: CameraMove | null = null;
  private boxMove: BoxMove | null = null;
  private raf = 0;
  private drag: { x: number; y: number; moved: number; button: number; pan: boolean } | null = null;
  /** The last press moved the camera, so the click it ends selects nothing. */
  private dragged = false;
  /** The zoom before a selection, given back when it is left (unless the reader zoomed meanwhile). */
  private preZoom: number | null = null;
  /** The zoom the last Zoom to fit needed (see `zoomFloor`). */
  private fitZoom = ZOOM_MIN;

  ngAfterViewInit(): void {
    this.measure();
    if (!this.noMotion) {
      // the opening: the camera turns from straight on into the opening view
      this.userCam.set({ ...this.open(), turn: 0, tilt: 0 });
      this.animateTo(this.open(), OPEN_MS, true);
    }
  }

  ngOnDestroy(): void { if (this.raf) cancelAnimationFrame(this.raf); }

  /** Read the scene's own size and frame the opening view in it; the tab calls this whenever the window changes. */
  measure(): void {
    const el = this.sceneEl().nativeElement, width = el.clientWidth, height = el.clientHeight;
    const next = width >= MIN_SIDE && height >= MIN_SIDE ? { width, height } : UNMEASURED;
    const now = this.size();
    if (next.width !== now.width || next.height !== now.height) this.size.set(next);
  }

  /** Reset view: the selection left and the opening view back. */
  resetView(): void {
    this.select(null);
    this.animateTo(this.open(), HOME_MS, true);
  }

  /** Zoom to fit: from where the camera is turned, every drawn box framed with the fit margin. */
  zoomToFit(): void {
    const pos = this.positions(), boxes = cloudOf(this.scene()).map((n) => ({ p: pos.get(n.id)!, h: n.height }));
    const fit = fitCamera(this.cam(), boxes, this.size());
    this.fitZoom = fit.zoom;
    this.animateTo(fit, FIT_MS);
  }

  // ---- the camera

  /**
   * The zoom's floor: the bound, lowered to what the opening view, the last Zoom to fit or a selection's plane needed (a large model in a small
   * scene), so the camera never jumps nearer the moment the reader moves it.
   */
  private zoomFloor(): number { return Math.min(ZOOM_MIN, this.open().zoom, this.fitZoom, this.focus()?.camera.zoom ?? ZOOM_MIN); }

  private setCam(c: Camera): void {
    this.camMove = null;
    this.userCam.set(limited(c, this.zoomFloor()));
  }

  /** Move the camera to `to`: eased over `ms` by the shorter way round, or at once under reduced motion; `thenOpen` hands back to the opening view on arrival. */
  private animateTo(target: Camera, ms: number, thenOpen = false): void {
    const from = this.cam(), to = towards(from, limited(target, this.zoomFloor()));
    if (this.noMotion) { this.camMove = null; this.userCam.set(thenOpen ? null : to); return; }
    this.camMove = { from, to, t0: performance.now(), ms, thenOpen };
    this.kick();
  }

  private moveBoxes(to: ReadonlyMap<string, Vec3> | null, ms: number): void {
    const from = this.positions();
    if (this.noMotion) { this.boxMove = null; this.moved.set(to); this.arrived(); return; }
    this.boxMove = { from, to, t0: performance.now(), ms };
    this.kick();
  }

  private arrived(): void { if (this.focus()) this.routesOn.set(true); }

  private kick(): void { if (!this.raf) this.raf = requestAnimationFrame(() => this.frame()); }

  private frame(): void {
    this.raf = 0;
    const now = performance.now();
    let busy = false;
    const m = this.camMove;
    if (m) {
      const u = (now - m.t0) / m.ms;
      if (u >= 1) { this.camMove = null; this.userCam.set(m.thenOpen ? null : m.to); } else { this.userCam.set(between(m.from, m.to, u)); busy = true; }
    }
    const b = this.boxMove;
    if (b) {
      const u = (now - b.t0) / b.ms, to = b.to ?? this.home();
      if (u >= 1) { this.boxMove = null; this.moved.set(b.to); this.arrived(); } else {
        const k = eased(u);
        this.moved.set(new Map([...to].map(([id, p]) => [id, lerp(b.from.get(id) ?? p, p, k)] as const)));
        busy = true;
      }
    }
    if (busy) this.kick();
  }

  // ---- the selection

  private select(sel: Selection | null): void {
    const prev = this.selection();
    if (sameSelection(prev, sel)) return;
    this.selection.set(sel);
    this.routesOn.set(false);
    if (sel) {
      if (!prev) this.preZoom = this.cam().zoom;
      const f = focusOf(this.scene(), this.home(), sel, this.size());
      this.focus.set(f);
      this.moveBoxes(f.plan.positions, FOCUS_MS);
      this.animateTo(f.camera, FOCUS_MS);
      return;
    }
    const left = this.focus();
    this.focus.set(null);
    this.moveBoxes(null, FOCUS_MS);
    if (left && this.preZoom !== null && Math.abs(this.cam().zoom - left.camera.zoom) < TINY_AXIS) this.animateTo({ ...this.cam(), zoom: this.preZoom }, FOCUS_MS);
    this.preZoom = null;
  }

  protected isCore(id: string): boolean { return this.focus()?.core.has(id) ?? false; }
  /** The two end boxes of the hovered line. */
  private readonly hoverEnds = computed(() => {
    const k = this.hoverPair(), l = k ? this.drawn().lines.find((x) => x.key === k) : undefined;
    return new Set(l ? [l.a, l.b] : []);
  });
  protected isHoverEnd(id: string): boolean { return this.hoverEnds().has(id); }
  protected isFocusedLine(l: DrawnLine): boolean {
    const s = this.selection();
    return !!s && (s.kind === 'pair' ? s.key === l.key : l.a === s.id || l.b === s.id);
  }
  /** A box's opacity: its depth fade, less outside a selection's neighbourhood. */
  protected opOf(b: DrawnBox): number {
    const f = this.focus();
    return f && !f.near.has(b.node.id) ? b.op * OUTSIDE_BOX_SHARE : b.op;
  }

  protected onBoxClick(id: string, e: Event): void {
    if (this.dragged || (e.target as Element | null)?.closest?.('.pen')) return;
    this.select({ kind: 'type', id });
  }

  protected onLineClick(l: DrawnLine, e: Event): void {
    e.stopPropagation();
    if (this.dragged) return;
    const s = this.selection();
    this.select(s?.kind === 'pair' && s.key === l.key ? null : { kind: 'pair', key: l.key, a: l.a, b: l.b });
  }

  // ---- input

  protected onDown(e: PointerEvent | MouseEvent): void {
    if ((e.target as Element | null)?.closest?.('.pen, .shelf')) return;
    this.drag = { x: e.clientX, y: e.clientY, moved: 0, button: e.button, pan: e.button === RIGHT_BUTTON || e.shiftKey };
    this.dragged = false;
  }

  protected onMove(e: PointerEvent | MouseEvent): void {
    const d = this.drag;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    d.moved += Math.abs(dx) + Math.abs(dy);
    d.x = e.clientX;
    d.y = e.clientY;
    if (d.moved < DRAG_THRESHOLD) return;
    if (!this.dragged) {
      this.dragged = true;
      const id = (e as PointerEvent).pointerId;
      if (id !== undefined) try { this.sceneEl().nativeElement.setPointerCapture(id); } catch { /* a synthetic pointer has nothing to capture */ }
    }
    const c = this.cam();
    this.setCam(d.pan ? panned(c, dx, dy, this.zoomFloor()) : orbited(c, dx, dy));
  }

  protected onUp(e: PointerEvent | MouseEvent): void {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    // only a left click on empty space leaves the selection
    if (!this.dragged && d.button === 0 && !(e.target as Element | null)?.closest?.('.card, .trace, .shelf')) { this.hoverPair.set(null); this.select(null); }
  }

  protected onWheel(e: WheelEvent): void {
    e.preventDefault();
    this.setCam(wheeled(this.cam(), e, this.zoomFloor()));
  }

  /** The camera keys and Escape, unless the reader is typing in a field or working elsewhere on the page. */
  @HostListener('document:keydown', ['$event'])
  onKey(e: KeyboardEvent): void {
    const a = document.activeElement as HTMLElement | null;
    if (a && a !== document.body && !this.host.nativeElement.contains(a)) return;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable)) return;
    if (e.key === 'Escape') { if (this.selection() || this.hoverPair()) { this.hoverPair.set(null); this.select(null); e.preventDefault(); } return; }
    if (e.key === 'Home') { e.preventDefault(); this.animateTo(this.open(), HOME_MS, true); return; }
    const next = keyed(this.cam(), e.key, e.shiftKey);
    if (!next) return;
    e.preventDefault();
    this.setCam(next);
  }

  // ---- drawing

  /** A box in the world: at its point, turned back by the camera's turn and tilt so it faces the viewer, scaled up by the text floor. */
  protected cardTransform(b: DrawnBox): string {
    const c = this.cam();
    const [x, y, z] = b.p, k = f4(b.comp);
    return `translate3d(${f1(x)}px, ${f1(y)}px, ${f1(z)}px) rotateY(${f3(-c.turn)}deg) rotateX(${f3(c.tilt)}deg) scale3d(${k}, ${k}, ${k})`;
  }

  /** A flat ribbon from a to b in the world, turned about its own axis toward the viewer. */
  private ribbon(a: Vec3, b: Vec3): Ribbon {
    const c = this.cam(), d = sub(b, a), len = Math.hypot(...d);
    const ex: V3 = len > TINY ? [d[0] / len, d[1] / len, d[2] / len] : [1, 0, 0];
    const toViewer = rotateToScene([0, 0, 1], c.turn, c.tilt), along = dot(toViewer, ex);
    const across = sub(toViewer, scaled(ex, along));
    const ez = unit(Math.hypot(...across) < TINY_AXIS ? cross(ex, [0, 1, 0]) : across);
    const ey = cross(ez, ex), m: V3 = [(a[0] + b[0]) * HALF, (a[1] + b[1]) * HALF, (a[2] + b[2]) * HALF];
    const g = (v: number): string => v.toFixed(MATRIX_DIGITS);
    return { width: len, transform: `matrix3d(${g(ex[0])}, ${g(ex[1])}, ${g(ex[2])}, 0, ${g(ey[0])}, ${g(ey[1])}, ${g(ey[2])}, 0, ${g(ez[0])}, ${g(ez[1])}, ${g(ez[2])}, 0, ${f1(m[0])}, ${f1(m[1])}, ${f1(m[2])}, 1)` };
  }

  /** A count label in the world at its point, facing the viewer, drawn at its line's label scale. */
  private labelAt(p: Vec3, z: number): string {
    const c = this.cam(), k = labelScaleAt(c.zoom, z) / (c.zoom * perspectiveScale(z));
    return `translate3d(${f1(p[0])}px, ${f1(p[1])}px, ${f1(p[2])}px) rotateY(${f3(-c.turn)}deg) rotateX(${f3(c.tilt)}deg) scale(${f3(k)}) translate(-50%, -50%)`;
  }

  private viewLines(): LineView[] {
    const { boxes, lines } = this.drawn(), byId = new Map(boxes.map((b) => [b.node.id, b]));
    const f = this.focus(), routes = this.routesOn() && f ? f.routes : null, cam = this.cam(), size = this.size();
    return lines.map((l) => {
      const op = f && !f.core.has(l.a) && !f.core.has(l.b) ? l.op * OTHER_LINE_SHARE : l.op;
      const route = routes?.get(l.key), A = byId.get(l.a), B = byId.get(l.b);
      if (route && A && B) {
        const r = drawRoute(route, A, B, cam, size);
        if (!r) return { line: l, hidden: true, ribbon: null, segs: [], x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, mx: l.mx, my: l.my, z1: l.z1, z2: l.z2, route: null, op, labelTransform: '' };
        const n = r.screen.length, mid = routeMiddle(r), q = (v: number): number => Number(v.toFixed(ROUTE_DIGITS));
        return {
          line: l, hidden: false, ribbon: null, segs: r.pts.slice(1).map((p, i) => this.ribbon(r.pts[i]!, p)),
          x1: r.screen[0]![0], y1: r.screen[0]![1], x2: r.screen[n - 1]![0], y2: r.screen[n - 1]![1], mx: mid.x, my: mid.y, z1: r.z[0]!, z2: r.z[n - 1]!,
          route: JSON.stringify(r.screen.map(([x, y]) => [q(x), q(y)])), op, labelTransform: this.labelAt(mid.p, mid.z),
        };
      }
      const mid: Vec3 = [(l.e1[0] + l.e2[0]) * HALF, (l.e1[1] + l.e2[1]) * HALF, (l.e1[2] + l.e2[2]) * HALF];
      return {
        line: l, hidden: l.hidden, ribbon: this.ribbon(l.e1, l.e2), segs: [], x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, mx: l.mx, my: l.my, z1: l.z1, z2: l.z2,
        route: null, op, labelTransform: this.labelAt(mid, (l.z1 + l.z2) * HALF),
      };
    });
  }

  private readonly transloco = inject(TranslocoService);
  private readonly active = inject(ActiveLanguage);
  /** A type's name as stored; a kind's name in the reader's language (reading the language's signals redraws it when the language changes). */
  protected labelOf(id: string, kind?: string): string {
    if (!kind) return id;
    this.active.revision();
    // Chrono and Files are named as their Brain tabs are; Memories has a word of its own (the tab says Facts).
    const key = kind === 'facts' ? 'brain.dataModel.kind.facts' : kind === 'chrono' ? 'brain.tab.chrono' : 'brain.tab.files';
    return this.transloco.translate(key, {}, this.active.language());
  }
  protected shelfLabel(id: string): string {
    const node = this.scene().nodes.find((n) => n.id === id);
    return this.labelOf(id, node?.kindKey);
  }
}

/** Two selections are the same box, or the same line, or both none. */
function sameSelection(a: Selection | null, b: Selection | null): boolean {
  if (!a || !b) return !a && !b;
  return a.kind === 'type' ? b.kind === 'type' && a.id === b.id : b.kind === 'pair' && a.key === b.key;
}
