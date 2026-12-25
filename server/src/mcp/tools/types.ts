import type { Config, SpaceConfig } from '../../config/types.js';
import type { WebhookActor } from '../../webhooks/webhook-actor.js';
import type { TokenRights } from '../../config/rights-shape.js';
import type { CallClass, SpaceUse } from '../../metrics/space-activity.js';

/**
 * The space schemas injected into each tool's `inputSchema`. The `space` enum is
 * derived from the calling token's accessible spaces, so schemas are built per
 * server instance rather than being static constants.
 */
export interface ToolSchemas {
  requiredSpace: Record<string, unknown>;
  optionalSpace: Record<string, unknown>;
}

/**
 * Everything a tool handler needs. Built once per `tools/call` by the dispatcher,
 * after the read-only / admin / space gates have already passed.
 */
export interface ToolContext {
  /** Raw tool arguments. */
  args: Record<string, unknown>;
  /** Validated space id for this call ('' for instance-level tools). */
  callSpace: string;
  /**
   * Every space this call resolved to: `[]` when none was named, one entry for a single name, several for
   * a list. Only tools declaring `spaceList` can see more than one here.
   *
   * `callSpace` stays the first-or-empty string so the forty-odd single-space tools are untouched — but a
   * tool that declares `spaceList` MUST read this instead, because `callSpace` on a three-space call names
   * one of the three and looks entirely reasonable.
   */
  callSpaces: string[];
  /** The tool's own name (used in a few error messages). */
  name: string;
  /**
   * Which door took this call.
   *
   * It governs exactly two DEFAULTS and must keep governing only those: the byte budget, via `defaultBudgetChars`
   * (and `carriagesFor`), and whether `network_sync` waits, via `resolveSyncWait` (owner, 2026-10-28, Q-468). An
   * answer is trimmed lower for an agent than for a script because the agent pays for the bytes out of its own
   * context; and an agent wants a sync's outcome where a script wants the answer at once — facts about the READER,
   * which the handler cannot otherwise see.
   *
   * **Not a licence to branch on the door.** the y-flows convention `convention-ythril-sanctioned-door-divergences` sanctions only the listed divergences between the surfaces and
   * a fourth needs its own argument and its own gate; a handler that reads this for anything else has made
   * one door quietly weaker than the other, which is the defect this whole module exists to prevent.
   */
  transport: 'mcp' | 'rest';
  cfg: Config;
  accessibleSpaces: SpaceConfig[];
  accessibleSpaceIds: string[];
  // `isAdmin` was REMOVED in 3.1 (D-8d), following `readOnly` out for the same reason and by the same route.
  // The dispatcher decides from the matrix — `toolIsVisible` refuses an `admin: true` tool unless
  // `rights.instanceAdmin` — so the three handlers that re-checked it were each a second copy of a rule
  // already enforced above them, reading a boolean that no longer exists.
  /** True when the calling token is read-only (mutating tools are gated out). */
  // `readOnly` was REMOVED here in 3.1 (D-8d). It was declared, threaded from the token record through
  // `createGlobalMcpServer` into every tool's context — and read by none of them. Every mutating decision
  // asks the rights matrix instead: `canWriteAnywhere` for visibility, `effectiveRung` per call.
  /**
   * The calling token's rights matrix — what tool visibility and the per-call rung check are decided from.
   *
   * Present for every connection: a PAT stores one, a boot migration backfills the rest, and an OIDC record
   * derives one per request. `isAdmin` and `readOnly` above are the legacy pair it replaces and are on their
   * way out; nothing should read them for a new decision.
   */
  rights?: TokenRights;
  /** The calling token's record, for the tools whose subject is the caller itself (personal views). */
  callerRecord?: ToolCallerRecord;
  /**
   * The caller's own personal views this call NAMED in `space`, each with the spaces it reads for this tool (its area and rung, resolved
   * at call time by `viewReadMembers`). A view may be empty: it then reads nothing, and a handler must not treat an empty list as "all".
   * Only a tool that takes a view (`toolTakesAView`) is ever handed one; use `readSpacesOf` rather than reading this by hand.
   */
  viewReads: ReadonlyMap<string, readonly string[]>;
  /**
   * The CONSTRUCT of each SPARQL view among `viewReads` (Q-762), by view id: only a tool that reads one (`VIEW_CONSTRUCT_TOOLS`) is handed
   * such a view at all. Read with `viewConstructOfCall`.
   */
  viewConstructs?: ReadonlyMap<string, string>;
  /**
   * Ends when the caller goes away: the MCP connection that carried the call closed (`ToolCallRequest.signal`). Absent on a door with no
   * connection to watch (the REST tool door). A tool whose run holds a slot for the caller passes it on, so the run stops for a caller who left.
   */
  signal?: AbortSignal;
  /**
   * Who a rate limit counts against: the calling token's id, or the IP when there is none — the key `callTool` uses
   * for `heavy` tools, handed on so a shared module that holds its own rail (`beginIngest`) counts the same caller.
   */
  rateKey: string;
  /** Identity of the calling token, for webhook attribution. Passed to shared brain/file
   *  mutation functions so agent-driven writes emit attributed webhooks like REST writes. */
  actor?: WebhookActor;
  /**
   * How the caller authenticated, as the audit trail records it: what the door derived at its edge through `auditAuthMethod` /
   * `auditOidcSubject` (`audit/middleware.ts`), handed on so a handler that writes its own audit row (a view act) reads the one answer
   * instead of re-deriving it from the record.
   */
  auditIdentity?: { authMethod: 'pat' | 'oidc' | null; oidcSubject: string | null };
  /**
   * Hand the audit entry the record as it was and as it now is (`Q-50`). The REST twin of every editing tool sets
   * `req.auditSnapshots`, and the audit middleware turns it into the entry's `changes`; without this the same edit
   * left a thinner entry on MCP. Called once, after a successful write. `callTool` supplies it on every call.
   */
  recordChanges?: (before: Record<string, unknown>, after: Record<string, unknown>) => void;
  /**
   * Hand the audit entry its `changes` built EXPLICITLY, for an act whose snapshots differ in nothing the diff records (Review's resolve, Q-624
   * R12): the twin of a REST route's `req.auditChangesExplicit`. Wins over {@link recordChanges}.
   */
  recordAuditChanges?: (changes: Array<{ field: string; from?: string | number | boolean | null; to?: string | number | boolean | null }>) => void;
  /**
   * Say which spaces the call used, for the usage counters (Q-1214), where the ones it NAMED are not the answer: a search says what it found in
   * each, a review act names a row and no space. The last word holds, so a search says its spaces before it searches and again with the outcome:
   * one that fails is still a search. Unsaid, the named spaces count.
   */
  recordUse?: (uses: readonly SpaceUse[], cls?: CallClass) => void;
}

