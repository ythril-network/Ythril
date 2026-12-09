import { ChangeDetectionStrategy, Component, Directive, contentChild } from '@angular/core';

/**
 * Marks the content a host puts in the bar's left slot (`<span vbSwitches>`): the frame asks whether it is there, and only then centres the
 * search between the two sides (vet g1; Q-1056's centring on the Data model tab).
 */
@Directive({ selector: '[vbSwitches]', standalone: true })
export class ViewBarSwitchesSlotDirective {}

/** The least height of the bar, in px: one row of 24 px pills with its padding. A host that lays a stage out under the bar reads this. */
export const VIEW_BAR_MIN_HEIGHT = 44;

/**
 * The shared view bar's frame (bundle-441, design 4.1; r2's `.bar#sq-bar`): the bar over the Graph tab's cloud and the Data model tab's scene.
 * It owns the layout only, in three slots filled by content projection: `[vbSwitches]` at the left, `[vbSearch]` and `[vbTools]` at the
 * right, where the help "?" ends the row.
 *
 * - With its switches slot filled the grid is `1fr | search | 1fr`, so the search sits in the middle (vet g1, challenge F5); with it empty
 *   (the Graph tab) the search sits left in a column of at most 240 px and the tools keep every other pixel of the row (`minmax(0, 1fr)`), wrapping
 *   only when what they hold passes it: a 320 px search column left the tools 640 px of a 996 px bar and a record picked made the bar three rows.
 * - At 1099 px and below it is one column: the search first, centred, then the switches, then the tools, centred.
 * - It stacks above the stage's overlays (challenge F4), so an open menu is never drawn under a state message.
 *
 * A host imports {@link VIEW_BAR} to have the frame, its controls and the switches slot's marker.
 */
@Component({
  selector: 'app-view-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.vb-centred]': '!!switches()' },
  styles: [`
    :host {
      position: relative;
      z-index: 7;
      display: grid;
      grid-template-columns: minmax(180px, 240px) minmax(0, 1fr);
      align-items: center;
      gap: 6px 12px;
      min-height: ${VIEW_BAR_MIN_HEIGHT}px;
      box-sizing: border-box;
      padding: 7px 12px;
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border-muted);
    }
    :host(.vb-centred) { grid-template-columns: minmax(0, 1fr) minmax(180px, 320px) minmax(0, 1fr); }
    .vb-switches, .vb-search, .vb-tools { min-width: 0; }
    .vb-tools { display: flex; justify-content: flex-end; }
    .vb-search:empty { display: none; }
    :host(:not(.vb-centred)) .vb-search:empty + .vb-tools { grid-column: 1 / -1; }
    @media (max-width: 1099px) {
      :host, :host(.vb-centred) { grid-template-columns: minmax(0, 1fr); }
      .vb-search { grid-row: 1; justify-self: center; width: min(360px, 100%); }
      .vb-switches { grid-row: 2; justify-self: center; }
      .vb-tools { grid-row: 3; justify-content: center; }
      :host(:not(.vb-centred)) .vb-search:empty + .vb-tools { grid-row: 1; }
    }
  `],
  template: `
    @if (switches()) { <div class="vb-switches"><ng-content select="[vbSwitches]" /></div> }
    <div class="vb-search"><ng-content select="[vbSearch]" /></div>
    <div class="vb-tools"><ng-content select="[vbTools]" /></div>
  `,
})
export class ViewBarComponent {
  protected readonly switches = contentChild(ViewBarSwitchesSlotDirective);
}
