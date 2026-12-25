/**
 * What the start of the server does with handshakes, after the sweeps of peer tokens that nobody needs. The rule is `admit-member.ts`; the half of
 * a handshake that lives in memory is gone at a start, so only its token and its join held for a vote are left to look at.
 *
 * - **The token of an invite that was answered and not finished gets its mark**, where a version without the mark made it. It expires until then.
 * - **A handshake whose instance is a member by now without it ends.** That member can have come with a config that was changed by hand.
 * - **A join held since a version that wrote no note gets one** (`VoteRound.joinerTokenId`), and the token of its instance gets its mark. A finished
 *   invite left two things here, the token this instance calls the other one with and its hash in the join. Where they match, the join is the one
 *   whose token is in use. Where they do not, the join is over, and its instance asks for a new invite. A join that no invite opened belongs to no
 *   handshake. A note is written once, so a later start finds nothing to do.
 * - **An instance that is a member already keeps the token of a finished invite.** Nothing here tells which of its tokens it uses, so the log names
 *   the one of an invite beside another one, or beside a join that still waits, for the administrator to decide.
 * - **A token bound to an instance that an administrator gave more than its instance reaches stays as it is, and the log names it** at every start:
 *   what it reaches is decided at each request (`auth/peer-reach.ts`).
 */
import bcrypt from 'bcrypt';
import type { Config, TokenRecord, VoteRound } from '../config/types.js';
import { SPACE_AREAS } from '../config/rights-shape.js';
import { getConfig, getSecrets, saveConfig } from '../config/loader.js';
import { isInstanceAdmin } from '../auth/instance-admin.js';
import { effectiveRung, floorRung } from '../auth/mint-cap.js';
import { isKnownPeer } from '../auth/peer-identity.js';
import { peerReach } from '../auth/peer-reach.js';
import { endOutlivedHandshakes } from './admit-member.js';
import { log, peerList, peerText } from '../util/log.js';

const OF_AN_INVITE = ' (handshake)';
/** The name of a token that an invite makes. In a config older than the mark, the name alone says where the token comes from. */
export const inviteTokenName = (label: string): string => `peer:${label}${OF_AN_INVITE}`;
/** The tokens that invites made and that carry no mark: those of `instanceId`, or of every instance. */
const unmarked = (cfg: Config, instanceId?: string): TokenRecord[] =>
  cfg.tokens.filter(t => t.peerInstanceId && (!instanceId || t.peerInstanceId === instanceId) && !t.unfinished && t.name.endsWith(OF_AN_INVITE));

/** The joins this instance opened whose note is missing. */
const withoutNote = (cfg: Config): VoteRound[] =>
  cfg.networks.flatMap(n => n.pendingRounds ?? []).filter(r => r.type === 'join' && r.proposedHere === true && r.pendingMember && r.joinerTokenId === undefined);
/** Did an invite open this join? Its member carries read positions from the start; one that the administrator enters has none. */
const openedByInvite = (r: VoteRound): boolean => !r.inviteKeyHash && r.pendingMember?.lastSeqReceived !== undefined;

/** The rounds whose member handed over the very token this instance calls it with. */
async function roundsInUse(cfg: Config): Promise<Set<string>> {
  const { peerTokens } = getSecrets();
  const found = new Set<string>();
  for (const r of withoutNote(cfg).filter(openedByInvite)) {
    const outbound = peerTokens[r.subjectInstanceId];
    if (outbound && await bcrypt.compare(outbound, r.pendingMember?.tokenHash ?? '')) found.add(r.roundId);
  }
  return found;
}

/** Mark the tokens of invites that nobody finished. Returns whether there was one. */
function markUnfinished(cfg: Config): boolean {
  const open = unmarked(cfg).filter(t => t.expiresAt);
  for (const token of open) token.unfinished = {};
  return open.length > 0;
}

