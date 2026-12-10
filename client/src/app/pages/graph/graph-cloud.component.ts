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
 * Kinds, lines and walks (bundle-443): the read asks for every kind (`kinds=all`, `cloudRead`); a kind pill per kind present hides a kind with
 * its lines; a click on a line where no dot is picks the line (`CloudLines`, over the projection the last frame kept) and opens the edge panel
 * in the record panel's slot; Direction draws each line from start to end and lets Outbound and Inbound walk a pick one way (`CloudWalk`); Labels
 * names every drawn dot and the lines in focus; a cut answer says so under the counts with Load all (`LoadAll`, its own wait).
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
 *   in the cloud; the panel's close and an Escape that clears the pick put the focus on the canvas (with no picture, on the panel's title); Whole cloud fits from the default view for
 *   the canvas as it is.
 * - A pick framed under the sheet: on a phone a record open makes the stage the sheet's 42 % row, and the stage's resize frames the camera again for
 *   the size it has now (unless the reader has moved it by hand); a press whose pointerup never comes ends on the lost capture.
 * - The keyboard dropped to the page: a control pressed in the open fold hands the focus to the fold's button; Retry's focus is handed on by
 *   `appFocusHandoff` (Q-209) to the error's Retry, the canvas, or with no picture the whole-space panel's title; a fold left open is closed when the width widens past the phone's.
 * - A frame drawn after the tab is gone: destroy cancels the pending frame, and a frame that still fires returns before it draws or asks again.
 * - A layout kept for a scope the reader lost: a refused read (403, 404) asks `GraphCloudLayouts.forget`, which aborts this scope's running
 *   layout and then deletes its stored one; sign-out clears them all (`AuthService.logout`).
 */
import {
  AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, Injector, Input, NgZone, OnDestroy, Renderer2, afterNextRender, computed, forwardRef, inject,
  signal, viewChild,
} from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Subscription, TimeoutError, of, timeout } from 'rxjs';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { DEFAULT_CAMERA, type OrbitCamera } from '../../core/graph-cloud/camera';
import { editRecord, parseGraphCloud, type GraphCloud } from '../../core/graph-cloud/cloud';
import { applyView, viewOf, type AppliedView } from '../../core/graph-cloud/apply-view';
import { NO_FILTER, cloudVisibility, kindEntries, onlyType, typeEntries, type CloudFilter } from '../../core/graph-cloud/filters';
import { mostConnected, recordsInView, recordsInViewCount } from '../../core/graph-cloud/in-view';
import { isSearching } from '../../core/graph-cloud/search';
import { NO_LAYOUT_STORE, layoutCloud } from '../../core/graph-cloud/layout-cache';
import {
  MAX_DEPTH, MIN_DEPTH, PULL_MEMBER_CAP, directedEdgeAlphas, focusedLines, pullForwardLayout, pulledPositions, sameEdgesAmong, type CloudAlpha, type Neighbourhood, type PullForward,
} from '../../core/graph-cloud/neighbourhood';
import { ENTITY_KIND } from '../../core/graph-cloud/record-kinds';
import { NO_EDGE, NO_PICK, NO_SELECTION, selectionStep, type Selection, type SelectionEvent } from '../../core/graph-cloud/selection';
import { LiveAnnouncement } from '../../core/live-announcement';
import { WebGl2UnavailableError, createCloudRenderer, type CloudRenderer } from '../../core/graph-cloud/renderer';
import { GRAPH_CLOUD_LAYOUT_RUNNER, GraphCloudLayouts } from '../../core/graph-cloud-layouts.service';
import { SpacesApi } from '../../core/spaces-api.service';
import { PluralText } from '../../core/plural-text.service';
import { WAIT_GIVE_UP_MS } from '../../core/wait-give-up';
import { loadFailureText } from '../../core/load-failure-text';
import { ErrorStateComponent } from '../../shared/error-state.component';
import { HelpModeService } from '../../core/help-mode.service';
import { FocusHandoffDirective } from '../../shared/focus-handoff.directive';
import { VIEW_BAR, VIEW_BAR_TOKENS, ViewBarSearchComponent } from '../../shared/view-bar';
import { CloudInput, type CloudInputHost } from './graph-cloud-input';
import { CloudLines } from './graph-cloud-lines';
import { LoadAll, cloudRead } from './graph-cloud-read';
import { CloudWalk } from './graph-cloud-walk';
import { GraphCutNoticeComponent } from './graph-cut-notice.component';
import { GraphEdgePanelComponent } from './graph-edge-panel.component';
import { labelMenu as labelMenuOf } from './graph-cloud-label-menu';
import { GraphKindPillsComponent } from './graph-kind-pills.component';
import { GraphWalkGroupComponent } from './graph-walk-group.component';
import { CloudMotion, sameMembers } from './graph-cloud-motion';
import { LabelLayer } from './graph-label-layer';
import { ToolsFold } from './graph-tools-fold';
import { SearchWait } from './graph-search-wait';
import { GraphLoadWatch } from './graph-load-watch';
import { readinessText, type ReadinessReason } from './graph-readiness';
import { chooseLabels } from './graph-labels';
import { GraphRecordPanelComponent, panelRecordOf, type PanelRecord, type SavedRecord } from './graph-record-panel.component';
import { CLOUD_SHOWN, type CloudShown } from './graph-record-relations.component';
import { GraphWholePanelComponent } from './graph-whole-panel.component';
import { GraphCloudSrListComponent } from './graph-cloud-sr-list.component';
import { GRAPH_CLOUD_STYLES, GRAPH_PHONE_MAX_WIDTH } from './graph-cloud.styles';

