import { Router } from 'express';
import type { Request, Response } from 'express';
import { isDeepStrictEqual } from 'node:util';
import { refusalOfParse, peerText } from '../util/log.js';
import type { TokenRecord } from '../config/types.js';
import { requireAuth, requireAdminOrSpaceAdmin, requireAdminOrSpaceAdminMfa, isInstanceAdmin } from '../auth/middleware.js';
import { authRateLimit, globalRateLimit, callerKeyOf } from '../rate-limit/middleware.js';
import { rateLimitRefusalResponse } from '../rate-limit/per-token.js';
import { createToken, initialRightsOf, listTokens, revokeToken, regenerateToken, renameToken, setTokenRights, setTokenMfa, setTokenRateLimit, setTokenExpiry } from '../auth/tokens.js';
import { isMfaEnabled } from '../auth/totp.js';
import { mfaCodeHolds } from './mfa-code-door.js';
import { peerBoundTo, specialPurposeApproverRefusal, libraryTokenRightsRefusal } from '../auth/peer-bound.js';
import { leavesNoAdministrator } from '../auth/instance-admin.js';
import { withLastUseAddressFor } from '../auth/last-use-address-view.js';
import { uncarriedSpaceIdsNamedBy } from '../config/carried-space-ids.js';
import { getConfig } from '../config/loader.js';
import { z } from 'zod';
import { SPACE_AREAS, RUNGS, RUNG_IMPLICATIONS, DERIVED_RUNGS } from '../config/rights-shape.js';
import { ROUTE_RIGHTS, NOT_AREA_SCOPED } from '../auth/space-rights.js';
import { refusalsToManageToken, editorScopeFor, tokenAuthorityFor } from '../auth/editor-scope.js';
import { capRights, describeExcess } from '../auth/mint-cap.js';
import { reportServerFailure } from '../util/report-failure.js';
import { refuseSelfFloorRaise } from '../auth/floor-guard.js';
import { migrateToken } from '../auth/rights-migration.js';
import { withInstanceAdminGrants } from '../auth/instance-admin-grants.js';
/**
 * What a request with NO authenticated token holds. Every field at its narrowest.
 *
 * Declared once rather than written `{}` twice, because `{}` is what the two call sites used to pass to
 * `migrateToken` — and an empty legacy record is the WIDEST thing that function can be handed.
 */
const NO_RIGHTS = { instanceAdmin: false, createSpaces: false, floor: null, perSpace: {} } as const;
import { OLDER_SCOPE_FIELDS, withoutOlderScope, type OlderScopeField } from '../auth/older-scope-fields.js';
import type { TokenRights } from '../config/rights-shape.js';

export const tokensRouter = Router();

// GET /api/auth/me — returns the current token's metadata (used by the Angular SPA to verify a PAT)
tokensRouter.get('/me', globalRateLimit, requireAuth, (req, res) => {
  res.json(req.authToken && withoutOlderScope(req.authToken));
});

/**
 * GET /api/tokens/rights-catalog — what each area and rung actually GRANTS.
 *
 * The rights grid is four areas × four rungs of bare words, and nothing told an operator what any cell does.
 * The answer already exists and is authoritative: `ROUTE_RIGHTS` is the table the server ENFORCES against, so
 * it is the only description of a right that cannot be wrong. A list typed into the client would be a second
 * copy of a security control, and the copy that drifts is the one people read.
 *
 * **Authenticated, not admin.** It is capability documentation — every route in it is published in the
 * integration guide — and the caller who most needs it is the non-admin trying to understand the rights they
 * hold. Gating it to admins would withhold the explanation from exactly that person.
 *
 * The table is sent FLAT and the cumulative view is computed by the caller, because rungs contain the ones
 * below: `write` grants every `read` route as well. Sending pre-expanded lists would ship the same route many
 * times and put the containment rule in two places.
 *
 * `scope` is deliberately omitted — how a route learns which space it is about is internal, and a tooltip has
 * no use for it.
 *
 * `implications` is published for the same reason the routes are: `knowledge: write` entails `schema: read`
 * (`RUNG_IMPLICATIONS`), the server enforces it in `effectiveRung`, and a grid that hard-coded the pair would
 * be a second copy of a security rule. With it published, the matrix can hold the schema cell at the implied
 * rung and say why, instead of showing `none` while the server grants read.
 */
tokensRouter.get('/rights-catalog', globalRateLimit, requireAuth, (_req, res) => {
  res.json({
    areas: SPACE_AREAS,
    rungs: RUNGS,
    implications: RUNG_IMPLICATIONS,
    // The states the matrix expresses without naming. `spaceAdmin` has been enforced since #937 and was
    // findable nowhere: an operator saw four independent rungs and nothing said that all four at `admin` IS
    // administering that space. Published here for the same reason `routes` is — this is the description that
    // cannot be wrong, because `requires` is computed from `SPACE_AREAS` rather than restated.
    derivedRungs: DERIVED_RUNGS,
    // `alsoNeeds` (Q-364): a review door that changes another area asks that area's rung too, in the record's space (`of: 'record'`), a
    // save's target (`'target'`) or where a claim it undoes was written (`'claim'`). Sent where a row has one, so the grid can say it.
    routes: ROUTE_RIGHTS.map(r => ({ area: r.area, method: r.method, route: r.route, needs: r.needs, ...(r.alsoNeeds ? { alsoNeeds: r.alsoNeeds } : {}) })),
    // Space-scoped routes governed by NO area, each with the reason. Same argument as `routes` and
    // `derivedRungs`: a route absent from `routes` was indistinguishable to a caller from one we forgot to
    // classify, so "the matrix does not govern renaming a space" was a fact only the server source held. Four
    // rows, and they are the difference between a complete grid and a grid with an unexplained gap. No method:
    // an exemption is a claim about the route rather than about one verb of it — see NOT_AREA_SCOPED.
    notAreaScoped: NOT_AREA_SCOPED.map(r => ({ route: r.route, why: r.why })),
  });
});

/**
 * Fields the SERVER owns on a token record. A client that posts a token it read back — `id`, `hash`,
 * `prefix` — is round-tripping, not attacking, and being told "unknown key" for a field we ourselves emitted
 * would be a worse answer than ignoring it.
 *
 * Same shape as `SERVER_OWNED_META_FIELDS` in `api/spaces.ts`: strip exactly the server-owned set, then let
 * a STRICT schema refuse everything else. The two halves are the point — the strip keeps a round-trip
 * working, and the strictness is what stops `spaceIds` minting an unscoped token in silence.
 *
 * A red-team test (`mass-assignment.test.js`) pins the strip; `credential-bodies-are-strict.test.js` pins
 * the strictness. Neither is sufficient alone, which is exactly how the first attempt at this fix broke: it
 * added `.strict()` and turned the round-trip into a 400.
 */
