/**
 * The one place a network's member list changes, and so the one place `network.member.joined`, `network.member.left` and
 * `network.member.ejected` are raised (Q-147).
 *
 * ## What it prevents
 *
 * Members were pushed onto and spliced out of `net.members` at a dozen sites (an invite's handshake, a join by key, the operator's add and
 * removal, a passed join or remove round, a club's introductions and relayed removals, a departure notice, a re-parent). A webhook raised
 * at each of them is a webhook the next site forgets. Every change goes through {@link admitToRoster} or {@link takeOffRoster} instead,
 * and `a-network-roster-changes-only-through-roster-ts.test.js` refuses a roster change anywhere else in `server/src`.
 *
 * ## What the event carries
 *
 * The network, the member's id and label (each cut by `eventText`: a peer wrote them), how it happened (`via`) and when; never the member's
 * URL, token or token hash. A parent recorded by a re-parent, or the inviter of a join still held by a vote, is admitted without an event: neither is a join. This instance leaving a
 * network, or being ejected from one, removes the whole network rather than a member, and is announced by {@link announceOwnDeparture}
 * before the network is removed. Each event is queued and never awaited, and a throw while building it never reaches the roster change.
 */
import type { NetworkConfig, NetworkMember } from '../config/types.js';
import { emitNetworkWebhookEvent } from '../webhooks/dispatcher.js';
import { eventText } from '../webhooks/event-text.js';

/**
 * How a roster change happened, as the event's `via` says it: `removal` is a club member's removal relayed by a peer, `introduction` a
 * club member a peer introduced.
 */
export type RosterVia = 'invite' | 'join' | 'introduction' | 'removal' | 'round' | 'admin' | 'notice' | 'self' | 'reparent' | 'pending';
export type DepartureCause = 'left' | 'ejected';

/**
 * The vias that add a member and say nothing. A `reparent` records a route to a member already in the network; a `pending` join adds the
 * inviter of a network whose members have not yet voted this instance in, so no join has happened to announce.
 */
const SILENT_VIAS: ReadonlySet<RosterVia> = new Set<RosterVia>(['reparent', 'pending']);

type Who = { instanceId: string; label: string };

function announce(net: Pick<NetworkConfig, 'id' | 'label'>, event: 'network.member.joined' | 'network.member.left' | 'network.member.ejected', who: Who, via: RosterVia): void {
  emitNetworkWebhookEvent({
    event,
    network: { id: net.id, label: net.label },
    entry: () => ({ member: { instanceId: eventText(who.instanceId), label: eventText(who.label) }, via, at: new Date().toISOString() }),
  });
}

/**
 * Add `member` to `net`'s roster and raise `network.member.joined` (none for a silent via, see {@link SILENT_VIAS}). `announced` names who
 * joined when it is not the member added: this instance joining a network adds its inviter to its own roster, and the one who joined is
 * this instance.
 */
export function admitToRoster(net: NetworkConfig, member: NetworkMember, via: RosterVia, announced?: Who): void {
  net.members.push(member);
  if (!SILENT_VIAS.has(via)) announce(net, 'network.member.joined', announced ?? member, via);
}

/**
 * This instance joined by a vote: the first answer of a peer's roster that lists it announces `network.member.joined` for it, once. A join
 * answered `vote_pending` adds its inviter silently and marks the network (`joinUnannouncedAs`, the label it joined under); the round passing
 * on the inviter is only ever seen here, as this instance appearing in a roster. The mark goes with the announcement, so no later roster says
 * it again. Answers whether it announced, so the caller saves the cleared mark.
 */
export function announceOwnJoinOnceListed(net: NetworkConfig, selfId: string, peerMembers: readonly Partial<NetworkMember>[]): boolean {
  const label = net.joinUnannouncedAs;
  if (label === undefined || !peerMembers.some(m => m.instanceId === selfId)) return false;
  delete net.joinUnannouncedAs;
  announce(net, 'network.member.joined', { instanceId: selfId, label }, 'join');
  return true;
}

/** Take the member `instanceId` off `net`'s roster and raise `left` or `ejected` by `cause`. Answers the member removed, or undefined. */
export function takeOffRoster(net: NetworkConfig, instanceId: string, cause: DepartureCause, via: RosterVia): NetworkMember | undefined {
  const idx = net.members.findIndex(m => m.instanceId === instanceId);
  if (idx < 0) return undefined;
  const [gone] = net.members.splice(idx, 1);
  announce(net, cause === 'left' ? 'network.member.left' : 'network.member.ejected', gone!, via);
  return gone;
}

/**
 * This instance left `net`, or was ejected from it: announced before the caller removes the network from the config. Nothing is said while the
 * join is still unannounced (`joinUnannouncedAs`, a join held by a vote that no roster has yet listed): a receiver was never told this instance
 * joined, so a departure would name a member it has not heard of.
 */
export function announceOwnDeparture(net: Pick<NetworkConfig, 'id' | 'label' | 'joinUnannouncedAs'>, self: Who, cause: DepartureCause, via: RosterVia): void {
  if (net.joinUnannouncedAs !== undefined) return;
  announce(net, cause === 'left' ? 'network.member.left' : 'network.member.ejected', self, via);
}
