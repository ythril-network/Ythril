# MCP (Model Context Protocol)

> Part of the [Ythril Integration Guide](../integration-guide.md).

## MCP (Model Context Protocol)

Ythril exposes a single global MCP server over Streamable HTTP. Each tool accepts a `space` parameter — the connection is not scoped to a single space.

### Server Instructions

On connect, the server sends global instructions listing all available space IDs and noting that each tool requires a `space` parameter (except `recall`, and `similar`, where `space` is optional and enables cross-space results when omitted; and `network_peers`/`network_sync` which are global). Call `list_spaces` to get space IDs, purposes, and entry counts (facts, entities, edges, chrono) — useful for discovering which spaces are populated before querying. Call `space_meta` with a specific space to get its full schema, purpose, and usage notes.

> **A refused write is machine-readable.** When a tool refuses a write on schema grounds, the result carries
> `structuredContent` alongside the prose:
>
> ```json
> {
>   "error": "schema_violation",
>   "message": "introduced: status is required; pre-existing: owner is required",
>   "introduced":  [{ "field": "status", "reason": "required" }],
>   "preExisting": [{ "field": "owner",  "reason": "required" }],
>   "violations":  [{ "field": "status", "reason": "required" }, { "field": "owner", "reason": "required" }]
> }
> ```
>
> **`introduced` vs `preExisting` is the field worth branching on.** `introduced` means your patch caused it —
> fix the patch. `preExisting` means the stored record already violated the schema there and your write
> neither caused nor fixed it.
>
> **A refused inline edge is this same shape.** `save_entity`, `save_fact`, `save_chrono` and their `update_*` twins
> judge `edges` before the record is written: a refusal is a structured `schema_violation` whose `field` names the
> entry (`edges[0].to`), and nothing is stored, the record included. On an update, a record that does not exist is
> refused as not found first.
>
> **In a `strict` space, only `introduced` blocks the write.** A violation the record already had is reported and
> does not refuse your patch: it is already stored, so refusing would not improve the data — it would only stop the
> record being maintained. Until 3.1 both kinds blocked, which meant tightening a schema made every record that no
> longer fitted uneditable until an unrelated field was repaired in the same request.
>
> **A STORE failure is machine-readable too, and it is the one to branch on hardest.** When a read OR a write
> fails because the store could not answer — a replica set stepping down, a search process that died, a write the
> database could not complete in time — the result carries the shape below. A search index re-initialising after a
> restart is NOT one of these since 6.4: a `recall` or `similar` over it answers `200` with what the other collections
> and the fresh-write scan found, and `degraded` names `index_not_ready` (or `index_unavailable` for an index that
> refuses for another reason). The store failure answers:
>
> ```json
> { "retryable": true, "storeSideFailure": true,
>   "error": "A store-side failure stopped this operation. It did not complete as far as this server can
>            confirm; retry the request (store-side failure; retryable).",
>   "code": 8, "codeName": "InternalError" }
> ```
>
> The message is ours, never the driver's (which names internal hosts and ports and goes to the server log). `code` and
> `codeName` are the store's own, when it supplied them. The text in `content` is the word `Error:` and a space,
> then the same sentence as `error` word for word, as every error of a tool reads on this transport; `POST /api/<tool>` carries that
> text in its body's `error`, and the structured body keeps the sentence alone. A pool checkout that timed out and a closed connection pool are this same retryable
> answer. A driver error the server does not recognise as a store condition arrives with `retryable: false` and
> *"An internal database fault stopped this operation; its cause is in the server log."*: not yours to fix, and not
> known to clear on a retry. **A write concern the deployment can never meet** is the other answer that is not
> retryable (with `code` and `codeName`): *"The database cannot satisfy the write concern this instance writes with, so the write was not confirmed.
> Retrying will not help: the operator must change the write concern or the deployment; the cause is in the server
> log (not retryable)."* On a replica set the write may have been applied: read before writing again.
>
> **Retry it.** The REST doors answer these with `503` and `Retry-After`; this transport answers `200` with
> `isError: true` and no status, so the classification lives in `structuredContent` instead.
>
> **Except when the answer carries `written`.** A tool that stores a record and then its inline `edges` can fail in
> between. The result is then `isError` with `retryable: false` and `written: { kind, id, edges }` — the record that was
> stored and the edges that landed — whatever the cause, a store failure included. Do not retry it as a create: that
> stores a second record. Send the missing edges as an update to `written.id`. See
> [A refused connection writes nothing](04-brain-api.md#a-refused-connection-writes-nothing).
>
> Why it matters more than a clearer message: these used to fail as a tool error ending mid-sentence at `caused by ::`,
> so a fleet built around "continue on error" ran on with no context — **one call in six across fourteen agents,
> silently.** With an `onError: continue` policy, this field is what lets you retry or report instead.
>> `preExisting` is still in every response, so a client that wants to insist on full compliance can refuse on it
> itself. `content` carries the same information as a sentence, so a client that reads only text loses nothing.
>
> **EVERY tool that succeeds answers in BOTH halves, and that is the rule rather than a list of tools.**
> `content[0].text` carries the answer as text; `structuredContent` carries the same answer as an object.
> Read whichever suits your client — they are the same result, never a result and a sidecar. Over plain
> HTTP the structured half is the `data` field, so this is one change on both doors.
>
> **What a tool carries is the record it wrote, or the identity of what it acted on.** A create or update
> carries the stored record; a delete carries `{"_id": "…", "deleted": true}`; `graph_merge` carries the
> survivor and the absorbed id; `move_file` carries `{"from": "…", "to": "…"}`; `network_sync` carries its
> counts and, for a named peer, `notFound` as a field rather than as a sentence to match.
>
> Where an answer is naturally an array the structured half NAMES it, because `structuredContent` must be
> an object: `list_spaces` carries `{"spaces": [...]}` and `network_peers` carries `{"peers": [...]}`. The
> text half of those two is still the bare array it has always been — if you index it, nothing changes.
>
> **Two things moved earlier, and the rest moved in this release.** `query` held the paging facts alone, so
> a client that surfaces `structuredContent` in preference to `content` saw `{"count": 25, "total": 32, ...}`
> and no rows — a page that returned nothing rather than a payload the client dropped. `help` held the index
> and the capability map with **no guide at all**, on the one tool whose entire job is telling you what
> exists; an integrator reading it received six section titles, concluded the guide was unreachable, and
> reported `help()` as returning no section bodies. It never did — `content[0].text` was 76,754 characters
> of them on the version they were running.
>
> **Thirty-three returns across eleven tool files then carried no structured half at all**, which is the
> same defect one step worse: not a thin page, no answer. `graph_traverse` answered
> `{"ok": true, "text": "{\"nodes\": [...]}", "data": null}`, and every write tool reported the id it had
> just written in prose only — so learning the id of a record you created meant a regular expression over
> English. All fixed here.
>
> **If you are on an older instance, read `content[0].text` — the answer is there, complete, and always
> was.** Two gates now hold the rule from both sides: one refuses a `structuredContent` built from metadata
> alone, the other refuses a successful return that has none. Each was written after the other had been
> green through the defect it missed.
>
> **Tightening a schema does not freeze the records that no longer fit it.** Remove a value from an `enum` and a stored
> record still carrying it stays editable: an edit to an unrelated field like `description` lists the old break under
> `preExisting` and goes through. Only a write that changes what a violation is about (or adds one) is refused, and under
> `warn` the same violations are reported and the write proceeds. Branch on `introduced` being empty to tell "my patch
> is fine, this record needs repair" from "my patch is wrong".
>
> **Tool inputs are self-describing — and enforced.** Every tool's complete input contract — each parameter, its allowed values (`enum`), numeric bounds (`minimum`/`maximum`/`default`), string limits, the filter-operator allowlist, and `additionalProperties: false` — is published in its `inputSchema` via `tools/list`. The dispatcher **validates every call against that schema before running the tool**, rejecting a non-conforming call with an `isError` result: out-of-range numbers, out-of-enum values and malformed ids are hard errors, not silently ignored or clamped. Treat `tools/list` as the authoritative, machine-readable reference and read a tool's schema before constructing arguments; the `help` tool points here too.
>
> **An argument a brain write does not take is answered by the space's setting, not by the schema.** The record-write tools (`save_fact`, `save_entity`, `save_edge`, `save_chrono`, the `update_*` twins, `save_link`, `update_file_meta` and `save_bulk`'s items) take a top-level argument they do not declare, after the target space is resolved, and the space's `unknownWriteFields` setting decides: by default (`warn`) the write is stored and the argument is named in `warnings` (a line in the result text, and `structuredContent.warnings`), with a suggestion when it looks like a misspelling; a space set to `refuse` refuses the call and writes nothing, and the refusal names it the same way. A retired name is refused in every mode. Nested objects stay closed, except the objects of an `edges` array, whose unknown keys are answered the same way and named `edges[0].<key>`. `save_bulk` judges each item, not its top level; `ingest`, the file-stamp report and schema validation with `skipSchemaValidation` are not judged by this rule. [Brain API](04-brain-api.md#a-create-tells-you-which-fields-it-did-not-understand) gives the rows.

### Schema warnings and refusals on the write tools

