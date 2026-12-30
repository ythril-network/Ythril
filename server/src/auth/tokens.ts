import { randomBytes } from 'crypto';
import bcrypt from 'bcrypt';
import { v4 as uuidv4 } from 'uuid';
import { getConfig, saveConfig, mutateConfig, getSecrets, saveSecrets } from '../config/loader.js';
import { log, peerText } from '../util/log.js';
import { holdInBackground } from '../util/background-work.js';
import type { TokenRecord, Config } from '../config/types.js';
import type { Request } from 'express';
import { requestAddress } from '../audit/request-address.js';
import { migrateToken } from './rights-migration.js';
import { withInstanceAdminGrants } from './instance-admin-grants.js';
import { withoutOlderScope } from './older-scope-fields.js';
import { resolveLimitFor } from '../rate-limit/per-token.js';
import { joinRoundOf } from '../networks/round-state.js';
import { tokenIsLive } from './token-liveness.js';
import { viewOwnerOf, deleteViewsOf, noteViewOwnerLeft, liveOwnerKeys } from '../config/views.js';

const BCRYPT_ROUNDS = 12;
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const TOKEN_PREFIX = 'ythril_';
const PREFIX_LOOKUP_LENGTH = 8;

function toBase62(bytes: Buffer): string {
  let num = BigInt('0x' + bytes.toString('hex'));
  if (num === 0n) return '0';
  let out = '';
  while (num > 0n) {
    out = (BASE62[Number(num % BigInt(62))] ?? '0') + out;
    num = num / BigInt(62);
  }
  return out;
}

/** Generate a new PAT plaintext: `ythril_<base62(32 random bytes)>` */
export function generateToken(): string {
  return `${TOKEN_PREFIX}${toBase62(randomBytes(32))}`;
}

/**
 * Lookup prefix for a plaintext token: 8 chars taken from the RANDOM part,
 * i.e. AFTER the literal `ythril_`.
 *
 * The prefix is a pre-filter for the bcrypt scan, so it wants entropy. Slicing
 * from offset 0 captured `ythril_` + a single random char — about 1 char of
 * entropy, so ~1/62 of all tokens shared a bucket and a large deployment ran
 * many bcrypt compares per auth (and the value leaked nothing useful either
 * way). Slicing from offset 7 gives the intended 62^8.
 */
function tokenPrefix(plaintext: string): string {
  return plaintext.slice(TOKEN_PREFIX.length, TOKEN_PREFIX.length + PREFIX_LOOKUP_LENGTH);
}

/** The pre-fix format used before the entropy fix — still matched on lookup. */
function legacyTokenPrefix(plaintext: string): string {
  return plaintext.slice(0, PREFIX_LOOKUP_LENGTH);
}

/** Hash a plaintext token for storage */
export async function hashToken(token: string): Promise<string> {
  return bcrypt.hash(token, BCRYPT_ROUNDS);
}

/** Compare a plaintext token against a stored bcrypt hash */
export async function verifyToken(token: string, hash: string): Promise<boolean> {
  return bcrypt.compare(token, hash);
}

// ── Token verification cache ────────────────────────────────────────────────
// bcrypt.compare() is intentionally slow; cache successful verifications to
// avoid O(n×bcrypt) cost on every authenticated request.
// The hash that was compared is kept with the token, so an entry counts only while the token still has it.
const _tokenCache = new Map<string, { tokenId: string; hash: string; expiresAt: number }>();
const CACHE_TTL_MS = 5 * 60 * 1000;
/** Clear the entire token verification cache.
 *  Called on config reload so revoked tokens aren't honoured from cache. */
export function clearTokenCache(): void {
  _tokenCache.clear();
}

/**
 * The token of `among` that this secret opens, as the settings hold it now, or null.
 *
 * A comparison takes a moment, and the settings can be others afterwards. So they are read again behind it, and a token is opened only where
 * it has the hash that was compared. Anywhere else the secret is not remembered, and the token's lookup prefix stays as it is.
 */