// `rateLimitEffective` is DERIVED for the response (see `listTokens`) and is not a field anybody may set.
// It joins the strip list for exactly the reason the list exists: a client that reads a token back and posts
// it is round-tripping, and being told "unknown key" for a field we ourselves emitted is a worse answer than
// ignoring it. Without this the new field would 400 every round-trip — the defect this list was created for,
// reintroduced by the next response field somebody adds.
// `lastUsed` and `lastUsedIp` are written by every use of the token, and the address is kept from most callers (`last-use-address-view.ts`),
// so the value a client read is seldom the value stored: comparing the two would refuse the token of whoever used it in between.
const SERVER_OWNED_TOKEN_FIELDS = ['id', 'hash', 'prefix', 'rateLimitEffective', 'lastUsed', 'lastUsedIp'] as const;

function stripServerOwnedToken(body: unknown): unknown {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) return body;
  const copy: Record<string, unknown> = { ...(body as Record<string, unknown>) };
  for (const f of SERVER_OWNED_TOKEN_FIELDS) delete copy[f];
  return copy;
}

/**
 * The rights matrix, as either door accepts it. ONE declaration, used by the mint route and the edit
 * route — it was written out twice, identically, and one rule with two
 * implementations is the defect the y-flows convention `convention-find-every-instance` names.
 *
 * **`perSpace` IS CAPPED, and the cap is why this was extracted now.** The `spaces` array it replaces
 * carried `.max(1000)`. Removing that array in 4.0 (`D-5`) would have taken the size protection with it:
 * `z.record` accepts a hundred thousand keys as readily as one, and each is stored on the token record
 * and walked on every scope decision.
 *
 * The number is the one the array had, deliberately — this is the same limit expressed against the field
 * that now carries scope, not a new policy arriving under cover of a refactor.
 *
 * **The space id is `.min(1)` for the same reason.** `spaces` was `z.array(z.string().min(1))`, so an
 * empty id was refused; `z.record(z.string(), …)` accepts `''` as a key, which is a grant to a space that
 * cannot exist. Two protections were riding on the array's element schema and both would have been lost
 * silently by removing it.
 *
 * Both were found by red-team cases whose SUBJECT had moved out from under them — each asserts a 400,
 * and a removed field answers 400 too, so each would have gone on passing while the thing it guarded
 * disappeared. That is the shape to watch when a field is retired: a test on its validation keeps
 * passing on the refusal that replaced it.
 *
 * The array-bomb red-team case is what surfaced it, and it would have passed either way: it asserts a
 * `400` for 1001 spaces, and a removed field answers `400` too. A test that keeps passing while its
 * subject disappears is the reason that case now names the matrix.
 */
const MAX_SCOPED_SPACES = 1000;

/**
 * Areas added AFTER the matrix shipped — optional in a body, and `none` when absent.
 *
 * Every area the matrix shipped with is required: a partial matrix is a 400, the safe direction, and that is
 * unchanged. But an area added later cannot be required, or every client written before it breaks at once — zod 4
 * makes an enum-keyed record exhaustive, so when `networks` joined the areas (`F-34`) a four-area mint became a
 * 400 for every integrator. Absent reads as `none`, which grants nothing: the same safe direction as refusing,
 * without breaking a caller who never heard of the area. A future area goes on this list for the same reason.
 */
const AREAS_ADDED_LATER: readonly string[] = ['networks'];
export const rung = z.enum(RUNGS);
export const AreaRungsBody = z.object(
  // Built from SPACE_AREAS, so a new area is validated the moment it exists; the cast is only for the compiler,
  // which cannot see a record's keys through `fromEntries` — every value parses to a rung either way.
  Object.fromEntries(SPACE_AREAS.map(a => [a, AREAS_ADDED_LATER.includes(a) ? rung.default('none') : rung])) as unknown as
    Record<(typeof SPACE_AREAS)[number], typeof rung>,
)
  // Strict, so an area NAME the server does not know is still refused rather than stored and granting nothing.
  .strict();

export const RightsMatrix = z.object({
  instanceAdmin: z.boolean(),
  createSpaces: z.boolean(),
  floor: AreaRungsBody.nullable(),
  perSpace: z.record(z.string().min(1), AreaRungsBody)
    .refine(m => Object.keys(m).length <= MAX_SCOPED_SPACES,
      { message: `perSpace may name at most ${MAX_SCOPED_SPACES} spaces` }),
  /*
   * The spaces this token administers — the rung an operator grants in ONE action.
   *
   * Optional, because every matrix minted before it existed is still valid and must stay valid; `.strict()`
   * below means an absent field is absent rather than silently dropped.
   *
   * Bounded by the same ceiling as `perSpace` and for the same reason: the array-bomb case. A cap on one
   * list and not the other is the cap written twice with one of them forgotten.
   */
  spaceAdmin: z.object({
    /** Administers every space, including ones created later — the floor form. */
    floor: z.boolean(),
    spaces: z.array(z.string().min(1)).max(MAX_SCOPED_SPACES,
      { message: `spaceAdmin.spaces may name at most ${MAX_SCOPED_SPACES} spaces` }),
  }).strict().optional(),
}).strict();
/**
 * `.strict()`, and it is the most important word in this file.
 *
 * Zod drops unknown keys by default, so `{ spaceIds: ['qa'] }` minted a token with NO `spaces` field and
 * returned 201. The caller is told the operation succeeded, their own notes say the token is scoped, and it
 * reaches every space on the instance. Nothing in the response, the record or the logs tells the two apart.
 *
 * Reported by an operator on 2026-08-09 who probed four plausible spellings — `allowedSpaces`, `scope`,
 * `spaceIds`, `denySpaces` — and got 201 from every one. They found it by reading the stored token back and
 * noticing four of five probes had no `spaces` at all. Their words: "somebody guessing the field name gets a
 * token that looks scoped, reports success, and is not scoped at all."
 *
 * A permissive body schema is a silent failure anywhere. On the endpoint that mints CREDENTIALS it hands out
 * access nobody intended and reports success while doing it.
 */
/** The answer to a peer binding asked by anyone but an instance administrator (Q-243): authenticated, not permitted. */
const PEER_BINDING_REFUSED_STATUS = 403;

/**
 * A token's expiry as a body carries it, on create and on update alike: an ISO 8601 datetime, `null` for never, absent for unchanged
 * (update) or never (create). One schema for both routes, so a value one accepts the other cannot refuse, and a malformed one gets the
 * same refusal body from both (Q-122). Create takes a past instant; the edit adds its own past-date refusal (`EditedTokenExpiresAt`).
 *
 * The seconds may be left out (`2027-01-01T00:00Z`, precision -1): ISO 8601 allows it, while zod's own datetime follows RFC 3339, which does not.
 */
export const TokenExpiresAt = z.union([z.string().datetime(), z.string().datetime({ precision: -1 })]).nullish();

