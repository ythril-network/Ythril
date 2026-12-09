/**
 * The whole-space panel of the Graph tab (bundle-441, Q-1082 R4 and R5, Q-1083 R14, Q-1085 R28; design 5.3, guard G7, vet g1's lists).
 *
 * It takes the record panel's slot while nothing is picked. With a search set it lists the matches in the order the search gave them (most
 * connected first) under a heading that counts them, and says so when nothing matches; with none it lists the most connected shown records.
 * Each row is a button that picks its record, with the type's swatch, the name and the degree. Below, every type with its count and an Only
 * button that shows that type alone. No explanatory text: what the panel is for is the help toggle's whole-space line.
 *
 * What it prevents:
 * - A list of a large space rendered as one button per record: the rows stop at {@link IN_VIEW_CAP}, and a line says how many more are not
 *   listed, so the cap is visible and no caller hands the panel a slice of its own.
 * - A row whose order the reader cannot see: each row shows the degree the list is ordered by.
 * - A record name rendered as markup: names are bound as text.
 */
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { GraphCloud } from '../../core/graph-cloud/cloud';
import type { MenuEntry } from '../../core/graph-cloud/filters';
import { IN_VIEW_CAP } from '../../core/graph-cloud/in-view';
import { isSearching } from '../../core/graph-cloud/search';
import { PluralText } from '../../core/plural-text.service';
import { GraphRecordRowComponent } from './graph-record-row.component';
import { namedTypeSwatch } from './graph-type-swatch';

let wholePanels = 0;

@Component({
  selector: 'app-graph-whole-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, GraphRecordRowComponent],
  styles: [`
    :host { display: flex; flex-direction: column; min-height: 0; overflow: auto; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-surface);
      scroll-padding-top: 8px; }
    .whole { padding: 12px 14px; }
    .whole-title { margin: 0 0 10px; font-size: 13px; font-weight: 600; color: var(--text-primary); }
    .whole-help { margin: 0 0 8px; font-size: 12.5px; line-height: 1.5; color: var(--text-secondary); }
    .whole-head { display: flex; align-items: baseline; gap: 6px; margin: 14px 0 6px; font-size: 12px; font-weight: 600; text-transform: uppercase;
      letter-spacing: 0.04em; color: var(--text-secondary); }
    .whole-head:first-of-type { margin-top: 0; }
    .whole-count { font-variant-numeric: tabular-nums; color: var(--text-muted); font-weight: 400; }
    .whole-list, .whole-types { list-style: none; margin: 0; padding: 0; }
    .whole-only { font: inherit; color: var(--text-primary); cursor: pointer; }
    .whole-name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .whole-degree { flex: none; color: var(--text-muted); font-variant-numeric: tabular-nums; }
    .swatch { flex: none; width: 8px; height: 8px; border-radius: 50%; }
    .whole-none, .whole-more { margin: 4px 0; color: var(--text-muted); font-size: 12px; }
    .whole-type { display: flex; align-items: center; gap: 8px; min-height: 24px; font-size: 12.5px; }
    .whole-type.off .whole-name { color: var(--text-muted); text-decoration: line-through; }
    .whole-only { flex: none; min-height: 24px; padding: 0 9px; border: 1px solid var(--border); border-radius: 12px; background: var(--bg-elevated); font-size: 11.5px; }
    .whole-only:hover { border-color: var(--text-muted); }
    button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    @media (forced-colors: active) { .swatch { forced-color-adjust: none; border: 1px solid CanvasText; } }
  `],
  template: `
    <section class="whole" [attr.aria-labelledby]="titleId">
      <!-- the tab's focus home without WebGL2, where the canvas is hidden (review-c 2): focusable by script, not a Tab stop -->
      <h2 class="whole-title" tabindex="-1" [id]="titleId">{{ 'graph.cloud.panel.title' | transloco }}</h2>
      @if (help()) {
        <p class="whole-help">{{ 'graph.cloud.help.whole' | transloco }}</p>
        <p class="whole-help">{{ 'graph.cloud.help.orbit' | transloco }}</p>
        <p class="whole-help">{{ 'graph.cloud.help.search' | transloco }}</p>
        <p class="whole-help">{{ 'graph.cloud.pullHint' | transloco }}</p>
        <p class="whole-help">{{ 'graph.cloud.help.kinds' | transloco }}</p>
        <p class="whole-help">{{ 'graph.cloud.help.walk' | transloco }}</p>
      }
      @if (searching()) {
        <h3 class="whole-head">{{ 'graph.cloud.panel.matches' | transloco }} <span class="whole-count">{{ all().length }}</span></h3>
        <!-- no live region of its own: the tab's polite region already says the count (review-c 6) -->
        @if (all().length === 0) { <p class="whole-none">{{ 'graph.cloud.search.none' | transloco }}</p> }
      } @else {
        <h3 class="whole-head">{{ 'graph.cloud.panel.mostConnected' | transloco }}</h3>
      }
      @if (listed().length > 0) {
        <ul class="whole-list">
          @for (i of listed(); track i) {
            <li><app-graph-record-row [cloud]="cloud()" [index]="i" (press)="pick.emit($event)" /></li>
          }
        </ul>
      }
      @if (notListed() > 0) { <p class="whole-more">{{ moreText() }}</p> }
      <h3 class="whole-head">{{ 'graph.cloud.panel.types' | transloco }}</h3>
      <ul class="whole-types">
        @for (t of types(); track t.key) {
          <li class="whole-type" [class.off]="hiddenTypes().has(t.key)">
            <span class="swatch" aria-hidden="true" [style.background]="typeSwatchOf(t.key)"></span>
            <span class="whole-name">{{ t.label }}</span>
            <span class="whole-degree">{{ t.count }}</span>
            <button type="button" class="whole-only" [attr.aria-label]="'graph.cloud.panel.onlyLabel' | transloco: { type: t.label }"
              (click)="onlyType.emit(t.key)">{{ 'graph.cloud.panel.only' | transloco }}</button>
          </li>
        }
      </ul>
    </section>
  `,
})
export class GraphWholePanelComponent {
  private readonly plural = inject(PluralText);

