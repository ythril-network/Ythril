/**
 * Whether a property key is a companion of a MARKED property of a type (`carries`, Q-991): `<property>@unit` beside a quantity, `<property>@<tag>`
 * beside text in several languages. The server declares such a key by its naming rule (`companionOf`, `@ythril-network/schema`), never by a
 * schema entry of its own, so an editor that asks only "is the key a schema entry" tells a person their valid `weight@unit` is "not declared".
 *
 * Mirrored by hand for the moment before the lazy rules module (`companion-rules.ts`, which reads keys by the package's `companionOf`, Q-1004)
 * has loaded: the package's entries stay out of the Brain chunk, so the editor's first paint has no other synchronous answer; once the rules
 * are there the editor asks them (`no-key-is-cut-at-an-at-sign-outside-the-naming-module.allow.json` holds this file). It answers the question the editor
 * asks (is the key worth the mark), not the server's: whether a tag is a valid language tag, or a unit a UCUM code, is the refusal's to say (a
 * refused key arrives as a row of its own with the schema package's sentence), so `label@english` and `label@unit` (a companion of the wrong
 * kind) are companions here too, as `companionOf` reads them. `companion-keys.spec.ts` runs a table of keys through both and holds them equal.
 */
import type { PropertySchema } from './property-schema.types';

/** True when `key` is `<property>@<suffix>` of a declared marked property, the suffix holding no `@` of its own (a unit, a tag, or a refused one). */
export function isCompanionOfMarked(key: string, schema: Readonly<Record<string, PropertySchema>>): boolean {
  // Asked of each marked property rather than by cutting the key at its `@` (the naming rule is cut once, in the schema package, Q-989): the key
  // is `<property>@<suffix>` with a suffix that holds no `@` of its own, the one cut the server makes (at the LAST `@`).
  for (const [property, schemaOf] of Object.entries(schema)) {
    const mark = schemaOf?.carries;
    if (mark === undefined || !key.startsWith(`${property}@`)) continue;
    // Any suffix without an `@` of its own: a companion of the wrong kind or with a bad tag has a row of its own, it is not "not declared".
    if (!key.slice(property.length + 1).includes('@')) return true;
  }
  return false;
}

/**
 * `key` with the letter case and the direction of what stands after its last `@` taken away: the same for all spellings of one language of a
 * property (`label@DE`, `label@de--ltr`). The name before it is left as it is, since `Room` and `room` are two properties. For a caller that has
 * no schema to ask: it cannot tell whether the property carries languages at all, so `note@DE` and `note@de` of an unmarked `note`, which are two
 * properties, are alike to it too.
 */
export function anySpellingOf(key: string): string {
  const at = key.lastIndexOf('@');
  return at < 0 ? key : key.slice(0, at) + key.slice(at).toLowerCase().replace(/--(?:ltr|rtl)$/, '');
}
