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
  ChangeDetectionStrategy, Component, ElementRef, HostListener, afterRenderEffect, computed, effect, inject, input, model, output, signal, untracked, viewChild,
  type AfterViewInit, type OnDestroy,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { HALF, lerp3, midpoint, type Vec3 } from './vec3';
import { pageTranslator } from '../../../core/page-translator';
import type { ErModel } from '../../../core/er-model.types';
import { PluralPipe } from '../../../core/plural.pipe';
import { PhIconComponent } from '../../../shared/ph-icon.component';
import { sceneModelOf, type SceneModel, type SceneNode } from './er-scene-model';
import { boxLabelOf, shownScene } from './categories';
import type { RecordKind } from '../../../core/graph-cloud/record-kinds';
import {
  DIST, cloudOf, drawScene, labelScaleAt, listOrderOf, openingViewCache, perspectiveScale, placeScene, ribbonFrame, widthAfterPanel, type Camera, type DrawnBox, type DrawnLine, type FaceName, type Viewport,
} from './scene-geometry';
import { between, eased, fitCamera, keyed, limited, orbited, panned, towards, wheeled } from './camera';
import {
  coreIdsOf, drawRoute, focusOf, joinsOfPlane, linePairs, planeJoinsKey, routeMiddle, routesOfPlane, sameRoutingPlan, sameSelection, selectionOfBox, type Focus, type Route, type Selection,
} from './selection';
import {
  BOX_W, DRAG_THRESHOLD, FIT_MS, FOCUS_MS, HOME_MS, KIND_COLOUR, LOOK, OPEN_MS, OTHER_LINE_SHARE, OUTSIDE_BOX_SHARE, ZOOM_MIN,
} from './look-defaults';
import { SCENE_3D_STYLES } from './scene-3d.styles';
import { oncePerFrame, prefersNoMotion } from './per-frame';
import { clearDataModelMarks, markRouteProgress, markRouteStep, markSelectionSettled } from './data-model-marks';
import { RoutePump } from './route-pump';
import { isTextField } from '../../../core/text-field';
import { rovingIndex } from '../../../shared/roving-focus';
import { HelpModeService } from '../../../core/help-mode.service';
import { draftFocusPlane, type RoutedPlane } from '../../../core/diagram-layout';
import { ROUTE_STEPS, preloadRouteSteps } from './route-steps-token';
import { RouteMotion, revealShares, routeProgressOf, tipOf, type LineFrame, type MotionRoute } from './route-motion';

/** The arrows that move between the boxes, by the axis `rovingIndex` reads them on: Right and Down to the next box, Left and Up to the previous. */
const BOX_ARROWS: Readonly<Record<string, 'horizontal' | 'vertical'>> = { ArrowRight: 'horizontal', ArrowLeft: 'horizontal', ArrowDown: 'vertical', ArrowUp: 'vertical' };

/** The size the scene assumes while it has none of its own (not laid out yet, or a test without layout), px. */
const UNMEASURED: Viewport = { width: 960, height: 600 };
/** Below this a measured side is no size to frame in, px. */
const MIN_SIDE = 40;
/**
 * A part of the page that keeps the camera keys while focus is in it (the Data model tab's side panels mark themselves so): its PageUp,
 * PageDown, Home and arrows scroll it, never the camera. Escape still leaves the selection there.
 */
const KEEPS_KEYS = '[data-keeps-keys]';
/** The sheen on the front pane grows with the light, up to this strength. */
const SHEEN_BASE = 0.04, SHEEN_PER_LIGHT = 0.08, SHEEN_LIGHT_MAX = 1.5;
/** A line is never drawn thinner than this, px. */
const MIN_LINE_PX = 0.9;
/** Digits written for a position (px), an angle or opacity, a scale, and a perspective scale (the specs compare its order across boxes). */
const POS_DIGITS = 1, FINE_DIGITS = 3, SCALE_DIGITS = 4, PERSPECTIVE_DIGITS = 5;
/** A route's screen points are written to two digits. */
const ROUTE_DIGITS = 2;
/** Below this opacity a box is hidden outright (see `invisible`). */
const INVISIBLE_OPACITY = 0.005;
/** The sheen is rounded to hundredths. */
const SHEEN_STEPS = 100;
/** Two angles (or zooms) this close are the same, degrees. */
const TINY_AXIS = 1e-3;
/** A full turn, degrees. */
const FULL_TURN = 360;
/** A mouse button: the right one pans. */
const RIGHT_BUTTON = 2;
/** The digits written for a ribbon's matrix. */
const MATRIX_DIGITS = 5;
const posText = (v: number): string => v.toFixed(POS_DIGITS);
const fineText = (v: number): string => v.toFixed(FINE_DIGITS);
const scaleText = (v: number): string => v.toFixed(SCALE_DIGITS);
const perspectiveText = (v: number): string => v.toFixed(PERSPECTIVE_DIGITS);
const matrixText = (v: number): string => v.toFixed(MATRIX_DIGITS);
/** Whether two angles, in degrees, are the same up to whole turns. */
const sameAngle = (a: number, b: number): boolean => { const d = Math.abs(a - b) % FULL_TURN; return Math.min(d, FULL_TURN - d) < TINY_AXIS; };
/** The scene's own routing channel: the phone view routes on its own, so neither ends the other's routing (route-steps.ts). */
const ROUTE_CHANNEL = 'data-model-scene';

/** The world's transform: the camera as one CSS transform (to the view centre and pan, zoom on x and y, the flight, tilt, turn). */
function cameraTransform(c: Camera, size: Viewport): string {
  const cx = size.width * HALF + c.px, cy = size.height * HALF + c.py;
  return `translate(${posText(cx)}px, ${posText(cy)}px) scale3d(${scaleText(c.zoom)}, ${scaleText(c.zoom)}, 1) translate3d(${posText(c.fx)}px, ${posText(c.fy)}px, ${posText(c.fly)}px) rotateX(${fineText(-c.tilt)}deg) rotateY(${fineText(c.turn)}deg)`;
}

/** One flat ribbon of a line in the world as the template draws it: its length and its matrix (the frame is `ribbonFrame`'s, in scene-geometry.ts). */
interface Ribbon { readonly width: number; readonly transform: string }

