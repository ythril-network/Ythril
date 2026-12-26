/**
 * Invite handshake API — zero-copy token exchange via RSA.
 *
 * Problem solved: adding a peer to a network currently requires manually copying
 * a PAT token out-of-band. This is error-prone and leaks plaintext credentials.
 *
 * Solution: an ephemeral RSA-OAEP handshake where each side encrypts the token
 * it generates for the other party using that party's public key. No token ever
 * travels in plaintext; the only things shared out-of-band are URLs and ephemeral
 * RSA public keys (neither is secret).
 *
 * Flow
 * ────
 * 1. Inviting instance A  POST /api/invite/generate   (authenticated)
 *    → Returns { handshakeId, inviteUrl, rsaPublicKeyPem, expiresAt }
 *    A's user shares (inviteUrl + rsaPublicKeyPem) with B's user however they like
 *    (Signal, email, a readable QR code — nothing sensitive).
 *
 * 2. Joining instance B   POST /api/invite/apply       (unauthenticated; handshakeId is the credential)
 *    → Body: { handshakeId, networkId, instanceId, instanceLabel, instanceUrl, rsaPublicKeyPem }
 *    A validates handshakeId, creates a PAT for B, encrypts with B's public key.
 *    Returns { encryptedTokenForB, rsaPublicKeyPem: A's pub key, instanceId: A's instanceId }
 *
 * 3. Joining instance B   POST /api/invite/finalize    (unauthenticated; handshakeId is the credential)
 *    → Body: { handshakeId, encryptedTokenForA }
 *    A decrypts B's token using A's private key, stores in secrets.peerTokens.
 *    Handshake complete — both sides can now sync.
 *
 * Security properties
 * ───────────────────
 * - RSA-4096-OAEP-SHA256: token payload is ~44 bytes, well within RSA-OAEP limits.
 * - Private keys are held in-memory only for ≤ 1 hour (10 minutes for a key-redeemed session) and discarded after finalize.
 * - handshakeId is a random UUID; stored bcrypt-hashed to prevent timing attacks.
 * - Rate-limited to 5 req/min on apply/finalize (invite key validation attempts).
 * - A handshake session expires after 1 hour (redeemed: 10 minutes, and at once if the invite key is regenerated).
 * - The PAT A creates for B is a standard scoped token — it can be revoked at any time.
 *
 * Route prefix: /api/invite
 */

import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import bcrypt from 'bcrypt';
import crypto from 'node:crypto';
import { encodeInviteCode } from './invite-code.js';
import { z } from 'zod';
import { requireAuth, denyReadOnly } from '../auth/middleware.js';
import { networkInviteRefusal, visibleNetworks } from '../auth/network-rights.js';
import { isInstanceAdmin } from '../auth/instance-admin.js';
import { authRateLimit, globalRateLimit } from '../rate-limit/middleware.js';
import { getConfig, saveConfig, getSecrets, saveSecrets } from '../config/loader.js';
import { createToken, adoptPeerToken, revokeToken } from '../auth/tokens.js';
import { peerTokenSpaces } from '../auth/peer-token-scope.js';
import { isKnownPeer, proofOfPeer } from '../auth/peer-identity.js';
import { handshakeTokenName } from '../auth/handshake-token.js';
import { admitMember, carryHeldJoins, finishHandshake, handshakeIsOpen, HANDSHAKE_ENDED } from '../networks/admit-member.js';
import { announcedSpaces, isDirectionalNetwork, widenPeerTokensOf } from '../networks/network-spaces.js';
import { buildBraintreeAncestors } from '../util/braintree.js';
import { log, peerText, refusalOfParse } from '../util/log.js';
import { SSRF_SAFE_URL, safeMemberList } from './networks/_shared.js';
import { stampAdmission, isMeshNetwork } from '../networks/member-introductions.js';
import type { Config, NetworkConfig, NetworkMember } from '../config/types.js';
import { proposeRound } from '../networks/propose-round.js';
import { networkRole } from '../networks/network-role.js';
import { STALE_FAILURE_THRESHOLD } from '../sync/cycle-outcome.js';
import { openSession, findSession, updateSession, dropSession, carryProof, redeemedOpen, type HandshakeSession } from './invite-sessions.js';

