/**
 * A club is a mesh: every member peers with every other, not only with whoever admitted it (`Q-135`).
 *
 * Owner, 2026-09-28: two members of one club did not see each other, which is wrong in a club. An admission landed on the
 * admitting instance alone, so two members admitted by one organiser never learned of each other: every record
 * between them travelled through the organiser, and the club stopped when it did. A removal landed the same way.
 *
 * ## The rule, in three parts, and this module is the only place any of them is written
 *
 * 1. **A roster says when each member was admitted**, and a removal says when it happened. Every club admission
 *    stamps `admittedAt` (`stampAdmission`) and every club removal records a `MemberRemoval` (`recordRemoval`), so a
 *    peer comparing the two compares the SAME acts: the later one wins, wherever it arrives from.
 * 2. **A peer's roster introduces the members it lists and removes the ones it removed** (`mergePeerRoster`), read
 *    during the gossip exchange every sync cycle already makes — so an existing club heals on its next cycle.
 * 3. **Two introduced members pair directly** (`pairIntroduced`, `answerPairing`, `confirmPairing`). Credentials are
 *    pairwise and each side mints its own, so an introduction is not a membership until both have.
 *
 * ## Why a peer's roster may introduce at all
 *
 * A club member already holds every space the club carries, with a token that writes to them. So an introduction
 * hands nobody data or reach a member could not already relay. A pub/sub subscriber peers with its publisher alone,
 * and a tree node with its parent and children, by design, so neither meshes.
 *
 * ## A voted network meshes on its own votes (`Q-154`)
 *
 * Closed and democratic networks mesh too, but a roster is not the authority there: an admitted instance VOTES, so
 * one member's roster introducing an instance would be one member admitting a voter. So on a voted network
 * (`rosterIsAuthority` false):
 *
 * - a PASSED join round introduces its subject on every member that concludes it (`introduceFromPassedJoin`);
 * - the roster of the member that admitted this instance (`admittedVia`, recorded at join) introduces without an OK,
 *   which is how a newcomer learns the members voted in before it;
 * - any other roster entry only PROPOSES: it waits with `needsApproval` until this instance's operator accepts it
 *   (`acceptIntroduction`), and nothing pairs with it before. That is where a network admitted before this shipped,
 *   whose rounds are long pruned, heals;
 * - a roster's removals are not applied, because a passed remove round already removes on every member.
 *
 * ## Why the pairing is safe with an anonymous first call
 *
 * The lower instance id opens: it mints a token for the newcomer and hands it over on `POST .../pair`, which carries
 * no credential because the caller has none yet. The newcomer believes none of it: it answers only an instance its
 * OWN peers introduced, and it proves the caller by calling back the address that introduction vouched for —
 * never one the request names — presenting the token it was handed. The opener's confirm route accepts exactly the
 * token it recorded minting for that pairing, so a forged `/pair` costs a mint and a revoke and gains nothing.
 *
 * Neither side sends a token to an instance it knows already unless the introduced address is on record for it (`mayPairAt`). Where another
 * one is, or none, the pairing waits, with the reason on the introduction, until this instance's operator has put the wrong one right.
 */
import bcrypt from 'bcrypt';
import { getConfig, saveConfig, getSecrets, saveSecrets } from '../config/loader.js';
import { createToken, revokeToken, adoptPeerToken, revokePeerCredentialsIfOrphaned } from '../auth/tokens.js';
import { peerTokenSpaces } from '../auth/peer-token-scope.js';
import { handshakeTokenName } from '../auth/handshake-token.js';
import { isKnownPeer, mayPairAt } from '../auth/peer-identity.js';
import { peerSafeFetch, isPeerUrlAllowed } from '../sync/peer-fetch.js';
import { widenPeerTokensOf } from './network-spaces.js';
import { BCRYPT_ROUNDS } from '../api/networks/_shared.js';
import { log, peerText } from '../util/log.js';
import { boundedErrorText } from '../util/bounded-read.js';
import { admitMember, finishHandshake, handshakeIsOpen, heldJoinStands, HANDSHAKE_ENDED } from './admit-member.js';
import type { Config, NetworkConfig, NetworkMember, VoteRound } from '../config/types.js';
import type { MemberIntroduction, MemberRemoval } from '../config/types-networks.js';
import { nominalBackoffMs } from '../util/backoff.js';

