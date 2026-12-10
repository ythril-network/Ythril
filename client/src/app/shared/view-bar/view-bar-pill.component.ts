import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { PhIconComponent } from '../ph-icon.component';
import { VIEW_BAR_TOKENS } from './view-bar.styles';

/** The icons a pill can draw in place of its word. */
export type PillIcon = '' | 'reset' | 'fit' | 'regex';

/**
 * A pill button of the shared view bar (bundle-441, design 4.3; r2's `#bar-btns .ctl`): Reset view, Zoom to fit, Pull forward.
 *
 * ## What it prevents
 *
 * - A plain action read as a switch: `aria-pressed` is rendered only when `pressed` is a boolean, so Zoom to fit (no `pressed`) is a button
 *   and Pull forward (`[pressed]`) a toggle that says whether it is on.
 * - An empty tooltip: the title is set only when there is a hint (R26: the purpose, not the help box's sentence).
 * - A word that costs the bar a row (bundle-443, D1: Reset view and Zoom to fit at a 996 px bar): an `icon` draws the app's `ph-icon` (its registry holds `reset` and
 *   `fit`) in place of the word, hidden from a screen reader, and the label stays the button's `aria-label` and is said in its title, so an icon is named and its tooltip says what it does.
 * - Two looks for one control: the look is the bar's shared declarations, so both tabs draw the same pill.
 * - A colour that is the only name of a choice (bundle-443, C-F8: the Graph tab's kind filters): a `swatch` is drawn beside the label, hidden
 *   from a screen reader, so the label stays the button's name; an off pill's swatch is drawn faint, beside its `aria-pressed`.
 *
 * The host is `display: contents`, so the button sits in its owner's flex row as if written there. The label and hint come in translated
 * (`[label]="'key' | transloco"`), so the static i18n scan sees every key at its use.
 */
@Component({
  selector: 'app-view-bar-pill',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [VIEW_BAR_TOKENS, `
    :host { display: contents; }
    .vb-swatch { flex: none; width: 8px; height: 8px; margin-right: 5px; border-radius: 50%; forced-color-adjust: none; }
    .vb-pill[aria-pressed='false'] .vb-swatch { opacity: 0.35; }
    .vb-pill.vb-icon { justify-content: center; width: 28px; padding: 0; }
    .vb-glyph { font-family: var(--font-mono); font-size: 12px; font-weight: 600; }
  `],
  imports: [PhIconComponent],
  template: `<button type="button" class="vb-pill" [class.vb-icon]="!!icon()" [attr.title]="title()" [attr.aria-label]="icon() ? label() : null" [attr.aria-pressed]="pressed()" (click)="press.emit()">@if (icon() === 'regex') {<span class="vb-glyph" aria-hidden="true">.*</span>} @else if (icon()) {<ph-icon [name]="icon()" [size]="14" />} @else {@if (swatch()) {<span class="vb-swatch" aria-hidden="true" [style.background-color]="swatch()"></span>}{{ label() }}}</button>`,
})
export class ViewBarPillComponent {
  /** The text the pill shows, translated. */
  readonly label = input.required<string>();
  /** Its purpose, translated, shown as its title; '' for none. */
  readonly hint = input<string>('');
  /** Whether the toggle is on; null for a plain action, which then carries no `aria-pressed`. */
  readonly pressed = input<boolean | null>(null);
  /** A CSS colour drawn as a mark before the label (a kind's colour); '' for none. */
  readonly swatch = input<string>('');
  /**
   * An icon drawn in place of the word ('reset' or 'fit' from the icon registry; 'regex' as the glyph `.*`, bundle-431 design 9.6); '' for the
   * word. The label stays the button's accessible name and its title.
   */
  readonly icon = input<PillIcon>('');
  readonly press = output<void>();

  /** The tooltip: the hint, and for an icon the label before it, since the icon shows no word. */
  protected readonly title = computed(() => {
    const hint = this.hint();
    if (!this.icon()) return hint || null;
    return hint ? `${this.label()}: ${hint}` : this.label();
  });
}