/** A changed expiry on a peer-bound token: the body is well formed and names a field this token does not let a caller set (Q-122). */
const PEER_EXPIRY_REFUSED_STATUS = 400;
/** A rights matrix naming a space id this instance does not carry: a body the caller can correct (Q-121). */
const UNKNOWN_SPACE_STATUS = 400;
/** Rights for a library access token that would give it admin or space access: a body the caller can correct. */
const LIBRARY_RIGHTS_STATUS = 400;
/** A step that would leave no administrator token a guard admits: the state of the other tokens forbids it, not the body. */
const LAST_ADMIN_STATUS = 409;
/** The token vanished between the lookup and a write (a revoke in between). */
const TOKEN_GONE_STATUS = 404;

export const CreateTokenBody = z.object({
  name: z.string().trim().min(1).max(200),
  expiresAt: TokenExpiresAt,
  /*
   * `spaces`, `admin` and `readOnly` ARE GONE FROM THIS SCHEMA (`D-5`). The per-space matrix has been
   * the permission model since 2.6 and `rights` expresses everything the three could — proven by the
   * code rather than asserted: `migrateToken` maps every legacy shape to a matrix and `grantsMoreThan`
   * holds that mapping to never widening.
   *
   * They survive as INPUTS to `createToken` itself, which is a different question: internal callers
   * (first-run setup, OIDC) still say "read-only" and let it build the matrix. What 4.0 removes is
   * the HTTP door accepting them, because that is the one an integrator writes against.
   */
  peerInstanceId: z.string().uuid().optional(),
  schemaLibrary: z.boolean().optional(),
  /**
   * This token's relationship to the second factor: `inherit` (default), `exempt`, or `required`.
   * See `TokenRecord.mfa` for why it is three states.
   */
  mfa: z.enum(['inherit', 'exempt', 'required']).optional(),
  /**
   * This token's own request quota, per minute. Absent = inherit the instance value.
   *
   * Deliberately NOT bounded here. The bounds and the instance ceiling live in
   * `rate-limit/per-token.ts`, which the create and the update route both ask, and a `z.number().max(…)` in this
   * schema would be a second copy of a number infra owns — the one that goes stale when the env changes.
   * See `rateLimitRefusalResponse`.
   */
  rateLimitPerMinute: z.number().int().optional(),
  /**
   * The per-space rights matrix for the new token.
   *
   * Mutually exclusive with `spaces` / `admin` / `readOnly` — see the refusal below. Accepting both would
   * put two descriptions of the same thing in one request, and the loser would be silent.
   */
  rights: RightsMatrix.optional(),
}).strict();

/**
 * Granting an MFA exemption always costs a live second factor.
 *
 * `requireAdminMfa` on this route is satisfied by an admin token that is ITSELF exempt — which is correct for
 * ordinary work and catastrophic here: one exemption could mint another, and another, until the instance-wide
 * switch protected nothing. Exemptions must not be able to widen themselves.
 *
 * So when the instance switch is on and the request is trying to create an exempt token, a valid TOTP code is
 * demanded on THIS request regardless of who is asking. An operator who holds the exempt automation token and
 * not the authenticator cannot escalate; the human who set it up can.
 */
function exemptionNeedsLiveCode(req: Request, res: Response, mfa: string | undefined): boolean {
  if (mfa !== 'exempt' || !isMfaEnabled()) return true;
  // The PATCH handler asks it too when an edit changes the expiry of a token that stays exempt: an exemption is not extended without the second factor.
  const required = {
    error: 'MFA_REQUIRED',
    message: 'Granting an MFA exemption requires a current TOTP code, even from a token that is itself exempt',
  };
  // The same door `enforceMfa` stands at (lock, then code, then the attempt counter); this one answers a refused code with the same body as a missing one.
  return mfaCodeHolds(req, res, callerKeyOf(req), { missing: required, invalid: required });
}

/**
 * The refusal for a rights matrix that names a space this instance does not carry, or `undefined` when every id is carried (Q-121).
 *
 * A token naming an id nothing carries is a grant for whoever creates a space under it later, and the boot step would strip the id at
 * the next start. "Carries" is `carriedSpaceIds`, the same set that step keeps, so the two cannot disagree. Asked by create and by edit
 * before a live code is spent. `rights` is whatever the body parsed to, `undefined` for an edit that sends none.
 */
function unknownSpacesRefusal(rights: TokenRights | undefined): string | undefined {
  const unknown = uncarriedSpaceIdsNamedBy(rights as TokenRecord['rights'], getConfig());
  if (unknown.length === 0) return undefined;
  return `rights name ${unknown.length === 1 ? 'a space' : 'spaces'} this instance does not carry: ${unknown.slice(0, 10).map(id => peerText(id)).join(', ')}. `
    + 'Name only spaces that exist (GET /api/spaces).';
}

// GET /api/tokens — list tokens (hashes excluded) — admin only
tokensRouter.get('/', requireAdminOrSpaceAdmin, (req, res) => {
  // A space-restricted administrator sees only the tokens it could act on.
  //
  // It used to receive every token on the instance — names, prefixes, scopes and rights for spaces it cannot reach.
  // Nothing secret leaks (`listTokens()` omits the hash by its own type), but it is an inventory of the instance's
  // access, and the same token is now refused when it tries to EDIT any of those rows. A list that shows what you
  // cannot touch is an invitation to try.
  //
  // An instance admin and a space-admin floor see every row. A `schemaLibrary` token has no space access, so it is inside every scope.
  //
  // The CALLER is measured by its authority, the spaces it administers (`tokenAuthorityFor`), never by its reach: a data floor
  // reaches every space, and reading the caller through `editorScopeFor` listed every token to an administrator of one space that
  // also held `knowledge: read` on the floor (Q-1015). Each ROW is measured by its reach (`editorScopeFor`), which reads the rights
  // matrix and nothing else. A space-admin floor keeps seeing instance-admin and peer-bound rows it may not manage: the canary
  // operator's daily token inventory reads them, and seeing a row is not managing it.
  const callerAuthority = tokenAuthorityFor(req.authToken);
  const all = listTokens().map(t => withLastUseAddressFor(req.authToken as Parameters<typeof withLastUseAddressFor>[0], t));
  const visible = callerAuthority
    ? all.filter(t => {
      if (t.schemaLibrary) return true;
      const reach = editorScopeFor(t);
      return reach !== undefined && reach.every(s => callerAuthority.includes(s));
    })
    : all;
  res.json({ tokens: visible });
});

/** What to send instead of each scope field from before the rights matrix. No answer carries them and neither door takes them. */
const REMOVED_SCOPE_FIELDS: Record<OlderScopeField, string> = {
  spaces: 'use `rights.perSpace`, keyed by space id',
  admin: 'use `rights.instanceAdmin`',
  readOnly: 'use `rights.floor` with read rungs',
};

/**
 * True when a create or an edit body carries one of {@link REMOVED_SCOPE_FIELDS}. The caller has then been answered, with a `400`.
 *
 * `.strict()` alone would answer `Unrecognized key(s) in object: 'spaces'`, which tells a caller they are wrong and not what to do.
 * Asked of the RAW body before parsing, so the message names the field and its replacement.
 */
