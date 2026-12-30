/**
 * Where a transfer of file deletions goes on that the page bound of one cycle stopped, by the two ends of the transfer.
 *
 * ## What it prevents
 *
 * A transfer begins at the first deletion, so that every deletion is offered again and again. Beginning there also after the bound would never offer the
 * ones behind it: the ones before it stay stored until every member that serves the space has confirmed them.
 *
 * ## The rule
 *
 * - The place is set only by the bound, and taken away when the end is reached: the next transfer begins at the start again. One that ended for another
 *   reason leaves the place as it was, and so does not go past a page that the member refused.
 * - It belongs to one space of the member. Two networks can join one space here to two spaces of one member, and neither may begin behind deletions that
 *   only the other one was sent.
 * - A transfer that the member confirms goes on only while the confirmation stands that stood when the place was kept. It is forgotten with the member, and
 *   when the member's space may be a new one (`sync/stored-decline.ts`). The transfer then begins at the start: a confirmation given behind the place would
 *   count for the deletions before it too, and the prune takes what every member has confirmed.
 *
 * ## Why in memory
 *
 * A restart begins at the start, which repeats pages and loses nothing. A place left over from a space that the member no longer has costs a read one pass:
 * what stands before it is read once the transfer has reached its end. New deletions stand behind every place, because positions only rise.
 */

/** Between whom a transfer runs: the member, the space here, and the member's own space. */
export interface TransferEnds { readonly memberId: string; readonly spaceId: string; readonly remoteSpaceId: string }

export class TransferPlaces<P> {
  private readonly places = new Map<string, { readonly place: P; readonly confirmed: string | undefined }>();

  constructor(private readonly start: P) {}

  /** Where the next transfer begins. `confirmed`: the position that the member has confirmed by now, for a transfer that it confirms. */
  from(ends: TransferEnds, confirmed?: string): P {
    const kept = this.places.get(keyOf(ends));
    if (kept === undefined) return this.start;
    if (kept.confirmed === undefined || (confirmed !== undefined && confirmed >= kept.confirmed)) return kept.place;
    this.ended(ends);
    return this.start;
  }

  /** The bound stopped the transfer: the next one goes on at `place`, as long as what the member has `confirmed` stands. */
  stoppedAt(ends: TransferEnds, place: P, confirmed?: string): void { this.places.set(keyOf(ends), { place, confirmed }); }

  /** The transfer reached the end, or its place is no longer one: the next one begins at the start. */
  ended(ends: TransferEnds): void { this.places.delete(keyOf(ends)); }
}

const keyOf = (ends: TransferEnds): string => JSON.stringify([ends.memberId, ends.spaceId, ends.remoteSpaceId]);
