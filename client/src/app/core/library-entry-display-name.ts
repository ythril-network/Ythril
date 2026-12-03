/**
 * What a person reads as a Schema Library entry's name (Q-950).
 *
 * The product ships entries under stored names such as `conversation.event`, which read like translation keys beside the entries a user
 * made. A shipped entry (one the list answer's `shipped` names) reads the translation `schemaLib.shipped.<schemaGroup>.<typeName>`; with
 * no such key it reads its type name with `_` and `-` as spaces, never the dotted stored name. Every other entry reads its stored name
 * unchanged, because that is the name its user gave it.
 *
 * Only what is SHOWN changes: lookups, `$ref` and `library:<name>` references, imports and the API keep the stored name. Every surface
 * that shows an entry's name asks here, so the library page and the schema tab's picker cannot disagree.
 */
import type { SchemaLibraryEntry } from './api.types';
import { translatedOrEmpty, type KeyTranslator } from './translated-text';

/** The fields of an entry its display name is read from. */
export type NamedLibraryEntry = Pick<SchemaLibraryEntry, 'name' | 'typeName' | 'schemaGroup'>;

/** The name a person reads for `entry`, given the names of the shipped entries the library holds. */
export function libraryEntryDisplayName(entry: NamedLibraryEntry, shipped: ReadonlySet<string>, transloco: KeyTranslator): string {
  if (!shipped.has(entry.name)) return entry.name;
  return translatedOrEmpty(transloco, `schemaLib.shipped.${entry.schemaGroup ?? ''}.${entry.typeName}`)
    || entry.typeName.replace(/[_-]+/g, ' ').trim()
    || entry.name;
}
