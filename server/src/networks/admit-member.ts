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
 * - An instance that left its last network here while a join of it waits starts again: its tokens are of unfinished handshakes until a network admits
 *   it (`auth/handshake-token.ts`), so whoever becomes a member under its id first ends the others.
 * - What a membership that came with a new config leaves open, and a join held since a version without these notes, is settled at the start
 *   (`handshakes-at-start.ts`).
 *
 * Nothing here awaits: a member is stored and the other handshakes end in one step. The caller saves the config.
 */
import type { Config, NetworkConfig, NetworkMember, TokenRecord, VoteRound } from '../config/types.js';
import { removeTokensFromConfig } from '../auth/tokens.js';
import { isKnownPeer, isUnproven, mayPairAt } from '../auth/peer-identity.js';
import { log, peerText } from '../util/log.js';

/** What a handshake that has ended answers. The other side shows it to its operator. */
export const HANDSHAKE_ENDED = 'This handshake has ended, because the same instance became a member here in another way meanwhile. Ask for a new invite and join again.';

/** What a held join names where its own token is gone or cannot be told (`handshakes-at-start.ts`). No token has this id, so the join is over. */
export const TOKEN_REPLACED = 'replaced';

/** Is the handshake that made this token still open, or finished? Its token is revoked when it ends. */
export function handshakeIsOpen(cfg: Pick<Config, 'tokens'>, tokenId: string): boolean {
  return cfg.tokens.some(t => t.id === tokenId);
}

/** Is the instance of this token a member here, and did another handshake make it one, or none? */
const isOutlived = (cfg: Pick<Config, 'networks'>, token: TokenRecord): boolean =>
  token.peerInstanceId !== undefined && isKnownPeer(cfg, token.peerInstanceId) && isUnproven(cfg, token);

/** End the unfinished handshakes that `which` picks and whose instance is a member without them. Returns whether there was one; the caller saves. */
export function endOutlivedHandshakes(cfg: Config, which: (t: TokenRecord) => boolean = () => true): boolean {
  const ended = removeTokensFromConfig(cfg, t => which(t) && isOutlived(cfg, t), 'revoke');
  for (const t of ended) log.info(`Ended the unfinished handshake of peer PAT '${peerText(t.name)}' (${peerText(t.id)}): ${peerText(t.peerInstanceId)} is a member now`);
  return ended.length > 0;
}

/** Store `member` on `net`, a network of `cfg`. `ownToken` is the token of the handshake that made it a member; none where the administrator did. */
export function admitMember(cfg: Config, net: NetworkConfig, member: NetworkMember, ownToken?: string): void {
  const wasKnown = isKnownPeer(cfg, member.instanceId);
  net.members.push(member);
  // Every handshake still open for a member is its own: it showed who it is when it asked.
  if (!wasKnown) endOutlivedHandshakes(cfg, t => t.peerInstanceId === member.instanceId && t.id !== ownToken);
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
 * May a passed join of this round still store its member? A round that names a token: while that token exists and its instance is no member without
 * it. One the administrator opened: always. One that says nothing, because it is older than the note: while the instance is no peer here, or the
 * round's address is on record for it.
 */
export function heldJoinStands(cfg: Pick<Config, 'tokens' | 'networks'>, round: VoteRound & { pendingMember: NetworkMember }): boolean {
  if (round.joinerTokenId === null) return true;
  if (round.joinerTokenId === undefined) return mayPairAt(cfg, round.pendingMember.instanceId, round.pendingMember.url);
  const token = cfg.tokens.find(t => t.id === round.joinerTokenId);
  return token !== undefined && !isOutlived(cfg, token);
}
