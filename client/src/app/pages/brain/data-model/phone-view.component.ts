/**
 * The Data model tab below 600 px (Q-1060): a labelled native type picker, and the selected box with its neighbours drawn flat in one SVG. The
 * selected box stands in the left column, its neighbours in one column to its right in list order (`columnPlane`), and the lines between them
 * are routed by the desktop's router in steps, through the same host and drawn by the same step rule as the 3D scene (Q-1115, route-motion.ts). The view is itself the list of the boxes, so the tab mounts no hidden list beside it.
 *
 * - The centre is the selection's box: a type, a kind box, or a selected line's `a` end (its `b` end and the line are outlined).
 * - The drawing is one Tab stop holding the selected box first; Up and Down move along the column, Enter or Space picks the focused box (a kind
 *   box as a `record-kind`), Escape leaves the selection (`leave`).
 * - With nothing selected the drawing says how to start, and only the picker shows.
 * - Joins past the router's cap are not drawn and are counted under the drawing, as is the shelf (types and kinds with nothing to draw).
 *
 * ## What it prevents
 *
 * - A drawing too wide to read on a phone: the plane is one-sided, every card the same 144 x 44 px (`COLUMN_LOOK`), so the router's boxes are the
 *   boxes drawn and the viewBox holds every box and route point.
 * - A name that breaks the page: it is bound as text, never as markup; a long one is cut with an ellipsis by a budget of columns (a wide glyph is
 *   two), the card's words stand in a nested svg that clips them to the card, and its `<title>` holds the name whole. No `id`, `url(#…)` or selector is ever built from a name (a kind box's id holds a NUL, a type name may hold quotes): the
 *   picker's values and the boxes' `data-index` are indexes.
 * - A search that re-routes: the plane and its routes are computed from the shown scene and the centre only, so the marks and the current hit
 *   only change classes.
 */
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, input, linkedSignal, output, signal, untracked } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { ActiveLanguage } from '../../../core/active-language';
import { pageTranslator } from '../../../core/page-translator';
import { PluralPipe } from '../../../core/plural.pipe';
import { formatCount } from '../../../core/plural-text';
import { COLUMN_LOOK, columnPlane, draftFocusPlane, drawingBounds, type ColumnPlane, type RoutedPlane } from '../../../core/diagram-layout';
import { ROUTE_STEPS, holdRouteHost } from './route-steps-token';
import { RoutePump, routeThroughPump } from './route-pump';
import { RouteMotion, revealed, routeProgressOf, tipOf, type LineFrame, type MotionPoint, type MotionRoute } from './route-motion';
import { watchSceneMedia } from './scene-media';
import { HelpModeService } from '../../../core/help-mode.service';
import { rovingIndex } from '../../../shared/roving-focus';
import { kindId, type SceneNode, type SceneModel } from './er-scene-model';
import { boxLabelOf } from './categories';
import { joinsOfPlane, linePairs, longestPieceOf, selectionOfBox, type Selection } from './selection';
import { listOrderOf } from './scene-geometry';
import { KIND_COLOUR } from './look-defaults';

/** The margin around the drawing inside its viewBox, px. */
const VIEW_PAD = 8;
/** A name wider than this many columns is cut: about what 12 px Latin text fits in a 144 px card less its padding; a wide glyph is two. */
const NAME_COLUMNS = 17;
/** The code points drawn about twice as wide as a Latin letter: Hangul Jamo, CJK and its punctuation to Yi, Hangul, CJK compatibility, the vertical and fullwidth forms, emoji, and the CJK extension planes. */
const WIDE: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f], [0x2e80, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6],
  [0x1f300, 0x1faff], [0x20000, 0x3fffd],
];
/** A character's columns: two for a wide glyph, one otherwise. */
function columnsOf(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  return WIDE.some(([lo, hi]) => cp >= lo && cp <= hi) ? 2 : 1;
}
/** The text's inset from the card's left edge, and the baselines of the name and the count from its top, px. */
const TEXT_INSET = 8, NAME_BASELINE = 18, COUNT_BASELINE = 35;
const HALF = 0.5;
/** The hairline's progress is written to this many digits (the 3D scene's fine digits). */
const PROGRESS_DIGITS = 3;
/** The picker's value of a search hit: this prefix and the hit's index. */
const HIT_VALUE = 'm';

