import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { catchError, map, of } from 'rxjs';
import type { Entity } from '../../core/api.types';
import { AuthApi } from '../../core/auth-api.service';
import { BrainApi } from '../../core/brain-api.service';
import { LatestWins } from '../../core/latest-wins';
import { loadFailureText } from '../../core/load-failure-text';
import { PluralText } from '../../core/plural-text.service';
import { canWriteAnywhere } from '../../core/token-capability';
import type { GraphCloud } from '../../core/graph-cloud/cloud';
import { EntryPopupComponent } from '../../shared/entry-popup.component';
import { ErrorStateComponent } from '../../shared/error-state.component';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { GraphRecordDataComponent } from './graph-record-data.component';

/** What the cloud knows of a picked record, enough for the panel's header before the record is read. */
export interface PanelRecord {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly relations: number;
  /** The space that holds the record: the cloud's own, or on a personal view the member it came from. */
  readonly space: string;
}

/** Record `i` of `cloud` as the panel's header shows it: its relations are the edges at it (its degree), its space the member holding it. */
export function panelRecordOf(cloud: GraphCloud, i: number): PanelRecord {
  return {
    id: cloud.ids[i] ?? '', name: cloud.names[i] ?? '', type: cloud.types[cloud.type[i] ?? -1] ?? '',
    relations: cloud.degree[i] ?? 0, space: cloud.members[cloud.member[i] ?? -1] ?? cloud.space,
  };
}

type RecordRead =
  | { readonly kind: 'loading' }
  | { readonly kind: 'shown'; readonly entity: Entity }
  | { readonly kind: 'gone' }
  | { readonly kind: 'failed'; readonly reason: string };

let panels = 0;

/**
 * The record panel a pick in the Graph tab's cloud opens (Q-1077; row B4 of the f48 decomposition, mockup C, D-97). One header over tabs; the
 * Data tab is built here, the Relations tab is left out until row C1 builds it, so no tab offers nothing.
 *
 * The header renders from the cloud at once (type, relation count, name) with Open in Brain, Copy name and close; the Data tab fills from the
 * record's read. Open in Brain opens the record in Brain's record editor (the entry popup Brain's tables and today's graph open), so it waits
 * for the read; close asks the cloud to deselect, which clears the pick as a click on empty space does.
 *
 * What it prevents:
 * - A slow first read filling the panel of a later pick: every read goes through one `LatestWins` slot, so a new pick cancels the read in
 *   flight, and its answer never arrives.
 * - A record deleted since the cloud loaded read as a failure or a blank tab: it is read by id through the filter door, which answers an empty
 *   list for a gone record, and that is a state message; only a refused or failed read is an error with Retry.
 */
