/**
 * Which records of a space hold these source addresses (Q-967, design D3): the one reader every door that meets an address a file gave a
 * record asks (the RDF import's index pass and translation, the SPARQL query and Update doors, `/ld/?sourceAddress=`).
 *
 * ## The field
 *
 * `sourceAddresses` is a replicated, hashed field of an entity, a fact, a chrono entry and an edge: the addresses its subject had in the RDF
 * files it was imported from, stated back by the record form as `<record> owl:sameAs <address>`. Written only by the import's and the
 * Update's change sets through the planners' trusted input (`PlanTrust.sourceAddresses`), never by a request body; at most
 * `MAX_SOURCE_ADDRESSES` values of at most {@link MAX_SOURCE_ADDRESS_LENGTH} characters (`util/request-bounds.ts`); never an address under a base of a space of this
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
import { overCodePoints } from '../util/code-points.js';
import { MAX_SOURCE_ADDRESS_LENGTH } from '../util/request-bounds.js';
import { rdfKindCollection } from './rdf-members.js';
import { SOURCE_ADDRESSES_FIELD, storedSourceAddresses, writableSourceAddress } from './source-address-values.js';

/** The kinds that hold source addresses. */
export type SourceHolderKind = 'entity' | 'fact' | 'chrono' | 'edge';
const SOURCE_HOLDER_KINDS: readonly SourceHolderKind[] = Object.freeze(['entity', 'fact', 'chrono', 'edge']);
/** How many addresses one find asks for. */
const HOLDERS_CHUNK = 1000;
/**
 * How many holders one address lists, whatever the store holds: an address planted on many records through sync lists this many and no more. A second
 * holder is already a refusal wherever an address is given, so the cap changes no decision; it bounds the `/ld/?sourceAddress=` body, the `VALUES` rows a
 * query is rewritten with and the memory of an import's resolution.
 */
export const MAX_HOLDERS_LISTED = 50;
/** The most rows one find over several addresses reads: two holders of each address of a chunk (a find over one address reads {@link MAX_HOLDERS_LISTED}). */
const HOLDERS_FIND_ROWS = 2 * HOLDERS_CHUNK + 1;
/** The longest one find may run when the caller hands in no deadline. */
const DEFAULT_FIND_MS = 10_000;

const ABSOLUTE = /^[a-z][a-z0-9+.-]*:[^\s<>"{}|\\^`]+$/i;

/** One record holding an address. */
export interface SourceHolder { kind: SourceHolderKind; id: string }

/** Whether `address` lies under the base of a space of this instance (RDF on or not): such an address is a record's identity here. */
const underAnInstanceBase = (address: string, bases: readonly string[]): boolean => bases.some(base => address.startsWith(base));

/** The bases of the spaces of this instance that have one, read once per ask (a refusal per address read the whole config per address). */
const instanceBases = (): string[] => getConfig().spaces.flatMap(s => (typeof s.meta?.rdf?.base === 'string' && s.meta.rdf.base !== '' ? [s.meta.rdf.base] : []));

/**
 * Why an address is not kept, or null when it is: not an absolute address within the bound that every writer can spell (`writableSourceAddress`, the
 * one predicate the export leaves a value out by too), or one under a base of this instance. `bases` (the instance's, `instanceBases`) is for a caller that
 * asks about many addresses at once.
 */
export function sourceAddressRefusal(address: string, bases: readonly string[] = instanceBases()): 'not-an-address' | 'names-a-space-record' | null {
  if (typeof address !== 'string' || overCodePoints(address, MAX_SOURCE_ADDRESS_LENGTH) || !ABSOLUTE.test(address) || !writableSourceAddress(address)) return 'not-an-address';
  return underAnInstanceBase(address, bases) ? 'names-a-space-record' : null;
}

/** Whether `address` may be kept as a source address. */
export const keepableSourceAddress = (address: string): boolean => sourceAddressRefusal(address) === null;

/** The distinct addresses of `addresses` that may be kept, the instance's bases read once for all of them. */
export function keepableAddressesOf(addresses: Iterable<string>): string[] {
  const bases = instanceBases();
  return [...new Set(addresses)].filter(a => sourceAddressRefusal(a, bases) === null);
}

/**
 * The records of `spaceId` that hold each of `addresses`, by address (an address nobody holds is absent from the answer). `kinds` narrows the
 * read; `deadline` (epoch milliseconds) bounds every find. Addresses under a base of this instance are never looked up.
 */
export async function holdersOf(
  spaceId: string, addresses: Iterable<string>, opts: { kinds?: readonly SourceHolderKind[]; deadline?: number } = {},
): Promise<Map<string, SourceHolder[]>> {
  const asked = keepableAddressesOf(addresses);
  const out = new Map<string, SourceHolder[]>();
  if (asked.length === 0) return out;
  const wanted = new Set(asked);
  for (const kind of opts.kinds ?? SOURCE_HOLDER_KINDS) {
    const coll = col<{ _id: string; sourceAddresses?: unknown }>(spaceCollection(spaceId, rdfKindCollection(kind)));
    /** The rows holding any address of `chunk`, in finds that each read at most their row bound: a find that fills it is split, so an address planted on many records never starves the others. */
    const rowsOf = async (chunk: readonly string[]): Promise<Array<{ _id: string; sourceAddresses?: unknown }>> => {
      const maxTimeMS = opts.deadline === undefined ? DEFAULT_FIND_MS : Math.max(1, Math.min(DEFAULT_FIND_MS, opts.deadline - Date.now()));
      const limit = chunk.length === 1 ? MAX_HOLDERS_LISTED : HOLDERS_FIND_ROWS;
      const rows = await coll.find({ [SOURCE_ADDRESSES_FIELD]: { $in: [...chunk] }, ...CHOSEN_VERSION_ROWS }, { projection: { _id: 1, [SOURCE_ADDRESSES_FIELD]: 1 }, maxTimeMS })
        .limit(limit).toArray();
      if (rows.length < limit || chunk.length === 1) return rows;
      const half = chunk.length >> 1;
      return [...await rowsOf(chunk.slice(0, half)), ...await rowsOf(chunk.slice(half))];
    };
    for (let i = 0; i < asked.length; i += HOLDERS_CHUNK) {
      for (const row of await rowsOf(asked.slice(i, i + HOLDERS_CHUNK))) {
        for (const a of storedSourceAddresses(row as Record<string, unknown>)) {
          if (!wanted.has(a)) continue;
          const list = out.get(a) ?? [];
          if (list.length < MAX_HOLDERS_LISTED && !list.some(h => h.kind === kind && h.id === row._id)) list.push({ kind, id: String(row._id) });
          out.set(a, list);
        }
      }
    }
  }
  for (const list of out.values()) list.sort((a, b) => (a.kind + a.id < b.kind + b.id ? -1 : 1));
  return out;
}
