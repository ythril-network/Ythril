import { Component, inject, signal, computed, OnInit, OnChanges, SimpleChanges, Input, Output, EventEmitter } from '@angular/core';
import { outputFromObservable, toObservable } from '@angular/core/rxjs-interop';
import { filter } from 'rxjs';
import { FormsModule } from '@angular/forms';
import { DuplicateRecord, ContradictionRecord } from '../../core/api.types';
import { DuplicatesApi } from '../../core/duplicates-api.service';
import type { CollectionTab } from './brain-tabs';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { SummaryStripComponent } from '../../shared/summary-strip.component';
import { StatusPillComponent } from '../../shared/status-pill.component';
import { RelativeTimeComponent } from '../../shared/relative-time.component';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { ToastService } from '../../core/toast.service';
import { ConfirmDialogService } from '../../core/confirm-dialog.service';
import { refusalText } from '../../core/refusal-text';
import { MergeRefusals } from './merge-refusals';
import { PluralText } from '../../core/plural-text.service';
import { ReviewForksPanelComponent } from './review-forks-panel.component';
import { ReviewForksState } from './review-forks-state';
import { ReviewUnconvertedPanelComponent } from './review-unconverted-panel.component';
import { ReviewUnconvertedState } from './review-unconverted-state';
import { ActivatedRoute } from '@angular/router';
import { FORK_KINDS, type ForkKind } from '../../core/forks.types';
import { ReviewCompletenessState } from './review-completeness-state';
import { ReviewContradictionsPanelComponent } from './review-contradictions-panel.component';
import { ReviewContradictionsState } from './review-contradictions-state';
import { scorePct, scoreVariant, duplicatesSummaryOf } from './review-score';
import { duplicatesScanNotices } from './review-scan-notices';