async function openedBy(plaintext: string, among: TokenRecord[]): Promise<TokenRecord | null> {
  for (const { id, hash } of among) {
    if (!await verifyToken(plaintext, hash)) continue;
    const held = (): TokenRecord | undefined => getConfig().tokens.find(t => t.id === id && t.hash === hash && tokenIsLive(t));
    const compared = held();
    // Records may carry either prefix format (see tokenPrefix): one with the earlier format, or with none, gets the
    // current one on a successful verify. Storing it reads the settings file again, so the token is asked for once more.
    if (compared) healPrefix(compared, tokenPrefix(plaintext));
    const record = held();
    if (!record) continue;
    _tokenCache.set(plaintext, { tokenId: id, hash, expiresAt: Date.now() + CACHE_TTL_MS });
    return record;
  }
  return null;
}

/** Find the matching TokenRecord for a plaintext token (null if none) */
export async function findMatchingToken(
  plaintext: string,
): Promise<TokenRecord | null> {
  const config = getConfig();

  // Fast path: check in-memory cache
  const cached = _tokenCache.get(plaintext);
  if (cached && Date.now() < cached.expiresAt) {
    const record = config.tokens.find(t => t.id === cached.tokenId && t.hash === cached.hash);
    if (record) {
      if (!tokenIsLive(record)) {
        _tokenCache.delete(plaintext);
        return null;
      }
      return record;
    }
    // The token is gone or has another secret — evict cache entry
    _tokenCache.delete(plaintext);
  }

  // Prefix-filtered path: only bcrypt-compare records whose prefix matches.
  // Records may carry either prefix format (see tokenPrefix) — match both.
  const prefix = tokenPrefix(plaintext);
  const legacyPrefix = legacyTokenPrefix(plaintext);
  const candidates = config.tokens.filter(t => t.prefix === prefix || t.prefix === legacyPrefix);
  const found = await openedBy(plaintext, candidates);
  if (found) return found;

  // Fallback for LEGACY tokens created before the `prefix` field existed. They
  // cannot be prefix-prefiltered, but they can still be bcrypt-verified. Rather
  // than silently deleting such tokens on startup (which used to break every
  // client using them at once), we verify them here and BACKFILL the prefix on
  // first use so future lookups take the fast path. This list is empty in a
  // fully-migrated deployment, so there is no cost in the common case.
  return openedBy(plaintext, getConfig().tokens.filter(t => !t.prefix));
}

/**
 * Rewrite a record's prefix to the current format (best-effort persist).
 *
 * Re-resolves the record by id inside the write instead of saving the object it was handed. The
 * caller looked the record up out of `config.tokens`, then awaited a bcrypt verify — and a config
 * reload during that await replaces the tokens array wholesale, leaving the caller holding a detached
 * record. Mutating that object and saving would persist a config with no backfill in it: the token
 * keeps authenticating via the slow fallback scan forever, silently, and the migration never lands.
 * The in-memory object is still updated so the current request sees the healed value.
 * The prefix is that of one secret, so it is written only beside the hash of that secret.
 */
function healPrefix(record: TokenRecord, prefix: string): void {
  if (record.prefix === prefix) return;
  record.prefix = prefix;
  try {
    let isStored = false;
    mutateConfig(cfg => {
      const live = cfg.tokens.find(t => t.id === record.id && t.hash === record.hash);
      if (live) { live.prefix = prefix; isStored = true; }
    });
    if (isStored) log.info(`Migrated lookup prefix for token '${peerText(record.name)}' (${peerText(record.id)}) on first use.`);
  } catch { /* best-effort — will persist on the next config save */ }
}

/** Update lastUsed timestamp and lastUsedIp address for a token (best-effort, non-blocking).
 *  We update _config in memory only; the value persists to disk with the next
 *  saveConfig() call triggered by any config-mutating operation (network sync,
 *  space changes, etc.).  Not writing here avoids racing with concurrent reads
 *  of the config file (e.g. POST /api/admin/reload-config).
 *
 *  The address is read HERE, from the request, through `requestAddress` (`req.ip`), so no caller can hand in a raw
 *  `X-Forwarded-For` header: TRUST_PROXY decides whether a proxy's forwarded address is believed, as it does for the
 *  audit row and the limiter. Only the last address is kept, never a history (Q-125). */
