import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { InstantPipe } from '../../core/date-format.service';
import { PluralPipe } from '../../core/plural.pipe';
import type { WebhookCatalogue, WebhookCatalogueEvent, WebhookEventStats } from '../../core/webhook.types';
import { slotState, type SlotState } from './webhook-view';

/** The tooltip's widest, as its style caps it, and its distance from the slot and the window's edge. */
const TIP_WIDTH_PX = 280;
const TIP_MARGIN_PX = 8;

interface Slot { event: WebhookCatalogueEvent; state: SlotState; stats: WebhookEventStats | undefined }

/**
 * One subscription's events as a strip of slots, one per catalogue event in the catalogue's order, grouped (Q-149, mockup v9): green
 * when subscribed, red when the latest attempt of the event in the last day failed, grey when not subscribed (`slotState`). Hovering a
 * slot shows its own tooltip: the event's name and id, its group and kind, and what was sent in the last day. No native `title`: the
 * tooltip is the slot's only hover text, and the strip's accessible name counts the subscribed and failing events.
 */
@Component({
  selector: 'app-webhook-slot-strip',
  standalone: true,
  imports: [TranslocoPipe, InstantPipe, PluralPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display:inline-block; position:relative; }
    .ticks { display:flex; gap:5px; align-items:center; }
    .count { font:600 13px var(--font-mono); min-width:2ch; text-align:right; font-variant-numeric:tabular-nums; }
    .bars { display:flex; gap:4px; }
    .g { display:flex; gap:1px; }
    .slot { width:4px; height:16px; border-radius:1px; background:var(--border); display:block; }
    .slot[data-state=good] { background:var(--success); }
    .slot[data-state=failed] { background:var(--danger); }
    .slot:hover { outline:1px solid var(--text-primary); outline-offset:1px; }
    /* fixed, placed under the hovered slot: a table wrapper that scrolls sideways would clip an absolute one */
    .tip { position:fixed; z-index:10; pointer-events:none; background:var(--bg-elevated); border:1px solid var(--border); border-radius:var(--radius-md); padding:8px 10px; font-size:12px; box-shadow:0 4px 16px rgba(0,0,0,.35); width:max-content; max-width:280px; display:grid; gap:2px; }
    .tn { font-weight:600; font-size:13px; }
    .ti { font:11px var(--font-mono); color:var(--text-muted); }
    .tr { color:var(--text-secondary); }
    .bad { color:var(--danger); }
  `],
  template: `
    <span class="ticks" role="img" [attr.aria-label]="'webhooks.slot.summary' | transloco: { on: subscribedCount(), total: slots().length, failing: failingCount() }"
      (mouseleave)="hovered.set(null)">
      <span class="count" aria-hidden="true">{{ subscribedCount() }}</span>
      <span class="bars" aria-hidden="true">
        @for (g of grouped(); track g.id) {
          <span class="g">
            @for (s of g.slots; track s.event.id) {
              <i class="slot" data-testid="webhook-slot" [attr.data-event]="s.event.id" [attr.data-state]="s.state" (mouseenter)="hover(s, $event)"></i>
            }
          </span>
        }
      </span>
    </span>
    @if (hovered(); as s) {
      <span class="tip" data-testid="webhook-slot-tip" role="tooltip" [style.left.px]="tipAt().x" [style.top.px]="tipAt().y">
        <span class="tn">{{ 'webhooks.eventName.' + s.event.id | transloco }}</span>
        <span class="ti">{{ s.event.id }}</span>
        <span class="tr">{{ 'webhooks.eventGroup.' + s.event.group | transloco }} · {{ 'webhooks.eventKind.' + s.event.kind | transloco }}</span>
        @if (s.state === 'off') {
          <span class="tr">{{ 'webhooks.slot.notSubscribed' | transloco }}</span>
        } @else if (s.stats; as st) {
          <span class="tr">{{ st.sent | plural:'webhooks.slot.sent' }}@if (st.failed) {, <span class="bad">{{ st.failed | plural:'webhooks.slot.failed' }}</span>}</span>
          <span class="tr" [class.bad]="!st.lastSuccess">{{ 'webhooks.slot.last' | transloco: { time: (st.lastAt | instant), status: st.lastStatus || '—' } }}</span>
        } @else {
          <span class="tr">{{ 'webhooks.slot.noneSent' | transloco }}</span>
        }
      </span>
    }
  `,
})
export class WebhookSlotStripComponent {
  readonly catalogue = input.required<WebhookCatalogue>();
  /** The subscription's events; empty means every event. */
  readonly subscribed = input<readonly string[]>([]);
  /** The subscription's figures per event over the last day. */
  readonly stats = input<readonly WebhookEventStats[]>([]);

  protected readonly hovered = signal<Slot | null>(null);
  /** Where the tooltip stands, in viewport pixels: under the hovered slot, kept inside the window. */
  protected readonly tipAt = signal({ x: 0, y: 0 });

  protected hover(s: Slot, ev: Event): void {
    const r = (ev.target as HTMLElement).getBoundingClientRect();
    const x = Math.max(TIP_MARGIN_PX, Math.min(window.innerWidth - TIP_WIDTH_PX - TIP_MARGIN_PX, r.left - TIP_MARGIN_PX));
    this.tipAt.set({ x, y: r.bottom + TIP_MARGIN_PX });
    this.hovered.set(s);
  }

  protected readonly slots = computed<Slot[]>(() => {
    const byEvent = new Map(this.stats().map(s => [s.event, s]));
    return this.catalogue().events.map(event => {
      const stats = byEvent.get(event.id);
      return { event, stats, state: slotState(event.id, this.subscribed(), stats) };
    });
  });

  protected readonly grouped = computed(() =>
    this.catalogue().groups.map(g => ({ id: g.id, slots: this.slots().filter(s => s.event.group === g.id) })).filter(g => g.slots.length > 0));

  protected readonly subscribedCount = computed(() => this.slots().filter(s => s.state !== 'off').length);
  protected readonly failingCount = computed(() => this.slots().filter(s => s.state === 'failed').length);
}
