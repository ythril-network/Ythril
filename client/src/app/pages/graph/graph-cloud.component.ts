/**
 * The Brain's Graph tab as the whole-space cloud (Q-1075, Q-1076; D-97, mockup C of F-48): every record of the space, or of a personal view,
 * as a dot in 3D that the reader orbits, zooms and picks. It keeps the selector `app-graph-view` and the inputs `embeddedSpaceId` and
 * `focusEntityId` of the view it replaces, so the Brain page mounts it as it mounted that one.
 *
 * How it draws: it reads the cloud (`GET /api/brain/spaces/:spaceId/graph-cloud`), parses it once, lays it out through the layout cache
 * (`layoutCloud`: the stored positions, new records placed, or a full run streaming as it settles) and hands the positions to the WebGL2
 * renderer. One frame loop, started outside NgZone, moves the camera (a flight, a pull) and draws only when something changed; the labels are
 * spans it writes itself by `chooseLabels` (14 px rule, at most 45). Pointer and keyboard listeners are added outside NgZone too: nothing in a
 * frame or a pointer move writes Angular state but a pick, which writes signals.
 *
 * A pick fades every record outside its neighbourhood (depth 1 to 3 over the edges) and flies the camera to fit it, or under Pull forward lays
 * the neighbourhood out in front of the rest; reduced motion lands both at once. A pick also opens the record panel (Q-1077) beside the stage (on a phone a bottom sheet over it, Q-1080),
 * its header from the cloud. The pick is the state of one pure reducer (`selectionStep`, Q-1079): a click or Enter on a dot, an entry of the
 * panel's Relations tab (Q-1078) and the focus record are its pick events, and it is cleared by a click on empty space, a click on the picked
 * dot, Escape from anywhere in the tab or on the page body but a text field, the panel's close, Whole cloud, typing in search, and a filter
 * that hides the open record. `dispatch` is the one place its state is written.
 *
 * Search and filters (bundle-441) sit in the shared view bar (`app-view-bar`, the Data model tab's too). Search lights the shown records whose
 * names hold its text, `SEARCH_WAIT_MS` after the last keystroke, and flies to them; Enter opens the most connected. The Entity types and Edge
 * labels menus hide records and lines: a filter change runs `applyView`, the one pipeline that may close the open record, and a search, a
 * pick, a depth, Pull forward and a save run its tail `viewOf`, which never does. The counts at the stage's foot read shown of total; Reset
 * view shows everything again and frames the whole cloud; Zoom to fit, and the "0" key, frame the pick, the matches or the whole.
 *
 * Keyboard and screen reader (bundle-441, Q-1085): "/" on the canvas goes to search. With nothing picked the whole-space panel takes the
 * record panel's slot: the matches or the most connected records as buttons, and the types with Only. A visually hidden list names the records
 * in view (`recordsInView`), the same array the record panel's Neighbourhood list shows, and a polite region says the counts, or the match
 * count while a search is set, once the typing stops. All of it works from the cloud alone, so without WebGL2 the lists, search, the filters,
 * a focus record and the record panel still work.
 *
 * What it prevents:
 * - A blank canvas. A slow read says it is waiting and why (`GraphLoadWatch`), gives up after `WAIT_GIVE_UP_MS` with Retry, and the wait goes on
 *   until the first frame is drawn or an error shows, so a slow store or a slow first layout step is no blank stage; a refused or malformed
 *   answer is an error with Retry; no WebGL2, a lost WebGL context and an empty space are state messages, the counts still shown; a focus
 *   record that is not in the cloud, or whose id two member spaces of a view hold, is said beside the counts and is not guessed.
 * - A camera undone by the tab: any key, drag, wheel or pinch that moves it stops a streamed layout step from fitting it back. Only the primary
 *   button picks; two pointers pinch; the hover goes when the pointer leaves; the picked and the hovered dot take the accent; Whole cloud flies
 *   back to the whole cloud after a deselect.
 * - A frozen canvas: a step of the frame loop that throws shows the error state with Retry; a neighbourhood past `PULL_MEMBER_CAP` is not laid
 *   out on the page's thread by Pull forward (it fades and flies, and the bar says so); a record saved through the panel is renamed and retyped
 *   in the cloud; the panel's close and an Escape that clears the pick put the focus on the canvas; Whole cloud fits from the default view for
 *   the canvas as it is.
 * - A pick framed under the sheet: on a phone a record open makes the stage the sheet's 42 % row, and the stage's resize frames the camera again for
 *   the size it has now (unless the reader has moved it by hand); a press whose pointerup never comes ends on the lost capture.
 * - The keyboard dropped to the page: a control pressed in the open fold hands the focus to the fold's button; Retry's focus is handed on by
 *   `appFocusHandoff` (Q-209) to the error's Retry or the canvas; a fold left open is closed when the width widens past the phone's.
 * - A frame drawn after the tab is gone: destroy cancels the pending frame, and a frame that still fires returns before it draws or asks again.
 * - A layout kept for a scope the reader lost: a refused read (403, 404) asks `GraphCloudLayouts.forget`, which aborts this scope's running
 *   layout and then deletes its stored one; sign-out clears them all (`AuthService.logout`).
 */
import {
  AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, Injector, Input, NgZone, OnDestroy, Renderer2, afterNextRender, computed, forwardRef, inject,
  signal, viewChild,
} from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Subscription, TimeoutError, timeout } from 'rxjs';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { DEFAULT_CAMERA, ease, fitCamera, flyTo, orbit, pan, zoom, type Flight, type OrbitCamera } from '../../core/graph-cloud/camera';
import { editRecord, parseGraphCloud, type GraphCloud } from '../../core/graph-cloud/cloud';
import { applyView, viewOf, type AppliedView } from '../../core/graph-cloud/apply-view';
import { NO_FILTER, cloudVisibility, labelEntries, onlyType, typeEntries, type CloudFilter } from '../../core/graph-cloud/filters';
import { mostConnected, recordsInView, recordsInViewCount } from '../../core/graph-cloud/in-view';
import { NO_LAYOUT_STORE, layoutCloud } from '../../core/graph-cloud/layout-cache';
import {
  MAX_DEPTH, MIN_DEPTH, PULL_MEMBER_CAP, pullForwardLayout, pulledPositions, type CloudAlpha, type Neighbourhood, type PullForward,
} from '../../core/graph-cloud/neighbourhood';
import { CLICK_SLOP_PX, NO_PICK, NO_SELECTION, selectionStep, type Selection, type SelectionEvent } from '../../core/graph-cloud/selection';
import { prefersReducedMotion } from '../../core/prefers-reduced-motion';
import { isSearchKey } from '../../core/text-field';
import { LiveAnnouncement } from '../../core/live-announcement';
import { WebGl2UnavailableError, createCloudRenderer, type CloudRenderer } from '../../core/graph-cloud/renderer';
import { GRAPH_CLOUD_LAYOUT_RUNNER, GraphCloudLayouts } from '../../core/graph-cloud-layouts.service';
import { SpacesApi } from '../../core/spaces-api.service';
import { PluralText } from '../../core/plural-text.service';
import { WAIT_GIVE_UP_MS } from '../../core/wait-give-up';
import { loadFailureText } from '../../core/load-failure-text';
import { ErrorStateComponent } from '../../shared/error-state.component';
import { HelpToggleComponent } from '../../shared/help-toggle.component';
import { FocusHandoffDirective } from '../../shared/focus-handoff.directive';
import { VIEW_BAR, VIEW_BAR_TOKENS, ViewBarSearchComponent } from '../../shared/view-bar';
import { GraphLoadWatch } from './graph-load-watch';
import { readinessText, type ReadinessReason } from './graph-readiness';
import { chooseLabels } from './graph-labels';
import { GraphRecordPanelComponent, panelRecordOf, type PanelRecord, type SavedRecord } from './graph-record-panel.component';
import { CLOUD_SHOWN, type CloudShown } from './graph-record-relations.component';
import { GraphWholePanelComponent } from './graph-whole-panel.component';
import { GraphCloudSrListComponent } from './graph-cloud-sr-list.component';
import { GRAPH_CLOUD_STYLES, GRAPH_PHONE_MAX_WIDTH } from './graph-cloud.styles';