function refusedForRemovedScope(body: unknown, res: Response): boolean {
  const removed = OLDER_SCOPE_FIELDS.filter(k => (body as Record<string, unknown> | undefined)?.[k] !== undefined);
  if (removed.length === 0) return false;
  res.status(400).json({
    error: 'What a token may do is said by its `rights`; the older scope fields were removed: '
      + removed.map(k => `\`${k}\` — ${REMOVED_SCOPE_FIELDS[k]}`).join('; ') + '.',
    removed,
  });
  return true;
}

// POST /api/tokens — create a new PAT — admin + MFA
tokensRouter.post('/', authRateLimit, requireAdminOrSpaceAdminMfa, async (req, res) => {
  // A token made for one purpose (a peer's sync, the schema library) never mints another: a peer token whose rights were raised would
  // otherwise hand out unbound tokens with its own matrix (Q-597). Asked before the body is read, so no input shapes the answer.
  const specialPurpose = specialPurposeApproverRefusal(req.authToken, 'mint a token');
  if (specialPurpose) {
    res.status(403).json({ error: specialPurpose });
    return;
  }
  if (refusedForRemovedScope(req.body, res)) return;
  const parsed = CreateTokenBody.safeParse(stripServerOwnedToken(req.body));
  if (!parsed.success) {
    res.status(400).json(refusalOfParse(parsed.error));
    return;
  }
  const { name, expiresAt, peerInstanceId, schemaLibrary, mfa, rights, rateLimitPerMinute } = parsed.data;

  // A token bound to peer P IS P to every sync door: it rewrites P's address in a network's member list (the next cycle then sends this
  // instance's credential for P there) and casts P's unsigned votes. Only an instance administrator, who holds the whole configuration
  // anyway, binds one here; the invite and join handshakes bind theirs without this route (Q-243). The bound peer is audited below.
  if (peerInstanceId !== undefined && !isInstanceAdmin(req.authToken as Parameters<typeof isInstanceAdmin>[0])) {
    res.status(PEER_BINDING_REFUSED_STATUS).json({ error: 'Only an instance administrator can bind a token to a peer (peerInstanceId); a network join binds its own.' });
    return;
  }

  /*
   * The both-descriptions refusal that stood here is GONE, and its absence is the point: there is only
   * one description of access on this route now. It refused a body carrying `rights` AND a legacy field,
   * because whichever lost would lose silently. `refusedForRemovedScope` above refuses the legacy fields
   * outright and earlier, so the ambiguity it guarded cannot be expressed.
   */

  // The matrix the token will be STORED with, resolved before any guard: a body without `rights` gets the default, and every
  // check below judges that default. They judged only a `rights` the body carried, so leaving the field out skipped the
  // cap and the scope check, and a space administrator minted a write floor on every space (Q-593).
  const effective = rights ?? initialRightsOf(schemaLibrary ? { spaces: [], readOnly: true, schemaLibrary: true } : {});

  // A token may never mint above itself. Enforced HERE and not only in the UI: the grid is one API call away
  // from being bypassed, and the API is exactly where a token would be used to widen itself.
  {
    // OIDC records carry no `rights` — they are built per request and never pass through the config
    // backfill — so the minter's matrix is derived on the spot from the same legacy fields. Deriving is the
    // same answer, not a weaker one; treating a missing matrix as "unrestricted" would be the widening.
    const held = (req.authToken as { rights?: unknown } | undefined)?.rights;
    /*
     * NO TOKEN AT ALL REACHES NOTHING — `?? {}` was the wrong default and it failed OPEN.
     *
     * `migrateToken({})` returns a WRITE floor on every area of every space, including spaces created
     * later. That is correct for a real pre-3.0 token, where absence genuinely meant unrestricted, and it
     * is the widest possible answer to an input carrying no information. Used as the MINTER's ceiling, it
     * would let a request with no authenticated token mint an instance-wide write token.
     *
     * Not reachable today — this route sits behind auth, so `req.authToken` is set — which is exactly why
     * the `?? {}` was easy to write and would stay until something moved. Fixed HERE and not in
     * `migrateToken`, because that function's job is to read a legacy record faithfully: changing what it
     * answers for an empty one would change what a genuine old token gets on upgrade, and
     * `rights-reach-matches-legacy.test.js` holds it to the old semantics on purpose.
     */
    const minter = held ?? (req.authToken ? withInstanceAdminGrants(migrateToken(req.authToken)) : NO_RIGHTS);
    const excess = capRights(minter as never, effective as never);
    if (excess.length > 0) {
      res.status(403).json({
        error: `A token cannot mint rights it does not hold — ${describeExcess(excess)}`,
      });
      return;
    }
  }
  /*
   * The quota, checked with the SHARED refusal — the MCP tool calls the same function.
   *
   * `403` rather than `400` when it is the instance ceiling that refuses, matching what a pinned media-config
   * field answers: the request is well-formed and the caller is not allowed to ask for that number. A malformed
   * value is still a `400`. Never accepted-and-clamped: storing a smaller number than was asked for and
   * answering 201 is the defect this file's `.strict()` comment is about, one field over.
   *
   * Asked BEFORE the live code (Q-694): a body this refuses anyway must neither burn a one-time code nor add a wrong one to the
   * count that locks the token, the order the PATCH route already keeps (Q-656).
   */
  const quotaRefusal = rateLimitRefusalResponse(rateLimitPerMinute);
  if (quotaRefusal) {
    res.status(quotaRefusal.status).json({ error: quotaRefusal.error });
    return;
  }
  if (!exemptionNeedsLiveCode(req, res, mfa)) return;
  /*
   * `admin && readOnly` is gone with the inputs — a matrix cannot express the contradiction, so there
   * is nothing left to refuse.
   *
   * The schemaLibrary rule STAYS and is now asked of the matrix. A schema-library token has no space
   * access by definition, so a floor or any per-space grant contradicts it — the same statement the
   * old check made about `admin || spaces?.length`, read from the field that actually carries it.
   */
  const libraryRefusal = libraryTokenRightsRefusal(schemaLibrary, rights as TokenRights | undefined);
  if (libraryRefusal) {
    res.status(LIBRARY_RIGHTS_STATUS).json({ error: libraryRefusal });
    return;
  }

  /*
   * Privilege-escalation guard: a space-restricted creator may only mint tokens confined to a SUBSET of
   * its own spaces.
   *
   * **THE SHARED FUNCTION, WHICH IT WAS NOT BEFORE.** The PATCH route's comment already said *"Same
   * rule the MINT route applies to a space-restricted creator, expressed once in
   * `refusalsOutsideEditorScope` so the two cannot drift"* — and this route ran its own inline check
   * instead. They had already drifted, and on the axis that matters: the copy here asked `!spaces`,
   * the deprecated allowlist, while the shared one reads the matrix.
   *
   * That was not only untidy. The token-create form in this product stopped sending `spaces` some
   * releases ago and mints with `rights` only — so `!spaces` was TRUE for every request the UI makes,
   * and a space-restricted administrator could not mint any token at all, refused with a message about
   * an unrestricted request that was not unrestricted. An unrestricted admin never saw it, because
   * `editorScopeFor` answers `undefined` for them and the block was skipped entirely — so the people
   * most likely to exercise the form are exactly the ones the defect could not reach.
   */
  // The token being minted is the target: the same `refusalsToManageToken` PATCH, rotate and DELETE ask.
  const scopeRefusals = refusalsToManageToken(req.authToken, { schemaLibrary, rights: effective as never }, effective as never);
  if (scopeRefusals.length > 0) {
    res.status(403).json({
      error: `Only an instance administrator can mint this token — ${scopeRefusals.join('; ')}.`,
      refusals: scopeRefusals,
    });
    return;
  }

  // After the scope refusal, as on PATCH: asked first, the 400 naming an unknown id would tell a space administrator which
  // space ids this instance carries outside its scope (the answer differed between a carried and an uncarried id).
  const unknownSpaces = unknownSpacesRefusal(effective as TokenRights);
  if (unknownSpaces) {
    res.status(UNKNOWN_SPACE_STATUS).json({ error: unknownSpaces });
    return;
  }

  /*
   * `schemaLibrary` still implies read-only and no space access, and it is the one place this route
   * still speaks the shorthand — deliberately. It is not caller input here: it is derived from the
   * `schemaLibrary` flag, so there is no legacy option for an integrator to send.
   */
  const { record, plaintext } = await createToken({
    name,
    expiresAt: expiresAt ?? null,
    ...(schemaLibrary ? { spaces: [], readOnly: true } : {}),
    peerInstanceId,
    schemaLibrary,
    mfa,
    rights: effective as never,
    rateLimitPerMinute,
  });
  // The peer a token was bound to is the one value of a mint an auditor needs: which identity an administrator handed out (Q-243).
  if (peerInstanceId !== undefined) req.auditChangesExplicit = [{ field: 'peerInstanceId', to: peerInstanceId }];
  // Return plaintext only on creation — never retrievable again
  const { hash: _h, ...safeRecord } = record;
  res.status(201).json({ token: safeRecord, plaintext });
});

