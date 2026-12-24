/**
 * One member of a network, as a row.
 *
 * ## Why this is its own component (`N-2`)
 *
 * It is owed by a god-file raise: `networks.component.ts` went 643 → 650 when the peer-floor badge landed
 * (`N-1`), and the rule here is that a raise queues its decomposition. The row is the right thing to take
 * out, because **every new per-member FACT lands in this template** — the version badge was the second one
 * in a year — so the growth is structural rather than incidental.
 *
 * ## What moved, and what deliberately did not
 *
 * The row's own styles come with it, or the parent keeps dead CSS for markup it no longer holds — a class
 * with one consumer belongs with that consumer. What stays behind is everything ABOUT the network: the
 * card, the vote list, the invite panel, and the removal itself, which needs the network and the confirm
 * dialog. This emits and the parent decides.
 *
 * ## The host IS the row
 *
 * `:host { display: flex }` rather than a wrapping `<div class="member-row">`. A custom element is INLINE
 * by default, so a border, a gap and `flex-wrap` on an inner div inside an inline host shrink-wrap to the
 * content and the row stops being a row. Setting `display` on the host is what keeps the layout identical
 * to the markup it replaces.
 */
import { Component, ChangeDetectionStrategy, computed, inject, input, output } from '@angular/core';
import { InstantComponent } from '../../shared/instant.component';
import { TranslocoPipe } from '@jsverse/transloco';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { StatusPillComponent } from '../../shared/status-pill.component';
import type { NetworkMember } from '../../core/api.types';
import { PluralText } from '../../core/plural-text.service';
import type { RereadState } from './network-reread-view';
import { declinedPills } from './declined-spaces';