/** A line as the template draws it: its straight ribbon, or the ribbons of its route, and its count. */
interface LineView {
  readonly line: DrawnLine;
  readonly hidden: boolean;
  readonly ribbon: Ribbon | null;
  readonly segs: readonly Ribbon[];
  /** The line's ends, its count's place and their depths, as the template writes them (data attributes, to a fine digit): written once, with the view. */
  readonly x1: string; readonly y1: string; readonly x2: string; readonly y2: string; readonly mx: string; readonly my: string;
  readonly z1: string; readonly z2: string;
  readonly route: string | null;
  /** The line's opacity as written. */
  readonly opText: string;
  readonly labelTransform: string;
  /** A routed line's motion while a step is played (Q-1115): `shoot` (new) or `morph` (changed); null when it stands still. */
  readonly motion: 'shoot' | 'morph' | null;
  /** When the shot leaves after its step was drawn, ms. */
  readonly delay: number;
  /** The electron at the shot's tip, as its transform; null when none flies on this line. */
  readonly electron: string | null;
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
    <div class="scene" #scene tabindex="0" role="group" [attr.aria-label]="'brain.dataModel.sceneKeys' | transloco"
         [style.perspective.px]="dist" [style.perspective-origin]="origin()"
         (pointerdown)="onDown($event)" (pointermove)="onMove($event)" (pointerup)="onUp($event)" (pointercancel)="onUp($event)"
         (wheel)="onWheel($event)" (scroll)="keepStill()" (contextmenu)="$event.preventDefault()">
      <!-- the picture's own name: on an element of its own, because an image role makes everything inside it presentational, buttons included -->
      <div class="picture" role="img" [attr.aria-label]="'brain.dataModel.sceneLabel' | transloco"></div>
      <div class="world" [style.transform]="worldTransform()" [attr.data-turn]="cam().turn" [attr.data-tilt]="cam().tilt" [attr.data-zoom]="scaleText(cam().zoom)"
           [attr.data-px]="fineText(cam().px)" [attr.data-py]="fineText(cam().py)" [attr.data-fly]="fineText(cam().fly)" [attr.data-fx]="fineText(cam().fx)" [attr.data-fy]="fineText(cam().fy)"
           [style.--d.px]="depth" [style.--sheen]="sheen" [style.--lw.px]="lineWidth">
        @for (b of drawn().boxes; track b.node.kind + ':' + b.node.id) {
          <div class="card" [class.kindbox]="b.node.kind === 'kind'" [class.endpoint]="b.node.kind === 'endpoint'" [class.undeclared]="b.node.kind === 'type' && !b.node.declared"
               [class.sel]="isCore(b.node.id)" [class.end]="isHoverEnd(b.node.id)" [class.hit]="marked().has(b.node.id)" [class.hit-current]="current() === b.node.id"
               [attr.data-node]="b.node.id" [attr.data-type]="b.node.kind === 'type' ? b.node.id : null" [attr.data-kind]="b.node.kindKey ?? null"
               [attr.data-sx]="fineText(b.sx)" [attr.data-sy]="fineText(b.sy)" [attr.data-w]="fineText(b.w)" [attr.data-h]="fineText(b.h)"
               [attr.data-depth]="fineText(b.z)" [attr.data-s]="perspectiveText(b.s)" [attr.data-op]="scaleText(b.op)" [attr.data-comp]="scaleText(b.comp)"
               [style.width.px]="boxW" [style.height.px]="b.node.height" [style.left.px]="-boxW / 2" [style.top.px]="-b.node.height / 2"
               [style.visibility]="b.op < invisible ? 'hidden' : null" [style.transform]="cardTransform(b)" [style.--kc]="b.node.kindKey ? kindColour[b.node.kindKey] : null"
               [attr.tabindex]="b.node.id === stopId() ? 0 : -1" (focus)="rover.set(b.node.id)" role="group" [attr.aria-current]="isCore(b.node.id) ? 'true' : null"
               [attr.aria-label]="b.node.count | plural:'brain.dataModel.records':{ name: labelOf(b.node) }"
               (click)="onBoxClick(b.node, $event)" (keydown.enter)="onBoxKey(b.node, $event)" (keydown.space)="onBoxKey(b.node, $event)">
            <div class="fc" data-face="front" aria-hidden="true" [style.--fc]="b.faces.front" [style.opacity]="opOf(b)"></div>
            @for (f of sideFaces; track f) {
              <div class="fc" [attr.data-face]="f" aria-hidden="true" [style.--fc]="b.faces[f]" [style.display]="b.faces[f] ? null : 'none'" [style.opacity]="opOf(b)"></div>
            }
            @if (b.selfCount) { <span class="trace self" aria-hidden="true" [attr.data-pair]="b.node.id + '|' + b.node.id" [style.opacity]="opOf(b)"></span> }
            <div class="plane fc" data-face="fill" [style.--fc]="b.faces.fill" [style.opacity]="opOf(b)">
              <div class="face">
                <span class="head">
                  <span class="nm" [attr.title]="labelOf(b.node)">{{ labelOf(b.node) }}</span>
                  @if (b.selfCount) {
                    <span class="selfj" aria-hidden="true" [attr.title]="b.selfCount | plural:'brain.dataModel.selfJoin'">↻{{ b.selfCount }}</span>
                  }
                  <span class="cnt">{{ b.node.count }}</span>
                  @if (canEdit() && b.node.kind === 'type') {
                    <!-- tabindex -1: the boxes are one Tab stop (design 9.2); a keyboard user edits through the details panel's pencil -->
                    <button type="button" class="pen" tabindex="-1" (click)="editType.emit(b.node.id)" (keydown.enter)="$event.preventDefault(); editType.emit(b.node.id)"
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
                    <span class="row"><span class="pn" [attr.title]="r.name">{{ r.name }}</span>@if (r.required) {<span class="rq" role="img" [attr.aria-label]="'brain.dataModel.requiredMark' | transloco" [attr.title]="'brain.dataModel.requiredMark' | transloco">*</span>}@if (r.enumValues) {<span class="en">{{ 'brain.dataModel.enumMark' | transloco }}</span>}<span class="pt">{{ r.type ?? '' }}</span></span>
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
               [attr.data-x1]="v.x1" [attr.data-y1]="v.y1" [attr.data-x2]="v.x2" [attr.data-y2]="v.y2" [attr.data-z1]="v.z1" [attr.data-z2]="v.z2"
               [attr.data-hidden]="v.hidden ? '1' : '0'" [attr.data-route]="v.route ? '1' : null" [attr.data-pts]="v.route"
               [attr.data-motion]="v.motion" [attr.data-delay]="v.motion === 'shoot' ? v.delay : null"
               [style.display]="v.hidden ? 'none' : null" [style.width.px]="v.ribbon?.width ?? null" [style.left.px]="v.ribbon ? -v.ribbon.width / 2 : null"
               [style.transform]="v.ribbon?.transform ?? null" [style.opacity]="v.route ? null : v.opText"
               (pointerenter)="hoverPair.set(v.line.key)" (pointerleave)="hoverPair.set(null)" (click)="onLineClick(v.line, $event)">
            @for (s of v.segs; track $index) {
              <!-- the opacity sits on each piece: on the route's holder it would flatten the pieces into its own plane -->
              <div class="seg" [style.width.px]="s.width" [style.left.px]="-s.width / 2" [style.transform]="s.transform" [style.opacity]="v.opText"></div>
            }
            @if (v.electron) { <div class="electron" [attr.data-pair]="v.line.key" [style.transform]="v.electron"></div> }
          </div>
          <div class="lbl" aria-hidden="true" [class.hover]="hoverPair() === v.line.key" [class.focused]="isFocusedLine(v.line)"
               [attr.data-pair]="v.line.key" [attr.data-link]="v.line.link ?? null" [attr.data-mx]="v.mx" [attr.data-my]="v.my"
               [style.display]="v.hidden || v.motion === 'shoot' ? 'none' : null" [style.opacity]="v.opText" [style.transform]="v.labelTransform">{{ v.line.count }}</div>
        }
      </div>
      <!-- while the pick's lines are still routed (Q-1115): a hairline that grows with the steps; the status stays on the page so a change is read -->
      @if (routing()) {
        <div class="route-hair" aria-hidden="true" [attr.data-progress]="fineText(routeProgress())"><i [style.transform]="'scaleX(' + fineText(routeProgress()) + ')'"></i></div>
        @if (helpShown()) {
          <div class="route-words">
            <p class="route-state">{{ 'brain.dataModel.routing' | transloco }}</p>
            <p class="route-help">{{ 'brain.dataModel.routingHelp' | transloco }}</p>
          </div>
        }
      }
      <p class="sr-only route-status" role="status">{{ routing() ? ('brain.dataModel.routing' | transloco) : '' }}</p>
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
  /**
   * The element whose focus the camera keys and Escape answer to: the tab's own, so they work while focus is on its Reset view, Zoom to fit or "?"
   * as well as in the scene. Alone, the scene answers to its own element and to the page's body.
   */
  readonly keyRoot = input<HTMLElement | null>(null);
  /** The kinds of record switched off in the bar (bundle-431, Q-1056): their boxes and lines are not drawn, framed or brought forward. */
  readonly hidden = input<ReadonlySet<RecordKind>>(new Set());
  /** The search's hits, drawn with an outline, and the current one, drawn stronger. */
  readonly marked = input<ReadonlySet<string>>(new Set());
  readonly current = input<string | null>(null);
  /**
   * The selection, two-way (design 8.3): a click, a key, Escape or a click beside the boxes writes it, and the tab may write it. A selection of
   * anything the shown scene does not draw is written back as null, so neither side can leave one standing on a box that is gone.
   */
  readonly selection = model<Selection | null>(null);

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
  protected readonly fineText = fineText;
  protected readonly scaleText = scaleText;
  protected readonly perspectiveText = perspectiveText;

  private readonly scene = computed(() => sceneModelOf(this.model()));
  private readonly home = computed(() => placeScene(this.scene()));
  /** The opening view per scene size, kept for the few sizes a panel opening and closing moves between (design 10.3). */
  private readonly openingOf = openingViewCache();
  private readonly open = computed(() => this.openingOf(this.scene(), this.home(), this.size()));
  /** The scene without the switched-off kinds: what is drawn, framed, focused and kept on the shelf. `home` and `open` stay on the whole model. */
  private readonly shown = computed(() => shownScene(this.scene(), this.hidden()));
  /** The camera the reader moved to; null while it is the opening view, which then follows the scene's size. */
  private readonly userCam = signal<Camera | null>(null);
  protected readonly cam = computed(() => this.userCam() ?? this.open());
  /** Where the boxes stand while they are not at home (a selection, or a move back). */
  private readonly moved = signal<ReadonlyMap<string, Vec3> | null>(null);
  private readonly positions = computed(() => this.moved() ?? this.home());
  /** The selection the boxes and camera were last moved for; the model may run ahead of it until the effect below catches up. */
  private applied: Selection | null = null;
  /** The shown scene the selection was last brought forward in. */
  private appliedShown: SceneModel | null = null;
  private readonly focus = signal<Focus | null>(null);
  /** The selection's routes are drawn once its boxes have arrived; while they move the lines are straight. */
  private readonly routesOn = signal(false);
  /** The host the plane's lines are routed through, step by step (`routeInSteps`, Q-1114; a spec gives its own). */
  private readonly routeSteps = inject(ROUTE_STEPS);
  /** The app's Help switch: the routing's words and help line show only while it is on. */
  protected readonly helpShown = inject(HelpModeService).openByDefault;
  /** The lines of the steps drawn so far, and how each moves to the newest step (layout B). */
  private readonly motion = new RouteMotion();
  /** The clock the lines are drawn at: set when a step is drawn and at each frame while a line moves. */
  private readonly lineClock = signal(0);
  /** A line is moving, so the frame loop keeps running for it. */
  private linesMoving = false;
  /**
   * The newest step of the pick's routing, kept until the boxes have landed. Before the router's first state it is the pick's own first lines
   * (`draft`, `draftFocusPlane`): drawn at landing, they settle the pick, but they are no step of the router and write no route-step mark.
   */
  private latestStep: { readonly routes: ReadonlyMap<string, Route>; readonly draft?: boolean } | null = null;
  /**
   * A step of the routing now running has been drawn. Until it has, the lines are drawn straight: the lines the motion still holds are the old
   * plane's (a resize routes the plane again), and drawn against the new plane's boxes they would run through them; and a routing that fails
   * before its first step must not leave them standing.
   */
  private readonly stepDrawn = signal(false);
  /** Each step drawn that changes the lines writes a route-step mark: for a pick's routing, never for a resize's, which is no pick. */
  private markSteps = false;
  /** A pick's routing has not drawn a router step yet: a refocus before it (after the draft settled the pick) keeps writing the pick's marks. */
  private awaitingStep = false;
  /** How many lines the plane's routing holds (`joinsOfPlane`): the electron cap goes by it. */
  private planeLines = 0;
  /** What each drawn line was last built as, by the drawn line: a line that stands still is built once, not once per frame. */
  private readonly viewCache = new WeakMap<DrawnLine, { readonly f: Focus | null; readonly route: MotionRoute | null; readonly view: LineView }>();
  /** Ends the routing of the selection now routed: a new pick, Escape, or the scene going away. */
  private routeAbort: AbortController | null = null;
  /** The routing now running or done for the selection: what a step is turned into routes with, and what a refocus compares its plane with. */
  private routeRun: { readonly ctl: AbortController; readonly scene: SceneModel; plan: Focus['plan']; readonly joins: string; failed: boolean } | null = null;
  /** What the host hands over, held for the next animation frame: one step drawn per frame, the newest, and only a step drawn is converted into routes. */
  private readonly pump = new RoutePump(() => this.kick());

  // the routing host's chunk is loaded as the scene opens, so a pick does not wait for it; a failed load is the pick's own error when it needs it
  constructor() { void preloadRouteSteps().catch(() => undefined); }
  /** The steps are still coming: the hairline and the status show. */
  protected readonly routing = signal(false);
  protected readonly routeProgress = signal(0);
  protected readonly hoverPair = signal<string | null>(null);

  /** The drawn boxes in the tab's list order (design 9.2): the plain arrow keys move between them in this order. */
  private readonly order = computed(() => listOrderOf(this.shown()).map((n) => n.id));
  /** The box the boxes' one Tab stop was last moved to (a focus, an arrow, a selection); null until then. */
  protected readonly rover = signal<string | null>(null);
  /** The one box that takes Tab: the last one moved to while it is drawn, else the first in list order. */
  protected readonly stopId = computed(() => { const ids = this.order(), r = this.rover(); return r !== null && ids.includes(r) ? r : ids[0] ?? null; });

  protected readonly drawn = computed(() => drawScene(this.shown(), this.positions(), this.cam(), this.size()));
  protected readonly lineViews = computed(() => this.viewLines());
  protected readonly shelf = computed(() => this.shown().shelf);
  protected readonly origin = computed(() => `${posText(this.size().width * HALF + this.cam().px)}px ${posText(this.size().height * HALF + this.cam().py)}px`);
  protected readonly worldTransform = computed(() => cameraTransform(this.cam(), this.size()));

  private readonly noMotion = prefersNoMotion();
  private camMove: CameraMove | null = null;
  private boxMove: BoxMove | null = null;
  private raf = 0;
  /** The press being dragged: where the pointer was last, how far it has travelled, and the moves not yet applied to the camera (one update per frame). */
  private drag: { x: number; y: number; moved: number; button: number; pan: boolean; dx: number; dy: number } | null = null;
  private readonly dragFrame = oncePerFrame(() => this.applyDrag());
  /** Watches the scene's own size: the help opening or the sidebar collapsing changes it with no window resize. */
  private watcher: ResizeObserver | null = null;
  /** The last press moved the camera, so the click it ends selects nothing. */
  private dragged = false;
  /** The zoom before a selection, given back when it is left (unless the reader zoomed meanwhile). */
  private preZoom: number | null = null;
  /** The zoom the last Zoom to fit needed (see `zoomFloor`). */
  private fitZoom = ZOOM_MIN;
  /** A new selection not yet drawn: set by `apply`, taken by `drawStep` (boxes landed and a step there), which alone writes the settled mark. */
  private pickPending = false;

  /**
   * A box the camera fades out of sight is hidden outright (see `invisible`), and a browser drops focus from a hidden element to the page's body:
   * focus that was on it (or on its pencil) goes to the scene, which the keyboard reader can still move the camera from.
   */
  protected readonly keepFocusInView = afterRenderEffect(() => {
    this.drawn();
    const card = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>('.card');
    if (card && this.host.nativeElement.contains(card) && card.style.visibility === 'hidden') this.sceneEl().nativeElement.focus({ preventScroll: true });
  });

  /**
   * The selection written from outside, or the switches changed under it: a selection the shown scene does not draw is written back as null;
   * a new one moves the boxes and camera as a click would; one still shown under changed switches is brought forward again (its neighbours changed).
   */
  protected readonly follow = effect(() => {
    const sel = this.selection(), shown = this.shown();
    untracked(() => this.followSelection(sel, shown));
  });

  ngAfterViewInit(): void {
    this.measure();
    if (typeof ResizeObserver === 'function') {
      this.watcher = new ResizeObserver(() => this.measureSoon());
      this.watcher.observe(this.sceneEl().nativeElement);
    }
    if (!this.noMotion) {
      // the opening: the camera turns from straight on into the opening view
      this.userCam.set({ ...this.open(), turn: 0, tilt: 0 });
      this.animateTo(this.open(), OPEN_MS, true);
    }
  }

  ngOnDestroy(): void {
    this.routeAbort?.abort();
    if (this.raf) cancelAnimationFrame(this.raf);
    this.measureFrame.cancel();
    this.dragFrame.cancel();
    this.watcher?.disconnect();
  }

  private readonly measureFrame = oncePerFrame(() => this.measure());

  /** Read the scene's size at the next frame, however many times it is asked before then (the observer and the tab's window resize ask). */
  measureSoon(): void { this.measureFrame.ask(); }

  /**
   * The tab opens a panel beside the scene in this turn, taking `dx` px of its width (a pick opens the details panel): the selection applied in this
   * turn is planned for the width the scene is left, which the measure after the panel opened then finds, so the pick routes once (Q-1115 S1).
   */
  expectWidthChange(dx: number): void { this.size.set(widthAfterPanel(this.size(), dx, UNMEASURED, MIN_SIDE)); }

  /** Read the scene's own size and frame the opening view in it; a selection's plane is built again for the new size. */
  measure(): void {
    const el = this.sceneEl().nativeElement, width = el.clientWidth, height = el.clientHeight;
    const next = width >= MIN_SIDE && height >= MIN_SIDE ? { width, height } : UNMEASURED;
    const now = this.size();
    if (next.width === now.width && next.height === now.height) return;
    this.size.set(next);
    this.refocus();
  }

  /**
   * Reset view: the selection left and the opening view back, framed in the size the scene has now: it is measured first, so a panel that
   * opened or closed since the last measure does not leave the camera framed for the old width (design 10.3).
   */
  resetView(): void {
    this.select(null);
    this.measure();
    this.animateTo(this.open(), HOME_MS, true);
  }

  /** Zoom to fit: from where the camera is turned, every drawn box framed with the fit margin (a switched-off kind's boxes are not drawn). */
  zoomToFit(): void {
    const pos = this.positions(), boxes = cloudOf(this.shown()).map((n) => ({ p: pos.get(n.id)!, h: n.height }));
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

  /** The boxes stand where the move put them: the newest routing step is drawn, if one is there yet (`drawStep`). */
  private arrived(): void {
    if (!this.focus()) return;
    // a step held for the frame is turned into routes first, while the lines are not yet on: it is drawn once, below
    if (this.pump.pending()) this.takeStep();
    this.routesOn.set(true);
    this.drawStep();
  }

  // ---- the routing (Q-1115)

  /**
   * Route a focus's plane in steps. A new pick (`fresh`) starts on an empty plane; a resize under the standing selection keeps the lines drawn, so
   * they glide to the new plane's routes. The previous routing is aborted first, and a step that still reaches this call after its abort is
   * dropped here, whatever the host does: a slow old pick never draws on the new pick's plane.
   */
  private startRouting(f: Focus, fresh: boolean): void {
    this.routeAbort?.abort();
    const ctl = new AbortController(), scene = this.shown();
    this.routeAbort = ctl;
    if (fresh) this.motion.clear();
    const pairs = linePairs(scene);
    // a plane that joins nothing has nothing to wait for: no hairline, no status
    this.planeLines = joinsOfPlane(f.plan.plane, pairs);
    this.markSteps = fresh || this.pickPending || this.awaitingStep;
    if (fresh) this.awaitingStep = true;
    // draw then refine (Q-1115): a pick not yet settled draws its own first lines as its boxes land, and the router's first state glides them
    this.latestStep = this.markSteps ? { routes: routesOfPlane(scene, f.plan, draftFocusPlane(f.plan, pairs)), draft: true } : null;
    this.pump.reset();
    const run = { ctl, scene, plan: f.plan, joins: planeJoinsKey(f.plan.plane, pairs), failed: false };
    this.routeRun = run;
    this.stepDrawn.set(false);
    this.routing.set(this.planeLines > 0);
    this.routeProgress.set(0);
    // the host's steps are held for the frame (route-pump.ts): the first one is drawn as it arrives, the rest one a frame, the newest
    const onStep = (plane: RoutedPlane, index: number, last: boolean): void => {
      if (ctl.signal.aborted) return;
      if (this.pump.step(plane, index, last)) this.takeStep();
    };
    const onProgress = (index: number): void => {
      if (ctl.signal.aborted) return;
      if (this.pump.progress(index)) this.takeStep();
    };
    this.routeSteps(f.plan, pairs, onStep, ctl.signal, { channel: ROUTE_CHANNEL, onProgress }).catch((e: unknown) => {
      if (ctl.signal.aborted) return;
      // a routing that failed draws no step and leaves no trace: the lines stay straight (the draft goes; a pick still waiting for its boxes is
      // settled as they land, drawStep), the step held for the frame goes, and a later resize's step is no pick's; the failure is reported
      run.failed = true;
      this.routing.set(false);
      this.pump.reset();
      this.awaitingStep = false;
      if (this.latestStep?.draft) this.latestStep = null;
      (globalThis as { reportError?: (e: unknown) => void }).reportError?.(e);
    });
  }

  /**
   * Whether the routing now running (or done) is the one `f` needs: the same boxes, depth, camera angles and joins, so only the zoom or the view's
   * size changed (a panel opened beside the scene, a kind switched off that the plane does not hold). Its steps then go on and the lines stay as drawn:
   * a pick routes once. The routing is then given the new plan, which converts the same routes.
   */
  private keepsRouting(f: Focus): boolean {
    const run = this.routeRun;
    if (!run || run.failed || run.ctl.signal.aborted || run.joins !== planeJoinsKey(f.plan.plane, linePairs(this.shown())) || !sameRoutingPlan(run.plan, f.plan)) return false;
    run.plan = f.plan;
    return true;
  }

  /**
   * Take what the host handed over for this frame (route-pump.ts): the newest step is turned into routes (the only one that is) and drawn once the
   * boxes have landed, and the router's progress moves the hairline and writes a route-progress mark, whether the step brought a new state or not.
   */
  private takeStep(): void {
    const run = this.routeRun, t = this.pump.take();
    if (!run || run.failed || run.ctl.signal.aborted) return;
    if (t.step) {
      this.latestStep = { routes: routesOfPlane(run.scene, run.plan, t.step.plane) };
      this.routing.set(!t.step.last && this.planeLines > 0);
      if (this.routesOn()) this.drawStep();
    }
    if (t.index === null) return;
    this.routeProgress.set(routeProgressOf(t.index, t.step?.last ?? false));
    if (this.markSteps) markRouteProgress();
  }

  /** The selection is left: its routing ends and its lines go. */
  private stopRouting(): void {
    this.routeAbort?.abort();
    this.routeAbort = null;
    this.routeRun = null;
    this.awaitingStep = false;
    this.pump.reset();
    this.motion.clear();
    this.latestStep = null;
    this.stepDrawn.set(false);
    this.routing.set(false);
  }

  /**
   * Draw the newest step once the boxes have landed: new lines shoot, changed lines glide, gone lines drop (route-motion.ts). The first step drawn
   * for a new pick marks it settled for the bench (data-model-marks.ts), at the first moment both its boxes and a step are there; a switch toggle
   * or a resize that brings the standing selection forward again is no pick and writes no settled mark (review-1061 finding 3).
   */
  private drawStep(): void {
    const s = this.latestStep, f = this.focus();
    if (f && !s && this.pickPending && this.routeRun?.failed) { this.pickPending = false; markSelectionSettled(); }
    if (!s || !f) return;
    if (!s.draft) this.awaitingStep = false;
    const now = performance.now(), picked = [...f.core][0];
    const changed = this.motion.step(s.routes, now, {
      motion: !this.noMotion, core: f.core, lines: this.planeLines, origin: (picked !== undefined ? f.plan.positions.get(picked) : undefined) ?? null,
    });
    this.stepDrawn.set(true);
    this.lineClock.set(now);
    // one mark per step that changed what is drawn: the router hands its final plane over twice, and a resize's steps are no pick's
    if (changed && this.markSteps && !s.draft) markRouteStep();
    if (this.pickPending) { this.pickPending = false; markSelectionSettled(); }
    if (!this.noMotion && this.motion.busy(now)) { this.linesMoving = true; this.kick(); }
  }

  private kick(): void { if (!this.raf) this.raf = requestAnimationFrame(() => this.frame()); }

  private frame(): void {
    this.raf = 0;
    // the host's newest step and progress of this frame: at most one step is drawn per frame
    this.pump.frame();
    if (this.pump.pending()) this.takeStep();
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
        this.moved.set(new Map([...to].map(([id, p]) => [id, lerp3(b.from.get(id) ?? p, p, k)] as const)));
        busy = true;
      }
    }
    if (this.linesMoving) {
      this.lineClock.set(now);
      this.motion.prune(now);
      this.linesMoving = this.motion.busy(now);
      busy ||= this.linesMoving;
    }
    if (busy) this.kick();
  }

