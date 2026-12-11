/**
 * The Data model tab's right panel (bundle-431, Q-1058; design 3, 8.6, 9.8, 9.9, 10.7, 10.8): the selected item's schema.
 *
 * - A type: its description, its record count as the link to the Entities tab filtered to it (`typeRecordsLink`), one row per field (name,
 *   type, description, required, allowed values, pattern), its rules as sentences (`schemaRuleWords`), its relationships. For a token that may
 *   change the schema, the pencil, which emits `editType`.
 * - A line: its relationships, each with its description where the edge type's schema has one. A kind: its totals.
 * - Nothing selected: nothing.
 *
 * The rows come from the ER model; description, allowed values and pattern from the meta's schema of the type the field is declared on (its
 * own, or the `inheritedFrom` type, which the row names). The meta is the shell's (`BrainStore.spaceMeta`), never read again here.
 *
 * ## What it prevents
 *
 * A schema read off an inherited object property (a type named `constructor` or `__proto__`): every read of a name-keyed map is `Object.hasOwn`
 * first. A meta that is missing, or carries no `typeSchemas`, draws what the ER model alone gives and says the schema is unavailable once.
 */
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { SpaceMetaResponse } from '../../../core/api.types';
import type { ErModel } from '../../../core/er-model.types';
import type { Selection } from './selection';

@Component({
  selector: 'app-details-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ``,
})
export class DetailsPanelComponent {
  readonly model = input.required<ErModel>();
  /** The space's meta as the shell read it; null while it is not read or the read failed. */
  readonly meta = input.required<SpaceMetaResponse | null>();
  readonly selection = input.required<Selection | null>();
  readonly spaceId = input.required<string>();
  /** Whether the token holds the schema right on the space: the panel's heading then carries the pencil. */
  readonly canEdit = input(false);
  /** The pencil was pressed: the type whose schema to open. */
  readonly editType = output<string>();
  /** A name in the panel was pressed: the selection it names. */
  readonly pick = output<Selection>();
}
