import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/** What the cloud knows of a picked record, enough for the panel's header before the record is read. */
export interface PanelRecord {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly relations: number;
  /** The space that holds the record: the cloud's own, or on a personal view the member it came from. */
  readonly space: string;
}

/** Interface stub (Q-1077): the record panel a pick in the Graph tab's cloud opens, specified before it is built. */
@Component({
  selector: 'app-graph-record-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ``,
})
export class GraphRecordPanelComponent {
  readonly record = input.required<PanelRecord>();
  readonly closed = output<void>();
}