  readonly cloud = input.required<GraphCloud>();
  /** The search's matches, most connected first; null with no search set. */
  readonly matches = input<Int32Array | null>(null);
  /** The shown records, most connected first (`mostConnected`). */
  readonly mostConnected = input.required<Int32Array>();
  /** The types with their counts, as the Entity types menu lists them. */
  readonly types = input.required<readonly MenuEntry[]>();
  readonly hiddenTypes = input.required<ReadonlySet<string>>();
  /** The search text applied; blank lists the most connected. */
  readonly search = input('');
  /** How many records the filters show: the most-connected list, capped, says how many of them it does not list (review-c 4). */
  readonly shownCount = input.required<number>();
  /** The app's Help switch is on: what the panel and search do is said under the title (mockup C r2). */
  readonly help = input(false);
  /** A record picked from a list, by its index in the cloud. */
  readonly pick = output<number>();
  /** Only this type shown: every other hidden, the labels as they were. */
  readonly onlyType = output<string>();

  protected readonly titleId = `graph-whole-title-${++wholePanels}`;
  protected readonly searching = computed(() => isSearching(this.search()) && this.matches() !== null);
  /** The records the list stands for: every match, or the most connected, which come capped already. */
  protected readonly all = computed(() => (this.searching() ? this.matches() ?? new Int32Array(0) : this.mostConnected()));
  protected readonly listed = computed(() => this.all().subarray(0, IN_VIEW_CAP));
  /** The records the list stands for but does not name: matches past the cap, or shown records past the most connected. */
  protected readonly notListed = computed(() => Math.max(0, (this.searching() ? this.all().length : this.shownCount()) - this.listed().length));
  protected readonly moreText = computed(() => this.plural.text('graph.cloud.panel.more', this.notListed()));

  protected typeSwatchOf(name: string): string { return namedTypeSwatch(this.cloud(), name); }
}