  // ---- the selection

  /** Whether the shown scene draws every box a selection names, and a line's two ends are two boxes (the second guard, design 8.3). */
  private isDrawn(sel: Selection, shown: SceneModel): boolean {
    const cloud = cloudOf(shown), ids = coreIdsOf(sel);
    if (sel.kind === 'pair' && sel.a === sel.b) return false;
    const has = (id: string): boolean => cloud.some((n) => n.id === id && (sel.kind === 'pair' || (sel.kind === 'record-kind') === (n.kind === 'kind')));
    return ids.every(has);
  }

  /** A selection made in the scene (a click, a key, Escape, Reset view): written to the model and applied at once. */
  private select(sel: Selection | null): void {
    if (sel && !this.isDrawn(sel, this.shown())) return;
    this.selection.set(sel);
    this.apply(sel);
  }

  private followSelection(sel: Selection | null, shown: SceneModel): void {
    const shownChanged = shown !== this.appliedShown;
    this.appliedShown = shown;
    if (sel && !this.isDrawn(sel, shown)) {
      this.selection.set(null);
      sel = null;
    }
    if (!sameSelection(this.applied, sel)) this.apply(sel);
    else if (sel && shownChanged) this.refocus();
  }

  /** Move the boxes and camera for a selection: its neighbourhood forward, or every box back home. */
  private apply(sel: Selection | null): void {
    const prev = this.applied;
    if (sameSelection(prev, sel)) return;
    this.applied = sel;
    this.routesOn.set(false);
    clearDataModelMarks();
    this.pickPending = sel !== null;
    // Tab enters the boxes at the selected one (design 9.2)
    if (sel && sel.kind !== 'pair') this.rover.set(coreIdsOf(sel)[0] ?? null);
    if (sel) {
      if (!prev) this.preZoom = this.cam().zoom;
      this.bringForward(sel, true, true);
      return;
    }
    const left = this.focus();
    this.stopRouting();
    this.focus.set(null);
    this.moveBoxes(null, FOCUS_MS);
    if (left && this.preZoom !== null && Math.abs(this.cam().zoom - left.camera.zoom) < TINY_AXIS) this.animateTo({ ...this.cam(), zoom: this.preZoom }, FOCUS_MS);
    this.preZoom = null;
  }