@Component({
  selector: 'app-review-tab',
  standalone: true,
  imports: [FormsModule, PhIconComponent, TranslocoPipe, SummaryStripComponent, StatusPillComponent, RelativeTimeComponent, ReviewForksPanelComponent, ReviewContradictionsPanelComponent, ReviewUnconvertedPanelComponent],
  providers: [ReviewForksState, ReviewCompletenessState, ReviewContradictionsState, ReviewUnconvertedState],
  styles: [`
    .page-title { margin: 0 0 4px; font-size: 18px; }
    .intro { color: var(--text-muted); font-size: 13px; margin: 0 0 16px; }
    .strip-ctl { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .strip-ctl select { font-size: 13px; padding: 4px 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-primary); color: var(--text-primary); }
    .dup-search { display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-primary); color: var(--text-muted); }
    .dup-search input { border: 0; background: transparent; color: var(--text-primary); font-size: 13px; outline: none; width: 150px; }

    .dup-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 12px; margin-top: 16px; }
    .dup-card { border: 1px solid var(--border); border-radius: 10px; background: var(--bg-surface); padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
    .dup-card-h { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; }
    .dup-type { color: var(--text-secondary); font-family: var(--font-mono); font-size: 11px; }
    .dup-when { color: var(--text-muted); font-size: 11px; margin-left: auto; }

    .conf { display: inline-flex; align-items: center; gap: 6px; }
    .conf-track { width: 54px; height: 6px; border-radius: 3px; background: var(--bg-elevated); overflow: hidden; }
    .conf-fill { height: 100%; border-radius: 3px; transition: width .3s ease; }
    .conf-fill.high { background: var(--accent); }
    .conf-fill.mid  { background: var(--info); }
    .conf-fill.low  { background: var(--text-muted); }
    .conf-pct { font-size: 11px; font-variant-numeric: tabular-nums; color: var(--text-secondary); }

    .dup-refusal { display: flex; gap: 8px; align-items: flex-start; margin: 8px 0 0; font-size: 13px; }
    .dup-refusal-body { flex: 1; min-width: 0; }
    .dup-refusal p { margin: 0; overflow-wrap: anywhere; }
    .dup-refusal-head { font-weight: 600; }
    .dup-refusal ul { margin: 4px 0 0; padding-inline-start: 18px; }
    .dup-refusal-close { background: none; border: none; color: inherit; cursor: pointer; padding: 2px; line-height: 1; flex-shrink: 0; }
    .dup-ab { display: grid; grid-template-columns: 1fr auto 1fr; gap: 8px; align-items: stretch; }
    .dup-rec { border: 1px solid var(--border-muted); border-radius: 8px; padding: 8px 9px; background: var(--bg-primary); min-width: 0; }
    .dup-rec-l { font-size: 10px; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: .06em; margin-bottom: 3px; }
    .dup-rec-txt { font-size: 12px; white-space: pre-wrap; word-break: break-word; color: var(--text-primary); }
    .dup-rec.b .dup-rec-txt { color: var(--text-secondary); }
    .dup-vs { display: flex; align-items: center; color: var(--text-muted); font-size: 11px; font-style: italic; }

    .dup-actions { display: flex; gap: 8px; justify-content: flex-end; align-items: center; flex-wrap: wrap; }
    .dup-resolved { font-size: 12px; color: var(--success); text-align: right; }

    /* Record-type filter — sits under the sub-tabs because it applies to whichever one is open. */
    .type-filter { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 12px 0 0; font-size: 13px; }
    .type-filter label { color: var(--text-muted); font-size: 12px; }
    /* width/flex are explicit: a global full-width rule on select otherwise stretches this across the
       whole page and pushes the label onto its own line. */
    .type-filter select { font-size: 13px; padding: 4px 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-primary); color: var(--text-primary); width: auto; min-width: 140px; flex: 0 0 auto; }
    .cap-note { font-size: 11px; color: var(--warning); }

    /* Suggestions. Reuses .dup-card wholesale — a finding is a finding, and a second card language
       would make the same queue look like two products. */
    .sug-score { display: flex; align-items: baseline; gap: 10px; margin: 16px 0 4px; }
    .sug-score-v { font-size: 26px; font-weight: 700; font-family: var(--font-mono, monospace);
      font-variant-numeric: tabular-nums; line-height: 1; }
    .sug-score-v.good { color: var(--success); } .sug-score-v.mid { color: var(--warning); } .sug-score-v.bad { color: var(--error); }
    .sug-score-l { font-size: 12.5px; color: var(--text-secondary); }
    .sug-body { display: flex; flex-direction: column; gap: 7px; }
    .sug-title { font-size: 13.5px; font-weight: 600; color: var(--text-primary); }
    .sug-why { font-size: 12px; color: var(--text-secondary); line-height: 1.45; }
    .sug-samples { list-style: none; margin: 2px 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 5px; }
    .sug-samples li { font-family: var(--font-mono, monospace); font-size: 11px; padding: 2px 7px;
      border-radius: 999px; background: var(--bg-elevated); border: 1px solid var(--border-muted);
      color: var(--text-primary); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .sug-more { font-size: 11px; color: var(--text-muted); }
    .sug-passing { margin-top: 18px; font-size: 12.5px; color: var(--text-secondary); }
    .sug-passing summary { cursor: pointer; }
    .sug-passing ul { list-style: none; margin: 9px 0 0; padding: 0; display: flex; flex-direction: column; gap: 5px; }
    .sug-passing li { display: flex; align-items: flex-start; gap: 7px; }
    .sug-passing ph-icon { color: var(--success); flex: none; margin-top: 2px; }
  `],
  template: `
    @if (isView) {
      <!-- Duplicate pairs are a space's, decided by merges and dismissals a personal view never makes; Brain does not offer this tab on a view. -->
      <p class="intro" role="status">{{ 'views.notAvailable' | transloco }}</p>
    } @else {
    <h2 class="page-title">{{ 'review.title' | transloco }}</h2>

    <!-- Sub-tabs, not a compact toggle: this is the space's record-QA queue and it will grow past two
         views (contradictions now, orphans / schema violations later). A full tab strip keeps them all
         discoverable and reuses the same affordance as every other tab in the app, rather than hiding
         the second view behind a control people have to notice. -->
    <nav class="tabs" role="tablist" [attr.aria-label]="'review.title' | transloco">
      @for (t of SUBTABS; track t) {
        <button class="tab" type="button" role="tab" [class.active]="sub() === t"
          [attr.aria-selected]="sub() === t" [attr.id]="'review-tab-' + t"
          [attr.aria-controls]="'review-panel-' + t" (click)="sub.set(t)">
          {{ (t === 'forks' ? 'brain.review.forks.tab' : t === 'unconverted' ? 'brain.review.unconverted.tab' : 'review.sub.' + t) | transloco }}
          @if (t === 'forks' && (forksState.total() ?? 0) > 0) { <span class="badge badge-gray">{{ forksState.total() }}</span> }
          @if (t === 'unconverted' && unconvState.badgeText(); as open) { <span class="badge badge-gray">{{ open }}</span> }
        </button>
      }
    </nav>

    <!-- Record-TYPE filter, shared by both sub-tabs. The tabs are kinds of finding; this is the record
         type. Keeping them as separate axes is what avoids a duplicates×type / contradictions×type matrix.
         Only shown when the loaded rows actually span more than one type — a control with one real choice
         is noise. -->
    @if (showTypeFilter()) {
      <div class="type-filter">
        <label [attr.for]="'review-type-filter'">{{ 'review.typeFilter.label' | transloco }}</label>
        <select id="review-type-filter" [ngModel]="typeFilter()" (ngModelChange)="typeFilter.set($event)"
          [attr.aria-label]="'review.typeFilter.label' | transloco">
          <option value="all">{{ 'review.typeFilter.all' | transloco }}</option>
          @for (t of typeOptions(); track t) {
            <option [value]="t">{{ t }}</option>
          }
        </select>
        <!-- The lists are capped server-side with no pagination, so a filter over them can only ever mean
             "…among the first 500". Saying so beats letting the filter imply completeness. -->
        @if (listCapped()) {
          <span class="cap-note">{{ 'review.typeFilter.capped' | transloco }}</span>
        }
      </div>
    }

    @if (sub() === 'suggestions') {
      <section role="tabpanel" id="review-panel-suggestions" aria-labelledby="review-tab-suggestions">
        <p class="intro">{{ 'review.suggestions.intro' | transloco }}</p>

        @if (completeness.loading()) {
          <div class="loading-overlay"><span class="spinner"></span></div>
        } @else if (completeness.error()) {
          <!-- Never render a failed load as a clean space: "nothing to fix" and "we could not look" are
               opposite answers and must not share a screen. -->
          <div class="alert alert-warning" style="margin-top:16px;">{{ 'review.suggestions.loadError' | transloco }}</div>
        } @else {
          @if (completeness.score(); as score) {
            <div class="sug-score">
              <span class="sug-score-v" [class.good]="score >= 85" [class.mid]="score >= 60 && score < 85" [class.bad]="score < 60">{{ score }}%</span>
              <span class="sug-score-l">{{ scoreLabelText(completeness.checks().length) }}</span>
            </div>
          }

          @if (completeness.failing().length) {
            <div class="dup-grid">
              @for (c of completeness.failing(); track c.id + c.scope) {
                <div class="dup-card">
                  <div class="dup-card-h">
                    <app-status-pill [variant]="c.severity === 'warn' ? 'warn' : 'off'">{{ 'review.suggestions.severity.' + c.severity | transloco }}</app-status-pill>
                    <span class="dup-type">{{ 'brain.overview.comp.scope.' + c.scope | transloco }}</span>
                    <span class="dup-when">{{ 'review.suggestions.pointsLost' | transloco: { lost: (c.weight - c.earned).toFixed(1), weight: c.weight } }}</span>
                  </div>

                  <div class="sug-body">
                    <div class="sug-title">{{ 'brain.overview.comp.check.' + c.id | transloco: { affected: c.affected, total: c.total, scope: ('brain.overview.comp.scope.' + c.scope | transloco) } }}</div>
                    <div class="sug-why">{{ 'review.suggestions.why.' + c.id | transloco }}</div>
                    <div class="conf">
                      <span class="conf-track"><span class="conf-fill" [class]="scoreVariant(c.earned / c.weight)" [style.width.%]="completeness.earnedPct(c)"></span></span>
                      <span class="conf-pct">{{ completeness.earnedPct(c) }}%</span>
                    </div>

                    @if (c.sample.length) {
                      <ul class="sug-samples">
                        @for (s of c.sample; track s) {
                          <li [title]="s">{{ completeness.sampleLabel(c, s) }}</li>
                        }
                      </ul>
                      @if (c.affected > c.sample.length) {
                        <!-- The sample is capped server-side. Say so rather than letting five entries
                             read as the whole finding. -->
                        <div class="sug-more">{{ 'review.suggestions.andMore' | transloco: { more: c.affected - c.sample.length } }}</div>
                      }
                    }
                  </div>

                  @if (c.targetTab; as tab) {
                    <div class="dup-actions">
                      <button class="btn btn-sm btn-secondary sug-go" type="button" (click)="openTab.emit(tab)">
                        {{ 'review.suggestions.open' | transloco: { tab: ('brain.tab.' + tab | transloco) } }}
                      </button>
                    </div>
                  }
                </div>
              }
            </div>
          } @else if (completeness.checks().length) {
            <div class="empty-state">
              <div class="empty-state-icon"><ph-icon name="check-circle" [size]="48"/></div>
              <h3>{{ 'review.suggestions.clean.title' | transloco }}</h3>
              <p>{{ 'review.suggestions.clean.body' | transloco }}</p>
            </div>
          } @else {
            <!-- No check applied at all. Not a perfect space — an unmeasurable one. -->
            <div class="empty-state">
              <div class="empty-state-icon"><ph-icon name="info" [size]="48"/></div>
              <h3>{{ 'review.suggestions.none.title' | transloco }}</h3>
              <p>{{ 'review.suggestions.none.body' | transloco }}</p>
            </div>
          }

          @if (completeness.passing().length) {
            <details class="sug-passing">
              <summary>{{ passingText(completeness.passing().length) }}</summary>
              <ul>
                @for (c of completeness.passing(); track c.id + c.scope) {
                  <li><ph-icon name="check-circle" [size]="13"/>{{ 'brain.overview.comp.check.' + c.id | transloco: { affected: c.affected, total: c.total, scope: ('brain.overview.comp.scope.' + c.scope | transloco) } }}</li>
                }
              </ul>
            </details>
          }

          @if (completeness.truncated()) {
            <div class="cap-note" style="margin-top:12px;">{{ 'brain.overview.comp.truncated' | transloco }}</div>
          }
        }
      </section>
    } @else if (sub() === 'contradictions') {
      <app-review-contradictions-panel [spaceId]="spaceId" [state]="conState" [rows]="conFilteredRows()"
                                       [query]="query()" (queryChange)="query.set($event)" [typeFilter]="typeFilter()" />
    } @else if (sub() === 'forks') {
      <app-review-forks-panel [spaceId]="spaceId" [state]="forksState" />
    } @else if (sub() === 'unconverted') {
      <app-review-unconverted-panel [spaceId]="spaceId" [state]="unconvState" />
    } @else {
    <section role="tabpanel" id="review-panel-duplicates" aria-labelledby="review-tab-duplicates">
    <p class="intro">{{ 'duplicates.intro' | transloco }}</p>

    <app-summary-strip [items]="summaryItems()">
      <div class="strip-ctl">
        <label class="dup-search">
          <ph-icon name="magnifying-glass" [size]="14"/>
          <input type="search" [ngModel]="query()" (ngModelChange)="query.set($event)"
            [placeholder]="'duplicates.searchPlaceholder' | transloco"
            [attr.aria-label]="'duplicates.searchPlaceholder' | transloco" />
        </label>
        <select [(ngModel)]="statusFilter" (change)="load()" [attr.aria-label]="'duplicates.statusFilterAria' | transloco">
          <option value="open">{{ 'duplicates.status.open' | transloco }}</option>
          <option value="dismissed">{{ 'duplicates.status.dismissed' | transloco }}</option>
          <option value="all">{{ 'duplicates.status.all' | transloco }}</option>
        </select>
        <button class="btn btn-sm btn-secondary" (click)="scan()" [disabled]="scanning()">
          @if (scanning()) { <span class="spinner" style="width:12px;height:12px;border-width:2px;"></span> }
          {{ 'duplicates.scanNow' | transloco }}
        </button>
      </div>
    </app-summary-strip>

    @if (loading()) {
      <div class="loading-overlay"><span class="spinner"></span></div>
    } @else if (error()) {
      <div class="alert alert-warning" style="margin-top:16px;">{{ 'duplicates.loadError' | transloco }}</div>
    } @else if (filteredRows().length === 0) {
      <div class="empty-state">
        <div class="empty-state-icon"><ph-icon name="check-circle" [size]="48"/></div>
        @if (query().trim() && rows().length) {
          <h3>{{ 'duplicates.noMatches.title' | transloco }}</h3>
          <p>{{ 'duplicates.noMatches.body' | transloco }}</p>
        } @else if (typeFilter() !== 'all' && rows().length) {
          <!-- The queue is not empty, this filter is — a distinction "nothing to review" would hide. -->
          <h3>{{ 'review.typeFilter.noneOfType' | transloco }}</h3>
          <p>{{ 'review.typeFilter.noneOfTypeBody' | transloco }}</p>
        } @else {
          <h3>{{ 'duplicates.empty.title' | transloco }}</h3>
          <p>{{ 'duplicates.empty.body' | transloco }}</p>
        }
      </div>
    } @else {
      <div class="dup-grid">
        @for (d of filteredRows(); track d.id) {
          <div class="dup-card">
            <div class="dup-card-h">
              <span class="dup-type">{{ d.type }}</span>
              <span class="conf" [attr.title]="'duplicates.confidence' | transloco">
                <span class="conf-track"><span class="conf-fill" [class]="scoreVariant(d.score)" [style.width.%]="scorePct(d.score)"></span></span>
                <span class="conf-pct">{{ scorePct(d.score) }}%</span>
              </span>
              @if (d.status !== 'open') {
                <app-status-pill [variant]="d.status === 'resolved' ? 'ok' : 'off'">{{ ('duplicates.status.' + d.status) | transloco }}</app-status-pill>
              }
              <span class="dup-when"><app-relative-time [value]="d.detectedAt"/></span>
            </div>

            <div class="dup-ab">
              <div class="dup-rec">
                <div class="dup-rec-l">{{ 'duplicates.table.recordA' | transloco }}</div>
                <div class="dup-rec-txt">{{ d.aSummary }}</div>
              </div>
              <div class="dup-vs">{{ 'duplicates.vs' | transloco }}</div>
              <div class="dup-rec b">
                <div class="dup-rec-l">{{ 'duplicates.table.recordB' | transloco }}</div>
                <div class="dup-rec-txt">{{ d.bSummary }}</div>
              </div>
            </div>

            @if (mergeRefusals()[d.id]; as refusal) {
              <!-- A refused merge is about ONE pair in a list the reviewer is working down, and what it says (which keys the merge
                   would bring in) is what they have to act on: so it is a row that stays until dismissed, not a toast. -->
              <div class="alert alert-error dup-refusal" role="alert" data-testid="merge-refusal">
                <div class="dup-refusal-body">
                  <p class="dup-refusal-head">{{ 'duplicates.mergeRefused' | transloco: { a: d.aSummary, b: d.bSummary } }}</p>
                  @if (refusal.rows.length) {
                    <ul>
                      @for (row of refusal.rows; track $index) { <li> {{ row.text }} </li> }
                    </ul>
                    @if (refusal.more) { <p class="dup-refusal-more"> {{ refusal.more }} </p> }
                  } @else {
                    <p>{{ refusal.text }}</p>
                  }
                </div>
                <button type="button" class="dup-refusal-close" data-testid="merge-refusal-dismiss"
                  [attr.aria-label]="'duplicates.mergeRefusedDismiss' | transloco: { a: d.aSummary, b: d.bSummary }" [attr.title]="'duplicates.mergeRefusedDismiss' | transloco: { a: d.aSummary, b: d.bSummary }"
                  (click)="dismissMergeRefusal(d)"><ph-icon name="x" [size]="14"/></button>
              </div>
            }

            @if (d.status === 'resolved') {
              @if (d.resolution) {
                <div class="dup-resolved">{{ ('duplicates.resolution.' + d.resolution) | transloco }}</div>
              }
            } @else if (d.status === 'dismissed') {
              <!-- A dismissed pair resurfaces on its own only if its content materially changes; this is
                   the manual way to bring it back for review sooner. -->
              <div class="dup-actions">
                <button class="btn btn-sm btn-secondary" (click)="reopen(d)" [disabled]="busy() === d.id">
                  <ph-icon name="arrows-clockwise" [size]="14" style="margin-right:4px;vertical-align:-2px;"/>{{ 'duplicates.reRate' | transloco }}
                </button>
              </div>
            } @else {
              <div class="dup-actions">
                @if (d.type === 'entity') {
                  <button class="btn btn-sm btn-primary" (click)="merge(d)" [disabled]="busy() === d.id">{{ 'duplicates.merge' | transloco }}</button>
                }
                <button class="btn btn-sm btn-secondary" (click)="dismiss(d)" [disabled]="busy() === d.id">
                  <ph-icon name="x" [size]="14" style="margin-right:4px;vertical-align:-2px;"/>{{ 'duplicates.dismiss' | transloco }}
                </button>
              </div>
            }
          </div>
        }
      </div>
    }
    </section>
    }
    }
  `,
})
export class ReviewTabComponent implements OnInit, OnChanges {
  /** Sub-views of the space's record-QA queue. Ordered as a reviewer meets them. */
  readonly SUBTABS = ['duplicates', 'contradictions', 'suggestions', 'forks', 'unconverted'] as const;
  readonly sub = signal<'duplicates' | 'contradictions' | 'suggestions' | 'forks' | 'unconverted'>('duplicates');
  /** The Forks section's rows, page and last refusal (bundle-81); provided per tab, read by the forks panel. */
  protected readonly forksState = inject(ReviewForksState);
  /** The Unconverted section's records, counts, filters and acts (bundle-285): provided per tab, read by its panel and by the tab's badge. */
  protected readonly unconvState = inject(ReviewUnconvertedState);
  /** The Suggestions sub-tab's report (the space's completeness, samples in words); provided per tab, read by the template. */
  protected readonly completeness = inject(ReviewCompletenessState);
  /** The Contradictions section's list, actions and scan (Q-391); provided per tab, read by the contradictions panel. */
  readonly conState = inject(ReviewContradictionsState);