@Component({
  selector: 'app-network-member-row',
  standalone: true,
  imports: [InstantComponent, TranslocoPipe, PhIconComponent, StatusPillComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="mono badge badge-gray" style="font-size:11px;">{{ member().instanceId.slice(0, 8) }}</span>
    <span style="font-weight:500; flex:1;">{{ member().label }}</span>
    <!-- direction, the field the server sends. This read syncDirection, which nothing sends, so every row showed 'both'. -->
    <span class="badge badge-gray">{{ member().direction ?? 'both' }}</span>

    <!-- Without this, a peer refused on version grounds is indistinguishable from a brand-new one:
         no failure streak (never dialled) and no timestamp. -->
    @if (member().belowFloor) {
      <span class="member-failing" [attr.title]="member().belowFloor">
        <ph-icon name="warning" [size]="11"/> {{ 'networks.member.belowFloor' | transloco }}
      </span>
    }
    <!-- Sync health at a glance, two questions apart (bundle-39, Q-220): the PEER did not answer, or THIS instance's own store failed while it
         landed what the peer sent. One badge for both made a lasting local fault look like a failing peer. -->
    @if (member().consecutiveFailures) {
      <span class="member-failing"
        [attr.title]="failingTitle()">
        <ph-icon name="warning" [size]="11"/>
        {{ 'networks.member.failing' | transloco: { count: member().consecutiveFailures } }}
      </span>
    }
    @if (member().consecutiveLocalFaults) {
      <!-- A title reaches a mouse and nobody else: the badge takes the keyboard focus and is DESCRIBED by the same sentence, so a screen reader and a keyboard user get it too. -->
      <span class="member-failing member-local-failing" tabindex="0"
        [attr.title]="localFailingTitle()" [attr.aria-describedby]="localDescId">
        <ph-icon name="warning" [size]="11"/>
        {{ 'networks.member.localFailing' | transloco: { count: member().consecutiveLocalFaults } }}
      </span>
      <span class="sr-only" [id]="localDescId">{{ localFailingTitle() }}</span>
    }

    <!-- A re-read this member still owes (bundle-81): not a failure, so it is a status pill and not the red badge above. -->
    @if (reread(); as state) {
      <app-status-pill [variant]="state === 'catching' ? 'pending' : 'warn'" [dot]="true">
        {{ (state === 'catching' ? 'networks.reread.member.catchingUp' : 'networks.reread.member.owed') | transloco }}
      </app-status-pill>
    }

    <!-- A space this member does not carry (Q-1123): it answered and its other spaces sync, so it is a warning and not the red badge above. -->
    @for (d of declined(); track d.space) {
      <app-status-pill variant="warn" [dot]="true">{{ d.key | transloco: { space: d.space } }}</app-status-pill>
    }

    <span class="member-sync">
      @if (member().lastSyncAt) {
        {{ 'networks.member.synced' | transloco }} <app-instant [value]="member().lastSyncAt" variant="datetime"/>
      } @else {
        {{ 'networks.member.neverSynced' | transloco }}
      }
    </span>

    <!-- url, the field the server sends; this read endpoint, which nothing sends, so no address was ever shown. -->
    <a class="member-endpoint" [href]="member().url" target="_blank" rel="noopener"
      [attr.title]="member().url">{{ member().url }}</a>

    @if (removable()) {
    <button
      class="btn-danger btn btn-sm"
      style="padding:2px 8px;"
      [disabled]="removing()"
      (click)="remove.emit()"
      [attr.title]="'networks.network.members.removeTitle' | transloco"
      [attr.aria-label]="'networks.network.members.removeAriaLabel' | transloco"
    ><ph-icon name="x" [size]="14"/></button>
    }
  `,
  styles: [`
    /* The HOST is the row — see the class note above. An inline host would shrink-wrap the border and gap. */
    :host {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 0;
      border-bottom: 1px solid var(--border-muted);
      font-size: 13px;
      flex-wrap: wrap; /* narrow iframe: the endpoint URL + delete wrap to the next line, never overflow */
    }
    :host(:last-of-type) { border-bottom: none; }

    /* The peer endpoint can be a long URL — let it shrink and ellipsize instead of pushing the row wide. */
    .member-endpoint {
      flex: 1 1 160px;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 11px;
      color: var(--text-muted);
    }

    .member-sync { font-size: 11px; color: var(--text-muted); white-space: nowrap; }
    .member-failing {
      display: inline-flex; align-items: center; gap: 3px; font-size: 11px; white-space: nowrap;
      padding: 1px 7px; border-radius: 10px; color: var(--error);
      background: color-mix(in srgb, var(--error) 12%, transparent);
      border: 1px solid color-mix(in srgb, var(--error) 45%, transparent);
    }
  `],
})
export class NetworkMemberRowComponent {
  private static seq = 0;
  private readonly plural = inject(PluralText);
  /** The id of the sentence the local-store badge is described by: one per row, because a page lists many members and an id must be unique. */
  protected readonly localDescId = `member-local-failing-${NetworkMemberRowComponent.seq++}`;

  readonly member = input.required<NetworkMember>();
  /** Whether this member still owes a re-read of the network (`owed`: spaces still to come, `catching`: one is being read now); null when nothing is owed. */
  readonly reread = input<RereadState | null>(null);
  /** The spaces that never reach this member, each with why. */
  protected readonly declined = computed(() => declinedPills(this.member()));
  /** "N consecutive failed sync cycles with this peer", in the plural form the reader's language uses for N. */
  protected failingTitle(): string {
    return this.plural.text('networks.member.failingTitle', this.member().consecutiveFailures ?? 0);
  }
  /** "N consecutive sync cycles in which this instance's own database failed", likewise. */
  protected localFailingTitle(): string {
    return this.plural.text('networks.member.localFailingTitle', this.member().consecutiveLocalFaults ?? 0);
  }
  /** Disables the remove button while the parent's request is in flight. */
  readonly removing = input(false);
  /** Whether this instance may remove this member at all — a pub/sub subscriber may not remove its publisher (F-38.1). */
  readonly removable = input(true);
  /** The parent owns the removal: it holds the network and the confirmation. */
  readonly remove = output<void>();
}
