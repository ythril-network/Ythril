/**
 * ChronoDate: a date of a chrono entry as what is stored (Q-631).
 *
 * A whole day is that day for every reader and has no clock time. A moment is shown as every other timestamp is. Any other text is shown as it was
 * written, with the sentence that its meaning is not clear, and never as the date a parser would guess.
 *
 * Two layouts, because the dates stand in two places: under each other for a table cell (`<app-timestamp>`), on one line with `inline`
 * (`<app-instant>`). Use it for `startsAt`, `endsAt` and `recurrence.until`; a time the server sets itself needs none of this.
 *
 * Usage:  <app-chrono-date [value]="entry.startsAt"/>   <app-chrono-date inline [value]="entry.startsAt"/>
 */
import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { chronoDateKind } from '../core/chrono-date';
import { DateFormatService } from '../core/date-format.service';
import { InstantComponent } from './instant.component';
import { TimestampComponent } from './timestamp.component';

@Component({
  selector: 'app-chrono-date',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, InstantComponent, TimestampComponent],
  styles: [`
    time { font-variant-numeric: tabular-nums; white-space: nowrap; }
    /* A long text may break anywhere. In a column that alone would break a date in the middle of a number: a text as long as a date keeps its line. */
    .written { overflow-wrap: anywhere; }
    .written:not(.inline) { display: inline-block; min-width: 10ch; }
    .not-clear { color: var(--warning); font-size: .85em; }
    .not-clear:not(.inline) { display: block; }
  `],
  template: `
    @switch (kind()) {
      @case ('day') { <time [attr.datetime]="value()" [attr.title]="value()">{{ day() }}</time> }
      @case ('unclear') {
        <span class="written" [class.inline]="inline()">{{ value() }}</span>&ngsp;<span class="not-clear" [class.inline]="inline()">{{ 'common.dateNotClear' | transloco }}</span>
      }
      @default {
        @if (inline()) { <app-instant [value]="value()" /> } @else { <app-timestamp [value]="value()" /> }
      }
    }
  `,
})
export class ChronoDateComponent {
  private readonly dates = inject(DateFormatService);

  /** The date as the record holds it. */
  readonly value = input.required<string | undefined>();
  readonly inline = input(false, { transform: booleanAttribute });

  /** An absent date is left to the timestamp, which has the dash for it. */
  protected readonly kind = computed(() => { const stored = this.value(); return stored ? chronoDateKind(stored) : 'moment'; });
  protected readonly day = computed(() => this.dates.calendarDate(new Date(`${this.value()}T00:00:00Z`)));
}
