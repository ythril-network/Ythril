/**
 * Where a transfer of file deletions goes on that the page bound of one cycle stopped, per member and space.
 *
 * ## What it prevents
 *
 * A transfer begins at the first deletion, so that every deletion is offered again and again. Beginning there also after the bound would never offer the
 * ones behind it: the ones before it stay stored until every member that serves the space has confirmed them.
 *
 * ## The rule
 *
 * The place is set only by the bound, and taken away when the end is reached: the next transfer begins at the start again. One that ended for another
 * reason leaves the place as it was, and so does not go past a page that the member refused.
 *
 * ## Why in memory, and why nothing clears it
 *
 * A restart begins at the start, which repeats pages and loses nothing. When a member leaves or a space goes, a place left over costs one pass at most:
 * what stands before it waits until the transfer has reached its end once. New deletions stand behind every place, because positions only rise.
 */
export class TransferPlaces<P> {
  private readonly places = new Map<string, P>();

  constructor(private readonly start: P) {}

  /** Where the next transfer with this member begins. */
  from(memberId: string, spaceId: string): P { return this.places.get(keyOf(memberId, spaceId)) ?? this.start; }

  /** The bound stopped the transfer: the next one goes on at `place`. */
  stoppedAt(memberId: string, spaceId: string, place: P): void { this.places.set(keyOf(memberId, spaceId), place); }

  /** The transfer reached the end, or its place is no longer one: the next one begins at the start. */
  ended(memberId: string, spaceId: string): void { this.places.delete(keyOf(memberId, spaceId)); }
}

const keyOf = (memberId: string, spaceId: string): string => JSON.stringify([memberId, spaceId]);