export function touchToken(tokenId: string, req: Request): void {
  const config = getConfig();
  const idx = config.tokens.findIndex(t => t.id === tokenId);
  if (idx < 0) return;
  const record = config.tokens[idx]!;
  record.lastUsed = new Date().toISOString();
  record.lastUsedIp = requestAddress(req);
  // Intentionally NOT calling saveConfig() here — see comment above.
}

/** Create a new PAT and return the record + plaintext */
/**
 * The rights matrix a new token is stored with when its minter names none: what `createToken` stores, answered once.
 *
 * Exported because a guard must judge THIS matrix, not the absent one. `POST /api/tokens` capped and scope-checked only a
 * `rights` the body carried, and a body without one was stored with this default — a write floor on every area of every
 * space — so a space administrator minted an instance-wide write token by leaving the field out (Q-593).
 */
export function initialRightsOf(opts: { admin?: boolean; readOnly?: boolean; spaces?: string[]; schemaLibrary?: boolean }): TokenRecord['rights'] {
  return (
    migrateToken({
      admin: opts.admin ?? false,
      readOnly: opts.readOnly ?? false,
      spaces: opts.spaces,
      ...(opts.schemaLibrary ? { schemaLibrary: true } : {}),
    }) as unknown as TokenRecord['rights']
  );
}

export async function createToken(opts: {
  name: string;
  expiresAt?: string | null;
  spaces?: string[];
  admin?: boolean;
  /**
   * NOT stored on the record any more (D-8d) — kept as an INPUT that shapes the initial rights matrix.
   *
   * A caller minting without an explicit `rights` still says "read-only" and gets `read` in every area,
   * because `migrateToken` is what turns that into a matrix. Dropping the parameter as well would have made
   * that phrasing unsayable and forced every caller to hand-build a matrix to express the commonest grant.
   */
  readOnly?: boolean;
  peerInstanceId?: string;
  schemaLibrary?: boolean;
  /** `inherit` (default), `exempt`, or `required` — see `TokenRecord.mfa`. */
  mfa?: 'inherit' | 'exempt' | 'required';
  /**
   * An explicit rights matrix, already capped against the minter by the route.
   *
   * Threaded through rather than derived here: the caller has the minter's record and this function does
   * not, so deriving at this depth would mean re-reading auth state from a place that has no business
   * knowing about it. Absent means the load-time backfill will derive one from the legacy fields.
   */
  rights?: TokenRecord['rights'];
  /**
   * This token's own request quota per minute. Absent = inherit the instance value.
   *
   * Validated by the CALLER against `rateLimitRefusalResponse`, which owns the bounds and the instance ceiling.
   * Not re-checked here for the same reason `rights` is not re-capped here: the check needs the env and the
   * caller's context, and a second copy of a rule infra owns is how the two answers drift.
   */
  rateLimitPerMinute?: number;
}): Promise<{ record: TokenRecord; plaintext: string }> {
  const plaintext = generateToken();
  const hash = await hashToken(plaintext);
  const record: TokenRecord = {
    id: uuidv4(),
    name: opts.name,
    hash,
    prefix: tokenPrefix(plaintext),
    createdAt: new Date().toISOString(),
    lastUsed: null,
    expiresAt: opts.expiresAt ?? null,
    peerInstanceId: opts.peerInstanceId,
    ...(opts.schemaLibrary ? { schemaLibrary: true } : {}),
    // Stored only when it says something. `inherit` IS the absent state, so writing it would put a field on
    // every future token that means exactly what its absence already means.
    ...(opts.mfa && opts.mfa !== 'inherit' ? { mfa: opts.mfa } : {}),
    // Stored only when set, for the same reason: absence MEANS inherit-the-instance-value, so writing the
    // resolved number would freeze today's instance default onto the token and stop it following a change.
    ...(opts.rateLimitPerMinute !== undefined ? { rateLimitPerMinute: opts.rateLimitPerMinute } : {}),
    // ALWAYS stored. Owner ruling 2026-08-13: *"translate old tokens into matrix rights and overwrite on
    // update. only matrix from now on."*
    //
    // It used to be omitted so the load-time backfill would derive it — but that backfill runs once, at load,
    // over the tokens already in the config. A token minted afterwards had no matrix until the next restart,
    // and `enforceAreaRung` PASSES when `rights` is absent. Measured: a plain non-admin token deleted a fact
    // over REST with a 204 where a rights-bearing `write` token got a 403 for the same call. The hole was the
    // missing matrix, not the rung.
    rights: opts.rights ?? initialRightsOf(opts),
  };
  // An instance admin is stored with space admin on the floor (S-11): one statement, every minting path.
  record.rights = withInstanceAdminGrants(record.rights);
  const config = getConfig();
  config.tokens.push(record);
  saveConfig(config);
  return { record, plaintext };
}