/**
 * Who is calling, as far as an owner-scoped tool needs: the record that identifies the caller (a personal view's owner key is made of it)
 * and the settings its second-factor and peer-binding rules read. Built by the door at its own edge, from the authenticated token.
 */
export interface ToolCallerRecord {
  id: string;
  /** `'oidc'` on an OIDC session: what `isOidc` reads. */
  source?: string | undefined;
  oauthClientId?: string | undefined;
  oidcIssuer?: string | undefined;
  oidcSubject?: string | null | undefined;
  peerInstanceId?: string | undefined;
  mfa?: 'inherit' | 'exempt' | 'required' | undefined;
  rights?: TokenRights | null | undefined;
}

export type ToolResult = {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
  /**
   * Machine-readable detail alongside the prose, for a client that wants to act on a refusal rather than
   * show it. Optional in the MCP spec and unvalidated when a tool declares no `outputSchema`, so a client
   * that ignores it loses nothing — `content` remains the complete answer.
   *
   * **The opposite client is the one to design for, and that half was missing here.** A client may SURFACE
   * `structuredContent` in preference to `content`, and then whatever is not in this object does not exist.
   * `query` carried the paging facts alone on the reasoning above, and against such a client it answered
   * `{count: 25, total: 32, limit, skip}` with not one row — the answer absent while the metadata says how
   * many rows were returned, which reads as a thin page rather than a dropped payload. So: **if `content`
   * carries the ANSWER, `structuredContent` must carry it too.** It is the structured form of the same
   * result, never a sidecar to it.
   *
   * Added because a schema refusal distinguishes violations the write INTRODUCED from ones the record
   * already carried, and over MCP that distinction survived only as a sentence: the arrays were flattened
   * into the message text (the create paths appended `JSON.stringify`) or dropped entirely (the update
   * paths threw a plain `Error`, and the router turned it into one string). A caller could read it, but
   * only by parsing English or a JSON blob glued to the end of a message.
   *
   * **A spread is why several call sites read `{ ...result }` rather than `result`.** A value typed as a
   * declared interface has no index signature, so TypeScript refuses it here (`TS2322`); spreading it
   * into a fresh object literal is the assignment that compiles. It is not a defensive copy and removing
   * it does not simplify anything — it breaks the build.
   */
  structuredContent?: Record<string, unknown>;
  /**
   * The wait a REST door puts on the answer as `Retry-After`, for a tool that RETURNS a store failure instead of throwing it (a sync that carries
   * the members it finished beside the store's words, Q-675). The seconds are the store's own (`storeFailureAnswer`), copied here, never decided
   * again. The dispatcher takes it OFF the result and hands it to the door as the outcome's `retryAfterSeconds` (`sendToolAnswer`), so it is a
   * header and never part of what MCP carries.
   */
  retryAfterSeconds?: number;
};

