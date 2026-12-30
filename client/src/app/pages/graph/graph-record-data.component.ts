import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { RecordKind } from '../../core/graph-cloud/record-kinds';
import { ChronoDateComponent } from '../../shared/chrono-date.component';
import { InstantComponent } from '../../shared/instant.component';
import { PropertiesViewComponent } from '../../shared/properties-view.component';

/** Prose with more lines than this is clamped to them, with Show all (mockup C). */
export const CLAMP_LINES = 4;
/** Prose longer than this many characters is taken to run past `CLAMP_LINES` lines of the panel's width. */
export const CLAMP_CHARS = 280;

/** Whether `text` runs past the clamp: by its length or by its own line breaks. Decided from the text, never measured, so it is the same in every browser and in a test. */
export function isLongProse(text: string): boolean {
  return text.length > CLAMP_CHARS || text.split('\n').length > CLAMP_LINES;
}

/**
 * A record of any kind as its read answers it, the fields the Data tab shows (an entity, a fact, a chrono entry or a file's metadata). A fact's
 * whole statement is `fact`; a chrono entry's `type`, `status`, `startsAt` and `endsAt`; a file's `path`.
 */
export interface ShownRecord {
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly fact?: string;
  readonly type?: string;
  readonly status?: string;
  readonly startsAt?: string;
  readonly endsAt?: string;
  readonly path?: string;
}

/**
 * The Data tab of the Graph tab's record panel (Q-1077; row B4 of the f48 decomposition, mockup C): what today's record card shows, from the
 * record's own read. The description (long prose clamped to four lines with Show all), created and updated through the shared date formatter
 * (`<app-instant>`), the properties through the shared properties view (its Table and JSON switch; JSON lays them out indented), and the tags.
 * For the other kinds of record (bundle-443, D-F6): a fact's whole statement (the cloud's name is cut), a chrono entry's type, status and dates,
 * a file's path.
 *
 * What it prevents: a blank heading over nothing. A section the record has nothing for is left out; the two times always show.
 */
@Component({
  selector: 'app-graph-record-data',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, ChronoDateComponent, InstantComponent, PropertiesViewComponent],
  styles: [`
    :host { display: block; }
    .data-dates { display: flex; flex-wrap: wrap; gap: 4px 16px; padding: 10px 14px; border-bottom: 1px solid var(--border); font-size: 12px; }
    .data-date { display: inline-flex; gap: 6px; align-items: baseline; color: var(--text-primary); }
    .data-k { color: var(--text-muted); }
    .data-sec { padding: 12px 14px; border-bottom: 1px solid var(--border); }
    .data-sec:last-child { border-bottom: 0; }
    .data-sec h3 { margin: 0 0 8px; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); }
    .data-desc { margin: 0; color: var(--text-primary); font-size: 13px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
    .data-desc.clamp { display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
    .data-more { margin-top: 4px; padding: 2px 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: 12px; cursor: pointer; }
    .data-more:hover { text-decoration: underline; }
    .data-more:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .data-tags { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
    .data-tag { max-width: 100%; overflow-wrap: anywhere; padding: 1px 8px; border: 1px solid var(--border); border-radius: 999px; background: var(--bg-surface); color: var(--text-primary); font-size: 11.5px; }
  `],
  template: `
    <div class="data-dates">
      <span class="data-date data-created"><span class="data-k">{{ 'graph.data.created' | transloco }}</span><app-instant [value]="record().createdAt" /></span>
      <span class="data-date data-updated"><span class="data-k">{{ 'graph.data.updated' | transloco }}</span><app-instant [value]="record().updatedAt" /></span>
      @if (kind() === 'chrono') {
        @if (record().startsAt; as s) { <span class="data-date"><span class="data-k">{{ 'graph.data.starts' | transloco }}</span><app-chrono-date inline [value]="s" /></span> }
        @if (record().endsAt; as s) { <span class="data-date"><span class="data-k">{{ 'graph.data.ends' | transloco }}</span><app-chrono-date inline [value]="s" /></span> }
      }
    </div>
    @if (kind() === 'fact' && record().fact; as f) {
      <section class="data-sec"><h3>{{ 'graph.data.statement' | transloco }}</h3><p class="data-desc">{{ f }}</p></section>
    }
    @if (kind() === 'file' && record().path; as path) {
      <section class="data-sec"><h3>{{ 'graph.data.path' | transloco }}</h3><p class="data-desc">{{ path }}</p></section>
    }
    @if (kind() === 'chrono') {
      <section class="data-sec data-chrono">
        @if (record().type; as t) { <span class="data-date"><span class="data-k">{{ 'graph.data.chronoType' | transloco }}</span>{{ t }}</span> }
        @if (record().status; as s) { <span class="data-date"><span class="data-k">{{ 'graph.data.status' | transloco }}</span>{{ s }}</span> }
      </section>
    }
    @if (record().description; as d) {
      <section class="data-sec">
        <h3>{{ 'common.form.description' | transloco }}</h3>
        <p class="data-desc" [class.clamp]="long() && !expanded()">{{ d }}</p>
        @if (long()) {
          <button type="button" class="data-more" [attr.aria-expanded]="expanded()" (click)="expanded.set(!expanded())">
            {{ (expanded() ? 'graph.data.showLess' : 'graph.data.showAll') | transloco }}
          </button>
        }
      </section>
    }
    @if (hasProperties()) {
      <section class="data-sec">
        <h3>{{ 'common.form.properties' | transloco }}</h3>
        <app-properties-view [properties]="record().properties" />
      </section>
    }
    @if (record().tags?.length) {
      <section class="data-sec">
        <h3>{{ 'common.form.tags' | transloco }}</h3>
        <div class="data-tags">
          @for (t of record().tags; track $index) { <span class="data-tag">{{ t }}</span> }
        </div>
      </section>
    }
  `,
})
export class GraphRecordDataComponent {
  /** The record of any kind, as its read answered it. */
  readonly record = input.required<ShownRecord>();
  /** Which kind of record it is: the fields shown beside the shared ones follow it. */
  readonly kind = input<RecordKind>('entity');

  protected readonly expanded = signal(false);
  protected readonly long = computed(() => isLongProse(this.record().description ?? ''));
  protected readonly hasProperties = computed(() => Object.keys(this.record().properties ?? {}).length > 0);
}