  /** The space's completeness tab jumps back into the Brain's own tabs; the shell owns that switch. */
  @Output() openTab = new EventEmitter<CollectionTab>();
  /**
   * The Unconverted section's open count, with its space, after every list answer of its state (`openRead`): the page's own Review tab shows it,
   * so a dismiss, a bulk dismiss or a run's records move that count too, with no read of the page's own (S12, Q-939).
   */
  readonly unconvertedOpen = outputFromObservable(toObservable(this.unconvState.openRead).pipe(filter(read => read !== null)));

  /** The space being reviewed. Required: this view is per-space now, never instance-wide. */
  @Input({ required: true }) spaceId = '';
  /** THE flag, from the page: the space is a personal view, which never writes (`injectIsView`). */
  @Input() isView = false;

  private duplicatesApi = inject(DuplicatesApi);
  private transloco = inject(TranslocoService);
  private readonly plural = inject(PluralText);

  /** The suggestions panel's two counted sentences, each in the plural form the reader's language uses for its count. */
  protected scoreLabelText(count: number): string {
    return this.plural.text('review.suggestions.scoreLabel', count);
  }
  protected passingText(count: number): string {
    return this.plural.text('review.suggestions.passing', count);
  }
  private toast = inject(ToastService);
  private confirmDialog = inject(ConfirmDialogService);