/** The longest an opener waits before trying a pairing that failed again. The sync cycle is the clock. */
export const PAIR_RETRY_MS = 5 * 60_000;
/** The first retry's wait, doubling per failed attempt up to `PAIR_RETRY_MS`. */
export const PAIR_FIRST_RETRY_MS = 30_000;

/**
 * Whether an opener should try this pairing now. Soon after a first failure, then less often: every member of a voted
 * network learns of a passed join at about the same moment, so the first call can reach a member that has not
 * concluded the round yet and be refused as "not introduced" — a race, which a flat five-minute wait turned into five
 * minutes per pair.
 */
export function pairRetryDue(intro: Pick<MemberIntroduction, 'attempts' | 'lastAttemptAt'>, now: number): boolean {
  if (!intro.lastAttemptAt) return true;
  const wait = nominalBackoffMs((intro.attempts ?? 1) - 1, PAIR_FIRST_RETRY_MS, PAIR_RETRY_MS);
  return now - time(intro.lastAttemptAt) >= wait;
}
/** How long a token minted for a pairing lives before the pairing completes and lifts the expiry. */
const PAIRING_TOKEN_TTL_MS = 10 * 60_000;
/** Removals kept per network. Oldest dropped first: a removal older than every admission it could beat is inert. */
export const MAX_REMOVALS = 1000;

/** Whether members of this network pair with each other: every type but the star (pub/sub) and the tree. */
export function isMeshNetwork(net: Pick<NetworkConfig, 'type'>): boolean {
  return net.type === 'club' || net.type === 'closed' || net.type === 'democratic';
}

/**
 * Whether a peer's roster is AUTHORITY here — introduces without an OK and carries removals. A club only: on a voted
 * network the votes are the authority (`Q-154`, module docblock).
 */
export function rosterIsAuthority(net: Pick<NetworkConfig, 'type'>): boolean {
  return net.type === 'club';
}

const time = (iso?: string): number => (iso ? Date.parse(iso) || 0 : 0);
const nowIso = (): string => new Date().toISOString();

/** Stamp an admission made HERE, and forget any removal and introduction of the same instance it supersedes. */
export function stampAdmission(net: NetworkConfig, member: NetworkMember, at: string = nowIso()): void {
  if (!rosterIsAuthority(net)) return;
  member.admittedAt ??= at;
  net.removedMembers = (net.removedMembers ?? []).filter(r => r.instanceId !== member.instanceId);
  net.introductions = (net.introductions ?? []).filter(i => i.instanceId !== member.instanceId);
}

/** Record a removal, so it is answered to peers beside the roster and a stale roster cannot bring the member back. */
export function recordRemoval(net: NetworkConfig, instanceId: string, at: string = nowIso()): void {
  if (!rosterIsAuthority(net)) return;
  const kept = (net.removedMembers ?? []).filter(r => r.instanceId !== instanceId);
  kept.push({ instanceId, removedAt: at });
  net.removedMembers = kept.slice(-MAX_REMOVALS);
  net.introductions = (net.introductions ?? []).filter(i => i.instanceId !== instanceId);
}

function readRemovals(raw: unknown): MemberRemoval[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((r): r is MemberRemoval =>
    !!r && typeof r.instanceId === 'string' && typeof r.removedAt === 'string' && time(r.removedAt) > 0);
}

/**
 * Apply one peer's roster answer to this network: its removals first, then its members as introductions.
 *
 * Mutates `net`; the caller saves. Returns whether anything changed and which members were removed, so the caller
 * can revoke their credentials AFTER the save (a revoke reads the saved config to decide whether it is orphaned).
 */
