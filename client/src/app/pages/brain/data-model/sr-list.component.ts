/**
 * The Data model tab's visually hidden list (bundle-431, Q-1059; design 4, 8.7, 9.4, 9.10, 10.9): one item per drawn type, ordered by its count
 * and then its name, each naming its count and its relationships (the other end and their count), then one item per drawn kind box.
 *
 * Unlike the Graph tab's list (graph-cloud-sr-list.component.ts, read-only), this one is the keyboard route to selection: it is one Tab stop
 * with a roving tabindex (the arrow keys move it, Enter picks), it marks the selection with `aria-current`, and while focus is inside it it shows
 * as an overlay at the scene's corner that takes no layout space, so a keyboard reader sees where they are (WCAG 2.4.7).
 *
 * What it prevents: a screen reader or keyboard reader who cannot reach the scene's boxes, and a second, different order of the boxes (the
 * scene's arrow keys move in this list's order).
 *
 * Not built yet: the template is empty until Q-1059's build; its spec states what it must draw.
 */
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { ErModel } from '../../../core/er-model.types';
import type { SceneModel } from './er-scene-model';
import type { Selection } from './selection';

@Component({
  selector: 'app-data-model-sr-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ``,
})
export class DataModelSrListComponent {
  /** The scene without the switched-off kinds: the list names what it draws. */
  readonly shown = input.required<SceneModel>();
  /** The whole model: each type's relationships and their counts. */
  readonly model = input.required<ErModel>();
  /** The selected type, kind or line, marked with `aria-current`. */
  readonly selection = input<Selection | null>(null);
  /** An item was picked (Enter or a click). */
  readonly pick = output<Selection>();
}
