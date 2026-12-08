import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { ErrorStateComponent } from '../../shared/error-state.component';
import { SummaryStripComponent, SummaryItem } from '../../shared/summary-strip.component';
import { StatusPillComponent } from '../../shared/status-pill.component';
import { InstantComponent } from '../../shared/instant.component';
import { HscrollTopDirective } from '../../shared/hscroll-top.directive';
import { PILL_CHIP_STYLES } from '../../shared/chip.styles';
import { InstantPipe } from '../../core/date-format.service';
import { toEpochMs } from '../../core/date-format';
import { pageTranslator } from '../../core/page-translator';
import { PluralText } from '../../core/plural-text.service';
import type { WebhookCatalogue, WebhookStats, WebhookSubscription } from '../../core/webhook.types';
import type { PickerOption } from './webhook-multi-picker.component';
import { WebhookSlotStripComponent } from './webhook-slot-strip.component';
import { visibleRows, type DateSortKey, type WebhookRow } from './webhook-view';

/** HTTP statuses from this one up are a refusal; 0 is no answer at all. */
const FIRST_REFUSAL_STATUS = 400;

/**
 * The overview of Settings -> Webhooks (Q-149, mockup v9, after the Tokens page's rules): one row per subscription, opened in the editor
 * by a click or by Enter; glyph-only actions (test, delivery log, delete), each named for its endpoint; the events as a slot strip
 * coloured by the last day of deliveries; where the events come from as chips (package glyph for a space, link glyph for a network,
 * "all" when the list is empty); a status filter and the two dates sortable; the counts in a summary strip at the bottom.
 */