export function mergePeerRoster(
  net: NetworkConfig,
  selfId: string,
  fromId: string,
  peerMembers: readonly Partial<NetworkMember>[],
  peerRemoved: unknown,
): { changed: boolean; removed: string[] } {
  const out = { changed: false, removed: [] as string[] };
  if (!isMeshNetwork(net)) return out;
  const authority = rosterIsAuthority(net);
  // On a voted network only the member that admitted us vouches without an OK (`Q-154`).
  const vouched = authority || (net.admittedVia !== undefined && net.admittedVia === fromId);

  for (const r of authority ? readRemovals(peerRemoved) : []) {
    // Never ourselves (an ejection has its own notice), and never the peer that is answering.
    if (r.instanceId === selfId || r.instanceId === fromId) continue;
    const idx = net.members.findIndex(m => m.instanceId === r.instanceId);
    if (idx >= 0) {
      if (time(r.removedAt) <= time(net.members[idx]!.admittedAt)) continue;
      net.members.splice(idx, 1);
      out.removed.push(r.instanceId);
      log.info(`Club ${peerText(net.id)}: ${peerText(r.instanceId)} removed here too — ${peerText(fromId)} removed it at ${peerText(r.removedAt)}`);
    }
    const known = net.removedMembers?.find(x => x.instanceId === r.instanceId);
    if (!known || time(known.removedAt) < time(r.removedAt)) {
      // Kept either way, so it travels on to members that have not heard of it yet.
      recordRemoval(net, r.instanceId, r.removedAt);
      out.changed = true;
    }
  }
  if (out.removed.length) out.changed = true;

  for (const rec of peerMembers) {
    const id = rec.instanceId;
    if (!id || id === selfId || id === fromId || !rec.url || !rec.label) continue;
    if (net.members.some(m => m.instanceId === id)) continue;
    if ((net.introductions ?? []).some(i => i.instanceId === id)) continue;
    const removal = net.removedMembers?.find(x => x.instanceId === id);
    if (removal && time(removal.removedAt) >= time(rec.admittedAt)) continue;
    if (!isPeerUrlAllowed(rec.url)) {
      log.warn(`Club ${peerText(net.id)}: ${peerText(fromId)} introduced ${peerText(id)} at an address this instance refuses to call: ${peerText(rec.url)}`);
      continue;
    }
    const intro: MemberIntroduction = {
      instanceId: id, label: rec.label, url: rec.url, introducedBy: fromId, introducedAt: nowIso(),
      ...(rec.admittedAt ? { admittedAt: rec.admittedAt } : {}),
      ...(vouched ? {} : { needsApproval: true }),
    };
    (net.introductions ??= []).push(intro);
    out.changed = true;
    log.info(`Network ${peerText(net.id)}: ${peerText(fromId)} introduced ${peerText(rec.label)} (${peerText(id)}); ${vouched ? 'pairing follows' : 'waiting for this instance\'s operator to accept it'}`);
  }
  return out;
}

/**
 * A join round that PASSED here introduces its subject, on a voted network (`Q-154`): the vote is the authority, so
 * no OK is needed. The member that admitted the subject adds it as a member itself, holding its credentials; every
 * other member pairs with it through this. Returns whether it introduced anyone; the caller saves.
 */
export function introduceFromPassedJoin(net: NetworkConfig, selfId: string, round: import('../config/types.js').VoteRound): boolean {
  if (!isMeshNetwork(net) || rosterIsAuthority(net)) return false;
  if (round.type !== 'join' || !round.concluded || !round.passed) return false;
  const id = round.subjectInstanceId;
  if (!id || id === selfId || net.members.some(m => m.instanceId === id)) return false;
  if (!round.subjectUrl || !isPeerUrlAllowed(round.subjectUrl)) return false;
  const existing = (net.introductions ?? []).find(i => i.instanceId === id);
  if (existing) {
    if (!existing.needsApproval) return false;
    delete existing.needsApproval;   // the vote settles what a roster only proposed, the name and the address included
    existing.url = round.subjectUrl;
    existing.label = round.subjectLabel || existing.label;
    return true;
  }
  (net.introductions ??= []).push({
    instanceId: id, label: round.subjectLabel || id, url: round.subjectUrl, introducedBy: `round:${round.roundId}`,
    introducedAt: nowIso(),
  });
  log.info(`Network ${peerText(net.id)}: join round ${peerText(round.roundId)} passed — pairing with ${peerText(round.subjectLabel)} (${peerText(id)}) follows`);
  return true;
}