/** How long a pull forward, or back, takes, ms; reduced motion lands it at once. */
export const PULL_MS = 650;
/** Radians of orbit per CSS pixel dragged, the zoom per wheel delta unit, and the keyboard's steps (mockup C). */
const ORBIT_PER_PX = 0.006;
const ZOOM_PER_WHEEL = 0.0012;
const KEY_ORBIT = 0.06;
const KEY_ZOOM = 0.85;
/** The pointer button that pans (the secondary one), as Shift with the primary does. */
const PAN_BUTTON = 2;
/** Only the primary button picks and clears a pick; the secondary one pans, and two pointers down are a pinch. */
const PRIMARY_BUTTON = 0;
const PINCH_POINTERS = 2;
/** The answers that say the reader may not read the scope, or that it is gone: its stored layout goes. */
const FORBIDDEN = 403;
const NOT_FOUND = 404;
/** The depths offered, as buttons. */
const DEPTHS: readonly number[] = Array.from({ length: MAX_DEPTH - MIN_DEPTH + 1 }, (_, k) => MIN_DEPTH + k);
/** The width at or below which the record panel is a sheet and the bar folds; the styles' media block is this query too. */
const PHONE_QUERY = `(max-width: ${GRAPH_PHONE_MAX_WIDTH}px)`;
/** The depth a table's "view in graph" link opens its record at (row C4): the record, its neighbours and theirs. */
const FOCUS_DEPTH = 2;
/** The search runs this long after the last keystroke, as the mockup's does; Enter runs it at once. */
const SEARCH_WAIT_MS = 120;
/** No match: the search is empty, or nothing shown holds its text. */
const NO_MATCHES = new Int32Array(0);
/** The live region says the counts this long after the last change, so a burst of keystrokes is heard once (design G6). */
const COUNT_SETTLE_MS = 700;

const cloudUrl = (space: string): string => `/api/brain/spaces/${encodeURIComponent(space)}/graph-cloud`;

interface Press { x: number; y: number; lastX: number; lastY: number; pans: boolean; primary: boolean; far: number; }
/** Tabs made so far, so each tab's folded controls have their own id. */
let clouds = 0;
interface Pulling { from: number; to: number; start: number; }

/**
 * Whether two arrays hold the same values in the same order: two member lists, or two visible-edge masks. A filter change computes a fresh
 * mask, so comparing identity would lay a pull out again on every toggle that hides none of its edges (review-b 3).
 */
function sameValues(a: Int32Array | Uint8Array, b: Int32Array | Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
  return true;
}

