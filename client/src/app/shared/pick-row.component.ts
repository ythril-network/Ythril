/**
 * One pickable item as a row (bundle-431, Q-1059; design 8.8, alternative c3): a button that asks to pick its item (`press`), showing a swatch
 * in a theme colour token, the item's name, its count and a short note ("no schema declared"). Extracted from the Graph tab's record row so the
 * Graph's side lists, the Data model's statistics and details panels and its list draw one row.
 *
 * What it prevents: the lists drifting apart (a row in one list without its count or swatch, a target under 24 px in another, `aria-current`
 * on one list's open item and not another's), a colour literal on the page (only a token name reaches the swatch, as `var(--<token>)`), and a
 * name rendered as markup (it is bound as text).
 *
 * Not built yet: the template is empty until Q-1059's build; its spec states what it must draw.
 */
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

@Component({
  selector: 'app-pick-row',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ``,
})
export class PickRowComponent {
  /** The item's name, bound as text. */
  readonly label = input.required<string>();
  /** The name of the colour token the swatch is drawn in, without `--` (`kind-facts`); null draws no swatch. */
  readonly colour = input<string | null>(null);
  /** The count the list is ordered by; null shows none. */
  readonly count = input<number | null>(null);
  /** The row is the selected or open item. */
  readonly current = input(false);
  /** A short note after the name ("no schema declared"); null shows none. */
  readonly note = input<string | null>(null);
  /** The row was pressed: the host picks its item. */
  readonly press = output<void>();
}