/**
 * Fields `GET /api/tokens` emits that `PATCH` does not edit: they are set when the token is minted.
 *
 * ## Why this list exists at all
 *
 * A reporter round-tripped a token — GET it, change the name, PATCH it back — and got `Unrecognized key(s) in object`. Their words:
 * *"the shape you read is not the shape you may write, and nothing says which fields are which."*
 *
 * ## Why neither obvious fix is right
 *
 * **Stripping them** (the `SERVER_OWNED_TOKEN_FIELDS` treatment) drops a changed `peerInstanceId` beside the name and answers **200**, so an
 * attempt to change the token looks exactly like one that worked. **Rejecting them** is what produced the report.
 *
 * So the rule distinguishes an ECHO from a CHANGE, which is the distinction both of those answers lose: the same value back is a
 * round-trip and is ignored; a different value is a refusal that names the field.
 */
export const ECHOABLE_FIELDS: readonly string[] = [
  'createdAt',
  // `expiresAt` left this list in Q-122: it is edited on the token now (see `RenameTokenBody`), and its echo still round-trips there.
  'peerInstanceId',
  'schemaLibrary',
  'oauthClientId',
  'approvedByTokenId',
];

/** Is this the value already stored, or an attempted change? An unset field may come back as `null`. */
export function isEcho(sent: unknown, stored: unknown): boolean {
  // `schemaLibrary: false` and an absent `schemaLibrary` are the same token. A boolean sent for a field that holds text is a change.
  const isFlag = (v: unknown): boolean => v === undefined || v === null || typeof v === 'boolean';
  if (isFlag(sent) && isFlag(stored)) return !!sent === !!stored;
  return JSON.stringify(sent ?? null) === JSON.stringify(stored ?? null);
}

/** Do two expiries name the same instant? `null` (never) equals only `null`; two spellings of one time are the same expiry. */
function sameInstant(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return Date.parse(a) === Date.parse(b);
}

/** What the edit's past-date refusal says after the field name `refusalOfParse` puts before it. */
const PAST_EXPIRY_REFUSAL = 'is in the past; an edit cannot end a token now, because every client holding it would be cut off at once. '
  + 'Revoke the token to end it now, or pick a later date';

/**
 * The expiry an EDIT may set: create's schema (`TokenExpiresAt`), and a date in the past refused by name (Q-122).
 *
 * A past date on an edit would cut every client holding the token off at once, with no new secret to hand them; revoke is the door
 * for ending a token now, and it says so. CREATE keeps accepting a past date: minting an already expired token is how
 * testing/integration/auth.test.js checks an expired token is refused, and a token minted expired has no client to cut off. The refusal
 * goes through `refusalOfParse` like the malformed-date one, so both are `{ error: "expiresAt: …" }`. An expired token read back and
 * sent unchanged is an echo, taken out before this schema sees it (see the handler), so the round-trip still passes.
 */
export const EditedTokenExpiresAt = TokenExpiresAt.refine(
  // A value that does not parse is the datetime check's to refuse, alone, so the malformed-date body stays create's.
  v => v === null || v === undefined || Number.isNaN(Date.parse(v)) || Date.parse(v) >= Date.now(),
  { message: PAST_EXPIRY_REFUSAL },
);

export const RenameTokenBody = z.object({
  // Same bound as create's `name`, so a label can't be edited to something the create flow would reject.
  name: z.string().trim().min(1).max(200).optional(),
  // `.strict()` for the same reason as create, and here the edge is sharper: this route once accepted a
  // rename ONLY. A body carrying `spaces` or `admin` beside the name was dropped and answered 200, so an
  // attempt to widen a token through it looked exactly like one that had worked.
  //
  // `rights` is now a legitimate field, and `name` is optional so an edit can change either or both. The
  // refine below keeps an empty body from being a silent no-op reported as success.
  rights: RightsMatrix.optional(),
  /**
   * This token's relationship to the second factor — editable HERE and nowhere else.
   *
   * It used to be settable only while minting, which put the decision before there was a token to decide it
   * about: an operator who wanted their scheduler exempt had to revoke it and mint a replacement, rotating a
   * secret to change a flag. It is a property of the token, so it is set on the token.
   *
   * Granting `exempt` costs a live TOTP code on THIS request when the instance switch is on — the same rule
   * create has, applied here for the same reason. `requireAdminMfa` is satisfied by an admin token that is
   * itself exempt, so without it one exemption could grant another by the shorter route, and editing yourself
   * is shorter still than minting.
   */
  mfa: z.enum(['inherit', 'exempt', 'required']).optional(),
  /**
   * This token's own request quota, per minute. Absent = inherit the instance value.
   *
   * Deliberately NOT bounded here. The bounds and the instance ceiling live in
   * `rate-limit/per-token.ts`, which the create and the update route both ask, and a `z.number().max(…)` in this
   * schema would be a second copy of a number infra owns — the one that goes stale when the env changes.
   * See `rateLimitRefusalResponse`.
   */
  // `null` clears it, so the token inherits the instance value again: without it a quota set once could never be emptied (Q-473).
  rateLimitPerMinute: z.number().int().nullable().optional(),
  /**
   * The expiry, editable here as well as at minting (Q-122): an ISO datetime, or `null` for never. It was set at minting only, so
   * extending or shortening a token's life meant revoking it and minting a replacement, rotating a secret every client holds. Create's
   * schema plus a past-date refusal (`EditedTokenExpiresAt`), so a malformed value gets the same body on both routes. The stored value sent back is an echo,
   * not an edit; a peer-bound token's expiry belongs to its network handshake and a change to it is refused (see the handler).
   */
  expiresAt: EditedTokenExpiresAt,
  // ── The rest of the record, accepted ONLY unchanged ──────────────────────────────────────────────
  //
  // These are declared so that echoing back a token you just read does not 400 on the first field the
  // schema had never heard of. They are NOT editable here; the handler compares each one it was sent
  // against what is stored, and a DIFFERENT value is a 400 that names the field. See
  // `ECHOABLE_FIELDS` for why "ignore it" and "reject it" are both wrong answers on their own.
  // `.optional()`: an edit sends none of them, and a bare `z.unknown()` asks for the key to be there.
  ...Object.fromEntries(ECHOABLE_FIELDS.map(f => [f, z.unknown().optional()])),
}).strict();