  loading = signal(true);
  error = signal(false);
  scanning = signal(false);
  busy = signal<string | null>(null);

  /** The refusals of merges, by duplicate pair id, held as the answers they were (`merge-refusals.ts`). */
  private readonly mergeFailures = new MergeRefusals(this.transloco);
  readonly mergeRefusals = this.mergeFailures.views;
  dismissMergeRefusal(d: DuplicateRecord): void { this.mergeFailures.set(d.id, null); }
  rows = signal<DuplicateRecord[]>([]);
  statusFilter: 'open' | 'dismissed' | 'all' = 'open';
  /** Free-text filter over the loaded list — a dismissed pile can grow large, so it is searchable. */
  query = signal('');

  /**
   * Record-type filter, shared by BOTH sub-tabs.
   *
   * The sub-tabs are kinds of FINDING (duplicates vs contradictions); this is the record TYPE. They are
   * orthogonal, which is exactly why type is not a third and fourth tab — that would produce a matrix
   * (duplicates×memory, contradictions×chrono, …) that grows badly. Sharing one signal across both panels
   * means "I am looking at chrono findings" survives a tab switch, rather than the filter silently meaning
   * something different on each side.
   */
  typeFilter = signal<string>('all');

  /**
   * The types actually present in the current sub-tab's loaded rows, so the control never offers a choice
   * that can only ever yield nothing. Derived from the UNFILTERED rows — deriving from the filtered list
   * would make every other option vanish the moment one was picked.
   */
  availableTypes = computed<string[]>(() => {
    const list: Array<{ type: string }> = this.sub() === 'contradictions' ? this.conState.rows() : this.rows();
    return [...new Set(list.map(r => r.type))].sort();
  });

