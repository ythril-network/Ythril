/**
 * The Data model tab's 3D scene (D-96, rows C2 to C4; Q-1118): the space's types as glass boxes in a volume, facing the camera, farther ones
 * smaller and dimmer, one line per pair with its count at its middle, the kinds of record as dashed boxes in their colours, and a shelf for what
 * has nothing to draw. The camera turns, pans and flies without limit (C3, `camera.ts`); a selected box or line brings its neighbourhood forward
 * onto the focus plane with routed lines (C4, `selection.ts`).
 *
 * Q-1118 draws the picture on one WebGL2 canvas. Where everything lands is still computed in numbers (`scene-geometry.ts` drawScene,
 * `selection.ts` drawRoute, `route-motion.ts` RouteMotion); at the end of each of the component's frames those numbers are written into the
 * painter's numeric frame (`scene-frame-assembly.ts`, `scene-gl/frame-writer.ts`) and drawn (`scene-gl/painter.ts`). The pointer is answered by the
 * screen pick over the same frame (`scene-input.ts`, `scene-gl/pick.ts`), the keyboard reaches a box through the keyboard list
 * (`sr-list.component.ts`), and the canvas is hidden from assistive technology: the picture's name and the list speak for it.
 *
 * The component owns the scene's state (the camera, the boxes' places, the selection, the routing and its hold) and the frame loop; it composes
 * the parts that each answer one question: the lines drawn now (`scene-lines.ts`), the frame's numbers (`scene-frame-assembly.ts`), the painter's
 * lifecycle and unavailable state (`painter-lifecycle.ts`), what the reader does (`scene-input.ts`) and the test hook (`scene-hook.ts`).
 *
 * ## What it prevents
 *
 * - Lines that change under the reader (the owner's review of mockup round 1): a refined route that arrives while the camera moves or a line is
 *   hovered is held, and applied only once the view has been still for 1 s, by a 600 ms crossfade (D6, V6). A pass that moves no line more than
 *   1 CSS px is kept as data and never animated. A new pick, a search, a filter, a resize, a panel, a model reload, the shelf or an aborted run
 *   drops what is held.
 * - A blank or frozen canvas: no WebGL2, a lost context, a throw in a draw, a null 2D context or a GL out-of-memory error shows the shared
 *   unavailable state with Retry, which draws on a new canvas; the phone view draws the model under it (D7, V7).
 * - A test hook in the user's page: `snapshot()` reports what is drawn, current each frame, and the display:none list is rendered from the
 *   same numbers only under the test or bench switch (`scene-hook.ts`, V8).
 */