/**
 * The body with `expiresAt` taken out when it is the stored expiry sent back: an echo, not an edit. It prevents the past-date refusal
 * (`EditedTokenExpiresAt`) from refusing an expired token read back and sent unchanged, which would break the round-trip `ECHOABLE_FIELDS`
 * guarantees. A body that is not an object, a token that does not exist and any other value are passed through for the route to judge.
 */
function withoutEchoedExpiry(body: unknown, id: string): unknown {
  if (!body || typeof body !== 'object' || !Object.prototype.hasOwnProperty.call(body, 'expiresAt')) return body;
  const sent = (body as Record<string, unknown>)['expiresAt'];
  const stored = listTokens().find(t => t.id === id);
  if (!stored || (sent !== null && typeof sent !== 'string') || !sameInstant(sent, stored.expiresAt ?? null)) return body;
  const { expiresAt: _echo, ...rest } = body as Record<string, unknown>;
  return rest;
}

/** The fields an edit sets beside the name and the expiry. Each has a rule about who may set it to what. */
type EditedFields = Pick<z.infer<typeof RenameTokenBody>, 'rights' | 'mfa' | 'rateLimitPerMinute'>;

/**
 * The edited fields of a body, without each one that is the stored value sent back: an echo, not an edit, like the expiry's.
 *
 * It prevents the rules about who may set a value from being asked of a value nobody sets: a row read from the list and sent back with a
 * new name was refused for `rights` its caller could not grant, for an exemption without a live code, and for a quota above a ceiling
 * that was lowered since. `rights` are compared as they were sent, because the schema gives a matrix the parts it lacks.
 *
 * `echoed` says that such a value was sent: a body with nothing else is answered `200`, not told that it sent nothing.
 */
function changedOnly(parsed: EditedFields, sent: Readonly<Record<string, unknown>>, stored: Omit<TokenRecord, 'hash'>): EditedFields & { echoed: boolean } {
  const sameRights = parsed.rights !== undefined && isDeepStrictEqual(sent['rights'], stored.rights);
  // An absent `mfa` IS `inherit`, and an absent quota is the instance's, which an edit says with `null`.
  const sameMfa = parsed.mfa === (stored.mfa ?? 'inherit');
  const sameQuota = parsed.rateLimitPerMinute === (stored.rateLimitPerMinute ?? null);
  return {
    rights: sameRights ? undefined : parsed.rights,
    mfa: sameMfa ? undefined : parsed.mfa,
    rateLimitPerMinute: sameQuota ? undefined : parsed.rateLimitPerMinute,
    echoed: sameRights || sameMfa || sameQuota,
  };
}