/**
 * Mint a PAT for an MCP OAuth connector (S5). Unlike {@link createToken} this
 * bounds token growth in a single config write:
 *  - carries an `expiresAt` so abandoned connector tokens self-expire;
 *  - rotates — any prior token for the same `clientId` is revoked, so a
 *    connector that re-consents on every reconnect never accumulates tokens;
 *  - caps the total number of connector tokens, evicting the oldest beyond
 *    `maxTokens` as a belt-and-braces bound across all clients.
 */
export async function createOAuthToken(opts: {
  clientId: string;
  name: string;
  spaces?: string[];
  admin?: boolean;
  readOnly?: boolean;
  /**
   * The authorising token's own matrix, carried across verbatim.
   *
   * Prefer this to the three fields above, and not only for tidiness: routing a grant through the legacy
   * triple LOSES per-area detail. A PAT holding `alpha: { knowledge: write, files: read }` collapses to
   * `readOnly: false, spaces: ['alpha']`, which `migrateToken` re-expands to `write` in EVERY area of alpha.
   * The connector would end up able to write files the authorising token could only read.
   */
  rights?: TokenRecord['rights'];
  /** The id of the token whose holder approved this connector (`TokenRecord.approvedByTokenId`). */
  approvedByTokenId?: string;
  ttlMs: number | null; // null = never expires
  maxTokens: number;
}): Promise<{ record: TokenRecord; plaintext: string }> {
  const plaintext = generateToken();
  const hash = await hashToken(plaintext);
  const record: TokenRecord = {
    id: uuidv4(),
    name: opts.name,
    hash,
    prefix: tokenPrefix(plaintext),
    createdAt: new Date().toISOString(),
    lastUsed: null,
    expiresAt: opts.ttlMs === null ? null : new Date(Date.now() + opts.ttlMs).toISOString(),
    oauthClientId: opts.clientId,
    ...(opts.approvedByTokenId ? { approvedByTokenId: opts.approvedByTokenId } : {}),
    // ALWAYS stored, for the reason spelled out on `createToken` above — and this is the path that fix
    // MISSED. `createToken` was given an unconditional matrix because a token minted after boot had none
    // until the next restart; this second minting path kept storing nothing, so every OAuth connector token
    // was matrix-less. Harmless while a missing matrix meant "fall back to the flags", and NOT harmless once
    // `toolIsVisible` began failing closed: a fresh connector could not call a single mutating tool.
    rights: opts.rights ?? initialRightsOf(opts),
  };
  record.rights = withInstanceAdminGrants(record.rights);
  const config = getConfig();
  // Rotate: drop any prior token for this client. Its views stay: the new token is the same owner (same client id).
  removeTokensFromConfig(config, t => t.oauthClientId === opts.clientId, 'rotation');
  config.tokens.push(record);
  // Cap: keep only the newest `maxTokens` connector tokens overall. An eviction does NOT delete the evicted client's views: any
  // low-privilege caller can register clients and force evictions, so they fall to the 30-day grace sweep instead.
  const oauthTokens = config.tokens.filter(t => t.oauthClientId);
  if (oauthTokens.length > opts.maxTokens) {
    const byAge = [...oauthTokens].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const evict = new Set(byAge.slice(0, oauthTokens.length - opts.maxTokens).map(t => t.id));
    removeTokensFromConfig(config, t => evict.has(t.id), 'eviction');
  }
  saveConfig(config);
  return { record, plaintext };
}