/** The answers that say the reader may not read the scope, or that it is gone: its stored layout goes. */
const FORBIDDEN = 403;
const NOT_FOUND = 404;
/** The depths offered, as buttons. */
const DEPTHS: readonly number[] = Array.from({ length: MAX_DEPTH - MIN_DEPTH + 1 }, (_, k) => MIN_DEPTH + k);
/** The width at or below which the record panel is a sheet and the bar folds; the styles' media block is this query too. */
const PHONE_QUERY = `(max-width: ${GRAPH_PHONE_MAX_WIDTH}px)`;
/** The depth a table's "view in graph" link opens its record at (row C4): the record, its neighbours and theirs. */
const FOCUS_DEPTH = 2;

/** No match: the search is empty, or nothing shown holds its text. */
const NO_MATCHES = new Int32Array(0);
/** The live region says the counts this long after the last change, so a burst of keystrokes is heard once (design G6). */
const COUNT_SETTLE_MS = 700;

/** Tabs made so far, so each tab's folded controls have their own id. */
let clouds = 0;

@Component({
  selector: 'app-graph-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslocoPipe, ErrorStateComponent, GraphRecordPanelComponent, GraphWholePanelComponent, GraphCloudSrListComponent, FocusHandoffDirective,
    VIEW_BAR, GraphKindPillsComponent, GraphWalkGroupComponent, GraphCutNoticeComponent, GraphEdgePanelComponent,
  ],
  // the Relations tab marks a related record the filters hide; the record panel between them carries nothing of it
  providers: [{ provide: CLOUD_SHOWN, useExisting: forwardRef(() => GraphCloudComponent) }],
  styles: [VIEW_BAR_TOKENS, GRAPH_CLOUD_STYLES],
  template: `
    <app-view-bar class="cloud-bar">
      <!-- search stays mounted while a space is set, so a reload keeps its text and its focus (vet g2 R3); it is never folded -->
      @if (space()) {
        <app-view-bar-search vbSearch [label]="'graph.cloud.search.label' | transloco" [value]="searchWait.text()" [count]="matchCountText()"
          (valueChange)="setSearch($event)" (enter)="openFirstMatch()" (keydown)="onSearchKey($event)" />
      }
      <!-- the kind pills sit left of the search (mockup r2, by CSS order) and follow it in the document, so Tab reaches the search first where it is the bar's
        first row; on a phone they fold behind the tools button with the other controls (Q-1080), which names both in aria-controls -->
      @if (hasRecords() && kindMenu().length > 1) {
        <span vbKinds class="cloud-kinds" [id]="kindsId" [class.open]="fold.open()" (click)="fold.onClick($event)" (keydown)="fold.onKey($event)">
          <app-graph-kind-pills [entries]="kindMenu()" [hidden]="filter().hiddenKinds" (hiddenChange)="setFilter({ ...filter(), hiddenKinds: $event })" />
        </span>
      }
      <span vbTools class="cloud-tools-row">
        @if (hasRecords()) {
          <!-- on a phone the bar's controls fold behind this one button (Q-1080); a control added to the bar later goes inside .cloud-tools -->
          <button #toolsToggle type="button" class="btn btn-secondary btn-sm cloud-tools-toggle" [attr.title]="'graph.cloud.toolsHint' | transloco"
            [attr.aria-expanded]="fold.open()" [attr.aria-controls]="kindMenu().length > 1 ? kindsId + ' ' + toolsId : toolsId" (click)="fold.toggle()" (keydown)="fold.onKey($event)">{{ 'graph.cloud.tools' | transloco }}</button>
          <div class="cloud-tools" [id]="toolsId" [class.open]="fold.open()" (click)="fold.onClick($event)" (keydown)="fold.onKey($event)">
            <app-view-bar-menu [label]="'graph.cloud.filter.types' | transloco" [hint]="'graph.cloud.filter.typesHint' | transloco" [entries]="typeMenu()"
              [hidden]="filter().hiddenTypes" (hiddenChange)="setHiddenTypes($event)" />
            <app-view-bar-menu [label]="'graph.cloud.filter.labels' | transloco" [hint]="'graph.cloud.filter.labelsHint' | transloco" [entries]="labelMenu()"
              [hidden]="filter().hiddenLabels" (hiddenChange)="setFilter({ ...filter(), hiddenLabels: $event })" />
            @if (selected() >= 0) {
              <span class="cloud-depth-label">{{ 'graph.cloud.depthLabel' | transloco }}</span>
              <div class="cloud-depth" role="group" [attr.aria-label]="'graph.cloud.depth' | transloco">
                @for (d of depths; track d) {
                  <button type="button" [attr.aria-pressed]="depth() === d" [attr.aria-label]="'graph.cloud.depthButton' | transloco: { depth: d }" (click)="setDepth(d)">{{ d }}</button>
                }
              </div>
              @if (walk.on()) { <app-graph-walk-group [walk]="walk" /> }
            }
            <app-view-bar-pill class="cloud-pull" [pressed]="pulled()" [label]="'graph.cloud.pull' | transloco" [hint]="'graph.cloud.pullTitle' | transloco" (press)="togglePull()" />
            <app-view-bar-pill class="cloud-direction" [pressed]="walk.on()" [label]="'graph.cloud.direction' | transloco" [hint]="'graph.cloud.directionHint' | transloco" (press)="walk.toggleOn()" />
            <app-view-bar-pill class="cloud-labels-all" [pressed]="walk.labelsAll()" [label]="'graph.cloud.labelsToggle' | transloco" [hint]="'graph.cloud.labelsToggleHint' | transloco" (press)="walk.toggleLabels()" />
            @if (drawn() || filterSet()) {
              <app-view-bar-pill class="cloud-reset" icon="reset" [label]="'viewBar.resetView' | transloco" [hint]="'graph.cloud.resetViewHint' | transloco" (press)="resetView()" />
            }
            @if (drawn()) {
              <app-view-bar-pill class="cloud-fit" icon="fit" [label]="'viewBar.zoomToFit' | transloco" [hint]="'graph.cloud.zoomToFitHint' | transloco" (press)="zoomToFit()" />
            }
          </div>
        }
        @if (focusNote(); as note) { <span class="cloud-note" role="status">{{ note | transloco }}</span> }
        @if (pullCapped()) { <span class="cloud-note cloud-pull-capped" role="status">{{ 'graph.cloud.pullCapped' | transloco: { limit: pullLimit } }}</span> }
      </span>
    </app-view-bar>
    <div class="cloud-main" [class.record-open]="picked() !== null || selection().edge >= 0">
    <div class="cloud-stage" #stage [class.record-open]="picked() !== null || selection().edge >= 0" [class.cut]="!!cloud?.cut">
      <!--
        The loading box, then the states, then the canvas, in this order (their z-index keeps the box and the states over the canvas): the box is made
        while Retry, which the same change removes, is still on the page, so it takes the focus Retry had; and when it goes, an error's Retry comes
        before the canvas in the document, so the focus handoff finds Retry first and the canvas only when there is no error (Q-209).
      -->
      @if (loading()) {
        <div class="loading-overlay" tabindex="-1" appFocusHandoff=".retry-btn, .cloud-canvas, .whole-title" appFocusHandoffZone="app-graph-view">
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
      <div #lineLabels class="cloud-line-labels" aria-hidden="true"></div>
      <!-- after the canvas in the document, so Tab reaches the cloud first (vet g1) -->
      @if (drawn()) {
        <button type="button" class="cloud-whole vb-pill vb-corner" [attr.title]="'graph.cloud.wholeHint' | transloco" (click)="onWholeClick()">{{ 'graph.cloud.whole' | transloco }}</button>
      }
      <!-- help follows the app's Help switch, as mockup C r2 places it: one short keys line at the stage's foot, the rest in the whole-space panel -->
      @if (helpShown() && drawn()) { <p class="cloud-hint">{{ 'graph.cloud.help.keys' | transloco }}</p> }
      <div class="cloud-readout">
        @if (shownText(); as shown) { <p class="cloud-counts">{{ shown }}</p> }
        @if (cloud?.cut; as cut) { <app-graph-cut-notice [cut]="cut" [busy]="loadAll.busy()" [failed]="loadAll.failed()" [allLoaded]="loadAll.done()" [help]="helpShown()" (loadAll)="loadAllRecords()" /> }
      </div>
    </div>
    @if (picked(); as p) {
      @if (cloud; as c) {
        <app-graph-record-panel class="cloud-panel" [record]="p" [cloud]="c" [index]="selected()" [members]="inView()" [memberCount]="inViewCount()" [takeFocus]="panelTakesFocus()"
          (pick)="select($event)" (pickEdge)="pickEdgeFromList($event)" (closed)="closePanel()" (saved)="onSaved($event)" />
      }
    } @else if (cloud && selection().edge >= 0) {
      <app-graph-edge-panel class="cloud-panel" [cloud]="cloud!" [edge]="selection().edge" [help]="helpShown()" [takeFocus]="edgeTakesFocus()" (pick)="pickFromList($event)" (closed)="closePanel()" />
    } @else if (hasRecords()) {
      @if (cloud; as c) {
        <app-graph-whole-panel class="cloud-panel cloud-whole-panel" [cloud]="c" [matches]="matchesShown()" [mostConnected]="mostConnectedShown()"
          [types]="typeMenu()" [hiddenTypes]="filter().hiddenTypes" [search]="selection().search" [shownCount]="visibility()?.shownRecords ?? 0" [help]="helpShown()" (pick)="pickFromList($event)" (onlyType)="showOnlyType($event)" />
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
  private readonly lineLabelLayer = viewChild.required<ElementRef<HTMLDivElement>>('lineLabels');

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
  protected readonly filterSet = computed(() => this.filter().hiddenTypes.size > 0 || this.filter().hiddenLabels.size > 0 || this.filter().hiddenKinds.size > 0);
  /** What the filter shows of the cloud, with the counts; null with no cloud. */
  protected readonly visibility = computed(() => { const s = this.cloudState(); return s ? cloudVisibility(s.cloud, this.filter()) : null; });
  /** The Relations tab's mark reads this (CLOUD_SHOWN). */
  readonly shownDots = computed(() => this.visibility()?.dot ?? null);
  protected readonly hasRecords = computed(() => (this.cloudState()?.cloud.ids.length ?? 0) > 0);
  protected readonly typeMenu = computed(() => { const s = this.cloudState(); return s ? typeEntries(s.cloud) : []; });
  protected readonly labelMenu = labelMenuOf(() => this.cloudState()?.cloud ?? null);
  protected readonly kindMenu = computed(() => { const s = this.cloudState(); return s ? kindEntries(s.cloud) : []; });
  /** Direction, Outbound and Inbound, and Labels (bundle-443): a walk change draws the picture again, flying only with a pick; Labels only names. */
  protected readonly walk = new CloudWalk((what) => { if (what === 'labels') this.dirty = true; else this.render(this.viewNow(), this.selected() < 0); });
  /** Load all of a cut cloud: its own read and wait; its answer is laid out as a reload's. */
  protected readonly loadAll = new LoadAll();
  /** The kept projection, the line under a click or the pointer, and the lines' labels (bundle-443). */
  private readonly lines = new CloudLines();
  /** The lines drawn lit, built when the alphas change (`focusedLines`): the lines Labels names. */
  private focused: Int32Array = NO_MATCHES;
  /**
   * The counts as shown of total ("4 of 6 records · 1 of 4 edges"), in the stage's readout, with no WebGL too. A cut answer counts against the
   * totals it names, not against the records it carries, so a cut cloud never reads "250,000 of 250,000" (drive 3, V1).
   */
  protected readonly shownText = computed(() => {
    const v = this.visibility();
    if (!v) return null;
    const cut = this.cloudState()?.cloud.cut;
    const records = cut?.records.total ?? v.totalRecords, edges = cut?.edges.total ?? v.totalEdges;
    return `${this.plural.text('graph.cloud.shownRecords', records, { shown: v.shownRecords })} · ${this.plural.text('graph.cloud.shownEdges', edges, { shown: v.shownEdges })}`;
  });
  /** The text in the search field, as typed (`text`); the selection's search follows it after the wait. */
  protected readonly searchWait = new SearchWait((text) => { this.dispatch({ kind: 'search', text }); });
  /** The shown records the applied search matches, most connected first: the whole-space panel's Matches list. */
  protected readonly matchesShown = signal<Int32Array>(NO_MATCHES);
  protected readonly matchCountText = computed(() =>
    !isSearching(this.selection().search) ? null : this.plural.text('graph.cloud.search.count', this.matchesShown().length));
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
  /** The edge panel is opened from a list (a relation row's open-edge button): its label takes the focus the row held. Set by the pick that opens it. */
  protected readonly edgeTakesFocus = signal(false);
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
  protected readonly toolsId = `graph-cloud-tools-${++clouds}`;
  /** The kind pills, which the fold's button reveals with the tools. */
  protected readonly kindsId = `${this.toolsId}-kinds`;
  /** The app's Help switch (`HelpModeService`): the tab's help shows while it is on, where mockup C r2 places it (Q-1084). */
  protected readonly helpShown = inject(HelpModeService).openByDefault;
  /** Shown once a cloud with records is parsed (vet g1), so it is not always there. */
  private readonly toolsToggle = viewChild<ElementRef<HTMLButtonElement>>('toolsToggle');
  /** On a phone the bar's controls are folded behind this button (`ToolsFold`, Q-1080); elsewhere they always show. */
  protected readonly fold = new ToolsFold(() => this.toolsToggle()?.nativeElement);
  /** Mounted while a space is set, so not always there either (vet g2 R3). */
  private readonly search = viewChild(ViewBarSearchComponent);

  /** The view the cloud is seen from (`CloudMotion`'s); the frame loop moves it. */
  private get camera(): OrbitCamera { return this.motion.camera; }
  private base: Float32Array | null = null;
  private renderer: CloudRenderer | null = null;
  private hood: Neighbourhood | null = null;
  private alpha: CloudAlpha | null = null;
  /** The applied search's matches, most connected first, and the same as the labels take them. */
  private matches: Int32Array = NO_MATCHES;
  private matchList: number[] = [];
  private pull: PullForward | null = null;
  /** What `pull` was laid out for: a restyle with the same members over the same visible edges keeps it (vet g2 P2). */
  private pullFor: { members: Int32Array; edge: Uint8Array } | null = null;
  /** The camera, its flight and the pull's progress (`CloudMotion`). */
  private readonly motion = new CloudMotion();
  private hover = -1;
  private dirty = false;
  /** The pointer, wheel and keyboard on the canvas: the pointers held down and the pinch are its state, the acts are this tab's. */
  private readonly input = new CloudInput(this.inputHost());
  private pendingFocus: string | null = null;
  private viewReady = false;
  private destroyed = false;
  private raf = 0;
  private read: Subscription | null = null;
  private run: AbortController | null = null;
  private resizeWatch: ResizeObserver | null = null;
  private readonly labels = new LabelLayer(inject(Renderer2), () => this.labelLayer().nativeElement);
  private readonly lineLabels = new LabelLayer(inject(Renderer2), () => this.lineLabelLayer().nativeElement);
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
    this.searchWait.cancel();
    this.stopLoad();
    this.loadWatch.end();
  }

  protected reasonText(reason: ReadinessReason): string {
    return readinessText(this.transloco, this.plural, reason);
  }

  /** Read the cloud of the space or view and lay it out; Retry calls it again. `loaded`: Load all's answer, parsed, laid out in place of a read. */
  load(loaded?: GraphCloud): void {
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
    this.read = (loaded === undefined ? cloudRead(this.http, space).pipe(timeout(WAIT_GIVE_UP_MS)) : of(loaded)).subscribe({
      next: (answer) => { void this.layOut(answer, run, loaded); },
      error: (e: unknown) => { this.loadWatch.end(); this.readFailed(space, run, e); },
    });
  }

  /** Load all: the space read again with the raised ceilings; a failure, an answer of the wrong shape too, is said in the notice and the cloud drawn stays. */
  protected loadAllRecords(): void { this.loadAll.start(cloudRead(this.http, this.space(), true), parseGraphCloud, (cloud) => this.load(cloud)); }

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

  private async layOut(body: unknown, run: AbortController, loaded?: GraphCloud): Promise<void> {
    let cloud: GraphCloud;
    try { cloud = loaded ?? parseGraphCloud(body); } catch (e) {
      this.layouts.end(run);
      this.loadWatch.end();
      this.loadError.set(e instanceof Error ? e.message : String(e));
      return;
    }
    // a filter whose names this cloud lacks is kept, and marks no menu (design 4.4)
    this.cloudState.set({ cloud, rev: 0 });
    if (cloud.ids.length === 0) {
      // the empty notice says it; no count is announced beside it (review-d 3)
      this.layouts.end(run);
      this.loadWatch.end();
      this.emptyCloud.set(true);
      return;
    }
    // the search a reload kept counts its matches, and the lists name records, while the layout runs and with no WebGL2 (review-b 2)
    this.render(this.viewNow(), true);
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
      this.renderer.setPositions(this.pull ? pulledPositions(positions, this.pull, this.motion.pullT) : positions);
    }
    if (this.selected() < 0) this.motion.frameWhole(positions, this.size());
    if (final) this.applyFocus();
    this.dirty = true;
  }

  /** Pick the focus record a table sent; it needs the cloud only, not the renderer, so it opens without WebGL2 too (R32). */
  private applyFocus(): void {
    const id = this.pendingFocus, cloud = this.cloud;
    if (!id || !cloud) return;
    this.pendingFocus = null;
    // an id held by two member spaces of a view cannot be told apart from the id alone: neither is picked, and the tab says so
    // a table names an entity: a fact, a chrono entry or a file that has the same id is not the record it sent
    const held = cloud.ids.flatMap((recordId, k) => (recordId === id && cloud.kind[k] === ENTITY_KIND ? [k] : []));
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
  protected dispatch(event: SelectionEvent, view: AppliedView | null = null): boolean {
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
    if (next.edge !== before.edge) this.edgeTakesFocus.set(fromList && next.edge !== NO_EDGE);
    const moved = next.picked !== before.picked || next.edge !== before.edge || next.search !== before.search;
    if (moved) this.render(view && view.picked === next.picked && view.edge === next.edge ? view : this.viewNow());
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
    return viewOf(cloud, visibility, s.search, s.picked, this.depth(), s.edge, this.walk.direction());
  }

  /**
   * A filter changed: `applyView` is the one pipeline for it (G1), and its pick is cleared through the reducer's `hide` when the filter hides
   * it. The focus goes to the canvas only when it was in the record panel the hide closed, never out of the menu the change came from (vet g1).
   */
  protected setFilter(next: CloudFilter): void {
    this.filter.set(next);
    const cloud = this.cloud;
    if (!cloud) return;
    const s = this.selection();
    const view = applyView(cloud, next, s.search, s.picked, this.depth(), s.edge, this.walk.direction());
    const panel = this.host.nativeElement.querySelector('app-graph-record-panel');
    const inPanel = !!panel && panel.contains(document.activeElement);
    if (!this.dispatch({ kind: 'hide', dot: view.visibility.dot, edge: view.visibility.edge }, view)) this.render(view);
    else if (inPanel) this.focusHome();
  }

  protected setHiddenTypes(hiddenTypes: ReadonlySet<string>): void { this.setFilter({ ...this.filter(), hiddenTypes }); }

  /** The search field's text: run after the wait (`SearchWait`), so a burst of typing runs one pass (vet g2 R1). */
  protected setSearch(text: string): void { this.searchWait.type(text); }

  /** Enter in search: the field's latest text runs at once, without the wait, and its most connected match opens (R6). */
  protected openFirstMatch(): void {
    this.searchWait.now(this.search()?.text() ?? this.searchWait.text());
    if (this.matches.length > 0) this.select(this.matches[0]);
  }

  /** Escape in an empty search field is left to the page by the field: here it goes back to the canvas, where the keys work (vet g1). */
  protected onSearchKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    this.searchWait.cancel();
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
    this.searchWait.clear();
    this.dispatch({ kind: 'whole' });
    // from the default view, as the first fit was made, for the canvas as it is now: not from wherever the reader has turned the camera since
    if (this.base) this.flyToFit(this.base, null, DEFAULT_CAMERA);
  }

  /** Whole cloud pressed in the stage corner: as `whole`, and a fold left open over the stage is closed, its button taking the focus. */
  protected onWholeClick(): void {
    this.whole();
    this.fold.closeToButton();
  }

  /** Reset view (r2): every type and label shown again through the filter's pipeline, then Whole cloud: the search and the pick cleared, the cloud framed. */
  protected resetView(): void {
    this.searchWait.cancel();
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

  /** A line opened from a relation row of the record panel: the button that held the focus goes with that panel, so the edge panel's label takes it (I1). */
  protected pickEdgeFromList(e: number): void {
    this.listPick = true;
    this.dispatch({ kind: 'pickEdge', index: e });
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
    const sentence = (isSearching(this.selection().search) ? this.matchCountText() : this.shownText()) ?? '';
    if (sentence === '' || sentence === this.lastSaid) return;
    this.lastSaid = sentence;
    this.live.say(sentence);
  }

  /** The panel's close removes the button that holds the focus: the focus goes to the canvas, where Escape, the arrows and Enter work, not to the page. */
  protected closePanel(): void {
    this.dispatch({ kind: 'close' });
    this.focusHome();
  }

  /** Escape anywhere in the tab but a text field or an open editor or dialog clears the pick; the panel it may have come from is gone, so the focus goes to the canvas. */
  private onEscape(target: Element | null): boolean {
    if (!this.dispatch({ kind: 'escape', target })) return false;
    this.focusHome();
    return true;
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
    this.focused = view && cloud ? focusedLines(cloud, view.alpha) : NO_MATCHES;
    if (!view || !cloud || !base || !r) return;
    // with Direction on, each line fades in from its start and is brightest at its end (r2)
    r.setAlpha(view.alpha.dots, view.alpha.edges, this.walk.on() ? directedEdgeAlphas(view.alpha.edges) : undefined);
    r.setEmphasis(view.picked, this.hover);
    this.dirty = true;
    if (restyleOnly) return;
    const hood = view.hood;
    // the force layout of a pull runs on this thread: a neighbourhood past the cap is faded and flown to instead, and the bar says so
    const tooMany = !!hood && this.pulled() && hood.members.length > PULL_MEMBER_CAP;
    this.pullCapped.set(tooMany);
    if (hood && this.pulled() && !tooMany) {
      // the same members over the same visible edges, pulled or being pulled: the layout and the camera stay (vet g2 P2)
      const same = !!this.pull && this.motion.pulledOrPulling && !!this.pullFor && sameMembers(this.pullFor.members, hood.members)
        && sameEdgesAmong(cloud, hood.members, this.pullFor.edge, view.visibility.edge);
      if (same) return;
      this.pull = pullForwardLayout(cloud, base, hood, view.visibility.edge);
      this.pullFor = { members: hood.members, edge: view.visibility.edge };
      this.motion.startPull(1);
      this.flyToFit(this.pull.local, null);
      return;
    }
    this.pullFor = null;
    if (this.pull) this.motion.startPull(0);
    if (hood) this.flyToFit(base, hood.members);
    else if (view.matches.length > 0) this.flyToFit(base, view.matches);
    else this.motion.forgetFraming();
  }

  /** Fly to the camera that frames `members` of `positions` (all when null) on the stage as it is, turned as `from` is turned. */
  private flyToFit(positions: Float32Array, members: ArrayLike<number> | null, from?: OrbitCamera): void {
    this.motion.flyToFit(positions, members, this.size(), from);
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
    this.motion.stop(false);
    this.zone.run(() => {
      this.drawn.set(false);
      this.loadError.set(e instanceof Error ? e.message : String(e));
    });
  }

  private step(now: number): void {
    const r = this.renderer, base = this.base;
    // the pull's progress moves the positions only while there is a picture to move
    if (!r || !base) return;
    const moved = this.motion.step(now);
    if (moved.pull) {
      const t = this.motion.pullT;
      if (this.pull && t > 0) r.setPositions(pulledPositions(base, this.pull, t));
      else { r.setPositions(base); if (!this.motion.pullMoving) this.pull = null; }
    }
    // the line under the pointer is tested here, at most once a frame, from the projection the last frame kept (B-F2)
    this.lines.frame(this.canvas().nativeElement, this.cloud, this.alpha?.edges ?? null);
    if (!this.dirty && !moved.camera && !moved.pull) return;
    this.dirty = false;
    r.draw(this.camera);
    this.drawLabels(r);
  }

  private drawLabels(r: CloudRenderer): void {
    const cloud = this.cloud, alpha = this.alpha;
    if (!cloud || !alpha) return;
    const [width, height] = this.size(), all = this.walk.labelsAll();
    const placed = chooseLabels({
      projected: this.lines.project(r, this.camera), alpha: alpha.dots, names: cloud.names, degree: cloud.degree, width, height,
      hover: this.hover, picked: this.selected(), matches: this.matchList, members: this.hood?.members ?? null, labelsAll: all, byDegree: cloud.byDegree,
    });
    this.labels.show(placed);
    this.lineLabels.show(this.lines.labels(cloud, all ? this.focused : NO_MATCHES, this.selection().edge, width, height, (k) => this.transloco.translate(k)));
  }

  private size(): [number, number] {
    const el = this.stage().nativeElement;
    return [Math.max(1, el.clientWidth), Math.max(1, el.clientHeight)];
  }

  private resize(): void {
    const [w, h] = this.size();
    this.renderer?.resize(w, h, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
    // the stage changes size when a record opens or closes (a phone's sheet takes the stage's lower part): what the camera framed is framed again for the size now
    if (this.renderer) this.motion.refit(this.size());
    this.dirty = true;
  }

  private stopLoad(): void {
    this.read?.unsubscribe();
    this.read = null;
    if (this.run) { this.run.abort(); this.layouts.end(this.run); this.run = null; }
    this.renderer?.destroy();
    this.renderer = null;
    this.cloudState.set(null);
    this.base = null; this.hood = null; this.alpha = null; this.pull = null; this.pullFor = null;
    this.matches = NO_MATCHES; this.matchList = [];
    this.matchesShown.set(NO_MATCHES);
    this.inView.set(NO_MATCHES);
    this.inViewCount.set(0);
    // the next cloud's counts are said even when they read as the last ones did (review-c 7); teardown comes through here too
    this.lastSaid = '';
    this.motion.stop(true); this.hover = -1;
    this.input.reset();
    this.drawn.set(false);
    this.dispatch({ kind: 'reload' });
    // a search still waiting is not run on the cloud going away: its text is the selection's at once, and the next cloud is drawn with it
    this.searchWait.flush();
    this.pullCapped.set(false);
    this.labels.hide(); this.lineLabels.hide(); this.lines.reset(); this.loadAll.cancel();
  }

  /** The pointer, wheel and keyboard on the canvas, Escape on the document, and the stage's size; added outside NgZone. */
  private listen(): void {
    this.unlisten.push(this.input.attach());
    if (typeof ResizeObserver === 'function') {
      this.resizeWatch = new ResizeObserver(() => this.resize());
      this.resizeWatch.observe(this.stage().nativeElement);
    }
    // the fold is a phone's: widened past it the fold's button is gone, and a fold left open would swallow a later Escape that is the pick's
    this.unlisten.push(this.fold.watchWidth(PHONE_QUERY, (fn) => this.zone.run(fn)));
  }

  private setHover(i: number): void {
    if (i === this.hover) return;
    this.hover = i;
    this.renderer?.setEmphasis(this.selected(), i);
    this.dirty = true;
  }

  /** What the canvas's input (`CloudInput`) acts on: the camera, the picture and the pick are this tab's. */
  private inputHost(): CloudInputHost {
    return {
      canvas: () => this.canvas().nativeElement,
      pickAt: (x, y) => (this.renderer ? this.renderer.pick(this.camera, x, y) : NO_PICK),
      hasPicture: () => this.renderer !== null,
      hover: (i, x, y) => { this.setHover(i); this.lines.hoverAt(i, x, y); },
      // a camera moved by hand ends the flight under way, and a streamed layout step no longer fits it back
      moveByHand: (to) => { this.motion.moveByHand(to); this.dirty = true; },
      // a dot wins over a line under it: the line is asked for only where no dot is (pickLine over the kept projection)
      click: (hit, travel, x, y) => { this.dispatch({ kind: 'click', hit, edgeHit: this.lines.clickLine(this.cloud, this.alpha?.edges ?? null, hit, travel, x, y), travel }); },
      height: () => this.size()[1],
      // "0" flies to the fit and replaces the flight under way by its own
      fit: () => { this.zoomToFit(); this.dirty = true; },
      enter: () => { this.motion.stopFlight(); if (this.hover >= 0) this.select(this.hover); this.dirty = true; },
      toSearch: () => this.search()?.focus(),
      tab: () => this.host.nativeElement,
      escape: (target) => this.onEscape(target),
    };
  }
}
