/**
 * The pure half of a record's source addresses (Q-967): reading the stored list and joining lists, for the modules that read no store (the
 * translation, `quads-to-ops.ts`). The store half, which records hold an address, is `source-address.ts`.
 */

/** How many source addresses one record keeps (the bound lives with every request bound, `util/request-bounds.ts`, which reads nothing). */
export { MAX_SOURCE_ADDRESSES } from '../util/request-bounds.js';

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
