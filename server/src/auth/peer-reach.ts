/**
 * What the token of another instance reaches here: one rule, asked by the sync doors and by every other door.
 *
 * - **A member reaches the spaces of the networks it is a member of now**, those that its token names. It writes where a network that carries
 *   the space lets it send: every member of a club, a closed or a democratic network, the parent of this instance in a tree, and the publisher in
 *   pub/sub. A child and a subscriber read. A parent taken for a time (`reparentSelfAct`) reads and brings files.
 * - **An instance whose handshake or whose join is not through reaches no space.**
 * - **An instance that no network and no join round here names has the rights of its token.** That is one whose network is set up on its side only.
 * - **A token that an administrator gave administrator rights keeps them while a member list names its instance** ({@link rightsInForce}), whoever
 *   made it. The start names it. At the sync doors it is that instance's all the same.
 *
 * It is asked for each request, against the config as it is then, so a removal or a passed vote counts from the next one. The stored token never
 * changes by it. A stream asks again at each event (`spaces/view-stream.ts`).
 *
 * The sync doors ask one thing more, about the network that a request names (`api/sync/_shared.ts`).
 */
import type { Config, NetworkConfig, TokenRecord } from '../config/types.js';
import { SPACE_AREAS, type AreaRungs, type Rung, type SpaceArea, type TokenRights } from '../config/rights-shape.js';
import { peerBoundTo } from './peer-bound.js';
import { isKnownPeer, isUnproven } from './peer-identity.js';
import { isInstanceAdmin } from './instance-admin.js';
import { administers, effectiveRung } from './mint-cap.js';
import { joinRoundOf } from '../networks/round-state.js';
import { isDirectionalNetwork } from '../networks/network-spaces.js';
import { networksHolding } from '../spaces/wipe-vote.js';

/** The most an instance does in a space: nothing, read, read and bring files, or all that its token says. */
export type PeerReach = 'none' | 'read' | 'files' | 'write';

const NOWHERE = (): PeerReach => 'none';

/**
 * How far the instance of this token reaches into a space here, given its LOCAL id, through any network or through the one named. `undefined`
 * where the token is bound to no instance, or to one that nothing here names: its own rights decide.
 */
export function peerReach(cfg: Pick<Config, 'networks'>, token: object | null | undefined): ((spaceId: string, networkId?: string) => PeerReach) | undefined {
  const id = peerBoundTo(token);
  if (!id) return undefined;
  if (isUnproven(cfg, token as Pick<TokenRecord, 'peerInstanceId' | 'unfinished'>)) return NOWHERE;
  // The member list alone says who is in a network: a tree goes on naming a parent that has left.
  const shared = cfg.networks.filter(n => n.members.some(m => m.instanceId === id));
  if (shared.length === 0) {
    const now = Date.now();
    return cfg.networks.some(n => joinRoundOf(n, id, now) !== null) ? NOWHERE : undefined;
  }
  return (spaceId, networkId) => {
    const carrying = networksHolding(spaceId, { networks: networkId ? shared.filter(n => n.id === networkId) : shared });
    if (carrying.length === 0) return 'none';
    // A direction is stored as this instance sees it: `push` is a member that it sends to and takes nothing from.
    const sends = (n: NetworkConfig): boolean => !isDirectionalNetwork(n) || n.members.some(m => m.instanceId === id && m.direction !== 'push');
    if (carrying.some(sends)) return 'write';
    return carrying.some(n => n.temporaryReparent?.newParentInstanceId === id) ? 'files' : 'read';
  };
}

/** The rights a token has at this moment: those it was issued with, for another instance no further than it reaches. */
export function rightsInForce(cfg: Pick<Config, 'networks' | 'spaces'>, token: Pick<TokenRecord, 'peerInstanceId' | 'unfinished' | 'rights'>): TokenRights | undefined {
  const instance = peerBoundTo(token);
  if (!token.rights || !instance) return token.rights;
  const administrator = isInstanceAdmin(token);
  // Whoever ticks administrator rights means to give them, so the binding does not take them away from a member.
  if (administrator && isKnownPeer(cfg, instance)) return token.rights;
  // Creating spaces and administering each of them come with those rights (`withInstanceAdminGrants`), so they go with them.
  const rights = administrator ? { ...token.rights, instanceAdmin: false, createSpaces: false, spaceAdmin: { floor: false, spaces: [] } } : token.rights;
  const reach = peerReach(cfg, token);
  if (!reach) return rights;
  const perSpace: Record<string, AreaRungs> = {};
  const administered: string[] = [];
  for (const { id } of cfg.spaces) {
    const most = reach(id);
    if (most === 'none') continue;
    if (most === 'write' && administers(rights, id)) administered.push(id);
    const within = (area: SpaceArea, held: Rung): Rung => (held === 'none' || most === 'write' || most === area ? held : 'read');
    perSpace[id] = Object.fromEntries(SPACE_AREAS.map(area => [area, within(area, effectiveRung(rights, id, area))])) as AreaRungs;
  }
  return { instanceAdmin: false, createSpaces: rights.createSpaces, floor: null, perSpace, spaceAdmin: { floor: false, spaces: administered } };
}