@Component({
  selector: 'app-graph-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslocoPipe, ErrorStateComponent, HelpToggleComponent, GraphRecordPanelComponent, GraphWholePanelComponent, GraphCloudSrListComponent, FocusHandoffDirective,
    VIEW_BAR,
  ],
  // the Relations tab marks a related record the filters hide; the record panel between them carries nothing of it
  providers: [{ provide: CLOUD_SHOWN, useExisting: forwardRef(() => GraphCloudComponent) }],
  styles: [VIEW_BAR_TOKENS, GRAPH_CLOUD_STYLES],
  template: `
    <app-view-bar class="cloud-bar">
      <!-- search stays mounted while a space is set, so a reload keeps its text and its focus (vet g2 R3); it is never folded -->
      @if (space()) {
        <app-view-bar-search vbSearch [label]="'graph.cloud.search.label' | transloco" [value]="searchText()" [count]="matchCountText()"
          (valueChange)="setSearch($event)" (enter)="openFirstMatch()" (keydown)="onSearchKey($event)" />
      }
      <span vbTools class="cloud-tools-row">
        @if (hasRecords()) {
          <!-- on a phone the bar's controls fold behind this one button (Q-1080); a control added to the bar later goes inside .cloud-tools -->
          <button #toolsToggle type="button" class="btn btn-secondary btn-sm cloud-tools-toggle" [attr.title]="'graph.cloud.toolsHint' | transloco"
            [attr.aria-expanded]="toolsOpen()" [attr.aria-controls]="toolsId" (click)="toolsOpen.set(!toolsOpen())" (keydown)="onToolsKey($event)">{{ 'graph.cloud.tools' | transloco }}</button>
          <div class="cloud-tools" [id]="toolsId" [class.open]="toolsOpen()" (click)="onToolsClick($event)" (keydown)="onToolsKey($event)">
            <app-view-bar-menu [label]="'graph.cloud.filter.types' | transloco" [hint]="'graph.cloud.filter.typesHint' | transloco" [entries]="typeMenu()"
              [hidden]="filter().hiddenTypes" (hiddenChange)="setHiddenTypes($event)" />
            <app-view-bar-menu [label]="'graph.cloud.filter.labels' | transloco" [hint]="'graph.cloud.filter.labelsHint' | transloco" [entries]="labelMenu()"
              [hidden]="filter().hiddenLabels" (hiddenChange)="setHiddenLabels($event)" />
            @if (selected() >= 0) {
              <span class="cloud-depth-label">{{ 'graph.cloud.depthLabel' | transloco }}</span>
              <div class="cloud-depth" role="group" [attr.aria-label]="'graph.cloud.depth' | transloco">
                @for (d of depths; track d) {
                  <button type="button" [attr.aria-pressed]="depth() === d" [attr.aria-label]="'graph.cloud.depthButton' | transloco: { depth: d }" (click)="setDepth(d)">{{ d }}</button>
                }
              </div>
            }
            <app-view-bar-pill class="cloud-pull" [pressed]="pulled()" [label]="'graph.cloud.pull' | transloco" [hint]="'graph.cloud.pullTitle' | transloco" (press)="togglePull()" />
            @if (drawn() || filterSet()) {
              <app-view-bar-pill class="cloud-reset" [label]="'viewBar.resetView' | transloco" [hint]="'graph.cloud.resetViewHint' | transloco" (press)="resetView()" />
            }
            @if (drawn()) {
              <app-view-bar-pill class="cloud-fit" [label]="'viewBar.zoomToFit' | transloco" [hint]="'graph.cloud.zoomToFitHint' | transloco" (press)="zoomToFit()" />
            }
          </div>
        }
        @if (focusNote(); as note) { <span class="cloud-note" role="status">{{ note | transloco }}</span> }
        @if (pullCapped()) { <span class="cloud-note cloud-pull-capped" role="status">{{ 'graph.cloud.pullCapped' | transloco: { limit: pullLimit } }}</span> }
        <app-help-toggle label="graph.cloud.help.label">
          <p>{{ 'graph.cloud.help.whole' | transloco }}</p>
          <p>{{ 'graph.cloud.help.search' | transloco }}</p>
          <p>{{ 'graph.cloud.help.orbit' | transloco }}</p>
          <p>{{ 'graph.cloud.pullHint' | transloco }}</p>
        </app-help-toggle>
      </span>
    </app-view-bar>
    <div class="cloud-main" [class.record-open]="picked() !== null">
    <div class="cloud-stage" #stage [class.record-open]="picked() !== null">
      <!--
        The loading box, then the states, then the canvas, in this order (their z-index keeps the box and the states over the canvas): the box is made
        while Retry, which the same change removes, is still on the page, so it takes the focus Retry had; and when it goes, an error's Retry comes
        before the canvas in the document, so the focus handoff finds Retry first and the canvas only when there is no error (Q-209).
      -->
      @if (loading()) {
        <div class="loading-overlay" tabindex="-1" appFocusHandoff=".retry-btn, .cloud-canvas">
          <div class="loading-spinner"></div>
          @if (waiting()) {
            <div class="loading-waiting" role="status">
              <p class="loading-waiting-title">{{ 'graph.waiting.title' | transloco }}</p>
              @for (r of waitReasons(); track r.key) { <p class="loading-reason">{{ reasonText(r) }}</p> }
            </div>
          }
        </div>
      }
      @if (loadError() !== null && !loading()) {
        <div class="cloud-state">
          <app-error-state [message]="'graph.error.load' | transloco" [reason]="loadError() ?? ''" (retry)="load()" />
          @for (r of waitReasons(); track r.key) { <p class="loading-reason">{{ reasonText(r) }}</p> }
        </div>
      } @else if (noWebGl()) {
        <div class="cloud-state cloud-nowebgl" role="status">{{ 'graph.cloud.noWebGl' | transloco }}</div>
      } @else if (contextLost()) {
        <div class="cloud-state"><app-error-state [message]="'graph.cloud.contextLost' | transloco" (retry)="load()" /></div>
      } @else if (emptyCloud()) {
        <div class="cloud-state cloud-empty" role="status">{{ 'graph.cloud.empty' | transloco }}</div>
      }
      <canvas #canvas class="cloud-canvas" tabindex="0" role="application"
        [attr.aria-label]="'graph.cloud.canvasLabel' | transloco: { counts: shownText() ?? '' }"
        [style.visibility]="drawn() ? 'visible' : 'hidden'"></canvas>
      <div #labels class="cloud-labels" aria-hidden="true"></div>
      <!-- after the canvas in the document, so Tab reaches the cloud first (vet g1) -->
      @if (drawn()) {
        <button type="button" class="cloud-whole vb-pill vb-corner" [attr.title]="'graph.cloud.wholeHint' | transloco" (click)="onWholeClick()">{{ 'graph.cloud.whole' | transloco }}</button>
      }
      @if (shownText(); as shown) { <p class="cloud-counts">{{ shown }}</p> }
    </div>
    @if (picked(); as p) {
      @if (cloud; as c) {
        <app-graph-record-panel class="cloud-panel" [record]="p" [cloud]="c" [index]="selected()" [members]="inView()" [memberCount]="inViewCount()" [takeFocus]="panelTakesFocus()"
          (pick)="select($event)" (closed)="closePanel()" (saved)="onSaved($event)" />
      }
    } @else if (hasRecords()) {
      @if (cloud; as c) {
        <app-graph-whole-panel class="cloud-panel cloud-whole-panel" [cloud]="c" [matches]="matchesShown()" [mostConnected]="mostConnectedShown()"
          [types]="typeMenu()" [hiddenTypes]="filter().hiddenTypes" [search]="selection().search" [shownCount]="visibility()?.shownRecords ?? 0" (pick)="pickFromList($event)" (onlyType)="showOnlyType($event)" />
      }
    }
    </div>
    <!-- what the picture shows, for a screen reader: the same array as the record panel's Neighbourhood list (challenge F9) -->
    @if (cloud; as c) { <app-graph-cloud-sr-list [names]="c.names" [records]="inView()" /> }
    <!-- always in the DOM, so a change of its text is announced (G6) -->
    <p class="sr-only" role="status" aria-live="polite">{{ live.text() }}</p>
  `,
})
export class GraphCloudComponent implements AfterViewInit, OnDestroy, CloudShown {
  private readonly http = inject(HttpClient);
  private readonly zone = inject(NgZone);
  private readonly dom = inject(Renderer2);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly transloco = inject(TranslocoService);
  private readonly plural = inject(PluralText);
  private readonly layouts = inject(GraphCloudLayouts);
  private readonly runner = inject(GRAPH_CLOUD_LAYOUT_RUNNER);
  private readonly loadWatch = new GraphLoadWatch(inject(SpacesApi), this.transloco);

  private readonly stage = viewChild.required<ElementRef<HTMLDivElement>>('stage');
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly labelLayer = viewChild.required<ElementRef<HTMLDivElement>>('labels');

