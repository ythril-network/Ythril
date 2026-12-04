import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { Entity } from '../../core/api.types';

/** Interface stub (Q-1077): the Data tab of the Graph tab's record panel, specified before it is built. */
@Component({
  selector: 'app-graph-record-data',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ``,
})
export class GraphRecordDataComponent {
  readonly entity = input.required<Entity>();
}