  /**
   * The selection's neighbourhood on the focus plane for the scene's size: its boxes move there, its lines are routed in steps, and the camera
   * faces it when `face` says so. A new pick (`fresh`) starts its lines afresh; the same selection brought forward again keeps them to glide on.
   */
  private bringForward(sel: Selection, face: boolean, fresh = false): void {
    const f = focusOf(this.shown(), this.home(), sel, this.size());
    this.focus.set(f);
    // the routing that is running (or done) already holds this plane: it goes on and the lines stay drawn, so a pick routes once
    if (fresh || !this.keepsRouting(f)) { this.routesOn.set(false); this.startRouting(f, fresh); }
    this.moveBoxes(f.plan.positions, FOCUS_MS);
    if (face) this.animateTo(f.camera, FOCUS_MS);
  }

  /**
   * The scene's size changed under a selection: its plane is built again for the new size. The camera follows the plane's zoom and pan only while it
   * still faces the plane; a reader who turned away keeps their view.
   */
  private refocus(): void {
    const sel = this.applied, was = this.focus();
    if (!sel || !was) return;
    const c = this.cam(), m = this.camMove;
    const faces = (at: Camera): boolean => sameAngle(at.turn, was.camera.turn) && sameAngle(at.tilt, was.camera.tilt);
    // a camera still on its way to the old plane's camera faces the plane as good as arrived: its move is retargeted to the new plane's camera
    this.bringForward(sel, faces(c) || (!!m && !m.thenOpen && faces(m.to)));
  }

