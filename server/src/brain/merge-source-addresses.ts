/**
 * What a merge does with the two records' source addresses (Q-967): it joins them for the survivor, and refuses a join over the cap a record keeps.
 *
 * Prevents: an address dropped without a word when two records merge. The absorbed record is deleted, so its addresses go to the survivor or a query,
 * a link and a re-import by them find nothing; a join past the cap is refused before anything is written, never sliced to it.
 */
import { peerText } from '../util/log.js';
import { unionOfAddresses } from '../rdf/source-address-values.js';
import type { EntityDoc } from '../config/types.js';

/** The code a merge over the cap is refused with: the same code the import's own reason has. */
export const SOURCE_ADDRESSES_OVER_BOUND = 'source-addresses-over-bound';

/** An entity's name as a merge refusal quotes it: bounded, and on one line (automerge logs a refusal as one line). */
export const mergeRefusalNameOf = (e: Pick<EntityDoc, '_id' | 'name'>): string => `'${peerText(e.name, { max: 120 })}'`;

/** What an over-the-cap refusal is built from: both entities, the space, the survivor's would-be count and the cap. */
export interface MergeSourceAddressesFacts {
  survivor: Pick<EntityDoc, '_id' | 'name'>;
  absorbed: Pick<EntityDoc, '_id' | 'name'>;
  spaceId: string;
  count: number;
  bound: number;
}

/**
 * A merge refused because the survivor would hold more source addresses than a record keeps: the two records' addresses are joined, and a join over the
 * cap is never sliced to it (the addresses past the cap would be lost without a word). Refused before anything is written, beside the count and the cap.
 */
export class MergeSourceAddressesOverBound extends Error {
  readonly code = SOURCE_ADDRESSES_OVER_BOUND;
  readonly survivorId: string;
  readonly absorbedId: string;
  readonly spaceId: string;
  readonly count: number;
  readonly bound: number;
  constructor(facts: MergeSourceAddressesFacts) {
    const { survivor, absorbed, spaceId, count, bound } = facts;
    super(
      `source-addresses-over-bound: merging ${mergeRefusalNameOf(absorbed)} [${peerText(absorbed._id)}] into ${mergeRefusalNameOf(survivor)} [${peerText(survivor._id)}]`
      + ` in space '${peerText(spaceId)}' would leave the survivor with ${count} source addresses, and a record keeps at most ${bound}. Nothing was written.`
      + ` Remove source addresses from either record (a SPARQL Update, DELETE DATA { <record> owl:sameAs <address> }) until the two hold at most ${bound} between them, then merge again.`,
    );
    this.name = 'MergeSourceAddressesOverBound';
    this.survivorId = survivor._id;
    this.absorbedId = absorbed._id;
    this.spaceId = spaceId;
    this.count = count;
    this.bound = bound;
  }

  /** What a door carries beside the message: the code, the count and the cap. */
  toStructured(): Record<string, unknown> {
    return { code: this.code, count: this.count, bound: this.bound };
  }
}

/** The addresses a merge leaves its survivor: both records' own, joined, each once (an address compares as its exact string). */
export function joinedSourceAddresses(survivor: EntityDoc, absorbed: EntityDoc): string[] {
  return unionOfAddresses(survivor.sourceAddresses, absorbed.sourceAddresses);
}
