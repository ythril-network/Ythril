# Authentication, Errors & Rate Limits

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Authentication

Every API request requires a Bearer token, except a handful of public routes: `/health`, `/ready`, `/api/theme`, `/api/setup/status`, `/setup`, `/api/invite/apply`, and `/api/auth/oidc-info`:

```http
Authorization: Bearer ythril_<base62-encoded-token>
```

Tokens are created during first-run setup or via `POST /api/tokens`. The plaintext token is shown **once** — store it securely.

**What a token may do is its `rights` matrix** — per-space, per-area levels (`none` / `read` /
`write` / `admin`) plus a `floor` that applies to every space including ones created later. Two rules:

- **The older fields `spaces`, `admin` and `readOnly` are refused** — `400`, naming the field of `rights` that replaces each
  ([the three removed fields](07-tokens-api.md#the-three-removed-scope-fields)). No answer carries them.
- **A token can never mint above itself** — `403`, naming every level that exceeded the minter. This is
  enforced on the endpoint, not only in the UI, so it holds for the API too.

**The body is strict:** any key it does not declare, such as `spaceIds` or `scope`, is a `400` naming it. The keys only the server sets are
ignored, so a token you read can be sent back: `id`, `hash`, `prefix`, `rateLimitEffective`, `lastUsed` and `lastUsedIp`.

> **The token must travel in the header.** A `?token=…` query parameter is ignored on every route → `401`, with **no exception**. Query strings end up in access logs, reverse-proxy logs, browser history, and `Referer` headers, so a long-lived token must never ride in a URL. The last exception was `GET /mcp`, the MCP SSE transport, whose clients might not have been able to set a header — 4.0 removed that transport and the fallback with it. The **browser** SSE streams — `GET /api/brain/spaces/:id/events` and `GET /api/about/logs/stream` — use a **single-use ticket**: `POST` the paired `…/ticket` endpoint with the normal `Authorization` header to get a short-lived opaque ticket, then open the stream with `?ticket=<ticket>` (see the live-events section below).

### Token Scoping

| Token Type | Access |
|---|---|
| Full-access | All spaces, read + write |
| Space-scoped | Only endpoints for listed spaces; admin routes blocked |
| Read-only | Read/search only — all mutations (create, update, delete) blocked |
| Admin | Full-access + admin-only routes (networks, tokens, config) |
| Library access | Read the published schema library, `GET /api/schema-library/public*`, and nothing else ([Tokens API](07-tokens-api.md#library-access-tokens)) |

**A space id is `^[a-z0-9-]+$`; an id with a leading `@` is a personal view, never a space.** A view is read through
by a read door and answered as a missing space by every write and configuration door
([Personal views](06d-personal-views.md)). A view id in a URL is percent-encoded, `%40team` for `@team`
(`/api/brain/spaces/%40team/query`); in a JSON body or an MCP argument it is written as it is, `@team`.

### Auth Middleware Levels

| Middleware | Required |
|---|---|
| `requireAuth` | Any valid token |
| `requireAdmin` | Token with `rights.instanceAdmin` |
| `requireAdminMfa` | Admin token + MFA verified (if MFA enabled); a token locked for wrong codes is a `429 MFA_LOCKED` — [the lockout](#wrong-second-factor-codes-lock-the-token) |
| `requireSpaceAuth` | Token with access to the `:spaceId` in the URL |
| `denyReadOnly` | Applied on mutating routes — blocks tokens whose rights hold no write rung anywhere and administer nothing |

---

## Error Format

**Every JSON API route** — everything under `/api/` — answers an error with:

```json
{ "error": "Human-readable message" }
```

That holds for handler errors, validation failures, the `404` on an unknown `/api/` path, all rate
limiters, and anything unhandled (which returns a generic message rather than the internal one).

**Two surfaces deliberately answer in another format, because their consumer does not parse JSON.** Both are
listed here rather than left for you to discover from a parse failure:

| surface | error format | why |
|---|---|---|
| `GET /metrics` | Prometheus comment lines (`# Unauthorized: …`) | A scraper does not parse JSON, and `#` is a comment in the exposition format, so the error degrades into something readable rather than corrupting the parse. |
| the first-run `/setup` flow | text or HTML | Setup is server-rendered and exists *before* the SPA does; its consumer is a browser, which would render a JSON body as raw text. |

So: **do not treat a non-JSON error body as a bug**, and do not code against "all errors are JSON" — code
against "every `/api/` error is JSON". A gate holds that boundary and requires a written reason before
anything is added to the exception list.

Extended errors may include:

```json
{ "error": "This instance has no room for this: it would take 10.25 GiB of its 10 GiB for files. Delete something, or ask an instance administrator to raise the limit.",
  "code": "storage_exceeded", "storageExceeded": true, "limit": "files", "usedGiB": 10.25, "limitGiB": 10 }
```

**A request body that fails validation answers `400` with its failing fields named, as `{ "error", "issues" }`:**

```json
{ "error": "meta.typeSchemas.entity.person.rules.adult: rule 'adult' reads self.properties.age, which this type does not declare (a type rule reads only the properties its type declares)",
  "issues": [ { "code": "custom", "path": ["meta", "typeSchemas", "entity", "person", "rules", "adult"] } ] }
```

`error` is bounded prose naming the path of each failing field and what was wrong with it, never a JSON document;
`issues` is `[{ code, path, keys? }]` and nothing more — **no received value is reflected back**, because a value is the
caller's and possibly a credential. At most **10** issues are shown (the prose says how many more there were); a name a
caller chose is cut at **256** characters and escaped, so one oversized or line-breaking key neither floods the answer
nor forges a log line. For an unknown key `code` is `unrecognized_keys` and `keys` lists the first 10. A brain write
refused for an unknown top-level field also carries a `warnings` row per field, and no row on any `4xx` holds a received
value; see [Brain API](04-brain-api.md#a-create-tells-you-which-fields-it-did-not-understand). Branch on `code`
and `path`, not on the prose. Every route that parses a body with a schema answers this way — the record routes, the
space, schema, library, network, invite and sync routes, admin settings — so an old client that reads only `error`
keeps reading a sentence; it used to be zod's own message, a JSON document of the whole issue array.

**A schema refusal on a record write is a different body**, `{ "error": "schema_violation", "message", "introduced",
"preExisting", "violations", "truncated"? }`, because it is about the *record* and not the request
([Schema Validation](06a-schema-api.md#schema-validation)): `400` on a create, `422` on an update, `400` on a refused merge.

### A failure of the STORE is a 503, and says so in a field

**The brain read routes — `POST …/recall`, `POST …/find-similar` and `POST …/query` — distinguish a failure
of your request from a failure underneath us.** Every failure body from those three carries `retryable`,
true or false, whether or not it bit:

```json
{ "error": "A store-side failure stopped this operation. It did not complete as far as this server can confirm;
           retry the request (store-side failure; retryable).",
  "retryable": true, "code": 8, "codeName": "InternalError" }
```

A `503` also carries `Retry-After`, on every HTTP door. `code` and `codeName` are the store's own, present when it
supplied them, and they are an operator's fastest route to the real condition. **The error text is ours, on every
door and for every caller, in one spelling**: the database driver's own message names internal hosts, addresses
and ports, so it goes to the server log — once per request, as a `Store-side failure answered 503` warning that
names the operation that failed, on every door: the route (`Store-side failure answered 503 (GET /api/conflicts): …`,
or the method and path when the app's error handler answered it) or the MCP tool (`(tool delete_file)`) — and never
into an answer. A driver error the server does not recognise as a store condition is not passed through
either: it answers `500` with `retryable: false` and *"An internal database fault stopped this operation; its
cause is in the server log."* What the database itself refused (a malformed query, a validation failure) is still
a `400` in its own words.

> **Why this exists, because the cost was not the confusing message.** Until this release those routes
> answered **400 for every failure**, including a vector-search stage that had simply stopped answering. A
> `4xx` means *the fault is yours, do not retry* — so a client built correctly around that (`onError:
> continue`, no retry, no alert) ran on with no context and produced plausible, uninformed output. An
> integrator measured it at **one call in six across fourteen agents, silently.** The status was the whole
> defect; the message being truncated was the half an operator saw.

**Read `retryable` rather than matching the prose**, and treat a `503` from these routes as transient: the
conditions behind it (a replica set stepping down, a search process that died) clear on their own, in seconds for a
blip and longer for a restart. A search index re-initialising after a restart, or rebuilding over a large space, is
not a `503` since 6.4: `recall` and `similar` answer `200` with what they could find and say `index_not_ready` in
`degraded` until the index serves (`index_unavailable` for an index that refuses for another reason) — see the
[reason table](04a-recall-api.md#bounding-a-recall-in-time-maxtimems-and-degraded).

**Writes answer the same way, on every door.** A write the database could not complete in time — every
operation a write issues while it holds its sequence number is bounded (`YTHRIL_WRITE_TIMEOUT_MS`,
`YTHRIL_HOLD_DEADLINE_MS`, see [Hosting](02-hosting.md)) — answers `503` with `retryable: true`, a `Retry-After`
and a message of ours: the driver's text names internal collections and is never returned. The REST record routes,
`POST /api/<tool>`, the MCP tools and the sync push routes classify it alike; until this release a REST write answered
the same store failure `500` that the tool door answered `503`. Nothing was confirmed written, so retrying is
the remedy — with one exception, an answer carrying `written`, below. Any other store failure on a write (a step-down, a dropped connection, a connection pool the driver
cleared, a pool checkout that timed out, a closed connection pool) answers as a read does — the store's condition,
with its `code` and `codeName` where the store supplied them — on every REST route and on MCP alike; one function
builds the answer and one sender puts it on the wire, so no route answers a store failure with a `500` of its own.
A pool checkout that timed out and a closed pool are the same retryable `503` as the rest — they answered a `500`
*"An internal database fault…"* until this release, which told an integrator that a pool exhausted for a second
was a fault to report — and a checkout only times out where `waitQueueTimeoutMS` is set in `MONGO_URI`. The same
holds for the acts that decide refusals — renaming a space, creating one, adding a link: a store failure there is a
`503`, no longer the `404`, `409` or `422` in the database driver's words that these answered when the driver's
message was read before the store was asked.

**An answer carrying `written` is not a retry, whatever its status.** A write that stores a record and then its
connections is two steps, and a failure in the second — the store failing, a far end deleted since the check —
answers with the status of that failure but with `retryable: false`, no `Retry-After`, and
`written: { kind, id, edges }`: the record that was stored and the edges that landed. The record exists, so sending
a create again stores another; send the connections that did not land as an update to `written.id`. See
[A refused connection writes nothing](04-brain-api.md#a-refused-connection-writes-nothing). On MCP the same fields arrive in `structuredContent`.

**The one store-side answer that is not retryable is a write concern the deployment can never meet** — more
acknowledgements than the replica set has members, a named concern it does not define, or a `w` above `1` on a
standalone server. It answers `500` with `retryable: false` and the server's `code` and `codeName` (`100`
`UnsatisfiableWriteConcern` and `79` `UnknownReplWriteConcern` on a replica set, `2` `BadValue` on a standalone
server). The text is ours:

> The database cannot satisfy the write concern this instance writes with, so the write was not confirmed.
> Retrying will not help: the operator must change the write concern or the deployment; the cause is in the
> server log (not retryable).

It used to answer `503`, which asks a client to repeat a configuration fault for ever, so **branch on `retryable`,
not on the status**. On a replica set that cannot reach the acknowledgements asked for, **the write may have been
applied**: read the record before writing it again. The server log carries the driver's own text, which names the
deployment's members and so is not in the answer, once a minute for each operation and code, and says every write
fails until the write concern or the deployment is changed. On MCP the answer arrives in `structuredContent` with
`retryable: false`, `code` and `codeName`.

**We do not retry internally, deliberately.** A transparent retry would turn a dead search process into slow
successes and hide it from the operator who can fix it. You get told, and you decide.

**On MCP the same classification arrives as `structuredContent` with `retryable: true` and
`storeSideFailure: true`**, because that transport answers `200` with `isError: true` and has no status code
to correct. The information is identical; only the envelope differs.

### Common Status Codes

<!-- file-act-codes -->

| Code | Meaning |
|---|---|
| 400 | Bad request / validation failure, or a refusal our own code made in its own words — **your request, and retrying it unchanged will fail identically**. An error in the server's code is never a `400`: it is the `500` below. On a file act, deleting the space's root directory is `code: "space_root_refused"`, and a `confirm` that is not a boolean is refused too. A body that fails validation is `{ "error", "issues" }` (above); a record write a `strict` space refuses is `schema_violation` (`400` on a create and on a refused merge) |
| 401 | Missing or invalid token |
| 403 | Token lacks access to this resource. **A peer-bound token (a peer's sync credential) calling `write_file`** is refused `403` too, on MCP and `POST /api/write_file`. **On a search naming spaces, one space you cannot read refuses the whole call** and the message names which — a partial answer would be indistinguishable from a small one. Omit `space` instead and the search silently covers only what you can read. |
| 404 | Resource not found. The id or path you sent is quoted cut at 256 characters, with the count of what was cut |
| 408 | An upload that stalls or trickles: the body sent nothing for the idle bound, or less than the least rate over a window of the server waiting on it. Only the three upload doors answer it (the RDF import, the RDF schema import and the admin import: [RDF import](06f-exports.md#rdf-import), [RDF schema import](06f-exports.md#rdf-schema-import), [Admin API](12-admin-api.md#import-space)), each with its own `code`; nothing was written, the answer carries `Connection: close`, and the next upload is taken. Send the file again without pauses, or over a faster link; a caller that sends again within the window is answered `429` (below) |
| 409 | Conflict (duplicate ID). A stored-data schema check of a space that is already running one; a schema-library entry that would change kind while a space references it as another. On a file act, a destination the tree refuses: `code: "path_blocked"` (a regular file where a directory must be, or a directory moved into itself), or `code: "destination_exists"`: a file, a folder or a file's record already stands at a move's destination, and **a move never replaces anything**, so delete what stands there first (that deletes it on every instance it is replicated to) or choose another name. `code: "destination_held_after_move"` is a move whose bytes moved but whose records could not follow because the records of another file hold an id they need; delete that file and the move finishes. It is about the receiver's tree and can change, so a sync sender keeps retrying; see [Files](05-files-api.md#move--rename). A write into a space that is being deleted, wiped, renamed or imported into answers `409` with `code` `space_being_deleted`, `space_being_wiped`, `space_being_renamed`, `space_being_imported` (an admin import; a second one while one stands anywhere answers it too) or `space_being_rdf_imported` (an RDF import: [Exports](06f-exports.md#rdf-import)), and into any space while the instance is being restored from a backup or copied to another database `space_being_restored` or `space_being_migrated`: the space takes no writes from the moment the change is decided until the act on THAT space completes (a restore or migrate lifts each space's hold as its own act completes), on every writer. A wipe of some types refuses writes of those types only. Retry once it completes (`GET /api/networks/:id` shows `owedSpaceActs`; the space's `actPending` shows it on the space; a restore or migrate is reported at `GET /api/admin/data/restore` or `/migrate`). **A client treats a `space_being_*` code it does not know as "this space is busy" and retries later:** the list grows with each kind of act. A space that somebody added to `config.json` while the server runs answers `409` with `code: "space_being_checked"` until a reload found no links from before 5.0 in it ([Admin API](12-admin-api.md#reload-config)); no act stands then, and the server log says what to do when it stays closed. A peer's exchange gets `423` instead. |
| 410 | `code: "space_retired"`: the id belonged to a shared grouping of spaces that the 6.0 upgrade turned into personal views. It answers this on every door until an instance admin purges it ([Upgrading](02b-upgrading.md), [Personal views](06d-personal-views.md)) |
| 413 | Payload too large (Express body limit: 10 MB for JSON). The admin import is the exception: it reads its own body, bounded by `importBodyMaxBytes` (inflated bytes) and `importMaxDocuments`, and answers `413` above either ([Admin API](12-admin-api.md#import-space)) |
| 422 | On a file act, `code: "confirm_required"`: deleting a directory needs `confirm: true`, and nothing was deleted. Other `422`s are about the request body, so retrying the same request fails identically; see [Files](05-files-api.md#delete-a-file). On a record update, a `schema_violation` the `strict` space refuses; on a merge, `merge_too_large` or `source-addresses-over-bound`; on a schema save and on the validate-schema dry run (`POST /api/spaces/:id/validate-schema`, MCP `schema_validate`), a `$ref` to a schema-library entry that does not exist or is filed under another knowledge type |
| 429 | Rate limited — check `Retry-After` header. `MFA_LOCKED` (`retryable: false`) is the second-factor lockout, not a rate limit: wait the `retryAfterSeconds` it names and do not send another code ([below](#wrong-second-factor-codes-lock-the-token)). A stored-data schema check (`POST /api/spaces/:id/validate-schema`, `schema_validate`) is also held to five runs a minute per token, counted across both doors. An upload door (the RDF import, the RDF schema import, the admin import) answers a caller it cut off for its pace (`408` above) with `429` and `Retry-After` for one window of the upload pace, before it reads the body: the upload cooldown, one per door, by token (else by address) |
| 423 | A sync peer's exchange of a space is held while a wipe or deletion is being applied on one side (`code: "space_held"`). A sync sender treats it as 'held', not as a failure, and retries next cycle. `code: "space_declined"`: the member left that space (pub/sub), or, with a `reason`, does not carry it (`not-carried`) or has not accepted it yet (`waiting`); see [Held spaces](09-sync-api.md#held-spaces). A peer token's request for a held space on a space route, or a tool call that names it (`POST /api/<tool>`, MCP), gets the same `space_held` answer; a search that names no space leaves the held ones out instead. |
| 500 | A server fault, in words that name no path or message of the runtime's: an error in our code answers `Internal server error` with `code: "internal"`, and every `500` here states `retryable: false`. A file delete or move whose deletion cannot be recorded is `code: "act_not_recorded"`: nothing was moved or deleted. A file act, a listing or a read the server's storage refuses is `code: "file_system_fault"`. A deletion or wipe whose vote passed but whose change here failed during the call is `code: "space_act_failed"`, with `status: "passed"` and `rounds`: **do not retry**, the vote passed and the instance retries the change itself. The same failure of an unnetworked deletion or wipe (no vote decided it) carries neither `status` nor `rounds`, and the same rule: do not retry. |
| 502 | An upstream service did not answer: the server could not reach another host while it served the call (`an upstream service did not answer`, `retryable: false`). The host and address are in the server log, not in the body. A waited sync trigger answers `code: "sync_failed"` when no member of the network synced (the servers behind this one failed); the body names each member's outcome in `members` in our words ([Trigger Sync](09-sync-api.md#trigger-sync)). |
| 503 | **The store could not answer. Not your request — retry it.** See below. Also a file move whose bytes moved and whose records follow on their own: `code: "move_still_owed"`, with `Retry-After`; see [Files](05-files-api.md). A store outage during a passed deletion or wipe's change is `503` with `Retry-After` and the same `status: "passed"` and `rounds` as the `500`: do not retry. A waited sync trigger answers `code: "sync_store_failed"` (this instance's own database failed during the sync; every member that was not too old failed on it, never `502`) and `code: "shutting_down"` (shutdown has begun: no cycle was started, or the one running stopped at its page; retry after the restart), each with `members` ([Trigger Sync](09-sync-api.md#trigger-sync)). |
| 507 | No room for the write under a storage limit, the space's own or one of the instance's: `code: "storage_exceeded"`, nothing was stored. Do not retry before something was deleted or the limit was raised; a write that makes nothing bigger still passes ([Storage Quotas](17-quotas-pagination-oidc.md#storage-quotas)) |

**A client that meets a `code`, or an audit `operation`, it does not know acts on the HTTP status** (and `Retry-After`, where the answer carries one): new codes are added within a status and never change what that status asks of the caller, so an unrecognised one is handled as its status is. A client that meets a `status`, an `outcome`, a `held` reason or a `rounds[].outcome` it does not know acts on the HTTP status too.

---

## Phase times (`Server-Timing`)

Every answer carries a `Server-Timing` header (W3C Server Timing) with the milliseconds the request spent in each phase it met:
`total;dur=12.34, auth;dur=0.31, rate;dur=0.04, door;dur=11.90, ...`. A phase that ran more than once adds `desc="n=<count>"`.
`total` runs from the request's arrival to its headers, so an answer the body parser refuses (a JSON body that does not parse, one over the
size limit) carries it too; `door` is `total` less `auth` and `rate`, and the phases below lie inside it and may overlap. The phases a
door names:

| Door family | Phases beyond `total`, `auth`, `rate` and `door` |
|---|---|
| SPARQL query (REST and MCP `sparql_query`) | `parse`, `members`, `schema` (only when the schema checks were computed, not read from their cache), `verdict`, `plan`, `run`, `render`; `scope` on a view |
| SPARQL Update | `members`, `schema`, `plan` and `run` as the query names them |
| RDF export, Linked Data, a SPARQL view's CONSTRUCT | `members`, `schema`, `verdict`; `scope` on a view |
| Recall (REST and MCP `recall`) | `embed`, `search`, `fresh`, `text` (the text search, run beside `embed`, `search` and `fresh`), `lexical` (its fusion, with `introduce`), `rerank`, `hydrate`; `scope` on a view |
| Record writes (every kind, REST and MCP) | `links`, `read`, `decide`, `version`, `write`, `index` (the triple index taking the write), `after` (link rows and the embedding job, run beside `index`) |
| Filter, traverse, record reads, files, sync | `scope` on a view |

On MCP the same figures ride in each tool result's `_meta` under `ythril/server-timing`, as `{ "<phase>": { "dur": <ms>, "count": <n> } }`:
an MCP answer is a stream whose HTTP headers leave before the tool runs, so its header names only `auth` and `rate`. A JSON-RPC error
(a call the protocol refuses before any tool runs) has no `_meta`. The figures are diagnostics: a client never branches on them. A recall's
`embed` is cheap for a text the same token sent in the last ten minutes (its query vector is kept for that token alone); a text another token
sent costs the model call, so no token learns what another searched.

---

## Rate Limits

| Scope | Limit | Keyed by | Applies To |
|---|---|---|---|
| Auth | 10 / min | source IP | Token creation, setup, invite/apply |
| Global | 300 / min | client | Requests with no credential — the pre-auth backstop |
| Per token | 1 200 / min by default (300 before 6.4), **settable** | token id | All authenticated endpoints, once the token is resolved |
| Sync | 2 000 / min | client (peer) | Sync API endpoints |
| Notify | 60 / min | client | `GET /api/notify`, `POST /api/notify` |
| Bulk wipe | 5 / min | client | `POST /api/delete_space_data` |
| Heavy calls | 5 / min, **one count per token** across all of them and both doors | token id (the IP when it has none) | `delete_space_data`, starting an ingest run, and [`file_stamp_report`](06-spaces-api.md) (`POST /api/spaces/:id/file-stamp-report`, `POST /api/file_stamp_report`, the MCP tool). The sixth call in a minute is a `429` whose sentence names the call |
| Second-factor lockout | 5 wrong codes in 15 minutes | token id, and the source address where it can be trusted | Every door that asks for a code. The sixth attempt is `429 MFA_LOCKED` ([below](#wrong-second-factor-codes-lock-the-token)) |
| Flood backstop | 3 000 / min | source IP | Every request from an address that no token's own limit meters. A request a valid token's own limit meters is not counted, whatever its answer; the probes `/health`, `/ready`, `/metrics` are not counted either |

**"Keyed by client" means your budget is your own.** The limiter buckets on the credential you present —
the `Authorization: Bearer` token, or the MCP `?token=` parameter — so one busy integration cannot spend
another's allowance. This matters most in the default Docker deployment: with no reverse proxy in front,
every request reaches Ythril from the same Docker gateway address, so an IP-keyed limit would be a single
shared bucket for the whole instance. The credential is hashed before it is used as a key; it never
appears in a key, a log line, or a header.

Requests with **no** credential (login, setup, an anonymous probe) key on the source IP — that is the only
identity they have — and IPv6 addresses are normalised to their `/64` so a client cannot rotate through
addresses it already owns.

### Request bounds — what one request may carry

A rate limit bounds how OFTEN you call; these bound how much one call may ask for. Every one is the same number on
the REST route and the MCP tool — both read it from one place — and a request past one is **refused with a `400`
naming the field and the bound**, never served smaller. The wording is the same on every door:
`` `tags` may hold at most 100 entries (got 101) ``.

| What | Bound | Where it applies |
|---|---|---|
| `tags` on one record | 100 | every write of a fact, entity, edge, chrono entry or file, an inline edge's own `tags`, the `recall` tag filter, and the sync door |
| `fact` text | 50 000 characters | every write door, and a fact pushed by a peer (`POST /api/sync/facts`) |
| `linkEntities` / `linkFacts` / `linkChronos` | 1 000 each | every write that attaches links |
| `edges` written inline with a record | 500 | every create and update that takes `edges` |
| `deleteFields` | 100 paths | every update |
| `edgeLabels` on a traversal | 100 | `graph_traverse`, and `traverse` on `recall` / `similar` |
| a list of space ids, or of network ids | 1 000 | a network's `spaces`, a personal view's `members` (`["*"]` counts one), a webhook's `spaces` and `networks`, a space reorder, the invite bundle's `spaces` / `networkSpaces` |
| personal views one owner holds | 50 | `POST /api/views`, `view_create`, and a copy to the owner (a copy counts against the receiver's 50) — [Personal views](06d-personal-views.md) |
| an array of a fixed set (`types`, `kinds`, webhook `events`) | the size of the set | a value may not repeat past it |
| `folders` on a space create | 100 | `POST /api/spaces`, `save_space` |
| `ids` in a conflict bulk-resolve | 2 000 — the most the conflict list shows | `POST /api/conflicts/bulk-resolve` |
| copies the named conflicts hold, in one bulk-resolve | the same as `ids` (a row stands for every copy one peer sent of one file); more is a `400` before any file is touched — name fewer ids | `POST /api/conflicts/bulk-resolve`, `bulk_resolve_conflicts` |
| a notify event's `data` | 8 KiB serialised | `POST /api/notify` |
| `sessions` / turns in one `ingest` | 1 000 sessions, 20 000 turns between them | both doors of `ingest` |
| `ingest` runs in progress at once | 4, instance-wide | a fifth start is a `429` until one finishes |
| open live-event streams | 200 per stream kind | `GET /api/brain/spaces/:id/events`, `GET /api/about/logs/stream` — a `503` with `Retry-After` |

**Left open on purpose, and why they cost nothing unbounded:** `skip` (it passes over rows; the query deadline or the
answer's own window bounds it), `maxChars` / `maxBytes` / `maxTokens` (resolved into a fixed range and echoed back as
`budgetChars` / `budgetBytes`), `recall`'s `topK` (documented "no ceiling"; the answer budget bounds what returns),
and `filter`'s `limit` (documented "not capped" — what is **read** is bounded instead, see
[the filter body](04-brain-api.md)). A property VALUE is a value, not a count.

### The per-token quota is settable, and there are two tiers

Added in 3.3.0. The number a token gets is resolved in this order:

1. the token's own `rateLimitPerMinute`, set by an instance admin, or by a space admin for a token in scope;
2. `YTHRIL_RATE_LIMIT_PER_MINUTE`, set by whoever runs the instance;
3. **1 200 / min** (300 before 6.4). A request with no credential stays at the global limiter's 300.

The space-admin tier in step 1 is deliberate (owner decision D-68, 2026-11-04): a space admin sets the quota of any token in
scope of their space, the admin's own token included, as 6.2.0 shipped it.

So an instance that configures neither tier behaves exactly as it did before.

**Absent on a token means INHERIT, not unlimited.** Most tokens carry no value at all, and that is the
default state rather than an escape from the limit.

`GET /api/tokens` and the MCP `list_tokens` tool both return two fields, and you almost always want the
second: `rateLimitPerMinute` is what somebody SET, and `rateLimitEffective` is the number actually
enforced. Read the effective one to answer *why is this client getting 429*.

**`YTHRIL_RATE_LIMIT_PER_MINUTE` is a ceiling, not just a default.** When it is set, a per-token value above
it is refused with a **403** naming the ceiling — never accepted and quietly reduced. If you automate token
creation, that 403 means infra owns the number and your request asked for more than it allows.

**The global limiter STEPS ASIDE once you present a credential.** It runs before authentication and cannot
know which token you are — the limit is a property of a record that has not been read yet — so it applies to
requests carrying no credential at all: login, setup, an anonymous probe. Present one and the per-token quota
is the only rate limit on the request (the per-address flood backstop does not count a request your token's own
limit meters, below).

That changed in 3.6, and it is a fix rather than a loosening. Before it, the global limiter's fixed 300/min
keyed on a hash of your credential, so it gave every token its own 300 bucket and the real limit was
`min(300, rateLimitPerMinute)`. Setting 1 000 granted nothing while `rateLimitEffective` reported 1 000 —
three different numbers for one quota. **If you set a per-token limit above 300 and saw no change, that is
why.**

Nothing is now unbounded that was bounded before: the global limiter never restrained a flood of INVENTED
credentials either, because it is keyed per credential and each new string minted a fresh bucket. The flood
backstop below is what closes that, and it never steps aside for a credential you merely present: an
invented bearer is metered by nothing.

The **flood backstop** is a per-address ceiling in front of every route. It counts the requests of an address
that **no token's own limit meters**: anonymous requests, invented bearers, a valid token refused before its
limit is asked (not an admin, `MFA_REQUIRED`, `MFA_INVALID`, `MFA_LOCKED`, a space it cannot reach), unknown
paths, static files, the app's own pages, and a token's own `429`. A request that a valid token's own limit
admitted is **not counted**, whatever its answer: that limit and the token's grant bound it, so three busy
tokens behind one gateway, NAT or proxy address never reach the backstop together, however high the quotas are
set. It exists because per-client keying alone would let a flood of random bearer strings mint an unbounded
number of buckets. You should never see it in normal operation, and its `429` says it counts an address's
requests that no token's own limit covered, so it never sends you to a token's quota. (A metered request that
finishes in a later minute gives back that later minute's count: at most one request per stream.)

> **Behind a reverse proxy, set `TRUST_PROXY`** (see the environment table above) to the exact number of
> proxy hops. Without it `req.ip` is the proxy's address, so the auth limiter and the flood backstop
> collapse to one bucket for all traffic through that proxy. Do not use `true`: it trusts the entire
> client-supplied `X-Forwarded-For` chain, which lets a caller spoof the address those limits key on. The
> second-factor lockout's address key counts only behind a configured `TRUST_PROXY` (or for a public socket
> address), for the same reason. A change of `TRUST_PROXY` applies on restart.

### Wrong second-factor codes lock the token

When MFA is on, every door that asks for a code counts the wrong ones: the `X-TOTP-Code` header of an MFA-gated
route, `POST /api/mfa/verify`, and the live code a token needs to be made or edited `mfa: 'exempt'`. **5 wrong
codes inside 15 minutes lock the token**, and the source address too where it can be trusted (behind a configured
`TRUST_PROXY`, or when the socket's own address is a public one; behind the default Docker gateway only the
token is counted). The 1st to 5th wrong code is answered as before (`403 MFA_INVALID`, `403 MFA_REQUIRED` at the
exemption door, `200 { "valid": false }` at `verify`). From the sixth attempt on, a correct code included, the
answer is:

```text
HTTP/1.1 429 Too Many Requests
Retry-After: 540

{ "error": "MFA_LOCKED", "code": "MFA_LOCKED", "key": "token", "retryAfterSeconds": 540,
  "retryable": false, "message": "..." }
```

`key` is `token` or `address` (the token is named when both are locked); `retryAfterSeconds` is the wait until the
oldest wrong code leaves the 15 minutes, never below 1, and `Retry-After` carries the same number. **Do not prompt
for another code and do not retry:** a locked attempt is not verified, so it spends no code, and no code can
open the lock before the wait is spent. A token that is locked is answered `429` even when it sends no code. Only a
guess counts: a request with no code, a code already used (a replay), a code from a few minutes ago (a stale, cached
code) and a request while MFA is off are refused like a wrong code, and counted for nothing. The count is kept in
the server's memory: a restart clears it. Each lock that starts writes one `mfa.locked` [audit row](13-audit-log-api.md)
and counts `ythril_mfa_lockouts_total` ([metrics](11-setup-api.md)); a lock cannot be lifted from the API, and waiting is the
recovery. Making a token over the instance quota ceiling (`POST /api/tokens`) is refused before any code is asked, so a refused body neither spends nor counts a code.

Rate limit headers follow the IETF draft-7 format: a single combined `RateLimit` header plus a `RateLimit-Policy` header (the legacy draft-6 `RateLimit-Limit` / `RateLimit-Remaining` / `RateLimit-Reset` headers are not emitted):

```text
RateLimit: limit=1200, remaining=1197, reset=42
RateLimit-Policy: 1200;w=60
Retry-After: 42
```

Every response includes an `X-Request-Id` header (UUID), and **every server log line the request's own work
produces carries the same id** — so a failing call can be quoted by id and its log lines found by grep. Lines
written outside a request (boot, the TTL sweep, the background storage walk) carry no id, which is what stops a
search for a real one from matching them. The one exception is a line logged from an event callback that fires
after the handler returns (a connection close, a child-process error); today those are debug-level only.

---