/** A pair of the shown scene, as the lines' counts and kinds are read from it. */
type ScenePair = SceneModel['pairs'][number];

interface BoxView {
  readonly index: number;
  readonly node: SceneNode;
  readonly x: number; readonly y: number; readonly w: number; readonly h: number;
}
interface LineView {
  readonly key: string;
  /** The points drawn now: the whole route, or while it shoots the part revealed so far (empty before its shot leaves). */
  readonly points: string;
  readonly link: string | null;
  readonly count: number;
  readonly mx: number; readonly my: number;
  /** `shoot` (new in the step) or `morph` (changed) while it moves (Q-1115); null when it stands still. */
  readonly motion: 'shoot' | 'morph' | null;
  /** The electron at the shot's tip; null when none flies on this line. */
  readonly electron: { readonly x: number; readonly y: number } | null;
}
interface Drawing {
  readonly viewBox: string;
  readonly boxes: readonly BoxView[];
  readonly lines: readonly LineView[];
  readonly unrouted: number;
}
interface Layout { readonly plane: ColumnPlane; readonly boxes: readonly BoxView[] }

/** The phone view's own routing channel: the 3D scene routes on its own, so neither ends the other's routing (route-steps.ts). */
const ROUTE_CHANNEL = 'data-model-phone';

/** The middle of a route's longest piece, where its count stands. */
function middleOf(P: readonly MotionPoint[]): { x: number; y: number } {
  const at = longestPieceOf(P.map((q) => [q[0]!, q[1]!] as const));
  return { x: (P[at]![0]! + P[at + 1]![0]!) * HALF, y: (P[at]![1]! + P[at + 1]![1]!) * HALF };
}

/** A step's routed lines as the motion takes them: each line with at least two points, from its `a` end. */
function routesOfStep(plane: RoutedPlane): Map<string, MotionRoute> {
  const out = new Map<string, MotionRoute>();
  for (const e of plane.edges) {
    const P = plane.paths.get(e.key);
    if (P && P.length >= 2) out.set(e.key, { a: e.a, b: e.b, pts: P.map((p) => [p.x, p.y]) });
  }
  return out;
}

