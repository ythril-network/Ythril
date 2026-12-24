import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { RecallResult } from '../../core/api.types';
import { chunkLabel, type FileHitView } from './recall-grouping';

/**
 * The words for one hit of a file in the search results: the heading it sits under, and its text or what it is instead (`Q-1213`).
 *
 * It draws nothing for a hit of which only the record is known. The page draws that record itself, because its two buttons that
 * open and close every JSON tree reach the trees of its own template only.
 *
 * `display: contents`, so the lines stay items of the list entry they sit in.
 */
@Component({
  selector: 'app-file-hit-text',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe],
  styles: [`
    :host { display: contents; }
    .heading { font-size: 11px; color: var(--text-secondary); font-weight: 550; }
    .what { font-size: 12px; color: var(--text-secondary); }
    .text { white-space: pre-wrap; word-break: break-word; font-size: 12px; }
  `],
  template: `
    @if (heading(); as h) {
      <span class="heading">{{ h }}</span>
    }
    @if (view().itself) {
      <div class="what">{{ 'brain.query.fileItself' | transloco }}</div>
    }
    @if (view().text ?? view().path; as text) {
      <div class="text">{{ text }}</div>
    } @else if (view().passage) {
      <div class="what">{{ 'brain.query.passageNumber' | transloco: { number: view().passage } }}</div>
    }
  `,
})
export class FileHitTextComponent {
  readonly hit = input.required<RecallResult>();
  /** What `fileHitView` says of the hit. The page asks it, since only the page knows whether the fields were chosen. */
  readonly view = input.required<FileHitView>();
  /** The heading a passage sits under, when the chunker recorded one. */
  protected readonly heading = computed(() => chunkLabel(this.hit()));
}