  /**
   * Whether to render the control.
   *
   * Normally hidden when the queue is all one type — a filter with a single real choice is noise. But it
   * MUST stay visible whenever a filter is actually applied, even if this tab has one type or none: the
   * signal is shared across both sub-tabs, so filtering Duplicates to `memory` and switching to
   * Contradictions would otherwise hide the control while it was still constraining the list, leaving an
   * empty view and no way to clear it. Never hide a control that is currently narrowing what is on screen.
   */
  showTypeFilter = computed(() =>
    // Suggestions are not record findings — they are findings about the SCHEMA and the space, so a
    // record-type filter has nothing to narrow there. Showing it would imply the list is filtered when
    // it is not, which is the same lie as hiding an active filter.
    // Forks are not duplicates or contradictions either: they are facts, and the filter's types come from the two lists it narrows.
    // Unconverted records have a type filter of their own (the types that have open items, from the server's counts).
    this.sub() !== 'suggestions' && this.sub() !== 'forks' && this.sub() !== 'unconverted' && (this.availableTypes().length > 1 || this.typeFilter() !== 'all'));

  /**
   * The options to render: the types present here, plus the active filter if this tab has none of them.
   *
   * Without that union the `<select>` would hold a value with no matching `<option>` after a tab switch and
   * render blank — the control would look unset while still filtering the list.
   */
  typeOptions = computed<string[]>(() => {
    const types = this.availableTypes();
    const active = this.typeFilter();
    return active !== 'all' && !types.includes(active) ? [...types, active].sort() : types;
  });