/** List all token records, without their hashes and without the older scope fields a record may still hold (`older-scope-fields.ts`). */
export function listTokens(): (Omit<TokenRecord, 'hash'> & { rateLimitEffective: number })[] {
  return getConfig().tokens.map(({ hash: _h, ...rest }) => ({
    ...withoutOlderScope(rest),
    /*
     * The limit that ACTUALLY applies, derived here rather than at either door.
     *
     * `rateLimitPerMinute` absent means "inherit the instance value", and from a list that is indistinguishable
     * from "inherits 300" versus "inherits 50 because infra set a ceiling" — the absent-versus-not-checked
     * ambiguity this codebase keeps having to fix. So the resolved number rides along beside the stored one.
     *
     * In `listTokens` and not in the REST response shaper, because the MCP `list_tokens` tool calls this
     * function directly. Deriving it at one door would give the two doors different answers to the same
     * question, which is the door-parity defect (y-flows convention `convention-ythril-both-doors-same-parameters`).
     */
    rateLimitEffective: resolveLimitFor(rest),
  }));
}

/** Rename a token — updates only its human-readable label (`name`); the secret and scope are untouched. */
/**
 * Replace a token's rights matrix. Separate from `renameToken` because the two are different decisions with
 * different guards, and one function taking an optional second thing would let a caller change rights while
 * believing it renamed.
 */
export function setTokenRights(id: string, rights: TokenRecord['rights']): boolean {
  const config = getConfig();
  const idx = config.tokens.findIndex(t => t.id === id);
  if (idx < 0) return false;
  config.tokens[idx]!.rights = withInstanceAdminGrants(rights);
  saveConfig(config);
  return true;
}

export function renameToken(id: string, name: string): boolean {
  const config = getConfig();
  const idx = config.tokens.findIndex(t => t.id === id);
  if (idx < 0) return false;
  config.tokens[idx]!.name = name;
  saveConfig(config);
  return true;
}

/**
 * Set a token's relationship to the second factor: `inherit`, `exempt` or `required`.
 *
 * Separate from the two above for the same reason they are separate from each other, and here the stakes are
 * higher: this is the only one of the three that can weaken an instance-wide control. The route guards it —
 * granting `exempt` costs a live TOTP code on the request even from a token that is itself exempt — and that
 * guard must not be reachable around. A combined setter taking an optional `mfa` would let a caller change it
 * while believing it had renamed.
 *
 * `inherit` is stored as ABSENT rather than as the string. It is the default, every existing token has no
 * `mfa` field at all, and writing `'inherit'` explicitly would make a token that follows the instance switch
 * look different on disk depending on whether anyone had ever opened its editor.
 */
export function setTokenMfa(id: string, mfa: 'inherit' | 'exempt' | 'required'): boolean {
  const config = getConfig();
  const idx = config.tokens.findIndex(t => t.id === id);
  if (idx < 0) return false;
  if (mfa === 'inherit') delete config.tokens[idx]!.mfa;
  else config.tokens[idx]!.mfa = mfa;
  saveConfig(config);
  return true;
}

/**
 * Set (or clear) one token's request quota.
 *
 * `null` CLEARS it, and that is the only way back to inheriting the instance value — the same shape
 * `setTokenMfa` uses for `inherit`. Writing the resolved number instead would freeze today's instance default
 * onto the token and stop it following a later change, which is a quota nobody set and nobody can see they set.
 *
 * The value is validated by the CALLER against `rateLimitRefusalResponse`, which owns the bounds and the instance
 * ceiling. Re-checking here would be a second copy of a rule infra owns.
 */
export function setTokenRateLimit(id: string, perMinute: number | null): boolean {
  const config = getConfig();
  const idx = config.tokens.findIndex(t => t.id === id);
  if (idx < 0) return false;
  if (perMinute === null) delete config.tokens[idx]!.rateLimitPerMinute;
  else config.tokens[idx]!.rateLimitPerMinute = perMinute;
  saveConfig(config);
  return true;
}

/** Revoke a token by ID */
/**
 * Set or clear a token's expiry. `null` means it no longer expires.
 *
 * For the invite handshake: the peer token apply creates carries the handshake's expiry, and finalize clears it
 * once the membership is real — see `api/invite.ts`. The cache is evicted so an expiry takes effect at once.
 */
export function setTokenExpiry(id: string, expiresAt: string | null): boolean {
  const config = getConfig();
  const t = config.tokens.find(x => x.id === id);
  if (!t) return false;
  t.expiresAt = expiresAt;
  saveConfig(config);
  for (const [key, val] of _tokenCache) if (val.tokenId === id) _tokenCache.delete(key);
  return true;
}

