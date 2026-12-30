import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, model } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe } from '@jsverse/transloco';
import { chronoDateKind } from '../../core/chrono-date';
import { isWholeDayField } from './brain-format';

/** `YYYY-MM-DD`, the day in the value of both kinds of input. */
const DAY_LENGTH = 10;

/**
 * One date of a chrono entry in an editor: a whole day or a time, with a box that says which (Q-631).
 *
 * The create form and the record drawer both use it, so the two cannot differ. Its value is what the edit models hold: `YYYY-MM-DD` for a whole
 * day, `YYYY-MM-DDTHH:mm` in the reader's zone for a time, and empty for no date.
 *
 * - The box follows the value. Only an empty field keeps what the person ticked, since it has no date to say it.
 * - Ticking keeps the day; clearing the box gives the time back that stood there, or midnight for a date that never had one.
 * - A `stored` date without one clear meaning cannot be shown in either input. It stands beside the empty field as it was written, tied to the
 *   input for a screen reader, until a date is chosen.
 *
 * What it prevents: a half typed date wiped while the person types. The browser reports such a field as empty, and a plain `[value]` binding would
 * write that back into it; `ngModel` does not write back what came from the input. `max` keeps the year at four digits, the stored form.
 *
 * The caller has the visible label; `label` is the same words, for the names of the two controls.
 */
@Component({
  selector: 'app-chrono-date-field',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, TranslocoPipe],
  styles: [`
    :host { display: block; }
    input:not([type=checkbox]) { box-sizing: border-box; min-height: var(--brain-control-h, 0); }
    .whole-day {
      display: inline-flex; align-items: center; gap: 6px; margin: 4px 0 0; cursor: pointer;
      font-size: 12px; font-weight: 400; text-transform: none; letter-spacing: normal; color: var(--text-secondary);
    }
    .field-hint { margin: 4px 0 0; overflow-wrap: anywhere; }
  `],
  template: `
    <input [type]="wholeDay() ? 'date' : 'datetime-local'" [attr.max]="wholeDay() ? '9999-12-31' : '9999-12-31T23:59'"
      [attr.name]="name()" [attr.aria-label]="label()" [attr.aria-describedby]="unclear() ? hintId() : null" [required]="required()"
      [ngModel]="value()" (ngModelChange)="value.set($event)" [ngModelOptions]="{ standalone: true }" />
    <label class="whole-day">
      <input type="checkbox" [attr.name]="name() + 'WholeDay'" [attr.aria-label]="'common.form.wholeDayOf' | transloco: { field: label() }"
        [checked]="wholeDay()" (change)="switchWholeDay()" />
      {{ 'common.form.wholeDay' | transloco }}
    </label>
    @if (unclear(); as written) {
      <p class="field-hint" [id]="hintId()">{{ 'brain.chrono.form.unclearDate' | transloco: { written } }}</p>
    }
  `,
})
export class ChronoDateFieldComponent {
  /** The name of the date's input; the box is called the same with `WholeDay` after it. */
  readonly name = input.required<string>();
  /** The words of the visible label, translated. */
  readonly label = input.required<string>();
  readonly required = input(false);
  /** The date as the open record holds it; nothing in a create form. */
  readonly stored = input<string>();
  readonly value = model('');

  protected readonly wholeDay = linkedSignal<{ value: string; stored: string | undefined }, boolean>({
    source: () => ({ value: this.value(), stored: this.stored() }),
    computation: ({ value, stored }, before) => value === '' ? before?.source.stored === stored && before?.value === true : isWholeDayField(value),
  });

  /** The clock (`THH:mm`) that stood behind the day when the box was ticked; another record's is forgotten. */
  private readonly clock = linkedSignal<string | undefined, string>({ source: this.stored, computation: () => 'T00:00' });

  /** The stored text a person has to replace, while the field holds no date. */
  protected readonly unclear = computed(() => {
    const stored = this.stored();
    return stored && this.value() === '' && chronoDateKind(stored) === 'unclear' ? stored : null;
  });
  protected readonly hintId = computed(() => `${this.name()}-written`);

  protected switchWholeDay(): void {
    const value = this.value(), toDay = !this.wholeDay();
    if (value === '') { this.wholeDay.set(toDay); return; }
    if (toDay) this.clock.set(value.slice(DAY_LENGTH));
    this.value.set(value.slice(0, DAY_LENGTH) + (toDay ? '' : this.clock()));
  }
}