export const inviteRouter = Router();

const BCRYPT_ROUNDS = 12;

// ── Handshake sessions ──────────────────────────────────────────────────────
// In memory only, in `./invite-sessions.ts`: one bcrypt compare per lookup, a short life for a session a
// published key opened, and no session that outlives the key it was redeemed with.

/** The network's CURRENT invite-key hash: a redeemed session opened under another one is no longer valid. */
const liveInviteKeyHash = (networkId: string): string | undefined =>
  getConfig().networks.find(n => n.id === networkId)?.inviteKeyHash;

// ── Schemas ──────────────────────────────────────────────────────────────────

export const GenerateBody = z.object({
  networkId: z.string().uuid(),
  /** When set, this invite is a braintree reparent — not a new join.
   *  The target must already be a member whose parent is offline. */
  reparentInstanceId: z.string().uuid().optional(),
  /** Optional: pin the invite to one instanceId. Only that instance may apply it,
   *  so a leaked/forwarded bundle cannot be redeemed by someone else. */
  expectedInstanceId: z.string().uuid().optional(),
});

export const ApplyBody = z.object({
  handshakeId: z.string().uuid(),
  networkId: z.string().uuid(),
  instanceId: z.string().uuid(),
  instanceLabel: z.string().min(1).max(200),
  /*
   * `SSRF_SAFE_URL` from the networks router, not a copy of it. This was `INVITE_SSRF_SAFE_URL` — a
   * byte-identical declaration of the same three-check chain, in the other half of the same handshake.
   * Identical copies are the ones that get missed: the next change to the rule fixes whichever name you
   * searched for, and the surface keeps two answers with nothing disagreeing.
   */
  instanceUrl: SSRF_SAFE_URL,
  rsaPublicKeyPem: z.string().min(100),
});