  protected isCore(id: string): boolean { return this.focus()?.core.has(id) ?? false; }
  /** The two end boxes of the hovered line. */
  private readonly hoverEnds = computed(() => {
    const k = this.hoverPair(), l = k ? this.drawn().lines.find((x) => x.key === k) : undefined;
    return new Set(l ? [l.a, l.b] : []);
  });
  protected isHoverEnd(id: string): boolean { return this.hoverEnds().has(id); }
  protected isFocusedLine(l: DrawnLine): boolean {
    const s = this.applied;
    // `applied` is no signal: reading `focus()` (which follows the selection) makes the template's call re-run when the selection changes
    this.focus();
    if (!s) return false;
    if (s.kind === 'pair') return s.key === l.key;
    const id = coreIdsOf(s)[0];
    return l.a === id || l.b === id;
  }
  /** A box's opacity: its depth fade, less outside a selection's neighbourhood. */
  protected opOf(b: DrawnBox): number {
    const f = this.focus();
    return f && !f.near.has(b.node.id) ? b.op * OUTSIDE_BOX_SHARE : b.op;
  }

  protected onBoxClick(node: SceneNode, e: Event): void {
    if (this.dragged || (e.target as Element | null)?.closest?.('.pen')) return;
    this.select(selectionOfBox(node));
  }

