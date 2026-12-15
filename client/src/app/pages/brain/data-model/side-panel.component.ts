/**
 * The shell both side panels of the Data model tab stand in (bundle-431, Q-1058; design 3, 9.3, 9.5, 9.10): an `aside` labelled by its
 * heading, one chevron button that collapses it to a rail and opens it again, and the panel's own content projected as its body.
 *
 * - The chevron is the APG disclosure: `aria-expanded` says whether the body is open, `aria-controls` names the body while there is one (collapsed,
 *   the body is removed, so it names nothing); its label stays one label while it toggles.
 * - Collapsed, the body is gone and the rail shows the heading written vertically beside the chevron.
 * - Open, the body scrolls alone under a sticky heading (design 9.8); the panel's width is the tab's to set (264 px left, 330 px right).
 * - Below 600 px (`PHONE_QUERY`, Q-1060) the rail is a full-width bar instead: 44 px high, a 44 px chevron, the heading written across.
 *
 * ## What it prevents
 *
 * Two panels that collapse differently, and a collapse that changes what is selected: the shell knows nothing of the selection, its only
 * output is `collapsedChange` (the `collapsed` input and it make the two-way `[(collapsed)]`).
 */
import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { PHONE_QUERY } from './phone';

/** The ids of each shell's heading and body, one pair per panel on the page. */
let nextId = 0;

/** A collapsed panel's rail, px: the width the shell sets, and the tab's measure of what a collapsed panel leaves the scene. */
export const RAIL_W = 38;

@Component({
  selector: 'app-side-panel',
  standalone: true,
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // data-keeps-keys: the scene's camera keys do not act while focus is in a panel (the scene's KEEPS_KEYS, design 8.5 m8)
  host: { '[class.collapsed]': 'isCollapsed()', '[attr.data-side]': 'side()', 'data-keeps-keys': '' },
  styles: [`
    :host { display: flex; flex-direction: column; min-height: 0; min-width: 0; background: var(--bg-secondary); }
    :host([data-side='left']) { border-right: 1px solid var(--border); }
    :host([data-side='right']) { border-left: 1px solid var(--border); }
    :host(.collapsed) { flex: 0 0 ${RAIL_W}px; width: ${RAIL_W}px; }
    aside { display: flex; flex-direction: column; flex: 1 1 0; min-height: 0; font-size: 12.5px; color: var(--text-primary); }
    .side-head { position: sticky; top: 0; z-index: 1; display: flex; align-items: flex-start; gap: 6px; padding: 8px 8px 8px 12px;
      background: var(--bg-secondary); border-bottom: 1px solid var(--border); }
    h2 { flex: 1 1 auto; min-width: 0; margin: 2px 0 0; font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
    h2:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .side-chevron { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0;
      border: 1px solid var(--border); border-radius: 4px; background: var(--bg-elevated, var(--bg-secondary)); color: var(--text-secondary); cursor: pointer;
      font-size: 13px; line-height: 1; }
    .side-chevron:hover { color: var(--text-primary); }
    .side-chevron:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .side-body { flex: 1 1 0; min-height: 0; overflow-y: auto; }
    /* the rail: the chevron at the top, the heading under it written vertically */
    :host(.collapsed) .side-head { flex-direction: column-reverse; justify-content: flex-end; align-items: center; padding: 8px 0; border-bottom: none; height: 100%; }
    .side-rail-heading { writing-mode: vertical-rl; margin: 8px 0 0; font-size: 12.5px; font-weight: 600; color: var(--text-secondary);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-height: calc(100% - 40px); }
    :host([data-side='left']) .side-rail-heading { transform: rotate(180deg); }
    @media (forced-colors: active) { .side-chevron { border-color: ButtonText; } }
    /*
     * a phone (Q-1060, vet C2): the panel stands full width under the drawing; folded, it is a bar 44 px high with a 44 px chevron and its
     * heading written across, not a rail; open, its body flows in the page, which scrolls, rather than taking a share of a height it has none of
     */
    @media ${PHONE_QUERY} {
      :host, :host(.collapsed) { flex: none; width: auto; }
      /* the host is a column the page gives no height, so an aside of basis 0 collapsed it to nothing: both bars then stood at one y, and the Details bar
         covered the Statistics bar, which no tap reached (drive DR1). The aside takes its content's height, and the panels stack. */
      aside { flex: none; }
      :host(.collapsed) .side-head { flex-direction: row; justify-content: space-between; align-items: center; height: 44px; padding: 0 0 0 12px;
        border-bottom: 1px solid var(--border); }
      .side-rail-heading { writing-mode: horizontal-tb; margin: 0; max-height: none; }
      :host([data-side='left']) .side-rail-heading { transform: none; }
      .side-head { align-items: center; padding: 0 0 0 12px; }
      .side-chevron { width: 44px; height: 44px; border-width: 0 0 0 1px; border-radius: 0; }
      .side-chevron > span { display: inline-block; transform: rotate(90deg); }
      :host([data-side='right']) .side-chevron > span { transform: rotate(-90deg); }
      .side-body { flex: none; overflow: visible; }
    }
  `],
  template: `
    <aside [attr.aria-labelledby]="headingId">
      <!-- one chevron element in both states, so a keyboard press keeps the focus on it; the rail puts it above the heading by CSS -->
      <div class="side-head">
        <!-- tabindex -1: the page puts the focus here when a pick inside the panel took away the button that had it -->
        <h2 [id]="headingId" tabindex="-1" [class.side-rail-heading]="isCollapsed()">{{ heading() }}</h2>
        <button type="button" class="side-chevron" [attr.aria-expanded]="!isCollapsed()" [attr.aria-controls]="isCollapsed() ? null : bodyId"
          [attr.aria-label]="toggleLabel() | transloco" (click)="toggle(!isCollapsed())">
          <span aria-hidden="true">{{ glyph() }}</span>
        </button>
      </div>
      @if (!isCollapsed()) {
        <div class="side-body" [id]="bodyId"><ng-content /></div>
      }
    </aside>
  `,
})
export class SidePanelComponent {
  /** Which side of the scene the panel stands on: the chevron points away from the scene when open. */
  readonly side = input.required<'left' | 'right'>();
  /** The panel's subject: its heading open, the rail's vertical words collapsed, and the `aside`'s name. */
  readonly heading = input.required<string>();
  /** Whether the panel is a rail, as the page holds it (`[(collapsed)]`). */
  readonly collapsed = input<boolean>(false);
  /** The chevron was pressed: whether the panel is now a rail. The shell's one output. */
  readonly collapsedChange = output<boolean>();
  /** Whether the panel is a rail now: the page's value, until the chevron changes it. */
  protected readonly isCollapsed = linkedSignal(() => this.collapsed());

  protected readonly headingId = `side-heading-${++nextId}`;
  protected readonly bodyId = `side-body-${nextId}`;
  protected toggle(collapsed: boolean): void {
    this.isCollapsed.set(collapsed);
    this.collapsedChange.emit(collapsed);
  }

  /** Open, the chevron points to the panel's own edge (it folds that way); collapsed, toward the scene (it opens that way). */
  protected readonly glyph = computed(() => ((this.side() === 'left') !== this.isCollapsed() ? '‹' : '›'));
  /** The chevron's one label, the panel's name; `aria-expanded` says whether it is open (design 9.10). */
  protected readonly toggleLabel = computed(() => (this.side() === 'left' ? 'brain.dataModel.panel.statistics' : 'brain.dataModel.panel.details'));
}
