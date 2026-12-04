/**
 * The Graph tab as the whole-space cloud (Q-1075, Q-1076): stub, built in the next commits.
 */
import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { GRAPH_CLOUD_STYLES } from './graph-cloud.styles';

@Component({
  selector: 'app-graph-cloud-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [GRAPH_CLOUD_STYLES],
  template: `<div class="cloud-stage"><canvas class="cloud-canvas"></canvas><div class="cloud-labels"></div></div>`,
})
export class GraphCloudComponent {
  @Input() set embeddedSpaceId(_v: string | undefined) { /* stub */ }
  @Input() set focusEntityId(_v: string | undefined) { /* stub */ }
}