@Component({
  selector: 'app-graph-record-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, PhIconComponent, ErrorStateComponent, EntryPopupComponent, GraphRecordDataComponent],
  styles: [`
    :host { display: flex; flex-direction: column; min-height: 0; overflow: auto; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-surface); }
    .rec-head { position: sticky; top: 0; z-index: 1; padding: 12px 14px; border-bottom: 1px solid var(--border); background: var(--bg-surface); }
    .rec-top { display: flex; align-items: center; gap: 8px; }
    .rec-relations { color: var(--text-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
    .rec-close { margin-left: auto; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border: 1px solid transparent;
      border-radius: var(--radius-md); background: none; color: var(--text-muted); cursor: pointer; }
    .rec-close:hover { border-color: var(--border); color: var(--text-primary); }
    .rec-name { margin: 10px 0 0; font: 600 15px/1.35 var(--font-mono, ui-monospace, Consolas, monospace); color: var(--text-primary); overflow-wrap: anywhere; }
    .rec-acts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
    .rec-acts button { font: inherit; font-size: 12.5px; color: var(--text-primary); background: var(--bg-surface); border: 1px solid var(--border);
      border-radius: var(--radius-md); padding: 3px 10px; cursor: pointer; }
    .rec-acts button:hover:not(:disabled) { border-color: var(--text-muted); }
    .rec-acts button:disabled { opacity: 0.55; cursor: default; }
    .rec-open { border-color: color-mix(in srgb, var(--accent) 55%, var(--border)) !important; }
    button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .rec-tabs { display: flex; gap: 4px; padding: 0 14px; border-bottom: 1px solid var(--border); }
    .rec-tabs button { padding: 7px 10px; border: 0; border-bottom: 2px solid transparent; background: none; color: var(--text-secondary); font: inherit; font-size: 12.5px; cursor: pointer; }
    .rec-tabs button[aria-selected='true'] { border-bottom-color: var(--accent); color: var(--text-primary); }
    .rec-state { margin: 0; padding: 16px 14px; color: var(--text-muted); font-size: 13px; }
  `],
  template: `
    <section class="rec" [attr.aria-label]="'graph.record.label' | transloco: { name: record().name }">
      <header class="rec-head">
        <div class="rec-top">
          <span class="badge rec-type">{{ record().type }}</span>
          <span class="rec-relations">{{ relationsText() }}</span>
          <button type="button" class="rec-close" [attr.aria-label]="'graph.record.close' | transloco" (click)="closed.emit()"><ph-icon name="x" [size]="16" /></button>
        </div>
        <h2 class="rec-name">{{ record().name }}</h2>
        <div class="rec-acts">
          <button type="button" class="rec-open" [disabled]="read().kind !== 'shown'" (click)="open()">{{ 'graph.record.openInBrain' | transloco }}</button>
          <button type="button" class="rec-copy" (click)="copyName()">{{ copyLabel() | transloco }}</button>
        </div>
      </header>
      <div class="rec-tabs" role="tablist" [attr.aria-label]="'graph.record.tabs' | transloco">
        <button type="button" role="tab" [id]="tabId" aria-selected="true" [attr.aria-controls]="bodyId">{{ 'graph.record.tab.data' | transloco }}</button>
      </div>
      <div role="tabpanel" [id]="bodyId" [attr.aria-labelledby]="tabId">
        @switch (read().kind) {
          @case ('loading') { <p class="rec-state" role="status">{{ 'graph.record.loading' | transloco }}</p> }
          @case ('gone') { <p class="rec-state rec-gone" role="status">{{ 'graph.record.gone' | transloco }}</p> }
          @case ('failed') { <app-error-state [message]="'graph.record.readFailed' | transloco" [reason]="failedReason()" (retry)="load(record())" /> }
          @default { @if (shown(); as e) { <app-graph-record-data [entity]="e" /> } }
        }
      </div>
    </section>
    @if (editing(); as e) {
      <app-entry-popup [record]="e" recordType="entity" [spaceId]="record().space" [canEdit]="canEdit()"
        (closed)="editing.set(null)" (saved)="afterSave()" (savedWithWarnings)="load(record())" />
    }
  `,
})
export class GraphRecordPanelComponent {
  private readonly brain = inject(BrainApi);
  private readonly auth = inject(AuthApi);
  private readonly transloco = inject(TranslocoService);
  private readonly plural = inject(PluralText);
  private readonly slot = new LatestWins(inject(DestroyRef));

  readonly record = input.required<PanelRecord>();
  readonly closed = output<void>();

  protected readonly tabId = `graph-record-tab-data-${++panels}`;
  protected readonly bodyId = `graph-record-body-data-${panels}`;
  protected readonly read = signal<RecordRead>({ kind: 'loading' });
  protected readonly copied = signal<'idle' | 'copied' | 'failed'>('idle');
  protected readonly editing = signal<Record<string, unknown> | null>(null);
  protected readonly canEdit = signal(false);

  protected readonly relationsText = computed(() => this.plural.text('graph.record.relations', this.record().relations));
  protected readonly shown = computed(() => { const r = this.read(); return r.kind === 'shown' ? r.entity : null; });
  protected readonly failedReason = computed(() => { const r = this.read(); return r.kind === 'failed' ? r.reason : ''; });
  protected readonly copyLabel = computed(() => ({ idle: 'graph.record.copyName', copied: 'graph.record.copied', failed: 'graph.record.copyFailed' })[this.copied()]);

  constructor() {
    effect(() => {
      const r = this.record();
      untracked(() => { this.copied.set('idle'); this.editing.set(null); this.load(r); });
    });
  }

  /** Read `r` by id from the space that holds it; a pick that comes before the answer cancels it. */
  protected load(r: PanelRecord): void {
    this.read.set({ kind: 'loading' });
    const one = this.brain.getEntitiesByIds(r.space, [r.id]).pipe(map((a) => a.entities.find((e) => e._id === r.id) ?? null));
    this.slot.run(one, {
      next: (e) => this.read.set(e ? { kind: 'shown', entity: e } : { kind: 'gone' }),
      error: (err) => this.read.set({ kind: 'failed', reason: loadFailureText(this.transloco, err) }),
    });
  }

  protected open(): void {
    const e = this.shown();
    if (!e) return;
    this.editing.set(e as unknown as Record<string, unknown>);
    // Only greys the editor out: every write it enables is checked again by the server per space and area.
    this.auth.getMe().pipe(catchError(() => of(null))).subscribe((me) => this.canEdit.set(canWriteAnywhere(me?.rights ?? null)));
  }

  protected afterSave(): void {
    this.editing.set(null);
    this.load(this.record());
  }

  /** The clipboard is absent outside a secure context and can be refused: either says Copy failed, never nothing. */
  protected async copyName(): Promise<void> {
    try {
      if (!navigator.clipboard) throw new Error('no clipboard');
      await navigator.clipboard.writeText(this.record().name);
      this.copied.set('copied');
    } catch {
      this.copied.set('failed');
    }
  }
}
