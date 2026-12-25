/**
 * Put a member on a network's list: the one place that does, whoever decided it (an invite, the administrator, an invite key, a vote, a pairing,
 * this instance's own join, a new parent). `a-member-is-stored-in-one-place.test.js` holds it.
 *
 * ## The rule
 *
 * A token that an unfinished handshake made lives no longer than that handshake. It says so itself (`TokenRecord.unfinished`), so the rule reads the
 * config alone and holds after a restart too. **The token is the handshake**: where it is gone, the handshake is over and cannot be finished
 * ({@link handshakeIsOpen}), be it an invite, a pairing or a join held for a vote.
 *
 * - An instance that was in no network here and becomes a member ends every other unfinished handshake under its id. Only the one that made it a
 *   member showed who it is.
 * - A handshake whose token went to the address now on record stays: nobody else can hold that token. So two networks can pair with one instance at the
 *   same time.
 * - A join held for a vote names its token (`VoteRound.joinerTokenId`) and is unfinished until the vote passes. An instance that shows that token at
 *   another join goes on with both: the round then names the newer token ({@link carryHeldJoins}). A join that the administrator opened names `null`:
 *   no handshake belongs to it, so none can end it.
 * - A join held since a version that wrote no such name gets it at the start ({@link nameHeldJoins}).
 *
 * Nothing here awaits: a member is stored and the other handshakes end in one step. The caller saves the config.
 */
import type { Config, NetworkConfig, NetworkMember, VoteRound } from '../config/types.js';
import { removeTokensFromConfig } from '../auth/tokens.js';
import { isKnownPeer, mayPairAt, sameAddress } from '../auth/peer-identity.js';
import { log, peerText } from '../util/log.js';

/** What a handshake that has ended answers. The other side shows it to its operator. */
export const HANDSHAKE_ENDED = 'This handshake has ended, because the same instance became a member here in another way meanwhile. Ask for a new invite and join again.';

/** Is the handshake that made this token still open, or finished? Its token is revoked when it ends. */
export function handshakeIsOpen(cfg: Pick<Config, 'tokens'>, tokenId: string): boolean {
  return cfg.tokens.some(t => t.id === tokenId);
}

/** Store `member` on `net`, a network of `cfg`. `ownToken` is the token of the handshake that made it a member; none where the administrator did. */
export function admitMember(cfg: Config, net: NetworkConfig, member: NetworkMember, ownToken?: string): void {
  const wasKnown = isKnownPeer(cfg, member.instanceId);
  net.members.push(member);
  if (wasKnown) return;
  const ended = removeTokensFromConfig(cfg, t => t.peerInstanceId === member.instanceId && t.unfinished !== undefined && t.id !== ownToken
    && !(t.unfinished.sentTo && sameAddress(t.unfinished.sentTo, member.url)), 'revoke');
  for (const t of ended) log.info(`Ended the unfinished handshake of peer PAT '${peerText(t.name)}' (${peerText(t.id)}): ${peerText(member.instanceId)} is a member now`);
}

/** The holder of the token `shown` finishes another handshake, whose token is `next`: its joins held for a vote go on under that one. Before a member is stored. */
export function carryHeldJoins(cfg: Pick<Config, 'networks'>, shown: string, next: string): void {
  for (const round of cfg.networks.flatMap(n => n.pendingRounds ?? [])) if (round.joinerTokenId === shown) round.joinerTokenId = next;
}

/**
 * The handshake of `tokenId` is through: its token is the instance's own from here on, and replaces the one its held joins name. Every handshake
 * still open for a member is its own. The token of an instance that is no member yet stays unfinished, because its join waits for a vote.
 */
export function finishHandshake(cfg: Pick<Config, 'tokens' | 'networks'>, tokenId: string): void {
  const token = cfg.tokens.find(t => t.id === tokenId);
  const instanceId = token?.peerInstanceId;
  if (!instanceId || !isKnownPeer(cfg, instanceId)) return;
  delete token.unfinished;
  for (const other of cfg.tokens) if (other.peerInstanceId === instanceId) carryHeldJoins(cfg, other.id, tokenId);
}

/**
 * May a passed join of this round still store its member? A round that names a token: while that token exists. One the administrator opened: always.
 * One that says nothing, because it is older than the note: while the instance is no peer here, or the round's address is on record for it.
 */
export function heldJoinStands(cfg: Pick<Config, 'tokens' | 'networks'>, round: VoteRound & { pendingMember: NetworkMember }): boolean {
  if (round.joinerTokenId === null) return true;
  return round.joinerTokenId ? handshakeIsOpen(cfg, round.joinerTokenId) : mayPairAt(cfg, round.pendingMember.instanceId, round.pendingMember.url);
}

const OF_AN_INVITE = ' (handshake)';
/** The name of a token that an invite makes. In a config older than the mark, the name alone says where the token comes from. */
export const inviteTokenName = (label: string): string => `peer:${label}${OF_AN_INVITE}`;

/** Did an invite open this join here? Its member carries read positions from the start; one that the administrator enters has none. */
const openedByInvite = (r: VoteRound): boolean =>
  r.type === 'join' && r.proposedHere === true && !r.inviteKeyHash && r.pendingMember?.lastSeqReceived !== undefined;

/**
 * For the start: mark the tokens of invites, and name them in the joins held for a vote, where an older version did neither. Returns whether anything
 * changed; the caller saves.
 *
 * Finishing an invite always replaced the lasting token of the one before, so an instance that is no member has one here. The join opened last holds
 * it, where the token is the older of the two. The token of every other join is gone, and the join is over. What cannot be told apart stays as it
 * is: a token with another name, and the tokens and joins of an instance that is a member already.
 */
export function nameHeldJoins(cfg: Config): boolean {
  let changed = false;
  for (const token of cfg.tokens) {
    const id = token.peerInstanceId;
    if (!id || token.unfinished || !token.name.endsWith(OF_AN_INVITE) || isKnownPeer(cfg, id)) continue;
    token.unfinished = {};
    changed = true;
    if (token.expiresAt) continue;   // its invite was never finished, so no join holds it
    const joins = cfg.networks.flatMap(n => n.pendingRounds ?? []).filter(r => r.subjectInstanceId === id && openedByInvite(r))
      .sort((a, b) => a.openedAt.localeCompare(b.openedAt));
    for (const r of joins) {
      if (r.joinerTokenId === undefined) r.joinerTokenId = r === joins.at(-1) && token.createdAt <= r.openedAt ? token.id : 'replaced';
    }
  }
  return changed;
}