/**
 * Make a peer's freshly handed-over token the one it holds here, and revoke every other token it was given (`Q-163`).
 *
 * A peer keeps ONE outbound token per instance and overwrites it on every handshake, so once it holds this one the
 * rest can never be presented again — yet they stayed valid. Every network join minted another, and the only
 * cleanup (`revokePeerCredentialsIfOrphaned`) waits until the peer shares no network with us, which never happens
 * while the two share any. Call it exactly when the peer is known to hold `tokenId`: the handshake has completed.
 * Lifting the expiry is part of it, because a pairing token that became live and an old one both staying valid is
 * the defect; no caller may lift a peer token's expiry by hand.
 */
export async function adoptPeerToken(tokenId: string): Promise<void> {
  const t = getConfig().tokens.find(x => x.id === tokenId);
  if (!t?.peerInstanceId) return;
  setTokenExpiry(tokenId, null);
  // Only tokens already made live. One still carrying an expiry belongs to a handshake in flight — two joins with the
  // same peer can overlap — and revoking it would hand the peer a dead token; it expires by itself if it never lands.
  const replaced = getConfig().tokens.filter(x => x.peerInstanceId === t.peerInstanceId && x.id !== tokenId && x.expiresAt === null);
  for (const old of replaced) {
    if (await revokeToken(old.id)) log.info(`Revoked peer PAT '${peerText(old.name)}' (${peerText(old.id)}) — replaced by a newer handshake`);
  }
  // A handshake with the same peer that expired unfinished left a token no one can present any more (Q-354).
  const expired = new Set(expiredHandshakeTokenIds(getConfig()));
  for (const old of getConfig().tokens.filter(x => x.peerInstanceId === t.peerInstanceId && x.id !== tokenId && expired.has(x.id))) {
    if (await revokeToken(old.id)) log.info(`Revoked peer PAT '${peerText(old.name)}' (${peerText(old.id)}) — its handshake expired unfinished`);
  }
}

/**
 * The peer tokens whose handshake expired unfinished: bound to a peer, carrying an expiry, and that expiry passed (at `now` or before).
 *
 * A handshake mints its token with an expiry and lifts it when it completes (`adoptPeerToken`); one that never completes leaves a token
 * that can no longer be used yet stayed listed for ever, because every clean-up read "has an expiry" as "a handshake in flight" without
 * asking whether it had passed (Q-354). A future expiry is a handshake still in flight and is left alone; a token with no expiry is live;
 * an expiry that does not parse is not judged. Pure; the boot sweep and `adoptPeerToken` revoke what it returns.
 */
export function expiredHandshakeTokenIds(config: Pick<Config, 'tokens'>, now: number = Date.now()): string[] {
  return config.tokens
    .filter(t => t.peerInstanceId && t.expiresAt !== null && t.expiresAt !== undefined && Date.parse(t.expiresAt) <= now)
    .map(t => t.id);
}

/** The boot sweep of {@link expiredHandshakeTokenIds}: revokes each and answers how many were revoked. */
export async function revokeExpiredHandshakeTokens(now: number = Date.now()): Promise<number> {
  let revoked = 0;
  for (const id of expiredHandshakeTokenIds(getConfig(), now)) if (await revokeToken(id)) revoked++;
  return revoked;
}

/**
 * The peer tokens a newer handshake with the same peer replaced, left from before `adoptPeerToken` existed.
 *
 * Only tokens the peer has provably stopped presenting: made before that peer's newest token and not used since it
 * was made. An older token used after the newest appeared is still the live one — the newest never took — and is
 * kept. Pure, so the choice is testable without a config; the boot sweep revokes what it returns.
 */