/**
 * What a join round that just PASSED here does to this instance's roster — the one rule for both places a passed round
 * lands (the gossip pull and the vote relay), which carried it as two copies.
 *
 * The instance that opened the round and holds the joiner's credential admits it as a member ({@link admitsFrom}). Every other member of a
 * voted network INTRODUCES it, so the two pair (`Q-154`); in a braintree it does nothing. A join whose handshake ended while the vote ran stores
 * nobody ({@link heldJoinStands}). `net` is a network of `cfg`. Returns what it did; the caller saves.
 */
export function applyPassedJoin(net: NetworkConfig, cfg: Config, round: VoteRound): 'admitted' | 'introduced' | null {
  if (round.type !== 'join' || !round.concluded || !round.passed) return null;
  if (round.votes.some(v => v.vote === 'veto')) return null;
  if (net.members.some(m => m.instanceId === round.subjectInstanceId)) return null;
  if (!admitsFrom(round)) return introduceFromPassedJoin(net, cfg.instanceId, round) ? 'introduced' : null;
  if (!heldJoinStands(cfg, round)) {
    log.warn(`Join round ${peerText(round.roundId)} passed, and ${peerText(round.subjectLabel)} (${peerText(round.subjectInstanceId)}) was not added to network ${peerText(net.id)}: ${HANDSHAKE_ENDED}`);
    return null;
  }
  admitMember(cfg, net, round.pendingMember, round.joinerTokenId ?? undefined);
  if (round.joinerTokenId) {
    // The token can come from a later join than this one, and then it does not reach this network's spaces yet.
    widenPeerTokensOf(cfg, [round.subjectInstanceId], net.spaces);
    finishHandshake(cfg, round.joinerTokenId);
  }
  return 'admitted';
}

/**
 * May this instance put the round's pending member on its roster? Only where it opened the round (`proposedHere`, a local field no peer can
 * set) and holds the joiner's credential, whatever the network's type and whatever parent the operator recorded: the root recording a
 * grandchild under its parent is a used capability (N-7's auto-adopt reads those records).
 */
export function admitsFrom(round: VoteRound): round is VoteRound & { pendingMember: NetworkMember } {
  return round.proposedHere === true && Boolean(round.pendingMember?.tokenHash);
}

/** The operator's OK on an introduction that only proposed (`Q-154`). Returns false when there is none to accept. */
export function acceptIntroduction(net: NetworkConfig, instanceId: string): boolean {
  const intro = (net.introductions ?? []).find(i => i.instanceId === instanceId);
  if (!intro?.needsApproval) return false;
  delete intro.needsApproval;
  return true;
}

/** Revoke what removed members held here, once the removal is saved. Never throws. */
export function revokeRemoved(ids: readonly string[]): void {
  for (const id of ids) {
    revokePeerCredentialsIfOrphaned(id).catch(err => log.error(`peer credential revocation for ${peerText(id)}: ${peerText(err)}`));
  }
}

/** The member an introduction becomes once both sides hold a token for each other. */
function memberFrom(intro: MemberIntroduction, tokenHash: string): NetworkMember {
  return {
    instanceId: intro.instanceId, label: intro.label, url: intro.url, tokenHash, direction: 'both',
    lastSeqReceived: {}, introducedBy: intro.introducedBy,
    ...(intro.admittedAt ? { admittedAt: intro.admittedAt } : {}),
  };
}

/** A pairing this instance has open: the address it calls, and whether the instance was known here when it was opened. */
interface OpenPairing { url: string; known: boolean }

/** The pairings open now, by network and instance. In memory: a pairing lives no longer than the request that opened it. */
const openPairings = new Map<string, OpenPairing>();
const pairingKey = (networkId: string, instanceId: string): string => `${networkId}:${instanceId}`;

