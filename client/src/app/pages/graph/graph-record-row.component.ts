/**
 * One record as a row of the Graph tab's side lists (bundle-441, vet g1: rows show the name, the type swatch and the degree): the whole-space
 * panel's Matches and Most connected lists and the record panel's Neighbourhood list.
 *
 * A button that asks to pick its record (`press`), showing the type's swatch, the name and the degree the lists are ordered by; a screen reader
 * hears the degree as "N relations" instead of a bare number.
 *
 * What it prevents: the lists drifting apart (a row in one list without its degree or swatch, a target under 24 px in another), and a name
 * rendered as markup (it is bound as text).
 */
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import type { GraphCloud } from '../../core/graph-cloud/cloud';
import { PluralText } from '../../core/plural-text.service';
import { recordSwatch } from './graph-type-swatch';

@Component({
  selector: 'app-graph-record-row',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: contents; }
    .row { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 24px; padding: 3px 6px; border: 1px solid transparent;
      border-radius: var(--radius-sm); background: none; color: var(--text-primary); font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; }
    .row:hover { border-color: var(--border); }
    .row[aria-current='true'] { border-color: var(--accent); }
    .row:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .swatch { flex: none; width: 8px; height: 8px; border-radius: 50%; }
    .name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .degree { flex: none; color: var(--text-muted); font-variant-numeric: tabular-nums; }
    @media (forced-colors: active) { .swatch { forced-color-adjust: none; border: 1px solid CanvasText; } }
  `],
  template: `
    <button type="button" class="row" [attr.aria-current]="current() ? 'true' : null" (click)="press.emit(index())">
      <span class="swatch" aria-hidden="true" [style.background]="swatch()"></span>
      <span class="name">{{ cloud().names[index()] }}</span>
      <span class="degree" aria-hidden="true">{{ degree() }}</span>
      <span class="sr-only">{{ relations() }}</span>
    </button>
  `,
})
export class GraphRecordRowComponent {
  private readonly plural = inject(PluralText);

  readonly cloud = input.required<GraphCloud>();
  readonly index = input.required<number>();
  /** The row is the open record. */
  readonly current = input(false);
  /** Pick this record, by its index in the cloud. */
  readonly press = output<number>();

  protected readonly swatch = computed(() => recordSwatch(this.cloud(), this.index()));
  protected readonly degree = computed(() => this.cloud().degree[this.index()] ?? 0);
  protected readonly relations = computed(() => this.plural.text('graph.record.relations', this.degree()));
}