// PATCH /api/tokens/:id — edit a token's name, rights, second-factor exemption, rate-limit quota or expiry — admin + MFA
tokensRouter.patch('/:id', requireAdminOrSpaceAdminMfa, (req, res) => {
  if (refusedForRemovedScope(req.body, res)) return;
  const parsed = RenameTokenBody.safeParse(withoutEchoedExpiry(stripServerOwnedToken(req.body), req.params['id'] as string));
  if (!parsed.success) {
    res.status(400).json(refusalOfParse(parsed.error));
    return;
  }
  const id = req.params['id'] as string;
  const { name, expiresAt } = parsed.data;
  const previous = listTokens().find(t => t.id === id);
  if (!previous) {
    res.status(404).json({ error: 'Token not found' });
    return;
  }
  const sentBody = (stripServerOwnedToken(req.body) ?? {}) as Record<string, unknown>;
  const { rights, mfa, rateLimitPerMinute, echoed } = changedOnly(parsed.data, sentBody, previous);

  // A SPACE-RESTRICTED administrator may only touch its own spaces' rows.
  //
  // `requireAdminMfa` admits a space-restricted admin, because it carries `admin: true` — so before this guard existed,
  // such a token could rename any token on the instance and write `rights.instanceAdmin` onto it. Measured, not
  // supposed: both answered 200 and the rights were stored. They were inert only because the admin routes still gate on
  // the legacy `admin` flag rather than on `rights`.
  //
  // Same rule the MINT route applies to a space-restricted creator, expressed once in `refusalsToManageToken` so
  // the two cannot drift into disagreeing about what "outside your scope" means.
  const scopeRefusals = refusalsToManageToken(req.authToken, previous, rights as never);
  if (scopeRefusals.length > 0) {
    res.status(403).json({
      error: `Only an instance administrator can make this edit — ${scopeRefusals.join('; ')}.`,
      refusals: scopeRefusals,
    });
    return;
  }

  // An echoed field is a round-trip and is ignored; a CHANGED one is refused by name. Presence is read off
  // the raw body rather than the parsed data, because `z.unknown()` cannot distinguish an absent key from
  // one explicitly set to `undefined` — and "absent" vs "present and null" is the whole question here.
  const stored = previous as unknown as Record<string, unknown>;
  const attempted = ECHOABLE_FIELDS
    .filter(f => Object.prototype.hasOwnProperty.call(sentBody, f))
    .filter(f => !isEcho(sentBody[f], stored[f]));
  if (attempted.length > 0) {
    res.status(400).json({
      error: `Cannot change ${attempted.map(f => `\`${f}\``).join(', ')} on this route. `
        + attempted.map(f => `\`${f}\` is set when the token is minted.`).join(' ')
        + ' Sending these fields UNCHANGED is fine — a token you read back round-trips.',
    });
    return;
  }

  // Checked after the above so a body that only echoes the record gets the "nothing to change" answer
  // rather than a bare unknown-key refusal. It was a `.refine()` until the echo fields existed; a schema
  // cannot see the stored record, so it could not tell an echo from an edit.
  // The expiry is an edit only when it differs from the stored one (Q-122): the value a token read back carries is an echo, so a
  // round-trip still passes and an echo alone is still "nothing to change". Compared as instants, so a re-spelled same time is no edit.
  const expiryChanged = expiresAt !== undefined && !sameInstant(expiresAt, previous.expiresAt ?? null);
  // A peer-bound token's expiry is its network's: the handshake mints it with one and `adoptPeerToken` lifts it once the handshake
  // completes, and a pending or adopted peer token edited by hand would outlive or cut short the membership it serves.
  if (expiryChanged && peerBoundTo(previous)) {
    res.status(PEER_EXPIRY_REFUSED_STATUS).json({
      error: 'Cannot change `expiresAt` of a token bound to a network peer: its network handshake sets that expiry. '
        + 'Revoke the token, or remove the peer from the network, to end it.',
    });
    return;
  }

  // The mint's rule for a library token, asked of the edit's rights too: the guards refuse such a token whatever it is given.
  const libraryRefusal = libraryTokenRightsRefusal(previous.schemaLibrary, rights as TokenRights | undefined);
  if (libraryRefusal) {
    res.status(LIBRARY_RIGHTS_STATUS).json({ error: libraryRefusal });
    return;
  }

  // The quota counts as an edit on its own (Q-473): a body carrying only `rateLimitPerMinute` was refused here.
  if (name === undefined && rights === undefined && mfa === undefined && rateLimitPerMinute === undefined && !expiryChanged && !echoed) {
    res.status(400).json({ error: 'Provide `name`, `rights`, `mfa`, `rateLimitPerMinute`, `expiresAt`, or any combination' });
    return;
  }

  /*
   * Same shared refusal as the create path, and the same status split: `403` when the instance ceiling is
   * what refuses, `400` when the value itself is malformed. One function, two surfaces, one answer. Checked before
   * anything is written AND before the second-factor code below is verified: a refused quota must neither rename
   * the token (a new name beside an over-ceiling quota used to rename it and answer 403) nor spend a one-time code.
   */
  if (rateLimitPerMinute !== undefined) {
    const refusal = rateLimitRefusalResponse(rateLimitPerMinute);
    if (refusal) {
      res.status(refusal.status).json({ error: refusal.error });
      return;
    }
  }

  // The same live-code rule create has. `requireAdminMfa` is satisfied by an admin token that is itself
  // exempt, so without this one exemption could grant another — and editing yourself is a shorter route to
  // that than minting a replacement. Checked before anything is written, so a refused exemption leaves the
  // token exactly as it was rather than renamed-but-not-exempted.
  const unknownSpaces = unknownSpacesRefusal(rights as TokenRights | undefined);
  if (unknownSpaces) {
    res.status(UNKNOWN_SPACE_STATUS).json({ error: unknownSpaces });
    return;
  }

  // Before the code below is spent. The handler awaits nothing, so no other request comes between this question and the writes.
  if (rights || mfa !== undefined) {
    const after = { ...previous, ...(rights ? { rights: rights as TokenRights } : {}), ...(mfa === undefined ? {} : { mfa }) };
    if (leavesNoAdministrator(listTokens(), id, after, isMfaEnabled())) {
      res.status(LAST_ADMIN_STATUS).json({
        error: isInstanceAdmin(after)
          ? 'Cannot make the last admin token ask for a second factor while none is set up. Set up the second factor first.'
          : 'Cannot take instance administration from the last admin token',
      });
      return;
    }
  }

  // A new expiry on a token that stays exempt is the exemption's own life being changed: an exempt token that could do it alone would
  // keep its exemption for ever without the second factor (S1, Q-122). A token this edit makes non-exempt asks nothing.
  const staysExempt = (mfa ?? previous.mfa) === 'exempt';
  if (!exemptionNeedsLiveCode(req, res, expiryChanged && staysExempt ? 'exempt' : mfa)) return;

  if (rights) {
    // A token may never GRANT above itself, edit or mint. Same rule, same function — a second
    // implementation here is how the two would come to disagree about what "above" means.
    // Same rule and the same fail-closed default as the mint route above — see the note there for why the
    // fix is at the call site rather than in `migrateToken`.
    const editorRights = (req.authToken as { rights?: unknown } | undefined)?.rights
      ?? (req.authToken ? withInstanceAdminGrants(migrateToken(req.authToken)) : NO_RIGHTS);
    const excess = capRights(editorRights as never, rights as never);
    if (excess.length > 0) {
      res.status(403).json({ error: `A token cannot grant rights it does not hold — ${describeExcess(excess)}` });
      return;
    }

    // And it may never raise its OWN floor. The mint cap stops handing more to a NEW token; without this
    // the same escalation is available by a shorter route — edit yourself, then use yourself — and nothing
    // about the result looks unusual afterwards.
    const raised = refuseSelfFloorRaise(
      (req.authToken as { id?: string } | undefined)?.id,
      editorRights as never,
      id,
      rights as never,
    );
    if (raised.length > 0) {
      res.status(403).json({
        error: `A token cannot raise its own floor — ${raised.join(', ')}. Ask another administrator.`,
      });
      return;
    }
  }

  // `mfa` is in the snapshot on both sides because an exemption is the most security-relevant thing this
  // route can change, and a diff that omitted it would record the rename beside it and not the exemption.
  // `previous.mfa` is absent on every token that follows the instance switch, which reads as `inherit`. The quota is in
  // it too (absent = inherits), so a quota change is not recorded as no change.
  // The expiry too (Q-122): extending or ending a token's life is an edit an auditor reads, `null` for never.
  req.auditSnapshots = {
    before: {
      name: previous.name, rights: previous.rights, mfa: previous.mfa ?? 'inherit', rateLimitPerMinute: previous.rateLimitPerMinute ?? 'inherit',
      expiresAt: previous.expiresAt ?? null,
    },
    after: {
      name: name?.trim() ?? previous.name,
      // What `setTokenRights` STORES, grant applied, not what was sent: an audit entry for a token made instance
      // admin must show the space-admin floor it now holds.
      rights: rights ? withInstanceAdminGrants(rights as never) : previous.rights,
      mfa: mfa ?? previous.mfa ?? 'inherit',
      rateLimitPerMinute: rateLimitPerMinute === undefined ? (previous.rateLimitPerMinute ?? 'inherit') : (rateLimitPerMinute ?? 'inherit'),
      expiresAt: expiryChanged ? (expiresAt ?? null) : (previous.expiresAt ?? null),
    },
  };

  if (name !== undefined && !renameToken(id, name.trim())) {
    res.status(404).json({ error: 'Token not found' });
    return;
  }
  if (rights && !setTokenRights(id, rights as never)) {
    res.status(404).json({ error: 'Token not found' });
    return;
  }
  if (mfa !== undefined && !setTokenMfa(id, mfa)) {
    res.status(404).json({ error: 'Token not found' });
    return;
  }
  if (rateLimitPerMinute !== undefined) {
    if (!setTokenRateLimit(id, rateLimitPerMinute)) {
      res.status(404).json({ error: 'Token not found' });
      return;
    }
  }
  // The one store for a token's expiry, the one the invite handshake uses: it evicts the token's cached lookups, so a shortened
  // expiry takes effect on the token's next request.
  if (expiryChanged && !setTokenExpiry(id, expiresAt ?? null)) {
    res.status(TOKEN_GONE_STATUS).json({ error: 'Token not found' });
    return;
  }

  const updated = listTokens().find(t => t.id === id);
  res.json({ token: updated ? withLastUseAddressFor(req.authToken as Parameters<typeof withLastUseAddressFor>[0], updated) : updated });
});

