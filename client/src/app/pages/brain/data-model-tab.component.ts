/**
 * The Brain's Data model tab (D-96, rows C1 to C3): the space's data model in a tab of its own, out of the Overview. No title line: the shared
 * view bar (bundle-441, `app-view-bar`, the Graph tab's too) with Reset view and Zoom to fit as its pills, then the "?" that shows what the
 * view is and how to move in it, at its right in that order; under it the 3D scene, which fills the window down to its bottom edge. Below 600 px
 * (`PHONE_QUERY`, Q-1060) the phone view stands in place of the scene and its list, the side panels fold to bars under it, and the page scrolls.
 *
 * It reads the model itself (`BrainApi.getErModel`), as the Overview's panel did, so the shell preloads nothing for a tab nobody opened. While the
 * read is pending the area says so; a failed read shows the reason under its text and a Retry.
 *
 * ## What it prevents
 *
 * A page that scrolls under a scene sized for a window it is not in: the tab takes the height from its top to the window's bottom, less what the
 * page puts below it, on open, a frame after it, on every resize and whenever its layout moves it (the page's chrome settles after the tab is
 * drawn, with no window resize), and then has the scene frame its boxes in the size it got.
 *
 * A slow answer for the space the reader just left landing under the space they switched to: each read is cancelled when the space changes.
 *
 * Panels that say the old schema beside the new one after a save in the space's settings: when the open space's types change, the model and the
 * selected type's statistics are read again, and the new model takes the old one's place with the switches and the search kept, and the selection
 * where the new model draws it.
 *
 * A large space is placed off the page's thread (Q-1121, `scene-placing.ts`): the scene is mounted once its places are there. Until then its stage
 * says how far that is, or why it failed with a Retry, and the panels, the search, the switches and the list work; a pick made meanwhile is brought
 * forward when the scene comes.
 *
 * The bar's search and four category switches (bundle-431, Q-1056) step one view state through `viewStep` (view-state.ts): the switches hide a
 * kind's boxes from the scene, the search marks the drawn boxes whose name matches, and the selection crosses to the scene and back. The rules
 * (what a switch does to the selection, which pick is refused, what Reset view and a new space clear) live in the reducer, not here.
 */
import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, ElementRef, HostListener, Injector, afterNextRender, computed, effect, inject, input, linkedSignal, output, signal, untracked, viewChild,
  type AfterViewInit, type OnDestroy,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { TranslocoPipe } from '@jsverse/transloco';
import { BrainApi } from '../../core/brain-api.service';
import { watchMedia } from '../../core/media-query';
import { pageTranslator } from '../../core/page-translator';
import { httpErrorReason } from '../../core/http-error';
import type { SpaceMetaResponse } from '../../core/api.types';
import type { ErModel } from '../../core/er-model.types';
import { isSearching } from '../../core/graph-cloud/search';
import { RECORD_KINDS } from '../../core/graph-cloud/record-kinds';
import { ActiveLanguage } from '../../core/active-language';
import { formatShare } from '../../core/plural-text';
import { PluralText } from '../../core/plural-text.service';
import { SearchWait } from '../../core/search-wait';
import { isFindKey, isSearchKey, keyIsFor } from '../../core/text-field';
import { ErrorStateComponent } from '../../shared/error-state.component';
import { HelpToggleComponent } from '../../shared/help-toggle.component';
import { VIEW_BAR, VIEW_BAR_MIN_HEIGHT, ViewBarSearchComponent, type PillIcon } from '../../shared/view-bar';
import { boxLabelOf, recordKindOf, shownScene, switchColourOf, switchWordKey } from './data-model/categories';
import { sceneModelOf, type SceneNode } from './data-model/er-scene-model';
import { findInScene } from './data-model/scene-search';
import { INITIAL_VIEW, viewStep, type ViewCtx, type ViewEvent, type ViewState } from './data-model/view-state';
import { Scene3dComponent } from './data-model/scene-3d.component';
import { SCENE_MIN_HEIGHT } from './data-model/scene-3d.styles';
import { PhoneViewComponent } from './data-model/phone-view.component';
import { PHONE_QUERY } from './data-model/phone';
import { StatsPanelComponent } from './data-model/stats-panel.component';
import { DetailsPanelComponent } from './data-model/details-panel.component';
import { RAIL_W, SidePanelComponent } from './data-model/side-panel.component';
import { coreIdsOf, sameSelection, type Selection } from './data-model/selection';
import { selectionSentence } from './data-model/selection-words';
import { DataModelSrListComponent } from './data-model/sr-list.component';
import { BrainStore } from './brain-store.service';
import { TypeStatsQueue } from './data-model/type-stats-queue';
import { watchPlace } from './data-model/layout-watch';
import { oncePerFrame } from './data-model/per-frame';
import { cloudOf } from './data-model/scene-geometry';
import { PART_LIST, PART_PANELS, ScenePlacing } from './data-model/scene-placing';

/**
 * The tab is never shorter than its content's least, px: the view bar and the scene's own minimum height. On a window too small for that the page
 * scrolls rather than squashing the scene to nothing; a floor above it only makes a page scroll that the content would have fitted (drive 2, D2-1: a
 * 320 px floor on a 700 px window with the tab 382 px down, where 290 px were free, overflowed `main` by 30 px).
 */