/** Why a pairing with a known member waits, as the introduction shows it. */
const OTHER_ADDRESS = 'introduced at an address that is not on record for it in another network here, so nothing was sent. Ask that member for its address. Where the one on record is wrong or missing, enter it there. Where the introduction is wrong, leave this network, and join it again once its other members list the right one.';

/**
 * Turn an introduction into a member, on the config as it is NOW. Hashed before the read, because a reference
 * held across an await is orphaned by a config reload (the same window `api/invite.ts` finalize documents).
 *
 * The member is stored at the address that was CALLED, whose owner the token belongs to: the introduction may have been replaced meanwhile. An
 * instance that became known meanwhile at another address is not stored. One that was known, and moved meanwhile, is: the other side
 * has confirmed and dropped the tokens it held before.
 */
async function admitIntroduced(networkId: string, instanceId: string, outboundToken: string, tokenId: string): Promise<boolean> {
  const key = pairingKey(networkId, instanceId);
  const called = openPairings.get(key);
  if (!called) return false;
  const tokenHash = await bcrypt.hash(outboundToken, BCRYPT_ROUNDS);
  if (openPairings.get(key) !== called) return false;   // it ended meanwhile, and its token is revoked
  const cfg = getConfig();
  const net = cfg.networks.find(n => n.id === networkId);
  const intro = net?.introductions?.find(i => i.instanceId === instanceId);
  if (!net || !intro || net.members.some(m => m.instanceId === instanceId)) return false;
  if (!handshakeIsOpen(cfg, tokenId) || (!called.known && !mayPairAt(cfg, instanceId, called.url))) return false;
  admitMember(cfg, net, memberFrom({ ...intro, url: called.url }, tokenHash), tokenId);
  net.introductions = net.introductions!.filter(i => i.instanceId !== instanceId);
  const secrets = getSecrets();
  secrets.peerTokens[instanceId] = outboundToken;
  saveSecrets(secrets);
  widenPeerTokensOf(cfg, [instanceId], net.spaces);
  finishHandshake(cfg, tokenId);
  saveConfig(cfg);
  await adoptPeerToken(tokenId);   // live now, and it replaces what an earlier handshake gave that peer (Q-163)
  log.info(`Club ${peerText(networkId)}: paired with ${peerText(intro.label)} (${peerText(instanceId)})`);
  return true;
}

function noteAttempt(networkId: string, instanceId: string, patch: Partial<MemberIntroduction>): void {
  const cfg = getConfig();
  const intro = cfg.networks.find(n => n.id === networkId)?.introductions?.find(i => i.instanceId === instanceId);
  if (!intro) return;
  Object.assign(intro, patch);
  if (patch.lastError === undefined) delete intro.lastError;
  saveConfig(cfg);
}

/** The token of a pairing that calls `url`. */
async function mintPairingToken(net: NetworkConfig, intro: MemberIntroduction, url: string) {
  return createToken({
    name: handshakeTokenName(intro.label, 'pairing'),
    // Expires unless the pairing completes, which lifts it: a token minted for a pairing that never finished belongs
    // to nothing, the way a handshake's token belongs to nothing until finalize.
    expiresAt: new Date(Date.now() + PAIRING_TOKEN_TTL_MS).toISOString(),
    spaces: peerTokenSpaces(intro.instanceId, net.spaces),
    peerInstanceId: intro.instanceId,
    unfinished: { sentTo: url },
  });
}

/** A pairing ended: its token goes, unless it made the instance a member. Read from the token itself, because the network may be gone by now. */
async function endPairing(key: string, tokenId: string | undefined): Promise<void> {
  openPairings.delete(key);
  if (tokenId && getConfig().tokens.some(t => t.id === tokenId && t.unfinished)) await revokeToken(tokenId).catch(() => {});
}

type Answer = { status: number; body: Record<string, unknown> };

/** One answer for everything that waits for the operator here: the caller has no credential, so it does not learn what. */
const WAITS_FOR_OPERATOR: Answer = { status: 403, body: { error: 'That instance is waiting for this instance\'s operator to accept it' } };