export function supersededPeerTokenIds(config: Pick<Config, 'tokens'>): string[] {
  const byPeer = new Map<string, TokenRecord[]>();
  for (const t of config.tokens) {
    if (!t.peerInstanceId || t.expiresAt !== null) continue;   // a handshake still in flight, see `adoptPeerToken`
    const list = byPeer.get(t.peerInstanceId);
    if (list) list.push(t); else byPeer.set(t.peerInstanceId, [t]);
  }
  const out: string[] = [];
  for (const list of byPeer.values()) {
    if (list.length < 2) continue;
    const newest = list.reduce((a, b) => (Date.parse(b.createdAt) > Date.parse(a.createdAt) ? b : a));
    const since = Date.parse(newest.createdAt);
    for (const t of list) {
      if (t === newest) continue;
      if (t.lastUsed && Date.parse(t.lastUsed) >= since) continue;
      out.push(t.id);
    }
  }
  return out;
}

/**
 * The peer instances holding an inbound token while sharing no network with us — nothing a live membership needs.
 *
 * A token an unfinished handshake created was never cleaned up: its session lived in memory and expired, and the
 * token outlived it with no expiry and no member record. Pure, so the choice is testable without a config; the boot
 * sweep hands each id to `revokePeerCredentialsIfOrphaned`, which re-checks membership before revoking anything.
 */
export function orphanedPeerInstanceIds(config: Pick<Config, 'tokens' | 'networks'>, now: number = Date.now()): string[] {
  return [...new Set(config.tokens.flatMap(t => (t.peerInstanceId && !peerNeedsItsCredential(config, t.peerInstanceId, now) ? [t.peerInstanceId] : [])))];
}

/**
 * Does a membership, or a join round that can still be voted on, need this peer's credential? A member of ANY network does, and so does
 * the joiner of an OPEN round (`joinRoundOf`): a voted-down joiner, or one whose round ran past its deadline unconcluded, does not — its
 * credential is for a round nobody can vote on. The boot sweep and the revoke ask it of the same config, so they cannot disagree.
 */
function peerNeedsItsCredential(config: Pick<Config, 'networks'>, instanceId: string, now: number): boolean {
  return config.networks.some(n => n.members.some(m => m.instanceId === instanceId) || joinRoundOf(n, instanceId, now) === 'open');
}

export async function revokeToken(id: string): Promise<boolean> {
  const config = getConfig();
  if (removeTokensFromConfig(config, t => t.id === id, 'revoke').length === 0) return false;
  saveConfig(config);
  return true;
}

/** Why tokens are leaving `config.tokens`: an explicit revoke, a connector's rotation (its owner stays), or a cap eviction. */
export type TokenRemoval = 'revoke' | 'rotation' | 'eviction';

/**
 * THE one place a token leaves `config.tokens`, inside the caller's single config write (the caller saves once).
 *
 * ## Why one function
 *
 * Tokens left in three writers (revoke, a connector's rotation, a connector cap's eviction), and each had to remember two things a
 * hand-written filter forgets: evict the verification cache (or a removed token authenticates for five more minutes), and say what
 * becomes of the personal views the token owned (Q-531). A revoke deletes the owner's views at once - unless another live token of the
 * SAME owner remains (a connector holds one owner key across tokens). A rotation keeps them (same client id). An eviction keeps them and
 * stamps when the owner's last token went, so the grace sweep counts from there: any low-privilege caller can register clients and
 * force evictions, so an eviction that deleted views would be a way to delete another connector's. `a-personal-view-has-one-home-in-the-source`
 * holds the writers of `config.tokens` to this function.
 *
 * @returns the records removed (none when nothing matched).
 */
export function removeTokensFromConfig(config: Config, shouldRemove: (t: TokenRecord) => boolean, why: TokenRemoval): TokenRecord[] {
  const removed: TokenRecord[] = [];
  config.tokens = config.tokens.filter(t => {
    if (shouldRemove(t)) { removed.push(t); return false; }
    return true;
  });
  if (removed.length === 0) return removed;
  // Evict any cached entry for a removed token so bcrypt compare is never skipped.
  const gone = new Set(removed.map(t => t.id));
  for (const [key, val] of _tokenCache) if (gone.has(val.tokenId)) _tokenCache.delete(key);
  const now = Date.now();
  const stillHeld = liveOwnerKeys(config.tokens, now);
  for (const owner of new Set(removed.map(t => viewOwnerOf(t)))) {
    if (!owner || stillHeld.has(owner)) continue;
    if (why === 'revoke') deleteViewsOf(config, owner, 'revoke');
    else if (why === 'eviction') noteViewOwnerLeft(config, owner, new Date(now).toISOString());
  }
  return removed;
}