  /** The list actually shown: the loaded rows narrowed by the search box (summaries, type, space). */
  filteredRows = computed<DuplicateRecord[]>(() => {
    const q = this.query().trim().toLowerCase();
    const type = this.typeFilter();
    let list = this.rows();
    if (type !== 'all') list = list.filter(r => r.type === type);
    if (!q) return list;
    return list.filter(r =>
      `${r.aSummary} ${r.bSummary} ${r.type} ${r.spaceId}`.toLowerCase().includes(q));
  });

  /**
   * Contradictions narrowed by the shared type filter and the shared search box.
   *
   * `query` is shared with Duplicates on purpose, exactly as `typeFilter` is: both are questions about
   * WHICH RECORDS, not about which kind of finding, so "I am looking at the Vault records" should survive
   * a tab switch. The status filters are NOT shared — contradictions have a `resolved` pile and duplicates
   * do not, so one control would have to offer an option that means nothing on one side.
   *
   * The searched text includes the disagreeing field values, which is what a reviewer actually remembers
   * about a structured finding — "the one about `region`" — and it is not in either summary.
   */
  conFilteredRows = computed<ContradictionRecord[]>(() => {
    const q = this.query().trim().toLowerCase();
    const type = this.typeFilter();
    let list = this.conState.rows();
    if (type !== 'all') list = list.filter(r => r.type === type);
    if (!q) return list;
    return list.filter(r => {
      const fields = (r.fields ?? []).map(f => `${f.key} ${f.aValue} ${f.bValue}`).join(' ');
      return `${r.aSummary} ${r.bSummary} ${r.type} ${r.spaceId} ${fields}`.toLowerCase().includes(q);
    });
  });

