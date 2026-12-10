import { ChangeDetectionStrategy, Component, Directive, contentChild } from '@angular/core';

/**
 * Marks the content a host puts in the bar's left slot (`<span vbSwitches>`): the frame asks whether it is there, and only then centres the
 * search between the two sides (vet g1; Q-1056's centring on the Data model tab). The slot follows the search in the document and is drawn
 * left of it by grid placement from 1100 px, so Tab reaches the search, then the switches, at every width (bundle-431, design 9.1).
 */
@Directive({ selector: '[vbSwitches]', standalone: true })
export class ViewBarSwitchesSlotDirective {}

/**
 * Marks the content a host puts left of the search (`<span vbKinds>`; bundle-443, D1: the Graph tab's kind pills, as in mockup r2): the frame
 * asks whether it is there, and only then gives the row a column for it. A host fills this or the switches slot, never both. The slot follows the
 * search in the document, so Tab reaches the search first where it is the bar's first row (under 1100 px); the host draws its pills left of the search
 * in the one row (CSS `order`).
 */
@Directive({ selector: '[vbKinds]', standalone: true })
export class ViewBarKindsSlotDirective {}

/** The least height of the bar, in px: one row of 24 px pills with its padding. A host that lays a stage out under the bar reads this. */
export const VIEW_BAR_MIN_HEIGHT = 44;

/**
 * The shared view bar's frame (bundle-441, design 4.1; r2's `.bar#sq-bar`): the bar over the Graph tab's cloud and the Data model tab's scene.
 * It owns the layout only, in three slots filled by content projection: `[vbSwitches]` at the left, `[vbSearch]` and `[vbTools]` at the
 * right, where the help "?" ends the row. The Graph tab's kind pills fill a fourth, `[vbKinds]`, left of the search (a projected node that is its own
 * grid cell, so a host may hide it whole; it never shares the bar with the switches slot).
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
  host: { '[class.vb-centred]': '!!switches()', '[class.vb-has-kinds]': '!!kinds()' },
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
    /*
     * the switches follow the search in the document, so Tab reaches the search first at every width (bundle-431, design 9.1); in the one row they
     * are drawn left of it by placement, as the kind pills are by order
     */
    @media (min-width: 1100px) {
      :host(.vb-centred) .vb-switches { grid-row: 1; grid-column: 1; }
      :host(.vb-centred) .vb-search { grid-row: 1; grid-column: 2; }
      :host(.vb-centred) .vb-tools { grid-row: 1; grid-column: 3; }
    }
    .vb-switches { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
    /*
     * the kind pills left of the search (bundle-443, D1; mockup r2): one row when it fits. A flex row, so the search gives up width (down to 100 px)
     * before the tools drop to a second line; the tools take the width they need, the search at most 240 px of what is left.
     */
    @media (min-width: 1100px) {
      :host(.vb-has-kinds) { display: flex; flex-wrap: wrap; }
      :host(.vb-has-kinds) { column-gap: 8px; }
      :host(.vb-has-kinds) .vb-search { flex: 1 1 100px; max-width: 240px; }
      :host(.vb-has-kinds) .vb-tools { flex: 1 1 auto; }
    }
    .vb-switches, .vb-search, .vb-tools { min-width: 0; }
    .vb-tools { display: flex; justify-content: flex-end; }
    .vb-search:empty { display: none; }
    :host(:not(.vb-centred)) .vb-search:empty + .vb-tools { grid-column: 1 / -1; }
    @media (max-width: 1099px) {
      :host, :host(.vb-centred), :host(.vb-has-kinds) { grid-template-columns: minmax(0, 1fr); }
      .vb-search { grid-row: 1; justify-self: center; width: min(360px, 100%); }
      .vb-switches { grid-row: 2; justify-self: center; }
      .vb-tools { grid-row: 3; justify-content: center; }
      :host(:not(.vb-centred)) .vb-search:empty + .vb-tools { grid-row: 1; }
    }
  `],
  template: `
    <div class="vb-search"><ng-content select="[vbSearch]" /></div>
    @if (switches()) { <div class="vb-switches"><ng-content select="[vbSwitches]" /></div> }
    <ng-content select="[vbKinds]" />
    <div class="vb-tools"><ng-content select="[vbTools]" /></div>
  `,
})
export class ViewBarComponent {
  protected readonly switches = contentChild(ViewBarSwitchesSlotDirective);
  protected readonly kinds = contentChild(ViewBarKindsSlotDirective);
}
