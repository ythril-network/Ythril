/**
 * The Data model tab's 3D scene (D-96, rows C2 to C4; Q-1118): the space's types as glass boxes in a volume, facing the camera, farther ones
 * smaller and dimmer, one line per pair with its count at its middle, the kinds of record as dashed boxes in their colours, and a shelf for what
 * has nothing to draw. The camera turns, pans and flies without limit (C3, `camera.ts`); a selected box or line brings its neighbourhood forward
 * onto the focus plane with routed lines (C4, `selection.ts`).
 *
 * Q-1118 draws the picture on one WebGL2 canvas. Where everything lands is still computed in numbers (`scene-geometry.ts` drawScene,
 * `selection.ts` drawRoute, `route-motion.ts` RouteMotion); at the end of each of the component's frames those numbers are written into the
 * painter's numeric frame (`scene-gl/frame-writer.ts`) and drawn (`scene-gl/painter.ts`). The pointer is answered by the screen pick over the
 * same frame (`scene-gl/pick.ts`), the keyboard reaches a box through the keyboard list (`sr-list.component.ts`), and the canvas is hidden from
 * assistive technology: the picture's name and the list speak for it.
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
import { HALF, lerp3, type Vec3 } from './vec3';
import { pageTranslator } from '../../../core/page-translator';
import type { ErModel } from '../../../core/er-model.types';
import { sceneModelOf, type SceneModel, type SceneNode } from './er-scene-model';
import { boxLabelOf, shownScene } from './categories';
import type { RecordKind } from '../../../core/graph-cloud/record-kinds';
import {
  cloudOf, drawScene, labelScaleAt, openingViewCache, placeScene, screenCentre, screenOf, widthAfterPanel, type Camera, type DrawnBox, type DrawnLine, type Viewport,
} from './scene-geometry';
import { between, eased, fitCamera, keyed, limited, orbited, panned, towards, wheeled } from './camera';
import {
  coreIdsOf, drawRoute, focusOf, joinsOfPlane, linePairs, planeJoinsKey, routeMiddle, routesOfPlane, sameRoutingPlan, sameSelection, selectionOfBox, type Focus, type Route, type Selection,
} from './selection';
import { BOX_W, FIT_MS, FOCUS_MS, HEAD_H, HOME_MS, LOOK, OPEN_MS, OTHER_LINE_SHARE, OUTSIDE_BOX_SHARE, TYPE_MIN_OPACITY, ZOOM_MIN, DRAG_THRESHOLD } from './look-defaults';
import { SCENE_3D_STYLES } from './scene-3d.styles';
import { oncePerFrame } from './per-frame';
import { watchSceneMedia } from './scene-media';
import { clearDataModelMarks, markRouteProgress, markRouteStep, markSelectionSettled } from './data-model-marks';
import { RoutePump, routeThroughPump } from './route-pump';
import { isTextField } from '../../../core/text-field';
import { HelpModeService } from '../../../core/help-mode.service';
import { draftFocusPlane, type RoutedPlane } from '../../../core/diagram-layout';
import { ROUTE_STEPS, holdRouteHost } from './route-steps-token';
import { RouteMotion, revealed, tipOf, type LineFrame, type MotionRoute } from './route-motion';
import { ActiveLanguage } from '../../../core/active-language';
import { ThemeService } from '../../../core/theme.service';
import { WAIT_GIVE_UP_MS } from '../../../core/wait-give-up';
import { KIND_TOKEN_NAME, kindIndexOfKey, readTokenColours, type Rgba } from '../../../core/graph-cloud/kind-palette';
import { WebGl2UnavailableError, clampedPixelRatio } from '../../../core/webgl2/gl-kit';
import { Webgl2UnavailableComponent, type Webgl2Unavailable } from '../../../core/webgl2/unavailable-state.component';
import { PhoneViewComponent } from './phone-view.component';
import {
  BOX_END, BOX_FOCUSED, BOX_HIT, BOX_HIT_CURRENT, BOX_HOVER, BOX_JOINED, BOX_KIND, BOX_SEL, BOX_UNDECLARED, LINE_HOVER, LINE_LIT, LINE_PULSE, LINE_SEL,
  boxLook, frontRect, hoverFadeShare, lineLook, pulseActive, pulseShare, type BoxLook, type LineLook,
} from './scene-gl/scene-looks';
import type { SceneFrame } from './scene-gl/scene-frame';
import type { ScenePainter } from './scene-gl/painter';
import { NAME_FONT_PX, penRectOf, rowAtY } from './scene-gl/face-geometry';
import type { FaceAtlas, FaceContent, FaceEnv } from './scene-gl/face-texture';
import { loadSceneGl, sceneGlNow, type SceneGlModules } from './scene-gl/scene-gl-modules';
import type { ScenePick, SceneTarget } from './scene-gl/pick';
import type { FrameWriter } from './scene-gl/frame-writer';
import { sceneHookOn } from './scene-hook';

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
const SHEEN_BASE = 0.04, SHEEN_PER_LIGHT = 0.08, SHEEN_LIGHT_MAX = 1.5, SHEEN_STEPS = 100;
/** A line is never drawn thinner than this, px. */
const MIN_LINE_PX = 0.9;
/** Digits written for a position (px), an angle or opacity, a scale, and a perspective scale (the specs compare its order across boxes). */
const FINE_DIGITS = 3, SCALE_DIGITS = 4, PERSPECTIVE_DIGITS = 5;
/** A route's points are written to two digits. */
const ROUTE_DIGITS = 2;
/** Below this opacity a box is not drawn, and not picked (main's INVISIBLE_OPACITY; the screen pick's BOX_PICK_OPACITY). */
const INVISIBLE_OPACITY = 0.005;
/** Two angles (or zooms) this close are the same, degrees. */
const TINY_AXIS = 1e-3;
/** A full turn, degrees. */
const FULL_TURN = 360;
/** A mouse button: the right one pans. */
const RIGHT_BUTTON = 2;
/** The hold (D6, V6): the view must be still this long before a held route is applied, by a crossfade this long. */
export const ROUTE_IDLE_MS = 1000, CROSSFADE_MS = 600;
/** A routed pass that moves no line further than this on the screen, CSS px, is kept as data and not drawn (mockup round 7). */
export const ROUTE_SAME_PX = 1;
/** Faces are rastered at the box's screen scale rounded up to this step, so text stays sharp when the camera is close. */
const RASTER_STEP = 0.5;
/** The GL out-of-memory error is read only once the scene is still (a read is a round trip to the GPU process). */
const GL_OUT_OF_MEMORY = 0x0505;
const fineText = (v: number): string => v.toFixed(FINE_DIGITS);
const scaleText = (v: number): string => v.toFixed(SCALE_DIGITS);
const perspectiveText = (v: number): string => v.toFixed(PERSPECTIVE_DIGITS);
const routeText = (pts: readonly (readonly number[])[]): string => JSON.stringify(pts.map((p) => p.map((v) => Number(v.toFixed(ROUTE_DIGITS)))));
/** Whether two angles, in degrees, are the same up to whole turns. */
const sameAngle = (a: number, b: number): boolean => { const d = Math.abs(a - b) % FULL_TURN; return Math.min(d, FULL_TURN - d) < TINY_AXIS; };
/** The scene's own routing channel: the phone view routes on its own, so neither ends the other's routing (route-steps.ts). */
const ROUTE_CHANNEL = 'data-model-scene';
/** The kinds' tokens as the face atlas and the painter number the kinds: 1 facts, 2 chrono, 3 files (kind-palette.ts). */
const KIND_TOKENS = KIND_TOKEN_NAME.filter((n): n is string => n !== null);
/** A face is asked of the atlas for a box within this many box sizes of the view: its perspective plane may stand a little off its front rectangle. */
const FACE_VIEW_MARGIN = 0.6;
/** A GL context keeps one error flag for each kind of error; reading this many clears them all. */
const GL_ERROR_FLAGS = 6, GL_NO_ERROR = 0;
/** Where on a box's front face the hook looks for a point the pick answers: the centre, then the middle of the body, then the quarters. */
const BOX_PROBES: readonly (readonly [number, number])[] = [[0.5, 0.5], [0.5, 0.7], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.25, 0.75], [0.75, 0.75], [0.25, 0.25], [0.75, 0.25]];

