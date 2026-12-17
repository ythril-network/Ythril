/**
 * The state a WebGL2 view shows when it cannot draw (Q-1118, D7 as amended by V7): no WebGL2 at start, a graphics context the browser took
 * away, or a throw inside a draw. One state for every WebGL2 view (the Graph tab's cloud, the Data model scene), built on the shared error
 * state (shared/error-state.component.ts), so each has a message and Retry and none falls back to a blank or frozen canvas.
 *
 * The words name what could not be drawn through a subject parameter ("the data model"), never "the graph": the caller passes its subject,
 * already translated, and this component picks the sentence for the reason. A view that already has words of its own for a reason passes
 * them as `message`, which replaces the shared sentence (the Graph tab keeps its graph.cloud.* sentences).
 *
 * What it prevents: a second, differently worded copy of the unavailable state per view, and a state with no way back (Retry is always there;
 * the caller's handler makes a new canvas, since a lost canvas answers with its dead context).
 *
 * Usage:
 *   <app-webgl2-unavailable reason="lost" [subject]="'brain.dataModel.glSubject' | transloco" (retry)="restart()" />
 */
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { ErrorStateComponent } from '../../shared/error-state.component';

/** Why the view cannot draw: no WebGL2 context at start, a lost context, a throw inside a draw, or the code that draws did not download. */
export type Webgl2Unavailable = 'noContext' | 'lost' | 'failed' | 'loadFailed';

/** The shared sentence for each reason; each takes {{subject}}. */
const SENTENCE: Readonly<Record<Webgl2Unavailable, string>> = {
  noContext: 'webgl2.unavailable.noContext',
  lost: 'webgl2.unavailable.lost',
  failed: 'webgl2.unavailable.failed',
  loadFailed: 'webgl2.unavailable.loadFailed',
};

@Component({
  selector: 'app-webgl2-unavailable',
  standalone: true,
  imports: [ErrorStateComponent, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-error-state [message]="message() || (sentence() | transloco: { subject: subject() })" (retry)="retry.emit()" />`,
})
export class Webgl2UnavailableComponent {
  /** Why the view cannot draw. */
  readonly reason = input.required<Webgl2Unavailable>();
  /** What could not be drawn, translated by the caller ("the data model"). */
  readonly subject = input<string>('');
  /** A view's own sentence for this reason; replaces the shared one when set. */
  readonly message = input<string>('');
  /** Retry was pressed: the caller draws again on a new canvas. */
  readonly retry = output<void>();

  protected readonly sentence = computed(() => SENTENCE[this.reason()]);
}
