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
 * The network, the member's id and label, how it happened (`via`) and when; never the member's URL, token or token hash. A parent recorded
 * by a re-parent is admitted without an event: it is a route to a member already in the network, not a join. This instance leaving a
 * network, or being ejected from one, removes the whole network rather than a member, and is announced by {@link announceOwnDeparture}
 * before the network is removed. Each event is queued and never awaited, and a throw while building it never reaches the roster change.
 */
import type { NetworkConfig, NetworkMember } from '../config/types.js';
import { emitNetworkWebhookEvent } from '../webhooks/dispatcher.js';

/** How a roster change happened, as the event's `via` says it. */
export type RosterVia = 'invite' | 'join' | 'admit' | 'introduction' | 'round' | 'admin' | 'notice' | 'self' | 'reparent';
export type DepartureCause = 'left' | 'ejected';

type Who = { instanceId: string; label: string };

function announce(net: Pick<NetworkConfig, 'id' | 'label'>, event: 'network.member.joined' | 'network.member.left' | 'network.member.ejected', who: Who, via: RosterVia): void {
  emitNetworkWebhookEvent({
    event,
    network: { id: net.id, label: net.label },
    entry: () => ({ member: { instanceId: who.instanceId, label: who.label }, via, at: new Date().toISOString() }),
  });
}

/**
 * Add `member` to `net`'s roster and raise `network.member.joined` (none for a `reparent`). `announced` names who joined when it is not
 * the member added: this instance joining a network adds its inviter to its own roster, and the one who joined is this instance.
 */
export function admitToRoster(net: NetworkConfig, member: NetworkMember, via: RosterVia, announced?: Who): void {
  net.members.push(member);
  if (via !== 'reparent') announce(net, 'network.member.joined', announced ?? member, via);
}

/** Take the member `instanceId` off `net`'s roster and raise `left` or `ejected` by `cause`. Answers the member removed, or undefined. */
export function takeOffRoster(net: NetworkConfig, instanceId: string, cause: DepartureCause, via: RosterVia): NetworkMember | undefined {
  const idx = net.members.findIndex(m => m.instanceId === instanceId);
  if (idx < 0) return undefined;
  const [gone] = net.members.splice(idx, 1);
  announce(net, cause === 'left' ? 'network.member.left' : 'network.member.ejected', gone!, via);
  return gone;
}

/** This instance left `net`, or was ejected from it: announced before the caller removes the network from the config. */
export function announceOwnDeparture(net: Pick<NetworkConfig, 'id' | 'label'>, self: Who, cause: DepartureCause, via: RosterVia): void {
  announce(net, cause === 'left' ? 'network.member.left' : 'network.member.ejected', self, via);
}