async function errorText(r: Response): Promise<string> {
  const text = await boundedErrorText(r);
  try { return (JSON.parse(text) as { error?: string }).error ?? `HTTP ${r.status}`; } catch { return `HTTP ${r.status}`; }
}

/**
 * The opener's half, once per sync cycle: pair with every introduced member this instance is due to open for.
 * Best-effort and never throws — a failure is recorded on the introduction, where the network view shows it.
 */
export async function pairIntroduced(networkId: string): Promise<void> {
  const cfg = getConfig();
  const net = cfg.networks.find(n => n.id === networkId);
  if (!net || !isMeshNetwork(net)) return;
  for (const intro of [...(net.introductions ?? [])]) {
    // The lower id opens, so two members never open towards each other at once.
    if (!(cfg.instanceId < intro.instanceId)) continue;
    if (intro.needsApproval) continue;   // proposed, not accepted (`Q-154`)
    if (!pairRetryDue(intro, Date.now())) continue;
    await openPairing(networkId, intro.instanceId).catch(err => log.warn(`Club ${peerText(networkId)}: pairing with ${peerText(intro.instanceId)}: ${peerText(err)}`));
  }
}

async function openPairing(networkId: string, instanceId: string): Promise<void> {
  const key = pairingKey(networkId, instanceId);
  if (openPairings.has(key)) return;
  const cfg = getConfig();
  const net = cfg.networks.find(n => n.id === networkId);
  const intro = net?.introductions?.find(i => i.instanceId === instanceId);
  if (!net || !intro) return;
  const attempt = { lastAttemptAt: nowIso(), attempts: (intro.attempts ?? 0) + 1 };
  if (!mayPairAt(cfg, instanceId, intro.url)) {
    noteAttempt(networkId, instanceId, { ...attempt, lastError: OTHER_ADDRESS });
    log.warn(`Club ${peerText(networkId)}: ${peerText(intro.label)} (${peerText(instanceId)}) is ${OTHER_ADDRESS}`);
    return;
  }
  const { url } = intro;
  openPairings.set(key, { url, known: isKnownPeer(cfg, instanceId) });
  let tokenId: string | undefined;
  try {
    const { record, plaintext } = await mintPairingToken(net, intro, url);
    tokenId = record.id;
    // Asked again: making a token takes a moment, and the instance may have become known at another address in it.
    if (!mayPairAt(getConfig(), instanceId, url)) { noteAttempt(networkId, instanceId, { ...attempt, lastError: OTHER_ADDRESS }); return; }
    // Recorded BEFORE the call: the newcomer confirms by calling back while this request is still open.
    noteAttempt(networkId, instanceId, { pairingTokenId: record.id, ...attempt, lastError: undefined });
    const r = await peerSafeFetch(`${url}/api/sync/networks/${encodeURIComponent(networkId)}/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instanceId: cfg.instanceId, label: cfg.instanceLabel, token: plaintext }),
    });
    const paired = getConfig().networks.find(n => n.id === networkId)?.members.some(m => m.instanceId === instanceId);
    if (paired) return;
    const why = r.ok ? 'the newcomer answered without confirming the pairing' : await errorText(r);
    noteAttempt(networkId, instanceId, { lastError: why });
    log.warn(`Club ${peerText(networkId)}: pairing with ${peerText(intro.label)} (${peerText(instanceId)}) failed: ${peerText(why)}`);
  } catch (err) {
    noteAttempt(networkId, instanceId, { lastError: String(err) });
    throw err;
  } finally {
    await endPairing(key, tokenId);
  }
}

/**
 * The newcomer's half: `POST /api/sync/networks/:id/pair`, called by an instance with no credential here yet.
 * Answered only for an instance this instance was introduced to, and proven by calling back its introduced address.
 */
export async function answerPairing(networkId: string, b: { instanceId: string; token: string }): Promise<Answer> {
  const instanceId = b.instanceId;
  const cfg = getConfig();
  const net = cfg.networks.find(n => n.id === networkId);
  // One answer for a network that is missing and one that is not a club: neither tells a stranger what exists.
  if (!net || !isMeshNetwork(net)) return { status: 404, body: { error: 'No network with this id pairs here' } };
  if (net.members.some(m => m.instanceId === instanceId)) return { status: 409, body: { error: 'Already a member here' } };
  const intro = net.introductions?.find(i => i.instanceId === instanceId);
  if (!intro) return { status: 403, body: { error: 'No member of this network has introduced that instance here yet' } };
  if (intro.needsApproval) return WAITS_FOR_OPERATOR;
  const key = pairingKey(networkId, instanceId);
  if (openPairings.has(key)) return { status: 409, body: { error: 'A pairing with that instance is already in progress' } };
  if (!mayPairAt(cfg, instanceId, intro.url)) {
    if (intro.lastError !== OTHER_ADDRESS) noteAttempt(networkId, instanceId, { lastAttemptAt: nowIso(), lastError: OTHER_ADDRESS });
    return WAITS_FOR_OPERATOR;
  }
  const { url } = intro;
  openPairings.set(key, { url, known: isKnownPeer(cfg, instanceId) });
  let tokenId: string | undefined;
  try {
    const { record, plaintext } = await mintPairingToken(net, intro, url);
    tokenId = record.id;
    // As in `openPairing`.
    if (!mayPairAt(getConfig(), instanceId, url)) {
      noteAttempt(networkId, instanceId, { lastAttemptAt: nowIso(), lastError: OTHER_ADDRESS });
      return WAITS_FOR_OPERATOR;
    }
    const r = await peerSafeFetch(`${url}/api/sync/networks/${encodeURIComponent(networkId)}/pair/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${b.token}` },
      body: JSON.stringify({ instanceId: cfg.instanceId, token: plaintext }),
    });
    if (!r.ok) {
      const why = await errorText(r);
      noteAttempt(networkId, instanceId, { lastAttemptAt: nowIso(), lastError: `confirm refused: ${why}` });
      return { status: 502, body: { error: `The introduced address did not confirm the pairing: ${why}` } };
    }
    // Not stored: the token that went out is revoked below, because its holder is no member here.
    if (!await admitIntroduced(networkId, instanceId, b.token, record.id)) return { status: 409, body: { error: 'The pairing is no longer pending here' } };
    return { status: 200, body: { status: 'paired', instanceId: cfg.instanceId } };
  } catch (err) {
    noteAttempt(networkId, instanceId, { lastAttemptAt: nowIso(), lastError: String(err) });
    log.warn(`member-introductions: could not reach the introduced address for ${peerText(instanceId)}: ${peerText(err)}`);
    return { status: 502, body: { error: 'Could not reach the introduced address; the reason is in the server log.' } };
  } finally {
    await endPairing(key, tokenId);
  }
}

/**
 * The opener's confirmation: `POST /api/sync/networks/:id/pair/confirm`, called back by the newcomer with the token
 * this instance handed it. Only that exact token, minted for that pairing, is accepted.
 */
export async function confirmPairing(
  networkId: string,
  caller: { id?: string; peerInstanceId?: string } | undefined,
  b: { instanceId: string; token: string },
): Promise<Answer> {
  const net = getConfig().networks.find(n => n.id === networkId);
  const intro = net && isMeshNetwork(net) ? net.introductions?.find(i => i.instanceId === b.instanceId) : undefined;
  if (intro?.needsApproval || !intro?.pairingTokenId || caller?.id !== intro.pairingTokenId || caller.peerInstanceId !== b.instanceId) {
    return { status: 403, body: { error: 'This token opened no pairing with that instance' } };
  }
  const admitted = await admitIntroduced(networkId, b.instanceId, b.token, intro.pairingTokenId);
  return admitted
    ? { status: 200, body: { status: 'paired' } }
    : { status: 409, body: { error: 'The pairing is no longer pending here' } };
}

/** An introduction as a caller may see it: the token id this instance minted is its own bookkeeping. */
export function introductionView(intro: MemberIntroduction): Omit<MemberIntroduction, 'pairingTokenId'> {
  const { pairingTokenId: _p, ...rest } = intro;
  return rest;
}
