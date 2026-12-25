/**
 * Braintree topology helper.
 *
 * Extracted into a shared, dependency-free module so both the network
 * governance API (round creation) and the sync engine (round conclusion) can
 * compute the ancestor voter set from the SAME source of truth. Conclusion must
 * recompute this locally rather than trust a peer-supplied `requiredVoters`,
 * which is attacker-controllable once a round is adopted via gossip.
 */

import type { NetworkConfig } from '../config/types.js';

/**
 * Compute the list of instance IDs that must vote yes for a Braintree governance
 * action.
 *
 * Walks from `startId` upward through `parentInstanceId` on network members.
 * When the walk reaches `selfId` it continues via `net.myParentInstanceId` (the
 * recorded parent of this instance). Returns the path from `startId` up to (and
 * including) the root.
 *
 * For a JOIN round: startId = the inviting node (the pending member's parent).
 * For a REMOVE round: startId = the subject's direct parent.
 */
export function buildBraintreeAncestors(
  net: NetworkConfig,
  selfId: string,
  startId: string,
): string[] {
  return braintreePath(net, selfId, startId).path;
}

/**
 * The same path, with whether this instance knows it to its end. `complete` is false where the walk meets an instance that is not on the
 * roster, or one it has passed already. This instance's own parent counts as an end: a node holds it without a parent, or not on its roster
 * at all, so no node knows the path above it. Any other member without a parent on record was entered here without naming one, and is this
 * instance's child: the path goes on to this instance, whose own yes is needed then.
 */
export function braintreePath(net: NetworkConfig, selfId: string, startId: string): { path: string[]; complete: boolean } {
  const path: string[] = [];
  const visited = new Set<string>();
  let cur = startId;
  while (!visited.has(cur)) {
    path.push(cur);
    visited.add(cur);
    const member = net.members.find(m => m.instanceId === cur);
    const next = cur === selfId ? net.myParentInstanceId
      : member?.parentInstanceId || (member && cur !== net.myParentInstanceId ? selfId : undefined);
    if (!next) return { path, complete: cur === selfId || cur === net.myParentInstanceId };
    cur = next;
  }
  return { path, complete: false };
}