/** Write the missing notes, and mark the tokens they are about. Returns whether there was one to write. */
function noteHeldJoins(cfg: Config, inUse: ReadonlySet<string>): boolean {
  const rounds = withoutNote(cfg).filter(r => !openedByInvite(r) || !isKnownPeer(cfg, r.subjectInstanceId));
  const made = new Map(rounds.filter(openedByInvite).map(r => [r.subjectInstanceId, unmarked(cfg, r.subjectInstanceId)]));
  for (const r of rounds) {
    if (!openedByInvite(r)) { r.joinerTokenId = null; continue; }
    const [token, ...more] = made.get(r.subjectInstanceId)!;
    r.joinerTokenId = token && more.length === 0 && inUse.has(r.roundId) ? token.id : 'replaced';
  }
  for (const token of [...made.values()].flat()) token.unfinished = {};
  return rounds.length > 0;
}

/** Name the tokens of members that only the administrator can judge. */
function nameDoubtfulTokens(cfg: Config): void {
  const waiting = new Set(withoutNote(cfg).map(r => r.subjectInstanceId));
  for (const id of new Set(cfg.networks.flatMap(n => n.members.map(m => m.instanceId)))) {
    for (const t of unmarked(cfg, id)) {
      const beside = cfg.tokens.some(o => o.peerInstanceId === id && o.id !== t.id && !o.unfinished && !o.expiresAt);
      if (!beside && !waiting.has(id)) continue;
      log.warn(`Peer PAT '${peerText(t.name)}' (${peerText(t.id)}, last used: ${t.lastUsed ?? 'never'}) was made by an invite for ${peerText(id)}, which is a member and `
        + `${beside ? 'has another token too' : 'has a join that still waits for a vote'}. Where that instance does not sync with it, delete it under Settings, Tokens.`);
    }
  }
}

/** What a token holds that its instance does not reach here, in words. Empty where the token says no more than the networks do. */
function heldBeyondReach(cfg: Config, token: TokenRecord): string[] {
  const { rights } = token;
  const reach = peerReach(cfg, token);
  if (!rights || !reach) return [];
  const held: string[] = [];
  const everySpace = SPACE_AREAS.some(area => floorRung(rights, area) !== 'none');
  if (everySpace) held.push('rights for every space');
  // A token that a handshake made keeps the spaces of a network its instance has left, so for those the names say nothing about an administrator.
  const apart = everySpace || token.name.startsWith('peer:') ? []
    : cfg.spaces.map(s => s.id).filter(id => reach(id) === 'none' && SPACE_AREAS.some(area => effectiveRung(rights, id, area) !== 'none'));
  if (apart.length > 0) held.push(`rights in ${peerList(apart)}`);
  if (rights.createSpaces) held.push('the right to create spaces, which it keeps');
  return held;
}

/** Name the tokens bound to an instance that an administrator gave more than the networks give it. */
function nameWideTokens(cfg: Config): void {
  for (const t of cfg.tokens.filter(token => token.peerInstanceId)) {
    const who = `PAT '${peerText(t.name)}' (${peerText(t.id)}) is bound to instance ${peerText(t.peerInstanceId)}`;
    if (isInstanceAdmin(t)) {
      log.warn(`${who} and is an administrator's token: it reaches everything here for as long as the two instances share any network. `
        + 'Delete it under Settings, Tokens, if you do not need it, and never give it to another instance.');
      continue;
    }
    const held = heldBeyondReach(cfg, t);
    if (held.length > 0) log.warn(`${who} and has ${peerList(held, ' and ')}. It reaches only the spaces the two instances share now. For other work, make a token that is bound to no instance.`);
  }
}

/** Settle what a stopped server, a changed config or an older version left open. */
export async function settleHandshakes(): Promise<void> {
  const inUse = await roundsInUse(getConfig());
  const cfg = getConfig();   // read again: comparing takes a moment, and requests are answered meanwhile
  const steps = [markUnfinished(cfg), endOutlivedHandshakes(cfg), noteHeldJoins(cfg, inUse)];
  if (steps.includes(true)) saveConfig(cfg);
  nameDoubtfulTokens(cfg);
  nameWideTokens(cfg);
}