  /**
   * True when the server's per-space cap was reached, so the list on screen is not the whole story.
   *
   * Both list endpoints return a capped set (500 per space) with no pagination. Filtering a truncated set
   * client-side would quietly under-report while looking authoritative — the filter would imply "these are
   * all the chrono findings" when it can only mean "these are the chrono findings among the first 500".
   * Say so rather than adding pagination as a side quest.
   */
  private static readonly SERVER_CAP = 500;
  listCapped = computed(() =>
    (this.sub() === 'contradictions' ? this.conState.rows() : this.rows()).length >= ReviewTabComponent.SERVER_CAP);

  /** Operator-first rollup atop the list: how many still need attention + how strong the matches are. */
  summaryItems = duplicatesSummaryOf(this.rows, this.filteredRows);

  protected readonly scorePct = scorePct;
  protected readonly scoreVariant = scoreVariant;

  /** The link a fork row's marker makes (`?section=forks&forkKind=<kind>`); absent where the tab is hosted without a router. */
  private readonly route = inject(ActivatedRoute, { optional: true });

  /**
   * Open on what a link asked for: a fork row's marker in a Brain list links here with the section and the row's kind (`shared/fork-marker.component`). Read once,
   * when the tab opens; a kind that is not one the server lists is ignored rather than trusted, so a hand-edited URL lands on the default section.
   */
  private openAsLinked(): void {
    const qp = this.route?.snapshot.queryParamMap;
    if (qp?.get('section') === 'unconverted') { this.sub.set('unconverted'); return; }
    if (qp?.get('section') !== 'forks') return;
    this.sub.set('forks');
    const kind = qp.get('forkKind');
    if (kind !== null && (FORK_KINDS as readonly string[]).includes(kind)) this.forksState.kind.set(kind as ForkKind);
  }