  protected readonly depths = DEPTHS;
  protected readonly loading = this.loadWatch.loading;
  protected readonly waiting = this.loadWatch.waiting;
  protected readonly waitReasons = this.loadWatch.reasons;
  protected readonly space = signal('');
  /**
   * The parsed cloud and how often it was edited since it was set (vet g2 P5): set where a cloud is parsed, cleared by `stopLoad`, and
   * bumped only by `editCloud`, so a save that retypes a record recomputes what reads the cloud (the visibility, the menus).
   */
  private readonly cloudState = signal<{ cloud: GraphCloud; rev: number } | null>(null);
  /** The names the Entity types and Edge labels menus hide; kept across a reload, cleared for another space (vet g2 R4). */
  protected readonly filter = signal<CloudFilter>(NO_FILTER);
  protected readonly filterSet = computed(() => this.filter().hiddenTypes.size > 0 || this.filter().hiddenLabels.size > 0);
  /** What the filter shows of the cloud, with the counts; null with no cloud. */
  protected readonly visibility = computed(() => { const s = this.cloudState(); return s ? cloudVisibility(s.cloud, this.filter()) : null; });
  /** The Relations tab's mark reads this (CLOUD_SHOWN). */
  readonly shownDots = computed(() => this.visibility()?.dot ?? null);
  protected readonly hasRecords = computed(() => (this.cloudState()?.cloud.ids.length ?? 0) > 0);
  protected readonly typeMenu = computed(() => { const s = this.cloudState(); return s ? typeEntries(s.cloud) : []; });
  protected readonly labelMenu = computed(() => { const s = this.cloudState(); return s ? labelEntries(s.cloud) : []; });
  /** The counts as shown of total ("4 of 6 records · 1 of 4 edges"), under the stage, with no WebGL too. */
  protected readonly shownText = computed(() => {
    const v = this.visibility();
    if (!v) return null;
    return `${this.plural.text('graph.cloud.shownRecords', v.totalRecords, { shown: v.shownRecords })} · ${this.plural.text('graph.cloud.shownEdges', v.totalEdges, { shown: v.shownEdges })}`;
  });
  /** The text in the search field, as typed; the selection's search follows it after the wait. */
  protected readonly searchText = signal('');
  /** The shown records the applied search matches, most connected first: the whole-space panel's Matches list. */
  protected readonly matchesShown = signal<Int32Array>(NO_MATCHES);
  protected readonly matchCountText = computed(() =>
    this.selection().search.trim() === '' ? null : this.plural.text('graph.cloud.search.count', this.matchesShown().length));
  /** The shown records, most connected first, up to the lists' cap: the whole-space panel's list with no search. */
  protected readonly mostConnectedShown = computed(() => {
    const s = this.cloudState(), v = this.visibility();
    return s && v ? mostConnected(s.cloud, v.dot) : NO_MATCHES;
  });
  /**
   * The records in view (`recordsInView`): the screen-reader list and the record panel's Neighbourhood list read this one array, so every
   * record named to a screen reader is a button in a side list (R28, R29, challenge F9).
   */
  protected readonly inView = signal<Int32Array>(NO_MATCHES);
  /** How many records `inView` stands for before its cap: the Neighbourhood heading's count (review-c 3). */
  protected readonly inViewCount = signal(0);
  /** The record panel is opened from a side list: its heading takes the focus (challenge F8). Set by the pick that opens it. */
  protected readonly panelTakesFocus = signal(false);
  /** The next pick comes from a side list. */
  private listPick = false;
  /** The polite region that says the counts, once the typing stops (G6); `announce` is its one caller. */
  protected readonly live = new LiveAnnouncement(COUNT_SETTLE_MS);
  /** The sentence the region was last asked to say: the same one again is not said twice in a row (challenge F10). */
  private lastSaid = '';
  protected readonly loadError = signal<string | null>(null);
  protected readonly noWebGl = signal(false);
  /** The browser took the WebGL context away after it was drawing; the space holds no record at all. */
  protected readonly contextLost = signal(false);
  protected readonly emptyCloud = signal(false);
  /** Said beside the counts: the focus record is not in the cloud, or its id is held by two member spaces of the view. */
  protected readonly focusNote = signal<'graph.cloud.focusMissing' | 'graph.cloud.focusAmbiguous' | null>(null);
  protected readonly drawn = signal(false);
  /** The pick and the search, as the selection reducer answers them; written only by `dispatch`. */
  protected readonly selection = signal<Selection>(NO_SELECTION);
  /** The picked record's index in the cloud, or `NO_PICK`. */
  protected readonly selected = computed(() => this.selection().picked);
  protected readonly depth = signal(MIN_DEPTH);
  protected readonly pulled = signal(false);
  /** Pull forward is on but the neighbourhood is past `PULL_MEMBER_CAP`: it is faded and flown to instead, and the bar says so. */
  protected readonly pullCapped = signal(false);
  protected readonly pullLimit = PULL_MEMBER_CAP;
  /** The picked record as the record panel's header shows it; null with no pick. */
  protected readonly picked = signal<PanelRecord | null>(null);
  /** On a phone the bar's controls are folded behind one button (Q-1080): open while this is set; elsewhere they always show. */
  protected readonly toolsOpen = signal(false);
  protected readonly toolsId = `graph-cloud-tools-${++clouds}`;
  /** Shown once a cloud with records is parsed (vet g1), so it is not always there. */
  private readonly toolsToggle = viewChild<ElementRef<HTMLButtonElement>>('toolsToggle');
  /** Mounted while a space is set, so not always there either (vet g2 R3). */
  private readonly search = viewChild(ViewBarSearchComponent);

  /** The view the cloud is seen from; the frame loop moves it. */
  private camera: OrbitCamera = DEFAULT_CAMERA;
  private base: Float32Array | null = null;
  private renderer: CloudRenderer | null = null;
  private hood: Neighbourhood | null = null;
  private alpha: CloudAlpha | null = null;
  /** The applied search's matches, most connected first, and the same as the labels take them. */
  private matches: Int32Array = NO_MATCHES;
  private matchList: number[] = [];
  /** The search waiting for the typing to stop (vet g2 R1): cancelled on destroy, reload, Whole cloud, Reset view and Escape. */
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private pull: PullForward | null = null;
  /** What `pull` was laid out for: a restyle with the same members over the same visible edges keeps it (vet g2 P2). */
  private pullFor: { members: Int32Array; edge: Uint8Array } | null = null;
  private pullT = 0;
  private pulling: Pulling | null = null;
  private flight: { f: Flight; start: number } | null = null;
  private hover = -1;
  private dirty = false;
  private moved = false;
  /** What the camera was last flown to frame, until the reader moves it by hand or the pick is cleared: a resize of the stage frames it again for the new size. */
  private fitted: { positions: Float32Array; members: ArrayLike<number> | null } | null = null;
  /** The pointers held down, by id: one orbits or pans, two pinch. `pinch` is the gap between the two last seen; `pinched` is set until all are lifted. */
  private readonly presses = new Map<number, Press>();
  private pinch = 0;
  private pinched = false;
  private pendingFocus: string | null = null;
  private viewReady = false;
  private destroyed = false;
  private raf = 0;
  private read: Subscription | null = null;
  private run: AbortController | null = null;
  private resizeWatch: ResizeObserver | null = null;
  private readonly labelSpans: HTMLSpanElement[] = [];
  private readonly unlisten: Array<() => void> = [];

  /** The parsed cloud; the record panel's Relations tab reads a picked record's relations from it. */
  protected get cloud(): GraphCloud | null { return this.cloudState()?.cloud ?? null; }

  @Input() set embeddedSpaceId(v: string | undefined) {
    if (!v || v === this.space()) return;
    this.space.set(v);
    // another space's types and labels are other names: its cloud starts unfiltered (vet g2 R4); a reload of the same space keeps the filter
    this.filter.set(NO_FILTER);
    if (this.viewReady) this.load();
  }

  /** The record a table's "view in graph" sent: picked once the cloud is drawn. */
  @Input() set focusEntityId(v: string | undefined) {
    if (!v) return;
    this.pendingFocus = v;
    this.focusNote.set(null);
    // with the cloud shown, drawn or not (no WebGL2: the record panel still opens, R32), the record is picked now; else when it is shown
    if (this.renderer || this.noWebGl()) this.applyFocus();
  }

