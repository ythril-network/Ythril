import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { MenuEntry } from '../../core/graph-cloud/filters';
import { KIND_TOKEN } from '../../core/graph-cloud/kind-palette';
import { RECORD_KINDS, isRecordKind, kindWordKey, type RecordKind } from '../../core/graph-cloud/record-kinds';
import { ViewBarPillComponent } from '../../shared/view-bar/view-bar-pill.component';
import { typeSwatch } from './graph-type-swatch';

/** The swatch of an entity, which the cloud colours by its type: the first type's colour stands for the kind. */
const ENTITY_SWATCH = typeSwatch(0);

/** The swatch of each kind, by its index in `RECORD_KINDS`: a kind's own token, the entity the first type's. */
const SWATCH: readonly string[] = RECORD_KINDS.map((_, k) => KIND_TOKEN[k] ?? ENTITY_SWATCH);

/**
 * The kind filters of the Graph tab's tools row (bundle-443, Q-1090; design revision 2: C-F1, C-F2, C-F8): one pressed pill per kind of record
 * the cloud holds, the bar's one on/off control with the kind's colour as a swatch and the kind's word from the shared kind module (the entity
 * pill says the Entities word of the Brain tabs). A pill pressed off hides that kind's dots and the lines at them, through the tab's filter.
 *
 * What it prevents: a lone pill whose only act is to empty the picture. With one kind in the cloud there is nothing to choose between, and no
 * pill is drawn.
 */
@Component({
  selector: 'app-graph-kind-pills',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, ViewBarPillComponent],
  styles: [`:host { display: contents; }`],
  template: `
    @if (entries().length > 1) {
      @for (e of entries(); track e.key) {
        <app-view-bar-pill class="cloud-kind" [attr.data-kind]="e.key" [pressed]="!hidden().has(kindOf(e))" [swatch]="swatchOf(e)"
          [label]="wordOf(e) | transloco" (press)="toggle(e)" />
      }
    }
  `,
})
export class GraphKindPillsComponent {
  /** The kinds the cloud holds, in `RECORD_KINDS` order (`kindEntries`). */
  readonly entries = input.required<readonly MenuEntry[]>();
  readonly hidden = input.required<ReadonlySet<RecordKind>>();
  readonly hiddenChange = output<ReadonlySet<RecordKind>>();

  protected kindOf(e: MenuEntry): RecordKind { return isRecordKind(e.key) ? e.key : 'entity'; }
  protected wordOf(e: MenuEntry): string { return kindWordKey(this.kindOf(e)); }
  protected swatchOf(e: MenuEntry): string { return SWATCH[RECORD_KINDS.indexOf(this.kindOf(e))] ?? ENTITY_SWATCH; }

  protected toggle(e: MenuEntry): void {
    const next = new Set(this.hidden()), kind = this.kindOf(e);
    if (next.has(kind)) next.delete(kind); else next.add(kind);
    this.hiddenChange.emit(next);
  }
}
