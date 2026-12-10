import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { ActiveLanguage } from '../../core/active-language';
import { pageTranslator } from '../../core/page-translator';
import { formatCount } from '../../core/plural-text';
import type { CloudCut } from '../../core/graph-cloud/cloud';
import { PluralText } from '../../core/plural-text.service';
import { kindWordKey, type RecordKind } from '../../core/graph-cloud/record-kinds';
import { GRAPH_PHONE_MAX_WIDTH } from './graph-cloud.styles';
import { ALL_MAX_RECORDS } from './graph-cloud-read';

/**
 * The cut notice under the Graph tab's counts, in the stage's readout (bundle-443, Q-1101; design revision 2: C-F6, A-F2): a cloud the server cut to its ceiling says
 * "Loaded N of M records", in the counts' one wording with the language's plural forms and number format, in a status region, with Load all.
 *
 * What it prevents:
 * - A cut cloud read as the whole space: the notice is drawn whenever the answer carries a cut, and only then, in the readout at the stage's top
 *   (a laptop's stage foot is under the page's fold, so a notice drawn there was not seen: drive 3, V1).
 * - A press that asks twice, or a wait that says nothing: Load all is disabled and aria-busy while its read is in flight, and a refusal or a
 *   give-up is said in words beside it.
 * - A cut of the lines alone that reads as whole: where every record was loaded and only lines were cut, the notice says the lines' shown of
 *   total ("Loaded 4 of 9 lines"), not "Loaded 5 of 5 records" beside Load all.
 * - A cut that hides which kind it cut: where the answer's `byKind` shows a kind with fewer loaded than it holds, the notice says that kind's
 *   shown of total beside the records' ("Memories: 3 of 5").
 * - A promise Load all cannot keep: past the hard maximum of an `all=1` read (`ALL_MAX_RECORDS`) the notice says Load all cannot show more.
 * - A button that repeats its own read: once the cloud shown is Load all's answer (`allLoaded`) and is still cut, Load all is gone and the notice
 *   and its maximum line stay.
 * - Help on the page with the Help setting off: the notice's explanation is drawn only with `help`.
 */
@Component({
  selector: 'app-graph-cut-notice',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe],
  styles: [`
    :host { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; max-width: 100%; pointer-events: auto;
      font-size: 11.5px; color: var(--text-muted); }
    .cut-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 4px 8px; padding: 4px 8px;
      background: color-mix(in srgb, var(--bg-primary) 85%, transparent); border: 1px solid var(--border); border-radius: 6px; }
    .cut-text { margin: 0; font-variant-numeric: tabular-nums; color: var(--text-primary); }
    .cut-note, .cut-help { margin: 0; max-width: 360px; text-align: right; }
    .cut-failed { color: var(--danger, var(--text-primary)); }
    .cut-load { min-height: 24px; padding: 0 9px; border: 1px solid var(--border); border-radius: 12px; background: var(--bg-elevated); color: var(--text-primary);
      font: inherit; cursor: pointer; }
    .cut-load:disabled { cursor: default; opacity: 0.6; }
    .cut-load:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    @media (forced-colors: active) { .cut-row { border-color: CanvasText; } }
    @media (max-width: ${GRAPH_PHONE_MAX_WIDTH}px) { :host { font-size: 10.5px; } }
  `],
  template: `
    @if (help()) { <p class="cut-help">{{ 'graph.cloud.help.cut' | transloco }}</p> }
    <div class="cut-row" role="status">
      <p class="cut-text">{{ text() }}</p>
      @if (kindTexts().length > 0) { <p class="cut-text cut-kinds">{{ kindTexts().join(' · ') }}</p> }
      @if (!allLoaded()) {
        <button type="button" class="cut-load" [disabled]="busy()" [attr.aria-busy]="busy() ? 'true' : null" (click)="loadAll.emit()">{{ 'graph.cloud.cut.loadAll' | transloco }}</button>
      }
    </div>
    @if (failed()) { <p class="cut-note cut-failed" role="alert">{{ 'graph.cloud.cut.failed' | transloco }}</p> }
    @if (overMax()) { <p class="cut-note">{{ 'graph.cloud.cut.max' | transloco: { limit: limitText() } }}</p> }
  `,
})
export class GraphCutNoticeComponent {
  private readonly plural = inject(PluralText);
  private readonly active = inject(ActiveLanguage);
  /** Says a key in the language the page shows, and moves when the words arrive: the sentences below are computed, so they must read it. */
  private readonly say = pageTranslator();

  readonly cut = input.required<CloudCut>();
  /** Load all is waiting for its answer. */
  readonly busy = input(false);
  /** The last Load all was refused or gave up. */
  readonly failed = input(false);
  /** The app's Help setting is on. */
  readonly help = input(false);
  /** The cloud shown is already Load all's answer: pressing it again would repeat the same read, so the button is gone and the cut is only said. */
  readonly allLoaded = input(false);
  readonly loadAll = output<void>();

  /** The hard maximum in the page's number format, as the counts are said. */
  protected readonly limitText = computed(() => formatCount(this.active.language() || 'en', ALL_MAX_RECORDS));
  /**
   * The records' shown of total; when every record was loaded and only lines were cut, the lines' ("Loaded 4 of 9 lines"), so the notice always
   * names what was cut. A read its deadline stopped before it could count the lines it did not reach answers a total no larger than what it
   * shows; "Loaded 3 of 3 lines" would read as whole, so that cut says the read stopped instead.
   */
  protected readonly text = computed(() => {
    const { records, edges } = this.cut();
    if (records.shown < records.total) return this.plural.text('graph.cloud.cut.notice', records.total, { shown: records.shown });
    return edges.shown < edges.total
      ? this.plural.text('graph.cloud.cut.lines', edges.total, { shown: edges.shown })
      : this.plural.text('graph.cloud.cut.linesStopped', edges.shown);
  });
  /** Each kind of which something was cut, with how many of it were loaded ("Memories: 3 of 5"), in the answer's kinds order. */
  protected readonly kindTexts = computed(() => (this.cut().records.byKind ?? [])
    .filter((s) => s.kind !== undefined && s.shown < s.total)
    .map((s) => this.plural.text('graph.cloud.cut.kind', s.total, { kind: this.say(kindWordKey(s.kind as RecordKind)), shown: s.shown })));
  protected readonly overMax = computed(() => this.cut().records.total > ALL_MAX_RECORDS);
}