  /** Enter or Space on a focused box selects it (not on a button inside it, which has its own Enter). */
  protected onBoxKey(node: SceneNode, e: Event): void {
    if (e.target !== e.currentTarget) return;
    e.preventDefault();
    this.select(selectionOfBox(node));
  }

  protected onLineClick(l: DrawnLine, e: Event): void {
    e.stopPropagation();
    if (this.dragged) return;
    const s = this.applied;
    this.select(s?.kind === 'pair' && s.key === l.key ? null : { kind: 'pair', key: l.key, a: l.a, b: l.b });
  }

  // ---- input

  protected onDown(e: PointerEvent | MouseEvent): void {
    if ((e.target as Element | null)?.closest?.('.pen, .shelf')) return;
    this.drag = { x: e.clientX, y: e.clientY, moved: 0, button: e.button, pan: e.button === RIGHT_BUTTON || e.shiftKey, dx: 0, dy: 0 };
    this.dragged = false;
  }

  protected onMove(e: PointerEvent | MouseEvent): void {
    const d = this.drag;
    if (!d) return;
    // no button is down: the press was let go outside the scene and no release reached it, so it is no drag any more
    if (e.buttons === 0) { this.dragFrame.flush(); this.drag = null; this.grabbing(false); return; }
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    d.moved += Math.abs(dx) + Math.abs(dy);
    d.x = e.clientX;
    d.y = e.clientY;
    if (d.moved < DRAG_THRESHOLD) return;
    if (!this.dragged) {
      this.dragged = true;
      this.grabbing(true);
      const id = (e as PointerEvent).pointerId;
      if (id !== undefined) try { this.sceneEl().nativeElement.setPointerCapture(id); } catch { /* a synthetic pointer has nothing to capture */ }
    }
    d.dx += dx;
    d.dy += dy;
    this.dragFrame.ask();
  }