@Component({
  selector: 'app-webhooks-overview',
  standalone: true,
  imports: [TranslocoPipe, PhIconComponent, ErrorStateComponent, SummaryStripComponent, StatusPillComponent, InstantComponent,
            HscrollTopDirective, InstantPipe, WebhookSlotStripComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [PILL_CHIP_STYLES, `
    .warn { display:flex; gap:12px; align-items:center; justify-content:space-between; flex-wrap:wrap; margin:0 0 10px; }
    .url-cell { font-family:var(--font-mono); font-size:12px; word-break:break-all; max-width:320px; }
    th .filter { display:block; margin-top:5px; width:100%; font-size:12px; padding:3px 7px; }
    th .sort { background:none; border:0; color:inherit; font:inherit; cursor:pointer; padding:0; display:inline-flex; gap:4px; align-items:center; }
    th .sort-dir { color:var(--accent); font-size:11px; }
    tbody tr[data-testid=webhook-row] { cursor:pointer; }
    tbody tr[data-testid=webhook-row]:hover td { background:var(--bg-surface); }
    .from { display:flex; flex-wrap:wrap; gap:4px; }
    .from .chip-pill { font-size:11px; padding:0 8px; }
    .when { color:var(--text-muted); font-size:12px; white-space:nowrap; }
    .bad { color:var(--danger); }
    .muted { color:var(--text-muted); font-size:11px; }
    .row-actions { display:flex; gap:2px; justify-content:flex-end; flex-wrap:nowrap; }
    .legend { display:flex; gap:14px; flex-wrap:wrap; font-size:12px; color:var(--text-muted); padding:10px 4px; }
    .legend span { display:inline-flex; align-items:center; gap:5px; }
    .legend i { width:3px; height:12px; border-radius:1px; display:inline-block; }
  `],
  template: `
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">{{ 'webhooks.title' | transloco }}</div>
          <div class="card-subtitle">{{ 'webhooks.subtitle' | transloco }}</div>
        </div>
        <div style="display:flex;gap:8px;">
          <button class="btn btn-primary btn-sm" type="button" data-testid="webhook-create" [disabled]="catalogueFailed()" (click)="create.emit()">{{ 'webhooks.createButton' | transloco }}</button>
          <button class="btn btn-secondary btn-sm" type="button" data-testid="webhooks-refresh" (click)="retry.emit()">{{ 'webhooks.refresh' | transloco }}</button>
        </div>
      </div>

      @for (w of warnings(); track w.id) {
        <div class="alert alert-error warn" role="alert" [attr.data-testid]="'webhooks-' + w.id + '-error'">
          <span>{{ w.key | transloco }}</span>
          <button type="button" class="btn btn-secondary btn-sm" (click)="retry.emit()">{{ 'common.retry' | transloco }}</button>
        </div>
      }

      @if (loading()) {
        <div class="loading-overlay"><span class="spinner"></span></div>
      } @else if (loadError()) {
        <app-error-state [message]="'webhooks.loadError' | transloco" (retry)="retry.emit()" />
      } @else if (webhooks().length === 0) {
        <div class="empty-state" style="padding:32px;"><h3>{{ 'webhooks.empty.title' | transloco }}</h3><p>{{ 'webhooks.empty.body' | transloco }}</p></div>
      } @else {
        <div class="table-wrapper" hscrollTop>
          <table>
            <thead><tr>
              <th style="width:26%">{{ 'webhooks.col.url' | transloco }}
                <input class="filter" type="search" [value]="urlFilter()" (input)="urlFilter.set($any($event.target).value)"
                  [placeholder]="'webhooks.filter.url' | transloco" [attr.aria-label]="'webhooks.filter.url' | transloco" /></th>
              <th>{{ 'webhooks.col.events' | transloco }}</th>
              <th style="width:22%">{{ 'webhooks.col.from' | transloco }}
                <input class="filter" type="search" [value]="fromFilter()" (input)="fromFilter.set($any($event.target).value)"
                  [placeholder]="'webhooks.filter.from' | transloco" [attr.aria-label]="'webhooks.filter.from' | transloco" /></th>
              <th>{{ 'webhooks.col.status' | transloco }}
                <select class="filter" data-testid="webhook-status-filter" [attr.aria-label]="'webhooks.filter.status' | transloco"
                  [value]="statusFilter()" (change)="statusFilter.set($any($event.target).value)">
                  <option value="">{{ 'webhooks.filter.allStatuses' | transloco }}</option>
                  <option value="active">{{ 'webhooks.status.active' | transloco }}</option>
                  <option value="failing">{{ 'webhooks.status.failing' | transloco }}</option>
                  <option value="disabled">{{ 'webhooks.status.disabled' | transloco }}</option>
                </select></th>
              <th><button type="button" class="sort" data-testid="sort-lastAt" (click)="sortBy('lastAt')">{{ 'webhooks.col.lastDelivery' | transloco }}
                <span class="sort-dir" aria-hidden="true">{{ arrow('lastAt') }}</span></button></th>
              <th><button type="button" class="sort" data-testid="sort-createdAt" (click)="sortBy('createdAt')">{{ 'webhooks.col.created' | transloco }}
                <span class="sort-dir" aria-hidden="true">{{ arrow('createdAt') }}</span></button></th>
              <th></th>
            </tr></thead>
            <tbody>
              @for (r of rows(); track r.hook.id) {
                <tr data-testid="webhook-row" tabindex="0" [attr.aria-label]="'webhooks.row.label' | transloco: { url: r.hook.url, status: ('webhooks.status.' + r.hook.status | transloco) }" (click)="edit.emit(r.hook)" (keydown.enter)="onRowEnter($event, r.hook)" (keydown.space)="onRowEnter($event, r.hook)">
                  <td class="url-cell">{{ r.hook.url }}</td>
                  <td><app-webhook-slot-strip [catalogue]="catalogue()" [subscribed]="r.hook.events" [stats]="r.stats?.events ?? []" [statsFailed]="statsFailed()"/></td>
                  <td><div class="from">
                    @if (r.hook.spaces.length === 0) {
                      <span class="chip-pill all"><ph-icon name="package" [size]="11"/>{{ 'webhooks.picker.allSpaces' | transloco }}</span>
                    } @else {
                      @for (id of r.hook.spaces; track id) { <span class="chip-pill"><ph-icon name="package" [size]="11"/>{{ labelOf(spaces(), id) }}</span> }
                    }
                    @if ((r.hook.networks ?? []).length === 0) {
                      <span class="chip-pill all"><ph-icon name="link" [size]="11"/>{{ 'webhooks.picker.allNetworks' | transloco }}</span>
                    } @else {
                      @for (id of r.hook.networks; track id) { <span class="chip-pill"><ph-icon name="link" [size]="11"/>{{ labelOf(networks(), id) }}</span> }
                    }
                  </div></td>
                  <td>
                    <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <app-status-pill [variant]="statusVariant(r.hook.status)" [dot]="true">{{ 'webhooks.status.' + r.hook.status | transloco }}</app-status-pill>
                      @if (r.hook.consecutiveFailures > 0) { <span class="muted">{{ failuresText(r.hook.consecutiveFailures) }}</span> }
                      <!-- a failing hook recovers by itself: say when it is probed next, as text, in the reader's date format -->
                      @if (r.hook.status === 'failing' && r.hook.nextProbeAt) {
                        @if (probeDue(r.hook.nextProbeAt)) {
                          <span class="muted">{{ 'webhooks.probeDue' | transloco }}</span>
                        } @else {
                          <span class="muted">{{ 'webhooks.nextProbe' | transloco: { time: (r.hook.nextProbeAt | instant) } }}</span>
                        }
                      }
                    </span>
                  </td>
                  <td class="when" data-testid="webhook-last-delivery">
                    @if (r.stats?.lastAt; as at) {
                      <app-instant [value]="at"/> · <span [class.bad]="refused(r.stats)">{{ r.stats?.lastStatus || '—' }}</span>
                    } @else { — }
                  </td>
                  <td class="when" data-testid="webhook-created"><app-instant [value]="r.hook.createdAt"/></td>
                  <td>
                    <div class="row-actions">
                      <button class="icon-btn" type="button" data-testid="webhook-test" (click)="$event.stopPropagation(); test.emit(r.hook)"
                        [disabled]="testingIds().has(r.hook.id)" [attr.aria-label]="'webhooks.action.testOf' | transloco: { url: r.hook.url }">
                        @if (testingIds().has(r.hook.id)) { <span class="spinner" style="width:11px;height:11px;border-width:2px;"></span> } @else { <ph-icon name="broadcast" [size]="15"/> }
                      </button>
                      <button class="icon-btn" type="button" data-testid="webhook-log" (click)="$event.stopPropagation(); log.emit(r.hook)"
                        [attr.aria-label]="'webhooks.action.deliveriesOf' | transloco: { url: r.hook.url }"><ph-icon name="clock-counter-clockwise" [size]="15"/></button>
                      <button class="icon-btn danger" type="button" data-testid="webhook-delete" (click)="$event.stopPropagation(); remove.emit(r.hook)"
                        [attr.aria-label]="'webhooks.action.deleteOf' | transloco: { url: r.hook.url }"><ph-icon name="trash" [size]="15"/></button>
                    </div>
                  </td>
                </tr>
              } @empty {
                <tr><td colspan="7" class="when" style="padding:18px 12px;">{{ 'webhooks.filter.noMatch' | transloco }}</td></tr>
              }
            </tbody>
          </table>
        </div>
        <div class="legend">
          <span><i style="background:var(--success)"></i>{{ 'webhooks.legend.subscribed' | transloco }}</span>
          <span><i style="background:var(--danger)"></i>{{ 'webhooks.legend.failing' | transloco }}</span>
          <span><i style="background:var(--border)"></i>{{ 'webhooks.legend.notSubscribed' | transloco }}</span>
        </div>
        <app-summary-strip [heading]="'webhooks.title' | transloco" [items]="summary()" style="display:block;margin:4px 0 0;"/>
      }
    </div>
  `,
})
export class WebhooksOverviewComponent {
  readonly webhooks = input<WebhookSubscription[]>([]);
  readonly stats = input<WebhookStats[]>([]);
  readonly catalogue = input.required<WebhookCatalogue>();
  readonly spaces = input<PickerOption[]>([]);
  readonly networks = input<PickerOption[]>([]);
  readonly testingIds = input<ReadonlySet<string>>(new Set());
  readonly loading = input(false);
  readonly loadError = input(false);
  /** The delivery figures, the event catalogue, or the space and network names could not be read: said above the table, with a Retry. */
  readonly statsFailed = input(false);
  readonly catalogueFailed = input(false);
  readonly refsFailed = input(false);
  readonly create = output<void>();
  readonly retry = output<void>();
  readonly edit = output<WebhookSubscription>();
  readonly test = output<WebhookSubscription>();
  readonly log = output<WebhookSubscription>();
  readonly remove = output<WebhookSubscription>();

  private readonly say = pageTranslator();
  private readonly plural = inject(PluralText);

  protected readonly statusFilter = signal('');
  protected readonly urlFilter = signal('');
  protected readonly fromFilter = signal('');
  protected readonly sortKey = signal<DateSortKey>('createdAt');
  protected readonly sortDir = signal(-1);

  /** The reads that failed, each with its words: one line each above the table. */
  protected readonly warnings = computed(() => [
    ...(this.catalogueFailed() ? [{ id: 'catalogue', key: 'webhooks.catalogueError' }] : []),
    ...(this.statsFailed() ? [{ id: 'stats', key: 'webhooks.statsError' }] : []),
    ...(this.refsFailed() ? [{ id: 'refs', key: 'webhooks.refsError' }] : []),
  ]);

  protected readonly rows = computed(() => {
    const byId = new Map(this.stats().map(s => [s.id, s]));
    const url = this.urlFilter().trim().toLowerCase();
    const from = this.fromFilter().trim().toLowerCase();
    const all: WebhookRow[] = this.webhooks().map(hook => ({ hook, stats: byId.get(hook.id) }));
    return visibleRows(all, this.statusFilter(), this.sortKey(), this.sortDir())
      .filter(r => !url || r.hook.url.toLowerCase().includes(url))
      .filter(r => !from || this.fromText(r.hook).includes(from));
  });

  /** Operator health rollup at the bottom: active, failing and disabled counts. */
  protected readonly summary = computed<SummaryItem[]>(() => {
    const ws = this.webhooks();
    const count = (s: WebhookSubscription['status']) => ws.filter(w => w.status === s).length;
    return [
      { label: this.say('webhooks.summary.active'), value: count('active') },
      { label: this.say('webhooks.summary.failing'), value: count('failing'), ...(count('failing') ? { variant: 'error' as const } : {}) },
      { label: this.say('webhooks.summary.disabled'), value: count('disabled'), ...(count('disabled') ? { variant: 'off' as const } : {}) },
    ];
  });

  /** A click on the header of the sorted column turns its direction; another column sorts newest first. */
  protected sortBy(key: DateSortKey): void {
    if (this.sortKey() === key) this.sortDir.set(-this.sortDir());
    else { this.sortKey.set(key); this.sortDir.set(-1); }
  }

  protected arrow(key: DateSortKey): string {
    return this.sortKey() !== key ? '' : this.sortDir() < 0 ? '↓' : '↑';
  }

  /** Enter or Space on the row itself opens its editor; on one of its buttons the key stays that button's. */
  protected onRowEnter(ev: Event, hook: WebhookSubscription): void {
    if (ev.target !== ev.currentTarget) return;
    ev.preventDefault();
    this.edit.emit(hook);
  }

  protected labelOf(options: PickerOption[], id: string): string {
    return options.find(o => o.id === id)?.label ?? id;
  }

  private fromText(w: WebhookSubscription): string {
    const names = [...w.spaces.map(id => this.labelOf(this.spaces(), id)), ...(w.networks ?? []).map(id => this.labelOf(this.networks(), id))];
    if (w.spaces.length === 0) names.push(this.say('webhooks.picker.allSpaces'));
    if ((w.networks ?? []).length === 0) names.push(this.say('webhooks.picker.allNetworks'));
    return names.join(' ').toLowerCase();
  }

  protected refused(s: WebhookStats | undefined): boolean {
    return !!s && (s.lastSuccess === false || !s.lastStatus || s.lastStatus >= FIRST_REFUSAL_STATUS);
  }

  protected statusVariant(s: WebhookSubscription['status']): 'active' | 'error' | 'off' {
    return s === 'failing' ? 'error' : s === 'disabled' ? 'off' : 'active';
  }

  /** "N consecutive failures", in the plural form the reader's language uses for N. */
  protected failuresText(count: number): string {
    return this.plural.text('webhooks.failures', count);
  }

  /** A next probe at or before now is due (the next tick takes it): said as such, never as a time already past. */
  protected probeDue(nextProbeAt: string): boolean {
    const at = toEpochMs(nextProbeAt);
    return at !== null && at <= Date.now();
  }
}
