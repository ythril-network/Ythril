/**
 * The visually hidden list of the records in view on the Graph tab (bundle-441, Q-1085 R29; design 5.3, challenge F9).
 *
 * A screen reader cannot read the cloud's dots, so this list names what the picture shows: the pick's neighbourhood, else the search's
 * matches, else the most connected records, in the order `recordsInView` gives. The tab hands it the same array it hands the record panel's
 * Neighbourhood list, so what is named here is what a reader can reach by Tab there or in the whole-space panel.
 *
 * What it prevents: a second set of Tab stops for the same records (nothing here is focusable; the side lists carry the buttons), and a
 * record name rendered as markup (names are bound as text).
 */
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';

@Component({
  selector: 'app-graph-cloud-sr-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe],
  template: `
    <ul class="sr-only" [attr.aria-label]="'graph.cloud.srList' | transloco">
      @for (i of records(); track i) { <li>{{ names()[i] }}</li> }
    </ul>
  `,
})
export class GraphCloudSrListComponent {
  /** The cloud's names, by record index. */
  readonly names = input.required<readonly string[]>();
  /** The records in view, in the order they are named (`recordsInView`). */
  readonly records = input.required<Int32Array>();
}