import {
  ChangeDetectionStrategy, Component, ElementRef, HostListener, afterRenderEffect, computed, effect, inject, input, model, output, signal, untracked, viewChild,
  type AfterViewInit, type OnDestroy,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { lerp3, type Vec3 } from './vec3';
import { pageTranslator } from '../../../core/page-translator';
import type { ErModel } from '../../../core/er-model.types';
import { sceneModelOf, type SceneModel, type SceneNode } from './er-scene-model';
import { boxLabelOf, shownScene } from './categories';
import type { RecordKind } from '../../../core/graph-cloud/record-kinds';
import {
  cloudOf, drawScene, openingView, openingViewAt, openingViewCache, placeScene, screenCentre, screenOf, shelfOf, widthAfterPanel, type Camera, type DrawnBox, type DrawnLine,
  type Viewport,
} from './scene-geometry';
import { rowsInTurns } from './one-a-turn';
import { between, eased, fitCamera, limited, towards } from './camera';
import {
  coreIdsOf, focusOf, joinsOfPlane, linePairs, planeJoinsKey, routesOfPlane, sameRoutingPlan, sameSelection, type Focus, type Route, type Selection,
} from './selection';
import { FIT_MS, FOCUS_MS, HOME_MS, OPEN_MS, ZOOM_MIN } from './look-defaults';
import { SCENE_3D_STYLES } from './scene-3d.styles';
import { oncePerFrame } from './per-frame';
import { watchSceneMedia } from './scene-media';
import { clearDataModelMarks, markModelShown, markRouteProgress, markRouteStep, markSelectionSettled } from './data-model-marks';
import { RoutePump, routeThroughPump } from './route-pump';
import { HelpModeService } from '../../../core/help-mode.service';
import { draftFocusPlane, type RoutedPlane } from '../../../core/diagram-layout';
import { ROUTE_STEPS, holdRouteHost } from './route-steps-token';
import { RouteMotion } from './route-motion';
import { ActiveLanguage } from '../../../core/active-language';
import { ThemeService } from '../../../core/theme.service';
import { Webgl2UnavailableComponent } from '../../../core/webgl2/unavailable-state.component';
import { PhoneViewComponent } from './phone-view.component';
import { BOX_END, BOX_FOCUSED, BOX_HIT, BOX_HIT_CURRENT, BOX_HOVER, BOX_SEL } from './scene-gl/scene-looks';
import type { ScenePick } from './scene-gl/pick';
import type { ScenePainter } from './scene-gl/painter';
import type { SceneFrame } from './scene-gl/scene-frame';
import { sceneGlNow } from './scene-gl/scene-gl-modules';
import { SceneHook, fineText, perspectiveText, routeText, scaleText, type HookHost, type SceneProbe, type SceneSnapshot } from './scene-hook';
import { CROSSFADE_MS, LineBuilder } from './scene-lines';
import { FrameAssembler, type FrameHost } from './scene-frame-assembly';
import { PainterLifecycle, type PainterHost } from './painter-lifecycle';
import { SceneInput, type InputHost } from './scene-input';
import { INVISIBLE_OPACITY, MIN_SIDE, UNMEASURED, viewportOf, type Fade, type LineDraw } from './scene-types';
import type { PlacedScene } from './placement-request';
import { TurnRow } from './turn-row';

export { CROSSFADE_MS };
/** Two angles (or zooms) this close are the same, degrees. */
const TINY_AXIS = 1e-3;
/** A full turn, degrees. */
const FULL_TURN = 360;
/** The hold (D6, V6): the view must be still this long before a held route is applied (by a crossfade, `CROSSFADE_MS` long). */
export const ROUTE_IDLE_MS = 1000;
/** A routed pass that moves no line further than this on the screen, CSS px, is kept as data and not drawn (mockup round 7). */
export const ROUTE_SAME_PX = 1;
/** Whether two angles, in degrees, are the same up to whole turns. */
const sameAngle = (a: number, b: number): boolean => { const d = Math.abs(a - b) % FULL_TURN; return Math.min(d, FULL_TURN - d) < TINY_AXIS; };
/** The scene's own routing channel: the phone view routes on its own, so neither ends the other's routing (route-steps.ts). */
const ROUTE_CHANNEL = 'data-model-scene';

interface CameraMove { readonly from: Camera; readonly to: Camera; readonly t0: number; readonly ms: number; readonly thenOpen: boolean }
interface BoxMove { readonly from: ReadonlyMap<string, Vec3>; readonly to: ReadonlyMap<string, Vec3> | null; readonly t0: number; readonly ms: number }
type RouteRun = { readonly ctl: AbortController; readonly scene: SceneModel; plan: Focus['plan']; readonly joins: string; failed: boolean };

@Component({
  selector: 'app-scene-3d',
  standalone: true,
  imports: [TranslocoPipe, Webgl2UnavailableComponent, PhoneViewComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [SCENE_3D_STYLES],
  template: `
    <div class="scene" #scene tabindex="-1" role="group" [attr.aria-label]="'brain.dataModel.sceneKeys' | transloco" [class.on-target]="onTarget()"
         (pointerdown)="input.onDown($event)" (pointermove)="input.onMove($event)" (pointerup)="input.onUp($event)" (pointercancel)="input.onCancel()"
         (wheel)="input.onWheel($event)" (scroll)="input.keepStill()" (contextmenu)="$event.preventDefault()">
      <!-- the picture's own name: on an element of its own, because an image role makes everything inside it presentational -->
      <div class="picture" role="img" [attr.aria-label]="'brain.dataModel.sceneLabel' | transloco"></div>
      <!-- one canvas; Retry makes a new one (a lost canvas answers with its dead context) -->
      @for (gen of painting.canvasGen(); track gen) {
        <canvas #canvas class="gl" aria-hidden="true" [attr.title]="title()" (pointerleave)="input.onLeave()" (pointercancel)="input.onLeave()"></canvas>
      }
      @if (painting.unavailable(); as why) {
        <div class="unavailable">
          <app-webgl2-unavailable [reason]="why" [subject]="'brain.dataModel.glSubject' | transloco" (retry)="painting.retry()" />
          <app-data-model-phone-view [shown]="shown()" [selection]="selection()" [marked]="marked()" [current]="current()"
            (pick)="select($event)" (leave)="select(null)" />
        </div>
      }
      <!-- while the pick's lines are still routed (Q-1115, Q-1118): the picked box's lines pulse on the canvas, the status stays on the page so a
           change is read, and in help mode the words say what happens -->
      @if (routing() && helpShown()) {
        <div class="route-words">
          <p class="route-state">{{ 'brain.dataModel.routing' | transloco }}</p>
          <p class="route-help">{{ 'brain.dataModel.routingHelp' | transloco }}</p>
        </div>
      }
      <p class="sr-only route-status" role="status">{{ routing() ? ('brain.dataModel.routing' | transloco) : '' }}</p>
      @if (!painting.drawing() && !painting.unavailable()) {
        <p class="scene-loading" role="status">{{ 'common.loading' | transloco }}</p>
      }
      @if (shelf().length && !painting.unavailable()) {
        <div class="shelf">
          <button type="button" class="shelf-toggle" [attr.aria-expanded]="shelfOpen()" aria-controls="dm-shelf" (click)="shelfOpen.set(!shelfOpen())">
            {{ 'brain.dataModel.shelf' | transloco: { count: shelf().length } }}
          </button>
          <div class="shelf-box" id="dm-shelf" [hidden]="!shelfOpen()">
            <ul>
              @for (r of shelfRows(); track r.id) { <li class="shelf-chip" [attr.data-node]="r.id">{{ r.label }}</li> }
            </ul>
          </div>
        </div>
      }
      @if (hook.on) {
        <ul class="scene-hook" aria-hidden="true">
          <li data-camera [attr.data-turn]="hook.cam().turn" [attr.data-tilt]="hook.cam().tilt" [attr.data-zoom]="scaleText(hook.cam().zoom)"
              [attr.data-px]="fineText(hook.cam().px)" [attr.data-py]="fineText(hook.cam().py)" [attr.data-fly]="fineText(hook.cam().fly)" [attr.data-fx]="fineText(hook.cam().fx)" [attr.data-fy]="fineText(hook.cam().fy)"></li>
          <li data-counts [attr.data-moving]="hook.counts().moving" [attr.data-undrawn]="hook.counts().undrawn" [attr.data-shown]="hook.counts().shown"></li>
          @for (r of hook.boxes(); track r.b.node.kind + ':' + r.b.node.id) {
            <li data-box [attr.data-node]="r.b.node.id" [attr.data-type]="r.b.node.kind === 'type' ? r.b.node.id : null" [attr.data-kind]="r.b.node.kindKey ?? null"
                [attr.data-sx]="fineText(r.b.sx)" [attr.data-sy]="fineText(r.b.sy)" [attr.data-w]="fineText(r.b.w)" [attr.data-h]="fineText(r.b.h)"
                [attr.data-depth]="fineText(r.b.z)" [attr.data-s]="perspectiveText(r.b.s)" [attr.data-op]="scaleText(r.b.op)" [attr.data-comp]="scaleText(r.b.comp)"
                [attr.data-drawn-op]="scaleText(r.op)" [attr.data-sel]="flag(r.state, BOX_SEL)" [attr.data-end]="flag(r.state, BOX_END)" [attr.data-hit]="flag(r.state, BOX_HIT)"
                [attr.data-hit-current]="flag(r.state, BOX_HIT_CURRENT)" [attr.data-focused]="flag(r.state, BOX_FOCUSED)" [attr.data-hover]="flag(r.state, BOX_HOVER)"
                [attr.data-visible]="r.op >= invisible ? '1' : null" [attr.data-self]="r.b.selfCount || null"
                [attr.data-wx]="fineText(r.b.p[0])" [attr.data-wy]="fineText(r.b.p[1])" [attr.data-wz]="fineText(r.b.p[2])"
                [attr.data-at-x]="r.at ? fineText(r.at[0]) : null" [attr.data-at-y]="r.at ? fineText(r.at[1]) : null"
                [attr.data-face-x]="fineText(r.face.x)" [attr.data-face-y]="fineText(r.face.y)" [attr.data-face-w]="fineText(r.face.w)" [attr.data-face-h]="fineText(r.face.h)"
                [attr.data-name-h]="fineText(r.nameH)"
                [attr.data-label]="labelOf(r.b.node)" [attr.data-pen]="canEdit() && r.b.node.kind === 'type' ? (r.b.node.declared ? 'edit' : 'declare') : null"></li>
          }
          @for (h of hook.lines(); track h.v.line.key) {
            @let v = h.v;
            <li data-line [attr.data-at-x]="h.at ? fineText(h.at[0]) : null" [attr.data-at-y]="h.at ? fineText(h.at[1]) : null" [attr.data-pair]="v.line.key" [attr.data-a]="v.line.a" [attr.data-b]="v.line.b" [attr.data-link]="v.line.link ?? null" [attr.data-count]="v.line.count"
                [attr.data-x1]="fineText(v.x1)" [attr.data-y1]="fineText(v.y1)" [attr.data-x2]="fineText(v.x2)" [attr.data-y2]="fineText(v.y2)"
                [attr.data-mx]="fineText(v.mx)" [attr.data-my]="fineText(v.my)" [attr.data-z1]="fineText(v.z1)" [attr.data-z2]="fineText(v.z2)"
                [attr.data-hidden]="v.hidden ? '1' : '0'" [attr.data-route]="v.route ? '1' : null" [attr.data-pts]="v.screen ? routeText(v.screen) : null"
                [attr.data-motion]="v.motion" [attr.data-delay]="v.motion === 'shoot' ? v.delay : null" [attr.data-op]="fineText(v.op)"
                [attr.data-electron]="v.electron ? '1' : null" [attr.data-hover]="hoverPair() === v.line.key ? '1' : null"
                [attr.data-focused]="isFocusedLine(v.line) ? '1' : null"></li>
          }
        </ul>
      }
    </div>
  `,
})
export class Scene3dComponent implements AfterViewInit, OnDestroy, PainterHost, FrameHost, HookHost, InputHost, SceneProbe {
  readonly model = input.required<ErModel>();
  /**
   * The places and the opening view of `model`, found off the page's thread for a large space (Q-1121, `scene-placing.ts`); null: the scene places
   * its boxes itself, at once. A scene given them makes no opening move, and at another size frames the angle found instead of searching one.
   */
  readonly placed = input<PlacedScene | null>(null);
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
  /** The search's hits, drawn with a ring, and the current one, drawn stronger. */
  readonly marked = input<ReadonlySet<string>>(new Set());
  readonly current = input<string | null>(null);
  /** The box whose item in the keyboard list holds focus (sr-list `focusedId`): the canvas draws its focus ring, and brings it into view. */
  readonly focused = input<string | null>(null);
  /**
   * The selection, two-way (design 8.3): a click, a key, Escape or a click beside the boxes writes it, and the tab may write it. A selection of
   * anything the shown scene does not draw is written back as null, so neither side can leave one standing on a box that is gone.
   */
  readonly selection = model<Selection | null>(null);

  // What the parts the scene is made of read of it (`PainterHost`, `FrameHost`, `HookHost`, `InputHost`): public, so a part never imports the component.
  readonly sceneEl = viewChild.required<ElementRef<HTMLElement>>('scene');
  readonly canvasEl = viewChild<ElementRef<HTMLCanvasElement>>('canvas');
  readonly hostEl = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly size = signal<Viewport>(UNMEASURED);
  protected readonly shelfOpen = signal(false);

  protected readonly invisible = INVISIBLE_OPACITY;
  protected readonly fineText = fineText;
  protected readonly scaleText = scaleText;
  protected readonly perspectiveText = perspectiveText;
  protected readonly routeText = routeText;
  protected readonly BOX_SEL = BOX_SEL;
  protected readonly BOX_END = BOX_END;
  protected readonly BOX_HIT = BOX_HIT;
  protected readonly BOX_HIT_CURRENT = BOX_HIT_CURRENT;
  protected readonly BOX_FOCUSED = BOX_FOCUSED;
  protected readonly BOX_HOVER = BOX_HOVER;
  protected readonly flag = (state: number, bit: number): string | null => (state & bit ? '1' : null);

  private readonly scene = computed(() => sceneModelOf(this.model()));
  readonly home = computed((): ReadonlyMap<string, Vec3> => this.placed()?.points ?? placeScene(this.scene()));
  /** The opening view per scene size, kept for the few sizes a panel opening and closing moves between (design 10.3). */
  private readonly openingOf = openingViewCache((scene, home, view) => {
    const placed = this.placed();
    return placed ? openingViewAt(scene, home, placed.open, view) : openingView(scene, home, view);
  });
  readonly open = computed(() => this.openingOf(this.scene(), this.home(), this.size()));
  /** The scene without the switched-off kinds: what is drawn, framed, focused and kept on the shelf. `home` and `open` stay on the whole model. */
  readonly shown = computed(() => shownScene(this.scene(), this.hidden()));
  /** The camera the reader moved to; null while it is the opening view, which then follows the scene's size. */
  private readonly userCam = signal<Camera | null>(null);
  readonly cam = computed(() => this.userCam() ?? this.open());
  /** Where the boxes stand while they are not at home (a selection, or a move back). */
  private readonly moved = signal<ReadonlyMap<string, Vec3> | null>(null);
  readonly positions = computed(() => this.moved() ?? this.home());
  /** The selection the boxes and camera were last moved for; the model may run ahead of it until the effect below catches up. */
  applied: Selection | null = null;
  /** The shown scene the selection was last brought forward in. */
  private appliedShown: SceneModel | null = null;
  readonly focus = signal<Focus | null>(null);
  /** The selection's routes are drawn once its boxes have arrived; while they move the lines are straight. */
  private readonly routesOn = signal(false);
  /** The host the plane's lines are routed through, step by step (`routeInSteps`, Q-1114; a spec gives its own). */
  private readonly routeSteps = inject(ROUTE_STEPS);
  /** The app's Help switch: the routing's words and help line show only while it is on. */
  protected readonly helpShown = inject(HelpModeService).openByDefault;
  readonly theme = inject(ThemeService);
  readonly language = inject(ActiveLanguage);
  /** The lines of the steps drawn so far, and how each moves to the newest step (layout B). */
  private readonly motion = new RouteMotion<Vec3>();
  /** The lines drawn now, with the ones that stand still kept as they are (scene-lines.ts). */
  private readonly lineBuilder = new LineBuilder();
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
  /** Ends the routing of the selection now routed: a new pick, Escape, or the scene going away. */
  private routeAbort: AbortController | null = null;
  /** The routing now running or done for the selection: what a step is turned into routes with, and what a refocus compares its plane with. */
  private routeRun: RouteRun | null = null;
  /** What the host hands over, held for the next animation frame: one step drawn per frame, the newest, and only a step drawn is converted into routes. */
  private readonly pump = new RoutePump(() => this.kick());
  /** A router step that arrived while the view moved or a line was hovered (D6): its raw plane, converted with the run's plan when applied. */
  held: { readonly plane: RoutedPlane; readonly run: RouteRun } | null = null;
  /** The crossfade running: the routes it fades out, and when it began; its share is a signal so the lines are built again each frame. */
  private readonly fade = signal<Fade | null>(null);
  /** The last moment the camera moved or the reader moved it (the hold's idle clock, performance.now()). */
  private camMovedAt = Number.NEGATIVE_INFINITY;
  /** The pulse of the picked box's lines (round 7): since the pick, until the first routed result was applied; NaN for none. */
  pulseSince = Number.NaN;
  pulseStoppedAt = Number.NaN;

  // the routing host's chunk is loaded as the scene opens, so a pick does not wait for it (a failed load is the pick's own error when it needs it); its spare worker ends with the last view
  private readonly releaseHost = holdRouteHost();
  /** The router has not handed over its first state yet: the status says routing and the picked box's lines pulse. */
  readonly routing = signal(false);
  readonly hoverPair = signal<string | null>(null);
  /** The box under the pointer (one target at a time, the item nearest the viewer). */
  readonly hoverBox = signal<string | null>(null);
  /** When the hovered box began to be hovered: the fade of the other boxes runs from then. */
  hoverSince = 0;
  /** The pointer is over a box, a line or a pencil: the cursor says it can be clicked. */
  readonly onTarget = signal(false);
  /** The canvas's title, following the pick: a box's name, a field row's name, the pencil's action. */
  readonly title = signal<string | null>(null);

  readonly drawn = computed(() => drawScene(this.shown(), this.positions(), this.cam(), this.size()));
  readonly lineDraws = computed((): LineDraw[] => {
    const f = this.focus(), clock = this.lineClock();
    const frames = this.routesOn() && this.stepDrawn() && f ? this.motion.frame(clock) : null;
    return this.lineBuilder.build(this.drawn(), f, frames, this.fade(), clock, this.cam(), this.size());
  });
  /** The lines far to near, the order the painter draws them in, so of two that cross the nearer is on top (V2); the pick reads the same order. */
  readonly linesFarToNear = computed(() => [...this.lineDraws()].sort((p, q) => p.z1 + p.z2 - (q.z1 + q.z2)));
  protected readonly shelf = computed(() => this.shown().shelf);
  /**
   * The rows of the open shelf made so far, one part a turn; none while it is closed or the scene cannot draw, which shows no shelf: a schema may declare
   * thousands of types that no record has (Q-1121).
   */
  protected readonly shelfRows = rowsInTurns(() => null, () => (
    this.shelfOpen() && !this.painting.unavailable() ? shelfOf(this.shown()).map((n) => ({ id: n.id, label: this.labelOf(n) })) : []));

  /** The reader's reduced-motion and forced-colours settings, live; each change asks for a frame, and the frame carries both to the painter. */
  readonly media = watchSceneMedia(() => this.kick());
  get noMotion(): boolean { return this.media.reduced; }
  /**
   * A large scene takes up the selection it is mounted with: its boxes and camera stand at the end of the move at once, since every frame of a move of
   * thousands of boxes takes a good part of a second (Q-1121).
   */
  private takingUp = false;
  /** Boxes and camera are put where they go, not moved there. */
  private get atOnce(): boolean { return this.noMotion || this.takingUp; }
  camMove: CameraMove | null = null;
  boxMove: BoxMove | null = null;
  /** The frame loop: asked for with `kick`, run at the next animation frame, once however often it is asked. */
  private readonly framePump = oncePerFrame(() => this.frame());
  /** Watches the scene's own size: the help opening or the sidebar collapsing changes it with no window resize. */
  private watcher: ResizeObserver | null = null;
  /** The zoom before a selection, given back when it is left (unless the reader zoomed meanwhile). */
  private preZoom: number | null = null;
  /** The zoom the last Zoom to fit needed (see `zoomFloor`). */
  private fitZoom = ZOOM_MIN;
  /** A new selection not yet drawn: set by `apply`, taken by `drawStep` (boxes landed and a step there), which alone writes the settled mark. */
  private pickPending = false;

  // ---- the parts
  /** The painter's lifecycle: the canvas, the frame, the lazy chunk and the unavailable state. */
  protected readonly painting = new PainterLifecycle(this);
  /** The numbers handed to the painter each frame. */
  private readonly frames = new FrameAssembler(this, this.painting);
  /** The test hook and the snapshot. */
  protected readonly hook = new SceneHook(this, this.painting, this.frames);
  /** What the reader does: the pointer, the wheel and the keys. */
  protected readonly input = new SceneInput(this, this.painting, this.frames);
  readonly say = pageTranslator();

  /** Whether the canvas draws the picture (the tab reads it: a box's focus ring is drawn only then). */
  readonly drawing = computed(() => this.painting.drawing() && this.painting.unavailable() === null);

  get glFrame(): SceneFrame { return this.painting.frame; }
  get pick(): ScenePick { return this.painting.pick; }
  ratio(): number { return this.painting.ratio(); }

  /** A scene started after the first one finds the modules loaded and takes them now. */
  constructor() { const m = sceneGlNow(); if (m) this.painting.adopt(m); }
  adopted(): void { this.hook.tick.update((n) => n + 1); }
  letGoOfHeld(): void { this.held = null; this.fade.set(null); }
  clearHover(): void { this.input.clearHover(); }

  /**
   * The selection written from outside, or the switches changed under it: a selection the shown scene does not draw is written back as null;
   * a new one moves the boxes and camera as a click would; one still shown under changed switches is brought forward again (its neighbours changed).
   */
  protected readonly follow = effect(() => {
    const sel = this.selection(), shown = this.shown();
    untracked(() => this.followSelection(sel, shown));
  });
  /** A search, a model reload or the shelf drops a held route (D6). */
  protected readonly dropOnChange = effect(() => {
    this.marked(); this.current(); this.model(); this.shelfOpen();
    untracked(() => this.dropHeld());
  });
  /** Set when the scene is destroyed: no frame is asked for after it. */
  destroyed = false;
  /** What the canvas shows, as the signals hold it now. */
  private drawnRefs(): readonly unknown[] {
    return [this.drawn(), this.lineDraws(), this.focus(), this.hoverBox(), this.hoverPair(), this.marked(), this.current(), this.focused(), this.frames.faceContents()];
  }
  /** What the frame is built from, for the pick: what is drawn, the camera, the scene's size and what the hover and the rest mark. */
  pickRefs(): readonly unknown[] {
    return [...this.drawnRefs(), this.cam(), this.size(), this.noMotion, this.theme.themeEpoch()];
  }
  /** What the last paint drew: a frame is asked for only for a change it has not drawn (a step drawn in a frame is painted by that frame). */
  private paintedRefs: readonly unknown[] = [];
  /** The first picture since the mount is drawn, and its mark written (`markModelShown`). */
  private pictured = false;
  /** The painter whose first picture has everything it needs (`madeReady`). */
  private readyFor: ScenePainter | null = null;
  private readonly turns = inject(TurnRow);
  /** Takes back the turn asked for to make the next piece of the first picture ready. */
  private pieceBack: (() => void) | null = null;
  /**
   * Anything drawn changed since the last paint: the canvas is drawn again at the next frame. Read after the render, once the scene is measured: read
   * before, a scene just mounted worked its whole picture out for a size it does not have (Q-1121).
   */
  protected readonly repaint = afterRenderEffect(() => {
    const refs = this.drawnRefs();
    untracked(() => { if (refs.length !== this.paintedRefs.length || refs.some((r, i) => r !== this.paintedRefs[i])) this.kick(); });
  });
  /** A box focused in the keyboard list that is out of view brings the camera to it (V5). After the render, as `repaint`: where it stands is read of the picture. */
  protected readonly focusInView = afterRenderEffect(() => {
    const id = this.focused();
    untracked(() => { if (id !== null) this.bringIntoView(id); });
  });
  /** A new canvas element (the first, or Retry's): the painter is made on it once it is in the page. */
  protected readonly painterOnCanvas = afterRenderEffect(() => {
    const el = this.canvasEl()?.nativeElement ?? null;
    if (el && el !== this.painting.paintedOn) untracked(() => this.painting.start(el));
  });

  ngAfterViewInit(): void {
    this.takingUp = this.placed() !== null;
    this.measure();
    this.takingUp = false;
    // a selection the scene is mounted with was taken up before the measure: leaving it gives back the opening view's zoom at the size there is
    if (this.preZoom !== null) this.preZoom = this.open().zoom;
    if (typeof ResizeObserver === 'function') {
      // the observer runs after layout and before paint: the canvas sized here is drawn in this frame, one sized a frame later is drawn stretched (U4)
      this.watcher = new ResizeObserver(() => this.measure());
      this.watcher.observe(this.sceneEl().nativeElement);
    }
    // a scene mounted with a selection goes to that, not to its opening view; a large one opens standing
    if (!this.noMotion && !this.placed() && !this.selection()) {
      // the opening: the camera turns from straight on into the opening view
      this.userCam.set({ ...this.open(), turn: 0, tilt: 0 });
      this.animateTo(this.open(), OPEN_MS, true);
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.routeAbort?.abort();
    this.releaseHost();
    this.framePump.cancel();
    this.pieceBack?.();
    this.held = null;
    this.measureFrame.cancel();
    this.input.destroy();
    this.watcher?.disconnect();
    this.media.stop();
    this.painting.stop();
  }

  private readonly measureFrame = oncePerFrame(() => this.measure());
  /** The window's size at the last measure: a size change with the window the same is the page's own content moving (the help's fold). */
  private windowAt = '';

  /** Read the scene's size at the next frame, however many times it is asked before then (the observer and the tab's window resize ask). */
  measureSoon(): void { this.measureFrame.ask(); }

  /**
   * The tab opens a panel beside the scene in this turn, taking `dx` px of its width (a pick opens the details panel): the selection applied in this
   * turn is planned for the width the scene is left, which the measure after the panel opened then finds, so the pick routes once (Q-1115 S1).
   */
  expectWidthChange(dx: number): void {
    if (dx) this.dropHeld();
    this.size.set(widthAfterPanel(this.size(), dx, UNMEASURED, MIN_SIDE));
  }

  /** Read the scene's own size and frame the opening view in it; a selection's plane is built again for the new size. */
  measure(): void {
    const next = viewportOf(this.sceneEl().nativeElement);
    const now = this.size(), win = `${window.innerWidth}x${window.innerHeight}`, windowMoved = win !== this.windowAt;
    this.windowAt = win;
    if (next.width === now.width && next.height === now.height) {
      // the size the tab expected when it opened a panel (`expectWidthChange`) is the size the layout gave: the canvas, last sized for the width
      // before the panel, is sized now, and drawn again (V1: the picture was stretched to the new element, and the pick disagreed with it)
      if (this.painting.painter && (this.painting.paintedSize.width !== now.width || this.painting.paintedSize.height !== now.height)) { this.painting.size(); this.kick(); }
      return;
    }
    // a box the reader could see that the new size pushes out of the view by the help's fold of the scene (the page's content grew above it: the window
    // and the scene's width the same, its height less), read before the size changes; a window resize or a narrower scene keeps the reader's camera (F1)
    const folded = !windowMoved && next.width === now.width && next.height < now.height;
    const pushedOut = folded && this.applied === null && this.drawn().boxes.some((b) => this.within(b, now) && !this.within(b, next));
    this.size.set(next);
    this.painting.size();
    this.dropHeld();
    this.refocus();
    if (pushedOut) this.animateTo(this.open(), HOME_MS, true);
  }

  /** Whether the centre of box `b` is inside a view of `size`. */
  private within(b: DrawnBox, size: Viewport): boolean {
    return b.sx >= 0 && b.sx <= size.width && b.sy >= 0 && b.sy <= size.height;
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
  zoomFloor(): number { return Math.min(ZOOM_MIN, this.open().zoom, this.fitZoom, this.focus()?.camera.zoom ?? ZOOM_MIN); }

  /** The reader moved the camera (a drag, the wheel, a key): the hold's idle clock starts again, whether or not a bound kept the camera still. */
  setCam(c: Camera): void {
    this.camMove = null;
    this.camMovedAt = performance.now();
    this.userCam.set(limited(c, this.zoomFloor()));
    this.kick();
  }

  /** Move the camera to `to`: eased over `ms` by the shorter way round, or at once under reduced motion; `thenOpen` hands back to the opening view on arrival. */
  animateTo(target: Camera, ms: number, thenOpen = false): void {
    const from = this.cam(), to = towards(from, limited(target, this.zoomFloor()));
    this.camMovedAt = performance.now();
    if (this.atOnce) { this.camMove = null; this.userCam.set(thenOpen ? null : to); return; }
    this.camMove = { from, to, t0: performance.now(), ms, thenOpen };
    this.kick();
  }

  private moveBoxes(to: ReadonlyMap<string, Vec3> | null, ms: number): void {
    const from = this.positions();
    if (this.atOnce) { this.boxMove = null; this.moved.set(to); this.arrived(); return; }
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

  /** A box focused in the keyboard list but out of view (faded out, or off the scene) brings the camera to it: centred, at once under reduced motion. */
  private bringIntoView(id: string): void {
    const b = this.drawn().boxes.find((x) => x.node.id === id);
    if (!b) return;
    const { width, height } = this.size(), inside = b.sx >= 0 && b.sx <= width && b.sy >= 0 && b.sy <= height;
    if (inside && this.frames.opOf(b) >= INVISIBLE_OPACITY) return;
    const c = this.cam(), { cx, cy } = screenCentre(c, this.size());
    this.animateTo({ ...c, px: c.px - (b.sx - cx), py: c.py - (b.sy - cy) }, FOCUS_MS);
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
    this.held = null;
    if (fresh) { this.motion.clear(); this.fade.set(null); }
    const pairs = linePairs(scene);
    // a plane that joins nothing has nothing to wait for: no pulse, no status
    this.planeLines = joinsOfPlane(f.plan.plane, pairs);
    this.markSteps = fresh || this.pickPending || this.awaitingStep;
    this.awaitingStep ||= fresh;
    // draw then refine (Q-1115): a pick not yet settled draws its own first lines as its boxes land, and the router's first state replaces them
    this.latestStep = this.markSteps ? { routes: routesOfPlane(scene, f.plan, draftFocusPlane(f.plan, pairs)), draft: true } : null;
    this.pump.reset();
    const run: RouteRun = (this.routeRun = { ctl, scene, plan: f.plan, joins: planeJoinsKey(f.plan.plane, pairs), failed: false });
    this.stepDrawn.set(false);
    this.routing.set(this.planeLines > 0);
    if (fresh) {
      this.pulseSince = !this.noMotion && this.planeLines > 0 ? performance.now() : Number.NaN;
      this.pulseStoppedAt = Number.NaN;
    }
    // the host's steps are held for the frame (route-pump.ts): the first one is drawn as it arrives, the rest one a frame, the newest
    routeThroughPump({
      host: this.routeSteps, plan: f.plan, pairs, pump: this.pump, ctl, channel: ROUTE_CHANNEL, takeStep: () => this.takeStep(),
      // a routing that failed draws no step and leaves no trace: the lines stay straight (the draft goes; a pick still waiting for its boxes is
      // settled as they land, drawStep), and a later resize's step is no pick's
      onFailed: () => {
        run.failed = true; this.routing.set(false); this.awaitingStep = false; this.held = null; this.stopPulse(performance.now());
        if (this.latestStep?.draft) this.latestStep = null;
      },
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
   * Take what the host handed over for this frame (route-pump.ts): the newest step is turned into routes and drawn once the boxes have landed,
   * or held while lines are drawn and the view is not still (D6); the router's progress writes a route-progress mark either way.
   */
  private takeStep(): void {
    const run = this.routeRun, t = this.pump.takeFor(run);
    if (!run || !t) return;
    if (t.step) {
      // the router's first state ends the routing as the reader sees it: a later refinement is quiet (V6)
      this.routing.set(false);
      if (this.routesOn() && this.stepDrawn() && !this.noMotion) {
        this.held = { plane: t.step.plane, run };
        this.kick();
      } else {
        this.held = null;
        this.latestStep = { routes: routesOfPlane(run.scene, run.plan, t.step.plane) };
        if (this.routesOn()) this.drawStep();
      }
    }
    if (t.index === null) return;
    if (this.markSteps) markRouteProgress();
  }

  /** The selection is left: its routing ends and its lines go. */
  private stopRouting(): void {
    this.routeAbort?.abort();
    this.routeAbort = null;
    this.routeRun = null;
    this.awaitingStep = false;
    this.held = null;
    this.fade.set(null);
    this.pump.reset();
    this.motion.clear();
    this.latestStep = null;
    this.stepDrawn.set(false);
    this.routing.set(false);
    this.pulseSince = Number.NaN;
    this.pulseStoppedAt = Number.NaN;
  }

  /** What is held is dropped: a search, a filter, a resize, a panel, a model reload or the shelf changed what it was routed for (V6). */
  private dropHeld(): void { this.held = null; }

  /** The pulse ends (eased back over PULSE_OUT_MS): the first routed result is drawn, or the routing ended without one. */
  private stopPulse(now: number): void {
    if (Number.isFinite(this.pulseSince) && !Number.isFinite(this.pulseStoppedAt)) this.pulseStoppedAt = now;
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
    const now = performance.now(), picked = [...f.core][0];
    if (!s.draft) { this.awaitingStep = false; this.stopPulse(now); }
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

  /** The view is still: no camera move for ROUTE_IDLE_MS, no camera or box animation, no drag, and no line hovered. */
  private idle(now: number): boolean {
    return !this.hoverPair() && !this.camMove && !this.boxMove && !this.input.dragging && now - this.camMovedAt >= ROUTE_IDLE_MS;
  }

  /**
   * A held route is applied once the view is still (D6): converted with the run's plan as it is now, kept as data when no line would move more than
   * ROUTE_SAME_PX on the screen, else crossfaded in over CROSSFADE_MS. A held step of a run that ended or was replaced is dropped.
   */
  private applyHeld(now: number): void {
    const h = this.held, f = this.focus();
    if (!h) return;
    if (h.run !== this.routeRun || h.run.failed || h.run.ctl.signal.aborted || !f) { this.held = null; return; }
    if (!this.idle(now) || this.motion.busy(now) || this.fade()) return;
    this.held = null;
    const routes = routesOfPlane(h.run.scene, h.run.plan, h.plane);
    this.latestStep = { routes };
    this.awaitingStep = false;
    this.stopPulse(now);
    if (!this.linesMove(routes)) return;
    const from = new Map(this.motion.routes());
    this.motion.step(routes, now, { motion: false, core: f.core, lines: this.planeLines, origin: null });
    this.fade.set({ from, t0: now });
    if (this.markSteps) markRouteStep();
    this.lineClock.set(now);
    this.linesMoving = true;
  }

  /** Whether drawing `next` would move a line more than ROUTE_SAME_PX on the screen from where it is drawn now (a line new or gone counts). */
  private linesMove(next: ReadonlyMap<string, Route>): boolean {
    const was = this.motion.routes(), cam = this.cam(), size = this.size();
    if (was.size !== next.size) return true;
    for (const [k, r] of next) {
      const w = was.get(k);
      if (!w || w.pts.length !== r.pts.length) return true;
      for (let i = 0; i < r.pts.length; i++) {
        const p = screenOf(w.pts[i]!, cam, size), q = screenOf(r.pts[i]!, cam, size);
        if (Math.hypot(p.x - q.x, p.y - q.y) > ROUTE_SAME_PX) return true;
      }
    }
    return false;
  }

  /** Ask for a frame; never once the scene is destroyed (a late step, a settling atlas or a media change still calls here). */
  kick(): void { if (!this.destroyed) this.framePump.ask(); }

  /**
   * Whether a held route needs the next frame: it does while it can be applied (frames apply it the moment the view is still, and the idle time
   * passes with the frames), but not while a line is hovered: that holds it back until the hover ends, and the hover ending is itself a change
   * that asks for a frame, so frames drawing nothing new are not asked for meanwhile.
   */
  private holdBusy(): boolean {
    return !this.hoverPair();
  }

  private frame(): void {
    // the host's newest step and progress of this frame: at most one step is drawn per frame
    this.pump.frame();
    if (this.pump.pending()) this.takeStep();
    const now = performance.now();
    let busy = false;
    const m = this.camMove;
    if (m) {
      const u = (now - m.t0) / m.ms;
      this.camMovedAt = now;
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
    this.applyHeld(now);
    const fade = this.fade();
    if (fade && now - fade.t0 >= CROSSFADE_MS) this.fade.set(null);
    if (this.linesMoving) {
      this.lineClock.set(now);
      this.motion.prune(now);
      this.linesMoving = this.motion.busy(now) || this.fade() !== null;
      busy ||= this.linesMoving;
    }
    this.input.repick();
    if (this.held && this.holdBusy()) busy = true;
    if (this.paint(now)) busy = true;
    this.hook.frame();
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

  /** A selection made in the scene (a click, a key, Escape, Reset view, the phone view under the unavailable state): written to the model and applied at once. */
  select(sel: Selection | null): void {
    if (sel && !this.isDrawn(sel, this.shown())) return;
    this.selection.set(sel);
    this.apply(sel);
  }

  private followSelection(sel: Selection | null, shown: SceneModel): void {
    const shownChanged = shown !== this.appliedShown, first = this.appliedShown === null;
    this.appliedShown = shown;
    if (shownChanged) this.dropHeld();
    if (sel && !this.isDrawn(sel, shown)) {
      this.selection.set(null);
      sel = null;
    }
    if (!sameSelection(this.applied, sel)) {
      this.takingUp = first && this.placed() !== null;
      this.apply(sel);
      this.takingUp = false;
    } else if (sel && shownChanged) this.refocus();
  }

  /** Move the boxes and camera for a selection: its neighbourhood forward, or every box back home. */
  private apply(sel: Selection | null): void {
    const prev = this.applied;
    if (sameSelection(prev, sel)) return;
    this.applied = sel;
    this.routesOn.set(false);
    clearDataModelMarks();
    this.pickPending = sel !== null;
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
  private bringForward(sel: Selection, face: boolean, fresh = false, keepFlight = false): void {
    const f = focusOf(this.shown(), this.home(), sel, this.size());
    this.focus.set(f);
    // the routing that is running (or done) already holds this plane: it goes on and the lines stay drawn, so a pick routes once
    if (fresh || !this.keepsRouting(f)) { this.routesOn.set(false); this.startRouting(f, fresh); }
    this.moveBoxes(f.plan.positions, FOCUS_MS);
    // a plane built again for a new size keeps the flight the reader made with the wheel: it is theirs, the plane's camera has none (D3-7)
    if (face) { const c = this.cam(); this.animateTo(keepFlight ? { ...f.camera, fly: c.fly, fx: c.fx, fy: c.fy } : f.camera, FOCUS_MS); }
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
    this.bringForward(sel, faces(c) || (!!m && !m.thenOpen && faces(m.to)), false, true);
  }

  isFocusedLine(l: DrawnLine): boolean {
    const s = this.applied;
    // `applied` is no signal: reading `focus()` (which follows the selection) makes a caller re-run when the selection changes
    this.focus();
    if (!s) return false;
    if (s.kind === 'pair') return s.key === l.key;
    const id = coreIdsOf(s)[0];
    return l.a === id || l.b === id;
  }

  /** The camera keys and Escape (the input's, on the document). */
  @HostListener('document:keydown', ['$event'])
  onKey(e: KeyboardEvent): void { this.input.onKey(e); }

  /**
   * Whether `painter` can draw its first picture. A large scene's faces are drawn and handed over ahead of it, a piece in each turn of the page:
   * together they held the page for longer than a frame may, and so did a piece in the same frame as a list's part (Q-1121). A scene that places its
   * boxes itself is small and needs none of this.
   */
  private madeReady(painter: ScenePainter): boolean {
    if (this.readyFor === painter || !this.placed()) return true;
    this.pieceBack = this.turns.ask(this.piece);
    return false;
  }

  /** One turn of making the first picture ready: a slice of faces, one page handed over, or, with nothing left, the frame that draws it asked for. */
  private readonly piece = (): void => {
    const painter = this.painting.painter;
    if (!painter || this.painting.unavailable()) return;
    try {
      if (!this.frames.readyFaces() || painter.handOver(this.painting.atlas?.pages() ?? [])) { this.pieceBack = this.turns.ask(this.piece); return; }
      this.readyFor = painter;
      this.kick();
    } catch (e) {
      this.painting.showUnavailable(this.painting.why(e), e);
    }
  };

  /** Draw the frame now; true while another one is needed (the pulse or the hover fade still moves). A throw shows the failed state. */
  private paint(now: number): boolean {
    const painter = this.painting.painter;
    if (!painter || this.painting.unavailable()) return false;
    try {
      this.painting.sizeForRatio();
      if (!this.madeReady(painter)) return false;
      this.paintedRefs = this.drawnRefs();
      this.frames.build(now, true);
      const more = painter.draw(this.painting.frame);
      if (!this.pictured) { this.pictured = true; markModelShown(); }
      if (!more && !this.camMove && !this.boxMove && !this.linesMoving) this.painting.checkMemory();
      return more;
    } catch (e) {
      this.painting.showUnavailable(this.painting.why(e), e);
      return false;
    }
  }

  /**
   * Whether a camera move or a box move is running: one asked for in this turn has not run a frame yet, so what asked for it (a pick) is written,
   * its travel is not.
   */
  isAnimating(): boolean {
    const now = performance.now();
    return !!(this.camMove && now > this.camMove.t0) || !!(this.boxMove && now > this.boxMove.t0);
  }
  /**
   * Whether the scene stands still: no camera move, no box move, no drag. The hook's boxes and lines (D8) are written only then, so orbiting, flying
   * and the boxes' travel ask the pick nothing and write none of them; the frame that ends the motion writes them (`hook.tick`). The lines of a
   * route playing are not part of it: the route specs read their motion (shoot, crossfade) from the hook while they move (V8: current every frame).
   */
  isStill(): boolean { return !this.isAnimating() && !this.input.dragging; }

  /** What the scene draws now, for the specs and the bench (`SceneHook.snapshot`, V8). */
  snapshot(): SceneSnapshot { return this.hook.snapshot(); }

  /** A type's name as stored; a kind's name in the reader's language (the translator reads the language's signals, so the name redraws when it changes). */
  labelOf(node: Pick<SceneNode, 'id' | 'kindKey'>): string { return boxLabelOf(node, this.say); }
}
