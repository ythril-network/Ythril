/**
 * One record as a row of the Graph tab's side lists (bundle-441, vet g1: rows show the name, the type swatch and the degree): the whole-space
 * panel's Matches and Most connected lists and the record panel's Neighbourhood list.
 *
 * A thin adapter over the shared pick row (`app-pick-row`, bundle-431 design 8.8): the record's name, its type's swatch token, and the degree the
 * lists are ordered by, which a screen reader hears as "N relations" instead of a bare number. The row's look and behaviour are the pick row's.
 *
 * What it prevents: a swatch that disagrees with the record's dot (the token comes from `recordSwatch`, as the cloud's colour does), and the
 * Graph's rows drifting from the Data model's (one row draws both).
 */
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import type { GraphCloud } from '../../core/graph-cloud/cloud';
import { PluralText } from '../../core/plural-text.service';
import { PickRowComponent } from '../../shared/pick-row.component';
import { tokenNameOf } from '../../shared/view-bar/view-bar.styles';
import { recordSwatch } from './graph-type-swatch';

@Component({
  selector: 'app-graph-record-row',
  standalone: true,
  imports: [PickRowComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`:host { display: contents; }`],
  template: `
    <app-pick-row [label]="name()" [colour]="swatch()" [count]="degree()" [countWords]="relations()" [current]="current()" (press)="press.emit(index())" />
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

  protected readonly name = computed(() => this.cloud().names[this.index()] ?? '');
  /** The type's token (`graph-type-3`, or `text-muted` past the palette's end). */
  protected readonly swatch = computed(() => tokenNameOf(recordSwatch(this.cloud(), this.index())));
  protected readonly degree = computed(() => this.cloud().degree[this.index()] ?? 0);
  protected readonly relations = computed(() => this.plural.text('graph.record.relations', this.degree()));
}