const MIN_TAB_HEIGHT = VIEW_BAR_MIN_HEIGHT + SCENE_MIN_HEIGHT;
/** The side panels' open widths, px (design 9.5; the tab's styles set them), and the window width from which the left panel starts open (the window's, as design 9.5 states it: the tab has no width yet when it is made). */
const LEFT_W = 264, RIGHT_W = 330, LEFT_OPEN_FROM = 1500;
/** The query under which the right panel is drawn over the scene (the styles' own). */
const RIGHT_OVER_QUERY = '(max-width: 999px)';
/** Both panels open leave the scene at least half the tab's width from this tab width on. */
const BOTH_PANELS_FROM = 2 * (LEFT_W + RIGHT_W);

@Component({
  selector: 'app-data-model-tab',
  standalone: true,
  imports: [TranslocoPipe, NgTemplateOutlet, Scene3dComponent, PhoneViewComponent, DataModelSrListComponent, StatsPanelComponent, DetailsPanelComponent, SidePanelComponent, HelpToggleComponent, ErrorStateComponent, VIEW_BAR],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: flex; flex-direction: column; min-height: 0; }
    .dm-bar { flex: none; }
    .dm-tools-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; min-width: 0; }
    .dm-tools { display: flex; gap: 6px; flex: none; }
    .dm-switches { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
    .dm-help { font-size: 12.5px; color: var(--text-secondary); }
    .dm-help p { margin: 0 0 4px; }
    .dm-state { padding: 24px 4px; color: var(--text-secondary); font-size: 13px; }
    /*
     * the statistics panel at the left of the scene, the details panel at its right while something is selected (Q-1058, design 9.5): each in
     * the side panel shell, 264 px and 330 px open, a 38 px rail collapsed (the shell's own width); the scene takes the rest of the width.
     * No width transition: the scene measures the width it is left at once (design 10.3).
     */
    .dm-body { position: relative; display: flex; flex: 1 1 0; min-height: 0; }
    /* the scene and its list: the list's overlay is placed over the scene's corner, so the stage is what it is positioned in (design 8.7) */
    .dm-stage { position: relative; display: flex; flex: 1 1 0; min-width: 0; min-height: 0; }
    .dm-stage > app-scene-3d { flex: 1 1 0; min-width: 0; }
    /* a large space whose places are still being found, or could not be: the words stand where the scene will */
    .dm-placing, .dm-stage > app-error-state { flex: 1 1 0; display: flex; align-items: center; justify-content: center; margin: 0; }
    .dm-placing { gap: 0.4em; color: var(--text-secondary); }
    .dm-stage:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    .dm-left:not(.collapsed) { flex: 0 0 264px; width: 264px; }
    .dm-right:not(.collapsed) { flex: 0 0 330px; width: 330px; }
    /* at 999 px and below the right panel is drawn over the scene, so the scene keeps its width */
    @media ${RIGHT_OVER_QUERY} {
      .dm-right { position: absolute; top: 0; right: 0; bottom: 0; z-index: 2; box-shadow: -4px 0 12px rgb(0 0 0 / 0.25); }
    }
    /*
     * a phone (Q-1060, vet B6, C1): the phone view, then the two panels full width under it, in DOM order; the page scrolls, so nothing has a
     * fixed height (the tab sets none while narrow) and the right panel is no longer drawn over the stage
     */
    @media ${PHONE_QUERY} {
      :host { display: block; }
      .dm-body, .dm-stage { display: block; }
      .dm-left, .dm-right, .dm-left:not(.collapsed), .dm-right:not(.collapsed) { flex: none; width: auto; position: static; box-shadow: none; }
    }
  `],
  template: `
    <app-view-bar class="dm-bar">
      @if (hasScene()) {
        <app-view-bar-search vbSearch [label]="'brain.dataModel.search.label' | transloco" [value]="searchWait.text()" [stepping]="true"
          [count]="countText()" [note]="refusal() ? (refusal()! | transloco) : null"
          (valueChange)="searchWait.type($event)" (enter)="enterHit()" (step)="step({ type: 'step', by: $event })">
          <span vbSearchMode>
            <app-view-bar-pill [icon]="regexGlyph" [label]="'brain.dataModel.search.regex' | transloco" [hint]="'brain.dataModel.search.regexHint' | transloco"
              [pressed]="state().mode === 'regex'" (press)="step({ type: 'mode', mode: state().mode === 'regex' ? 'text' : 'regex' })" />
          </span>
        </app-view-bar-search>
      }
      <!-- one root element per @if: a block with two is projected into no slot -->
      @if (hasScene()) {
        <span vbSwitches class="dm-switches" role="group" [attr.aria-label]="'brain.dataModel.category.group' | transloco">
          @for (k of kinds; track k) {
            <app-view-bar-switch [label]="switchWordKey(k) | transloco" [colour]="switchColourOf(k)" [checked]="!state().hidden.has(k)" (checkedChange)="step({ type: 'toggle', kind: k })" />
          }
        </span>
      }
      <span vbTools class="dm-tools-row">
        @if (canReset()) {
          <span class="dm-tools">
            <app-view-bar-pill class="dm-reset" icon="reset" [label]="'viewBar.resetView' | transloco" [hint]="'brain.dataModel.resetViewHint' | transloco" (press)="resetView()" />
            @if (canFit() && !narrow() && placing.ready()) {
              <app-view-bar-pill class="dm-fit" icon="fit" [label]="'viewBar.zoomToFit' | transloco" [hint]="'brain.dataModel.zoomToFitHint' | transloco" (press)="scene()?.zoomToFit()" />
            }
          </span>
        }
        <app-help-toggle label="brain.dataModel.helpToggle">
          <div class="dm-help">
            @if (narrow()) {
              <p>{{ 'brain.dataModel.phone.help' | transloco }}</p>
            } @else {
              <p>{{ 'brain.dataModel.help' | transloco }}</p>
              <p>{{ 'brain.dataModel.cameraHelp' | transloco }}</p>
            }
          </div>
        </app-help-toggle>
      </span>
    </app-view-bar>
    @if (failed(); as f) {
      <app-error-state [message]="'brain.dataModel.loadFailed' | transloco" [reason]="f.reason" (retry)="retry()" />
    } @else if (model(); as m) {
      @if (shown(); as sh) {
        <ng-template #leftPanel>
          @if (placing.parts() >= PART_PANELS) {
            <app-side-panel class="dm-left" side="left" [heading]="'brain.dataModel.panel.statistics' | transloco" [collapsed]="leftCollapsed()" (collapsedChange)="setCollapsed('left', $event)">
              <!-- made only while the panel is open: content handed to a folded shell would live on, and fill long lists that nobody sees (Q-1121) -->
              @if (!leftCollapsed()) {
                <app-stats-panel [model]="m" [shown]="sh" [selection]="state().selection" [stats]="stats()" (pick)="panelPick('left', $event)" (retry)="retryStats()" />
              }
            </app-side-panel>
          }
        </ng-template>
        <ng-template #rightPanel>
          @if (state().selection; as sel) {
            <app-side-panel class="dm-right" side="right" [heading]="'brain.dataModel.panel.details' | transloco" [collapsed]="rightCollapsed()" (collapsedChange)="setCollapsed('right', $event)">
              @if (!rightCollapsed()) {
                <app-details-panel [model]="m" [meta]="meta()" [metaFailed]="metaFailed()" [selection]="sel" [spaceId]="spaceId()" [canEdit]="canEditSchema()" [shown]="sh"
                  (editType)="editSchemaType.emit($event)" (pick)="panelPick('right', $event)" />
              }
            </app-side-panel>
          }
        </ng-template>
        <div class="dm-body">
          @if (narrow()) {
            <!-- a phone: the stage first in DOM order (never CSS order), the phone view in place of the scene and its list (Q-1060) -->
            <div class="dm-stage">
              <app-data-model-phone-view [shown]="sh" [selection]="state().selection" [marked]="marked()" [current]="currentHit()"
                (pick)="step({ type: 'pick', selection: $event })" (leave)="step({ type: 'escape' })" />
            </div>
            <ng-container [ngTemplateOutlet]="leftPanel" />
            <ng-container [ngTemplateOutlet]="rightPanel" />
          } @else {
            <ng-container [ngTemplateOutlet]="leftPanel" />
            <div class="dm-stage" #stage [style.--dm-over]="overInset() + 'px'" [attr.tabindex]="placing.ready() ? null : -1">
              @if (placing.ready()) {
                <!-- a scene is of one model: where the boxes stand and what it drew are that model's, so one read again gets a scene of its own -->
                @for (one of [m]; track one) {
                  <app-scene-3d [model]="one" [placed]="placing.placed()" [canEdit]="canEditSchema()" [keyRoot]="hostEl" (editType)="editSchemaType.emit($event)"
                    [hidden]="state().hidden" [marked]="marked()" [current]="currentHit()" [focused]="listFocus()" [selection]="state().selection" (selectionChange)="step({ type: 'pick', selection: $event })" />
                }
              } @else if (placing.failed(); as why) {
                <app-error-state [message]="'brain.dataModel.placingFailed' | transloco" [reason]="why.reason" (retry)="placing.retry()" />
              } @else {
                <p class="dm-placing"><span>{{ 'brain.dataModel.placing' | transloco }}</span> <span>{{ placingShare() }}</span></p>
              }
              @if (placing.parts() >= PART_LIST) {
                <!-- with no scene there is no canvas to draw the focus ring: the list then shows its own -->
                <app-data-model-sr-list [shown]="sh" [model]="m" [selection]="state().selection" [canvasRings]="scene()?.drawing() ?? placing.ready()" (pick)="step({ type: 'pick', selection: $event })" (focusedId)="listFocus.set($event)" />
              }
            </div>
            <ng-container [ngTemplateOutlet]="rightPanel" />
          }
        </div>
      } @else {
        <p class="dm-state">{{ 'brain.dataModel.empty' | transloco }}</p>
      }
    } @else {
      <p class="dm-state loading" role="status">{{ 'common.loading' | transloco }}</p>
    }
    <p class="dm-live sr-only" aria-live="polite">{{ live() }}</p>
    <!-- it stands here for good and only its words change: a region that comes with its words is not read by every screen reader -->
    <p class="dm-placing-status sr-only" role="status">{{ placing.status() ? (placing.status()! | transloco) : '' }}</p>
  `,
})
export class DataModelTabComponent implements AfterViewInit, OnDestroy {
  readonly spaceId = input.required<string>();
  /** The page's read of the space's meta failed: the details panel then says that the schema could not be read. */
  readonly metaFailed = input(false);
  /** Whether the token holds the schema right on the space: each type's box then carries the pencil. */
  readonly canEditSchema = input(false);
  /** A type's pencil was pressed: the page opens the space's settings on that type's schema. */
  readonly editSchemaType = output<string>();

  private readonly api = inject(BrainApi);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** The tab's own element: the camera keys answer while focus is anywhere inside it (Reset view, Zoom to fit, the "?"), not only in the scene. */
  protected readonly hostEl = this.host.nativeElement;
  protected readonly scene = viewChild(Scene3dComponent);
  /** The keyboard list: the keyboard route to a box (Q-1118, V5), and where focus goes for a box. */
  private readonly srList = viewChild(DataModelSrListComponent);
  /** The box whose item in the keyboard list holds focus: the scene draws its focus ring. */
  protected readonly listFocus = signal<string | null>(null);
  protected readonly model = signal<ErModel | null>(null);
  /** The last read failed, with the reason the request gave (an empty one when it gave none). */
  protected readonly failed = signal<{ reason: string } | null>(null);
  /** Counts the Retry presses: each one reads the model again. */
  private readonly attempt = signal(0);
  /** The template's own condition for mounting the scene: a model with types (whatever its relationships). */
  protected readonly hasScene = computed(() => (this.model()?.entityTypes.length ?? 0) > 0);
  private readonly whole = computed(() => { const m = this.model(); return m && m.entityTypes.length ? sceneModelOf(m) : null; });
  /** Where the scene stands on a wide window; none on a phone. */
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');
  /** Whether the scene can be mounted, and how far a large space's placement is (Q-1121). */
  protected readonly placing = new ScenePlacing(this.whole, this.stage);
  protected readonly PART_PANELS = PART_PANELS;
  protected readonly PART_LIST = PART_LIST;
  private readonly language = inject(ActiveLanguage).language;
  protected readonly placingShare = computed(() => formatShare(this.language(), this.placing.share()));

  /** The switches, the search and the selection, stepped only by `viewStep` (design 8.1). */
  protected readonly state = signal<ViewState>(INITIAL_VIEW);
  /** The scene without the switched-off kinds: what is drawn, searched and selectable. */
  protected readonly shown = computed(() => { const s = this.whole(); return s ? shownScene(s, this.hidden()) : null; });
  /** The switched-off kinds alone: a query, a step or a pick makes a new view state but not a new set, so the shown scene is not rebuilt for them. */
  private readonly hidden = computed(() => this.state().hidden);
  private readonly found = computed(() => {
    const s = this.shown(), { query, mode } = this.state();
    return s ? findInScene(s, query, mode, (n) => this.labelOf(n)) : { hits: [] };
  });
  protected readonly hits = computed(() => { const f = this.found(); return 'hits' in f ? f.hits : []; });
  protected readonly marked = computed(() => new Set(this.hits()));
  protected readonly currentHit = computed(() => this.hits()[this.state().hit] ?? null);
  /** The key of the words that say why a regex is refused; null when nothing is refused (an empty field says nothing). */
  protected readonly refusal = computed(() => { const f = this.found(); return 'refused' in f && f.refused !== 'empty' ? `brain.dataModel.search.refused.${f.refused}` : null; });
  /** "2 of 7" while there are hits, "nothing found" for a searching text with none, nothing otherwise. */
  protected readonly countText = computed(() => {
    const n = this.hits().length, { query } = this.state();
    if (n) return this.plural.text('brain.dataModel.search.count', n, { n: this.state().hit + 1 });
    return isSearching(query) && !this.refusal() ? this.say('brain.dataModel.search.none') : null;
  });

  /**
   * Reset view is offered while the whole model draws a box, Zoom to fit while the shown one does (design 8.5, M7): with every kind switched off
   * Reset view still brings them back, and there is nothing for Zoom to fit to frame. With no scene there is neither.
   */
  protected readonly canReset = computed(() => { const s = this.whole(); return !!s && cloudOf(s).length > 0; });
  protected readonly canFit = computed(() => { const s = this.shown(); return this.canReset() && !!s && cloudOf(s).length > 0; });

  protected readonly kinds = RECORD_KINDS;
  /**
   * The regex pill's glyph: drawn by the pill itself (`.*`), not a name of the icon registry, so it is typed as the pill's icon rather than
   * spelled as an icon attribute the registry gate would look up.
   */
  protected readonly regexGlyph: PillIcon = 'regex';
  protected readonly switchWordKey = switchWordKey;
  protected readonly switchColourOf = switchColourOf;
  /** The query runs `SEARCH_WAIT_MS` after the last keystroke, as on the Graph tab (design 10.2). */
  protected readonly searchWait = new SearchWait((text) => this.step({ type: 'query', text }));
  private readonly searchBox = viewChild(ViewBarSearchComponent);
  /** Words in the reader's language, followed by every computed that says them. */
  private readonly say = pageTranslator();
  private readonly plural = inject(PluralText);
  /** The space the last model was read for: a read of the same space again (Retry) keeps the switches and the search. */
  private readSpace: string | null = null;

  /** The selected type's statistics, through the one queue that waits, holds one request, retries a 503 once and gives up (design 10.4). */
  private readonly statsQueue = new TypeStatsQueue((space, type) => this.api.getEntityTypeStats(space, type));
  protected readonly stats = this.statsQueue.state;
  /** The selected type's name, or null: a change of anything else in the view state (the search, a switch) asks nothing. */
  private readonly selectedType = computed(() => { const s = this.state().selection; return s?.kind === 'type' ? s.id : null; });

  /**
   * The space's meta as the Brain page read it (`BrainStore.spaceMeta`, design 10.8), only while it is this space's: the tab sends no meta
   * request of its own. Mounted outside the Brain page (the shared bar's spec) there is no store, and the details panel shows what the ER model alone
   * gives.
   */
  private readonly store = inject(BrainStore, { optional: true });
  protected readonly meta = computed(() => { const m = this.store?.spaceMeta() ?? null; return m && m.spaceId === this.spaceId() ? m : null; });
  /** Counts how often the types of a space changed while it is open: the first description of a space, and one with the same types, change nothing. */
  private readonly typesChanged = linkedSignal<SpaceMetaResponse | null, number>({
    source: this.meta,
    computation: (now, before) => {
      const was = before?.source, changed = !!was && !!now && was.spaceId === now.spaceId && JSON.stringify(was.typeSchemas) !== JSON.stringify(now.typeSchemas);
      return (before?.value ?? 0) + (changed ? 1 : 0);
    },
  });
  /** The polite live region's sentence: the selection now (design 9.3), emptied when the selection ends so the same one chosen again is said again. */
  protected readonly live = signal('');
  /** The left panel starts as a rail on a window too narrow for it beside a roomy scene (design 9.5); the reader opens it with its chevron. */
  protected readonly leftCollapsed = signal(window.innerWidth < LEFT_OPEN_FROM);
  protected readonly rightCollapsed = signal(false);
  /**
   * The window is a phone's (`PHONE_QUERY`, Q-1060): the phone view stands in place of the scene and its list, both panels start folded under
   * it, and the tab takes no fixed height. The view state is the same signal at every width, so a resize across 600 px keeps the selection, the
   * switches and the search, and reads nothing again.
   */
  protected readonly narrow = signal(false);
  private readonly phoneWidth = watchMedia(PHONE_QUERY, (matches) => this.setNarrow(matches));
  /**
   * Whether the right panel is drawn over the scene now, as the browser answers the styles' own query and kept as it changes: a pick reads it from
   * here, never from the window's width (`innerWidth` is a whole number and the query is not: a window of 999.1 px reads 999 and is not under it),
   * and asks the browser nothing in the click.
   */
  private readonly rightOver = signal(false);
  private readonly rightOverWatch = watchMedia(RIGHT_OVER_QUERY, (matches) => { this.rightOver.set(matches); });
  /**
   * How far the right panel lies over the scene's right side, px (the stage's `--dm-over`): the panel's width open, the rail's collapsed, and none where
   * the panel stands beside the scene, on a phone, or with nothing selected. What the scene draws at its right edge (the routing's hairline and its
   * words in help mode) stands clear of it, so a panel drawn over the scene hides neither.
   */
  protected readonly overInset = computed(() => (this.rightOver() && !this.narrow() && this.state().selection ? (this.rightCollapsed() ? RAIL_W : RIGHT_W) : 0));
  protected readonly phone = viewChild(PhoneViewComponent);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly injector = inject(Injector);

  constructor() {
    // the stop is registered where the watch is taken, before anything below can throw and leave ngOnDestroy unreached
    inject(DestroyRef).onDestroy(() => { this.phoneWidth.stop(); this.rightOverWatch.stop(); });
    this.setNarrow(this.phoneWidth.matches);
    this.rightOver.set(this.rightOverWatch.matches);
    // the queue follows the selection only, never hover; a selection in a new space tears down the old space's request and retry
    let asked = 0;
    effect(() => {
      const space = this.spaceId(), type = this.selectedType(), changed = this.typesChanged();
      // a type's statistics say which of its fields are declared: what is known or still on its way from before the change goes, and it is asked for anew
      untracked(() => { if (changed !== asked) this.statsQueue.destroy(); this.statsQueue.select(space, type); });
      asked = changed;
    });
    let readFor = '';
    effect((onCleanup) => {
      const id = this.spaceId(), now = `${this.attempt()} ${id}`;
      this.typesChanged();
      // for a space that is opened, or a Retry, the tab begins again; for types that changed the model that is shown stands until the new one is there
      if (now !== readFor) {
        untracked(() => this.loaded(id));
        this.model.set(null);
        this.failed.set(null);
      }
      readFor = now;
      // the read is cancelled by the next one and when the tab goes: its answer can no longer land under another space, or after a newer one
      let left = false;
      const read = this.api.getErModel(id).subscribe({
        next: (m) => untracked(() => {
          // the model says the same as before: the scene stays, with its camera and its open shelf
          const shown = this.model();
          if (shown && JSON.stringify(m) === JSON.stringify(shown)) return;
          this.placing.arrive(m, () => this.show(m), () => left);
        }),
        error: (err: unknown) => { if (!untracked(this.model)) this.failed.set({ reason: httpErrorReason(err) }); },
      });
      onCleanup(() => { left = true; read.unsubscribe(); });
    });
  }

  /** The tab measures at the next frame, however many times it is asked before then (the observers and the window ask). */
  private readonly fitFrame = oncePerFrame(() => this.fit());
  private unwatch: (() => void) | null = null;

  /**
   * The scene measured itself before the tab had its height (a child's view is ready first): once more, now. And once more at the next frame, and
   * whenever the layout moves the tab (the page's chrome settles after the tab is drawn, with no window resize).
   */
  ngAfterViewInit(): void {
    this.setHeight();
    this.scene()?.measure();
    this.unwatch = watchPlace(this.host.nativeElement, () => this.fitFrame.ask());
    this.fitFrame.ask();
  }

  ngOnDestroy(): void {
    this.unwatch?.();
    this.fitFrame.cancel();
    this.searchWait.cancel();
    this.statsQueue.destroy();
  }

  /**
   * The window crossed 600 px. Narrow: both panels fold to bars under the phone view and the tab lets go of its height, so the page scrolls.
   * Wide again: the panels as a window of this width opens them, and the tab measures its height at the next frame. Either way the view the
   * focus stood in goes: a focus that was inside the tab moves, once the other view is drawn, to the selection's box, or with nothing selected
   * to the picker or the scene, never to the page's body.
   */
  private setNarrow(narrow: boolean): void {
    if (narrow === this.narrow()) return;
    this.keepFocus();
    this.narrow.set(narrow);
    if (narrow) {
      this.leftCollapsed.set(true);
      this.rightCollapsed.set(true);
      this.host.nativeElement.style.height = '';
      return;
    }
    this.leftCollapsed.set(window.innerWidth < LEFT_OPEN_FROM);
    this.rightCollapsed.set(false);
    this.fitFrame.ask();
  }

  /** The model that was read is shown, also in the place of the one before it. */
  private show(model: ErModel): void {
    const again = this.model() !== null;
    this.keepFocus();
    this.failed.set(null);
    this.model.set(model);
    if (again) this.step({ type: 'reread' });
  }

  /** What the tab shows changes in this turn: a focus inside it is looked after once the new view is drawn. */
  private keepFocus(): void {
    const active = document.activeElement;
    if (active && active !== document.body && this.hostEl.contains(active)) afterNextRender(() => this.refocus(), { injector: this.injector });
  }

  /** A focus that went with the old view moves to the selection's box, else the picker (phone) or the scene. */
  private refocus(): void {
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    // an item of the list that went told nobody that it lost the focus: its ring goes here
    this.listFocus.set(null);
    const sel = this.state().selection;
    if (sel) this.focusBoxOf(sel);
    else if (this.narrow()) this.phone()?.focusPicker();
    else this.focusScene();
  }

  /** The scene takes the focus, or its stage while a large space has no scene yet (the stage hands the focus on when the scene comes). */
  private focusScene(): void {
    (this.hostEl.querySelector<HTMLElement>('.scene') ?? this.stage()?.nativeElement)?.focus({ preventScroll: true });
  }

  protected retry(): void { this.attempt.update((n) => n + 1); }

  /** The statistics panel's Retry: the selected type's statistics are asked again at once. */
  protected retryStats(): void { this.statsQueue.retry(); }

  /**
   * One event through the view state's reducer, with what the shown scene draws and the current hits. A selection that ends closes the right
   * panel: a focus inside it moves first to the box that was selected, or the scene (design 8.5, M8). A selection that begins opens it, and on
   * a window too narrow for both panels beside half the width for the scene, the left one becomes a rail (design 9.5).
   */
  protected step(event: ViewEvent): void {
    const shown = this.shown(), whole = this.whole(), before = this.state().selection;
    const byId = new Map((whole?.nodes ?? []).map((n) => [n.id, n] as const));
    const ctx: ViewCtx = {
      drawable: new Set(shown ? cloudOf(shown).map((n) => n.id) : []),
      hits: this.hits(),
      kindOfId: (id) => { const n = byId.get(id); return n ? recordKindOf(n) : null; },
    };
    this.state.update((s) => viewStep(s, event, ctx));
    const after = this.state().selection;
    this.speak(before, after);
    if (before && !after) this.leaveRightPanel(before);
    if (!before && after) this.openRightPanel();
  }

  /**
   * A selection begins: the right panel comes, and on a tab too narrow for both panels the left one becomes a rail (design 9.5). The scene is told the
   * width the panels leave it before it plans the selection (this runs inside the scene's own pick, before it applies it), so the plane is built
   * once for that width and the measure after the panels moved routes nothing again (Q-1115 S1: a second routing 3.9 s after a 120-type pick).
   * Under RIGHT_OVER_QUERY the right panel is drawn over the scene and takes none of its width. All of it from the width the tab last measured and
   * what the browser last said of the query: no layout and no window width is read in a pick.
   */
  private openRightPanel(): void {
    const folds = !this.rightCollapsed() && !this.leftCollapsed() && this.tooNarrowForBoth();
    const right = this.rightOver() ? 0 : this.rightCollapsed() ? RAIL_W : RIGHT_W;
    if (folds) this.leftCollapsed.set(true);
    if (!this.narrow()) this.scene()?.expectWidthChange((folds ? LEFT_W - RAIL_W : 0) - right);
  }

  /**
   * What the live region says after a step (design 9.3): a new selection by its name and its relationships, and nothing once the selection ends
   * (a region that kept the sentence would not change when the same item is chosen again, and a screen reader says only a change). It is
   * empty until the first selection. A step through the search's hits is NOT said here: the search's count is a status on both tabs and says
   * "hit n of m" itself, and saying it here too made a screen reader say every step twice.
   */
  private speak(before: Selection | null, after: Selection | null): void {
    const m = this.model();
    if (!after) this.live.set('');
    else if (m && !sameSelection(before, after)) {
      this.live.set(selectionSentence(after, m, (key, params) => {
        const p = (params ?? {}) as Record<string, unknown>, count = p['count'];
        return typeof count === 'number' ? this.livePlural(key, count, p) : this.say(key, p);
      }));
    }
  }

  /**
   * The live region's plural bases (selection-words.ts), each handed to `PluralText` as a literal, so the plural gate checks every form of each
   * in every language. A base not listed is a new sentence without its forms checked: it throws rather than being said as a key.
   */
  private livePlural(key: string, count: number, p: Record<string, unknown>): string {
    switch (key) {
      case 'brain.dataModel.live.type': return this.plural.text('brain.dataModel.live.type', count, p);
      case 'brain.dataModel.live.pair': return this.plural.text('brain.dataModel.live.pair', count, p);
      case 'brain.dataModel.live.kind': return this.plural.text('brain.dataModel.live.kind', count, p);
      default: throw new Error(`the live region has no plural base ${key}`);
    }
  }

  /**
   * Whether the tab is too narrow for both panels beside a scene of half its width. It is the tab's own width that counts, not the window's: the
   * page's sidebar stands beside the tab (220 px at 1600), so at 1280 with both panels open the scene was 0.404 of the tab (drive of 2026-12-11).
   * A tab with no laid-out width (not in the page yet) falls back to the window's.
   */
  private tooNarrowForBoth(): boolean {
    return (this.tabWidth || window.innerWidth) < BOTH_PANELS_FROM;
  }

  /**
   * The tab's own width as it last measured itself (`setHeight`, at each frame the layout moved it), 0 before then. Read in a pick it costs
   * nothing, where reading the layout in the click forced the page's style and layout there (Q-1115: 120 ms on 120 types, before the frame's own).
   */
  private tabWidth = 0;

  /** A panel's chevron: opening one on a tab too narrow for both panels makes the other a rail (design 9.5). */
  protected setCollapsed(side: 'left' | 'right', collapsed: boolean): void {
    (side === 'left' ? this.leftCollapsed : this.rightCollapsed).set(collapsed);
    if (collapsed || !this.tooNarrowForBoth()) return;
    if (side === 'left' && this.state().selection) this.rightCollapsed.set(true);
    if (side === 'right') this.leftCollapsed.set(true);
  }

  /** The right panel is about to close: a focus inside it goes to the box that was selected, or to the scene, never to the page's body. */
  private leaveRightPanel(was: Selection): void {
    const right = this.hostEl.querySelector('.dm-right'), active = document.activeElement;
    if (!right || !active || !right.contains(active)) return;
    this.focusBoxOf(was);
  }

  /**
   * The box `sel` names, or the scene when it names none (a line), takes the focus. On a phone the phone view's box does (a line's `a` end, the
   * centre it draws), or its picker once nothing is selected, since the drawing then goes.
   */
  private focusBoxOf(sel: Selection): void {
    const phone = this.narrow() ? this.phone() : undefined;
    if (phone) {
      if (this.state().selection) phone.focusBox(coreIdsOf(sel)[0] ?? '');
      else phone.focusPicker();
      return;
    }
    // the boxes are drawn on a canvas (Q-1118, V5): the keyboard list's item of the box takes the focus, and the canvas draws the ring there
    const id = sel.kind === 'pair' ? null : coreIdsOf(sel)[0] ?? null, list = this.srList();
    if (id !== null && list) {
      list.focusItem(id);
      // an item the list holds now has the focus; one it renders later takes it then (focusItem), and until then the scene holds it
      if (this.hostEl.querySelector('app-data-model-sr-list')?.contains(document.activeElement)) return;
    }
    this.focusScene();
  }

  /**
   * A name was picked inside a side panel. The pick re-renders that panel, and the button that had the focus may go with it (the list of busiest
   * types becomes the picked type's statistics, a line's relationships become a type's), which would leave the focus on the page's body. Once the
   * panel is drawn again, a focus that is gone moves to the panel's heading, or, when the pick folded the panel to a rail, to the new selection's box.
   */
  protected panelPick(side: 'left' | 'right', selection: Selection): void {
    const had = document.activeElement;
    const inside = !!had && !!this.hostEl.querySelector(`.dm-${side}`)?.contains(had);
    this.step({ type: 'pick', selection });
    if (!inside || !(had instanceof HTMLElement)) return;
    afterNextRender(() => {
      // on a phone the drawing stands above the panels: the pick scrolls it into view (vet C3)
      if (this.narrow()) this.phone()?.reveal();
      if (had.isConnected) return;
      const panel = this.hostEl.querySelector(`.dm-${side}`);
      const heading = panel && !panel.classList.contains('collapsed') ? panel.querySelector<HTMLElement>('h2') : null;
      if (heading) heading.focus({ preventScroll: true });
      else this.focusBoxOf(this.state().selection ?? selection);
    }, { injector: this.injector });
  }

  /** A model is read: no selection and the first hit; a new space also clears the switches and the search. */
  private loaded(spaceId: string): void {
    const sameSpace = spaceId === this.readSpace;
    this.readSpace = spaceId;
    if (!sameSpace) this.searchWait.clear();
    this.step({ type: 'loaded', sameSpace });
  }

  /** Enter in the search: a text still waiting runs first, then the current hit is selected. */
  protected enterHit(): void {
    this.searchWait.flush();
    this.step({ type: 'enter' });
  }

  /**
   * Reset view: every kind back on, the search cleared, no selection, then the camera back to the opening view. The right panel leaves the page
   * first (a change detection run now), so the scene measures the width it has without it before the camera moves (design 10.3).
   */
  protected resetView(): void {
    this.searchWait.clear();
    this.step({ type: 'reset' });
    this.cdr.detectChanges();
    this.scene()?.resetView();
  }

  /**
   * On a phone, and while a large space waits for its places, no scene listens for Escape: it leaves the selection here. Heard on the document, as
   * the scene hears it, since after a click on plain text the focus stands on nothing and the key never passes the tab.
   */
  @HostListener('document:keydown', ['$event'])
  onEscape(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || !(this.narrow() || !this.placing.ready()) || !this.state().selection || !keyIsFor(e, this.host.nativeElement)) return;
    e.preventDefault();
    this.step({ type: 'escape' });
  }

  /** Ctrl+F (Cmd+F) and "/" put the focus in the search while there is one; the browser's own find is then not opened. */
  @HostListener('keydown', ['$event'])
  onKeydown(e: KeyboardEvent): void {
    const box = this.searchBox();
    if (!box) return;
    const keys = { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, target: e.target as HTMLElement | null };
    if (!isFindKey(keys) && !isSearchKey(keys)) return;
    e.preventDefault();
    box.focus();
  }

  /** A box's name as the search reads it: a type by its name, a kind by its word in the reader's language. */
  private labelOf(n: SceneNode): string { return boxLabelOf(n, this.say); }

  /** The window changed: the height again, and the scene frames itself in it at the next frame, once however many resize events came. */
  @HostListener('window:resize')
  fit(): void { this.setHeight(); this.scene()?.measureSoon(); }

  /** Take the height from the tab's top (as the page stands unscrolled) to the window's bottom, less what the page puts below the tab. */
  private setHeight(): void {
    // a phone's page scrolls under the drawing and the panels: the tab takes no fixed height there (vet B6, C1)
    // (its width is then the window's, below both panels')
    if (this.narrow()) { this.host.nativeElement.style.height = ''; this.tabWidth = 0; return; }
    const el = this.host.nativeElement, box = el.getBoundingClientRect(), top = box.top + scrolledAbove(el);
    this.tabWidth = box.width;
    const height = `${Math.max(MIN_TAB_HEIGHT, Math.floor(window.innerHeight - top - spaceBelow(el)))}px`;
    if (el.style.height !== height) el.style.height = height;
  }
}

/** How far the page is scrolled above an element, the window's and every scrolling ancestor's: a scrolled page moves the top, not the room. */
function scrolledAbove(el: HTMLElement): number {
  let sum = window.scrollY;
  for (let p = el.parentElement; p; p = p.parentElement) sum += p.scrollTop;
  return sum;
}

/**
 * What the page puts below an element: its own bottom margin and the bottom padding, border and margin of every element that holds it. Read from
 * the styles, not from the page's scroll height, which a browser never reports below the window's height: a page shorter than the window would
 * read as having the whole rest of the window below the tab.
 */
function spaceBelow(el: HTMLElement): number {
  const px = (v: string): number => parseFloat(v) || 0;
  let sum = px(getComputedStyle(el).marginBottom);
  for (let p = el.parentElement; p; p = p.parentElement) {
    const s = getComputedStyle(p);
    sum += px(s.paddingBottom) + px(s.borderBottomWidth) + px(s.marginBottom);
  }
  return sum;
}