/**
 * A single MCP tool: schema, authorization flags, and handler - all in one place.
 *
 * The dispatcher derives `tools/list` AND every gate from these flags, so each
 * tool has exactly one source of truth. Previously a tool was spread across three
 * separate `Set`s (MUTATING/ADMIN/SPACE_REQUIRED), a schema in a big array, and a
 * `case` in a 1,200-line switch - four places that had to be kept in sync by hand.
 */
export interface ToolHandler {
  name: string;
  description: string;
  /** Rejected for read-only tokens. */
  mutating?: boolean;
  /** Requires an admin token (instance-level, no space scoping). */
  admin?: boolean;
  /**
   * Creates a space: reachable with the `createSpaces` right or instance admin, decided by `mayCreateSpaces` — the
   * predicate `POST /api/spaces` and a network join ask (`Q-134`). Set INSTEAD of `admin`, never alongside it.
   */
  createsSpaces?: boolean;
  /**
   * Requires administering THE SPACE this call names — or the instance.
   *
   * The MCP half of `requireAdminOrSpaceAdminMfaScoped`. `admin: true` asks an instance-level question and is
   * right for a tool with no space to scope to; this one is for a tool that configures ONE space, where
   * "administers that space" is the honest requirement and demanding the instance is simply the old flag
   * showing through.
   *
   * Checked twice, deliberately and at different widths — see `toolIsVisible` (coarse, per connection, before
   * any space is named) and `spaceAdminRefusal` (precise, per call). Setting this INSTEAD of `admin`, never
   * alongside it: two flags for one decision is how the weaker one ends up deciding.
   */
  spaceAdmin?: boolean;
  /**
   * About the CALLER's own personal views, not about a space (Q-531): visible to every token that has a rights matrix, read-only ones
   * included (a view writes no space), and refused to none for want of a rung. Set INSTEAD of `mutating`, never alongside it: a view's
   * lifecycle is a config write, but a read-only token may hold views of what it reads, and `toolIsVisible` hides a `mutating` tool from it.
   */
  ownerScoped?: boolean;
  /** Requires a non-empty `space` argument. */
  spaceRequired?: boolean;
  /**
   * Accepts `space` as a LIST of names as well as one — the search family, since 5.0.
   *
   * OPT-IN PER TOOL, and refusing a list everywhere else is the point. Most tools act on exactly one space:
   * `save_fact` writes a record somewhere, `update_chrono` edits one. Handed a list, a dispatcher that
   * normalised centrally would pass them the first element, and the caller would be told their write
   * succeeded in the space they named second. A refusal that says the tool takes one space is the only
   * answer that cannot be mistaken for success.
   */
  spaceList?: boolean;
  /**
   * Destructive or expensive enough to be throttled — five calls a minute per token, both doors.
   *
   * Declared on the TOOL rather than mounted as middleware on a route, because middleware can only ever
   * guard one of the two doors: `bulkWipeRateLimit` protected the five REST wipe routes and nothing at all
   * on MCP, so the caller most likely to be looping was the one with no limit. `callTool` enforces it.
   */
  heavy?: boolean;
  /**
   * Skip the dispatcher's inputSchema arg-validation for this tool (it still appears in tools/list with
   * its full schema for discovery). For partial-success tools like `save_bulk`, whose contract is to
   * process the valid items and report per-item errors in the RESULT rather than reject the whole call —
   * enforcing the item schemas up front would wrongly abort the batch. Such tools validate each item in
   * their handler. And for a tool whose shared act judges the whole body with the coded refusals its REST
   * twin answers (the personal-view acts, the heavy runs): checked here first, the same mistake would be
   * answered in the validator's words and without the code on one door only.
   */
  skipSchemaValidation?: boolean;
  /**
   * The arguments the tool's shared act judges itself, with the coded refusals its REST twin answers (`schema_update`'s `convertRecords`: `400
   * bad_conversion_step` with the step): the dispatcher validates every OTHER argument against the input schema and leaves these to the act, so a
   * malformed one is answered alike on both doors and never in the validator's words on one (lens sweep S5). Still listed in `tools/list`.
   */
  argumentsJudgedByTheAct?: readonly string[];
  /**
   * The JSON Schema of the tool's `structuredContent` on success (MCP 2025-06-18), listed in `tools/list`. Declare it only for a tool whose every
   * successful answer carries a `structuredContent` of that shape: a client validates the answer against it.
   */
  outputSchema?: Readonly<Record<string, unknown>>;
  inputSchema(s: ToolSchemas): Record<string, unknown>;
  handle(ctx: ToolContext): Promise<ToolResult>;
}