/**
 * Revoke all credentials tied to a peer instance once it no longer shares any
 * network with us: the inbound PATs it presents (records with a matching
 * `peerInstanceId`) and our outbound token for calling it (`secrets.peerTokens`).
 *
 * A peer can legitimately be a member of several networks, so this is a no-op
 * while the instance still appears in any network's member list or is the joiner
 * of a join round that is still open (`joinRoundOf`). Call it after a member has been
 * removed (vote conclusion, direct removal, departure, or network deletion).
 *
 * Returns true if any credential was actually revoked.
 */
export async function revokePeerCredentialsIfOrphaned(instanceId: string): Promise<boolean> {
  if (!instanceId) return false;
  const config = getConfig();
  if (peerNeedsItsCredential(config, instanceId, Date.now())) return false;

  let revoked = false;
  const inbound = config.tokens.filter(t => t.peerInstanceId === instanceId);
  for (const t of inbound) {
    if (await revokeToken(t.id)) {
      revoked = true;
      log.info(`Revoked peer PAT '${peerText(t.name)}' (${peerText(t.id)}) — instance ${peerText(instanceId)} is no longer a member of any network`);
    }
  }
  const secrets = getSecrets();
  if (secrets.peerTokens[instanceId]) {
    delete secrets.peerTokens[instanceId];
    saveSecrets(secrets);
    revoked = true;
    log.info(`Dropped outbound peer token for departed instance ${peerText(instanceId)}`);
  }
  return revoked;
}

/**
 * {@link revokePeerCredentialsIfOrphaned} behind a caller that does not wait for it (a removal, an ejection, a rejected joiner): begun now, held as
 * background work of the instance so the shutdown waits for it before the store closes, and a failure is logged once, naming the instance.
 * Never rejects. `role` is the word the failure line gives the instance (`for rejected joiner <id>`).
 */
export function revokePeerCredentialsBehind(instanceId: string, role?: string): void {
  holdInBackground('peer-credential-revoke', null, revocationOf(instanceId, role));
}

/**
 * {@link revokePeerCredentialsBehind} a tick later, for a caller whose own save and notice must run first (a concluded round): held NOW, in the
 * caller's turn, by a promise that ends with the revocation, so a wait or the shutdown's drain made right after the call finds it (F17).
 */
export function revokePeerCredentialsAfterTick(instanceId: string, role?: string): void {
  holdInBackground('peer-credential-revoke', null, new Promise<void>((resolve) => {
    setImmediate(() => { resolve(revocationOf(instanceId, role)); });
  }));
}

/** The revocation as work that never rejects: a failure is logged once, naming the instance. */
function revocationOf(instanceId: string, role?: string): Promise<void> {
  return revokePeerCredentialsIfOrphaned(instanceId).then(() => undefined, err => { log.error(`peer credential revocation for ${role ? `${peerText(role)} ` : ''}${peerText(instanceId)}: ${peerText(err)}`); });
}

/** Rotate a token: generate a new plaintext/hash for an existing record.
 *  The old plaintext is immediately invalidated (cache miss on next request).
 *  Returns the new plaintext, or null if the token was not found.
 *
 *  Hashed first, because that takes a moment. The token is then looked up by its id in the settings as they are now, and written in the same
 *  step, so the new secret is stored on the token it was made for and on no other one.
 *  When the settings cannot be written, this throws and the token keeps the secret it has: nobody was told the new one.
 */
export async function regenerateToken(id: string): Promise<string | null> {
  const plaintext = generateToken();
  const hash = await hashToken(plaintext);
  const config = getConfig();
  const record = config.tokens.find(t => t.id === id);
  if (!record) return null;
  const { hash: heldHash, prefix: heldPrefix } = record;
  record.hash = hash;
  record.prefix = tokenPrefix(plaintext);
  try { saveConfig(config); } catch (err) { Object.assign(record, { hash: heldHash, prefix: heldPrefix }); throw err; }
  // Evict any cached entry for the old plaintext by scanning the cache
  for (const [key, val] of _tokenCache) {
    if (val.tokenId === id) _tokenCache.delete(key);
  }
  return plaintext;
}