  ngOnInit(): void { if (!this.isView) { this.openAsLinked(); this.load(); this.conState.load(this.spaceId); this.completeness.load(this.spaceId); this.forksState.load(this.spaceId); this.unconvState.open(this.spaceId); } }
  /** Switching space in the Brain re-points this tab rather than leaving another space's pairs on screen. A view reads none of it. */
  ngOnChanges(ch: SimpleChanges): void {
    if (ch['spaceId'] && !ch['spaceId'].firstChange && !this.isView) { this.load(); this.conState.load(this.spaceId); this.completeness.load(this.spaceId); this.forksState.load(this.spaceId); this.unconvState.open(this.spaceId); }
  }

  load(): void {
    this.loading.set(true);
    this.error.set(false);
    this.duplicatesApi.listDuplicates(this.statusFilter, this.spaceId).subscribe({
      next: ({ duplicates }) => { this.rows.set(duplicates); this.loading.set(false); },
      error: () => { this.error.set(true); this.loading.set(false); },
    });
  }

  scan(): void {
    this.scanning.set(true);
    this.duplicatesApi.scanDuplicates(this.spaceId).subscribe({
      // The tab scans ONE space, so a space the scan could not scan (Q-381) or a type held for an index that was not ready (Q-697) is the whole scan:
      // a `200` that names either must not read as done (`duplicatesScanNotices`).
      next: (r) => { this.scanning.set(false); for (const key of duplicatesScanNotices(r)) this.toast.error(this.transloco.translate(key)); this.load(); },
      error: (e) => {
        this.scanning.set(false);
        this.toast.error(this.transloco.translate(e?.status === 403 ? 'duplicates.scanForbidden' : 'duplicates.scanError'));
      },
    });
  }

  async dismiss(d: DuplicateRecord): Promise<void> {
    // Guarded: dismissing hides the pair from the open list, so confirm before discarding it (U8).
    const ok = await this.confirmDialog.confirm({
      title: this.transloco.translate('duplicates.confirmDismissTitle'),
      message: this.transloco.translate('duplicates.confirmDismiss'),
      confirmLabel: this.transloco.translate('duplicates.dismiss'),
    });
    if (!ok) return;
    this.busy.set(d.id);
    this.duplicatesApi.dismissDuplicate(d.id).subscribe({
      next: () => { this.rows.update(list => this.statusFilter === 'open' ? list.filter(x => x.id !== d.id) : list.map(x => x.id === d.id ? { ...x, status: 'dismissed' } : x)); this.busy.set(null); },
      error: (e) => { this.busy.set(null); this.toast.error(refusalText(this.transloco, e, 'duplicates.dismissError')); },
    });
  }

  async reopen(d: DuplicateRecord): Promise<void> {
    // Re-rating is the deliberate counterpart to a sticky dismissal — no confirm needed, it only
    // moves the pair back onto the review list (nothing is destroyed).
    this.busy.set(d.id);
    this.duplicatesApi.reopenDuplicate(d.id).subscribe({
      next: () => {
        // In the dismissed view the pair no longer belongs; in the "all" view it flips back to open.
        this.rows.update(list => this.statusFilter === 'dismissed'
          ? list.filter(x => x.id !== d.id)
          : list.map(x => x.id === d.id ? { ...x, status: 'open' } : x));
        this.busy.set(null);
        this.toast.success(this.transloco.translate('duplicates.reRateDone'));
      },
      error: (e) => { this.busy.set(null); this.toast.error(refusalText(this.transloco, e, 'duplicates.reRateError')); },
    });
  }

  async merge(d: DuplicateRecord): Promise<void> {
    const ok = await this.confirmDialog.confirm({
      title: this.transloco.translate('duplicates.confirmMergeTitle'),
      message: this.transloco.translate('duplicates.confirmMerge'),
      confirmLabel: this.transloco.translate('duplicates.mergeButton'),
    });
    if (!ok) return;
    this.busy.set(d.id);
    this.mergeFailures.set(d.id, null);
    this.duplicatesApi.mergeDuplicate(d.id).subscribe({
      next: () => { this.rows.update(list => list.filter(x => x.id !== d.id)); this.busy.set(null); },
      error: (e) => { this.busy.set(null); this.mergeFailures.set(d.id, e); },
    });
  }
}