@Component({
  selector: 'app-data-model-phone-view',
  standalone: true,
  imports: [TranslocoPipe, PluralPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: block; min-width: 0; }
    .pv-picker { display: flex; align-items: center; gap: 8px; padding: 8px 4px; font-size: 13px; color: var(--text-secondary); }
    /* 16 px: iOS Safari zooms the page into a field whose text is smaller */
    .pv-select { flex: 1 1 auto; min-width: 0; font-size: 16px; padding: 6px 8px; color: var(--text-primary); background: var(--bg-secondary);
      border: 1px solid var(--border); border-radius: var(--radius-md); }
    .pv-select:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .pv-drawing { display: block; width: 100%; height: auto; max-width: 100%; }
    .pv-box { cursor: pointer; outline: none; }
    .pv-rect { fill: var(--bg-secondary); stroke: var(--border); stroke-width: 1; }
    .pv-box.sel .pv-rect { stroke: var(--accent); stroke-width: 1.5; }
    .pv-box.end .pv-rect { stroke: var(--graph-edge-hover); stroke-width: 2; }
    .pv-box.undeclared .pv-rect, .pv-box.endpoint .pv-rect { stroke: rgba(210, 153, 34, .6); stroke-dasharray: 4 3; }
    .pv-box.kindbox .pv-rect { stroke: var(--kc, var(--text-muted)); stroke-dasharray: 4 3; }
    /* LAST of the box rules, on purpose: it has the specificity of the state rules above, so it wins by coming after them. The drawing's one Tab stop
       lands on the selected box first, which a focus rule placed before them left with no ring at all (WCAG 2.4.7) */
    .pv-box:focus-visible .pv-rect { stroke: var(--accent); stroke-width: 2.5; stroke-dasharray: none; }
    .pv-box.kindbox .pv-name { fill: var(--kc, var(--text-primary)); }
    /* the search's hits: a dashed frame round the card, a solid one on the current hit, so the mark is a shape and not only a colour */
    .pv-mark { fill: none; stroke: var(--warning); stroke-width: 1; stroke-dasharray: 3 3; }
    .pv-mark.current { stroke-width: 2; stroke-dasharray: none; }
    .pv-clip { overflow: hidden; }
    .pv-name { font-size: 12px; font-weight: 600; fill: var(--text-primary); }
    .pv-count, .pv-selfj { font: 11px var(--font-mono); fill: var(--text-secondary); }
    .pv-line { fill: none; stroke: var(--lc, var(--text-secondary)); stroke-width: 1.2; }
    .pv-line[data-link="facts"], .pv-lbl[data-link="facts"] { --lc: var(--kind-facts); }
    .pv-line[data-link="chrono"], .pv-lbl[data-link="chrono"] { --lc: var(--kind-chrono); }
    .pv-line[data-link="files"], .pv-lbl[data-link="files"] { --lc: var(--kind-files); }
    .pv-line.focused, .pv-lbl.focused { --lc: var(--accent); stroke-width: 2; }
    .pv-lbl { font: 11px var(--font-mono); fill: var(--lc, var(--text-secondary)); text-anchor: middle; dominant-baseline: middle;
      paint-order: stroke; stroke: var(--bg-primary); stroke-width: 3px; }
    .pv-lbl.focused { stroke-width: 3px; }
    /* the electron that shoots a new line while it is routed (Q-1115, layout B, as in the 3D scene) */
    .pv-electron { fill: var(--accent); }
    .pv-empty, .pv-note { margin: 8px 4px; font-size: 12.5px; color: var(--text-secondary); }
    /* the routing's hairline under the drawing: 2 px in the accent, as the 3D scene's; the words below it only in help mode */
    .route-hair { height: 2px; margin: 2px 4px 0; }
    .route-hair i { display: block; height: 100%; background: var(--accent); transform-origin: left center; transition: transform 500ms ease; }
    .route-words .pv-note { margin: 4px; }
    .route-state { color: var(--text-primary); }
    @media (prefers-reduced-motion: reduce) { .route-hair i { transition: none; } }
    @media (forced-colors: active) {
      .pv-rect, .pv-line { stroke: CanvasText; }
      .pv-box.sel .pv-rect, .pv-mark, .pv-line.focused { stroke: Highlight; }
      .pv-electron { fill: Highlight; }
      .route-hair i { background: Highlight; }
      /* after the selected box's rule, as in the block above */
      .pv-box:focus-visible .pv-rect { stroke: Highlight; }
    }
  `],
  template: `
    <label class="pv-picker">
      <span>{{ 'brain.dataModel.phone.picker' | transloco }}</span>
      <select class="pv-select" (change)="onPicked($any($event.target).value)">
        <option value="" [selected]="centre() === null">{{ 'brain.dataModel.phone.pickerNone' | transloco }}</option>
        @if (hits().length) {
          <optgroup [attr.label]="'brain.dataModel.phone.matches' | transloco">
            @for (n of hits(); track n.id; let i = $index) { <option [value]="hitValue + i">{{ labelOf(n) }}</option> }
          </optgroup>
        }
        @for (n of order(); track n.id; let i = $index) { <option [value]="i" [selected]="n.id === centre()">{{ labelOf(n) }}</option> }
      </select>
    </label>
    @if (drawing(); as d) {
      <svg class="pv-drawing" role="group" [attr.aria-label]="'brain.dataModel.phone.keys' | transloco" [attr.viewBox]="d.viewBox"
        preserveAspectRatio="xMinYMin meet" (keydown)="onKey($event)">
        <g class="pv-lines" aria-hidden="true">
          @for (l of d.lines; track l.key) {
            <!-- the points attribute stays on a line whose shot has not left (empty): a reader of the drawing finds the attribute on every line -->
            <polyline class="pv-line" [attr.points]="l.points" [attr.data-pair]="l.key" [attr.data-motion]="l.motion" [attr.data-link]="l.link" [class.focused]="l.key === selectedLine()" />
            @if (l.motion !== 'shoot') {
              <text class="pv-lbl" [attr.x]="l.mx" [attr.y]="l.my" [attr.data-link]="l.link" [class.focused]="l.key === selectedLine()">{{ number(l.count) }}</text>
            }
            @if (l.electron; as e) { <circle class="pv-electron" r="3" [attr.cx]="e.x" [attr.cy]="e.y" [attr.data-pair]="l.key" /> }
          }
        </g>
        @for (b of d.boxes; track b.node.id) {
          <g class="pv-box" role="button" [attr.data-index]="b.index" [attr.tabindex]="b.index === stop() ? 0 : -1"
            [attr.aria-label]="b.node.count | plural:'brain.dataModel.records':{ name: labelOf(b.node) }" [attr.aria-current]="isCore(b.node.id) ? 'true' : null"
            [class.sel]="isCore(b.node.id)" [class.end]="b.node.id === lineEnd()" [class.kindbox]="b.node.kind === 'kind'"
            [class.endpoint]="b.node.kind === 'endpoint'" [class.undeclared]="b.node.kind === 'type' && !b.node.declared"
            [class.hit]="marked().has(b.node.id)" [class.hit-current]="current() === b.node.id"
            [style.--kc]="b.node.kindKey ? kindColour[b.node.kindKey] : null" (click)="pick.emit(selectionOf(b.node))" (focus)="rover.set(b.index)">
            <title>{{ labelOf(b.node) }}</title>
            @if (marked().has(b.node.id)) {
              <rect class="pv-mark" [class.current]="current() === b.node.id" [attr.x]="b.x - 3" [attr.y]="b.y - 3" [attr.width]="b.w + 6" [attr.height]="b.h + 6" rx="8" />
            }
            <rect class="pv-rect" [attr.x]="b.x" [attr.y]="b.y" [attr.width]="b.w" [attr.height]="b.h" rx="6" />
            <!-- the words stand in a nested svg the card's size less its inset: a glyph wider than its budget is clipped there, never drawn past the card -->
            <svg class="pv-clip" [attr.x]="b.x + textInset" [attr.y]="b.y" [attr.width]="b.w - 2 * textInset" [attr.height]="b.h">
              <text class="pv-name" x="0" [attr.y]="nameBaseline">{{ cut(labelOf(b.node)) }}</text>
              <text class="pv-count" x="0" [attr.y]="countBaseline">{{ number(b.node.count) }}</text>
              @if (selfCount().get(b.node.id); as self) {
                <text class="pv-selfj" aria-hidden="true" [attr.x]="b.w - 2 * textInset" [attr.y]="countBaseline" text-anchor="end">↻{{ number(self) }}</text>
              }
            </svg>
          </g>
        }
      </svg>
      <!-- while the pick's lines are still routed (Q-1115, as in the 3D scene): a 2 px hairline that grows with the steps. The 3D scene's template spells
           the same parts differently on purpose (absolute at its foot, beside the panel it lies under): see the note there; the progress is routeProgressOf's in both. -->
      @if (routing()) {
        <div class="route-hair" aria-hidden="true" [attr.data-progress]="progressText()"><i [style.transform]="'scaleX(' + progressText() + ')'"></i></div>
        @if (helpShown()) {
          <div class="route-words">
            <p class="route-state pv-note">{{ 'brain.dataModel.routing' | transloco }}</p>
            <p class="route-help pv-note">{{ 'brain.dataModel.phoneRoutingHelp' | transloco }}</p>
          </div>
        }
      }
      @if (d.unrouted) {
        <p class="pv-note pv-unrouted">{{ d.unrouted | plural:'brain.dataModel.phone.unrouted' }}</p>
      }
    } @else {
      <p class="pv-empty">{{ 'brain.dataModel.phone.empty' | transloco }}</p>
    }
    <!-- the status stays on the page so that a change from routing to routed is read -->
    <p class="sr-only route-status" role="status">{{ routing() ? ('brain.dataModel.routing' | transloco) : '' }}</p>
    @if (shown().shelf.length) {
      <p class="pv-note pv-shelf">{{ 'brain.dataModel.shelf' | transloco: { count: number(shown().shelf.length) } }}</p>
    }
  `,
})
export class PhoneViewComponent {
  /** The scene as shown: the switched-off kinds already dropped. */
  readonly shown = input.required<SceneModel>();
  readonly selection = input<Selection | null>(null);
  /** The search's hits, and the current one. */
  readonly marked = input<ReadonlySet<string>>(new Set<string>());
  readonly current = input<string | null>(null);
  /** A box was picked, in the picker or in the drawing. */
  readonly pick = output<Selection>();
  /** Escape in the drawing: the selection ends. */
  readonly leave = output<void>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** The host the plane's lines are routed through, step by step (`routeInSteps`, Q-1114; a spec gives its own). */
  private readonly routeSteps = inject(ROUTE_STEPS);
  /** The reader's reduced-motion setting, followed live as the 3D scene follows it (scene-media.ts): the two never disagree on whether a line shoots. */
  private readonly media = watchSceneMedia(() => undefined);
  private get noMotion(): boolean { return this.media.reduced; }
  /** The lines of the steps drawn so far, and how each moves to the newest step (layout B, as the 3D scene). */
  private readonly motion = new RouteMotion();
  /** The newest step: its viewBox and its unrouted joins. */
  private readonly routed = signal<RoutedPlane | null>(null);
  /** The clock the lines are drawn at: set when a step is drawn and at each frame while a line moves. */
  private readonly clock = signal(0);
  /** The steps are still coming: the hairline and the status show (not for a plane that joins nothing). */
  protected readonly routing = signal(false);
  protected readonly routeProgress = signal(0);
  protected readonly progressText = computed(() => this.routeProgress().toFixed(PROGRESS_DIGITS));
  /** The app's Help switch: the routing's words and help line show only while it is on. */
  protected readonly helpShown = inject(HelpModeService).openByDefault;
  private routeAbort: AbortController | null = null;
  /** The routing now running: what a taken step is drawn with. */
  private routeRun: { readonly ctl: AbortController; readonly core: ReadonlySet<string>; readonly origin: readonly number[]; readonly lines: number; failed: boolean } | null = null;
  private readonly pump = new RoutePump(() => this.kick());
  private raf = 0;
  private readonly say = pageTranslator();
  private readonly active = inject(ActiveLanguage);
  protected readonly kindColour = KIND_COLOUR;
  protected readonly hitValue = HIT_VALUE;
  protected readonly textInset = TEXT_INSET;
  protected readonly nameBaseline = NAME_BASELINE;
  protected readonly countBaseline = COUNT_BASELINE;

  /** The drawn boxes in reading order: the picker's options and the column's order. */
  protected readonly order = computed(() => listOrderOf(this.shown()));
  protected readonly hits = computed(() => { const m = this.marked(); return this.order().filter((n) => m.has(n.id)); });
  /** The pairs drawn as lines, once per shown scene. */
  private readonly pairs = computed(() => linePairs(this.shown()));
  protected readonly selfCount = computed(() => new Map(this.shown().pairs.filter((p) => p.self).map((p) => [p.a, p.count] as const)));

  /** The box the drawing is about: the selected type or kind box, or a selected line's `a` end; null when nothing drawn is selected. */
  protected readonly centre = computed(() => {
    const s = this.selection();
    if (!s) return null;
    const id = s.kind === 'type' ? s.id : s.kind === 'record-kind' ? kindId(s.key) : s.a;
    return this.order().some((n) => n.id === id) ? id : null;
  });
  protected readonly selectedLine = computed(() => { const s = this.selection(); return s?.kind === 'pair' ? s.key : null; });
  protected readonly lineEnd = computed(() => { const s = this.selection(); return s?.kind === 'pair' ? s.b : null; });

  /** The plane and its boxes: from the shown scene and the centre only, so a search mark never re-routes (vet A10). */
  private readonly layout = computed<Layout | null>(() => {
    const c = this.centre();
    if (c === null) return null;
    const order = this.order(), pairs = this.pairs();
    const joined = new Set(pairs.filter(([a, b]) => a === c || b === c).map(([a, b]) => (a === c ? b : a)));
    const nbs = order.filter((n) => joined.has(n.id) && n.id !== c).map((n) => n.id);
    const heights = new Map([c, ...nbs].map((id) => [id, COLUMN_LOOK.cardHeight] as const));
    const plane = columnPlane({ selected: c, neighbours: nbs, heights, cardWidth: COLUMN_LOOK.cardWidth, gap: COLUMN_LOOK.gap, rowGap: COLUMN_LOOK.rowGap });
    const byId = new Map(order.map((n) => [n.id, n] as const));
    const boxes = [plane.plane.selected, ...plane.plane.boxes].map((b, index) =>
      ({ index, node: byId.get(b.name)!, x: b.x - b.w * HALF, y: b.y - b.h * HALF, w: b.w, h: b.h }));
    return { plane, boxes };
  });

  /** The plane's lines are routed in steps (Q-1115): each new plane starts its own routing, which ends the last. */
  protected readonly routeEach = effect(() => {
    const lay = this.layout();
    untracked(() => this.startRouting(lay));
  });

  /** The shown scene's pairs by key, once per shown scene (a frame of the motion looks up every line). */
  private readonly pairByKey = computed(() => new Map(this.shown().pairs.map((p) => [p.key, p] as const)));
  /** The drawing's viewBox: it follows the plane and the newest step, not the clock, so a frame of the motion does not measure it again. */
  private readonly bounds = computed(() => {
    const lay = this.layout(), routed = this.routed();
    if (!lay) return null;
    const r = drawingBounds(lay.plane, routed ? routed.paths.values() : [], VIEW_PAD);
    return { viewBox: `${r.x} ${r.y} ${r.width} ${r.height}`, unrouted: routed?.unrouted.length ?? 0 };
  });
  /** What each standing line was last built as, by its frame (the motion hands back one frame object per standing route): built once, not once per frame. */
  private readonly lineCache = new WeakMap<LineFrame, { readonly pair: ScenePair | undefined; readonly view: LineView }>();

  /** The boxes, the routed lines as they stand at the clock, and the viewBox. */
  protected readonly drawing = computed<Drawing | null>(() => {
    const lay = this.layout(), b = this.bounds();
    if (!lay || !b) return null;
    const frames = this.motion.frame(this.clock()), pairByKey = this.pairByKey();
    const lines = [...frames].map(([key, fr]) => {
      const pair = pairByKey.get(key), hit = this.lineCache.get(fr);
      if (fr.motion === null && hit && hit.pair === pair) return hit.view;
      const P = fr.route.pts, m = middleOf(P), share = fr.share;
      const shown = share === null ? P : revealed(P, share, fr.fromEnd);
      const tip = fr.electron && share !== null && share > 0 && share < 1 ? tipOf(P, share, fr.fromEnd) : null;
      const view: LineView = {
        key, points: shown.map((p) => `${p[0]},${p[1]}`).join(' '), link: pair?.link ?? null, count: pair?.count ?? 0, mx: m.x, my: m.y,
        motion: fr.motion, electron: tip ? { x: tip[0]!, y: tip[1]! } : null,
      };
      if (fr.motion === null) this.lineCache.set(fr, { pair, view });
      return view;
    });
    return { viewBox: b.viewBox, boxes: lay.boxes, lines, unrouted: b.unrouted };
  });

  /** The box that holds the drawing's one Tab stop: the selected box whenever the plane changes, then wherever the arrows or a focus put it. */
  protected readonly rover = linkedSignal<Layout | null, number>({ source: this.layout, computation: () => 0 });
  protected readonly stop = computed(() => Math.min(this.rover(), Math.max(0, (this.drawing()?.boxes.length ?? 1) - 1)));

  constructor() {
    // the routing host's chunk is loaded as the view opens, so a pick does not wait for it; its spare worker ends with the last view
    const releaseHost = holdRouteHost();
    inject(DestroyRef).onDestroy(() => {
      this.routeAbort?.abort();
      this.media.stop();
      releaseHost();
      if (this.raf) cancelAnimationFrame(this.raf);
    });
  }

  /**
   * Route a plane in steps, ending the routing of the plane before: its lines go, and a step that still reaches the old call after its abort is
   * dropped here, whatever the host does, so a slow old pick never draws on the new plane. Each step is played as in the 3D scene (route-motion.ts).
   */
  private startRouting(lay: Layout | null): void {
    this.routeAbort?.abort();
    this.routeAbort = null;
    this.motion.clear();
    this.routed.set(null);
    this.clock.set(performance.now());
    this.routing.set(false);
    this.routeProgress.set(0);
    if (!lay) return;
    const ctl = new AbortController(), sel = lay.plane.plane.selected, s = this.selection(), pairs = this.pairs();
    const core = new Set(s?.kind === 'pair' ? [s.a, s.b] : [sel.name]), lines = joinsOfPlane(lay.plane.plane, pairs);
    this.routeAbort = ctl;
    this.pump.reset();
    const run = { ctl, core, origin: [sel.x, sel.y], lines, failed: false };
    this.routeRun = run;
    // a plane that joins nothing has nothing to wait for: no hairline, no status
    this.routing.set(lines > 0);
    // draw then refine (Q-1115): the plane's own first lines at once, as the 3D scene draws them when its boxes land; the router's first state glides them
    if (lines > 0) {
      const draft = draftFocusPlane(lay.plane, pairs), now = performance.now();
      this.motion.step(routesOfStep(draft), now, { motion: !this.noMotion, core, origin: [sel.x, sel.y], lines });
      this.routed.set(draft);
      this.clock.set(now);
      if (!this.noMotion && this.motion.busy(now)) this.kick();
    }
    // the host's steps are held for the frame, as the 3D scene's are (route-pump.ts): the first is drawn as it arrives, then one a frame, the newest;
    // a routing that failed leaves the lines of its last step drawn and nothing else
    routeThroughPump({
      host: this.routeSteps, plan: lay.plane, pairs, pump: this.pump, ctl, channel: ROUTE_CHANNEL, takeStep: () => this.takeStep(),
      onFailed: () => { run.failed = true; this.routing.set(false); },
    });
  }

  /** Take what the host handed over for this frame: the newest step is drawn (and the only one converted), the router's progress moves the hairline. */
  private takeStep(): void {
    const run = this.routeRun, t = this.pump.takeFor(run);
    if (!run || !t) return;
    const now = performance.now();
    if (t.step) {
      this.motion.step(routesOfStep(t.step.plane), now, { motion: !this.noMotion, core: run.core, origin: run.origin, lines: run.lines });
      this.routed.set(t.step.plane);
      this.clock.set(now);
      this.routing.set(!t.step.last && run.lines > 0);
      if (!this.noMotion && this.motion.busy(now)) this.kick();
    }
    if (t.index !== null) this.routeProgress.set(routeProgressOf(t.index, t.step?.last ?? false));
  }

  private kick(): void { if (!this.raf) this.raf = requestAnimationFrame(() => this.frame()); }

  /** A frame: the host's newest step is taken, the clock goes on while a line moves, and the loop stops once every line stands still. */
  private frame(): void {
    this.raf = 0;
    this.pump.frame();
    if (this.pump.pending()) this.takeStep();
    const now = performance.now();
    this.clock.set(now);
    this.motion.prune(now);
    if (this.motion.busy(now)) this.kick();
  }

  protected isCore(id: string): boolean {
    const s = this.selection();
    return s?.kind === 'pair' ? s.a === id || s.b === id : id === this.centre();
  }

  protected selectionOf(node: SceneNode): Selection { return selectionOfBox(node); }

  /** A box's name: a type by its name as stored, a kind box by its word in the reader's language. */
  protected labelOf(node: SceneNode): string { return boxLabelOf(node, this.say); }

  /**
   * A name cut to the card's budget of columns, with an ellipsis: counted in characters, not UTF-16 units, so no letter is split, and a wide
   * glyph (CJK, Hangul, fullwidth forms, emoji) as two columns. What the budget misjudges the card's clip still holds inside the card.
   */
  protected cut(name: string): string {
    const chars = Array.from(name);
    if (chars.reduce((n, c) => n + columnsOf(c), 0) <= NAME_COLUMNS) return name;
    let used = 0, end = 0;
    while (end < chars.length && used + columnsOf(chars[end]!) <= NAME_COLUMNS - 1) used += columnsOf(chars[end++]!);
    return `${chars.slice(0, end).join('')}…`;
  }

  protected number(n: number): string { return formatCount(this.active.language() || 'en', n); }

  /** A pick in the picker: a box selects it; "Choose a type" leaves the selection, so the picker never says none while one stands. */
  protected onPicked(value: string): void {
    if (value === '') { if (this.selection()) this.leave.emit(); return; }
    const node = value.startsWith(HIT_VALUE) ? this.hits()[Number(value.slice(HIT_VALUE.length))] : this.order()[Number(value)];
    if (node) this.pick.emit(selectionOfBox(node));
  }

  /** Up and Down move the Tab stop and the focus along the column; Enter or Space picks the focused box; Escape leaves the selection. */
  protected onKey(e: KeyboardEvent): void {
    const d = this.drawing(), box = (e.target as Element | null)?.closest?.('g.pv-box') as SVGGElement | null;
    if (!d) return;
    // the drawing goes with the selection: the focus moves to the picker first, never to the page's body
    if (e.key === 'Escape') { e.preventDefault(); this.focusPicker(); this.leave.emit(); return; }
    const at = box ? Number(box.dataset['index']) : -1;
    if (at < 0) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.pick.emit(selectionOfBox(d.boxes[at]!.node)); return; }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const to = rovingIndex(e.key, at, d.boxes.length, { axis: 'vertical', wrap: false });
    if (to < 0) return;
    e.preventDefault();
    this.focusIndex(to);
  }

  /** Put the focus on the box of `id` (and the page scrolls it into view); the selected box when `id` is not drawn. */
  focusBox(id: string): void {
    const i = this.drawing()?.boxes.findIndex((b) => b.node.id === id) ?? -1;
    this.focusIndex(Math.max(0, i));
  }

  /** Put the focus on the type picker: where it goes once nothing is selected and the drawing is gone. */
  focusPicker(): void {
    this.host.nativeElement.querySelector<HTMLSelectElement>('select.pv-select')?.focus();
  }

  /** Scroll the drawing (or the words that stand for it) into view: a pick made in a panel below it shows what it picked. */
  reveal(): void {
    const el = this.host.nativeElement.querySelector<Element>('.pv-drawing, .pv-empty');
    el?.scrollIntoView?.({ block: 'nearest' });
  }

  private focusIndex(i: number): void {
    const g = Array.from(this.host.nativeElement.querySelectorAll<SVGGElement>('g.pv-box')).find((x) => x.dataset['index'] === String(i));
    if (!g) return;
    this.rover.set(i);
    // the template binds the same tabindex, but only at the next change detection; the focus lands now, and a Tab pressed before the
    // redraw would leave from the old stop, so the stop is written here as well
    g.setAttribute('tabindex', '0');
    for (const other of Array.from(this.host.nativeElement.querySelectorAll<SVGGElement>('g.pv-box'))) if (other !== g) other.setAttribute('tabindex', '-1');
    g.focus();
  }
}
