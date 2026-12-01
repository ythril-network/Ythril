/**
 * Which records of a space hold these source addresses (Q-967, design D3): the one reader every door that meets an address a file gave a
 * record asks (the RDF import's index pass and translation, the SPARQL query and Update doors, `/ld/?sourceAddress=`).
 *
 * ## The field
 *
 * `sourceAddresses` is a replicated, hashed field of an entity, a fact, a chrono entry and an edge: the addresses its subject had in the RDF
 * files it was imported from, stated back by the record form as `<record> owl:sameAs <address>`. Written only by the import's and the
 * Update's change sets through the planners' trusted input (`PlanTrust.sourceAddresses`), never by a request body; at most
 * {@link MAX_SOURCE_ADDRESSES} values of at most {@link MAX_SOURCE_ADDRESS_LENGTH} characters; never an address under a base of a space of this
 * instance ({@link keepableSourceAddress}).
 *
 * ## What it prevents, and what is inside so no caller can drop it
 *
 * - **A lookup across spaces.** It reads only the space it is asked about, and fork rows (the other version of an equal-seq edit) never hold.
 * - **A record's own identity taken for a source address.** An address under a base of any space on this instance is dropped before the read:
 *   such an address names a record here by itself, and resolving it through another record would answer the wrong one (design Q8).
 * - **An unbounded read.** The addresses are asked in chunks of {@link HOLDERS_CHUNK}, each find under the deadline handed in.
 * - **A silent miss.** A failed read throws; a caller never answers as if nothing held the address.
 */
import { getConfig } from '../config/loader.js';
import { CHOSEN_VERSION_ROWS } from '../brain/chosen-versions.js';
import { col } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { MAX_SOURCE_ADDRESSES, MAX_SOURCE_ADDRESS_LENGTH } from '../util/request-bounds.js';
import { rdfKindCollection } from './rdf-members.js';
import { SOURCE_ADDRESSES_FIELD, storedSourceAddresses, unionOfAddresses, writableSourceAddress } from './source-address-values.js';

/** The kinds that hold source addresses. */
export type SourceHolderKind = 'entity' | 'fact' | 'chrono' | 'edge';
export const SOURCE_HOLDER_KINDS: readonly SourceHolderKind[] = Object.freeze(['entity', 'fact', 'chrono', 'edge']);
export { SOURCE_ADDRESSES_FIELD, storedSourceAddresses, unionOfAddresses };
/** How many source addresses one record keeps (a further one is recorded, `source-addresses-over-bound`, and not kept), and the longest kept. */
export { MAX_SOURCE_ADDRESSES, MAX_SOURCE_ADDRESS_LENGTH };
/** How many addresses one find asks for. */
const HOLDERS_CHUNK = 1000;
/** The longest one find may run when the caller hands in no deadline. */
const DEFAULT_FIND_MS = 10_000;

const ABSOLUTE = /^[a-z][a-z0-9+.-]*:[^\s<>"{}|\\^`]+$/i;

/** One record holding an address. */
export interface SourceHolder { kind: SourceHolderKind; id: string }

/** Whether `address` lies under the base of a space of this instance (RDF on or not): such an address is a record's identity here. */
export function underAnInstanceBase(address: string): boolean {
  for (const s of getConfig().spaces) {
    const base = s.meta?.rdf?.base;
    if (typeof base === 'string' && base !== '' && address.startsWith(base)) return true;
  }
  return false;
}

/**
 * Why an address is not kept, or null when it is: not an absolute address within the bound that every writer can spell (`writableSourceAddress`, the
 * one predicate the export leaves a value out by too), or one under a base of this instance.
 */
export function sourceAddressRefusal(address: string): 'not-an-address' | 'names-a-space-record' | null {
  if (typeof address !== 'string' || address.length > MAX_SOURCE_ADDRESS_LENGTH || !ABSOLUTE.test(address) || !writableSourceAddress(address)) return 'not-an-address';
  return underAnInstanceBase(address) ? 'names-a-space-record' : null;
}

/** Whether `address` may be kept as a source address. */
export const keepableSourceAddress = (address: string): boolean => sourceAddressRefusal(address) === null;

/**
 * The records of `spaceId` that hold each of `addresses`, by address (an address nobody holds is absent from the answer). `kinds` narrows the
 * read; `deadline` (epoch milliseconds) bounds every find. Addresses under a base of this instance are never looked up.
 */
export async function holdersOf(
  spaceId: string, addresses: Iterable<string>, opts: { kinds?: readonly SourceHolderKind[]; deadline?: number } = {},
): Promise<Map<string, SourceHolder[]>> {
  const asked = [...new Set([...addresses].filter(keepableSourceAddress))];
  const out = new Map<string, SourceHolder[]>();
  if (asked.length === 0) return out;
  const wanted = new Set(asked);
  for (const kind of opts.kinds ?? SOURCE_HOLDER_KINDS) {
    for (let i = 0; i < asked.length; i += HOLDERS_CHUNK) {
      const chunk = asked.slice(i, i + HOLDERS_CHUNK);
      const maxTimeMS = opts.deadline === undefined ? DEFAULT_FIND_MS : Math.max(1, Math.min(DEFAULT_FIND_MS, opts.deadline - Date.now()));
      const rows = await col<{ _id: string; sourceAddresses?: unknown }>(spaceCollection(spaceId, rdfKindCollection(kind)))
        .find({ [SOURCE_ADDRESSES_FIELD]: { $in: chunk }, ...CHOSEN_VERSION_ROWS }, { projection: { _id: 1, [SOURCE_ADDRESSES_FIELD]: 1 }, maxTimeMS })
        .toArray();
      for (const row of rows) {
        for (const a of storedSourceAddresses(row as Record<string, unknown>)) {
          if (!wanted.has(a)) continue;
          const list = out.get(a) ?? [];
          if (!list.some(h => h.kind === kind && h.id === row._id)) list.push({ kind, id: String(row._id) });
          out.set(a, list);
        }
      }
    }
  }
  for (const list of out.values()) list.sort((a, b) => (a.kind + a.id < b.kind + b.id ? -1 : 1));
  return out;
}
