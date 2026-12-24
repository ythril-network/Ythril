/**
 * What a member announced in this turn, and which announced spaces this network does not know (Q-1123, F2, F4, I6).
 *
 * ## What it prevents
 *
 * A member that joined before network ids existed carries a network's space under a name of its own, so its door says it does not carry the space
 * it holds. Read as a skip, that space would never sync and nobody would be told. Its announcement gives it away: it names a space this network
 * does not have. The exchange then reads its not-carried decline as a failure (`sync/space-exchange.ts`).
 *
 * An announcement that did not arrive is absent, never empty: `announced` is set only from a self-record that names the member itself.
 */
import type { NetworkConfig } from '../config/types.js';
import { roundIsOpen, spaceActApplied, spaceAdditionOwed } from '../networks/round-state.js';
import { carriedLocalId, isSpaceId, networkSpaceKey } from './space-map.js';

/** One gossip exchange with a member: whether it answered at all, and the space ids it announced, absent when its self-record did not arrive. */
export interface GossipResult { answered: boolean; announced?: string[] }

/** Keep the ids of a self-record's `spaces` on `heard`; a record that carries no list announced nothing, and `heard` stays as it is. */
export function hearAnnouncement(heard: GossipResult, spaces: unknown): void {
  if (Array.isArray(spaces)) heard.announced = spaces.filter(isSpaceId);
}

/**
 * The announced ids `net` neither carries nor accounts for. Accounted for: waiting for this instance's operator or dismissed by them, proposed by an
 * addition still open or owed here (the member is a vote ahead), or removed by a deletion this instance applied (it has not reached the member).
 */
export function unknownAnnounced(net: NetworkConfig, announced: readonly string[], now: number): string[] {
  const known = new Set([...(net.pendingSpaces ?? []).map(p => p.networkId), ...(net.dismissedSpaces ?? [])]);
  for (const r of net.pendingRounds) {
    const proposed = r.type === 'space_addition' && (roundIsOpen(r, now) || spaceAdditionOwed(r));
    const removed = r.type === 'space_deletion' && spaceActApplied(r);
    if (!proposed && !removed) continue;
    for (const id of [r.spaceId, networkSpaceKey(net, r)]) if (id) known.add(id);
  }
  return announced.filter(id => !known.has(id) && carriedLocalId(net, id) === null);
}
