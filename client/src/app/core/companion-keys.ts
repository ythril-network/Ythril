/**
 * Whether a property key is a companion of a MARKED property of a type (`carries`, Q-991): `<property>@unit` beside a quantity, `<property>@<tag>`
 * beside text in several languages. The server declares such a key by its naming rule (`companionOf`, `@ythril-network/schema`), never by a
 * schema entry of its own, so an editor that asks only "is the key a schema entry" tells a person their valid `weight@unit` is "not declared".
 *
 * Mirrored by hand, as `property-schema.types.ts` is, because the client does not load the schema package. It answers the question the editor
 * asks (is the key worth the mark), not the server's: whether a tag is a valid language tag, or a unit a UCUM code, is the refusal's to say (a
 * refused key arrives as a row of its own with the schema package's sentence), so `label@english` is not marked here and `label@unit`, a
 * companion of the wrong kind, is.
 */
import type { PropertySchema } from './property-schema.types';

/** The suffix a quantity's unit is written with. */
export const UNIT_COMPANION = 'unit';

/** True when `key` is `<property>@unit` of a declared quantity, or `<property>@<tag>` of a declared languages property. */
export function isCompanionOfMarked(key: string, schema: Readonly<Record<string, PropertySchema>>): boolean {
  const at = key.lastIndexOf('@');
  if (at <= 0 || at === key.length - 1) return false;
  const property = key.slice(0, at);
  const suffix = key.slice(at + 1);
  const mark = Object.hasOwn(schema, property) ? schema[property]?.carries : undefined;
  if (mark === undefined) return false;
  return mark.kind === 'quantity' ? suffix === UNIT_COMPANION : suffix !== UNIT_COMPANION;
}
