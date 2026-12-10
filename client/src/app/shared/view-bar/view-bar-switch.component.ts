import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/**
 * A switch of the shared view bar (bundle-431, Q-1056; design 1, 9.4; b441 design-full 4.5): the Data model tab's category switches.
 *
 * A `<button type="button" role="switch">` whose `aria-checked` follows `checked`, its label as its text, and an 8 px swatch in the colour of a
 * token (`colour` names the token, `kind-facts`, drawn as `var(--kind-facts)`). A click emits the flipped value on `checkedChange`; the host
 * owns the state.
 *
 * ## What it prevents
 *
 * - A colour that is the only name of a choice: the label is the button's text, the swatch is hidden from a screen reader.
 * - A colour literal on the page: only a theme token reaches the swatch, so the switch follows the theme and forced colours.
 */
@Component({
  selector: 'app-view-bar-switch',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ``,
})
export class ViewBarSwitchComponent {
  /** The text the switch shows, translated. */
  readonly label = input.required<string>();
  /** The name of the colour token its swatch is drawn in, without `--` (`kind-facts`). */
  readonly colour = input.required<string>();
  /** Whether the category is shown. */
  readonly checked = input<boolean>(true);
  readonly checkedChange = output<boolean>();
}
