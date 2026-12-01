/**
 * Whether a property key is a companion of a MARKED property of a type (`carries`, Q-991): `<property>@unit` beside a quantity, `<property>@<tag>`
 * beside text in several languages. The server declares such a key by its naming rule (`companionOf`, `@ythril-network/schema`), never by a
 * schema entry of its own, so an editor that asks only "is the key a schema entry" tells a person their valid `weight@unit` is "not declared".
 *
 * Mirrored by hand, as `property-schema.types.ts` is, because the client does not load the schema package (its workspace does not depend on it,
 * and the CI client job, the Dockerfile's client stage and the preflight's client stages install and build the client alone: importing the
 * browser-safe `@ythril-network/schema/companions` entry needs that wiring first; `no-key-is-cut-at-an-at-sign-outside-the-naming-module.allow.json`
 * holds this file until then). It answers the question the editor
 * asks (is the key worth the mark), not the server's: whether a tag is a valid language tag, or a unit a UCUM code, is the refusal's to say (a
 * refused key arrives as a row of its own with the schema package's sentence), so `label@english` is not marked here and `label@unit`, a
 * companion of the wrong kind, is.
 */
import type { PropertySchema } from './property-schema.types';

/** The suffix a quantity's unit is written with. */
export const UNIT_COMPANION = 'unit';

/** True when `key` is `<property>@unit` of a declared quantity, or `<property>@<tag>` of a declared languages property. */
export function isCompanionOfMarked(key: string, schema: Readonly<Record<string, PropertySchema>>): boolean {
  // Asked of each marked property rather than by cutting the key at its `@` (the naming rule is cut once, in the schema package, Q-989): the key
  // is `<property>@<suffix>` with a suffix that holds no `@` of its own, the one cut the server makes (at the LAST `@`).
  for (const [property, schemaOf] of Object.entries(schema)) {
    const mark = schemaOf?.carries;
    if (mark === undefined || !key.startsWith(`${property}@`)) continue;
    const suffix = key.slice(property.length + 1);
    if (suffix === '' || suffix.includes('@')) continue;
    if (mark.kind === 'quantity' ? suffix === UNIT_COMPANION : suffix !== UNIT_COMPANION) return true;
  }
  return false;
}