The write tools answer the schema exactly as the REST routes do ([Schema Validation](06a-schema-api.md#schema-validation)).

- **A refusal is the one body**: `isError: true` and `structuredContent` `{ error: "schema_violation", message, introduced,
  preExisting, violations, truncated? }`, status `422` as an edit and `400` for a refused `graph_merge`. Rows are at most
  20 per list after classification and quote the caller's names and string values bounded; `truncated` is the number of
  rows left out. A tool no longer catches its own refusal, so `update_entity`, `update_chrono` and the rest refuse
  alike.
- **A write that succeeds answers `warnings`** in `structuredContent` when the space's mode reports any, the same rows
  as REST (at most 20, `warningsTruncated: true` beyond), and in a `warn` space one `⚠️ Schema: <field> — <reason>`
  line each in the text. `save_entity`, `save_fact` and `save_chrono` gain the field; `save_edge` answers `warnings`
  where it answered every violation as `violations` (a key a refusal uses, and with validation `off` it was filled
  anyway); the `update_*` tools say what their `save_*` twins say; `save_chrono` answers its entry as
  `structuredContent`, as REST does.
- **An entity that goes away while a write runs, in a `strictLinkage` space**, is answered like REST: `save_edge` (and `update_edge` setting an end's kind to entity, and
  an item of `save_bulk`) is refused with `409` `endpoint_removed` in `structuredContent` beside the same sentence, the edge taken back; a `linkEntities` link to such an entity is
  taken back and `structuredContent.warnings` carries a row whose `reason` starts `link_target_removed`, the fact or entry staying written.
  `save_link` itself, whose whole job is the link, is refused `409` `link_target_removed` in `structuredContent` (nothing stored, no `updated` event).
  See [Upsert an Edge](04b-graph-api.md#upsert-an-edge).
- **A key the record's type does not declare** is judged by the space's mode (`strict` refuses a key the write adds);
  every write tool's `properties` description says so in one sentence.
- **A refusal or a failure is a row in the audit trail**, as the REST middleware records every response of an audited
  route: a schema or merge refusal, a record that was not found, a conflict, a store failure, a fault, a call refused for
  its arguments, its rights or its rate, and one refused before its space resolved (a space that does not exist,
  arguments that are not an object). A refused or failed **read** is a row when `audit.logReads` is on, as a REST read
  is. It carries no change list — a refused edit changed nothing.

### The same tools over plain HTTP

Every tool on this page is also `POST /api/<tool-name>`, and **the body is the tool's arguments exactly** —
the same JSON you would put in `arguments` over MCP, including `space`. No renaming, no wrapper, no extra
field.

```http
POST /api/recall
Authorization: Bearer ythril_...
Content-Type: application/json

{ "space": ["work", "research"], "query": "quarterly targets", "limit": 5 }
```

It exists because the two doors are the same code. A single function gates the call, resolves the spaces,
checks the rung on **each** one, validates the arguments against the published `inputSchema`, runs the tool
and classifies any failure; MCP and HTTP are both thin translations of their own envelope into it. So a tool
added tomorrow is reachable both ways on the day it is written, and the refusals are the same sentences.

**The response envelope is one shape for every tool:**

| | |
|---|---|
| success | `200 {"ok": true, "text": "...", "data": {...}}` |
| refusal | `4xx {"ok": false, "error": "...", "data": {...}}` |

**The answer crosses once.** When a tool gives a structured result, `data` IS the whole answer and `text` is one
fixed sentence saying so (``The answer is in `data`; it is not repeated here.``); when it gives none, `text` is the
answer and `data` is `null`. Until 5.x both carried it, so every page crossed the wire twice — a filter page at
the 50 000-character default measured 102 KB, and measures 50 KB now. Read `data`.

**Over MCP both halves stay, and the budget bounds them together.** A tool result is `content` text AND
`structuredContent`, and a client may read either alone — so neither can be dropped, and each is held to half the
stated budget. `budgetChars` still reports the budget you stated (or the default); a filter page at the 25 000
default measured 50 KB on the wire before and 25 KB now, with correspondingly fewer rows per page — page on with
`nextSkip`.

`error` is word-for-word what MCP puts in `content` for the same refusal. The one thing this door adds is a
status code, because HTTP has one and JSON-RPC does not: `400` malformed, or a refusal the tool made in its own words (a plain `Error`, never a fault), `403` the token may not,
`404` no such space or tool, `422` the tool refused a well-formed call, `429` throttled, `500` a fault of the server's (an error in our code, answered `Internal server error` with `code: "internal"`, or a file-system failure, `code: "file_system_fault"`; both say `retryable: false` and name no path or message of the runtime's), `502` an upstream service did not answer (the server could not reach another host), `503` the store
could not answer (retry it). Over MCP the identical refusal arrives as `isError: true` on a `200`.

> **When to use which.** MCP if your client speaks it — you get `tools/list`, the schemas and the
> descriptions. This door for a script, a webhook, a language without an MCP client, or when you want an
> HTTP status code. There is no capability difference and there is no performance difference.

The older REST routes are still there (`/api/brain/spaces/:spaceId/facts` and the rest) and still work. They
are the shapes this door replaces, and they are documented on their own pages.

### Read-Only Tokens

When connecting with a read-only token, one whose `rights` hold no `write` or `admin` rung and administer nothing ([Tokens](07-tokens-api.md#the-three-removed-scope-fields)), mutating tools (`save_fact`, `update_fact`, `delete_fact`, `save_entity`, `update_entity`, `delete_entity`, `graph_merge`, `save_edge`, `update_edge`, `delete_edge`, `save_link`, `delete_link`, `save_chrono`, `update_chrono`, `delete_chrono`, `save_bulk`, `import_rdf`, `sparql_update`, `import_schema_rdf`, `ingest`, `write_file`, `delete_file`, `create_dir`, `move_file`, `retry_embed_file`, `retry_embed_record`, `retry_embed_media`, `resolve_fork`, `resolve_conflict`, `bulk_resolve_conflicts`, `delete_link_violation`, `clear_link_violations`, `merge_duplicate`, `dismiss_duplicate`, `reopen_duplicate`, `scan_contradictions`, `resolve_contradiction`, `dismiss_contradiction`, `reopen_contradiction`, `dismiss_unconverted`, `dismiss_unconverted_shown`, `update_file_meta`, `network_sync`, `network_create`, `network_update`, `network_leave`, `network_add_space`, `network_pending_space`, `network_vote`, `network_invite`, `network_fork`, `network_join_remote`, `network_join_by_key`, `network_member_add`, `network_member_remove`, `network_introduction_accept`, `network_reread`, `network_member_admit`, `network_member_signing_key`, `network_reparent_self`, `network_member_adopt`, `network_member_revert_parent`, `space_set_network_precedence`, `update_space`, `space_rename`, `schema_update`, `save_space`, `space_reindex`, `space_reembed`, `space_rdf_rebuild`, `space_schema_convert`, `delete_space_data`) are **hidden** from `tools/list` and rejected with an error if called directly. Read-only tools (`help`, `recall`, `similar`, `filter`, `read_spill`, `space_stats`, `entity_type_stats`, `space_meta`, `list_spaces`, `read_file`, `list_dir`, `file_changes`, `graph_traverse`, `list_embed_jobs`, `list_forks`, `list_conflicts`, `get_conflict`, `list_link_violations`, `list_duplicates`, `list_contradictions`, `list_unconverted`, `space_schema_conversion`, `space_rdf_index`, `delete_entity_preview`, `ingest_status`, `network_peers`, `network_get`, `network_votes`, `network_vote_outcomes`, `network_sync_history`, `network_change_notes`, `space_schema_layers`, `schema_validate`) work normally. `import_rdf_status` is not among them: it asks `knowledge: write` (the rung of `import_rdf`, whose report it reads), so a read-only token is refused. `list_tokens` and `file_stamp_report` are read-only but **admin-gated** — see the admin-only note below. `network_peers` and `network_get` show only the networks the token may see.

**The personal-view tools are not `mutating` for this purpose:** `view_list`, `view_get`, `view_create`, `view_update`, `view_delete` and `view_copy` are owner-scoped, so a read-only token sees and may call them; `view_claim`, `view_orphans`, `view_purge_retired` and `view_migration` are admin tools. A read tool takes the caller's own view as `space`; a write, admin or schema tool never does. The rules are in [Personal views](06d-personal-views.md#over-mcp).
**A fork row is read-only to every ordinary write.** A record whose `forkOf` is set is an unresolved version of another record (listed by `list_forks`). `update_fact`, `update_entity`, `update_edge`, `update_chrono`, `graph_merge` and `save_bulk` refuse one with `409` (code `fork_row_read_only`; a batch naming one is refused whole), and `filter`, `query` and `recall` return it like any row: exclude the unchosen versions with `{ "forkOf": null }`. It changes only by `resolve_fork`, by a delete of its id, or by an arriving copy.

### Connecting

Ythril accepts MCP over one transport, and two ways to authenticate.

#### Transport

**Streamable HTTP** — a single stateless endpoint:

```http
POST /mcp
Authorization: Bearer <token>
Content-Type: application/json
Accept: application/json, text/event-stream
```

Each request is self-contained; no persistent connection or `sessionId` is needed. Works through standard HTTP proxies.
One request may carry several messages as a JSON array, at most 100; a longer one is refused with `400`.

> **The SSE transport was REMOVED in 4.0** (`GET /mcp` for the stream, `POST /mcp/messages?sessionId=…` for
> the calls). It is the MCP SDK's own legacy transport, and streamable HTTP was the recommended one
> throughout 3.x.
>
> Neither endpoint 404s: `GET /mcp` answers **405** with `Allow: POST`, and `POST /mcp/messages` answers
> **410 Gone**. Both bodies name the transport to use. An unauthenticated request still gets the **401**
> carrying the OAuth `WWW-Authenticate` header first, so browser-connector discovery is unchanged.
>
> Two things went with it. The `?token=` query parameter no longer authenticates **any** route — that
> exception existed only for SSE clients that could not set a header, and a token in a URL lands in access
> logs, proxy logs, browser history and `Referer`. And the `ythril_mcp_connections_active` metric is gone
> rather than pinned at zero: a stateless transport holds no connections, and a gauge reading 0 forever is a
> confidently wrong answer where an absent one is only a missing one. Count `ythril_tool_calls_total{door="mcp"}`
> instead.

#### Authentication

- **Static bearer token** — clients that let you set an `Authorization` header (Claude Desktop, Cursor, VS Code, custom scripts) simply send a Ythril PAT: `Authorization: Bearer ythril_…`. Nothing else is required.

- **OAuth 2.1** — browser-based connectors that cannot store a static header (e.g. the **claude.ai custom connector**) use the standard [MCP authorization flow](https://modelcontextprotocol.io/specification/basic/authorization) (OAuth 2.1 + PKCE + Dynamic Client Registration). Ythril is both the resource server and its own authorization server — **no external IdP is required**. See [MCP OAuth for browser connectors](#mcp-oauth-for-browser-connectors) below.

### MCP OAuth for browser connectors

When an OAuth client hits `/mcp` without a token, Ythril returns `401` with a `WWW-Authenticate: Bearer resource_metadata="…"` header that points at the RFC 9728 protected-resource metadata. The client then discovers the authorization server, registers itself (DCR), and drives the user through an authorization + consent step. On approval it receives a Ythril PAT as its OAuth access token.

**Configure the public URL.** OAuth metadata must advertise absolute, externally-reachable URLs. Set the instance's public base URL to your HTTPS address:

- `config.publicUrl` = `https://brain.example.com` (or the `PUBLIC_BASE_URL` env var, which takes precedence), then **restart** the server.
- The URL **must be HTTPS** for any non-loopback host (OAuth is refused otherwise, and only the static-bearer flow is offered — a warning is logged at startup). `http://localhost` / `http://127.0.0.1` are allowed for local testing.

Discovery + grant endpoints (mounted at the application root):

| Endpoint | Purpose |
|---|---|
| `GET /.well-known/oauth-protected-resource/mcp` | RFC 9728 protected-resource metadata |
| `GET /.well-known/oauth-authorization-server` | RFC 8414 authorization-server metadata |
| `POST /register` | RFC 7591 Dynamic Client Registration |
| `GET /authorize` | Authorization endpoint — renders the consent page |
| `POST /mcp-oauth/consent` | Consent submission (internal; posted to by the consent page) |
| `POST /token` | Token endpoint — exchanges an auth code (+ PKCE) for an access token |

**The consent step.** The user is shown a page asking them to paste a Ythril access token to approve the connection. The connector is then issued a **new** PAT with **the same permissions** (admin / space scope / read-only) as the token that approved it. That connector token is named `MCP connector: <client>` and can be revoked independently under **Settings → Tokens** (or `DELETE /api/tokens/:id`). Only someone who already holds a valid Ythril token can approve a connection — there is no way to gain access without one. A token made for one purpose cannot approve: a peer-bound token (a peer's sync credential) and a schema-library token are refused `403`, because the connector minted from them would carry their rights matrix without the peer binding and outlive the peer. A connector's own token, an operator's token and an admin token can approve as before (a connector approved by a connector keeps working; revoking the approving token does not revoke the connector it approved). The connector's record names the token that approved it (`approvedByTokenId`, local to this instance), so an operator can tell who approved it; an id that no longer resolves in `GET /api/tokens` means the approving token has since been revoked, and that connector deserves a look.

Connector tokens **expire** after `MCP_OAUTH_TOKEN_TTL_DAYS` (default 90 days) so an abandoned connector never leaves a permanent credential behind — the exchange advertises `expires_in`, and the connector re-runs consent when its token lapses. Re-consenting **rotates** the single token held for that client rather than appending a new one, so `config.json` does not grow with every reconnect, and the total connector-token count is capped. Set `MCP_OAUTH_TOKEN_TTL_DAYS=0` to opt out of expiry.

No refresh-token flow is used: when a connector token expires (see above), the connector simply re-runs the authorization + consent flow to mint a new one.

A re-consent mints a token with a **new id**, and a read spill belongs to the token id that made it — so the connector loses the spills its old token held and `read_spill` answers "not found" for them. Repeat the search. Nothing else is lost: a spill lives up to a day in any case.

**Connecting from claude.ai (or another browser connector).** End-to-end operator steps:

1. Set `config.publicUrl` (or the `PUBLIC_BASE_URL` env var) to your external HTTPS URL — e.g. `https://brain.example.com` — and **restart** the server. Confirm the startup log shows `MCP OAuth authorization server enabled (issuer https://…)` rather than the "OAuth disabled" warning.
2. Create (or copy) a Ythril access token with the scope you want the connector to have — an admin PAT for full access, or a space-scoped / read-only PAT to limit it. Get it from **Settings → Tokens**.
3. In claude.ai, go to **claude.ai → Settings → Connectors → Add custom connector** and enter the MCP URL: `https://brain.example.com/mcp`. Claude discovers the authorization server and opens Ythril's consent page.
4. On the consent page, paste the token from step 2 and click **Approve access**. Claude receives a new connector token and the connection goes live.
5. To disconnect later, revoke the `MCP connector: <client>` token under **Settings → Tokens** (revoking the token you pasted in step 2 does *not* disconnect it — the connector holds its own minted token).

> Clients that let you set a header directly (Claude Desktop, Cursor, VS Code) skip all of the above — just paste a `ythril_…` PAT into their MCP server config. No `publicUrl` or OAuth setup is required for them.

### Sending Tool Calls

One request per call, to the one endpoint:

```http
POST /mcp
Authorization: Bearer <token>
Content-Type: application/json
Accept: application/json, text/event-stream

{ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
  "params": { "name": "recall", "arguments": { "query": "…" } } }
```

The answer comes back as `application/json`, or as a single `text/event-stream` frame — the server chooses,
so accept both.

**Every array argument carries a `maxItems`** in the tool's `inputSchema` — `tags` 100, the `link*` fields 1 000,
inline `edges` 500, `deleteFields` 100, `edgeLabels` 100 — and it is the same bound the REST route enforces, read
from one place. A call past it is refused before the handler runs, naming the field. The whole list, and the few
quantities left open on purpose, is in [Request bounds](03-auth-and-limits.md).

### Telling "absent" from "your token cannot see it"

Two different situations look identical from outside: a tool that was never built, and a tool hidden from your
`tools/list` because your token is read-only or non-admin. One is a gap in the product; the other is a
permission. You should not have to ask which.

**Hidden by scope:** a mutating tool is omitted for a read-only token, and an admin tool for a non-admin. The
`help` tool's prose says outright when tools are being hidden from you and how many.

**Never built:** `help` returns a `structuredContent.restOnly` block listing every capability that exists over
REST and not yet over MCP — each with the route, the method, and *why* it is not a tool yet:

<!-- generated: rest-only -->

```json
{
  "restOnly": {
    "note": "These capabilities exist over REST and are NOT yet on MCP. Each row is a confirmed absence, not a permission you lack — a tool you cannot see because of your token is hidden from tools/list instead.",
    "capabilities": [
      {
        "capability": "a file's ORIGINAL BYTES",
        "mcpTool": null,
        "restEndpoint": "/api/files/:spaceId",
        "method": "GET",
        "why": "`read_file` returns EXTRACTED TEXT, which is the right answer for a document and the wrong one for a PNG, a zip or a signed PDF. There is no MCP route to the bytes at all, and the two are easy to mistake for each other because the text answer succeeds."
      },
      {
        "capability": "the MEDIA embedding queue",
        "mcpTool": null,
        "restEndpoint": "/api/brain/spaces/:spaceId/embedding-queue/media",
        "method": "GET",
        "why": "`list_embed_jobs` lists RECORD jobs. Media — images, audio, video — is a separate queue with its own failures, and it is priced `files: read` where the record queue is `knowledge: read`, so the two are not one capability wearing two paths. `retry_embed_media` can RETRY what an MCP caller cannot list."
      },
      {
        "capability": "the rights catalogue",
        "mcpTool": null,
        "restEndpoint": "/api/tokens/rights-catalog",
        "method": "GET",
        "why": "`help` publishes WHICH spaces you reach and where you administer, and then points at this REST URL for the definition of the rungs — so our own help text tells an MCP caller to leave MCP."
      },
      {
        "capability": "write ONE type schema",
        "mcpTool": null,
        "restEndpoint": "/api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName",
        "method": "PUT",
        "why": "MCP can only replace the WHOLE schema map, through `schema_update`. That needs `schema: admin` where this route needs `schema: write`, and it is a read-modify-write, so two agents editing different types can lose one of the edits. The narrow write has no tool."
      },
      {
        "capability": "the duplicates scan",
        "mcpTool": null,
        "restEndpoint": "/api/duplicates/scan",
        "method": "POST",
        "why": "waits on D-95: a scan can automerge entities without knowledge write"
      },
      {
        "capability": "the whole graph cloud of a space in one compact read",
        "mcpTool": null,
        "restEndpoint": "/api/brain/spaces/:spaceId/graph-cloud",
        "method": "GET",
        "why": "Built for the Graph tab to draw a whole space (D-97, Q-1070): ids, names and edges as index pairs, at about 2 MB for 20k records. An agent reads the same records and edges through `filter`, page by page with the fields it asks for; whether a whole-space answer of that size belongs in an agent's context is not decided, so no tool is built for it yet."
      }
    ]
  }
}
```

<!-- /generated: rest-only -->

The block above is what `help()` reports, generated from the same list; it is not typed here. Each row carries
`capability`, `mcpTool`, `restEndpoint`, `method` and `why`. `mcpTool` is `null` on every row by definition. A row
disappearing means the tool now exists — a gate fails if a row survives its own tool being built, so the list
cannot keep advertising a gap that has closed.

### Available Tools

> **After an instance upgrade, reconnect before concluding a tool is missing.** MCP negotiates the tool list
> **once, at session start**, and clients cache it. A session held open across an upgrade keeps reporting the
> tool surface of the version it connected to — so tools added by the new version are absent from the client's
> view while the server offers them normally. Nothing is wrong and nothing needs fixing; the session is stale,
> not the server.
>
> This is easy to misread, because every piece of evidence in front of you points the other way: the tool is
> genuinely not in your client's list, and the instance is genuinely on the new version. An operator running
> five instances hit exactly this on a 2.4.0 → 2.5.0 upgrade and came close to reporting that three tools had
> not shipped.
>
> **`help()` is the check.** It is generated server-side, per token, at call time — so it always describes what
> the instance offers *right now*, scoped to what your token may call. If `help()` lists a tool your client
> does not, the answer is to reconnect.

---

> **A TOKEN THAT REACHES EXACTLY ONE SPACE DOES NOT HAVE TO NAME IT.** Since 5.0, `space` is optional on
> every writing tool when the calling token's accessible-space list has one member — there is no other
> space the call could mean, so `save_fact({fact: "…"})` lands. The schema you are shown says so: `space`
> is absent from `required` for such a token, and present for every other.
>
> With **two or more** reachable spaces it stays required, because then the omission really is ambiguous
> and guessing would write into a space nobody named. The refusal lists the spaces you can choose between.
>
> **A READ is a different question.** `recall`, `filter` and `similar` treat an omitted `space` as *every
> space this token can reach* — an answer, not a default — and that is unchanged however many you have.
>
> This exists because a generic MCP client matches a tool by name and fills the parameters it recognises.
> It has no way to know we want a space, and a refused ingest in a harness that swallows its own errors
> looks like an empty corpus rather than a failed call.

| Tool | Description |
|---|---|
| `help` | Self-documenting system guide — the knowledge model, how to choose between `query` / `recall` / filtered recall, schema authoring, and the tools available to the calling token. Read-only, no `space` needed; scoped to the token so it never lists tools the token can't call. **Pass `query` to get only the matching sections** instead of the whole guide — a tool name returns just that tool's line, not the whole list. Matching is plain keyword (**all** words must appear) and **never semantic**, deliberately: `help` is the tool that must work when the embedder does not. A query matching nothing returns the **section index** rather than an empty answer, and `structuredContent.sections` always lists the ids and titles so a caller can see what there is to ask for |
| `list_spaces` | List accessible space IDs with purposes and entry counts (facts, entities, edges, chrono). A space whose count failed has no `counts`, and its id is in `countsIncomplete` beside `spaces` in the structured answer (absent when every count succeeded; [details](06-spaces-api.md)). Each space carries `unknownWriteFields: "refuse"` when this instance refuses unknown fields on it, and the key is absent when it warns. `purpose` is the space-level directive; `description` is returned alongside as its deprecated alias, always the same text |
| `save_fact` | Store a fact with optional tags, links (`linkEntities`, …) and labelled `edges`; `recall` finds a fact saved without waiting at once, by its text; `waitForEmbedding` (on create only, as on REST) answers once its vector is stored, which only `similar` and a later save's duplicate check need ([Brain API](04-brain-api.md#when-does-a-fact-become-searchable-waitforembedding)); a connection the space refuses stores nothing, the fact included |
| `update_fact` | Update an existing fact's fact, tags, links or `edges` (a refused one is a `schema_violation` and changes nothing), or delete specific fields via `deleteFields`; `suppressEmbeddings` retires it from semantic search |
| `delete_fact` | Delete a fact by ID. The edges this instance wrote that name it, at either end, go with it; with `strictLinkage` on, an edge that names it refuses the delete. Its unresolved versions (forks, rows whose `forkOf` names it) are deleted with it, each behind its own tombstone; one version alone can be deleted by its id, and the versions are listed in Review (`list_forks`). |
| `recall` | Semantic search across all knowledge types (facts, entities, edges, chrono entries, files). Searches the specified `space`; omit `space` to search across all accessible spaces |
| `filter` | Structured MongoDB filter query (read-only) — supports `facts`, `entities`, `edges`, `chrono`, `files` and `links`; `schemaVersion` (with `schemaChanged`) narrows a stamped collection to records by the [schema version](06a-schema-api.md#schema-versions) they carry; `type` answers the type, its equivalents and its subtypes, each member by its own schema, and `exactType: true` the type alone ([Asking for a type](06i-type-relations.md#asking-for-a-type)). Same fields as `POST /api/filter` ([Structured query](04d-brain-ops-api.md#structured-query-read-only)) |
| `similar` | Find entries with high vector similarity to an existing entry by ID — no re-embedding step. Provide `space` to scope to one space, or omit it to search across all accessible spaces (like `recall`). Supports `traverse` (graph expansion) and `projection` (field selection, applied recursively through `_graph`). **Returns JSON at every depth since 3.1.0** — it answered plain text at `traverse: 0` before, so a client written against that must be updated; the per-result shape is `recall`'s, plus a `source` naming the entry you asked about. Since 6.4 it carries `degraded`, as `recall` does, only when the matches may be incomplete (`index_not_ready`, `index_unavailable`: a collection's vector index could not answer; the other spaces and types still answer). The legacy `crossSpace` flag is deprecated — omit `space` instead |
| `read_spill` | Read the part of a `recall` or `similar` answer that did not fit — `remainder.spillId`, the matches past the budget, kept only with `remainderDump: true` (an older answer's `graphComplete.spillId` stays readable until it expires). `{id, skip?, maxChars?, maxBytes?, maxTokens?}`, no `space`, paged exactly like a search: whole items, `truncated`, `nextSkip`. **Only the token that ran the search can read it**, while it still holds knowledge read on every space whose records are inside; anyone else, an unknown id and an expired one get the same "not found". Lives up to one day and may be evicted earlier by the token's own newer spills. Nothing about a spill is written into any space. The REST half is `GET /api/brain/spills/:id` — see [Reading a spill](04a-recall-api.md#reading-a-spill-get-apibrainspillsid-and-mcp-read_spill) |
| `space_stats` | Return counts of facts, entities, edges, chrono entries, and files, and `embedQueue`, how much of the space is still waiting for its embedding |
| `entity_type_stats` | For exactly one entity type (`type`, at most 200 characters): how many entities it holds, how many fill each field (not null, '' or []), and the newest and last changed entity; per member through a view, with `truncated` naming any bound that cut a count short |
| `export_rdf` | The records of a space, or of your own personal view (one named graph per member you read), as Turtle, TriG, N-Quads or JSON-LD ([Exports](06f-exports.md)): `format` (default Turtle, TriG for several members), `edgeDetails` (`rdf12` or `reification`), pages by `limit` and the size budget continued with `after` / `nextAfter`. The document in the first text block; the summary (`records`, `complete` as the document's own `ythril:complete`, true on every page, `nextAfter` while records are left, `skippedValues`, `fileTriplesWithheld`, the budget) in the second and in `structuredContent`, declared by `outputSchema`. File statements need `files: read`. Two exports at once per instance, one per token (`429 rdf_export_busy`). Refuses `rdf_bad_format`, `rdf_format_not_acceptable`, `rdf_bad_edge_details`, `rdf_bad_after`, `rdf_bad_limit`, `rdf_bad_budget`, `rdf_not_enabled`, `rdf_base_conflict`, `rdf_unwritable`, `rdf_export_incomplete`. `knowledge: read`. Same as `GET /api/brain/spaces/:spaceId/export/rdf` with a page parameter (which also reads `Accept`); that route without one streams the whole export in one request, where the tool always pages |
| `sparql_query` | A SPARQL 1.1 query (SELECT, ASK, CONSTRUCT, DESCRIBE) over the records of a space, or of your own personal view (the default graph the union of the members you read, each member its own named graph) ([SPARQL API](04j-sparql-api.md)), read as the schema reads them: an edge label also under its inverse name, a symmetric label (and `owl:sameAs`, not transitive) from both ends, a type with its sub-types and equivalents ([what the schema adds](04j-sparql-api.md#what-the-schema-adds-to-a-query)): `query`, `limit` (lowers `sparql.maxResults`; an answer over it is refused, never cut), `default-graph-uri`, `named-graph-uri`, and the size ceilings `maxChars`, `maxBytes`, `maxTokens`, which admit whole rows only and spill the rest (`remainder`, read with `read_spill`). The answer body REST gives (SPARQL results JSON, or Turtle for a graph) in the first text block; the summary (`form`, `rows`, `returned`, `truncated`, the budget, `warnings`: `members_left_out`, `file_triples_withheld`) in the second and in `structuredContent`, declared by `outputSchema`. File statements need `files: read`. One query at a time per token, two per instance (`503 sparql_busy`). A SPARQL Update is refused here (`sparql_update_not_here`): change records with `sparql_update` below. Refuses every code the guide lists (`sparql_malformed`, `sparql_update_not_here`, `sparql_federation_refused`, `sparql_too_many_results`, `sparql_too_much_read`, `sparql_timeout`, ...). `knowledge: read`. Same as `GET` and `POST /api/brain/spaces/:spaceId/sparql` (which also read `Accept`) |
| `sparql_update` | A SPARQL 1.1 Update on one space, whole or not at all ([SPARQL Update](04j-sparql-api.md#sparql-update)): `update` (INSERT DATA, DELETE DATA, DELETE/INSERT ... WHERE, DELETE WHERE, several joined by `;`; at most 64 KiB), `using-graph-uri`, `using-named-graph-uri` (the space's own graph only). The statements become record writes by the write rules every door keeps and land in one transaction; a new subject is inserted under a new id. The counts (`inserted`, `converged`, `deleted` per kind, `recordsChanged`, `attempts`, `ids`, `statements`: `taken`, `noops`, `notTaken`, with `reasons` and `notTaken` naming what a warn-mode space dropped) in the second text block and in `structuredContent`, declared by `outputSchema`. A lost race runs the whole Update again, at most 3 times. Refuses `sparql_update_refused` (`reasons`, `refusals`), `sparql_update_referenced` (`backlinks`: no cascade), `sparql_update_conflict`, `sparql_too_many_changes` (past `sparql.maxRecordsChanged`), `sparql_graph_management_refused`, `sparql_not_an_update`, `write_group_outcome_unknown` (read back before sending it again), `sparql_update_cascade_incomplete` and `endpoint_removed` (landed, with the counts), and the query's text codes. One Update at a time per token; one that deletes is a destructive call. Marked mutating. `knowledge: write`. Same as `POST /api/brain/spaces/:spaceId/sparql/update` |
| `import_rdf` | An RDF document into a space, all or nothing ([Exports](06f-exports.md#rdf-import)): `document` (inline, up to the MCP body limit), `format` (required), `dryRun`, `blankNodes`, `sourceBase`, `sourceVocab`, `graphBase`, `schema` (`none`, `generate`, `expand`, `update`: build or extend the space's type schemas from the file's classes and shapes first, judge the data by them, and write them once from inside the import's act only when the data passes; needs `schema: write` besides, rules `schema: admin`), `from` (`declared`, `shacl`, `data`: `data` infers the schema from the records, each inferred term answered with its support and confidence in the report's `schema.inferred`, declared and stored terms always winning) and, with `data` only, `inferFunctional`, `inferMinSupport` (default 2) and `inferMinConfidence` (default 0). The report in the text block and in `structuredContent`: `status`, `kinds` (per kind `inserted`, `converged`), `reasons` with their statements, `reasonCount`, `notTaken`; `status: running` with `importId` when it runs on. While it lands the space takes no other write, no schema write an operator starts and no sync (a schema the network decided is applied). Refuses `rdf_import_refused` (with the report), `rdf_import_bad_param`, `rdf_import_several_graphs`, `rdf_import_busy`, `rdf_malformed`, `rdf_bound_exceeded`, `rdf_unsupported_format`, `rdf_not_enabled`, and with `schema` the schema door's `schema_rdf_rung`, `schema_rdf_networked` (with `proposed`), `schema_rdf_not_empty`, `schema_rdf_changed`, `schema_rdf_refused`; the REST door's upload pace refusals (`408`, `429`) never reach the tool, which takes its document inline. `knowledge: write`, for a dry run too. Same as `POST /api/brain/spaces/:spaceId/import/rdf` |
| `import_rdf_status` | What an RDF import of a space did or is doing: its report, kept seven days (`importId`). Refuses `rdf_import_not_found`. `knowledge: write`. Same as `GET /api/brain/spaces/:spaceId/import/rdf/:importId` |
| `space_meta` | Return the space's DECLARED schema, purpose, usage notes, stats, `needsReindex`, `unknownWriteFields` (`refuse` only), `reindexRun` ({running, remaining, failed}), `schemaFingerprint` (the SHA-256 of the schema's canonical text: the same schema is the same fingerprint on every instance; derived, and stripped when the meta is sent back), `typeHierarchy` (each related type's direct parents, direct children, equivalents and `disjointWith`, per kind, for a space that declares a type relation, and what the space ignores of its types and edge labels; derived and stripped likewise, [Asking for a type](06i-type-relations.md#asking-for-a-type)), `schemaSummary` (a short text of the declarations to read first: types with their direct parents, edge labels with their inverse name and flags, the fixed `sameAs`/`differentFrom` while RDF is on; derived and stripped likewise), `rdfBaseConflict` (the RDF base a network offers that the space did not take, for a caller who may read the network; derived and stripped likewise), and `actualSchema` — what the space really holds, in the declared schema's own format, so a type can be promoted into it. Absorbed `er_model` at 5.0. `reindexRun.running` is the field to poll after `space_reindex`, which returns as soon as the run starts; recall in the space refuses while `needsReindex` is true. Counts and `actualSchema` are current as of the last committed write, and cheap to read again. A schema-library type carries its `$ref` AND the entry's definition side by side; sent back as it came, the link is kept, and an edited field beside a `$ref` is a `400` naming it. **`resolve`** (default `true`, the same on REST `GET /api/spaces/:id/meta?resolve=`): `false` returns only the stored `{ $ref }` |
| `save_entity` | Create or update a named entity (with optional properties and labelled `edges` to records that already exist; a refused edge stores nothing, the entity included); `waitForEmbedding` on create only, as on REST |
| `update_entity` | Update an existing entity by ID (name, type, description, tags, properties, `edges`, `suppressEmbeddings`); supports `deleteFields` for field removal |
| `delete_entity` | Delete an entity by ID. Its unresolved versions go with it, each behind its own tombstone, and a record that names one of them (an edge end, a link target) counts for the `strictLinkage` refusal and for `delete_entity_preview`. Refused when the space has `strictLinkage` and another record still references it — the same rule the REST route enforces. Face labels are unlabelled rather than blocking. With `cascadeToken` (from `delete_entity_preview`) it removes the blocking edges too, a chunk at a time with each chunk's delete and tombstones in one transaction, then the entity; a fact, chrono entry or file that still names the entity refuses the cascade before anything is removed |
| `delete_entity_preview` | What deleting an entity would remove, and the token that lets you do it. Reads only. `delete_entity` takes that token as `cascadeToken` and refuses it if the list has changed since — so a record created after you looked cannot be deleted by a decision taken before it existed |
| `graph_merge` | Merge two entities — relink all references and resolve per-property conflicts, in one transaction. An unresolved conflict plan comes back as an error result (`422` on `POST /api/graph_merge`; the REST merge route answers the same plan `409`). Refused before anything is written: `422 merge_too_large` past the merge bound — the absorbed entity's edges, links and face labels together, stated in [04b](04b-graph-api.md#merge-two-entities) — with `relinks` and `bound` in `structuredContent`; `422 source-addresses-over-bound` when the two entities' source addresses together pass the 8 a record keeps (`count` and `bound` in `structuredContent`; nothing is trimmed), `400` when the merged survivor would break a `strict` space's schema, with the standard refusal body (a key the merge brings in from the absorbed entity that the survivor lacks is what it names) |
| `save_edge` | Create or update a directed relationship. A write under a declared inverse name (`ownedBy` of `owns`), or a symmetric label written backwards, is stored as the one declared edge and answers `normalisedFrom` ([Edge Labels Read From Both Ends](06h-edge-label-readings.md)). `validFrom` / `validUntil` say the period it holds for, `[validFrom, validUntil)`, stored as UTC instants; a period that ends before it starts is refused naming both ([The period an edge holds for](04f-write-semantics.md#the-period-an-edge-holds-for)) |
| `update_edge` | Update an existing edge by ID (label, type, weight, `validFrom`, `validUntil`, description, tags, properties, `suppressEmbeddings`); supports `deleteFields` for field removal, which opens a period again. A relabel onto an inverse name stores the declared edge, ends swapped, and answers `normalisedFrom` |
| `delete_edge` | Delete an edge by ID. Its unresolved versions (forks, rows whose `forkOf` names it) are deleted with it, each behind its own tombstone; one version alone can be deleted by its id, and the versions are listed in Review (`list_forks`). |
| `save_link` | Record that one record CONCERNS another — a fact about an entity, a file about a chrono entry. Six classes, no label and no weight: an edge says how two things relate, a link says only that one is about the other. The id is derived from the connection, so re-running it is a no-op |
| `delete_link` | Remove one link by ID. Clears the array entry too, so nothing is left claiming the connection |
| `graph_traverse` | BFS graph traversal — follow edges from a starting entity up to `maxDepth` hops. Chrono entries referencing a reached node come back too, marked `kind: "chrono"` (`includeChrono: false` for entity-only); `includeMemories: true` reaches facts the same way (opt-in — they are numerous and count against `limit`); `includeFiles: true` reaches files, returning **file meta only** — path, description, tags, never passage text, and one node per file rather than per chunk; `includeEdges: false` drops the edge list from the answer without changing the walk. `edgeLabels` and `direction` read a declared inverse name or symmetric label from both ends of the one stored edge, answered under the asked name with `storedAs`, and a label's declared sub-labels and equivalent labels (`subLabelOf`, `equivalentLabel`) too, each edge answered under its own stored label; asking only transitive labels with no `maxDepth` walks to 10 hops and answers `transitiveDepth: true`. It follows only the edges whose period holds at `asOf` or overlaps `validBetween`, and with neither, as of now, so an ended relationship is not walked; `validity: "any"` follows every period ([An edge read at a moment](04f-write-semantics.md#an-edge-read-at-a-moment)); recall's `traverse` object takes the same three |
| `save_chrono` | Create a chrono entry (the five built-in types, or the space's own declared chrono types, which replace them); takes labelled `edges` like `save_entity`, and a refused one stores nothing; `waitForEmbedding` on create only, as on REST |
| `update_chrono` | Update an existing chrono entry, including `edges` (upserted) and `suppressEmbeddings`. Requires at least one field beyond `id` |
| `delete_chrono` | Delete a chrono entry by ID. The edges this instance wrote that name it, at either end, go with it; with `strictLinkage` on, an edge that names it refuses the delete. Its unresolved versions (forks, rows whose `forkOf` names it) are deleted with it, each behind its own tombstone; one version alone can be deleted by its id, and the versions are listed in Review (`list_forks`). |
| `save_bulk` | Batch-upsert facts, entities, edges, and/or chrono entries in a single call (schema-validated; a refused item carries the refusal body as `violation` beside its `reason`). A chrono item takes `recurrence`. Each item's unknown fields are answered by the space's setting, one row per item. Where a storage limit has no room for the whole batch the call is refused before anything is written, as an error result (REST answers `507`). An item over 10 MiB as JSON is refused as an item |
| `ingest` | Turn a conversation into records — entities, claims, dated events, edges and transcripts. Answers at once with a `runId`; each list of an `extraction` has a size limit, stated in the schema, and a request past one is refused naming it; see [Ingest API](04i-ingest-api.md) |
| `ingest_status` | Read an ingest run: its phase, what it wrote, what it dropped and why |
| `read_file` | Read a text file from the space file store, **a window at a time**: whole paragraphs from `markdownSkip` (a character offset) that fit the answer budget (`maxChars` / `maxBytes` / `maxTokens`, 25 000 characters by default, across both carriages); `truncated` and `markdownNextSkip` say where the next window starts, and the windows join into the file exactly; a window that was cut also carries `budgetBoundBy`, the size parameter(s) whose ceiling stopped it (`maxChars`, `maxTokens` and/or `maxBytes`, named by the rule every budgeted answer uses; non-ASCII text reaches a byte ceiling before a character one), and the key is absent when the window was not cut. A paragraph larger than the budget is split at a line break: unlike the row-paging tools (`filter`, `schema_validate`, `recall`, `read_spill`), which return their first row whole even above the ceiling, the first paragraph of a window is split at the ceiling, so a window never exceeds it, and the window continues at `markdownNextSkip` (not `nextSkip`). The same two parameters page the converted Markdown on `GET …/files/extract`, whose chunk and image listing it also takes: `limit`, `skip`, `imagesLimit` and `imagesSkip` (the route's defaults and ceilings, a bad `imagesLimit`/`imagesSkip` refused in its words) add `chunks`, `chunkTotal`, `limit`, `skip`, `images`, `imagesTotal`, `imagesTruncated` and `imagesNextSkip` to the answer, the chunk page held to the same budget in whole chunks (`chunksTruncated`, `chunksNextSkip` when cut); with none of the four stated the answer is the text window alone. It returned the whole file, twice over, until 5.x. Only the window is held in memory, however large the file (`markdownChars` is counted while the file streams, so time per page stays proportional to the file's size while memory does not). Encryption at rest is invisible to it; a stored file this instance cannot decrypt is an error naming the file and the reason — the same refusal the REST download gives — never "not found" and never ciphertext. A file system that fails while it reads answers `500` `file_system_fault`, never "not found". A spill's deprecated `path` (`_tmp/graph-<spillId>.json`, `_tmp/results-<spillId>.json`) is read from the spill store for the token that made it, under `read_spill`'s rule, until the next major; use `read_spill` |
| `write_file` | Write a file to the space file store, as text or as bytes. `content` is UTF-8 text by default; set `encoding: "base64"` for an image, a PDF or anything else that is not text, and base64 that is not base64 is refused rather than decoded as far as it goes. **The ceiling is the request, not the file store:** a tool call arrives as one JSON body capped at 10 MB and base64 costs a third more than the bytes it carries, so about 7 MB of file fits — larger goes through [`POST /api/files/:spaceId`](05-files-api.md), which takes a raw body and supports chunked upload. Optional `description` and `tags` are stored as metadata, and `properties` too; on a rewrite `description` and `tags` replace the stored ones and `properties` are **merged** over them (remove a key with `update_file_meta` `deleteFields`). **A peer-bound token (a peer's sync credential) cannot call it:** the call is refused `403` and the tool is not offered in that token's `tools/list`; a peer delivers files through the sync door |
| `file_changes` | What changed in a space's files since a cursor, in position order: `{ items, nextCursor, through, head }`, each item `{ path, sha256, sizeBytes, updatedAt, deleted }` (a deleted one `{ path, deleted: true, updatedAt }`). No cursor lists every file and ends with a cursor; a cursor older than the kept history is refused with `code: "cursor_expired"` (start again with no cursor), a foreign or malformed one `invalid_cursor`. Takes `cursor`, `prefix`, `limit` (1–1000). A view id is not accepted; a peer-bound token is refused. Same as `GET /api/files/:spaceId/changes` ([Files](05-files-api.md#file-change-feed)) |
| `list_dir` | List directory contents. A directory that does not exist is an empty listing; a file system that fails answers `500` `file_system_fault`, never an empty listing. On a personal view the members are merged by name, the first member winning a collision. It reads no file metadata (no status, tags or folder sizes), so it has no `metadataIncomplete` to carry; the REST listing does ([Files](05-files-api.md#list-directory)) |
| `delete_file` | Delete a file, or a whole directory tree when `confirm` is `true`. Without `confirm` a directory is refused `422` (`code: "confirm_required"`) and nothing is deleted; the space root is never deleted (`400`, `code: "space_root_refused"`); a `confirm` that is not a boolean is `400`. **A token with `files: write` can delete a directory tree, as on REST.** A directory delete removes every file under it and everything derived from each, writes a tombstone per file, and is completed by repeating the call with `confirm: true` if it was interrupted. The delete also removes the links this instance wrote from each file and from its derived records, with a link tombstone each; a link another instance wrote stays with it. The edges this instance wrote that name such a file, at either end, go the same way. A `file.deleted` webhook fires for the file, and a directory delete fires one for each file it removed (never for a sidecar, a derived record or a file an earlier delete flagged), each announced at most once. Same as [`DELETE /api/files/:spaceId`](05-files-api.md#delete-a-file) |
| `list_tokens` | List the instance API tokens — names, prefixes, expiry, last use and the address it came from (`lastUsed`, `lastUsedIp`: the last address only), rights. **Admin only**, so the addresses are an instance administrator's to read. Never includes a secret or its hash |
| `file_stamp_report` | Report which file rows of a space this instance **likely stamped with its own author and seq** when it pulled the file from a peer, with the evidence for each. **Admin only; report only** — it changes no file row, counter or space collection, and records one audit entry (`file.stamps.reported`). It reads the file feed of each peer holding the space (no path is sent). `limit` (1–5000, default 1000) and `after` (a path cursor, at most 1024 characters) page the answer. Shares the five-a-minute heavy-call budget per token; `409` while a report for the space is running. Same as [`POST /api/spaces/:id/file-stamp-report`](06-spaces-api.md) |
| `retry_embed_file` | Re-queue a file whose embedding failed or was skipped, and **re-convert** it: its passages are made again from the file at the embedder's current input ceiling (`embedding.maxInputBytes`). It is the cure for a passage `list_embed_jobs` reports as larger than the embedder accepts, and it works on a file that completed. The retry is a whole new run (nothing a deferral carried over). Returns `processing` unchanged when the worker already holds it |
| `list_embed_jobs` | List brain records whose embedding is pending, processing or **failed**, with `attempts` and `lastError` for each, plus counts. A job the embedder refused as too large (HTTP 413), and a stored file passage larger than the embedder accepts, reach `attempts` at its maximum at once (the passage's `lastError` names its bytes and the ceiling and says how to re-convert its file). This is how you tell *"the record is missing"* from *"the record has no vector yet"*: a record with an unfinished job is stored but not yet findable by `recall`/`query`. Filter with `status`; omit it for the whole backlog. Read-only, so a `readOnly` token can still diagnose a stalled queue |
| `update_file_meta` | Change a file record's description, tags, properties or links **without resending the file**. `write_file` can set those fields but only alongside new content. Only the fields you pass are touched; under strict linkage every id must resolve. `linkFiles` is not a field of this tool: it is named as an unknown argument. Same as [`PATCH /api/brain/spaces/:spaceId/files`](04d-brain-ops-api.md) |
| `retry_embed_media` | Re-queue **every** failed media job in the space at once — the recovery path after an extractor, vision or speech model outage (a file whose run found the embedder unavailable is not failed: it waits, and needs no retry). Each is a whole new run. Returns the count reset. A personal view id is refused as a missing space (`404`): it is a write, so name the member space. Same as [`POST /embedding-queue/media/retry-failed`](04d-brain-ops-api.md) |
| `retry_embed_record` | Re-queue ONE brain record whose embedding failed, by `recordType` + `recordId` from `list_embed_jobs`. Resets the job to pending and clears its attempt count and last error. Returns `processing` unchanged when the worker already holds it. For files use `retry_embed_file` — that re-runs the media pipeline, this only re-embeds |
| `list_forks` | `{ space, limit?, skip? }`: the forks of a space, of every kind (`kind` `fact`, `entity`, `chrono` or `edge`): records that two instances wrote differently at one version, which sync kept both of. Rows `{ kind, space, forkId, parentId, fork, parent, orphaned, edgeCount, linkCount, siblings, resolvedElsewhere, fromName?, toName? }`, newest first (an edge fork's endpoint names in `fromName`/`toName`); `parent` is `null` and `orphaned` is `true` for a fork whose parent is gone (listed, not hidden). `resolvedElsewhere` lists (each by `by`, with `byLabel` when this instance knows the name) the instances that already resolved their own copy of the fork behind a tombstone this instance declined, so the decision is still owed here. The answer adds `total`, `skip`, `limit`, `maxForksPerRecord`, `counts` per kind (with `counts.resolvedElsewhere`) and `kinds` (the fields each kind compares and its main field). `kind` optionally narrows the page (a record at that many forks drops the next differing copy). Through a personal view it reads every member you may read; `space` names the member a row lives in, which is the space to resolve it in. `limit` is 1 to 200 and a value outside it is refused, not served smaller. Read-only. Same as [`GET /api/brain/spaces/:spaceId/forks`](04-brain-api.md#forks-list-them-and-keep-one-side) |
| `resolve_fork` | `{ space, kind, forkId, keep, ifMatchSeq, ifMatchParentSeq }`, all required, with `keep` `'fork'` or `'parent'`: keep one version of the record. The kept side's WHOLE body (every authored field of the kind, a field the kept side lacks removed) is validated against the record type's schema and written on the parent as a new edit above both versions, the fork is deleted behind a tombstone this instance issues, and every edge and link that named the fork is pointed at the parent. `ifMatchSeq` is the fork's `seq` and `ifMatchParentSeq` the parent's as listed (`0` only for an orphan, whose parent is gone): a version that moved since is `409`. For an orphan, `keep: 'parent'` lets the deletion stand and `keep: 'fork'` makes the fork the record. The removal is this instance's: another instance whose deletion rules do not accept it lists the fork as resolved elsewhere. `404` for an id not stored, `409` for a record that is not a fork or does not derive from its parent, `422` when the type's schema refuses the body that would be kept (the schema's own sentence, nothing written), `400` for a missing parameter or any other `keep`: the same sentences as `POST /api/brain/spaces/:spaceId/forks/:forkId/resolve`. A personal view id is refused as a missing space. Same as [that route](04-brain-api.md#forks-list-them-and-keep-one-side) |
| `list_conflicts` | `{ space?, limit? }`: the unresolved sync conflicts of every space you may read the data-quality queue of (`dataQuality: read`), or of the one `space` named (a space you may not read the queue of, or cannot reach, is `403`). Answers `{ conflicts, returned, truncated, total }` as [`GET /api/conflicts`](10-mfa-and-conflicts.md#list-conflicts), holding the rows to the answer budget (25 000 characters: whole rows, `truncated` when fewer than `total`); the route's `spaceId` is the tool's `space`. Read-only |
| `get_conflict` | `{ id }`: one conflict where you may read its space's queue; `404` otherwise. Same as `GET /api/conflicts/:id`. Read-only |
| `resolve_conflict` | `{ id, action, rename?, targetSpaceId? }`: resolve one sync conflict (`keep-local`, `keep-incoming`, `keep-both`, `save-to-space`). Needs `dataQuality: write` **and** `files: write` in the conflict's space, for every action; without either the conflict is `404` and nothing changes. A save also needs `files: write` in the target (`403`). A row stands for every copy one peer sent of one file; an older copy that cannot be handled is answered `{ status: "partial", olderFailed: [{ path, error }] }`, and the row stays open with just that copy. Same as [`POST /api/conflicts/:id/resolve`](10-mfa-and-conflicts.md#resolve-a-conflict) |
| `bulk_resolve_conflicts` | `{ ids, action, rename?, targetSpaceId? }`: up to 2 000 conflicts holding up to 2 000 copies in all (more is `400` before any file is touched, its text ending `(too_many_copies)`), with one action, under the same rights; an older copy that cannot be handled is an entry in `failed` with its `path`, and its id is not counted resolved; each conflict that cannot be resolved is its own entry in `failed` (`404` for one you may not change). Answers `{ resolved, failed }`; the text names the counts and the first 20 failures, `structuredContent` as many entries as fit the answer budget (25 000 characters: `failedTotal` counts every failure and `failedTruncated` says some are not listed). Same as `POST /api/conflicts/bulk-resolve` |
| `list_link_violations` | `{ skip? }`: the link violations of every space you may read the queue of, newest first, `{ violations, returned, truncated }`; the page holds as many whole rows as fit the answer budget, so read on with `skip` past the `returned` rows. Same as `GET /api/conflicts/link-violations`. Read-only |
| `delete_link_violation` | `{ id }`: dismiss one link violation where you hold `dataQuality: write`. Answers `{ dismissed: 1 }` (the route answers `204` with no body); `404` when not found. Same as `DELETE /api/conflicts/link-violations/:id` |
| `clear_link_violations` | `{}`: dismiss every link violation of every space where you hold `dataQuality: write`. Answers `{ dismissed }`. Same as `DELETE /api/conflicts/link-violations` |
| `list_duplicates` | `{ space?, status?, limit?, skip? }`: the near-duplicate pairs of the spaces you may read the queue of, paged as [`GET /api/duplicates`](14-duplicates-and-webhooks.md#candidate-review-api); a named `space` you may not read the queue of is `403`. Read-only |
| `merge_duplicate` | `{ id }`: merge an entity pair losslessly. Needs `dataQuality: write` **and** `knowledge: write` in the pair's space (`404` otherwise, nothing merged). Same as `POST /api/duplicates/:id/merge`. The scan has no tool yet: `POST /api/duplicates/scan` waits on a decision, since a scan can merge entities under the space's automerge rule |
| `dismiss_duplicate` | `{ id }`: mark a pair not a duplicate (`dataQuality: write`). Same as `POST /api/duplicates/:id/dismiss` |
| `reopen_duplicate` | `{ id }`: put a dismissed pair back on the open list (`dataQuality: write`). Same as `POST /api/duplicates/:id/reopen` |
| `list_contradictions` | `{ space?, status?, limit?, skip? }`: the contradiction queue of the spaces you may read it in, paged as [`GET /api/contradictions`](14-duplicates-and-webhooks.md#contradictions-api); the record summaries only where you may read knowledge. A named `space` you may not read the queue of is `403`. Read-only |
| `scan_contradictions` | `{ space? }`: run the sweep now over the spaces where you hold `dataQuality: write`. A named space where you do not hold it is scanned not at all: `200` with `scannedSpaces: 0`. A personal token on an instance that asks a second factor is `403` (use the route). Same as `POST /api/contradictions/scan` |
| `resolve_contradiction` | `{ id, resolution, winner? }`: record how a contradiction was settled. Needs `dataQuality: write` **and** `knowledge: write` in the pair's space (`404` otherwise, nothing written). Same as [`POST /api/contradictions/:id/resolve`](14-duplicates-and-webhooks.md#contradictions-api) |
| `dismiss_contradiction` | `{ id }`: dismiss a contradiction (`dataQuality: write`). One an unfinished resolve had claimed also needs `knowledge: write`, since the dismiss undoes what the claim wrote: without it, `404` and nothing changes. Same as `POST /api/contradictions/:id/dismiss` |
| `reopen_contradiction` | `{ id }`: bring a dismissed contradiction back, under the same rights as `dismiss_contradiction`. Same as `POST /api/contradictions/:id/reopen` |
| `create_dir` | Create a directory |
| `move_file` | Move or rename a file/directory. **A move never replaces anything:** if a file, a folder or a file's record already stands at `dst` the call is refused `409` with `code: "destination_exists"` and nothing changes; to replace, delete the destination first (`delete_file`, which deletes it on every instance it is replicated to). A name that only a deleted file's audit record holds is free. Missing parents of `dst` are created. The edges that name a moved file follow it, and one this instance wrote gets a new id. Same as [`PATCH /api/files/:spaceId`](05-files-api.md#move--rename) |
| `update_space` | Update space label, purpose and `unknownWriteFields` (`warn` or `refuse`: this instance's answer to an unknown field on this space, never shared with a network) (admin only). In a networked space a purpose change opens a meta vote rather than applying at once, and a space in more than one network answers `layers` as `schema_update` does |
| `space_rename` | Rename a space: its collections, files and token rights move to `newId`, and every network carrying it keeps syncing it under the network's name for it. Instance-admin or administering the space. Same answer and refusals as `PATCH /api/spaces/:id/rename`, including `409` with `code: space_name_in_use`, `409` with `code: space_being_restored` or `space_being_migrated` at once while such an act stands, and `503` with `code: space_still_being_removed` (`retryable: true`) when `newId` is the id of a space deleted a moment ago whose search-index drop is still running. A connection opened before the rename lists the old id until it reconnects |
| `space_reindex` | Re-embed every record in a space with the currently configured embedding model (`knowledge: admin` on the space, as `space_reembed`; on an instance with MFA on a personal token is refused `403`, as MCP cannot present the code: use the REST route or the web app) — the recovery path after changing embedder, model, dimensions or prefix scheme. Every record is rebuilt, document passages and media captions included, even when its text is unchanged. Returns as soon as the run STARTS: the records are queued and rebuilt in the background behind local writes, so poll `space_meta` until `reindexRun.running` is false rather than waiting on the call. A space with a run going refuses a second one (409); any other space starts. A personal view id answers as a missing space (`404`) before any work is queued, as on REST: a view holds no index, so reindex its member spaces by their own ids |
| `space_reembed` | Queue an embedding job for every record in a space that the embedding worker would change — the way back from `suppressEmbeddings`, and the repair after an embedding run stopped partway (`knowledge: admin` on the space; on an instance with MFA on a personal token is refused `403`, as MCP cannot present the code: use the REST route or the web app). Owed: a record with no vector (none stored, or a stored `null` or empty list) that is not suppressed; a record whose stored text is not its current text (`stale`: an update whose job was lost keeps the vector and lexical text of its previous content); a suppressed record whose lexical text is missing or old, or an orphan or suppressed record that still holds a vector (its job removes it); a derived record with no text that still holds a vector or text (its job clears them); and a record whose text cannot be built because a field has the wrong type, which is owed on every call (its job fails and `list_embed_jobs` shows it). Each record is counted once: in `enqueued`, `remaining` or `skippedSuppressed`. Finding them reads every record of the space once per call. A personal view id answers as a missing space (`404`) before any work, as on REST. **Not `space_reindex`:** that one re-embeds EVERY record and returns as soon as the job starts; this touches only the owed records above, is awaited, and the counts it returns (`enqueued`, `skippedSuppressed`, `stale`, `byKind`, `remaining`, `truncated`) are the answer. Bounded by `limit` (what is queued, not what is read); `truncated: true` means call again |
| `space_rdf_rebuild` | Rebuild one space's SPARQL triple index from its records (knowledge `admin` on the space). Returns `{status: "started" \| "running", spaceId}` once the rebuild has started; it runs in the background and SPARQL queries of the space read its records meanwhile. Poll `space_rdf_index`. A space with RDF off is refused `409 rdf_off`, and one that another instance is rebuilding `409 rebuild_busy`. See [SPARQL API](04j-sparql-api.md#the-triple-index-and-when-a-query-reads-the-records) |
| `space_rdf_index` | The state of one space's SPARQL triple index (knowledge `read`): `status` (`ready`, `catching-up`, `stale`, `absent`), `buildId`, `appliedPos`, `rebuilding` |
| `save_space` | Create a space — needs the `createSpaces` right or instance admin, and the creating token becomes its administrator. The id is derived from the label when omitted. A new space is seeded `validationMode: strict` + `strictLinkage: true` unless `meta` says otherwise (`meta` takes what `schema_update` takes: type schemas, `rules`, `stampSkew`, …); the pre-6.0 grouping argument is refused by name, pointing at `view_create`. **`faceDescriptorDims` is create-only and permanent** — 128 for MobileFaceNet-class models, 512 for ArcFace / AdaFace / FaceNet / EdgeFace. Same refusals as `POST /api/spaces`, including `422` for a missing schema-library `$ref` and `409` when the id is taken, and `503` (`structuredContent` `{ outcome: "retry", code: "space_still_being_removed", retryable: true }`) when the id belongs to a space deleted a moment ago whose search-index drop is still running: nothing was written, call again in a few seconds |
| `schema_update` | Write the space's type schemas and its other meta fields — `validationMode`, `strictLinkage`, `purpose`, `usageNotes`, `suppressEmbeddings`, `whenDuePasses`, `stampSkew` and `rules` (needs `schema` `admin` on the space). `rules` (space) and a type's own `rules` are CEL [rules](06a-schema-api.md#rules): replaced whole with their owner, refused when saved if the instance could not apply one, limits stated on the parameter. A space in more than one network answers `layers` (`applied` / `vote_pending` per network), and a write of a key older members refuse (`stampSkew`, `rules`) answers success plus a `warnings` row naming the members behind it. **Merges** by default: types you do not name are preserved. Naming a type replaces its whole definition in the layer written (a network's composed type still unions layers), so send the complete type as `space_meta` returned it plus your addition. This door has no `If-Match`, so the write is last-writer-wins: read `space_meta` again after it; `PATCH /api/spaces/:id` with `If-Match` is the guarded path. `typeSchemasMode: "replace"` makes the payload authoritative, which is the only way to DELETE a type. `targetNetwork` proposes the edit to ONE network as that network's definition instead (F-39.5), as on `PATCH`. `convertRecords` says what happens to the records already stored (`{}` stamps what conforms, `steps` rename a property, map an enum, rename or split a type; needs a schema change beside it and pays the price of `space_schema_convert`, which starts the same rewrite: `knowledge` `admin`, the space's admin right and its heavy-call allowance, `403` `space_admin_required` and `429` `schema_convert_rate_limited`): a step the schema cannot honour refuses the whole save (`400` `bad_conversion_step`, with `step` the index), as on `PATCH` ([`convertRecords`](06a-schema-api.md#saying-what-happens-to-the-records-already-stored-convertrecords)). The answer's `convert` says what became of the run (`started`, `after_vote`, `nothing` or `not_started` with the reason). A usual unit changed to one of its kind converts instead of being refused: the save adds the step `stampUnit`, `convert.unitStamps` names each with the records it keeps (and `outOfBounds`, the records whose value breaks the new bounds, with a `unit_stamp_leaves_bounds` row in `warnings`), and the text says `412 Product records keep what they say: their weight is written as kg before the usual unit becomes g.` ([changing a usual unit](06g-languages-and-quantities.md#changing-a-usual-unit)). A rewrite is a new version of the record: it moves to the top of lists sorted by change date and replicates to every peer, and on a networked space the run first asks each peer it pulls from for one sync, waiting for none that does not answer, so a copy another member already converted is not rewritten here ([Converting Records](06e-converting-records.md)). Same refusals as `PATCH /api/spaces/:id`, including `422` for a `$ref` to a schema-library entry that does not exist, and `422` `type_relation_refused` for type relations that contradict (its `structuredContent` carries `code` and `causes.relations`, [Type relations](06i-type-relations.md#what-a-save-refuses)). In a networked space it opens a meta vote rather than applying at once |
| `delete_space_data` | Wipe all or specific collection types from the space. Needs the **space-admin** grant on the space named (or instance admin), and `confirm: true`. Throttled to five calls a minute per token, on both doors. On a networked space the answer is a vote: `data.status` is `wiped` when this instance's own yes passed it, `vote_pending` while it is open, or `passed` with `queued: true` while this instance's change runs. Retrying while the vote is open is safe. A typed wipe refuses writes of its own types only. If the vote passed and the change failed during the call, the answer is `isError: true` with `data.status: "passed"` and the rounds: do not retry, the instance retries the change itself. A wipe no vote decided (a space in no network, or a subscriber's own copy) answers `data.queued: true` with no `data.status` while it runs, and fails with `data.code: "space_act_failed"` and no `data.status` or rounds: the same rule, do not retry |
| `view_list` | List YOUR personal views — a view is a named read lens over spaces you read, id `@<name>`, owned by your token alone. Each answers `members` (what it lists) and `readable` (the ones you read now). Visible to every token with a rights matrix, a read-only one included. Same as `GET /api/views`; see [Personal views](06d-personal-views.md) |
| `view_get` | Read one of YOUR views by `view` (`@team`). A view of another token is "not found", as an id that never existed. Same as `GET /api/views/:id` |
| `view_create` | Create a personal view: `name` (1–40 of `a-z`, `0-9`, `-`, unique per token) and `members` (space ids you read, or `["*"]`; at most 1 000), and optionally `sparql` (`{ "query": "<a SPARQL CONSTRUCT>" }`: the RDF doors read the view as that query's statements and every other tool refuses it `409 view_is_construct`; see [Personal views](06d-personal-views.md#a-view-defined-by-a-sparql-construct)). At most 50 views per token; a token bound to a peer instance cannot own one. Notifies `tools/list` changed. Same as `POST /api/views` |
| `view_update` | Rename, change the members of, and/or set or remove (`sparql: null`) the SPARQL CONSTRUCT of one of YOUR views; send only what changes. Notifies `tools/list` changed. Same as `PATCH /api/views/:id` |
| `view_delete` | Delete one of YOUR views. Only the view goes; its member spaces and their data are untouched. Notifies `tools/list` changed. Same as `DELETE /api/views/:id` |
| `view_copy` | Give a token you may manage a COPY of one of your views (`view`, `toTokenId`, `fromTokenId?`); the copy keeps only the members that token reads, and repeating it refreshes the earlier copy. Where REST would ask for MFA step-up it answers `403` `view_copy_needs_mfa`: "needs MFA step-up; use the web UI". Same as `POST /api/views/:id/copy` |
| `view_orphans` | **Instance admin.** Count the views whose owner holds no token, per owner kind, and list the migrated definitions nobody has claimed. Same as `GET /api/admin/views/orphans` |
| `view_claim` | **Instance admin.** Take an unclaimed migrated view as your own (`name`). Same as `POST /api/admin/views/claim` |
| `view_purge_retired` | **Instance admin.** Drop what a retired space id still holds and release the id (`id`, and `confirmOidcClaims` while OIDC maps spaces from a claim). Same as `POST /api/admin/views/retired/:id/purge` |
| `view_migration` | **Instance admin.** What the 6.0 upgrade did: the ids converted, the networks that lost one, the unclaimed definitions and the retired ids still reserved. Same as `GET /api/admin/views/migration` |
| `network_peers` | List the peers of the networks you may see — `networks: read` on every space a network carries, or administering every one. A space can be `held` (a deletion or wipe is being applied on one side) or declined by the member; neither moves `consecutiveFailures`, and the network's sync history lists them. Each row carries `declinedSpaces` and, where the member gave a reason, `declineReasons` (`not-carried`, `waiting` or `unknown`, with `since` and `askedAt`); a declined space without a reason is one the member left. |
| `network_get` | Read one network you may see: type, spaces, members with their sync state and version verdict, settings, `ownYesCarries` (true when this instance's own yes passes a round here without another member's vote), `owedSpaceActs` (instance administrators only, the space changes decided here and not yet finished), and `myRole` — what this instance is in it and which members that role acts on. A network you may not see is "not found" |
| `network_create` | Create a network carrying one or more of your spaces — `networks: write`, or administering, on every one. Same parameters and refusals as `POST /api/networks` |
| `network_update` | Change a network's label, schedule or signed-vote mode — `networks: admin` on every space it carries. Same as `PATCH /api/networks/:id` |
| `network_leave` | Leave a network: peers are told, credentials of peers you no longer share a network with are revoked. Same rule and answer as `DELETE /api/networks/:id` |
| `network_add_space` | Add one of your spaces to a network: at once from a pub/sub publisher, braintree root or club organiser; as a vote on a closed or democratic network (answering `status: "vote_pending"` with `round`, as the vote list shows it, and `rounds`). Members add it on their next sync, additively. Same as `POST /api/networks/:id/spaces` |
| `network_pending_space` | Accept or dismiss a space an upstream announced and this instance held as pending; accepting runs the join rule over your token. Accepting with `mapTo` onto a space the network already carries here records the network's id as its alias instead — the repair for a space a network holds twice. Same as `POST /api/networks/:id/pending-spaces` |
| `network_votes` | The rounds still open on a network, with deadlines, casts and, for a space-definition change, a `summary` of what it would do; a space round names the space by `localSpaceId` as this instance calls it. A schema round whose proposer chose conversion steps carries them as `convertRecords`: a yes on it is also a yes to rewriting the stored records of the named types on every member that applies the steps, so read them before you vote ([Converting Records](06e-converting-records.md#on-a-network)). A round past its deadline is never listed as open. Instance-admin. Same as `GET /api/networks/:id/votes` |
| `network_vote` | Cast `yes` or `veto` on an open round, signed; a cast that concludes the round is decided at once; this instance's change follows and is retried if it fails. A passed deletion removes the space from the network on every member and deletes only the proposer's copy, so a cast that concludes it does not empty this instance's copy of the space. A cast on a round past its deadline is refused naming the deadline (`round_expired`), and on one that has concluded refused as not found. Instance-admin. Same as `POST /api/networks/:id/votes/:roundId` |
| `network_vote_outcomes` | How a network's rounds ended, newest first — `passed`, `vetoed`, `expired` (or `ended`, reason not recorded) with the tally and the dates; `limit` 1–50, default 20, `{ outcomes, total }`. This instance's own record, the newest 50 per network. Instance-admin. Same as `GET /api/networks/:id/vote-outcomes` |
| `network_sync_history` | A network's recent sync cycles, newest first, each with `schemaViolations` (per space: how many stored documents carried what the local schema does not accept, and the field names most carried; names and counts only) and, where a space was left out, `held` and `declined` (per space: the members it was not exchanged with, and why). Instance-admin. Same as `GET /api/networks/:id/sync-history` |
| `network_change_notes` | A network's change notes, newest first: `direction` `in` (arrived here) or `out` (written here, with who it has not reached). Instance-admin. Same as `GET /api/networks/:id/change-notes` |
| `network_reread` | `{ id, confirm: true, spaces? }`: mark a network's spaces (default all) as owed a full re-read from every member, one space per member per cycle; the one recovery for a record 5.6 shadowed. Instance-admin. **Refuses with "needs MFA step-up, which this door cannot present; use the web UI" where a second factor is required.** Same as `POST /api/networks/:id/reread` ([Re-read a Network](08-networks-api.md#re-read-a-network-d-20)) |
| `network_invite` | Mint a fresh invite key — reusable on pub/sub, single-use elsewhere; revokes the previous one. Instance admin or administering every space. Same as `POST /api/networks/:id/invite` |
| `network_fork` | Found a new, empty network from an existing one. Instance-admin. Same as `POST /api/networks/:id/fork` |
| `network_join_remote` | Join a network another instance invited this one into: runs the invite handshake and registers the network here, recording each space under the network's id (`networkSpaces` in the answer). Refused with `join_mapping_collision` when two spaces would map to one local space, `network_id_aliased` when a network id is already an alias for another space, `invalid_answer` for a malformed answer. The joined network syncs on `syncSchedule` when given, else the inviter's schedule, else every 15 minutes. `networks: write` on every space it maps to; a join that carries no space is refused (`403`) to every token below instance admin. Same as `POST /api/networks/join-remote` |
| `network_join_by_key` | Join a pub/sub network with its publisher's URL and published invite key, no admission: redeems the key at the publisher and runs the same handshake, with the same optional `syncSchedule`. `networks: write` on every space it maps to. Same as `POST /api/networks/join-by-key` |
| `network_member_add` | Add a peer as a member by hand: the member, or `vote_pending` (with `roundId` and `round`, as the vote list shows it) where the type votes. Where this instance's own yes passes the round, the answer is the member at once. Instance-admin. Same as `POST /api/networks/:id/members` |
| `network_member_remove` | Remove a member: at once, or `vote_pending` (with `roundId` and `round`) where the type votes. The answer carries `round` as the vote list shows it, with its `summary`. Instance-admin. Same as `DELETE /api/networks/:id/members/:instanceId` |
| `network_introduction_accept` | Accept a member a voted network's roster only proposed, so the two pair on the next sync. Instance-admin. Same as `POST /api/networks/:id/introductions/:instanceId/accept` |
| `network_member_admit` | Admit an instance presenting the invite key — the inviter's half of a join; `vote_pending` (with `roundId` and `round`; presenting the key again polls with `roundId` alone) where the type votes. The answer carries `round` as the vote list shows it on the first presentation. Instance-admin. Same as `POST /api/networks/:id/join` |
| `network_member_signing_key` | Break-glass: pin a member's signing key without a rotation proof. Instance-admin. Same as `PUT /api/networks/:id/members/:instanceId/signing-key` |
| `network_reparent_self` | Braintree: record a temporary new parent while the own parent is offline. Instance-admin. Same as `POST /api/networks/:id/reparent-self` |
| `network_member_adopt` | Braintree, on the new parent: make a member's temporary reparent permanent. Instance-admin. Same as `POST /api/networks/:id/members/:instanceId/adopt` |
| `network_member_revert_parent` | Braintree, on the new parent: hand a member back to its original parent. Instance-admin. Same as `POST /api/networks/:id/members/:instanceId/revert-parent` |
| `space_schema_layers` | A space's own schema, each network's layer in precedence, the clashes between them, and `fields`: every place a layer supplies with `own`, `effective`, `winner` and `hidden` (an own edit a network outranks), plus `unknownFields` and `refusedRounds` per layer. `schema: read`. Same as `GET /api/spaces/:id/schema-layers` |
| `space_schema_convert` | Convert the records of the types you name (`types`: `[{ kind, type }]`, 1 to 50) to the schema the space has now, with optional `steps`; a record the steps change is rewritten, one that already conforms is only marked, and one that cannot be converted is listed as an unconverted item. Answers `202` with `{ state: 'started', toFp, types, steps }` and runs in the background; `409` `schema_convert_running` while a run is unfinished; `429` `schema_convert_rate_limited` past the heavy-call allowance it shares with the server's other heavy calls (a few a minute per token, on both doors; a start refused for another reason costs none of it). `knowledge: admin` and the space's admin right. It converts every copy this instance holds, whoever last wrote it, and does not sync first; a rewrite moves the record's version and replicates. Same as `POST /api/spaces/:id/schema-convert` ([Converting Records](06e-converting-records.md#the-convert-act-and-the-status-of-a-run)) |
| `space_schema_conversion` | How the conversion of a space's records went: `state`, `counts`, `left`, or `{ state: 'none' }` for a space that never had one (`space`). `knowledge: read`. Same as `GET /api/spaces/:id/schema-convert` |
| `list_unconverted` | The records a conversion could not convert, newest first, narrowed by `kind`, `type`, `reason` (one reason or an array of them) and `status` (`open`, the default, `dismissed` or `all`) and paged by `skip` and `limit`; the answer carries `counts` of open and dismissed and `counts.openBy`, the open items of the whole space by kind, type and reason. `knowledge: read`. Same as `GET /api/spaces/:id/schema-convert/items` with the same query ([the list](06e-converting-records.md#the-unconverted-list)) |
| `dismiss_unconverted` | Keep one unconverted item as dismissed (`itemId`); the record is unchanged. `knowledge: write`. Same as `POST /api/spaces/:id/schema-convert/items/:itemId/dismiss` |
| `dismiss_unconverted_shown` | Dismiss every open item a `kind`, `type` and `reason` filter lists (`reason` may be a list; `expect` counts over all of its reasons; `status` takes only `open`, anything else is `400` `unconverted_bad_status`), when the caller was shown exactly `expect` of them (`409` `unconverted_changed` with `current` otherwise, `400` `unconverted_too_many` over the bound). `knowledge: write`. Same as `POST /api/spaces/:id/schema-convert/items/dismiss` |
| `space_schema_versions` | A space's [schema versions](06a-schema-api.md#schema-versions): without `fp` the list (`versions` with `fp`, `current`, `held`, `counts` per collection; paged by `skip` and the size budget with `count`, `total`, `truncated` and `nextSkip`), with `fp` that version's schema, with `fp` and `against` (`current` or a fingerprint) what changed per type, each change classed `structural`, `wording`, `write` or `lifecycle`. With `kind` the kind's types (`types`: `type`, `declared` `own`, `layer` or `none`, `networks`, and `older`: whether any record of an own type is not on its current definition); with `kind` and `type` the type's `definitions` (`rep`, `current`, `since`, `until`, `origin`, and `cut` when earlier ones are not listed); with `fps` (an array, at most 100), `kind` and `type` each version's `standings` (`fp`, `standing`, `definition`); with `fp`, `against`, `kind` and `type` the comparison narrowed to the type. The record facts (`older` and the `none` rows) need knowledge: read on the space, else the answer carries `recordFacts` `"withheld"` and a type's definitions are read from the version texts alone. A token bound to a peer sees only the versions the sync door would serve it. Refuses `bad_fingerprint`, `unknown_fingerprint`, `against_needs_fp`, `bad_kind`, `type_needs_kind`, `kind_needs_type`, `fps_needs_type`, `too_many_fps`, and two 503s: `schema_index_building` and `schema_versions_busy`. `schema: read`. Same as `GET /api/spaces/:id/schema-versions` with the same query (`fps` comma-separated there) |
| `space_schema_rdf` | A space's schema as an OWL ontology and SHACL shapes ([Exports](06f-exports.md#rdf-schema-export)), `format` `turtle` (default) or `jsonld`: the document in the first text block, the summary (`ontology`, `version`, `fingerprint`, `leftOut`) in the second and in `structuredContent`. The `version` address is the shapes graph each `export_rdf` page names. A personal view is refused. Refuses `rdf_bad_format`, `rdf_format_not_acceptable`, `rdf_not_enabled`, `rdf_base_conflict`, `rdf_unwritable`. `schema: read`. Same as `GET /api/spaces/:id/schema-rdf` (which also reads `Accept`) |
| `import_schema_rdf` | A space's type schemas built or extended from an RDF file of OWL, RDFS and SHACL, without data ([Schema from RDF](06f-exports.md#rdf-schema-import)): `document` (inline, up to the MCP body limit), `format` and `mode` (`generate`, `expand`, `update`) required, `from`, `sourceBase`, `sourceVocab`, `dryRun`. Writes only the types the file adds or changes, never a space-level field; the answer lists the changes and each statement taken or not. A space in a network is refused (`schema_rdf_networked`, the proposed types in `proposed`). Refuses `schema_rdf_bad_param`, `schema_rdf_rung`, `schema_rdf_not_empty`, `schema_rdf_busy`, `schema_rdf_changed`, `schema_rdf_refused`, `rdf_term_clash`, `space_being_rdf_imported`, `rdf_bound_exceeded`, `rdf_malformed`, `rdf_not_enabled`. `schema: write`, for a dry run too; `admin` for rules. Same as `POST /api/spaces/:id/schema-rdf` |
| `schema_validate` | Check a schema against ONE record you supply (`sample: { kind, record }`) or against the stored records, writing nothing — the space's stored schema or a proposed `meta`, parsed exactly as a save parses it, so a rule the save would refuse is refused here in the same words (a `$ref` to a missing or wrong-kind library entry is refused `422`, as on the save). `against: stamp` judges each stored record by the schema version it carries instead of the current schema (`current`, the default); a record with no version or one not held is counted in `skipped` (`unversioned`, `notHeld` per fingerprint), and `against` is echoed in every answer. Pages by `limit` and `after` / `nextAfter` (a page stops reading at the record that fills it; `progress.checked` is what that call read, summed over pages it is the space's `progress.total`) and is held to the size budget (`maxChars` / `maxBytes` / `maxTokens`, default 25 000 characters here, 50 000 on REST); never echoes the `meta` you sent; shows a stored `value` only to a caller who may read the space's knowledge. `schema: read`; usable by a read-only token. A stored-records check is five a minute per token (counted with the REST route) and one per space at a time. Same parameters and answer as `POST /api/spaces/:id/validate-schema` ([Validate Schema](06a-schema-api.md#validate-schema-dry-run)) |
| `space_set_network_precedence` | Reorder which network wins a schema clash, highest first; rebuilds the space's schema. `schema: admin`. Same as `PUT /api/spaces/:id/network-precedence` |
| `network_sync` | Trigger immediate sync (all networks, one network via `networkId`, or one peer via `peerId`) (admin only). `wait` (default **true** here, false on REST: the one default that differs) runs the cycle and reports what it did (`outcome`: success, partial, refused, failed or interrupted, `ok` true only for success, and `members`: each member's own outcome, in our words; `isError` whenever `ok` is false, the same verdict the REST doors answer), `wait: false` starts it and returns (`ok: true, status: "triggered"`, no `outcome` yet); `timeoutMs` (default 30000, held to 1000-120000) bounds a network's wait and is ignored for a peer; every reply says the `wait` it used. A network that times out or whose cycle fails is answered with the `members` it had finished, `refused` and `membersTotal` (and no `outcome`), `isError` true; with no `networkId` the networks are waited for in turn, so the call can take up to `timeoutMs` per network, and one that timed out or failed does not hide the others. With `networkId`, `note` (and `spaces`) attach a change note for the members below, refused when nobody is below. The REST doors are `POST /api/networks/:id/sync` (its `{ note, spaces }` body) and `POST /api/networks/peers/:peerId/sync` |

> **Instance-admin tools.** `network_sync` and `file_stamp_report` require
> instance-admin rights: they expose the whole peer topology or drive outbound connections to every peer, and
> neither is scoped to one space (`file_stamp_report` names peers and spends the instance's credentials on each
> peer holding the space). They are hidden from `tools/list` for other tokens and rejected if called
> directly. `space_reindex` is not one of them: it rebuilds one space and asks `knowledge: admin` on it, as
> `space_reembed` does and as its REST door does.
>
> **`save_space` needs the `createSpaces` right** (or instance admin) — the same predicate as `POST /api/spaces`
> and a network join, refused in the same sentence. It is listed to any token holding it, and the token that
> creates a space becomes its administrator. **Changed in 5.6.0**: it used to be instance-admin only.
>
> **`delete_space_data` is SPACE-admin, not instance-admin** (5.0). It empties one named space, so
> "administers that space" is the honest requirement, and demanding the instance was the old flag showing
> through. Space admin is its own grant on the token — it includes the four area admin rungs but holding
> those four is not the same as having it.
>
> The same grant empties a networked space too. The network's own rules decide whether the wipe acts at once or waits for a vote, and a member that does not want to be emptied leaves the network (`network_leave`); its copy stays its own.

<!-- markdownlint-disable-next-line MD028 -->

> **`update_file_meta` changed in 3.1: its `properties` now MERGE.** Until then it replaced the whole
> object, so patching one key destroyed the rest — the same defect already fixed on the four brain record
> types. `deleteFields` arrived with the merge, because merging alone would have removed the only way to
> clear a file property. A caller that resends the whole object is unaffected; one that patches a single key
> now keeps what it did not name. The lists (`tags`, and the `link*` sets) still replace.
>
> **Its published SCHEMA said REPLACES until 4.0**, three releases after the behaviour changed — so an agent
> reading the tool definition to build its arguments was told the opposite of what the tool does. Fixed, and
> the schema now also declares that property values must be a string, a number or a boolean, which
> `write_file` had always declared and this tool had not.

<!-- markdownlint-disable-next-line MD028 -->

> **`update_space` is a SPACE-admin tool**, which is a different requirement: either instance-admin rights,
> **or** the `spaceAdmin` grant on the space named in `space`. The `admin` rung on all four areas is not that grant
> and is refused. Its REST counterpart `PATCH /api/spaces/:id` went further in 4.4 and governs each field by the
> area that owns it, so **this door is the stricter of the two at the entry**. It is a narrowing, not a
> different rule: both doors run the same per-field table, so no field means anything different here — see
> [What each field of the space update body requires](07-tokens-api.md#what-each-field-of-the-space-update-body-requires).
>
> **`schema_update` needs only `schema` `admin` on that space**, since 4.4. Its REST counterpart
> `PUT /api/spaces/:id/schema` is the `schema` area's admin rung, so demanding all four areas here would have
> left one capability reachable through one door and refused through the other. A space administrator holds
> `admin` on `schema`, so everyone who could call it before still can.
>
> **Administering one space does not grant another.** The check happens twice at two widths, and the second
> is the one that matters:
>
> | Where | Question | Why not the other one |
> | --- | --- | --- |
> | `tools/list` | do you administer *any* space? | No space has been named yet — the listing is answered per connection |
> | `tools/call` | do you administer *this* space? | The listing's question would let an administrator of Research reconfigure Finance |
>
> So a token that administers one space **sees** both tools and is refused on any space it does not
> administer, with a message naming the four areas it needs. This mirrors how mutating tools have always been
> listed on "can write anywhere" and then refused per space.
>
> `maxGiB` is not settable from either tool. It is the space's share of the host's disk, so it needs
> instance-admin rights and the REST route.

<!-- file-act-codes -->
**A file tool that does not act answers with a `code`** (`write_file`, `create_dir`, `move_file`, `delete_file`; `list_dir` and `read_file` too, for `file_system_fault` when the storage fails): `path_blocked`, `destination_exists`, `destination_held_after_move`, `confirm_required`, `space_root_refused`, `move_still_owed`, `act_not_recorded`, `file_system_fault`, `space_retired`. The result is `isError: true` with the REST body `{ error, code, path }` in `structuredContent`, and `retryable: true` on `move_still_owed`. [Files](05-files-api.md#every-code-a-file-act-answers) has the status and the remedy of each.

### Example: save_fact

```json
{
  "method": "tools/call",
  "params": {
    "name": "save_fact",
    "arguments": {
      "space": "general",
      "fact": "Traefik v3 requires CRD patches for allowSlashesInPath",
      "tags": ["traefik", "gotcha"]
    }
  }
}
```

### Duplicate Detection on Insert

The `save_fact`, `save_entity` and `save_chrono` tools run a semantic near-duplicate check before storing, and
`checkContradictions` adds a conflict check over the same neighbours. Both are advisory and never block the write.
The reference — the flags, how fresh writes are seen, what counts as a claim — is
[Duplicate Detection on Insert](14-duplicates-and-webhooks.md#duplicate-detection-on-insert).

### Example: recall

```json
{
  "method": "tools/call",
  "params": {
    "name": "recall",
    "arguments": {
      "space": "general",
      "query": "Traefik routing configuration",
      "topK": 5,
      "tags": ["portal-backend"]
    }
  }
}
```

Omit `space` to search across all accessible spaces. `recall` searches all knowledge types — **facts**, **entities**, **edges**, **chrono entries**, and **files** — using vector similarity.

**Response format:**

The tool returns a JSON object with a `results` array and a `count`. Each result has four top-level keys — search metadata cleanly separated from the stored document:

```json
{
  "results": [
    {
      "score": 0.91,
      "spaceId": "general",
      "type": "fact",
      "record": {
        "_id": "a1b2c3d4-e5f6-4789-abcd-ef1234567890",
        "fact": "Traefik routing configuration uses path-prefix matchers",
        "tags": ["portal-backend", "traefik"],
        "description": "Configured via IngressRoute CRD.",
        "properties": { "version": "3.x" },
        "createdAt": "2026-03-25T14:00:00.000Z",
        "updatedAt": "2026-03-25T14:00:00.000Z"
      }
    },
    {
      "score": 0.87,
      "spaceId": "general",
      "type": "entity",
      "record": {
        "_id": "b2c3d4e5-f6a7-4890-bcde-f12345678901",
        "name": "traefik-ingress",
        "type": "ingress-controller",
        "tags": ["portal-backend"],
        "description": "Handles HTTP routing for portal services.",
        "properties": { "status": "active" },
        "createdAt": "2026-03-20T10:00:00.000Z",
        "updatedAt": "2026-04-01T08:00:00.000Z"
      }
    }
  ],
  "count": 2
}
```

| Field | Description |
|-------|-------------|
| `score` | Cosine similarity score (0.0–1.0). Higher is more relevant. |
| `spaceId` | Space this result came from. Critical for cross-space recall (no `space` arg). |
| `type` | Knowledge type discriminator: `fact`, `entity`, `edge`, `chrono`, or `file`. |
| `record` | The stored document with its user-visible fields. `_id` is always present and can be used directly in follow-up tool calls (`update_fact`, `save_entity`, `delete_fact`, etc.) without a second lookup. Embedding vector excluded. |

For cross-space recall (omit `space`), `spaceId` on each result identifies which space it came from.

> **The MCP response is deliberately smaller than the REST one.** Every field is multiplied by `topK` and
> paid for in the calling model's context, so three things REST returns are dropped here:
> `matchedText` (for a file chunk it is `headingText + ' ' + content` — the passage a second time; the
> passage is returned once, as `content`), `embeddingModel` (identical for every record in a space) and
> `seq` (the sync counter — not an input to any tool). **REST withholds the same three by default**, and
> `includeDiagnostics: true` restores them on both doors. This said the REST endpoint still returned all
> three, which stopped being true when the flag was added — the doors agree here.
> To drop the passage bodies as well and get locations only, pass `includeFileContent: false`.

**What is vector-indexed:**

| Data type | Embedded? | Fields included in the pre-embedding text (`matchedText`, on request via `includeDiagnostics`) | Returned by `recall`? |
|-----------|:---------:|---------------------------------------------------|:---------------------:|
| `fact` | ✅ | `tags` + entity names + `fact` + `description` + `properties` | ✅ |
| `entity` | ✅ | `name` + `type` + `tags` + `description` + `properties` | ✅ |
| `edge` | ✅ | `tags` + `from` + `label` + `to` + `type` + `description` + `properties` | ✅ |
| `chrono` | ✅ | `type` + `status` + `title` + `tags` + `description` + `properties` | ✅ |
| `file` | ✅ | `path` + `tags` + `description` | ✅ |

**Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `space` | `string` or `string[]` | — | Space to search in. A LIST searches exactly those spaces and refuses the call if you cannot reach one of them; omit it to search every accessible space. Only `recall`, `filter` and `similar` take a list — every other tool acts on one space and refuses one. |
| `query` | `string` | ✅ | Natural language search query |
| `topK` | `number` | — | Max results to return (default `10`) |
| `tags` | `string[]` | — | Optional tag filter — only results bearing **all** of these tags are returned (applies to all knowledge types). Useful for scoping a semantic search to a specific service or ADR (e.g. `["portal-backend"]`) |
| `types` | `string[]` | — | Optional knowledge-type filter — restrict results to one or more of `fact`, `entity`, `edge`, `chrono`, `file`. Omit to search all types. |
| `minPerType` | `object` | — | Optional minimum result count per type. Guarantees at least that many results of each specified type if available (e.g. `{"entity": 2, "edge": 1}`). Uses two-phase search: guaranteed slots filled first, remaining slots filled by score. Omit to use pure score ranking. |
| `maxPerType` | `object` | — | Optional **maximum** result count per type — the ceiling to `minPerType`'s floor (e.g. `{"file": 2, "fact": 4}`). A slot the cap frees goes to another type, so this is how you stop one long file passage from taking space several one-line records would have answered more cheaply. At least `1` per type (use `types` to exclude a type entirely) and clamped to `topK`; a value below `minPerType` for the same type is an error rather than a silent resolution. |
| `maxTimeMS` | `number` | the instance budget | Deadline for this recall in ms. Can only **lower** the instance's budget, never raise it, and is clamped up to a 250 ms floor. On expiry the answer is **partial** rather than an error or a hang: collections that finished are returned and the response carries `degraded: ["search_timeout"]`. `degraded` is absent when nothing degraded, and reports `search_timeout`, `rerank_skipped_budget`, `rerank_unavailable`, `filter_window` (a filtered answer that could not be completed), `candidate_cap` (`topK` past the 2000-per-type bound, on a type that filled it), `index_not_ready` (a collection's vector index is being built over records it should serve, so older ones may be missing) and `index_unavailable` (an index refused for another reason; that collection's records are missing, the rest answer). Treat an unknown reason as "degraded". |
| `minScore` | `number` | — | Minimum cosine similarity score (0.0–1.0). **`topK` is filled from records that CLEAR the threshold** — the same guarantee `filter` makes — so `topK=10, minScore=0.7` returns ten if ten records score above 0.7. Until 4.0 it was applied AFTER the cut, so that call could return three while forty records cleared it: the window was chosen from the unfiltered ranking and then thinned. Both search tools now agree on when it narrows. |
| `rerank` | `boolean` | `true` | Whether the configured cross-encoder re-orders the answer. `false` skips it and returns the fused order at once — for a type-ahead the user waits on; not reported in `degraded`. Same as REST |
| `includeRecordMeta` | `boolean` | `false` | Add back `createdAt` and `updatedAt`, on each match and on every node of its `_graph`. `similar` takes the same parameter with the same default. Same as REST |
| `includeFileContent` | `boolean` | — | Whether to return each file chunk's `content` — the passage body (default `true`). Set `false` for locations and metadata only (path, heading, chunk index, tags, properties), then read back only the chunk you decided you need. Passage bodies are by far the largest field in a response. |
| `filter` | `object` | — | Property filter, in EITHER grammar: **raw MongoDB** (the operators `query` takes, nested to depth 8) or the older one-operator-object-per-key form with `eq`/`ne`/`in`/`exists`/`gt`/`gte`/`lt`/`lte`, ANDed across keys. Mixing the two is refused rather than resolved. Any key is accepted, and `tags` with a filter naming `tags` applies both. A numeric comparison on a quantity compares its value in the usual unit, with `$unit` (`unit` in the operator form) naming the number's unit ([quantities](06g-languages-and-quantities.md#filtering-and-sorting-by-a-quantity)). **`topK` is filled from every record that satisfies the filter, whatever its vector rank**, so a filtered recall cannot silently miss a match; an answer that could not be completed says `filter_window` in `degraded` (or `index_not_ready` when the vector index serves nothing over older records). The cost differs: `tags`, `type`, `name`, `status`, `label` and schema-DECLARED `properties.<key>` are applied by the vector index; any other filter costs a pass over the matching records, so declare a heavily filtered property. `filterPath` (`prefilter` / `exhaustive`) says which the answer took. |
| `lang` | `string` | — | One BCP 47 tag: each property marked as text in several languages answers in that language under its plain key, and each record says which in `languages` ([Reading one language](06g-languages-and-quantities.md#reading-one-language)). `filter`, `similar` and `graph_traverse` take it too. |
| `traverse` | `number` \| `object` | — | Graph-expansion depth (integer `0`–`5`, default `0`) — **or an object**, `{depth, edgeLabels, direction, includeChrono, includeMemories, includeFiles}`, which is a `traverse` call without its start node because the matches ARE the start nodes. Both doors accept both forms from one shared schema; this row documented the number only. When `> 0`, each semantic match is expanded along knowledge-graph edges up to this many hops, and what the walk reached is **nested under the match that reached it** in a `_graph` array — `{edges, node, paths}` per node, where `edges` holds every edge joining that node to the one it is nested under as whole documents (more than one when a pair of records is joined by more than one relationship, and on a node that loops back to itself), each carrying `direction` (`outbound`/`inbound`/`self`) in place of `from`/`to` because the entry already names both ends, `node` the reached entity, and `paths` every route to it as record ids with the match first. Nested nodes carry their own `_graph`, so depth is a tree. `count` remains the number of matches; `graphNodes` reports how many nodes were reached. **A match comes with its whole graph or not at all**: one whose neighbourhood cannot be read whole (past the per-match node ceiling, a link scan past its bound, too many routes to one node, or out of time) is left out and named in `incompleteRows` (`{_id, spaceId, type, name, reason}`) and `incompleteCount`, with `graphTruncated: true`. A call that runs out of walk budget or time stops at the last whole match with `truncated`, `truncatedBy` (`walk_budget`/`deadline`) and `nextSkip`. Nothing is written unless `remainderDump: true` is sent. Identical on `similar` and over REST — see the [recall API](04h-graph-augmented-recall.md#graph-augmented-recall-traverse-parameter). |
| `maxChars` | `number` | — | Ceiling on the answer in characters — **default `25000` on this door, `50000` over REST**, the one sanctioned difference between them. The answer is a PREFIX of the ranked matches, every record whole, and a match is counted together with its whole `_graph` subtree — so a deeper or wider `traverse` means fewer matches fit. `returned`, `count`, `truncated`, `budgetChars`, `budgetBytes`, `charsReturned` and `bytesReturned` are on every answer; a truncated one adds `nextSkip`. See [the byte budget](04a-recall-api.md#a-large-answer-comes-back-as-a-prefix-and-you-page-through-the-rest). |
| `maxBytes` | `number` | — | Ceiling on the answer in real UTF-8 bytes. No default. Set both and the answer stops at whichever it reaches first. |
| `maxTokens` | `number` | — | Converted to characters at a fixed 3.5 per token; the smaller of this and `maxChars` applies. |
| `skip` | `number` | — | How many ranked matches to skip (default `0`). **This is how you read a truncated answer**: send the previous answer's `nextSkip`. No match is repeated and none is missed; the search re-runs per call, so it is a continuation over one ranking rather than a snapshot. |
| `remainderDump` | `boolean` | — | Also keep the matches that did not fit as a read spill, reported as `remainder: {matches, records, spillId, path, download, expiresAt}` — read it with `read_spill` (default `false`). Only meaningful when the answer truncates. Readable by your token alone, for up to one day, and never written into any space; `skip` reaches the same records without one. A spill that cannot be kept leaves `remainder` out, names the reason in `spillRefused`, and changes nothing else. |

When `space` is omitted, `recall` searches across all accessible spaces — the same as the former `recall_global` behaviour.

### Capability map — both doors, and what a token needs

Every capability, the MCP tool and the REST route that perform it, and what a token needs to call it, is on its own page:
[MCP capability map](16b-mcp-capability-map.md). It is generated from the code, so it is the list the server enforces.

### Example: update_fact

```json
{
  "method": "tools/call",
  "params": {
    "name": "update_fact",
    "arguments": {
      "space": "general",
      "id": "a1b2c3d4-...",
      "fact": "Kubernetes pods are ephemeral by design (applies to all workload types)",
      "tags": ["k8s", "architecture", "workloads"]
    }
  }
}
```

All fields are optional — only provided fields are updated (partial update). If `fact` changes, re-embedding is triggered automatically. Requires a non-read-only token.

To delete specific fields from a fact, entity, or edge, include a `deleteFields` array of dot-notation paths in the same request:

```json
{
  "method": "tools/call",
  "params": {
    "name": "update_entity",
    "arguments": {
      "id": "550e8400-...",
      "properties": { "newKey": "value" },
      "deleteFields": ["properties.oldKey", "description"]
    }
  }
}
```

System fields (`id`, `name`, `type`, `spaceId`, `createdAt`, `updatedAt`) cannot be listed in `deleteFields`. Deletions are permanent — recovery requires audit logs or a backup.

### Example: delete_fact

```json
{
  "method": "tools/call",
  "params": {
    "name": "delete_fact",
    "arguments": {
      "space": "general",
      "id": "a1b2c3d4-..."
    }
  }
}
```

Returns confirmation with the deleted ID. Creates a tombstone for sync propagation: it reaches every peer holding a copy this instance wrote and, on a pub/sub or tree network, everything downstream of this instance; a copy another instance wrote stays on a mesh peer. The fact's unresolved versions (facts carrying `forkOf` naming it, made by sync when a peer sent a different body at the same version) are deleted with it, each behind its own tombstone issued here; a version alone is deleted by its id (it is read-only to every other write), and an orphaned version (its parent already gone, from before the delete cascaded) is listed by `list_forks`. Requires a non-read-only token.

### Example: space_stats

```json
{
  "method": "tools/call",
  "params": {
    "name": "space_stats",
    "arguments": {
      "space": "general"
    }
  }
}
```

Response:

```json
{
  "spaceId": "general",
  "facts": 1042,
  "entities": 156,
  "edges": 89,
  "chrono": 23,
  "files": 31,
  "filesAwaitingBytes": 0,
  "embedQueue": { "pending": 0, "processing": 0, "failed": 0 }
}
```

`files` leaves out a record whose bytes this instance lost; `filesAwaitingBytes` counts those records, which wait for a peer to
deliver the bytes and are then removed here only ([the rule](05-files-api.md#delete-a-file)). `embedQueue` is how much of the space is not
searchable yet, as `pending`, `processing` and `failed` ([what each means](04d-brain-ops-api.md#space-stats)). The REST stats route answers
the same body, from the same function.

Works with any valid token (including read-only). Given one of the caller's personal views as `space`, it returns the counts summed across the members the view read, and `viewMembers` names them.

### Example: filter

```json
{
  "method": "tools/call",
  "params": {
    "name": "filter",
    "arguments": {
      "space": "general",
      "collection": "facts",
      "filter": { "tags": "traefik" },
      "limit": 20
    }
  }
}
```

**Valid `collection` values:**

| Value | Contents |
|-------|----------|
| `facts` | Fact facts with tags, entity links, and embeddings |
| `entities` | Named entities in the knowledge graph |
| `edges` | Directed relationship edges between entities |
| `chrono` | Chronological entries (events, deadlines, plans, predictions, milestones) |
| `files` | File metadata records (path, tags, description, embedding status) |
| `links` | Link records, one record concerning another (read-only here) |

**Parameters** (the main ones; every field of `POST /api/filter` is taken, see [Structured query](04d-brain-ops-api.md#structured-query-read-only)):

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `collection` | `string` | ✅ | One of the values above |
| `filter` | `object` | — | MongoDB filter document (default `{}`) |
| `projection` | `object` | — | Fields to include (`1`) or exclude (`0`) |
| `sort` | `string` | — | A sortable field, or `properties.<q>` for a quantity, compared in its usual unit; records without the field come last |
| `lang` | `string` | — | One BCP 47 tag: marked properties answer in that language, `languages` says which (see `recall`) |
| `limit` | `number` | — | Max documents, default `200`, no maximum. The schema carries no `maximum` on purpose: the MCP dispatcher enforces it before the handler, so one would refuse a page the REST door serves |
| `maxTimeMS` | `number` | — | Query timeout in ms (default `5000`, max `10000`) |
| `schemaVersion` | `string` | — | Only records by the [schema version](06a-schema-api.md#schema-versions) they carry: `current`, a fingerprint, `older`, `sameAs:<fingerprint>` (the records saved under that definition of their type) or `unversioned` (entities, facts, edges, chrono). A token bound to a peer places `older` and `sameAs` only against versions it may have; a placement past `maxTimeMS` is a `503` `schema_versions_busy`; a record whose type field is an array counts as unclassified |
| `schemaChanged` | `string` | — | With `schemaVersion: "older"`: `structural` (default) or `any` |
| `asOf`, `validBetween` | `string`, `[string, string]` | — | *(edges)* Only edges whose period holds at the instant, or overlaps the window `[from, until)`. A date-only window end reads like an edge's own end, as the first instant after it, so `["2024", "2025"]` is the whole of 2024 and 2025. Omitted, every edge is answered (the literal read). On another collection it is refused naming it |

**Security**: The `filter` tool — and recall's `filter` and `POST /query`, which run the same guard — refuses the three operators that execute JavaScript in the database (`$where`, `$function`, `$accumulator`) and filters nested deeper than 8 levels; every other query operator is accepted. Every regex a filter would run — `$regex`, and `$regexMatch`, `$regexFind` or `$regexFindAll` inside `$expr` — must be a literal pattern (not a field path or an expression), is length-limited, and is refused if it risks catastrophic backtracking.

### MCP Client Configuration

For AI agents (Claude, Cursor, etc.), add to your MCP config:

```json
{
  "mcpServers": {
    "ythril": {
      "url": "http://localhost:3200/mcp",
      "headers": {
        "Authorization": "Bearer ythril_yourTokenHere"
      }
    }
  }
}
```

---
