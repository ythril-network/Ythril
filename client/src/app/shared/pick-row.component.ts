/**
 * One pickable item as a row (bundle-431, Q-1059; design 8.8, alternative c3): a button that asks to pick its item (`press`), showing a swatch
 * in a theme colour token, the item's name, a short note ("no schema declared") and its count. Extracted from the Graph tab's record row so the
 * Graph's side lists and the Data model's list draw one row.
 *
 * What it prevents: the lists drifting apart (a row in one list without its count or swatch, a target under 24 px in another, `aria-current`
 * on one list's open item and not another's), a colour literal on the page (only a token name reaches the swatch, as `var(--<token>)`), and a
 * name rendered as markup (it is bound as text).
 *
 * A host may say the count in words for a screen reader (`countWords`, "3 relations"): the bare number is then hidden from it. Anything the host
 * projects is said after the count (the Data model list's relationships). In a roving group the host says which row holds the Tab stop
 * (`roving`); outside one the row is an ordinary button.
 */
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { ActiveLanguage } from '../core/active-language';
import { formatCount } from '../core/plural-text';

/** A theme token's name (`kind-facts`, `graph-type-3`): anything else, a value with a parenthesis or a colon, never reaches a style. */
const TOKEN_NAME = /^[a-z][a-z0-9-]*$/;

@Component({
  selector: 'app-pick-row',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: contents; }
    .pr-row { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 24px; padding: 3px 6px; border: 1px solid transparent;
      border-radius: var(--radius-sm); background: none; color: var(--text-primary); font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; }
    .pr-row:hover { border-color: var(--border); }
    .pr-row[aria-current='true'] { border-color: var(--accent); }
    .pr-row:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .pr-swatch { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--pr-sw, transparent); }
    .pr-name { flex: 1; min-width: 0; white-space: normal; overflow-wrap: anywhere; }
    .pr-note { flex: none; color: var(--text-muted); font-size: 11.5px; }
    .pr-count { flex: none; color: var(--text-muted); font-variant-numeric: tabular-nums; }
    @media (forced-colors: active) { .pr-swatch { forced-color-adjust: none; border: 1px solid CanvasText; } }
  `],
  template: `
    <button type="button" class="pr-row" [attr.aria-current]="current() ? 'true' : null" [attr.tabindex]="tabIndex()" (click)="press.emit()">
      @if (swatch(); as s) { <span class="pr-swatch" aria-hidden="true" [style.--pr-sw]="s"></span> }
      <span class="pr-name">{{ label() }}</span>
      <!-- a space between the parts, so the button's name reads "Phase no schema declared", never "Phaseno schema declared" -->
      @if (note() !== null) { &ngsp;<span class="pr-note">{{ note() }}</span> }
      @if (count() !== null) { &ngsp;<span class="pr-count" [attr.aria-hidden]="countWords() !== null ? 'true' : null">{{ countText() }}</span> }
      @if (countWords() !== null) { &ngsp;<span class="sr-only">{{ countWords() }}</span> }
      <ng-content />
    </button>
  `,
})
export class PickRowComponent {
  private readonly active = inject(ActiveLanguage);

  /** The item's name, bound as text. */
  readonly label = input.required<string>();
  /** The name of the colour token the swatch is drawn in, without `--` (`kind-facts`); null draws no swatch. */
  readonly colour = input<string | null>(null);
  /** The count the list is ordered by; null shows none. */
  readonly count = input<number | null>(null);
  /** The count as a screen reader hears it ("3 relations"); the bare number is then hidden from it. Null: the number is said as it is. */
  readonly countWords = input<string | null>(null);
  /** The row is the selected or open item. */
  readonly current = input(false);
  /** A short note after the name ("no schema declared"); null shows none. */
  readonly note = input<string | null>(null);
  /** In a roving group: whether this row holds the group's one Tab stop. Null: the row is in no such group. */
  readonly roving = input<boolean | null>(null);
  /** The row was pressed: the host picks its item. */
  readonly press = output<void>();

  protected readonly swatch = computed(() => { const c = this.colour(); return c !== null && TOKEN_NAME.test(c) ? `var(--${c})` : null; });
  protected readonly countText = computed(() => { const n = this.count(); return n === null ? '' : formatCount(this.active.language() || 'en', n); });
  protected readonly tabIndex = computed(() => { const r = this.roving(); return r === null ? null : r ? '0' : '-1'; });
}