/** A line that stands still, with everything its drawn data was made from: the same inputs draw the same data, so it is kept as it is. */
interface StillLine {
  readonly fr: LineFrame<Vec3> | undefined; readonly l: DrawnLine; readonly A: DrawnBox | undefined; readonly B: DrawnBox | undefined; readonly cam: Camera; readonly size: Viewport;
  readonly op: number; readonly out: LineDraw;
}

/** One drawn line: straight between its two boxes, or on its route at its moment of the motion, with what the hook and snapshot read. */
interface LineDraw {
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

interface CameraMove { readonly from: Camera; readonly to: Camera; readonly t0: number; readonly ms: number; readonly thenOpen: boolean }
interface BoxMove { readonly from: ReadonlyMap<string, Vec3>; readonly to: ReadonlyMap<string, Vec3> | null; readonly t0: number; readonly ms: number }
type RouteRun = { readonly ctl: AbortController; readonly scene: SceneModel; plan: Focus['plan']; readonly joins: string; failed: boolean };

/** A drawn box as the hook and the snapshot read it. */
interface BoxRow { readonly b: DrawnBox; readonly state: number; readonly op: number }
/** A box as the hook lists it: where the pick answers it, its front face's rectangle and the height of its name on the screen, CSS px. */
interface HookBox extends BoxRow { readonly at: [number, number] | null; readonly face: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }; readonly nameH: number }
interface HookLine { readonly v: LineDraw; readonly at: [number, number] | null }
/** The camera the hook shows before it has been written. */
const NOT_FLOWN_CAMERA: Camera = { turn: 0, tilt: 0, zoom: 1, px: 0, py: 0, fly: 0, fx: 0, fy: 0 };
/** What an error says, for the console. */
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** The face of a box that is not in the frame. */
const NO_FACE = { x: 0, y: 0, w: 0, h: 0 };

