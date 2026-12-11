/**
 * The shell both side panels of the Data model tab stand in (bundle-431, Q-1058; design 3, 9.3, 9.5, 9.10): an `aside` labelled by its
 * heading, one chevron button that collapses it to a rail and opens it again, and the panel's own content projected as its body.
 *
 * - The chevron is the APG disclosure: `aria-expanded` says whether the body is open, `aria-controls` names the body; its label stays one
 *   label while it toggles.
 * - Collapsed, the body is gone and the rail shows the heading written vertically beside the chevron.
 *
 * ## What it prevents
 *
 * Two panels that collapse differently, and a collapse that changes what is selected: the shell knows nothing of the selection, its only
 * output is `collapsed`.
 */
import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';

@Component({
  selector: 'app-side-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ``,
})
export class SidePanelComponent {
  /** Which side of the scene the panel stands on: the chevron points away from the scene when open. */
  readonly side = input.required<'left' | 'right'>();
  /** The panel's subject: its heading open, the rail's vertical words collapsed, and the `aside`'s name. */
  readonly heading = input.required<string>();
  /** Whether the panel is a rail. */
  readonly collapsed = model<boolean>(false);
}