export const FinalizeBody = z.object({
  handshakeId: z.string().uuid(),
  /** B's PAT for A, RSA-OAEP encrypted with A's public key, base64-encoded */
  encryptedTokenForA: z.string().min(1),
});

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Encrypt a short string (token) with an RSA public key using OAEP-SHA256 */
function rsaEncrypt(plaintext: string, publicKeyPem: string): string {
  const buf = Buffer.from(plaintext, 'utf8');
  const encrypted = crypto.publicEncrypt(
    { key: publicKeyPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    buf,
  );
  return encrypted.toString('base64');
}

/** Decrypt with an RSA private key using OAEP-SHA256 */
function rsaDecrypt(cipherBase64: string, privateKeyPem: string): string {
  const buf = Buffer.from(cipherBase64, 'base64');
  const decrypted = crypto.privateDecrypt(
    { key: privateKeyPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    buf,
  );
  return decrypted.toString('utf8');
}

// ── POST /api/invite/generate ─────────────────────────────────────────────────
// Authenticated members generate an invite handshake session for a network.

// Restricted to admin tokens: generating an invite auto-creates a full-access
// peer PAT for the joining instance (scoped to the network's spaces). Allowing
// non-admin or read-only tokens to trigger this would be a privilege escalation.
// `denyReadOnly` because this was `requireAdmin`, which a read-only token never passed (`F-37`).
inviteRouter.post('/generate', globalRateLimit, requireAuth, denyReadOnly, async (req, res) => {
  const parsed = GenerateBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json(refusalOfParse(parsed.error)); return; }

  const { networkId, reparentInstanceId, expectedInstanceId } = parsed.data;
  const cfg = getConfig();
  const caller = req.authToken as Parameters<typeof networkInviteRefusal>[0];
  const net = cfg.networks.find(n => n.id === networkId);
  // A network this token may not see is a 404, never a 403: a refusal would confirm it exists.
  if (!net || !visibleNetworks(caller, [net]).length) { res.status(404).json({ error: 'Network not found' }); return; }
  const refusal = networkInviteRefusal(caller, net);
  if (refusal) { res.status(403).json({ error: refusal }); return; }
  // Re-parenting moves an existing member within a braintree — topology, which stays instance-admin.
  if (reparentInstanceId && !isInstanceAdmin(caller)) {
    res.status(403).json({ error: 'A reparent invite changes the network topology, which needs instance admin.' }); return;
  }

  if (reparentInstanceId) {
    if (net.type !== 'braintree') {
      res.status(400).json({ error: 'reparentInstanceId is only valid for braintree networks' });
      return;
    }
    const target = net.members.find(m => m.instanceId === reparentInstanceId);
    if (!target) {
      res.status(404).json({ error: 'reparentInstanceId is not a member of this network' });
      return;
    }
    if ((target.consecutiveFailures ?? 0) < STALE_FAILURE_THRESHOLD) {
      // Warn but don't block — admin may want to reparent proactively
      log.warn(`Reparent invite generated for '${peerText(target.label)}' whose parent does not yet appear offline (${target.consecutiveFailures ?? 0} consecutive failures)`);
    }
  }

  const opened = await openHandshakeSession(networkId, { reparentInstanceId, expectedInstanceId }, req);
  if (!opened) { res.status(404).json({ error: 'Network not found' }); return; }
  res.status(201).json(opened);
});

/**
 * Open one handshake session for `networkId` and answer with its bundle, or `null` when the network is gone.
 *
 * The one place a session is opened: `POST /api/invite/generate` (an admin producing an invite) and
 * `POST /api/invite/redeem` (a stranger presenting a pub/sub's published key, F-41) differ only in who may ask,
 * so the key pair, the hashed handshake id, the TTL and the bundle cannot drift between them.
 */
async function openHandshakeSession(
  networkId: string,
  opts: { reparentInstanceId?: string; expectedInstanceId?: string; redeemed?: { under: string; by: string } },
  req: { protocol: string; get(name: string): string | undefined },
): Promise<Record<string, unknown> | null> {
  const { reparentInstanceId, expectedInstanceId } = opts;
  // Generate ephemeral RSA-4096 key pair (OAEP safe for ~470-byte payloads; our PATs are ~44 bytes)
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 4096,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const handshakeId = uuidv4();
  const { sessionKey, expiresAt } = await openSession(handshakeId, {
    networkId,
    privateKeyPem: privateKey as string,
    publicKeyPem: publicKey as string,
    reparentInstanceId,
    expectedInstanceId,
    ...(opts.redeemed ? { redeemed: opts.redeemed } : {}),
  });

  log.info(`Invite handshake ${opts.redeemed ? 'redeemed by key' : 'generated'} for network ${peerText(networkId)} (session ${peerText(sessionKey)})${
    reparentInstanceId ? ` [reparent target: ${peerText(reparentInstanceId)}]` : ''
  }`);

  // Re-read config AFTER the awaits above rather than reusing the snapshot taken at the top of the
  // handler. `bcrypt.hash` is deliberately slow (BCRYPT_ROUNDS) and RSA-4096 generation is not fast
  // either, so that snapshot can be hundreds of milliseconds old by the time the response is built.
  // An admin correcting `publicUrl`, or a space being added to the network, inside that window would
  // otherwise be silently ignored — and the invite would hand the joining instance a URL and a space
  // list that were already wrong when it was printed.
  const fresh = getConfig();
  const freshNet = fresh.networks.find(n => n.id === networkId);
  if (!freshNet) {
    // The network was deleted while this handshake was being prepared. The session is now useless —
    // drop it rather than leaving a live invite pointing at nothing.
    dropSession(sessionKey);
    return null;
  }

  // Use the operator-configured publicUrl when available to prevent Host header
  // injection (a crafted Host header could point the inviteUrl at an attacker's server).
  const baseUrl = (fresh.publicUrl ?? `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const bundle = {
    handshakeId,
    networkId,
    inviteUrl: `${baseUrl}/api/invite/apply`,
    rsaPublicKeyPem: publicKey as string,
    expiresAt: new Date(expiresAt).toISOString(),
    // What this instance calls each space (the names a joiner is shown), and — index-aligned — what the network
    // calls it (Q-133). After a rename the two differ, and only the second is what every later exchange uses.
    spaces: freshNet.spaces,
    networkSpaces: announcedSpaces(freshNet),
  };
  /*
   * `inviteCode` is the SAME bundle as one opaque line, and it is what an operator is meant to send.
   *
   * Beside the fields rather than instead of them: an integrator may already read them, and operators have
   * blobs in flight. The old shape goes when it is deprecated on its own terms, not as a side effect.
   */
  return { ...bundle, inviteCode: encodeInviteCode(bundle) };
}

// ── POST /api/invite/redeem ────────────────────────────────────────────────────
// F-41: a stranger holding a pub/sub's published invite key opens a handshake itself. Not authenticated — the key
// is the credential, and a pub/sub admits without a vote, so the key IS the publisher's standing permission
// (`docs/network-types.md`: "embedded in documentation pages, QR codes, or shared openly").
//
// Bounded because it is anonymous and every call costs a bcrypt compare per pub/sub network and an RSA-4096 key
// pair: `authRateLimit` per caller, at most MAX_REDEEMED_OPEN live redeemed sessions per network and
// MAX_REDEEMED_PER_CALLER per caller address, each living ten minutes (`invite-sessions.ts`). Only a network this instance PUBLISHES answers; a club, closed or
// braintree key never matches here, whatever it is.
const MAX_REDEEMED_OPEN = 25;
const MAX_REDEEMED_PER_CALLER = 3;
export const RedeemBody = z.object({ inviteKey: z.string().min(20).max(200) }).strict();

inviteRouter.post('/redeem', authRateLimit, async (req, res) => {
  const parsed = RedeemBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json(refusalOfParse(parsed.error)); return; }
  const cfg = getConfig();
  let net: (typeof cfg.networks)[number] | undefined;
  for (const n of cfg.networks) {
    if (n.type !== 'pubsub' || !n.inviteKeyHash || networkRole(n).role !== 'publisher') continue;
    if (await bcrypt.compare(parsed.data.inviteKey, n.inviteKeyHash)) { net = n; break; }
  }
  // One answer for every miss: an unknown key must not tell a caller which networks exist.
  if (!net) { res.status(403).json({ error: 'This invite key does not open a pub/sub network on this instance.' }); return; }
  const by = req.ip ?? 'unknown';
  const open = redeemedOpen(net.id, by);
  if (open.network >= MAX_REDEEMED_OPEN || open.caller >= MAX_REDEEMED_PER_CALLER) {
    res.status(429).json({ error: 'Too many joins by key are open for this network; try again in a few minutes.' }); return;
  }
  const opened = await openHandshakeSession(net.id, { redeemed: { under: net.inviteKeyHash!, by } }, req);
  if (!opened) { res.status(404).json({ error: 'Network not found' }); return; }
  res.status(201).json(opened);
});

// ── POST /api/invite/apply ─────────────────────────────────────────────────────
// Called by the joining instance. Not authenticated — handshakeId is the credential.

const ALREADY_APPLIED = 'Handshake already applied — each invite link is single-use';

inviteRouter.post('/apply', authRateLimit, async (req, res) => {
  const parsed = ApplyBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json(refusalOfParse(parsed.error)); return; }

  const { handshakeId, networkId, instanceId, instanceLabel, instanceUrl, rsaPublicKeyPem } = parsed.data;

  const found = await findSession(handshakeId, liveInviteKeyHash);
  if (!found) { res.status(401).json({ error: 'Invalid or expired handshake ID' }); return; }
  const [sessionKey, session] = found;

  // Prevent replay: each handshake session can only be applied once
  if (session.peerPublicKeyPem) { res.status(409).json({ error: ALREADY_APPLIED }); return; }

  if (session.networkId !== networkId) {
    res.status(400).json({ error: 'Network ID does not match invite' });
    return;
  }

  const cfg = getConfig();
  const net = cfg.networks.find(n => n.id === networkId);
  if (!net) { res.status(404).json({ error: 'Network not found' }); return; }

  // ── Reparent sessions are bound to their target ──────────────────────────
  // A reparent invite exists to move ONE specific member (the grandchild whose
  // parent went offline) under this instance. finalize() rewrites that member's
  // record — including its tokenHash. Without this check the applier's identity
  // was never compared to the session's target, so ANY holder of a reparent
  // bundle could apply as an unrelated instanceId and have finalize hand them
  // the victim's member record: its inbound tokenHash replaced by the
  // attacker's, i.e. a member takeover.
  if (session.reparentInstanceId) {
    if (instanceId !== session.reparentInstanceId) {
      res.status(403).json({ error: 'This invite is a reparent for a different instance' });
      return;
    }
    if (!net.members.some(m => m.instanceId === instanceId)) {
      res.status(409).json({ error: 'Reparent target is not a member of this network' });
      return;
    }
  } else if (net.members.some(m => m.instanceId === instanceId)) {
    res.status(409).json({ error: 'Instance is already a member of this network' });
    return;
  }

  // Optional pinning: when the inviter named the instance this bundle is for,
  // only that instance may use it. An invite bundle is a bearer credential, so
  // without pinning anyone who obtains it (forwarded link, shoulder-surfed QR)
  // can join in place of the intended peer.
  if (session.expectedInstanceId && instanceId !== session.expectedInstanceId) {
    res.status(403).json({ error: 'This invite is pinned to a different instanceId' });
    return;
  }

  // S-6: an id that is already a peer here must prove it IS that peer, before anything is minted. The token below
  // reaches every network this instance shares with the claimed id, so an unproven claim would hand a bundle holder
  // the real peer's networks. A reparent is exempt: its session is already bound to one member, and the grandchild
  // holds no token of ours to present.
  const provenBy = session.reparentInstanceId ? null : await proofOfPeer(instanceId, req.get('authorization'));
  const peerWasKnown = isKnownPeer(getConfig(), instanceId);
  if (peerWasKnown && !session.reparentInstanceId && !provenBy) {
    log.warn(`Invite apply refused: '${peerText(instanceLabel)}' claimed the id of an existing peer (${peerText(instanceId)}) without proof, for network ${peerText(networkId)}`);
    res.status(403).json({ error: 'This instance id is already a peer here: apply with the token this instance issued to it, to prove it is that peer' });
    return;
  }

  // Validate the peer's RSA public key is parseable and exactly 4096-bit
  let peerKey: crypto.KeyObject;
  try {
    peerKey = crypto.createPublicKey(rsaPublicKeyPem);
  } catch {
    res.status(400).json({ error: 'Invalid rsaPublicKeyPem' });
    return;
  }
  if (peerKey.asymmetricKeyType !== 'rsa' || (peerKey.asymmetricKeyDetails as { modulusLength?: number })?.modulusLength !== 4096) {
    res.status(400).json({ error: 'RSA public key must be exactly 4096-bit' });
    return;
  }

  // Create a PAT that B will use to authenticate inbound requests to A
  const { record, plaintext: tokenForB } = await createToken({
    name: handshakeTokenName(instanceLabel, 'invite'),
    // Expires WITH the handshake: until finalize registers the member, this token belongs to nothing. It used to be
    // `null` — so a joiner that applied and never finalized left a token to the network's spaces that never expired,
    // was listed under no member, and outlived the in-memory session (and any restart) that knew it existed.
    expiresAt: new Date(session.expiresAt).toISOString(),
    // Every network the pair shares, not this one alone: the joiner keeps one token for us and this one replaces it.
    spaces: peerTokenSpaces(instanceId, net.spaces),
    peerInstanceId: instanceId, // link this PAT to the peer that will present it
    unfinished: {},
  });
  // Both asked again: making the token takes a moment. Another request may have applied this handshake in it, or the id may have become a peer's.
  if (session.peerPublicKeyPem) {
    await revokeToken(record.id);
    res.status(409).json({ error: ALREADY_APPLIED });
    return;
  }
  if (!peerWasKnown && isKnownPeer(getConfig(), instanceId)) {
    dropSession(sessionKey);
    await revokeToken(record.id);
    res.status(409).json({ error: HANDSHAKE_ENDED });
    return;
  }

  // Encrypt the token with B's public key — only B can decrypt it
  const encryptedTokenForB = rsaEncrypt(tokenForB, rsaPublicKeyPem);

  // Store B's public key and pending member data so finalize can complete the registration
  session.peerPublicKeyPem = rsaPublicKeyPem;
  session.tokenForPeerId = record.id;
  session.pendingMember = { instanceId, instanceLabel, instanceUrl };
  session.peerWasKnown = peerWasKnown;
  session.provenBy = provenBy ?? undefined;
  updateSession(sessionKey, session);

  log.info(`Invite apply from ${peerText(instanceLabel)} (${peerText(instanceId)}) for network ${peerText(networkId)}`);

  res.json({
    encryptedTokenForB,
    rsaPublicKeyPem: session.publicKeyPem,
    instanceId: cfg.instanceId,
    instanceLabel: cfg.instanceLabel,
    networkId,
    networkLabel: net.label,
    networkType: net.type,
    // As in the bundle: this instance's names, and the network's ids beside them (Q-133). `spaces` keeps its meaning
    // for an older joiner, which reads nothing else.
    spaces: net.spaces,
    networkSpaces: announcedSpaces(net),
    // This instance's schedule, an offer the joiner adopts when it states none (Q-137). Absent when it syncs manually.
    // In the answer and not the bundle: the bundle is passed whole to a join, where it would read as the caller's own.
    ...(net.syncSchedule ? { syncSchedule: net.syncSchedule } : {}),
  });
});

// ── POST /api/invite/finalize ─────────────────────────────────────────────────
// Called by the joining instance after it has decrypted its token and generated one for A.

const PROOF_REVOKED = 'This handshake has ended, because the token that this instance proved itself with was revoked meanwhile. Ask for a new invite and join again.';

/** The network a handshake finishes in, with the member it moves for a reparent, or why it cannot be finished. Read from the config as it is now. */
function networkToFinishIn(
  cfg: Config, session: HandshakeSession, instanceId: string,
): { net: NetworkConfig; reparentTarget?: NetworkMember } | { refusal: { status: number; error: string } } {
  const refuse = (status: number, error: string) => ({ refusal: { status, error } });
  const net = cfg.networks.find(n => n.id === session.networkId);
  // Not recreated from what was read before: a join must never resurrect a network an admin just removed.
  if (!net) return refuse(409, 'Network was removed while the handshake was in flight');
  const reparentTarget = net.members.find(m => m.instanceId === instanceId);
  if (session.reparentInstanceId) {
    // /apply already bound the applier to the session's target; asked again, so the record rewritten is always the one the applier authenticated as.
    if (instanceId !== session.reparentInstanceId) return refuse(403, 'Reparent session does not match the applying instance');
    if (!reparentTarget) return refuse(400, 'Reparent target member not found — was it removed?');
  } else if (reparentTarget) {
    return refuse(409, 'Instance is already a member of this network');
  }
  // The token goes when the instance joined in another way (`admit-member.ts`). A membership that came with a new config ended no token, so it is asked too.
  const ended = !handshakeIsOpen(cfg, session.tokenForPeerId ?? '') || (!session.peerWasKnown && isKnownPeer(cfg, instanceId));
  if (ended) return refuse(409, HANDSHAKE_ENDED);
  // Whoever shows a token proves an instance only for as long as that token is valid.
  if (session.provenBy && !handshakeIsOpen(cfg, session.provenBy)) return refuse(409, PROOF_REVOKED);
  return session.reparentInstanceId ? { net, reparentTarget } : { net };
}

inviteRouter.post('/finalize', authRateLimit, async (req, res) => {
  const parsed = FinalizeBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json(refusalOfParse(parsed.error)); return; }

  const { handshakeId, encryptedTokenForA } = parsed.data;

  const found = await findSession(handshakeId, liveInviteKeyHash);
  if (!found) { res.status(401).json({ error: 'Invalid or expired handshake ID' }); return; }
  const [sessionKey, session] = found;

  if (!session.pendingMember || !session.peerPublicKeyPem || !session.tokenForPeerId) {
    res.status(400).json({ error: 'Handshake not in apply state — call /apply first' });
    return;
  }

  // Decrypt B's token using A's private key
  let peerToken: string;
  try {
    peerToken = rsaDecrypt(encryptedTokenForA, session.privateKeyPem);
  } catch {
    res.status(400).json({ error: 'Failed to decrypt encryptedTokenForA — wrong key or corrupt payload' });
    return;
  }

  if (!peerToken.startsWith('ythril_')) {
    res.status(400).json({ error: 'Decrypted token has unexpected format' });
    return;
  }

  const { instanceId, instanceLabel, instanceUrl } = session.pendingMember;

  // Fail fast on a network that does not exist, before doing expensive work. This read is only a
  // guard — the object it returns must NOT be carried across the await below (see the re-read after).
  if (!getConfig().networks.some(n => n.id === session.networkId)) {
    dropSession(sessionKey);
    await revokeToken(session.tokenForPeerId);
    res.status(404).json({ error: 'Network not found' });
    return;
  }

  // Hash B's token for inbound validation (stored in member record)
  const tokenHash = await bcrypt.hash(peerToken, BCRYPT_ROUNDS);

  // ── Re-read AFTER the last await, immediately before mutating ────────────────────────────────
  //
  // `getConfig()` returns the live object, and the config watcher replaces its nested contents on
  // reload. A reference taken before an await is therefore orphaned if a reload lands during it —
  // the mutations below would apply to a detached object and `saveConfig(cfg)` at the end would
  // persist the PRE-reload snapshot, silently reverting whatever else changed and losing this join.
  //
  // The window here is not theoretical: `bcrypt.hash` is *deliberately* slow (that is its whole
  // purpose), which makes this one of the widest reload windows in the codebase. The failure is
  // silent in the worst way — the caller gets 200 and the membership change simply is not there.
  // Same shape as the silent rename (#353) and the config clobber (#346).
  //
  // Mirrors what `api/networks/join.ts` already does (`freshCfg`); a second spelling of the same
  // idea would be its own kind of bug.
  const cfg = getConfig();
  // The session ends here, finished or refused. The private key is no longer needed, and a second request for the same handshake finds it gone.
  if (!dropSession(sessionKey)) { res.status(401).json({ error: 'Invalid or expired handshake ID' }); return; }
  const place = networkToFinishIn(cfg, session, instanceId);
  if ('refusal' in place) {
    // Refused before anything is stored, and the token of the handshake ends with it.
    await revokeToken(session.tokenForPeerId);
    res.status(place.refusal.status).json({ error: place.refusal.error });
    return;
  }
  const { net, reparentTarget: target } = place;
  if (session.provenBy) {
    carryHeldJoins(cfg, session.provenBy, session.tokenForPeerId);
    carryProof(session.provenBy, session.tokenForPeerId);
    // A member that showed who it is has nothing left to prove, and the round below can pass as it is opened. An instance that is no member yet
    // stays unfinished.
    finishHandshake(cfg, session.tokenForPeerId);
  }

  // Store A's outbound token for B (the one B generated for A to use)
  const secrets = getSecrets();
  secrets.peerTokens[instanceId] = peerToken;
  saveSecrets(secrets);

  let responseStatus: 'joined' | 'reparented' | 'vote_pending';
  let pendingRoundId: string | undefined;

  if (target) {
    // ── Reparent path ───────────────────────────────────────────────────────
    // Update the existing member record instead of creating a new one.
    // Remove from old parent's children array
    if (target.parentInstanceId) {
      const oldParent = net.members.find(m => m.instanceId === target.parentInstanceId);
      if (oldParent?.children) {
        oldParent.children = oldParent.children.filter(c => c !== instanceId);
      }
    }

    // Save old parent before overwriting, set new parent to this instance
    target.originalParentInstanceId = target.parentInstanceId;
    target.parentInstanceId = cfg.instanceId;
    target.tokenHash = tokenHash;
    target.consecutiveFailures = 0;
    target.lastSeqReceived ??= {};

    // Add to this instance's children array
    const selfInNet = net.members.find(m => m.instanceId === cfg.instanceId);
    if (selfInNet?.children && !selfInNet.children.includes(instanceId)) {
      selfInNet.children.push(instanceId);
    }

    log.info(`Reparent handshake complete: '${peerText(instanceLabel)}' (${peerText(instanceId)}) temporarily re-parented to this instance in network ${peerText(session.networkId)}`);
    responseStatus = 'reparented';
  } else {
    // ── Normal join path ────────────────────────────────────────────────────
    const newMember: NetworkMember = {
      instanceId,
      label: instanceLabel,
      url: instanceUrl,
      tokenHash,
      direction: isDirectionalNetwork(net) ? 'push' : 'both',
      lastSyncAt: undefined,
      lastSyncAtBy6: undefined,   // a new member has neither stamp: `stampLastSync` writes both
      lastSeqReceived: {},
      children: net.type === 'braintree' ? [] : undefined,
      // The handshake was initiated by THIS instance's invite — the joiner
      // becomes a child of this node in a braintree.
      parentInstanceId: net.type === 'braintree' ? cfg.instanceId : undefined,
    };

    if (net.type === 'club' || net.type === 'pubsub') {
      // Direct join — documented behavior for these types.
      stampAdmission(net, newMember);
      admitMember(cfg, net, newMember, session.tokenForPeerId);
      log.info(`Invite handshake complete: ${peerText(instanceLabel)} (${peerText(instanceId)}) joined network ${peerText(session.networkId)}`);
      responseStatus = 'joined';
    } else {
      // ── Vote-governed types (closed / democratic / braintree) — S9 ────────
      // Hold the member in a join round instead of admitting directly. This
      // instance's own yes vote is implicit (its admin generated the invite);
      // braintree additionally requires every ancestor from this node up to
      // the root to vote yes, closed requires all members, democratic a
      // majority. `concludeRoundIfReady` recomputes the braintree ancestor set
      // from local topology, so the requirement cannot be shrunk from the wire.
      // Opened, signed and settled through the one open path; a sole-voter case (braintree root, no other member) passes and
      // admits through the settle (`applyPassedJoin`).
      const { round, decided } = proposeRound(net, cfg, {
        type: 'join',
        subjectInstanceId: instanceId,
        subjectLabel: instanceLabel,
        subjectUrl: instanceUrl,
        pendingMember: newMember,
        joinerTokenId: session.tokenForPeerId,
        ...(net.type === 'braintree'
          ? { requiredVoters: buildBraintreeAncestors(net, cfg.instanceId, cfg.instanceId) }
          : {}),
      });
      if (decided === 'passed') {
        log.info(`Invite handshake complete: ${peerText(instanceLabel)} (${peerText(instanceId)}) joined network ${peerText(session.networkId)}`);
        responseStatus = 'joined';
      } else {
        log.info(`Invite handshake held: join round ${peerText(round.roundId)} opened for ${peerText(instanceLabel)} (${peerText(instanceId)}) in network ${peerText(session.networkId)}`);
        responseStatus = 'vote_pending';
        pendingRoundId = round.roundId;
      }
    }
  }

  // Q-53: every token this instance keeps for the joiner reaches this network too — including one minted by another
  // handshake with the same peer whose apply landed before this finalize, and which may be the one the joiner keeps.
  widenPeerTokensOf(cfg, [instanceId], net.spaces);
  finishHandshake(cfg, session.tokenForPeerId);
  saveConfig(cfg);
  // The membership is real now, so the handshake's token lives with it rather than with the handshake — and it
  // replaces every token an earlier handshake gave the same peer, which it can no longer present (Q-163).
  await adoptPeerToken(session.tokenForPeerId);

  res.json({
    status: responseStatus,
    instanceId,
    networkId: session.networkId,
    temporary: session.reparentInstanceId != null,
    ...(pendingRoundId ? { roundId: pendingRoundId } : {}),
    // Q-135: a club joiner pairs with every member, so it is handed the roster at once rather than a cycle later.
    ...(isMeshNetwork(net) && responseStatus === 'joined' ? { members: safeMemberList(net, instanceId) } : {}),
  });
});

// ── GET /api/invite/status/:handshakeId ───────────────────────────────────────
// Allows the joining side to poll whether the handshake was completed.

inviteRouter.get('/status/:handshakeId', authRateLimit, async (req, res) => {
  const handshakeId = req.params['handshakeId'] as string;
  if (!handshakeId || handshakeId.length < 10) {
    res.status(400).json({ error: 'Invalid handshakeId' });
    return;
  }

  const found = await findSession(handshakeId, liveInviteKeyHash);
  if (!found) {
    // Could be expired, completed (deleted), or never existed — all map to 404
    res.status(404).json({ status: 'not_found' });
    return;
  }
  const [, session] = found;

  res.json({
    status: session.pendingMember ? 'applied' : 'pending',
    expiresAt: new Date(session.expiresAt).toISOString(),
  });
});
