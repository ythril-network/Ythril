/**
 * What a person reads as a Schema Library entry's name (Q-950).
 *
 * The product ships entries under stored names such as `conversation.event`, which read like translation keys beside the entries a user
 * made. A shipped entry (one the list answer's `shipped` names) reads the translation `schemaLib.shipped.<stored name>`; with no such key
 * it reads the part of its stored name after the group with `_` and `-` as spaces, never the dotted stored name. Every other entry reads
 * its stored name unchanged, because that is the name its user gave it.
 *
 * The label is keyed by the stored name alone: an entry's type name and group are fields an admin can edit, the stored name is not, so an
 * edit to either never changes which label a shipped entry carries.
 *
 * Only what is SHOWN changes: lookups, `$ref` and `library:<name>` references, imports and the API keep the stored name. Every surface
 * that shows an entry's name asks here, so the library page and the schema tab (its picker and its linked hint) cannot disagree. A
 * remote catalog's row is not asked here: it names an entry of another library, so it shows the stored name that importing it writes.
 */
import type { SchemaLibraryEntry } from './api.types';
import { translatedOrEmpty, type KeyTranslator } from './translated-text';

/** The field of an entry its display name is read from. */
export type NamedLibraryEntry = Pick<SchemaLibraryEntry, 'name'>;

/** The name a person reads for `entry`, given the names of the shipped entries the library holds. */
export function libraryEntryDisplayName(entry: NamedLibraryEntry, shipped: ReadonlySet<string>, transloco: KeyTranslator): string {
  if (!shipped.has(entry.name)) return entry.name;
  return translatedOrEmpty(transloco, `schemaLib.shipped.${entry.name}`)
    || entry.name.slice(entry.name.indexOf('.') + 1).replace(/[_-]+/g, ' ').trim()
    || entry.name;
}