@Component({
  selector: 'app-scene-3d',
  standalone: true,
  imports: [TranslocoPipe, Webgl2UnavailableComponent, PhoneViewComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [SCENE_3D_STYLES],
  template: `
    <div class="scene" #scene tabindex="-1" role="group" [attr.aria-label]="'brain.dataModel.sceneKeys' | transloco" [class.on-target]="onTarget()"
         (pointerdown)="onDown($event)" (pointermove)="onMove($event)" (pointerup)="onUp($event)" (pointercancel)="onCancel()"
         (wheel)="onWheel($event)" (scroll)="keepStill()" (contextmenu)="$event.preventDefault()">
      <!-- the picture's own name: on an element of its own, because an image role makes everything inside it presentational -->
      <div class="picture" role="img" [attr.aria-label]="'brain.dataModel.sceneLabel' | transloco"></div>
      <!-- one canvas; Retry makes a new one (a lost canvas answers with its dead context) -->
      @for (gen of canvasGen(); track gen) {
        <canvas #canvas class="gl" aria-hidden="true" [attr.title]="title()" (pointerleave)="onLeave()" (pointercancel)="onLeave()"></canvas>
      }
      @if (unavailable(); as why) {
        <div class="unavailable">
          <app-webgl2-unavailable [reason]="why" [subject]="'brain.dataModel.glSubject' | transloco" (retry)="retry()" />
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
      @if (!drawing() && !unavailable()) {
        <p class="scene-loading" role="status">{{ 'common.loading' | transloco }}</p>
      }
      @if (shelf().length && !unavailable()) {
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
      @if (hookOn) {
        <ul class="scene-hook" aria-hidden="true">
          <li data-camera [attr.data-turn]="hookCam().turn" [attr.data-tilt]="hookCam().tilt" [attr.data-zoom]="scaleText(hookCam().zoom)"
              [attr.data-px]="fineText(hookCam().px)" [attr.data-py]="fineText(hookCam().py)" [attr.data-fly]="fineText(hookCam().fly)" [attr.data-fx]="fineText(hookCam().fx)" [attr.data-fy]="fineText(hookCam().fy)"></li>
          <li data-counts [attr.data-moving]="hookCounts().moving" [attr.data-undrawn]="hookCounts().undrawn" [attr.data-shown]="hookCounts().shown"></li>
          @for (r of hookBoxes(); track r.b.node.kind + ':' + r.b.node.id) {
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
          @for (h of hookLines(); track h.v.line.key) {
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

  private readonly sceneEl = viewChild.required<ElementRef<HTMLElement>>('scene');
  private readonly canvasEl = viewChild<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly size = signal<Viewport>(UNMEASURED);
  protected readonly shelfOpen = signal(false);

  protected readonly invisible = INVISIBLE_OPACITY;
  protected readonly lineWidth = Math.max(LOOK.lineWidth, MIN_LINE_PX);
  private readonly sheen = Math.round((SHEEN_BASE + SHEEN_PER_LIGHT * Math.min(SHEEN_LIGHT_MAX, LOOK.lightStrength)) * SHEEN_STEPS) / SHEEN_STEPS;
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
  /** The test hook is rendered (`scene-hook.ts`): read once, as the scene opens. */
  protected readonly hookOn = sceneHookOn();

  private readonly scene = computed(() => sceneModelOf(this.model()));
  private readonly home = computed(() => placeScene(this.scene()));
  /** The opening view per scene size, kept for the few sizes a panel opening and closing moves between (design 10.3). */
  private readonly openingOf = openingViewCache();
  private readonly open = computed(() => this.openingOf(this.scene(), this.home(), this.size()));
  /** The scene without the switched-off kinds: what is drawn, framed, focused and kept on the shelf. `home` and `open` stay on the whole model. */
  protected readonly shown = computed(() => shownScene(this.scene(), this.hidden()));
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
  private readonly theme = inject(ThemeService);
  private readonly language = inject(ActiveLanguage);
  /** The lines of the steps drawn so far, and how each moves to the newest step (layout B). */
  private readonly motion = new RouteMotion<Vec3>();
  /** The lines that stood still at the last build, by key (buildLines). */
  private stillLines = new Map<string, StillLine>();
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
  private held: { readonly plane: RoutedPlane; readonly run: RouteRun } | null = null;
  /** The crossfade running: the routes it fades out, and when it began; its share is a signal so the lines are built again each frame. */
  private readonly fade = signal<{ readonly from: ReadonlyMap<string, MotionRoute<Vec3>>; readonly t0: number } | null>(null);
  /** The last moment the camera moved or the reader moved it (the hold's idle clock, performance.now()). */
  private camMovedAt = Number.NEGATIVE_INFINITY;
  /** The pulse of the picked box's lines (round 7): since the pick, until the first routed result was applied; NaN for none. */
  private pulseSince = Number.NaN;
  private pulseStoppedAt = Number.NaN;

  // the routing host's chunk is loaded as the scene opens, so a pick does not wait for it (a failed load is the pick's own error when it needs it); its spare worker ends with the last view
  private readonly releaseHost = holdRouteHost();
  /** The router has not handed over its first state yet: the status says routing and the picked box's lines pulse. */
  protected readonly routing = signal(false);
  protected readonly hoverPair = signal<string | null>(null);
  /** The box under the pointer (one target at a time, the item nearest the viewer). */
  private readonly hoverBox = signal<string | null>(null);
  /** When the hovered box began to be hovered: the fade of the other boxes runs from then. */
  private hoverSince = 0;
  /** The pointer is over a box, a line or a pencil: the cursor says it can be clicked. */
  protected readonly onTarget = signal(false);
  /** The canvas's title, following the pick: a box's name, a field row's name, the pencil's action. */
  protected readonly title = signal<string | null>(null);

  protected readonly drawn = computed(() => drawScene(this.shown(), this.positions(), this.cam(), this.size()));
  protected readonly lineDraws = computed(() => this.buildLines());
  /** The lines far to near, the order the painter draws them in, so of two that cross the nearer is on top (V2); the pick reads the same order. */
  private readonly linesFarToNear = computed(() => [...this.lineDraws()].sort((p, q) => p.z1 + p.z2 - (q.z1 + q.z2)));
  protected readonly shelf = computed(() => this.shown().shelf);

  /** The reader's reduced-motion and forced-colours settings, live; each change asks for a frame, and the frame carries both to the painter. */
  private readonly media = watchSceneMedia(() => this.kick());
  private get noMotion(): boolean { return this.media.reduced; }
  private camMove: CameraMove | null = null;
  private boxMove: BoxMove | null = null;
  /** The frame loop: asked for with `kick`, run at the next animation frame, once however often it is asked. */
  private readonly framePump = oncePerFrame(() => this.frame());
  /** The device pixel ratio and the size the painter's canvas was last sized for. */
  private paintedRatio = 0;
  private paintedSize: Viewport = UNMEASURED;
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

  // ---- the canvas
  /** The canvas generations: Retry draws on a new element. */
  protected readonly canvasGen = signal<readonly number[]>([0]);
  /** Why the scene cannot draw, or null while it draws. */
  protected readonly unavailable = signal<Webgl2Unavailable | null>(null);
  private painter: ScenePainter | null = null;
  private atlas: FaceAtlas | null = null;
  private paintedOn: HTMLCanvasElement | null = null;
  /** The painter has begun (a scene started once the modules were loaded has, at its first turn): until then the scene says it is loading. */
  protected readonly drawing = signal(sceneGlNow() !== null);
  /** The timer that gives up on the lazy chunk, while a load is waited for. */
  private giveUp: ReturnType<typeof setTimeout> | null = null;
  /** The frame, its writer and the pick: made from the lazy chunk (scene-gl-modules.ts) as soon as it is loaded; null until then, when nothing is drawn or picked. */
  private gl: { readonly frame: SceneFrame; readonly writer: FrameWriter; readonly pick: ScenePick } | null = null;
  private get glFrame(): SceneFrame { return this.glNow().frame; }
  private get writer(): FrameWriter { return this.glNow().writer; }
  private get pick(): ScenePick { return this.glNow().pick; }
  private glNow(): NonNullable<typeof this.gl> {
    if (!this.gl) throw new Error('the scene frame is read before the scene modules are loaded');
    return this.gl;
  }
  private adopt(m: SceneGlModules): void {
    this.gl ??= { frame: m.createSceneFrame(), writer: new m.FrameWriter(), pick: new m.ScenePick() };
    this.hookTick.update((n) => n + 1);
  }
  /** Each drawn box's index in the frame last built, by id. */
  private readonly boxIndex = new Map<string, number>();
  /** The pointer over the canvas, CSS px from its top left; null while it is elsewhere. */
  private pointer: { x: number; y: number } | null = null;
  /** What the frame the pick reads was last built from (`pickRefs`): a pointer move over a scene that has not changed reads that frame again. */
  private pickBuiltFrom: readonly unknown[] = [];
  /** What the press began on: a click is answered only when it ends on the same target. */
  private downTarget: SceneTarget | null = null;
  /** What the hover was last picked under (the camera, the drawn boxes, the drawn lines): when one changes under a still pointer the pick runs again. */
  private pickedCam: Camera | null = null;
  private pickedDrawn: unknown = null;
  private pickedLines: unknown = null;
  private readonly lineLookOut: LineLook = { width: 0, opacity: 0, colour: 'rest' };
  private readonly boxLookOut: BoxLook = { opacity: 0, border: 0 };
  /** Each box's face content in the page's language, by node: built again when the words or the pencil right change. */
  private readonly faceContents = computed(() => {
    this.language.language();
    const canEdit = this.canEdit(), kinds = this.kindColours(), out = new Map<SceneNode, FaceContent>();
    for (const n of cloudOf(this.shown())) out.set(n, this.contentOf(n, canEdit, kinds));
    return out;
  });
  /** The kinds' colours in the theme, read again when the theme changes. */
  private readonly kindColours = computed(() => {
    this.theme.themeEpoch();
    const read = readTokenColours(KIND_TOKENS);
    return new Map(KIND_TOKENS.map((t, i) => [i + 1, read.get(t) ?? null] as const));
  });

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
  private destroyed = false;
  /** What the canvas shows, as the signals hold it now. */
  private drawnRefs(): readonly unknown[] {
    return [this.drawn(), this.lineDraws(), this.focus(), this.hoverBox(), this.hoverPair(), this.marked(), this.current(), this.focused(), this.faceContents()];
  }
  /** What the frame is built from, for the pick: what is drawn, the camera, the scene's size and what the hover and the rest mark. */
  private pickRefs(): readonly unknown[] {
    return [...this.drawnRefs(), this.cam(), this.size(), this.noMotion, this.theme.themeEpoch()];
  }
  /** What the last paint drew: a frame is asked for only for a change it has not drawn (a step drawn in a frame is painted by that frame). */
  private paintedRefs: readonly unknown[] = [];
  /** Anything drawn changed since the last paint: the canvas is drawn again at the next frame. */
  protected readonly repaint = effect(() => {
    const refs = this.drawnRefs();
    untracked(() => { if (refs.length !== this.paintedRefs.length || refs.some((r, i) => r !== this.paintedRefs[i])) this.kick(); });
  });
  /** A box focused in the keyboard list that is out of view brings the camera to it (V5). */
  protected readonly focusInView = effect(() => {
    const id = this.focused();
    untracked(() => { if (id !== null) this.bringIntoView(id); });
  });
  /** A new canvas element (the first, or Retry's): the painter is made on it once it is in the page. */
  protected readonly painterOnCanvas = afterRenderEffect(() => {
    const el = this.canvasEl()?.nativeElement ?? null;
    if (el && el !== this.paintedOn) untracked(() => this.startPainter(el));
  });

  ngAfterViewInit(): void {
    this.measure();
    if (typeof ResizeObserver === 'function') {
      // the observer runs after layout and before paint: the canvas sized here is drawn in this frame, one sized a frame later is drawn stretched (U4)
      this.watcher = new ResizeObserver(() => this.measure());
      this.watcher.observe(this.sceneEl().nativeElement);
    }
    if (!this.noMotion) {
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
    this.held = null;
    this.measureFrame.cancel();
    this.dragFrame.cancel();
    this.watcher?.disconnect();
    this.media.stop();
    this.stopPainter();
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
    const el = this.sceneEl().nativeElement, width = el.clientWidth, height = el.clientHeight;
    const next = width >= MIN_SIDE && height >= MIN_SIDE ? { width, height } : UNMEASURED;
    const now = this.size(), win = `${window.innerWidth}x${window.innerHeight}`, windowMoved = win !== this.windowAt;
    this.windowAt = win;
    if (next.width === now.width && next.height === now.height) {
      // the size the tab expected when it opened a panel (`expectWidthChange`) is the size the layout gave: the canvas, last sized for the width
      // before the panel, is sized now, and drawn again (V1: the picture was stretched to the new element, and the pick disagreed with it)
      if (this.painter && (this.paintedSize.width !== now.width || this.paintedSize.height !== now.height)) { this.sizePainter(); this.kick(); }
      return;
    }
    // a box the reader could see that the new size pushes out of the view by the help's fold of the scene (the page's content grew above it: the window
    // and the scene's width the same, its height less), read before the size changes; a window resize or a narrower scene keeps the reader's camera (F1)
    const folded = !windowMoved && next.width === now.width && next.height < now.height;
    const pushedOut = folded && this.applied === null && this.drawn().boxes.some((b) => this.within(b, now) && !this.within(b, next));
    this.size.set(next);
    this.sizePainter();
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
  private zoomFloor(): number { return Math.min(ZOOM_MIN, this.open().zoom, this.fitZoom, this.focus()?.camera.zoom ?? ZOOM_MIN); }

  /** The reader moved the camera (a drag, the wheel, a key): the hold's idle clock starts again, whether or not a bound kept the camera still. */
  private setCam(c: Camera): void {
    this.camMove = null;
    this.camMovedAt = performance.now();
    this.userCam.set(limited(c, this.zoomFloor()));
    this.kick();
  }

  /** Move the camera to `to`: eased over `ms` by the shorter way round, or at once under reduced motion; `thenOpen` hands back to the opening view on arrival. */
  private animateTo(target: Camera, ms: number, thenOpen = false): void {
    const from = this.cam(), to = towards(from, limited(target, this.zoomFloor()));
    this.camMovedAt = performance.now();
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

  /** A box focused in the keyboard list but out of view (faded out, or off the scene) brings the camera to it: centred, at once under reduced motion. */
  private bringIntoView(id: string): void {
    const b = this.drawn().boxes.find((x) => x.node.id === id);
    if (!b) return;
    const { width, height } = this.size(), inside = b.sx >= 0 && b.sx <= width && b.sy >= 0 && b.sy <= height;
    if (inside && this.opOf(b) >= INVISIBLE_OPACITY) return;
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
    return !this.hoverPair() && !this.camMove && !this.boxMove && !(this.drag && this.dragged) && now - this.camMovedAt >= ROUTE_IDLE_MS;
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
  private kick(): void { if (!this.destroyed) this.framePump.ask(); }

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
    // the camera, the boxes or the lines moved under a still pointer: what it is on is picked again
    if (this.pointer && !this.drag && (this.pickedCam !== this.cam() || this.pickedDrawn !== this.drawn() || this.pickedLines !== this.lineDraws())) this.updateHover();
    if (this.held && this.holdBusy()) busy = true;
    if (this.paint(now)) busy = true;
    if (this.hookOn) this.countHook();
    // the motion the hook was held back in has ended: the hook is written once, now (`hookRows`)
    if (this.hookStale && this.isStill()) this.hookTick.update((n) => n + 1);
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
  protected select(sel: Selection | null): void {
    if (sel && !this.isDrawn(sel, this.shown())) return;
    this.selection.set(sel);
    this.apply(sel);
  }

  private followSelection(sel: Selection | null, shown: SceneModel): void {
    const shownChanged = shown !== this.appliedShown;
    this.appliedShown = shown;
    if (shownChanged) this.dropHeld();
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

  private isCore(id: string): boolean { return this.focus()?.core.has(id) ?? false; }
  protected isFocusedLine(l: DrawnLine): boolean {
    const s = this.applied;
    // `applied` is no signal: reading `focus()` (which follows the selection) makes a caller re-run when the selection changes
    this.focus();
    if (!s) return false;
    if (s.kind === 'pair') return s.key === l.key;
    const id = coreIdsOf(s)[0];
    return l.a === id || l.b === id;
  }
  /** A box's look opacity: its depth fade, less outside a selection's neighbourhood (a box at nothing is faded out of sight). */
  private fadeOf(b: DrawnBox): number {
    const f = this.focus();
    return f && !f.near.has(b.node.id) ? b.op * OUTSIDE_BOX_SHARE : b.op;
  }
  /** The opacity a box is drawn and picked at: its look opacity, but a type box is never drawn under TYPE_MIN_OPACITY, so none of the space is missing (B4). */
  private opOf(b: DrawnBox): number {
    const o = this.fadeOf(b);
    return b.node.kind === 'kind' ? o : Math.max(o, TYPE_MIN_OPACITY);
  }

  // ---- input

  /** The pointer's place on the canvas, CSS px from its top left. */
  private local(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = (this.canvasEl()?.nativeElement ?? this.sceneEl().nativeElement).getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** The device pixel ratio the canvas is drawn at (capped, as the painter caps it). */
  private ratio(): number { return clampedPixelRatio(typeof devicePixelRatio === 'number' ? devicePixelRatio : 1); }

  /** The painter's canvas is sized for the scene's size and the ratio now: at the start, at a resize and when the ratio changed at one size (a window moved to another screen). */
  private sizePainter(): void {
    const ratio = this.ratio();
    this.painter?.resize(this.size(), ratio);
    this.paintedRatio = ratio;
    this.paintedSize = this.size();
  }

  /** What is drawn at a point of the canvas: the one item nearest the viewer (the screen pick over the frame as it stands now). */
  private targetAt(p: { x: number; y: number }): SceneTarget | null {
    if (this.unavailable() || !this.gl) return null;
    // pointer moves come faster than frames, and the frame is the same until something it is built from changes: it is built once for a burst (L-P2)
    const from = this.pickRefs();
    if (from.length !== this.pickBuiltFrom.length || from.some((r, i) => r !== this.pickBuiltFrom[i])) {
      this.buildFrame(performance.now(), false);
      this.pickBuiltFrom = from;
    }
    return this.pick.at(this.glFrame, p.x, p.y, this.ratio());
  }

  /** Whether `p` is on the pencil of type box `id` (only where the box offers it). */
  private onPencil(id: string, p: { x: number; y: number }): boolean {
    const local = this.faceLocal(id, p);
    if (!local || !this.canEdit() || local.node.kind !== 'type') return false;
    const pen = penRectOf();
    return local.x >= pen.x && local.x <= pen.x + pen.w && local.y >= pen.y && local.y <= pen.y + pen.h;
  }

  /** Where `p` falls on box `id`'s front face, in the face's own px; null when the box is not drawn. */
  private faceLocal(id: string, p: { x: number; y: number }): { x: number; y: number; node: SceneNode } | null {
    const i = this.boxIndex.get(id), node = this.drawn().boxes.find((b) => b.node.id === id)?.node;
    if (i === undefined || i < 0 || !node) return null;
    const r = frontRect(this.glFrame, i);
    if (r.w <= 0 || r.h <= 0) return null;
    return { x: ((p.x - r.x) / r.w) * BOX_W, y: ((p.y - r.y) / r.h) * node.height, node };
  }

  /** The pointer moved, or the camera moved under it: the hover, the cursor and the canvas's title follow the pick. */
  private updateHover(): void {
    this.pickedCam = this.cam();
    this.pickedDrawn = this.drawn();
    this.pickedLines = this.lineDraws();
    const p = this.pointer, t = p ? this.targetAt(p) : null;
    const box = t?.kind === 'box' ? t.id : null, pair = t?.kind === 'line' ? t.key : null;
    if (box !== this.hoverBox()) { this.hoverBox.set(box); this.hoverSince = performance.now(); }
    if (pair !== this.hoverPair()) this.hoverPair.set(pair);
    this.onTarget.set(t !== null);
    this.title.set(box && p ? this.titleAt(box, p) : null);
  }

  /** The canvas's title on box `id` at `p`: the pencil's action, a field row's name, else the box's name (the CSS page's tooltips). */
  private titleAt(id: string, p: { x: number; y: number }): string | null {
    const local = this.faceLocal(id, p);
    if (!local) return null;
    const n = local.node;
    if (this.onPencil(id, p)) return `${this.say(n.declared ? 'brain.dataModel.editSchema' : 'brain.dataModel.declareSchema')} ${n.id}`;
    const row = rowAtY(local.y);
    if (local.y > HEAD_H && row >= 0 && row < n.props.length) return n.props[row]!.name;
    return this.labelOf(n);
  }

  private clearHover(): void {
    this.pointer = null;
    this.pickedCam = null;
    this.pickedDrawn = null;
    this.pickedLines = null;
    if (this.hoverBox() !== null) this.hoverBox.set(null);
    if (this.hoverPair() !== null) this.hoverPair.set(null);
    this.onTarget.set(false);
    this.title.set(null);
  }

  protected onDown(e: PointerEvent | MouseEvent): void {
    if ((e.target as Element | null)?.closest?.('.shelf, .unavailable')) return;
    this.drag = { x: e.clientX, y: e.clientY, moved: 0, button: e.button, pan: e.button === RIGHT_BUTTON || e.shiftKey, dx: 0, dy: 0 };
    this.dragged = false;
    this.downTarget = this.targetAt(this.local(e));
  }

  protected onMove(e: PointerEvent | MouseEvent): void {
    const d = this.drag;
    if (!d) {
      if ((e.target as Element | null)?.closest?.('.shelf, .unavailable')) { this.clearHover(); return; }
      this.pointer = this.local(e);
      this.updateHover();
      return;
    }
    // no button is down: the press was let go outside the scene and no release reached it, so it is no drag any more
    if (e.buttons === 0) { this.dragFrame.flush(); this.drag = null; this.grabbing(false); this.kick(); this.pointer = this.local(e); this.updateHover(); return; }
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
      if (id !== undefined) try { this.sceneEl().nativeElement.setPointerCapture(id); } catch { /* a synthetic pointer has nothing to capture */ }
    }
    d.dx += dx;
    d.dy += dy;
    this.dragFrame.ask();
  }

  /**
   * The grabbing cursor, on the scene only while a drag moves: set on the element itself, so a press that is a click restyles nothing (a state rule
   * changed an inherited property at each press, before the click was handled: Q-1115).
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
    // the drag is over, so the scene may be still: the frame that finds it so writes the hook
    this.kick();
    if (this.dragged || d.button !== 0) return;
    // a click: answered only when the press ends on what it began on (V4)
    const p = this.local(e), t = this.targetAt(p), was = this.downTarget;
    this.downTarget = null;
    const same = (t === null && was === null) || (t !== null && was !== null && (t.kind === 'box' ? was.kind === 'box' && was.id === t.id : was.kind === 'line' && was.key === t.key));
    if (!same) return;
    if (t === null) { this.hoverPair.set(null); this.select(null); return; }
    if (t.kind === 'box') {
      if (this.onPencil(t.id, p)) { this.editType.emit(t.id); return; }
      const node = this.drawn().boxes.find((b) => b.node.id === t.id)?.node;
      if (node) this.select(selectionOfBox(node));
      return;
    }
    const l = this.drawn().lines.find((x) => x.key === t.key);
    if (!l) return;
    const s = this.applied;
    this.select(s?.kind === 'pair' && s.key === l.key ? null : { kind: 'pair', key: l.key, a: l.a, b: l.b });
  }

  /** The press was cancelled (a touch became a scroll, the window lost the pointer): no click, and nothing stays hovered. */
  protected onCancel(): void {
    if (this.drag) { this.dragFrame.flush(); this.drag = null; this.grabbing(false); this.kick(); }
    this.downTarget = null;
    this.clearHover();
  }

  /** The pointer left the canvas: nothing stays hovered, so a hover cannot hold a route for ever. */
  protected onLeave(): void { if (!this.drag) this.clearHover(); }

  protected onWheel(e: WheelEvent): void {
    e.preventDefault();
    this.setCam(wheeled(this.cam(), e, this.zoomFloor()));
  }

  /** The scene never scrolls: a focus move inside it may scroll the hidden overflow, and the picture would stand shifted with no way back. */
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
    // the camera keys stay with a part of the page that scrolls by them (a side panel, design 8.5 m8): PageUp, PageDown and Home scroll it
    if (a?.closest(KEEPS_KEYS)) return;
    if (e.key === 'Home') { e.preventDefault(); this.animateTo(this.open(), HOME_MS, true); return; }
    // a key with Ctrl, Cmd or Alt is a browser shortcut (Ctrl and + zooms the page; Alt and an arrow goes back): never the camera's
    const next = e.ctrlKey || e.metaKey || e.altKey ? null : keyed(this.cam(), e.key, e.shiftKey, this.zoomFloor());
    if (!next) return;
    e.preventDefault();
    this.setCam(next);
  }

  // ---- the canvas

  /** Make the painter and the face atlas on `canvas`; a browser that cannot draw shows the unavailable state. */
  private startPainter(canvas: HTMLCanvasElement): void {
    this.stopPainter();
    this.paintedOn = canvas;
    const modules = sceneGlNow();
    if (modules) { this.beginPainter(canvas, modules); return; }
    // the painter and the face atlas are a lazy chunk (scene-gl-modules.ts): the canvas waits for it, unless it was left, Retried or the scene went;
    // a load that never settles is given up on after the wait every other read gives up after, and a rejected one at once
    const waiting = (): boolean => !this.destroyed && this.paintedOn === canvas && !this.painter;
    const timer = setTimeout(() => {
      if (this.giveUp === timer) this.giveUp = null;
      if (waiting()) this.showUnavailable('loadFailed', new Error('the scene\'s graphics code did not arrive in time'));
    }, WAIT_GIVE_UP_MS);
    this.giveUp = timer;
    const settled = (): void => { clearTimeout(timer); if (this.giveUp === timer) this.giveUp = null; };
    loadSceneGl().then(
      (m) => { settled(); if (waiting()) this.beginPainter(canvas, m); },
      (e: unknown) => { settled(); if (!this.destroyed && this.paintedOn === canvas) this.showUnavailable('loadFailed', e); },
    );
  }

  private beginPainter(canvas: HTMLCanvasElement, modules: SceneGlModules): void {
    try {
      this.adopt(modules);
      this.painter = modules.createScenePainter(canvas, () => this.showUnavailable('lost'));
      this.sizePainter();
      this.atlas = modules.createFaceAtlas(() => this.kick());
    } catch (e) {
      this.showUnavailable(this.whyUnavailable(e), e);
      return;
    }
    this.drawing.set(true);
    this.kick();
  }

  private stopPainter(): void {
    const p = this.painter, a = this.atlas;
    this.painter = null;
    this.atlas = null;
    this.drawing.set(false);
    if (this.giveUp !== null) { clearTimeout(this.giveUp); this.giveUp = null; }
    // the painter is dropped whatever it says, and what it says is told once
    try { p?.dispose(); } catch (e) { console.warn(`The Data model scene's painter did not release cleanly: ${messageOf(e)}`); }
    try { a?.dispose(); } catch (e) { console.warn(`The Data model scene's face atlas did not release cleanly: ${messageOf(e)}`); }
  }

  /**
   * Which state a failure inside the painter, the atlas or a draw shows: "no WebGL2" only where the canvas gave no context or the GPU would not
   * build the shaders; a lost context is "lost" (an object it would not make, as a lost context answers); everything else (a null 2D context, a
   * throw in a draw) is "failed".
   */
  private whyUnavailable(e: unknown): Webgl2Unavailable {
    if (e instanceof WebGl2UnavailableError && (e.reason === 'no-context' || e.reason === 'shader')) return 'noContext';
    const gl = this.paintedOn?.getContext('webgl2') as WebGL2RenderingContext | null | undefined;
    return typeof gl?.isContextLost === 'function' && gl.isContextLost() ? 'lost' : 'failed';
  }

  /**
   * The scene cannot draw: what is held and the crossfade go, the painter is let go, and the state says why with Retry. An error that caused it
   * (the browser's refusal, a throw in a draw, a chunk that did not load) is told to the console once; a lost context says so itself.
   */
  private showUnavailable(why: Webgl2Unavailable, error?: unknown): void {
    this.held = null;
    this.fade.set(null);
    this.stopPainter();
    this.clearHover();
    this.unavailable.set(why);
    if (error !== undefined) console.warn(`The Data model scene cannot draw: ${messageOf(error)}`);
  }

  /** Retry: a new canvas element (a lost one answers with its dead context), the state goes, and focus goes to the scene host. */
  protected retry(): void {
    this.unavailable.set(null);
    this.paintedOn = null;
    const gen = this.canvasGen();
    this.canvasGen.set([(gen[0] ?? 0) + 1]);
    this.sceneEl().nativeElement.focus({ preventScroll: true });
  }

  /** Draw the frame now; true while the painter needs another frame (the pulse or the hover fade still moving). A throw shows the failed state. */
  private paint(now: number): boolean {
    const painter = this.painter;
    if (!painter || this.unavailable()) return false;
    try {
      // the canvas is sized for the ratio of this frame: a window moved to a screen of another ratio keeps its size, so no resize says so
      if (this.ratio() !== this.paintedRatio) this.sizePainter();
      this.paintedRefs = this.drawnRefs();
      this.buildFrame(now, true);
      const more = painter.draw(this.glFrame);
      if (!more && !this.camMove && !this.boxMove && !this.linesMoving) this.checkMemory();
      return more;
    } catch (e) {
      this.showUnavailable(this.whyUnavailable(e), e);
      return false;
    }
  }

  /** A GL out-of-memory error leaves the picture incomplete: shown as the failed state (the Graph tab's frame pattern). Every error flag is read, an earlier one hides none. */
  private checkMemory(): void {
    const gl = this.paintedOn?.getContext('webgl2') as WebGL2RenderingContext | null | undefined;
    if (typeof gl?.getError !== 'function') return;
    for (let i = 0; i < GL_ERROR_FLAGS; i++) {
      const err = gl.getError();
      if (err === GL_NO_ERROR) return;
      if (err === GL_OUT_OF_MEMORY) { this.showUnavailable('failed', new Error('the graphics memory ran out')); return; }
    }
  }

  /** Each drawn box with its state bits and its rest opacity, far to near. */
  private boxRows(): BoxRow[] {
    const hoverBox = this.hoverBox(), pair = this.hoverPair(), marked = this.marked(), current = this.current(), focused = this.focused();
    const ends = new Set<string>(), joined = new Set<string>();
    // a box is joined to the hovered one by a line drawn now: two boxes that touch draw no line between them
    for (const v of this.lineDraws()) {
      if (v.hidden || !v.pts) continue;
      const l = v.line;
      if (pair !== null && l.key === pair) { ends.add(l.a); ends.add(l.b); }
      if (hoverBox !== null && (l.a === hoverBox || l.b === hoverBox)) { joined.add(l.a); joined.add(l.b); }
    }
    joined.delete(hoverBox ?? '');
    return this.drawn().boxes.map((b) => {
      const n = b.node, id = n.id;
      let state = 0;
      if (this.isCore(id)) state |= BOX_SEL;
      if (ends.has(id)) state |= BOX_END;
      if (marked.has(id)) state |= BOX_HIT;
      if (current === id) state |= BOX_HIT_CURRENT;
      if (focused === id) state |= BOX_FOCUSED;
      if (hoverBox === id) state |= BOX_HOVER;
      else if (joined.has(id)) state |= BOX_JOINED;
      if ((n.kind === 'type' && !n.declared) || n.kind === 'endpoint') state |= BOX_UNDECLARED;
      if (n.kind === 'kind') state |= BOX_KIND;
      return { b, state, op: this.opOf(b) };
    });
  }
  /**
   * Whether a camera move or a box move is running: one asked for in this turn has not run a frame yet, so what asked for it (a pick) is written,
   * its travel is not.
   */
  private isAnimating(): boolean {
    const now = performance.now();
    return !!(this.camMove && now > this.camMove.t0) || !!(this.boxMove && now > this.boxMove.t0);
  }
  /**
   * Whether the scene stands still: no camera move, no box move, no drag. The hook's boxes and lines (D8) are written only then, so orbiting, flying
   * and the boxes' travel ask the pick nothing and write none of them; the frame that ends the motion writes them (`hookTick`). The lines of a
   * route playing are not part of it: the route specs read their motion (shoot, crossfade) from the hook while they move (V8: current every frame).
   */
  private isStill(): boolean {
    return !this.isAnimating() && !(this.drag && this.dragged);
  }
  /** Raised by the frame that ends a motion the hook was not written in: the hook's computeds read it, so they run again once the scene is still. */
  private readonly hookTick = signal(0);
  /** A scene started after the first one finds the modules loaded and takes them now. */
  constructor() { const m = sceneGlNow(); if (m) this.adopt(m); }
  /** The hook was held back by a motion since it was last written: the frame that ends the motion raises `hookTick`. */
  private hookStale = false;
  /**
   * What the hook says while the scene moves (D2-5): how many boxes are between where they were and where a pick or Escape sends them, how many are
   * not drawn (behind the camera, or at nothing), how many are. Written each frame from the frame just painted, by counting: no pick, no point lookup,
   * so it is current in the motion the hook's boxes and lines wait out (D8).
   */
  protected readonly hookCounts = signal({ moving: 0, undrawn: 0, shown: 0 });
  private countHook(): void {
    const move = this.boxMove, to = move ? move.to ?? this.home() : null, at = this.positions();
    let moving = 0, undrawn = 0, shown = 0;
    for (const b of this.drawn().boxes) {
      const i = this.boxIndex.get(b.node.id);
      if (i === undefined || i < 0 || this.opOf(b) < INVISIBLE_OPACITY) undrawn++; else shown++;
      const goal = to?.get(b.node.id), now = at.get(b.node.id);
      if (goal && now && Math.abs(goal[0] - now[0]) + Math.abs(goal[1] - now[1]) + Math.abs(goal[2] - now[2]) > 1e-6) moving++;
    }
    const c = this.hookCounts();
    if (c.moving !== moving || c.undrawn !== undrawn || c.shown !== shown) this.hookCounts.set({ moving, undrawn, shown });
  }
  private hookLast: { readonly boxes: readonly HookBox[]; readonly lines: readonly HookLine[] } = { boxes: [], lines: [] };
  private hookLastCam: Camera = NOT_FLOWN_CAMERA;
  /**
   * The hook's camera: the camera as it stands, except while a camera or box move runs, when it is the one last written (a drag's camera is cheap
   * and current at each frame; its boxes and lines wait for the drag's end).
   */
  protected readonly hookCam = computed(() => {
    this.hookTick();
    if (!this.hookOn) return this.hookLastCam;
    if (this.isAnimating()) { this.hookStale = true; return this.hookLastCam; }
    return (this.hookLastCam = this.cam());
  });
  /**
   * The hook's boxes and lines (V8): each box with the point where the pick answers it (a spec clicks it as a reader would), its front face and its
   * name's height, each line with a point where it is drawn on top. Built only while the hook is on, and only while the scene is still: in a motion
   * this reads no frame signal, so a frame's change does not run it, and answers what it last wrote.
   */
  private readonly hookRows = computed(() => {
    this.hookTick();
    if (!this.hookOn || !this.gl) return this.hookLast;
    if (!this.isStill()) { this.hookStale = true; return this.hookLast; }
    this.hookStale = false;
    const rows = this.boxRows(), draws = this.lineDraws();
    this.buildFrame(performance.now(), false);
    const f = this.glFrame, byLine = this.segmentsByLine(), index = new Map(f.lineKeys.map((k, i) => [k, i] as const));
    const boxes = rows.map((r) => {
      const i = this.boxIndex.get(r.b.node.id), face = i === undefined ? NO_FACE : frontRect(f, i);
      return { ...r, at: this.boxAt(r.b.node.id), face, nameH: NAME_FONT_PX * face.w / BOX_W };
    });
    const lines = draws.map((v) => ({ v, at: v.hidden ? null : this.onTopAt(byLine[index.get(v.line.key) ?? -1], v.line.key) }));
    return (this.hookLast = { boxes, lines });
  });
  protected readonly hookBoxes = computed(() => this.hookRows().boxes);
  protected readonly hookLines = computed(() => this.hookRows().lines);

  /** One pass over the frame's segments: each line's, by the line's index in the frame. */
  private segmentsByLine(): (readonly number[] | undefined)[] {
    const s = this.glFrame.segments, out: number[][] = [];
    for (let j = 0; j < s.count; j++) (out[s.owner[j]!] ??= []).push(j);
    return out;
  }

  /** A point, at the centre of a device pixel, where the pick answers box `id` (its front face's centre or a quarter point); null where none does. */
  private boxAt(id: string): [number, number] | null {
    const i = this.boxIndex.get(id);
    if (i === undefined || i < 0) return null;
    const r = frontRect(this.glFrame, i), ratio = this.ratio();
    for (const [u, v] of BOX_PROBES) {
      const x = (Math.floor((r.x + r.w * u) * ratio) + HALF) / ratio, y = (Math.floor((r.y + r.h * v) * ratio) + HALF) / ratio;
      const hit = this.pick.at(this.glFrame, x, y, ratio);
      if (hit?.kind === 'box' && hit.id === id) return [x, y];
    }
    return null;
  }

  /** A line's state bits now. */
  private lineState(l: DrawnLine, now: number): number {
    const hoverBox = this.hoverBox();
    let state = 0;
    if (this.isFocusedLine(l)) state |= LINE_SEL;
    if (this.hoverPair() === l.key) state |= LINE_HOVER;
    else if (hoverBox !== null && (l.a === hoverBox || l.b === hoverBox)) state |= LINE_LIT;
    const f = this.focus();
    if (f && pulseActive(now, this.pulseSince, this.pulseStoppedAt, this.noMotion) && (f.core.has(l.a) || f.core.has(l.b))) state |= LINE_PULSE;
    return state;
  }

  /**
   * Write the frame as everything stands at `now`: the boxes far to near (with their faces from the atlas when `faces`), then each line's pieces
   * (a crossfade's old path under its new one), counts and electrons.
   */
  private buildFrame(now: number, faces: boolean): void {
    const f = this.glFrame, w = this.writer, cam = this.cam(), size = this.size();
    w.begin(f, cam, size);
    f.now = now;
    f.reduced = this.noMotion;
    f.forcedColours = this.media.forcedColours;
    f.pulseSince = this.noMotion ? Number.NaN : this.pulseSince;
    f.pulseStoppedAt = this.pulseStoppedAt;
    f.hoverSince = this.hoverSince;
    f.sheen = this.sheen;
    f.themeEpoch = this.theme.themeEpoch();
    const atlas = faces ? this.atlas : null;
    atlas?.frame();
    const env = atlas ? this.faceEnv() : null, contents = atlas ? this.faceContents() : null;
    this.boxIndex.clear();
    const rows = this.boxRows().sort((p, q) => p.b.z - q.b.z);
    for (const r of rows) {
      const n = r.b.node, content = contents?.get(n);
      // a face is asked of the atlas only for a box drawn and in the view: a box off the screen takes no cell from one on it
      // one env for the frame, its raster step set per box: the atlas reads it inside the call and keeps nothing of it
      if (env) env.rasterStep = this.rasterStep(r.b);
      const slot = atlas && env && content && r.op >= INVISIBLE_OPACITY && this.inView(r.b, size) ? atlas.face(content, env) : null;
      this.boxIndex.set(n.id, w.box(f, r.b, n.id, r.state, kindIndexOfKey(n.kindKey), r.op, slot));
    }
    for (const v of this.linesFarToNear()) {
      if (v.hidden || !v.pts) continue;
      const i = f.line(v.line.key, this.lineState(v.line, now), kindIndexOfKey(v.line.link));
      if (v.from && v.k < 1) this.writePath(f, i, v.from, v.op * (1 - v.k));
      this.writePath(f, i, v.pts, v.op * v.k);
      if (v.count) w.count(f, i, v.count.p, v.line.count, labelScaleAt(cam.zoom, v.count.z), v.op * v.k, v.count.to);
      if (v.electron) w.electron(f, v.electron);
    }
    f.pages = atlas?.pages() ?? f.pages;
    w.end(f);
  }

  private writePath(f: SceneFrame, line: number, pts: readonly Vec3[], opacity: number): void {
    for (let j = 0; j + 1 < pts.length; j++) this.writer.segment(f, line, pts[j]!, pts[j + 1]!, this.lineWidth, opacity);
  }

  /** What a face is shown under, but its raster step (each box's own). */
  private faceEnv(): { -readonly [K in keyof FaceEnv]: FaceEnv[K] } {
    return { language: this.language.language(), ratio: this.ratio(), rasterStep: 1, themeEpoch: this.theme.themeEpoch(), forcedColours: this.media.forcedColours, canEdit: this.canEdit() };
  }

  /** Whether box `b` is within the view, with room for the front face standing nearer the viewer than the box's middle plane. */
  private inView(b: DrawnBox, size: Viewport): boolean {
    const hw = b.w * FACE_VIEW_MARGIN, hh = b.h * FACE_VIEW_MARGIN;
    return b.sx + hw >= 0 && b.sx - hw <= size.width && b.sy + hh >= 0 && b.sy - hh <= size.height;
  }

  /** The raster step of a box's face: its scale on the screen, rounded up to RASTER_STEP, never under 1. */
  private rasterStep(b: DrawnBox): number {
    const scale = b.comp * b.s * this.cam().zoom;
    return Math.max(1, Math.ceil(scale / RASTER_STEP) * RASTER_STEP);
  }

  /** A box's face content in the page's language: its name, count, self-join count, rows, more line, pencil and note. */
  private contentOf(n: SceneNode, canEdit: boolean, kinds: ReadonlyMap<number, Rgba | null>): FaceContent {
    const selfJoin = this.shown().pairs.find((p) => p.self && p.a === n.id)?.count ?? 0;
    const note = n.kind === 'kind' ? { text: this.say('brain.dataModel.linkedRecords'), warn: false }
      : !n.props.length ? { text: this.say(n.declared ? 'brain.dataModel.noProps' : 'brain.dataModel.notDeclared'), warn: !n.declared } : null;
    return {
      id: n.id, name: this.labelOf(n), count: n.count, selfJoin,
      rows: n.props.map((r) => ({ name: r.name, type: r.type ?? null, required: r.required, enumMark: r.enumValues ? this.say('brain.dataModel.enumMark') : null })),
      more: n.more ? this.say('brain.dataModel.more', { count: n.more }) : null,
      pencil: canEdit && n.kind === 'type', declared: n.declared, note,
      kindColour: n.kindKey ? kinds.get(kindIndexOfKey(n.kindKey)) ?? null : null, height: n.height,
    };
  }

  /**
   * Every drawn line: straight between its two boxes, or on its route at its moment of the motion (a shot revealing it, a morph, the hold's
   * crossfade from its old route). A routed line whose route never leaves its boxes is hidden.
   */
  private buildLines(): LineDraw[] {
    const { boxes, lines } = this.drawn(), byId = new Map(boxes.map((b) => [b.node.id, b]));
    const f = this.focus(), clock = this.lineClock(), cam = this.cam(), size = this.size();
    const frames = this.routesOn() && this.stepDrawn() && f ? this.motion.frame(clock) : null;
    const fade = this.fade(), k = fade ? Math.min(1, Math.max(0, (clock - fade.t0) / CROSSFADE_MS)) : 1;
    const kept = new Map<string, StillLine>();
    const out = lines.map((l): LineDraw => {
      const op = f && !f.core.has(l.a) && !f.core.has(l.b) ? l.op * OTHER_LINE_SHARE : l.op;
      const fr = frames?.get(l.key), A = byId.get(l.a), B = byId.get(l.b);
      // a line standing still (not moving, not crossfading) is drawn from the same data as long as nothing it is made of changed: the route's
      // frame object stays the same while it stands, so a wave on a large plane converts only the lines that move
      // (a crossfade fades only the lines whose route changed: a line whose route is the one it fades from stands still in it)
      const standing = !fr || (fr.motion === null && !(fade && k < 1 && fade.from.get(l.key) !== fr.route)), was = standing ? this.stillLines.get(l.key) : undefined;
      if (was && was.fr === fr && was.l === l && was.A === A && was.B === B && was.cam === cam && was.size === size && was.op === op) { kept.set(l.key, was); return was.out; }
      const built = this.buildLine(l, op, fr, A, B, cam, size, fade, k);
      if (standing) kept.set(l.key, { fr, l, A, B, cam, size, op, out: built });
      return built;
    });
    this.stillLines = kept;
    return out;
  }

  /** One line as it is drawn now: on its route at its moment of the motion when it has one, else straight between its boxes. */
  private buildLine(
    l: DrawnLine, op: number, fr: LineFrame<Vec3> | undefined, A: DrawnBox | undefined, B: DrawnBox | undefined, cam: Camera, size: Viewport,
    fade: { readonly from: ReadonlyMap<string, MotionRoute<Vec3>>; readonly t0: number } | null, k: number,
  ): LineDraw {
    if (fr && A && B) {
      const r = drawRoute(fr.route, A, B, cam, size);
      const hiddenRoute = { line: l, hidden: true, op, pts: null, route: fr.route, x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, mx: l.mx, my: l.my, z1: l.z1, z2: l.z2, screen: null, motion: null, delay: 0, k: 1, from: null, count: null, electron: null } as const;
      if (!r) return hiddenRoute;
      const n = r.screen.length, mid = routeMiddle(r);
      const was = fade && k < 1 ? fade.from.get(l.key) : undefined;
      const crossing = !!was && was !== fr.route;
      const old = crossing ? drawRoute(was, A, B, cam, size) : null;
      const shot = fr.share !== null;
      const pts = shot ? revealed(r.pts, fr.share!, fr.fromEnd) : r.pts;
      const flying = fr.electron && shot && fr.share! > 0 && fr.share! < 1;
      return {
        line: l, hidden: pts.length < 2, op, pts, route: fr.route,
        x1: r.screen[0]![0], y1: r.screen[0]![1], x2: r.screen[n - 1]![0], y2: r.screen[n - 1]![1], mx: mid.x, my: mid.y, z1: r.z[0]!, z2: r.z[n - 1]!,
        screen: r.screen, motion: crossing || (fade && k < 1 && !was) ? 'crossfade' : fr.motion, delay: fr.delay,
        k: crossing || (fade && k < 1 && !was) ? k : 1, from: old ? old.pts : null,
        count: fr.motion === 'shoot' ? null : { p: mid.p, z: mid.z }, electron: flying ? tipOf(r.pts, fr.share!, fr.fromEnd) : null,
      };
    }
    return {
      line: l, hidden: l.hidden, op, pts: l.hidden ? null : [l.e1, l.e2], route: null,
      x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, mx: l.mx, my: l.my, z1: l.z1, z2: l.z2, screen: null, motion: null, delay: 0, k: 1, from: null,
      count: { p: l.e1, to: l.e2, z: (l.z1 + l.z2) * HALF }, electron: null,
    };
  }

  // ---- the report (V8)

  /**
   * What the scene draws now, for the specs and the bench (V8): each box with its front face's rectangle, drawn opacity, hover band and states;
   * each drawn line with its drawn width, opacity, colour role, route points (in the volume, so a camera move does not change them), motion and
   * a point where it is drawn on top; whether the routing is still drawing its first lines, and whether a route is held. Current at each call.
   */
  snapshot(): {
    boxes: { id: string; x: number; y: number; w: number; h: number; opacity: number; border: number; sel: boolean; end: boolean; hit: boolean; hitCurrent: boolean; focused: boolean; hover: boolean; visible: boolean }[];
    lines: { key: string; a: string; b: string; width: number; opacity: number; colour: 'rest' | 'accent' | 'hover'; hover: boolean; route: boolean; pts: string; motion: string | null; at: [number, number] | null }[];
    routing: boolean; held: boolean;
  } {
    const now = performance.now(), f = this.glFrame;
    this.buildFrame(now, false);
    const fade = this.hoverBox() === null ? 0 : hoverFadeShare(now, this.hoverSince, this.noMotion), pulse = pulseShare(now, this.pulseSince, this.pulseStoppedAt, this.noMotion);
    const boxes = this.boxRows().map((r) => {
      const i = this.boxIndex.get(r.b.node.id) ?? -1, rect = i >= 0 ? frontRect(f, i) : { x: 0, y: 0, w: 0, h: 0 };
      const look = boxLook(r.state, r.op, fade, this.boxLookOut);
      return {
        id: r.b.node.id, ...rect, opacity: look.opacity, border: look.border,
        sel: !!(r.state & BOX_SEL), end: !!(r.state & BOX_END), hit: !!(r.state & BOX_HIT), hitCurrent: !!(r.state & BOX_HIT_CURRENT),
        focused: !!(r.state & BOX_FOCUSED), hover: !!(r.state & BOX_HOVER), visible: i >= 0 && look.opacity >= INVISIBLE_OPACITY,
      };
    });
    const lineIndex = new Map(f.lineKeys.map((k, i) => [k, i] as const)), byLine = this.segmentsByLine();
    const lines = this.lineDraws().filter((v) => !v.hidden && v.pts).map((v) => {
      const state = this.lineState(v.line, now), look = lineLook(state, this.lineWidth, v.op * v.k, pulse, this.lineLookOut);
      return {
        key: v.line.key, a: v.line.a, b: v.line.b, width: look.width, opacity: look.opacity, colour: look.colour, hover: !!(state & LINE_HOVER),
        route: v.route !== null, pts: v.route ? routeText(v.route.pts) : '', motion: v.motion, at: this.onTopAt(byLine[lineIndex.get(v.line.key) ?? -1], v.line.key),
      };
    });
    return { boxes, lines, routing: this.routing(), held: this.held !== null };
  }

  /** A point, at the centre of a device pixel, where line `key`, drawn as the frame's segments `own`, is what the pick answers; null where it is drawn nowhere on top. */
  private onTopAt(own: readonly number[] | undefined, key: string): [number, number] | null {
    if (!own) return null;
    const s = this.glFrame.segments, ratio = this.ratio();
    for (const j of own) {
      const e = s.ends, o = j * 6;
      for (const t of [HALF, 0.25, 0.75, 0.1, 0.9]) {
        const x = (Math.floor((e[o]! + (e[o + 3]! - e[o]!) * t) * ratio) + HALF) / ratio, y = (Math.floor((e[o + 1]! + (e[o + 4]! - e[o + 1]!) * t) * ratio) + HALF) / ratio;
        const hit = this.pick.at(this.glFrame, x, y, ratio);
        if (hit?.kind === 'line' && hit.key === key) return [x, y];
      }
    }
    return null;
  }

  private readonly say = pageTranslator();
  /** A type's name as stored; a kind's name in the reader's language (the translator reads the language's signals, so the name redraws when it changes). */
  protected labelOf(node: Pick<SceneNode, 'id' | 'kindKey'>): string { return boxLabelOf(node, this.say); }
  protected shelfLabel(id: string): string {
    return this.labelOf(this.scene().nodes.find((n) => n.id === id) ?? { id });
  }
}
