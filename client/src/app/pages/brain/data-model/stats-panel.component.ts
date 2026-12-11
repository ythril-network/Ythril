/**
 * The Data model tab's left panel (bundle-431, Q-1057; design 2, 8.6, 9.3, 9.8, 9.10, 10.4, 10.5): what the space holds, or what the selected
 * type, line or kind holds.
 *
 * - Nothing selected: the five busiest shown types (count, and share "of the records read"), the model's `truncated` in words, the types with
 *   no records, the undeclared types, the dangling edges.
 * - A type: its count and share, each field's fill (filled of scanned, `truncated` in words), the newest and last changed record (name, date),
 *   the facts, chrono and files linking to it, its edges out and in.
 * - A line: the pair's relationships with counts, both ways. A kind: the records of that kind linking to each shown type.
 *
 * Every type, relationship and kind name is a button that emits `pick`.
 *
 * ## What it prevents
 *
 * A panel that follows hover (its inputs are the selection and the shown scene only), and a hidden category still listed (every list reads
 * `shown`, never the whole model).
 */
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { ErModel } from '../../../core/er-model.types';
import type { SceneModel } from './er-scene-model';
import type { Selection } from './selection';
import type { StatsState } from './type-stats-queue';

@Component({
  selector: 'app-stats-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ``,
})
export class StatsPanelComponent {
  readonly model = input.required<ErModel>();
  readonly shown = input.required<SceneModel>();
  readonly selection = input<Selection | null>(null);
  readonly stats = input<StatsState>({ status: 'idle' });
  readonly pick = output<Selection>();
}
