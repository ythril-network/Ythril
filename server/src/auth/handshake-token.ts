/**
 * Which tokens a handshake made, and which of them belong to a handshake that is not finished.
 *
 * - **The name says where a token comes from** ({@link handshakeTokenName}): an invite, a pairing or a join of this instance made it. Every other token
 *   that is bound to an instance was made by hand, and nothing here takes it for one of a handshake.
 * - **The mark says that the handshake is not finished** (`TokenRecord.unfinished`). A token has it from its making until its instance is a member.
 * - **As long as an instance is in no network here, none of its handshakes is finished.** So a token gets the mark again when its instance left its last
 *   network while a join of it still waits, and the next handshake that makes the instance a member ends it (`networks/admit-member.ts`).
 *
 * It imports types only, so the token store can ask it without closing an import loop.
 */
import type { Config, TokenRecord } from '../config/types.js';

const MADE_BY = { invite: ' (handshake)', pairing: ' (club pairing)', join: ' (join)' } as const;
export type Handshake = keyof typeof MADE_BY;

/** The name of a token that a handshake makes for the instance of this label. */
export const handshakeTokenName = (label: string, by: Handshake): string => `peer:${label}${MADE_BY[by]}`;

/** Did a handshake make this token, or one of the kind that is asked for? */
export function isHandshakeToken(token: Pick<TokenRecord, 'name' | 'peerInstanceId'>, by?: Handshake): boolean {
  const endings = by ? [MADE_BY[by]] : Object.values(MADE_BY);
  return !!token.peerInstanceId && token.name.startsWith('peer:') && endings.some(e => token.name.endsWith(e));
}

/**
 * Mark the tokens of handshakes that are not finished: those that still expire, and those whose instance is in no network here. Of one instance, or of
 * all. Returns whether there was one; the caller saves.
 */
export function markUnfinished(cfg: Pick<Config, 'tokens' | 'networks'>, instanceId?: string): boolean {
  const members = new Set(cfg.networks.flatMap(n => n.members.map(m => m.instanceId)));
  const open = cfg.tokens.filter(t => isHandshakeToken(t) && !t.unfinished && (!instanceId || t.peerInstanceId === instanceId)
    && (!!t.expiresAt || !members.has(t.peerInstanceId!)));
  for (const token of open) token.unfinished = {};
  return open.length > 0;
}
