import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { KIND_TOKEN } from '../../core/graph-cloud/kind-palette';
import { tokenNameOf } from './view-bar.styles';

/**
 * The theme tokens a switch may be drawn in: the accent and the kinds' palette (styles.scss). Anything else, a colour name such as `red` that
 * reads like a token included, never reaches the page.
 */
const SWITCH_TOKENS: ReadonlySet<string> = new Set(['accent', ...KIND_TOKEN.map(tokenNameOf).filter((t): t is string => t !== null)]);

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
  styles: [`
    :host { display: contents; }
    .vb-switch {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      box-sizing: border-box;
      height: 22px;
      padding: 0 8px;
      font: inherit;
      font-size: 11.5px;
      line-height: 1;
      white-space: nowrap;
      color: var(--text-secondary);
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      border-radius: 11px;
      cursor: pointer;
      transition: border-color var(--transition), color var(--transition);
    }
    .vb-switch[aria-checked='true'] { color: var(--text-primary); border-color: var(--sw, var(--accent)); }
    .vb-switch:hover { border-color: var(--text-muted); }
    .vb-switch:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .vb-swatch {
      flex: none;
      box-sizing: border-box;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      border: 1.5px solid var(--sw, var(--accent));
      background: var(--sw, var(--accent));
      forced-color-adjust: none;
    }
    .vb-switch[aria-checked='false'] .vb-swatch { background: transparent; }
    @media (prefers-reduced-motion: reduce) { .vb-switch { transition: none; } }
    @media (forced-colors: active) {
      .vb-switch { border-color: ButtonText; color: ButtonText; }
      .vb-switch[aria-checked='true'] { border-width: 2px; }
      .vb-switch:focus-visible { outline-color: Highlight; }
      .vb-swatch { border-color: CanvasText; }
    }
  `],
  template: `<button type="button" role="switch" class="vb-switch" [attr.aria-checked]="checked()" [style.--sw]="swatch()" (click)="checkedChange.emit(!checked())"><span class="vb-swatch" aria-hidden="true"></span>{{ label() }}</button>`,
})
export class ViewBarSwitchComponent {
  /** The text the switch shows, translated. */
  readonly label = input.required<string>();
  /** The name of the colour token its swatch is drawn in, without `--` (`kind-facts`). */
  readonly colour = input.required<string>();
  /** Whether the category is shown. */
  readonly checked = input<boolean>(true);
  readonly checkedChange = output<boolean>();

  /** The token as a CSS variable; null for anything that is not a token name, which then never reaches the page. */
  protected readonly swatch = computed(() => (SWITCH_TOKENS.has(this.colour()) ? `var(--${this.colour()})` : null));
}
