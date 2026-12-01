/**
 * The pure half of a record's source addresses (Q-967): reading the stored list and joining lists, for the modules that read no store (the
 * translation, `quads-to-ops.ts`). The store half, which records hold an address, is `source-address.ts`.
 */

import { KNOWLEDGE_TYPES } from '@ythril-network/schema';
import { isWritableIri } from '@ythril-network/schema/internal';
import { STANDARD_PREFIXES } from './ythril-vocabulary.js';

/** How many source addresses one record keeps (the bound lives with every request bound, `util/request-bounds.ts`, which reads nothing). */
export { MAX_SOURCE_ADDRESSES } from '../util/request-bounds.js';

/** The prefix names every export declares whatever the space holds: the standard ones, the space's `vocab` and one per record kind (`prefixesFor`). */
const ALWAYS_DECLARED_PREFIXES: ReadonlySet<string> = new Set([...Object.keys(STANDARD_PREFIXES), 'vocab', ...KNOWLEDGE_TYPES]);

/**
 * Whether `address` is a source address every writer of this server can spell: THE one predicate of what a record may keep (the import and the Update
 * ask it when they keep an address, `source-address.ts`) and of what the export writes (`record-triples.ts` leaves out a stored value it fails and names
 * it), so an address that is kept is an address that is written, and one a peer stored that is not never stops the space's export.
 *
 * What it prevents: a rule weaker than the writer's. `isWritableIri` (the schema package's, which the writer and every IRI door ask) refuses what no
 * RDF format can spell (a control or C1 character, a space, `<>"{}|^\``, a lone surrogate), and the JSON-LD writer refuses an absolute address whose
 * scheme is a prefix the document declares (`schema:x`, `owl:y`: read as a compact name). The first made an export answer 409 `rdf_unwritable` for the
 * whole space; the second made one format fail. A prefix a space declares for one of its own types is not known here and stays the writer's check.
 */
export function writableSourceAddress(address: string): boolean {
  return isWritableIri(address) && !ALWAYS_DECLARED_PREFIXES.has(address.slice(0, address.indexOf(':')));
}

/** `owl:sameAs`: the predicate the record form states a source address by, and the one every reader and writer of the field names (one definition). */
export const OWL_SAME_AS = 'http://www.w3.org/2002/07/owl#sameAs';

/** The record field the addresses are stored in. */
export const SOURCE_ADDRESSES_FIELD = 'sourceAddresses';

/** The source addresses a stored document holds (an absent or malformed field holds none). */
export function storedSourceAddresses(doc: Readonly<Record<string, unknown>> | null | undefined): string[] {
  const v = doc?.[SOURCE_ADDRESSES_FIELD];
  return Array.isArray(v) ? v.filter((a): a is string => typeof a === 'string') : [];
}

/** The sorted union of address lists, without duplicates (addresses compare as exact strings, RDF 1.1 Concepts §3.2). */
export function unionOfAddresses(...lists: ReadonlyArray<readonly string[] | undefined>): string[] {
  return [...new Set(lists.flatMap(l => l ?? []))].sort();
}