  ngAfterViewInit(): void {
    this.viewReady = true;
    this.zone.runOutsideAngular(() => {
      this.listen();
      this.raf = requestAnimationFrame(this.frame);
    });
    this.load();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const off of this.unlisten) off();
    this.resizeWatch?.disconnect();
    // a search still waiting draws nothing once the tab is gone
    this.cancelSearch();
    this.stopLoad();
    this.loadWatch.end();
  }

  protected reasonText(reason: ReadinessReason): string {
    return readinessText(this.transloco, this.plural, reason);
  }

  /** Read the cloud of the space or view and lay it out; Retry calls it again. */
  load(): void {
    const space = this.space();
    if (!space || !this.viewReady) return;
    this.stopLoad();
    this.loadError.set(null);
    this.noWebGl.set(false);
    this.contextLost.set(false);
    this.emptyCloud.set(false);
    this.focusNote.set(null);
    this.loadWatch.begin(space);
    const run = this.layouts.begin(space);
    this.run = run;
    // the wait goes on past the read: it ends at the first frame drawn, or at whatever ends the load without one (`layOut`, `show`)
    this.read = this.http.get<unknown>(cloudUrl(space)).pipe(timeout(WAIT_GIVE_UP_MS)).subscribe({
      next: (body) => { void this.layOut(body, run); },
      error: (e: unknown) => { this.loadWatch.end(); this.readFailed(space, run, e); },
    });
  }

  protected setDepth(d: number): void {
    this.depth.set(d);
    if (this.selected() >= 0) this.render(this.viewNow());
  }

  protected togglePull(): void {
    this.pulled.set(!this.pulled());
    if (this.selected() >= 0) this.render(this.viewNow());
  }

  private readFailed(space: string, run: AbortController, e: unknown): void {
    if (e instanceof TimeoutError) { this.layouts.end(run); this.loadError.set(this.loadWatch.gaveUpMessage()); return; }
    const status = (e as { status?: number } | null)?.status;
    // the scope is no longer readable: its running layout is aborted, then its stored layout deleted
    if (status === FORBIDDEN || status === NOT_FOUND) this.layouts.lost(space);
    else this.layouts.end(run);
    this.loadError.set(loadFailureText(this.transloco, e));
  }

  private async layOut(body: unknown, run: AbortController): Promise<void> {
    let cloud: GraphCloud;
    try { cloud = parseGraphCloud(body); } catch (e) {
      this.layouts.end(run);
      this.loadWatch.end();
      this.loadError.set(e instanceof Error ? e.message : String(e));
      return;
    }
    // a filter whose names this cloud lacks is kept, and marks no menu (design 4.4)
    this.cloudState.set({ cloud, rev: 0 });
    // the search a reload kept counts its matches, and the lists name records, while the layout runs and with no WebGL2 (review-b 2)
    this.render(this.viewNow(), true);
    if (cloud.ids.length === 0) {
      this.layouts.end(run);
      this.loadWatch.end();
      this.emptyCloud.set(true);
      return;
    }
    // a store that cannot be opened keeps nothing: the cloud is laid out and drawn all the same, and laid out again on the next visit
    const store = await this.layouts.store().catch(() => NO_LAYOUT_STORE);
    try {
      const laid = await layoutCloud(cloud, { store, run: this.runner, signal: run.signal, onPositions: (p) => { if (run === this.run) this.show(p, false); } });
      if (run === this.run) this.show(laid.positions, true);
    } catch (e) {
      if (!run.signal.aborted && run === this.run) this.loadError.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.layouts.end(run);
      if (run === this.run) this.loadWatch.end();
    }
  }

  /** Draw `positions` (a streamed step, or the layout's answer when `final`). */
  private show(positions: Float32Array, final: boolean): void {
    const cloud = this.cloud;
    if (!cloud || this.destroyed) return;
    this.base = positions;
    if (!this.renderer) {
      if (this.contextLost()) return;
      // without WebGL2 nothing is drawn, but the lists, the counts, search, the filters and the record panel work from the cloud (R32)
      if (this.noWebGl()) { if (final) this.applyFocus(); return; }
      try {
        this.renderer = createCloudRenderer(this.canvas().nativeElement, cloud, positions, () => this.lostContext());
      } catch (e) {
        if (!(e instanceof WebGl2UnavailableError)) throw e;
        this.noWebGl.set(true);
        this.loadWatch.end();
        this.render(this.viewNow(), true);
        if (final) this.applyFocus();
        return;
      }
      // the filter and the search a reload kept are drawn from the first picture on
      this.render(this.viewNow(), true);
      this.resize();
      this.drawn.set(true);
      this.loadWatch.end();
    } else {
      this.renderer.setPositions(this.pull ? pulledPositions(positions, this.pull, this.pullT) : positions);
    }
    if (!this.moved && this.selected() < 0) this.camera = fitCamera(DEFAULT_CAMERA, positions, null, ...this.size());
    if (final) this.applyFocus();
    this.dirty = true;
  }

  /** Pick the focus record a table sent; it needs the cloud only, not the renderer, so it opens without WebGL2 too (R32). */
  private applyFocus(): void {
    const id = this.pendingFocus, cloud = this.cloud;
    if (!id || !cloud) return;
    this.pendingFocus = null;
    // an id held by two member spaces of a view cannot be told apart from the id alone: neither is picked, and the tab says so
    const held = cloud.ids.flatMap((recordId, k) => (recordId === id ? [k] : []));
    if (held.length === 1) {
      this.depth.set(FOCUS_DEPTH);
      this.select(held[0]);
    }
    else this.focusNote.set(held.length === 0 ? 'graph.cloud.focusMissing' : 'graph.cloud.focusAmbiguous');
  }

  /** The browser took the WebGL context: what was drawn is gone, and the tab says so with Retry. */
  private lostContext(): void {
    this.renderer?.destroy();
    this.renderer = null;
    // the pick and its panel went with the picture: Escape and the panel's close would focus a hidden canvas
    this.dispatch({ kind: 'reload' });
    // and with the pick the note that Pull forward was capped for it
    this.pullCapped.set(false);
    this.contextLost.set(true);
    this.drawn.set(false);
  }

  /**
   * The one place the selection is written: the reducer's answer to `event`, and, when the pick or the search moved (challenge F2), the
   * panel's record and the picture for it. `view` is the picture a filter change already computed (`applyView`), used when its pick is the
   * reducer's. Answers whether anything changed.
   */
  private dispatch(event: SelectionEvent, view: AppliedView | null = null): boolean {
    const before = this.selection(), next = selectionStep(before, event);
    const fromList = this.listPick;
    this.listPick = false;
    if (next === before) return false;
    this.selection.set(next);
    if (next.picked !== before.picked) {
      // a record picked answers the note that the focus record could not be
      if (next.picked !== NO_PICK) this.focusNote.set(null);
      this.panelTakesFocus.set(fromList && next.picked !== NO_PICK);
      this.picked.set(this.cloud && next.picked !== NO_PICK ? panelRecordOf(this.cloud, next.picked) : null);
    }
    if (next.picked !== before.picked || next.search !== before.search) this.render(view && view.picked === next.picked ? view : this.viewNow());
    return true;
  }

  /**
   * The picture of the current filter, search, pick and depth, without the filter's `hide`: what a search, a pick, a depth, Pull forward and
   * a save run (`viewOf`), so none of them closes an open record a filter hides (challenge F3, vet g3 S1). Null with no cloud.
   */
  private viewNow(): AppliedView | null {
    const cloud = this.cloud, visibility = this.visibility();
    if (!cloud || !visibility) return null;
    const s = this.selection();
    return viewOf(cloud, visibility, s.search, s.picked, this.depth());
  }

  /**
   * A filter changed: `applyView` is the one pipeline for it (G1), and its pick is cleared through the reducer's `hide` when the filter hides
   * it. The focus goes to the canvas only when it was in the record panel the hide closed, never out of the menu the change came from (vet g1).
   */
  private setFilter(next: CloudFilter): void {
    this.filter.set(next);
    const cloud = this.cloud;
    if (!cloud) return;
    const s = this.selection();
    const view = applyView(cloud, next, s.search, s.picked, this.depth());
    const panel = this.host.nativeElement.querySelector('app-graph-record-panel');
    const inPanel = !!panel && panel.contains(document.activeElement);
    if (!this.dispatch({ kind: 'hide', dot: view.visibility.dot }, view)) this.render(view);
    else if (inPanel) this.focusHome();
  }

  protected setHiddenTypes(hiddenTypes: ReadonlySet<string>): void {
    this.setFilter({ hiddenTypes, hiddenLabels: this.filter().hiddenLabels });
  }

  protected setHiddenLabels(hiddenLabels: ReadonlySet<string>): void {
    this.setFilter({ hiddenTypes: this.filter().hiddenTypes, hiddenLabels });
  }

  /**
   * The search field's text: blank runs at once (an Escape that emptied it), other text `SEARCH_WAIT_MS` after the last keystroke, so a burst
   * of typing runs one pass (vet g2 R1).
   */
  protected setSearch(text: string): void {
    this.searchText.set(text);
    this.cancelSearch();
    if (text.trim() === '') { this.dispatch({ kind: 'search', text }); return; }
    this.searchTimer = setTimeout(() => { this.searchTimer = undefined; this.dispatch({ kind: 'search', text }); }, SEARCH_WAIT_MS);
  }

  private cancelSearch(): void {
    clearTimeout(this.searchTimer);
    this.searchTimer = undefined;
  }

  /** Enter in search: the field's latest text runs at once, without the wait, and its most connected match opens (R6). */
  protected openFirstMatch(): void {
    const text = this.search()?.text() ?? this.searchText();
    this.cancelSearch();
    this.searchText.set(text);
    this.dispatch({ kind: 'search', text });
    if (this.matches.length > 0) this.select(this.matches[0]);
  }

  /** Escape in an empty search field is left to the page by the field: here it goes back to the canvas, where the keys work (vet g1). */
  protected onSearchKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    this.cancelSearch();
    this.focusHome();
  }

  /**
   * Where the focus goes when what held it is gone or left (the panel's close, Escape, a filter closing the panel): the canvas, where the keys
   * work, while it is drawn; without a picture (no WebGL2, R32) the canvas is hidden and takes no focus, so the whole-space panel's title takes
   * it once that panel is rendered (review-c 2).
   */
  private focusHome(): void {
    if (this.drawn()) { this.canvas().nativeElement.focus(); return; }
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>('.whole-title')?.focus(), { injector: this.injector });
  }

  /** Back to the whole cloud: the pick and the search cleared (and Pull forward undone with them), the camera flown to frame everything. */
  protected whole(): void {
    this.cancelSearch();
    this.searchText.set('');
    this.dispatch({ kind: 'whole' });
    // from the default view, as the first fit was made, for the canvas as it is now: not from wherever the reader has turned the camera since
    if (this.base) this.flyToFit(this.base, null, DEFAULT_CAMERA);
  }

  /** Whole cloud pressed in the stage corner: as `whole`, and a fold left open over the stage is closed, its button taking the focus. */
  protected onWholeClick(): void {
    this.whole();
    if (!this.toolsOpen()) return;
    this.toolsOpen.set(false);
    this.toolsToggle()?.nativeElement.focus();
  }

  /** Reset view (r2): every type and label shown again through the filter's pipeline, then Whole cloud: the search and the pick cleared, the cloud framed. */
  protected resetView(): void {
    this.cancelSearch();
    this.setFilter(NO_FILTER);
    this.whole();
  }

  /** Zoom to fit, and the "0" key: frame the picked neighbourhood, else the matches, else the whole cloud. */
  protected zoomToFit(): void {
    if (!this.base) return;
    this.flyToFit(this.base, this.hood?.members ?? (this.matches.length > 0 ? this.matches : null));
  }

  /** A record picked: a click or Enter on a dot, an entry of the record panel's Relations tab or Neighbourhood list, the focus record a table sent. */
  protected select(i: number): void {
    this.dispatch({ kind: 'pick', index: i });
  }

  /** A record picked from the whole-space panel: the row that held the focus goes with the panel, so the record panel's heading takes it (F8). */
  protected pickFromList(i: number): void {
    this.listPick = true;
    this.select(i);
  }

  /** "Only" in the whole-space panel: that type alone shown, through the filter's pipeline like a menu choice. */
  protected showOnlyType(type: string): void {
    const cloud = this.cloud;
    if (cloud) this.setFilter(onlyType(cloud, type, this.filter()));
  }

  /**
   * Tell the polite region what is shown: the match count while a search is set, else the counts shown of total. A sentence the region was
   * last asked to say is not said again (F10), so a keystroke that leaves the same count does not empty and refill it.
   */
  private announce(): void {
    const sentence = (this.selection().search.trim() === '' ? this.shownText() : this.matchCountText()) ?? '';
    if (sentence === '' || sentence === this.lastSaid) return;
    this.lastSaid = sentence;
    this.live.say(sentence);
  }

  /** The panel's close removes the button that holds the focus: the focus goes to the canvas, where Escape, the arrows and Enter work, not to the page. */
  protected closePanel(): void {
    this.dispatch({ kind: 'close' });
    this.focusHome();
  }

  /**
   * A control picked in the open fold closes it, as a menu closes on its choice, and the focus goes to the fold's button: the control that
   * held it is hidden with the fold, and the focus would fall to the page. A click on the fold's own ground does not close it; with the bar
   * not folded (the button is not shown) there is nothing to close and the control keeps its focus.
   */
  protected onToolsClick(e: MouseEvent): void {
    if (!this.toolsOpen() || !(e.target instanceof Element && e.target.closest('button'))) return;
    // All, None and a checkbox inside a menu are the menu's choices, not the fold's: the fold stays open with the menu (design section 2)
    if (e.target.closest('app-view-bar-menu')) return;
    this.toolsOpen.set(false);
    this.toolsToggle()?.nativeElement.focus();
  }

  /**
   * Escape from the open fold, or its button, closes it and puts the focus on its button; the key is the fold's (default prevented), so it
   * does not also clear the pick. An Escape a control inside already took (an open menu's) is that control's, and the fold stays open.
   */
  protected onToolsKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || !this.toolsOpen() || e.defaultPrevented) return;
    e.preventDefault();
    this.toolsOpen.set(false);
    this.toolsToggle()?.nativeElement.focus();
  }

  /** Escape anywhere in the tab but a text field or an open editor or dialog clears the pick; the panel it may have come from is gone, so the focus goes to the canvas. */
  private onEscape(e: KeyboardEvent): void {
    // a control inside the tab that took Escape for itself (a dialog's close) has said so; its Escape is not the pick's
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    // the key is the tab's when it went to something inside it, or to the page body (where the focus falls after a click on plain text) while the tab is shown
    const target = e.target instanceof Element ? e.target : null, host = this.host.nativeElement;
    const shown = host.isConnected && !host.closest('[hidden]');
    if (!shown || !(target === document.body || (target && host.contains(target)))) return;
    // an open editor (the entity popup) or any modal dialog owns Escape, whichever element holds the focus: with the focus fallen to the body
    // (a click on plain text in the popup) the key reaches this listener, and clearing the pick would destroy the panel and the popup's unsaved edit
    if (host.querySelector('app-entry-popup') || document.querySelector('[aria-modal="true"]')) return;
    if (!this.dispatch({ kind: 'escape', target })) return;
    e.preventDefault();
    this.focusHome();
  }

  /**
   * The record panel saved an edit of the picked record: the cloud's name and type for it (so its label, its panel header and the menus) are
   * the saved ones. A save restyles only (vet g2 P2): no `hide`, so a record a filter hides stays open (vet g3 S1), and no flight or relayout.
   */
  protected onSaved(saved: SavedRecord): void {
    const cloud = this.cloud, i = this.selected();
    if (!cloud || i < 0 || cloud.ids[i] !== saved.id) return;
    editRecord(cloud, i, saved.name, saved.type);
    this.editCloud();
    this.picked.set(panelRecordOf(cloud, i));
    this.render(this.viewNow(), true);
  }

  /** The cloud was edited in place: what reads it (the visibility, the menus) is computed again. */
  private editCloud(): void {
    this.cloudState.update((s) => (s ? { cloud: s.cloud, rev: s.rev + 1 } : s));
  }

  /**
   * Draw `view`: the alphas, the emphasis and the labels' matches; unless `restyleOnly`, the fade's flight and the pull: to the pick's
   * neighbourhood, else to the matches (R3), else nothing to frame again. With no renderer the picture's state is still kept for the labels
   * and the lists.
   */
  private render(view: AppliedView | null, restyleOnly = false): void {
    this.hood = view?.hood ?? null;
    this.alpha = view?.alpha ?? null;
    this.matches = view?.matches ?? NO_MATCHES;
    this.matchList = Array.from(this.matches);
    this.matchesShown.set(this.matches);
    const cloud = this.cloud, base = this.base, r = this.renderer;
    this.inView.set(view && cloud ? recordsInView(cloud, view) : NO_MATCHES);
    this.inViewCount.set(view && cloud ? recordsInViewCount(cloud, view) : 0);
    this.announce();
    if (!view || !cloud || !base || !r) return;
    r.setAlpha(view.alpha.dots, view.alpha.edges);
    r.setEmphasis(view.picked, this.hover);
    this.dirty = true;
    if (restyleOnly) return;
    const hood = view.hood;
    // the force layout of a pull runs on this thread: a neighbourhood past the cap is faded and flown to instead, and the bar says so
    const tooMany = !!hood && this.pulled() && hood.members.length > PULL_MEMBER_CAP;
    this.pullCapped.set(tooMany);
    if (hood && this.pulled() && !tooMany) {
      // the same members over the same visible edges, pulled or being pulled: the layout and the camera stay (vet g2 P2)
      const pulling = this.pulling ? this.pulling.to === 1 : this.pullT === 1;
      const same = !!this.pull && pulling && !!this.pullFor && sameValues(this.pullFor.edge, view.visibility.edge) && sameValues(this.pullFor.members, hood.members);
      if (same) return;
      this.pull = pullForwardLayout(cloud, base, hood, view.visibility.edge);
      this.pullFor = { members: hood.members, edge: view.visibility.edge };
      this.startPull(1);
      this.flyToFit(this.pull.local, null);
      return;
    }
    this.pullFor = null;
    if (this.pull) this.startPull(0);
    if (hood) this.flyToFit(base, hood.members);
    else if (view.matches.length > 0) this.flyToFit(base, view.matches);
    // a cleared pick leaves the camera where it is: nothing for a resize to frame again
    else this.fitted = null;
  }

  /** Fly to the camera that frames `members` of `positions` (all when null), turned as `from` is turned. */
  private flyToFit(positions: Float32Array, members: ArrayLike<number> | null, from: OrbitCamera = this.camera): void {
    const to = fitCamera(from, positions, members, ...this.size());
    this.flight = { f: flyTo(this.camera, to, prefersReducedMotion()), start: -1 };
    this.fitted = { positions, members };
  }

  /** The reader moved the camera: a streamed layout step does not fit it back, and a resize does not frame it again. */
  private byHand(): void {
    this.moved = true;
    this.fitted = null;
  }

  private startPull(to: number): void {
    this.pulling = { from: this.pullT, to, start: -1 };
  }

  private readonly frame = (now: number): void => {
    this.raf = 0;
    if (this.destroyed) return;
    try { this.step(now); } catch (e) { this.frameFailed(e); }
    this.raf = requestAnimationFrame(this.frame);
  };

  /** A step threw (a GPU call, a label): the canvas would freeze on its last picture without a word, so the tab says it with Retry and draws no more. */
  private frameFailed(e: unknown): void {
    try { this.renderer?.destroy(); } catch { /* the renderer is dropped whatever it says */ }
    this.renderer = null;
    this.flight = null;
    this.pulling = null;
    this.zone.run(() => {
      this.drawn.set(false);
      this.loadError.set(e instanceof Error ? e.message : String(e));
    });
  }

  private step(now: number): void {
    if (this.flight) {
      if (this.flight.start < 0) this.flight.start = now;
      const t = now - this.flight.start;
      this.camera = this.flight.f.at(t);
      if (this.flight.f.done(t)) this.flight = null;
      this.dirty = true;
    }
    if (this.pulling) this.stepPull(now);
    const r = this.renderer;
    if (!this.dirty || !r) return;
    this.dirty = false;
    r.draw(this.camera);
    this.drawLabels(r);
  }

  private stepPull(now: number): void {
    const p = this.pulling, base = this.base, r = this.renderer;
    if (!p || !base || !r) return;
    if (p.start < 0) p.start = now;
    const span = prefersReducedMotion() ? 0 : PULL_MS;
    const k = span > 0 ? Math.min(1, (now - p.start) / span) : 1;
    this.pullT = p.from + (p.to - p.from) * ease(k);
    if (k >= 1) { this.pullT = p.to; this.pulling = null; }
    if (this.pull && this.pullT > 0) r.setPositions(pulledPositions(base, this.pull, this.pullT));
    else { r.setPositions(base); if (!this.pulling) this.pull = null; }
    this.dirty = true;
  }

  private drawLabels(r: CloudRenderer): void {
    const cloud = this.cloud, alpha = this.alpha;
    if (!cloud || !alpha) return;
    const [width, height] = this.size();
    const placed = chooseLabels({
      projected: r.project(this.camera), alpha: alpha.dots, names: cloud.names, degree: cloud.degree, width, height,
      hover: this.hover, picked: this.selected(), matches: this.matchList, members: this.hood?.members ?? null,
    });
    const layer = this.labelLayer().nativeElement;
    while (this.labelSpans.length < placed.length) {
      const span = this.dom.createElement('span') as HTMLSpanElement;
      this.dom.appendChild(layer, span);
      this.labelSpans.push(span);
    }
    this.labelSpans.forEach((span, k) => {
      const l = placed[k];
      if (!l) { this.dom.setStyle(span, 'display', 'none'); return; }
      if (span.textContent !== l.text) this.dom.setProperty(span, 'textContent', l.text);
      this.dom.setAttribute(span, 'class', l.kind);
      this.dom.setStyle(span, 'transform', `translate(${l.x.toFixed(1)}px, ${l.y.toFixed(1)}px)`);
      this.dom.setStyle(span, 'display', '');
    });
  }

  private size(): [number, number] {
    const el = this.stage().nativeElement;
    return [Math.max(1, el.clientWidth), Math.max(1, el.clientHeight)];
  }

  private resize(): void {
    const [w, h] = this.size();
    this.renderer?.resize(w, h, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
    // the stage changes size when a record opens or closes (a phone's sheet takes the stage's lower part): what the camera framed is framed again for the size now
    if (this.fitted && this.renderer) this.flyToFit(this.fitted.positions, this.fitted.members);
    this.dirty = true;
  }

  private stopLoad(): void {
    this.read?.unsubscribe();
    this.read = null;
    if (this.run) { this.run.abort(); this.layouts.end(this.run); this.run = null; }
    this.renderer?.destroy();
    this.renderer = null;
    this.cloudState.set(null);
    this.base = null; this.hood = null; this.alpha = null; this.pull = null; this.pullFor = null; this.pullT = 0;
    this.matches = NO_MATCHES; this.matchList = [];
    this.matchesShown.set(NO_MATCHES);
    this.inView.set(NO_MATCHES);
    this.inViewCount.set(0);
    // the next cloud's counts are said even when they read as the last ones did (review-c 7); teardown comes through here too
    this.lastSaid = '';
    this.pulling = null; this.flight = null; this.fitted = null; this.hover = -1; this.moved = false;
    this.presses.clear(); this.pinch = 0; this.pinched = false;
    this.drawn.set(false);
    this.dispatch({ kind: 'reload' });
    // a search still waiting is not run on the cloud going away: its text is the selection's at once, and the next cloud is drawn with it
    if (this.searchTimer !== undefined) {
      this.cancelSearch();
      this.dispatch({ kind: 'search', text: this.searchText() });
    }
    this.pullCapped.set(false);
    for (const span of this.labelSpans) this.dom.setStyle(span, 'display', 'none');
  }

  /** The pointer, wheel and keyboard on the canvas, Escape on the document, and the stage's size; added outside NgZone. */
  private listen(): void {
    const canvas = this.canvas().nativeElement;
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions): void => {
      canvas.addEventListener(type, fn as EventListener, options);
      this.unlisten.push(() => canvas.removeEventListener(type, fn as EventListener, options));
    };
    on('contextmenu', (e) => e.preventDefault());
    on('pointerdown', (e) => this.onDown(e));
    on('pointermove', (e) => this.onMove(e));
    on('pointerup', (e) => this.onUp(e));
    on('pointercancel', (e) => this.lift(e));
    // the browser took the capture away (the tab hidden under a finger): the pointerup goes elsewhere, and a press left in the map would make the next finger a pinch
    on('lostpointercapture', (e) => this.lift(e));
    on('pointerleave', () => this.setHover(-1));
    on('wheel', (e) => { e.preventDefault(); this.flight = null; this.byHand(); this.camera = zoom(this.camera, Math.exp(e.deltaY * ZOOM_PER_WHEEL)); this.dirty = true; }, { passive: false });
    on('keydown', (e) => this.onKey(e));
    // Escape is heard on the document, so it clears the pick with the focus in the record panel, on the canvas, or fallen to the page body
    const escape = (e: KeyboardEvent): void => this.onEscape(e);
    document.addEventListener('keydown', escape);
    this.unlisten.push(() => document.removeEventListener('keydown', escape));
    if (typeof ResizeObserver === 'function') {
      this.resizeWatch = new ResizeObserver(() => this.resize());
      this.resizeWatch.observe(this.stage().nativeElement);
    }
    // the fold is a phone's: widened past it the fold's button is gone, and a fold left open would swallow a later Escape that is the pick's
    const phone = typeof matchMedia === 'function' ? matchMedia(PHONE_QUERY) : null;
    if (phone) {
      const widened = (e: { matches: boolean }): void => { if (!e.matches) this.zone.run(() => this.toolsOpen.set(false)); };
      phone.addEventListener?.('change', widened);
      this.unlisten.push(() => phone.removeEventListener?.('change', widened));
    }
  }

  private local(e: MouseEvent): [number, number] {
    const box = this.canvas().nativeElement.getBoundingClientRect();
    return [e.clientX - box.left, e.clientY - box.top];
  }

  /** The pointer's id; an event without one (a mouse in a test) is pointer 0. */
  private pointerOf(e: PointerEvent): number {
    return (e as { pointerId?: number }).pointerId ?? 0;
  }

  /** The gap between the two pointers held down. */
  private spread(): number {
    const [a, b] = [...this.presses.values()];
    return Math.hypot(a.lastX - b.lastX, a.lastY - b.lastY);
  }

  /** A pointer is up or cancelled; the last one lifted ends a pinch. */
  private lift(e: PointerEvent): void {
    this.presses.delete(this.pointerOf(e));
    this.pinch = 0;
    if (this.presses.size === 0) this.pinched = false;
  }

  private setHover(i: number): void {
    if (i === this.hover) return;
    this.hover = i;
    this.renderer?.setEmphasis(this.selected(), i);
    this.dirty = true;
  }

  private onDown(e: PointerEvent): void {
    const [x, y] = this.local(e);
    const id = this.pointerOf(e);
    this.presses.set(id, { x, y, lastX: x, lastY: y, pans: e.button === PAN_BUTTON || e.shiftKey, primary: e.button === PRIMARY_BUTTON, far: 0 });
    if (this.presses.size === PINCH_POINTERS) { this.pinched = true; this.pinch = this.spread(); }
    this.canvas().nativeElement.setPointerCapture?.(id);
  }

  private onMove(e: PointerEvent): void {
    const [x, y] = this.local(e);
    const p = this.presses.get(this.pointerOf(e));
    if (!p) {
      this.setHover(this.renderer ? this.renderer.pick(this.camera, x, y) : -1);
      return;
    }
    const dx = x - p.lastX, dy = y - p.lastY;
    p.lastX = x; p.lastY = y;
    if (this.presses.size === PINCH_POINTERS) {
      const gap = this.spread();
      this.flight = null;
      this.byHand();
      if (this.pinch > 0 && gap > 0) this.camera = zoom(this.camera, this.pinch / gap);
      this.pinch = gap;
      this.dirty = true;
      return;
    }
    // how far the pointer went from the press, at the farthest: a drag that comes back near its start is still a drag
    p.far = Math.max(p.far, Math.hypot(x - p.x, y - p.y));
    if (p.far < CLICK_SLOP_PX) return;
    this.flight = null;
    this.byHand();
    this.camera = p.pans ? pan(this.camera, dx, dy, this.size()[1]) : orbit(this.camera, -dx * ORBIT_PER_PX, -dy * ORBIT_PER_PX);
    this.dirty = true;
  }

  private onUp(e: PointerEvent): void {
    const p = this.presses.get(this.pointerOf(e));
    const pinching = this.pinched;
    this.lift(e);
    // the lifting of a pinch, and a press of any button but the primary one, is no click: it neither picks nor clears a pick; a chorded press
    // (right down, left down, both up) ends with a primary pointerup on a press that began with the right button, and is no click either
    if (!p || pinching || !p.primary || e.button !== PRIMARY_BUTTON) return;
    if (!this.renderer) return;
    const [x, y] = this.local(e);
    const travel = Math.max(p.far, Math.hypot(x - p.x, y - p.y));
    // the reducer tells a click from a drag and a pick from a clear; a drag does not ask which dot it ended on
    const hit = travel < CLICK_SLOP_PX ? this.renderer.pick(this.camera, x, y) : NO_PICK;
    this.dispatch({ kind: 'click', hit, travel });
  }

  private onKey(e: KeyboardEvent): void {
    // "/" goes to search, as on GitHub; isSearchKey leaves a "/" typed into a text field to the field (G5)
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (isSearchKey({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, target })) {
      e.preventDefault();
      this.search()?.focus();
      return;
    }
    // a key that moves the camera marks it moved, so a streamed layout step does not fit it back (as a drag or the wheel do)
    const move = (to: (c: OrbitCamera) => OrbitCamera) => (): void => { this.byHand(); this.camera = to(this.camera); };
    const keys: Record<string, () => void> = {
      ArrowLeft: move((c) => orbit(c, -KEY_ORBIT, 0)),
      ArrowRight: move((c) => orbit(c, KEY_ORBIT, 0)),
      ArrowUp: move((c) => orbit(c, 0, -KEY_ORBIT)),
      ArrowDown: move((c) => orbit(c, 0, KEY_ORBIT)),
      '+': move((c) => zoom(c, KEY_ZOOM)),
      '=': move((c) => zoom(c, KEY_ZOOM)),
      '-': move((c) => zoom(c, 1 / KEY_ZOOM)),
      '0': () => this.zoomToFit(),
      Enter: () => { if (this.hover >= 0) this.select(this.hover); },
    };
    const act = keys[e.key];
    if (!act) return;
    e.preventDefault();
    // 0 flies to the fit and replaces the flight under way by its own; every other key moves the camera by hand, which ends a flight
    this.flight = e.key === '0' ? this.flight : null;
    act();
    this.dirty = true;
  }
}
