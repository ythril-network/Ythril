/**
 * Does a live event stream still hold: is its owner still who it was, and does it still read what it read (Q-531)?
 *
 * A stream is opened with a snapshot: the token that opened it, and the space it follows, or the view with the spaces it read for that token then.
 * Any of these can change while it is open - the token revoked or expired, its rights narrowed, its instance removed from a network, the view
 * deleted or its members changed - and a stream that went on delivering changes of a space it no longer reads would be a way round all of them. So
 * the stream asks this at each event. Apart from the token's expiry, which passes with no write and is compared at every event, a config
 * write is the only thing that can change the answer: the question is cheap (an expiry and a generation compare) unless a write happened
 * since the last answer, and then it is recomputed from the stored token exactly as the door resolved it. When it no longer holds the stream ENDS
 * and the client reconnects and recomputes; no rights bus is invented.
 */
import { configWriteGeneration, getConfig } from '../config/loader.js';
import { tokenIsLive } from '../auth/token-liveness.js';
import { peerBoundTo } from '../auth/peer-bound.js';
import { rightsInForce } from '../auth/peer-reach.js';
import { holdsRung } from '../auth/reachable-spaces.js';
import { isOidc } from '../auth/oidc-caller.js';
import { resolveOwnView, viewOwnerOf, viewReadMembers, type ViewOwnerSource } from '../config/views.js';
import type { Config } from '../config/types.js';
import type { TokenRights } from '../config/rights-shape.js';

/** The token record a stream was opened with (a PAT row, or an OIDC session). */
export type StreamToken = ViewOwnerSource & { rights?: TokenRights | null };

export interface ViewStreamSnapshot {
  token: StreamToken;
  viewId: string;
  /** The spaces the view read when the stream opened. */
  spaces: readonly string[];
}

/** Whether a stream may go on, asked at each event. */
export interface StreamGuard { holds(): boolean }

/**
 * A checker bound to one stream. `stillReads` is asked with the rights the token has now. Remembers the config generation it last judged, so an
 * unrelated event costs a number compare.
 */
function streamGuard(token: StreamToken, stillReads: (rights: TokenRights | undefined, cfg: Config) => boolean): StreamGuard {
  /** Nothing is judged yet: the config can have changed since the token was looked up, so the first event is judged in any case. */
  let judgedAt: number | undefined;
  /** The expiry of the token as last judged: expiry is not a config write, so the generation compare alone would never see it pass. */
  const expiryOf = (stored: { expiresAt?: string | null } | undefined): { expiresAt: string | null } =>
    ({ expiresAt: stored?.expiresAt ?? (token as { expiresAt?: string | null }).expiresAt ?? null });
  let expiry = expiryOf(getConfig().tokens.find(t => t.id === token.id));
  return {
    holds(): boolean {
      if (!tokenIsLive(expiry)) return false;
      const generation = configWriteGeneration();
      if (generation === judgedAt) return true;
      const cfg = getConfig();
      // A stored token must still exist and be live; an OIDC session has no stored row and is judged by the identity it carried.
      const stored = cfg.tokens.find(t => t.id === token.id);
      expiry = expiryOf(stored);
      if (!isOidc(token) && (!stored || !tokenIsLive(stored))) return false;
      if (!stillReads((stored && rightsInForce(cfg, stored)) ?? token.rights ?? undefined, cfg)) return false;
      judgedAt = generation;
      return true;
    },
  };
}

/**
 * The checker of a stream on ONE space: its caller still reads the knowledge there. A sign-in session has no stored row, so its rights are those it
 * opened the stream with, and only its expiry could end the stream. It does not: the client renews the session without a word to this stream, and
 * the page would miss the change that ended it.
 */
export function spaceStreamGuard(token: StreamToken, spaceId: string): StreamGuard {
  if (isOidc(token)) return { holds: () => true };
  return streamGuard(token, rights => rights !== undefined && holdsRung(rights, spaceId, 'knowledge', 'read'));
}

/** The checker of a stream on a personal view: the view is still its owner's, and still reads the spaces it read when the stream opened. */
export function viewStreamGuard(snapshot: ViewStreamSnapshot): StreamGuard {
  const opened = [...snapshot.spaces].sort();
  return streamGuard(snapshot.token, (rights, cfg) => {
    const view = resolveOwnView(viewOwnerOf(snapshot.token), snapshot.viewId, cfg);
    if (!view) return false;
    const now = viewReadMembers({ rights, view, area: 'knowledge', needs: 'read', peerId: peerBoundTo(snapshot.token), config: cfg }).sort();
    return now.length === opened.length && now.every((id, i) => id === opened[i]);
  });
}