  /**
   * The grabbing cursor, on the scene only while a drag moves: set on the element itself, so a press that is a click restyles nothing (a state rule
   * changed an inherited property on the root of every box and line at each press, before the click was handled: Q-1115).
   */
  private grabbing(on: boolean): void { this.sceneEl().nativeElement.classList.toggle('grabbing', on); }

  /** The moves since the last camera update, as one move (the pointer moves faster than the browser draws). */
  private applyDrag(): void {
    const d = this.drag;
    if (!d || (!d.dx && !d.dy)) return;
    const { dx, dy } = d, c = this.cam();
    d.dx = 0;
    d.dy = 0;
    this.setCam(d.pan ? panned(c, dx, dy, this.zoomFloor()) : orbited(c, dx, dy));
  }

  protected onUp(e: PointerEvent | MouseEvent): void {
    const d = this.drag;
    if (!d) return;
    this.dragFrame.flush();
    this.drag = null;
    this.grabbing(false);
    // only a left click on empty space leaves the selection
    if (!this.dragged && d.button === 0 && !(e.target as Element | null)?.closest?.('.card, .trace, .shelf')) { this.hoverPair.set(null); this.select(null); }
  }

  protected onWheel(e: WheelEvent): void {
    e.preventDefault();
    this.setCam(wheeled(this.cam(), e, this.zoomFloor()));
  }

  /** The scene never scrolls: a focus move onto a box outside its box may scroll the hidden overflow, and the world would stand shifted with no way back. */
  protected keepStill(): void {
    const s = this.sceneEl().nativeElement;
    if (s.scrollTop || s.scrollLeft) { s.scrollTop = 0; s.scrollLeft = 0; }
  }

  /** The camera keys and Escape, unless the reader is typing in a field or working elsewhere on the page. */
  @HostListener('document:keydown', ['$event'])
  onKey(e: KeyboardEvent): void {
    const a = document.activeElement as HTMLElement | null;
    if (a && a !== document.body && !(this.keyRoot() ?? this.host.nativeElement).contains(a)) return;
    // a key a field took (the search's Escape that emptied it) or one sent to a field is the field's, wherever the focus stands
    if (isTextField(a) || e.defaultPrevented || (e.target instanceof HTMLElement && isTextField(e.target))) return;
    if (e.key === 'Escape') { if (this.selection() || this.hoverPair()) { this.hoverPair.set(null); this.select(null); e.preventDefault(); } return; }
    if (a?.classList.contains('card') && this.stepBox(a, e)) return;
    // the camera keys stay with a part of the page that scrolls by them (a side panel, design 8.5 m8): PageUp, PageDown and Home scroll it
    if (a?.closest(KEEPS_KEYS)) return;
    if (e.key === 'Home') { e.preventDefault(); this.animateTo(this.open(), HOME_MS, true); return; }
    // a key with Ctrl, Cmd or Alt is a browser shortcut (Ctrl and + zooms the page; Alt and an arrow goes back): never the camera's, as `stepBox` leaves them
    const next = e.ctrlKey || e.metaKey || e.altKey ? null : keyed(this.cam(), e.key, e.shiftKey, this.zoomFloor());
    if (!next) return;
    e.preventDefault();
    this.setCam(next);
  }