// POST /api/tokens/:id/regenerate — rotate a token's secret — admin + MFA
/**
 * POST /api/tokens/:id/regenerate — rotate a token's secret.
 *
 * ## It did not narrow by editor scope either, and the gate is what found that
 *
 * The DELETE route below was the reported one. `token-routes-narrow-by-one-rule.test.js` asserts the PROPERTY
 * — every route a space-restricted administrator can reach resolves its scope — rather than naming the route
 * somebody complained about, and it immediately flagged this one too.
 *
 * Rotation is as destructive as revocation and quieter about it: the old secret stops working instantly, and
 * the only party who learns the new one is the caller. So an administrator of one space could invalidate any
 * credential on the instance, for spaces it cannot see, and walk away holding the replacement.
 *
 * That is the argument for gating the set instead of the instance. A test naming DELETE would have passed here
 * for as long as this route has existed.
 *
 * The 404 stays where it is on purpose: the scope refusal has to come FIRST, or a caller learns whether an id
 * it may not touch exists.
 */
tokensRouter.post('/:id/regenerate', authRateLimit, requireAdminOrSpaceAdminMfa, async (req, res) => {
  const id = req.params['id'] as string;
  const target = listTokens().find(t => t.id === id);
  if (!target) {
    res.status(404).json({ error: 'Token not found' });
    return;
  }

  // The shared rule, same call as PATCH and DELETE. `rights: undefined` because a rotation changes no rights,
  // so only the guard's TARGET half applies.
  const scopeRefusals = refusalsToManageToken(req.authToken, target);
  if (scopeRefusals.length > 0) {
    res.status(403).json({
      error: `Only an instance administrator can rotate this token — ${scopeRefusals.join('; ')}.`,
      refusals: scopeRefusals,
    });
    return;
  }

  const plaintext = await regenerateToken(id);
  if (!plaintext) {
    // Reachable only if the token was deleted between the read above and this write.
    res.status(404).json({ error: 'Token not found' });
    return;
  }
  res.json({ plaintext });
});

// DELETE /api/tokens/:id — revoke a token — admin + MFA
/**
 * DELETE /api/tokens/:id — revoke a token.
 *
 * ## Two things this route was missing, both found while investigating a revoke failure
 *
 * The canary operator reported a failed revoke on 2026-08-20 and were careful to say they had not read the
 * status code and would not guess it. Neither defect below is provably their cause — see the board reply — but
 * both are real and one is a privilege gap.
 *
 * **1. It did not narrow by editor scope, and the other three token routes do.** `requireAdminOrSpaceAdminMfa`
 * admits a space-restricted administrator. The LIST route filters by `editorScopeFor`, the MINT route refuses
 * out-of-scope grants, and PATCH runs `refusalsOutsideEditorScope` — with a comment recording that without it
 * "such a token could rename any token on the instance and write `rights.instanceAdmin` onto it". This route
 * resolved no scope at all, so an administrator of one space could revoke ANY token on the instance,
 * instance-admin tokens included. Revoking is strictly more destructive than renaming.
 *
 * One rule, four implementations, and the missing one on the most destructive verb. `refusalsToManageToken`
 * is called here rather than reimplemented, so the four cannot drift about what "outside your scope" means.
 *
 * `rights: undefined` is passed deliberately: a revoke changes no rights, so only the guard's TARGET half
 * applies. The guard is built for that — it returns early with just the target refusals.
 *
 * **2. It discarded `revokeToken`'s return value and always answered 204.** That boolean is the only report of
 * whether anything was actually removed; `revokeToken` filters `config.tokens` by id and returns false when the
 * filter matched nothing. Answering 204 to a revoke that removed nothing is the
 * "assert on the identity the operation returns" failure this codebase keeps paying for — a caller is told the
 * credential is gone while it still authenticates.
 *
 * It also means this handler cannot be the source of a *failure* on a token it found, which is evidence about
 * the report rather than about the code: whatever they hit came from the guard or from before the handler.
 */
tokensRouter.delete('/:id', requireAdminOrSpaceAdminMfa, async (req, res) => {
  const id = req.params['id'] as string;
  const all = listTokens();
  const target = all.find(t => t.id === id);
  if (!target) {
    res.status(404).json({ error: 'Token not found' });
    return;
  }

  // The same guard PATCH and the mint route use, on the verb that needed it most. See the note above.
  const scopeRefusals = refusalsToManageToken(req.authToken, target);
  if (scopeRefusals.length > 0) {
    res.status(403).json({
      error: `Only an instance administrator can revoke this token — ${scopeRefusals.join('; ')}.`,
      refusals: scopeRefusals,
    });
    return;
  }

  // Prevent locking out all admin access. Nothing is awaited between this question and the removal `revokeToken` makes before it returns.
  if (leavesNoAdministrator(all, id, null, isMfaEnabled())) {
    res.status(409).json({ error: 'Cannot revoke the last admin token' });
    return;
  }

  // The boolean is the only report of whether anything was removed. Discarding it answered 204 for a revoke
  // that deleted nothing — the caller believing a live credential is gone.
  const removed = await revokeToken(id);
  if (!removed) {
    /*
     * This branch is the one the canary operator hit on 2026-08-29, and it wrote NOTHING to the log — which is
     * why they spent ten days and a morning reasoning from three unrelated OIDC warnings that happened to share
     * the second. A deliberate 500 that leaves no trace is indistinguishable from a crash, from a proxy fault,
     * and from an expired session; they picked the third and were wrong, on the only evidence available.
     *
     * There is no `catch` here because nothing threw: `listTokens()` found the id and `revokeToken` then failed
     * to filter it out, which means the two disagreed about `config.tokens` between one statement and the next.
     * That is worth a line at ERROR even though it should be unreachable — an unreachable branch that fires is
     * exactly the report you want, and the id is what makes it actionable.
     */
    reportServerFailure(`revoke token ${id}`, new Error(
      'listTokens() returned the token but revokeToken() removed nothing — the config list and the stored '
      + 'config disagree',
    ));
    res.status(500).json({
      error: `Token '${id}' was listed but could not be removed. It is still valid. This is a server-side `
        + 'inconsistency between the token list and the stored config, not something to retry.',
    });
    return;
  }
  res.status(204).end();
});

