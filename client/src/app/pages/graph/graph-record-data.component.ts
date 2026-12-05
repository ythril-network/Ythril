import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { Entity } from '../../core/api.types';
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
 * The Data tab of the Graph tab's record panel (Q-1077; row B4 of the f48 decomposition, mockup C): what today's record card shows, from the
 * record's own read. The description (long prose clamped to four lines with Show all), created and updated through the shared date formatter
 * (`<app-instant>`), the properties through the shared properties view (its Table and JSON switch; JSON lays them out indented), and the tags.
 *
 * What it prevents: a blank heading over nothing. A section the record has nothing for is left out; the two times always show.
 */
@Component({
  selector: 'app-graph-record-data',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, InstantComponent, PropertiesViewComponent],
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
      <span class="data-date data-created"><span class="data-k">{{ 'graph.data.created' | transloco }}</span><app-instant [value]="entity().createdAt" /></span>
      <span class="data-date data-updated"><span class="data-k">{{ 'graph.data.updated' | transloco }}</span><app-instant [value]="entity().updatedAt" /></span>
    </div>
    @if (entity().description; as d) {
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
        <app-properties-view [properties]="entity().properties" />
      </section>
    }
    @if (entity().tags?.length) {
      <section class="data-sec">
        <h3>{{ 'common.form.tags' | transloco }}</h3>
        <div class="data-tags">
          @for (t of entity().tags; track $index) { <span class="data-tag">{{ t }}</span> }
        </div>
      </section>
    }
  `,
})
export class GraphRecordDataComponent {
  readonly entity = input.required<Entity>();

  protected readonly expanded = signal(false);
  protected readonly long = computed(() => isLongProse(this.entity().description ?? ''));
  protected readonly hasProperties = computed(() => Object.keys(this.entity().properties ?? {}).length > 0);
}
