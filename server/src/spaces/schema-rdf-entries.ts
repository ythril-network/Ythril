/**
 * The entries a schema import's answer names, as both import doors answer them: the statements taken and not taken, the changes, and the statements
 * a refusal is about, and what a data import inferred.
 *
 * ## What it prevents
 *
 * - **An answer that repeats a long value for each statement that shares it.** An answer names a bounded number of entries, and an entry may carry a value
 *   of the file, so the number alone bounds nothing. A value of more than {@link ENTRY_VALUE_MAX} characters of JSON is not in its entry; `leftOut` names
 *   the field it would stand in. The file holds the value whole, and `typeSchemas` too where the import adds or changes the type.
 * - **A value measured whole for each entry.** A long value is looked at only as far as the bound goes ({@link leastLength}).
 * - **An address that reads as whole and is not.** Each text of the file is bounded and escaped by `peerText`, which says how much it cut.
 */
import { peerText } from '../util/log.js';
import type { InferredBlock } from '../rdf/schema-from-data.js';
import type { NotTakenEntry, SchemaChange, TakenEntry } from '../rdf/schema-from-rdf.js';
import type { StatementRef } from '../rdf/schema-from-rdf-store.js';
import { QUOTES } from '../rdf/schema-from-rdf-texts.js';

/** The longest value an entry repeats, in characters of JSON. */
export const ENTRY_VALUE_MAX = 2_000;
/** The longest text of the file, or sentence about it, an answer shows: an address, a literal, a refusal's reason (which quotes names the file chose). */
export const ENTRY_TEXT_MAX = 300;

/** The fields of an entry whose value is too long to be repeated in it; absent when there is none. */
interface LeftOut<Field extends string> { leftOut?: Field[] }
/** A statement taken, as an answer names it. */
export type NamedTaken = TakenEntry & LeftOut<'value'>;
/** A change, as an answer names it. */
export type NamedChange = SchemaChange & LeftOut<'from' | 'to'>;

/** A text the file chose, or a sentence with one in it, as an answer shows it. */
export const shownText = (text: string): string => peerText(text, { max: ENTRY_TEXT_MAX });

/** At least how many characters JSON writes `value` in; no more of it is looked at once that is over `most`. */
function leastLength(value: unknown, most: number): number {
  if (typeof value === 'string') return value.length + QUOTES;
  if (value === null || typeof value !== 'object') return 1;
  let length = 1;
  for (const member of Array.isArray(value) ? value : Object.entries(value).flat()) {
    length += leastLength(member, most - length) + 1;
    if (length > most) break;
  }
  return length;
}

const isShort = (value: unknown): boolean =>
  value === undefined || (leastLength(value, ENTRY_VALUE_MAX) <= ENTRY_VALUE_MAX && JSON.stringify(value).length <= ENTRY_VALUE_MAX);

/** `entry` without the values of `fields` that are too long for it, and with the names of those fields. */
function withoutLong<Field extends string, Entry extends { [field in Field]?: unknown }>(entry: Entry, fields: readonly Field[]): Entry & LeftOut<Field> {
  const leftOut = fields.filter(field => !isShort(entry[field]));
  if (leftOut.length === 0) return entry;
  const named: Entry & LeftOut<Field> = { ...entry, leftOut };
  for (const field of leftOut) delete named[field];
  return named;
}

/** A statement a refusal is about, as an answer names it. */
export const namedStatement = ({ subject, constraint, object }: StatementRef): StatementRef =>
  ({ subject: shownText(subject), constraint: shownText(constraint), object: shownText(object) });

/** A statement taken, as an answer names it. */
export const namedTaken = (entry: TakenEntry): NamedTaken => withoutLong({ ...entry, ...namedStatement(entry) }, ['value']);

/** A statement not taken, as an answer names it (A26). */
export const namedNotTaken = (entry: NotTakenEntry): NotTakenEntry => ({ ...entry, ...namedStatement(entry), message: shownText(entry.message) });

/** A change, as an answer names it. */
export const namedChange = (change: SchemaChange): NamedChange => withoutLong(change, ['from', 'to']);

const withShownIri = <Entry extends { iri: string }>(entry: Entry): Entry => ({ ...entry, iri: shownText(entry.iri) });
const withShownPredicate = <Entry extends { predicate: string }>(entry: Entry): Entry => ({ ...entry, predicate: shownText(entry.predicate) });

/** What a data import inferred, as an answer names it: many entries may be about one address. */
export const namedInferred = (block: InferredBlock): InferredBlock => ({
  ...block,
  types: block.types.map(withShownIri), properties: block.properties.map(withShownIri), edges: block.edges.map(withShownIri),
  mixed: block.mixed.map(withShownPredicate), multiValued: block.multiValued.map(withShownPredicate),
  renamed: block.renamed.map(withShownIri), notInferred: block.notInferred.map(withShownIri), multiTyped: block.multiTyped.map(withShownIri),
});