  /**
   * A plain arrow on a focused box moves the focus and the Tab stop to the next drawn box in list order (Right and Down) or the previous one
   * (Left and Up), and leaves the camera; with Shift (or another modifier) the arrow is the camera's. True when the key was taken.
   */
  private stepBox(card: HTMLElement, e: KeyboardEvent): boolean {
    const axis = BOX_ARROWS[e.key];
    if (!axis || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return false;
    const ids = this.order(), to = ids[rovingIndex(e.key, ids.indexOf(card.dataset['node'] ?? ''), ids.length, { axis, wrap: false })];
    if (to === undefined) return false;
    e.preventDefault();
    this.rover.set(to);
    Array.from(this.host.nativeElement.querySelectorAll<HTMLElement>('.world .card')).find((c) => c.dataset['node'] === to)?.focus({ preventScroll: true });
    return true;
  }

  // ---- drawing

  /** A box in the world: at its point, turned back by the camera's turn and tilt so it faces the viewer, scaled up by the text floor. */
  protected cardTransform(b: DrawnBox): string {
    const c = this.cam();
    const [x, y, z] = b.p, k = scaleText(b.comp);
    return `translate3d(${posText(x)}px, ${posText(y)}px, ${posText(z)}px) rotateY(${fineText(-c.turn)}deg) rotateX(${fineText(c.tilt)}deg) scale3d(${k}, ${k}, ${k})`;
  }

  /**
   * A flat ribbon from a to b in the world, turned about its own axis toward the viewer. While a shot reveals it, only `shown` of it is drawn,
   * from a (or from b, `fromEnd`): the ribbon keeps its whole length and the share is a scale in its transform, so the reveal moves no layout.
   */
  private ribbon(a: Vec3, b: Vec3, shown = 1, fromEnd = false): Ribbon {
    const { width, ex, ey, ez, at } = ribbonFrame(a, b, this.cam()), g = matrixText, k = Math.max(0, Math.min(1, shown));
    const c = k === 1 ? at : fromEnd ? lerp3(b, a, k * HALF) : lerp3(a, b, k * HALF);
    return { width, transform: `matrix3d(${g(ex[0] * k)}, ${g(ex[1] * k)}, ${g(ex[2] * k)}, 0, ${g(ey[0])}, ${g(ey[1])}, ${g(ey[2])}, 0, ${g(ez[0])}, ${g(ez[1])}, ${g(ez[2])}, 0, ${posText(c[0])}, ${posText(c[1])}, ${posText(c[2])}, 1)` };
  }

  /** The electron at a point of the world, facing the viewer as a box does. */
  private electronAt(p: Vec3): string {
    const c = this.cam();
    return `translate3d(${posText(p[0])}px, ${posText(p[1])}px, ${posText(p[2])}px) rotateY(${fineText(-c.turn)}deg) rotateX(${fineText(c.tilt)}deg)`;
  }

  /** A count label in the world at its point, facing the viewer, drawn at its line's label scale. */
  private labelAt(p: Vec3, z: number): string {
    const c = this.cam(), k = labelScaleAt(c.zoom, z) / (c.zoom * perspectiveScale(z));
    return `translate3d(${posText(p[0])}px, ${posText(p[1])}px, ${posText(p[2])}px) rotateY(${fineText(-c.turn)}deg) rotateX(${fineText(c.tilt)}deg) scale(${fineText(k)}) translate(-50%, -50%)`;
  }

  /**
   * Every drawn line as the template draws it. A line that stands still (straight, or on a route that is not moving) is built once and handed back
   * as the same view while the drawn line, the focus and its route are the same: the frame loop runs this each frame while any line moves, and a
   * frame must cost what moves, not the whole plane (the 120-type model has 300 lines).
   */
  private viewLines(): LineView[] {
    const { boxes, lines } = this.drawn(), byId = new Map(boxes.map((b) => [b.node.id, b]));
    const f = this.focus(), frames = this.routesOn() && this.stepDrawn() && f ? this.motion.frame(this.lineClock()) : null;
    return lines.map((l) => {
      const fr = frames?.get(l.key), A = byId.get(l.a), B = byId.get(l.b), routed = fr && A && B ? fr : null;
      const route = routed ? routed.route : null, stands = !routed || routed.motion === null, hit = this.viewCache.get(l);
      if (stands && hit && hit.f === f && hit.route === route) return hit.view;
      const view = this.lineView(l, f, routed, A, B);
      if (stands) this.viewCache.set(l, { f, route, view });
      return view;
    });
  }

  /** One drawn line as the template draws it: on its route (`fr`, at its moment of the motion) between its two boxes, or straight. */
  private lineView(l: DrawnLine, f: Focus | null, fr: LineFrame | null, A: DrawnBox | undefined, B: DrawnBox | undefined): LineView {
    const cam = this.cam(), size = this.size(), op = f && !f.core.has(l.a) && !f.core.has(l.b) ? l.op * OTHER_LINE_SHARE : l.op, opText = fineText(op);
    const still = { motion: null, delay: 0, electron: null } as const, f1 = fineText;
    /** The straight line's own numbers, written. */
    const ends = (): Pick<LineView, 'x1' | 'y1' | 'x2' | 'y2' | 'mx' | 'my' | 'z1' | 'z2'> => ({ x1: f1(l.x1), y1: f1(l.y1), x2: f1(l.x2), y2: f1(l.y2), mx: f1(l.mx), my: f1(l.my), z1: f1(l.z1), z2: f1(l.z2) });
    if (fr && A && B) {
      const r = drawRoute(fr.route as Route, A, B, cam, size);
      if (!r) return { line: l, hidden: true, ribbon: null, segs: [], ...ends(), route: null, opText, labelTransform: '', ...still };
      const n = r.screen.length, mid = routeMiddle(r), q = (v: number): number => Number(v.toFixed(ROUTE_DIGITS));
      const shares = fr.share === null ? null : revealShares(r.pts, fr.share, fr.fromEnd);
      const flying = fr.electron && fr.share !== null && fr.share > 0 && fr.share < 1;
      return {
        line: l, hidden: false, ribbon: null, segs: r.pts.slice(1).map((p, i) => this.ribbon(r.pts[i]!, p, shares?.[i] ?? 1, fr.fromEnd)),
        x1: f1(r.screen[0]![0]), y1: f1(r.screen[0]![1]), x2: f1(r.screen[n - 1]![0]), y2: f1(r.screen[n - 1]![1]), mx: f1(mid.x), my: f1(mid.y), z1: f1(r.z[0]!), z2: f1(r.z[n - 1]!),
        route: JSON.stringify(r.screen.map(([x, y]) => [q(x), q(y)])), opText, labelTransform: this.labelAt(mid.p, mid.z),
        motion: fr.motion, delay: fr.delay, electron: flying ? this.electronAt(tipOf(r.pts, fr.share!, fr.fromEnd) as Vec3) : null,
      };
    }
    return {
      line: l, hidden: l.hidden, ribbon: this.ribbon(l.e1, l.e2), segs: [], ...ends(),
      route: null, opText, labelTransform: this.labelAt(midpoint(l.e1, l.e2), (l.z1 + l.z2) * HALF), ...still,
    };
  }

  private readonly say = pageTranslator();
  /** A type's name as stored; a kind's name in the reader's language (the translator reads the language's signals, so the name redraws when it changes). */
  protected labelOf(node: Pick<SceneNode, 'id' | 'kindKey'>): string { return boxLabelOf(node, this.say); }
  protected shelfLabel(id: string): string {
    return this.labelOf(this.scene().nodes.find((n) => n.id === id) ?? { id });
  }
}

