/**
 * What the start of the server does with handshakes, after the sweeps of peer tokens that nobody needs. The rule is `admit-member.ts`; the half of
 * a handshake that lives in memory is gone at a start, so only its token and its join held for a vote are left to look at.
 *
 * - **The token of a handshake that is not finished gets its mark**, where a version without the mark left it (`auth/handshake-token.ts`).
 * - **A handshake whose instance is a member by now without it ends**: one whose token still expires, and one whose join did not pass. That member can
 *   have come with a config that was changed by hand. Where two joins name one token and one of them passed, the token is the member's own and stays.
 * - **Any other mark on the token of a member was left by an older version**, which finishes a handshake and knows no mark. The mark goes, the token
 *   stays, and the log names it once: nothing here proves who holds it.
 * - **A join held since a version that wrote no note gets one** (`VoteRound.joinerTokenId`). A finished invite left two things here, the token this
 *   instance calls the other one with and its hash in the join. Where they match, the join is the one whose token is in use. Where they do not, the
 *   join is over, and its instance asks for a new invite. A join that no invite opened belongs to no handshake. A note is written once, so a later
 *   start finds nothing to do.
 * - **An instance that is a member already keeps the token of a finished invite.** Nothing here tells which of its tokens it uses, so the log names
 *   the one of an invite for the administrator to decide: beside another token, beside a join that still waits, or where the instance is on record at
 *   two addresses.
 * - **A token bound to an instance that an administrator gave more than its instance reaches stays as it is, and the log names it** at every start:
 *   what it reaches is decided at each request (`auth/peer-reach.ts`).
 */
import bcrypt from 'bcrypt';
import type { Config, TokenRecord, VoteRound } from '../config/types.js';
import { SPACE_AREAS } from '../config/rights-shape.js';
import { getConfig, getSecrets, saveConfig } from '../config/loader.js';
import { isHandshakeToken, markUnfinished } from '../auth/handshake-token.js';
import { isInstanceAdmin } from '../auth/instance-admin.js';
import { effectiveRung, floorRung } from '../auth/mint-cap.js';
import { isKnownPeer, isUnproven, sameAddress } from '../auth/peer-identity.js';
import { peerReach } from '../auth/peer-reach.js';
import { endOutlivedHandshakes, TOKEN_REPLACED } from './admit-member.js';
import { roundIsOpen } from './round-state.js';
import { log, peerList, peerText } from '../util/log.js';

const joinRounds = (cfg: Config): VoteRound[] => cfg.networks.flatMap(n => n.pendingRounds ?? []).filter(r => r.type === 'join');
/** The joins this instance opened that can still be voted on and whose note is missing. */
function withoutNote(cfg: Config): VoteRound[] {
  const now = Date.now();
  return joinRounds(cfg).filter(r => r.proposedHere === true && r.pendingMember && r.joinerTokenId === undefined && roundIsOpen(r, now));
}
/** Did an invite open this join? Its member carries read positions from the start; one that the administrator or a key let in has none. */
const openedByInvite = (r: VoteRound): boolean => r.pendingMember?.lastSeqReceived !== undefined;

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

/** End what is not finished although its instance is a member by now. Returns whether there was one. */
function endOutlived(cfg: Config): boolean {
  const joins = joinRounds(cfg);
  const named = new Set(joins.map(r => r.joinerTokenId)), passed = new Set(joins.filter(r => r.passed).map(r => r.joinerTokenId));
  return endOutlivedHandshakes(cfg, t => !!t.expiresAt || (named.has(t.id) && !passed.has(t.id)));
}

const described = (t: TokenRecord): string => `Peer PAT '${peerText(t.name)}' (${peerText(t.id)}, last used: ${t.lastUsed ?? 'never'})`;
const FOR_THE_ADMINISTRATOR = 'Where that instance does not sync with it, delete it under Settings, Tokens.';

/** Take off the marks that an older version left on the tokens of members. Returns whether there was one. */
function takeOffOldMarks(cfg: Config): boolean {
  const left = cfg.tokens.filter(t => t.unfinished && !t.expiresAt && t.peerInstanceId && isKnownPeer(cfg, t.peerInstanceId));
  for (const t of left) {
    if (isUnproven(cfg, t)) log.warn(`${described(t)} is of a handshake that an older version of the server finished, and ${peerText(t.peerInstanceId)} is a member. ${FOR_THE_ADMINISTRATOR}`);
    delete t.unfinished;
  }
  return left.length > 0;
}

/** Write the missing notes. Returns whether there was one to write. */
function noteHeldJoins(cfg: Config, inUse: ReadonlySet<string>): boolean {
  const rounds = withoutNote(cfg).filter(r => !openedByInvite(r) || !isKnownPeer(cfg, r.subjectInstanceId));
  for (const r of rounds) {
    if (!openedByInvite(r)) { r.joinerTokenId = null; continue; }
    const [token, ...more] = cfg.tokens.filter(t => t.peerInstanceId === r.subjectInstanceId && isHandshakeToken(t, 'invite') && !t.expiresAt);
    r.joinerTokenId = token && more.length === 0 && inUse.has(r.roundId) ? token.id : TOKEN_REPLACED;
  }
  return rounds.length > 0;
}

/** Name the tokens of members that only the administrator can judge. */
function nameDoubtfulTokens(cfg: Config): void {
  const waiting = new Set(withoutNote(cfg).map(r => r.subjectInstanceId));
  const members = cfg.networks.flatMap(n => n.members);
  for (const t of cfg.tokens.filter(token => isHandshakeToken(token, 'invite') && !token.unfinished)) {
    const id = t.peerInstanceId!;
    const [first, ...more] = members.filter(m => m.instanceId === id).map(m => m.url);
    if (first === undefined) continue;
    const doubt = cfg.tokens.some(o => o.peerInstanceId === id && o.id !== t.id && !o.unfinished && !o.expiresAt) ? 'has another token too'
      : waiting.has(id) ? 'has a join that still waits for a vote'
        : more.some(url => !sameAddress(url, first)) ? 'is on record here at two addresses' : undefined;
    if (doubt) log.warn(`${described(t)} was made by an invite for ${peerText(id)}, which is a member and ${doubt}. ${FOR_THE_ADMINISTRATOR}`);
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
  const steps = [markUnfinished(cfg), endOutlived(cfg), takeOffOldMarks(cfg), noteHeldJoins(cfg, inUse)];
  if (steps.includes(true)) saveConfig(cfg);
  nameDoubtfulTokens(cfg);
  nameWideTokens(cfg);
}
