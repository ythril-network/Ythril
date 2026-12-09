import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { VIEW_BAR_TOKENS } from './view-bar.styles';

/**
 * A pill button of the shared view bar (bundle-441, design 4.3; r2's `#bar-btns .ctl`): Reset view, Zoom to fit, Pull forward.
 *
 * ## What it prevents
 *
 * - A plain action read as a switch: `aria-pressed` is rendered only when `pressed` is a boolean, so Zoom to fit (no `pressed`) is a button
 *   and Pull forward (`[pressed]`) a toggle that says whether it is on.
 * - An empty tooltip: the title is set only when there is a hint (R26: the purpose, not the help box's sentence).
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
    .vb-swatch { flex: none; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%; forced-color-adjust: none; }
    .vb-pill[aria-pressed='false'] .vb-swatch { opacity: 0.35; }
  `],
  template: `<button type="button" class="vb-pill" [attr.title]="hint() || null" [attr.aria-pressed]="pressed()" (click)="press.emit()">@if (swatch()) {<span class="vb-swatch" aria-hidden="true" [style.background-color]="swatch()"></span>}{{ label() }}</button>`,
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
  readonly press = output<void>();
}
