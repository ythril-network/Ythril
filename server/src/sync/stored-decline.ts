/**
 * What this instance keeps of a member's decline of a space, and how the record is read, repeated and lifted (Q-1123).
 *
 * ## The two kinds of decline
 *
 * A member that LEFT a space (pub/sub, X10) declines it with no reason: its own choice, nothing is amiss, and it is asked again once it announces
 * the space, or once after a start of this instance (`config/reasonless-declines.ts`). A member that does not CARRY the space, or has not
 * accepted it yet, says so with a reason: the space never reaches it, which an operator has to see, and it can change without this
 * instance hearing of it (the member's operator accepts or dismisses the space). So a decline with a reason makes the cycle partial, reads `incomplete` on the space's chip, and is asked again after {@link ASK_AGAIN_MS}.
 *
 * ## What a hand-written copy drops
 *
 * `declinedSpaces` (the list an older version reads) and `declineReasons` (beside it) are one record in two fields. Every reader and writer of
 * the pair is here: a lift that forgot the reason would leave a chip `incomplete` for a space that syncs, and a lift that kept the member's
 * marks would never send the rows below them to a member that made the space anew. A reason is read as the map's OWN entry ({@link reasonOf}):
 * `constructor` is a valid space id, and a plain read of it answers what every object inherits.
 *
 * A leaf: it imports no config loader, so the space chip's pure function (`spaces/network-status.ts`) can ask it.
 */
import type { NetworkConfig, NetworkMember } from '../config/types.js';
import type { DeclineReason, StoredDeclineReason } from '../config/types-networks.js';
import { forgetMemberMarks } from './receive-marks.js';
import { localToRemote } from './space-map.js';

/** How long a decline with a reason stands before the member is asked again: a day, so a lasting one costs one request a day. */
const ASK_AGAIN_MS = 24 * 3_600_000;

/** One declined space of a cycle, by this instance's id; no `reason` for a space the member left. */
export interface DeclinedSpace { spaceId: string; reason?: DeclineReason }

const listOf = (member: NetworkMember): string[] => (Array.isArray(member.declinedSpaces) ? member.declinedSpaces : []);

/** The reason stored for a space, by its network id: the map's own entry, never one it inherits. */
function reasonOf(member: NetworkMember, networkSpaceId: string): StoredDeclineReason | undefined {
  const reasons = member.declineReasons;
  return reasons && Object.hasOwn(reasons, networkSpaceId) ? reasons[networkSpaceId] : undefined;
}

/** The member's stored decline of `localSpaceId` in `net` (`reason` absent when it left the space), or null when it declined nothing. */
export function storedDecline(net: NetworkConfig, member: NetworkMember, localSpaceId: string): Partial<StoredDeclineReason> | null {
  const networkSpaceId = localToRemote(net, localSpaceId);
  if (!listOf(member).includes(networkSpaceId)) return null;
  return reasonOf(member, networkSpaceId) ?? {};
}

/** Is the member due to be asked again: it declined with a reason, long enough ago? A stored time that cannot be read is long ago. */
export function declineIsDue(stored: Partial<StoredDeclineReason>, now: number): boolean {
  if (!stored.reason) return false;
  const last = Date.parse(stored.askedAt ?? stored.since ?? '');
  return !Number.isFinite(last) || now - last >= ASK_AGAIN_MS;
}

/**
 * Store that `member` declined `networkSpaceId`, with its reason or none. Returns whether the reason is new to the record, so the caller says it
 * once and not each time the member repeats it. A decline that comes without a reason (the member's operator dismissed the space) ends the one
 * stored before it. Mutates `net`; the caller saves.
 *
 * A decline with a reason takes the member's marks for the space with it, in the same write. While it stands only a turn that asks again writes a
 * receive or push mark, so that mark was read from the start, also when an announcement lifts the decline during that turn. A mark that holds for
 * the member on every network (its tombstone pull, its file acknowledgements) can still come from another network that shares the space with it.
 */
export function storeDecline(net: NetworkConfig, member: NetworkMember, networkSpaceId: string, reason: DeclineReason | undefined, now: number): boolean {
  const list = listOf(member);
  if (!list.includes(networkSpaceId)) member.declinedSpaces = [...list, networkSpaceId];
  const before = reasonOf(member, networkSpaceId);
  if (!reason && !before) return false;
  forgetReasonAndMarks(net, member, networkSpaceId);
  if (!reason) return false;
  const at = new Date(now).toISOString();
  const same = before?.reason === reason;
  member.declineReasons = { ...member.declineReasons, [networkSpaceId]: same ? { ...before, askedAt: at } : { reason, since: at } };
  return !same;
}

/**
 * The decline of `networkSpaceId` no longer holds: forget it, and with it the member's marks for the space, so the space is exchanged from the
 * start: it may be a new one there, and a mark kept too high would skip rows for good, while one dropped costs a re-send. A reason with no list
 * entry beside it (a version that knows only the list lifted the decline) is a decline here too. Returns whether there was one. Mutates `net`;
 * the caller saves.
 */
export function liftDecline(net: NetworkConfig, member: NetworkMember, networkSpaceId: string): boolean {
  const list = listOf(member);
  if (!list.includes(networkSpaceId) && !reasonOf(member, networkSpaceId)) return false;
  const kept = list.filter(id => id !== networkSpaceId);
  if (kept.length > 0) member.declinedSpaces = kept; else delete member.declinedSpaces;
  forgetReasonAndMarks(net, member, networkSpaceId);
  return true;
}

/** Is there anything stored without its other half: a decline with no reason, or a reason with no decline? Their network ids, for the start step. */
export function halfStoredDeclines(member: NetworkMember): string[] {
  const list = listOf(member);
  return [...list.filter(id => !reasonOf(member, id)), ...Object.keys(member.declineReasons ?? {}).filter(id => !list.includes(id))];
}

/** Forget the reason of a decline, if one is stored, and the member's marks for the space, together. */
function forgetReasonAndMarks(net: NetworkConfig, member: NetworkMember, networkSpaceId: string): void {
  if (reasonOf(member, networkSpaceId)) {
    const { [networkSpaceId]: _gone, ...kept } = member.declineReasons!;
    if (Object.keys(kept).length > 0) member.declineReasons = kept; else delete member.declineReasons;
  }
  forgetMarksWithoutDecline(net, member, networkSpaceId);
}

/**
 * Forget the member's marks for `networkSpaceId` and leave what is stored of a decline as it is: the member does not carry the space, but the cycle
 * judged that a failure, so there is no decline to store. A space made anew there is then exchanged from the start, as after a stored one. Returns
 * whether there was a mark: this state can last, and a cycle that changes nothing writes nothing. Mutates `net`; the caller saves.
 */
export function forgetMarksWithoutDecline(net: NetworkConfig, member: NetworkMember, networkSpaceId: string): boolean {
  const localIds = (net.spaces ?? []).filter(localId => localToRemote(net, localId) === networkSpaceId);
  return localIds.map(localId => forgetMemberMarks(net, member.instanceId, localId)).includes(true);
}
