# Tokens API

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Tokens API

Base path: `/api/tokens`.

- `GET /api/tokens/me` requires any valid token.
- The read-only list `GET /api/tokens` requires an **admin** token (but not MFA).
- All **mutating** token routes (create/rename/delete/regenerate) require admin scope **and** MFA where enabled.
- A **space administrator** is admitted by those guards and then narrowed: every one of them bounds the caller by the spaces it administers and refuses a token that reaches spaces outside them. Data access the caller also holds (a floor, or a row on another space) never widens that. It holds for reading the list (fewer rows), minting (an out-of-scope grant is refused), editing, **rotating** and **revoking**. A token that holds `createSpaces` or `instanceAdmin`, is bound to a network peer, or has no rights matrix can be edited, rotated or revoked only by an instance administrator (`403` for anyone else, the space-admin floor included).

### Current Token Context

```http
GET /api/tokens/me
```

Returns the effective identity and permissions of the caller token.

**Response** `200`:

```json
{
  "id": "tok_abc123",
  "name": "MCP Agent",
  "prefix": "abc123",
  "rights": {
    "instanceAdmin": false,
    "createSpaces": false,
    "floor": null,
    "perSpace": {
      "research": { "knowledge": "write", "files": "read", "schema": "none", "dataQuality": "none", "networks": "none" }
    },
    "spaceAdmin": { "floor": false, "spaces": [] }
  },
  "createdAt": "2026-01-15T10:00:00.000Z",
  "lastUsed": "2026-07-20T09:30:00.000Z",
  "lastUsedIp": "198.51.100.7",
  "expiresAt": null
}
```

Returns the stored token record without its `hash` and without [the three removed scope fields](#the-three-removed-scope-fields), which a record from before 3.1 can still hold. `lastUsedIp` is the address of the last request made with the token, set beside `lastUsed`: the last address only, not a history, and absent on a token never used. It is the request's address as this instance resolves it, so behind a reverse proxy it is the client's address only when `TRUST_PROXY` trusts that reverse proxy; otherwise it is the reverse proxy's. Like `lastUsed` it is kept in memory and written with the next configuration save, and it is never replicated. MCP `list_tokens` returns the same field. **Whose address a caller reads:** an instance administrator reads every token's; any other caller (a space administrator listing or editing tokens) reads its own token's and `null` for the rest, the instance administrator's included. MCP `list_tokens` is instance-administrator only. Besides the fields above it also includes `peerInstanceId`, `schemaLibrary`, `oauthClientId` and `approvedByTokenId` when those apply to the token. `approvedByTokenId` is on an AI connector's token: the id of the token whose holder approved the connector at the consent step. It is local to this instance (tokens are never replicated) and an id, not a live link: the approving token may since have been revoked, in which case the id resolves to nothing in `GET /api/tokens`, and the connector is not revoked with it. The settings table marks a peer's token (**Peer**) and a connector's token (**Approved by** and the first characters of that id).

---

### What a right grants

```http
GET /api/tokens/rights-catalog
Authorization: Bearer <token>
```

**Authenticated, not admin** — the caller who most needs this is one reading the rights they themselves hold.

```json
{
  "areas": ["knowledge", "files", "schema", "dataQuality", "networks"],
  "rungs": ["none", "read", "write", "admin"],
  "implications": [
    { "when": "knowledge", "atLeast": "write", "grants": "schema", "rung": "read" }
  ],
  "derivedRungs": [
    { "id": "spaceAdmin",
      "requires": { "knowledge": "admin", "files": "admin", "schema": "admin", "dataQuality": "admin" },
      "grants": "That space’s own tokens (listing, minting and editing) and that space’s own settings, schema and index rebuilds.",
      "excludes": "Nothing instance-shaped: it cannot grant `instanceAdmin` or `createSpaces`, cannot set a floor, and cannot reach, mint for, or edit tokens for any space it does not administer — it does not even list them." }
  ],
  "routes": [
    { "area": "knowledge", "method": "POST", "route": "/api/brain/recall", "needs": "read" },
    { "area": "files", "method": "DELETE", "route": "/api/files/:spaceId", "needs": "write" },
    { "area": "dataQuality", "method": "POST", "route": "/api/contradictions/:id/resolve", "needs": "write",
      "alsoNeeds": [{ "area": "knowledge", "needs": "write", "of": "record" }] }
  ],
  "notAreaScoped": [
    { "route": "/api/spaces/:id/rename",
      "why": "Renaming a space is Space-admin, which is a column in the approved design but not one of the four DATA areas this inventory covers." }
  ]
}
```

**`alsoNeeds`** is on a route that changes a second area: a review door is priced by its queue's area (`dataQuality`),
and resolving a contradiction or merging a duplicate also needs `knowledge: write`, resolving a file conflict
`files: write`, in the space of the record it changes (`of: "record"`), a save's target space (`"target"`) or the space
of an unfinished resolve it undoes (`"claim"`). A route without one has no `alsoNeeds` key. Lacking it answers `404`, as
for a record the token cannot see.

**The `networks` area** governs sharing a space with other instances, per space:

| rung | what it lets a token do |
|---|---|
| `read` | see a network that carries the space — listed, and readable by id |
| `write` | create a network with the space, and leave a membership **it** established |
| `admin` | change a network's settings, and leave a membership **any** token established |

A network carries several spaces, so an act on it needs the rung on **every** space it carries; one short is
refused with a `403` naming it. A network you may not see is a `404`, never a `403`. A membership that predates
the column has no recorded establisher, so leaving it needs `admin`. Space admin (`spaceAdmin`) does not grant the
`networks` cells — `derivedRungs[spaceAdmin].requires` still names the four data areas — but it is
**enough for the two acts that share its own spaces**: a token administering every space an act touches may create
a network with them, join one mapped onto them (onto a new space too, with `createSpaces`), see it, and generate
its invite. Otherwise joining a *remote* network needs `write` — and `createSpaces` plus a floor of `write` for any
space the join would create. Peers, topology, votes and sync stay instance-admin, and so do invites except for that
space admin.

**`networks` is optional in a matrix body and `none` when absent**, so a four-area matrix is still valid. Every other area is required; an unknown area name is a `400`.

This is the table the server **enforces** against, not a description of it, so it cannot disagree with the gate.
Use it instead of maintaining your own map of rights to endpoints.

**`needs` is the lowest sufficient rung, and rungs contain the ones below.** So the endpoints reachable at
`write` are every route in that area whose `needs` is `read` *or* `write` — filter with
`rungs.indexOf(needs) <= rungs.indexOf(yourRung)`. A list of only the routes whose `needs` equals your rung
would understate what you hold.

`none` reaches nothing, and no route is ever listed with `needs: "none"`.

**A `HEAD` is checked, answered and audited as the `GET` row of its route**, and a request that no row and no `notAreaScoped` entry decides is refused `403` with `code: "route_unclassified"`.

**Through a personal view** a token reads, at call time, the members it reaches where it holds the read rung the door's
area needs; a member it does not read drops out of that call. A view never writes, so no write rung is judged against
one, and **no rights row can name a view**: rights name spaces, and the view's members are judged against them each
time. A view of another token answers as an id that never existed ([Personal views](06d-personal-views.md)).

**Token management and views.** Revoking a token deletes the views its owner holds at once, and a token that is bound to
a peer instance cannot own one. A token manager may copy a view to a token it manages
(`POST /api/views/:id/copy`, with the same second factor token management asks).

#### `implications` — a rung one area gives another

One area's rung can entail a rung in another, **in the same space**. Today there is exactly one rule: a token
holding `knowledge: write` also holds `schema: read`, because writing a record against a schema requires
reading that schema, so the pair is not an operator's to get wrong.

Read the rule as: *when `when` is at `atLeast` or higher, `grants` is held at no less than `rung`.*

Three properties worth building against:

- **It is a floor, never an assignment.** A `schema` rung granted outright is never lowered by it.
- **It does not chain.** Each rule is evaluated against what was *granted*, never against another rule's
  inference, so the order of the array is not load-bearing.
- **It is scoped to one space**, and applies to the all-spaces floor within the floor's own scope.

#### `derivedRungs` — the rungs beyond the four areas

**A space administrator holds `admin` in all four areas of one space.** You can **grant that directly**, with `spaceAdmin` on the rights matrix:

```json
{
  "instanceAdmin": false,
  "createSpaces": false,
  "floor": null,
  "perSpace": {},
  "spaceAdmin": { "floor": false, "spaces": ["work"] }
}
```

`requires` is what the grant RESOLVES TO, `grants` is what it unlocks **beyond** what the four rungs already
give, and `excludes` is the containment. Read `excludes` if you are building against it: **it is never
instance-wide.** It cannot grant `instanceAdmin` or `createSpaces`, cannot set an all-spaces floor, and
cannot reach, mint for or edit tokens for any space it does not administer — it does not even list them.
Those rules are red-teamed, not aspirational.

**The four rungs are not the grant.** `spaceAdmin` resolves to `admin` in every area it covers, so a space
administrator holds all four; the reverse does not hold. A token whose four areas are all at `admin` for a space
has full access to its data and does not administer it: it cannot manage the space's tokens or change its
settings. Grant `spaceAdmin` when that is what you mean.

**Two forms: by name, and on the floor.** `spaceAdmin.spaces` administers the named spaces and nothing else.
`spaceAdmin.floor: true` administers EVERY space, including ones created later, so it is priced like any other
floor: a minter can grant it only while holding `admin` on the floor in each area it resolves to, and a space
administrator by name can never grant a floor at all. A token holding the space-admin floor can delegate an
`admin` floor in each of those areas, because that is what it holds everywhere. The `networks` area is its own
column in both forms: administering a space does not grant membership of its networks.

**An instance administrator holds the space-admin floor, stored on the token.** Granting `instanceAdmin: true`
through any door — `POST /api/tokens`, the MCP mint, the OAuth connector mint, or a rights edit — writes
`spaceAdmin.floor: true` into the stored matrix, so the token holds every right on every space, present and
future, and `GET /api/tokens` shows it. Clearing `instanceAdmin` afterwards leaves the floor in place; clear it
explicitly if the token should lose it. An instance-admin token stored without it (written by 5.0–5.3) is
repaired at startup, and the log names each token changed: *"Restored the space-admin floor on N instance-admin
token(s) stored without it"*.

To show it in your own UI: read `rights.spaceAdmin` — `floor: true`, or the space listed in `spaces`. `requires`
says what the grant resolves to; it is not a test for holding it.

**That is what Ythril's own matrix does**: the `Space admin` column reads the grant, and setting it writes
`spaceAdmin` in ONE update of the whole rights object. Write it whole for the same reason a patch is whole:
several sequential updates let a reader observe intermediate states that nobody asked for.

The stored matrix is *not* rewritten — `GET /api/tokens` returns what was set. Resolve the effective rung by
applying this table on read; do not persist the result, or a rung that exists only while `knowledge` is
`write` will outlive it being lowered.

The same resolution governs both doors. A capability refused over REST is refused over MCP for the identical
reason, because `effectiveRung` is the single place either surface asks what a token holds.

#### `notAreaScoped` — the space-scoped routes NO area governs

Some space-scoped routes are deliberately outside the four data areas, and each carries the reason. Renaming a
space is Space-admin. Reading which tokens reach a space is a read of **auth** state, not of the space's
contents. Per-space usage counters are instance observability that happens to be keyed by space.

**Why this is published rather than left implicit.** Without it, a route absent from `routes` would be
indistinguishable from one nobody had classified, and a grid of four areas would read as complete while routes
sat outside all of them. Same argument as
`routes` itself: the list the server decides from is the only description of a right that cannot be wrong.

**No `method`, unlike `routes`.** An exemption is a claim about what the route *is*, so it covers every verb on
that path. `routes` keys on method + path because `GET` and `DELETE` genuinely need different rungs; an
exemption does not have that shape.

**What it does not mean.** Not "unauthenticated", and not "ungoverned". Reach is still enforced — a token that
cannot touch the space cannot call these either — and each route keeps its own guard, which for all of them
today is admin or space-admin. What the field says is only that *the four-area grid* is not the thing deciding.

Absent on a server that predates the field. Read that as an empty list, never as an error.

---

### What each field of the space update body requires

`PATCH /api/spaces/:id`, MCP `update_space` and MCP `schema_update` answer to the area that owns each field, not to the
route. A token needs **one** of: the instance administrator, the space's administrator (`admin` on all four areas), or
the rung named here on that space. A refusal is a `403` naming each field and its requirement, so one save produces one
conversation with whoever grants rights rather than one per field. A body mixing a field you may set with one you
may not is refused whole.

| field | requires |
|---|---|
| `label`, `meta.purpose`, `meta.usageNotes` | space administrator — the space's own description of itself, which no data area owns |
| `maxGiB` | **instance administrator** — it is the space's share of the host's disk, not a setting of the space |
| `faceDescriptorDims` | `files` **admin** — changing the width invalidates every stored face descriptor |
| `documentExtraction`, `imageAnalysis`, `audioAnalysis`, `videoAnalysis`, `textAnalysis` | `files` write |
| `meta.typeSchemas`, `typeSchemasMode`, `meta.whenDuePasses`, `meta.stampSkew` | `schema` write — a type whose `rules` change is the next row |
| `meta.typeSchemas.<kind>.<type>.rules` (a type's rules, when the body changes them) | `schema` **admin**, the row of `meta.rules` |
| `meta.rules` | `schema` **admin** — a rule can start refusing writes that used to succeed, at either level |
| `targetNetwork` | `networks` write — it proposes the meta to one network as that network's definition; see [Network Schema Layers](06a-schema-api.md#settling-a-clash-propose-a-definition-to-one-network) |
| `meta.validationMode`, `meta.strictLinkage` | `schema` **admin** — enforcement: flipping either makes writes that used to succeed start failing |
| `meta.suppressEmbeddings` | `knowledge` **admin** — recall silently stops finding anything written afterwards |
| `recordTtlDays` | `knowledge` **admin** — it deletes records on a clock |
| `unknownWriteFields` (top level) | `schema` **admin** — it makes writes that succeeded start failing; the instance administrator and the space administrator may always set it |
| `completeLinkage` | **nobody**, an instance administrator included. It is set by the link conversion, by space creation, and by a start that finds no 4.x link array in the space; with the 4.x link arrays gone there is no other shape for a space to be read through, so turning it off would leave it unable to answer about connections at all |
| `dupeRules`, `dupeMergeSurvivor` | `dataQuality` write |
| `dupeRulesOnInsert` | `dataQuality` **admin** — merges then happen ON WRITE, without anyone looking |

**`update_space` on MCP needs the space administrator** for every key it takes, `unknownWriteFields` included; the REST
`PATCH` prices that key at `schema` admin, as the row above says. A token that may change the setting on REST but not
through `update_space` is answered by the MCP tool's own refusal.

**A type's rules are priced as `meta.rules`, on every route that can carry one.** The single-type
`PUT /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName` is `schema` write, **and `schema` admin when the type's
rules differ from the stored ones**, with the same `403` text as `PATCH` (`Not allowed to change
meta.typeSchemas.<kind>.<type>.rules (admin on schema)`); a read-only token is refused first. A type sent back with the
rules the store already holds is not an edit of them, so a schema writer can still change the rest of a type that
carries rules. The comparison is against the definitions the write is merged over: this instance's own, or the
targeted network's layer.

**The live check reads the schema.** `POST /api/spaces/:id/validate-schema` and MCP `schema_validate` need `schema`
`read` — the route is in `routes` of the rights catalog, the tool in the MCP tool rights, and both are audited as
`space.schema.validate` when the instance logs reads. A stored-data check shows the stored **value** of a violating
property only to a caller who also holds `knowledge` `read` on the space (or an instance administrator); otherwise each
row comes without its `value`. `GET /api/spaces/:id/schema-layers` and MCP `space_schema_layers` need `schema` `read`,
and reordering the networks needs `schema` `admin`.

**Every sync read asks the area of its rows.** `GET /api/sync/meta` and `GET /api/sync/schema-snapshot` ask `schema`
`read` on the space; the record pages and reads by id and `tombstones` ask `knowledge` `read`; `filemeta`, `manifest` and
`file-tombstones` ask `files` `read`; `merkle` asks both. A token without the area is answered `403` with
`<area>_rung` (`schema_rung`, `knowledge_rung`, `files_rung`; see [Sync API](09-sync-api.md)). They are not in the
rights catalog, which lists no sync route. A peer token minted by an invite or a join holds `write` on every area, which
implies each.

---

### List Tokens

```http
GET /api/tokens
```

**Response** `200`:

```json
{
  "tokens": [
    {
      "id": "tok_abc123",
      "name": "Admin",
      "prefix": "ythril_b",
      "createdAt": "2026-03-25T14:00:00.000Z",
      "lastUsed": "2026-03-25T15:30:00.000Z",
      "lastUsedIp": "198.51.100.7",
      "expiresAt": null,
      "rights": {
        "instanceAdmin": true,
        "createSpaces": true,
        "floor": { "knowledge": "admin", "files": "admin", "schema": "admin", "dataQuality": "admin", "networks": "admin" },
        "perSpace": {},
        "spaceAdmin": { "floor": true, "spaces": [] }
      }
    }
  ]
}
```

Note: `hash` is never exposed.

**A deleted space is named by no token.** Deleting a space (`DELETE /api/spaces/:id`, a delete resumed after a restart, or a
config reload that lists it in `removeSpaces`) removes its id from every token's `rights.perSpace` and
`rights.spaceAdmin.spaces` in the same step, and the first start after upgrade removes ids of spaces deleted earlier. A list
that empties stays empty: such a token reaches no space, and it is never widened to every space. Renaming a
space (`PATCH /api/spaces/:id/rename`) moves both to the new id. MCP `list_tokens` answers the same rights.

**A token names only spaces this instance carries.** `POST /api/tokens` and `PATCH /api/tokens/:id` answer `400` with an `error`
naming the id when `rights.perSpace` or `rights.spaceAdmin.spaces` names a space that is not configured, is not the built-in
`general` and is not a space of one of the instance's networks; nothing is written and no code is spent. The first start after
upgrade keeps the same ids and removes only the others, logging one line per token with the ids it removed.

---

### Create a Token

```http
POST /api/tokens
```

```json
{
  "name": "MCP Agent",
  "rights": {
    "instanceAdmin": false,
    "createSpaces": false,
    "floor": null,
    "perSpace": {
      "general": { "knowledge": "write", "files": "write", "schema": "read", "dataQuality": "read" },
      "research": { "knowledge": "read", "files": "read", "schema": "read", "dataQuality": "none" }
    }
  },
  "expiresAt": "2027-01-01T00:00:00.000Z"
}
```

**Fields:**

| Field | Notes |
|---|---|
| `name` | Required. Human-readable label. |
| `rights` | The per-space permission matrix. **This is how scope, admin and read-only are all expressed** — see [The three removed scope fields](#the-three-removed-scope-fields). |
| `expiresAt` | ISO 8601 expiry timestamp. Omit for non-expiring. |
| `peerInstanceId` | Bind this token to a network peer (UUID). Required for tokens a peer will present on the `/api/sync/*` **data-write** endpoints in manually-configured networks — the invite handshake sets it automatically. **Only an instance administrator may send it**; any other caller is answered `403`, and the `token.create` audit entry records the bound peer id. A token bound to a peer is that peer to every sync door, so the administrator of one space cannot hand one out, and cannot rotate, edit or revoke one either (`403`). |
| `schemaLibrary` | `true` to issue a **library access token**. See below. |

#### The three removed scope fields

**`spaces`, `admin` and `readOnly` are in no answer, and no door accepts them.** `POST /api/tokens` refuses them since 4.0;
since 7.0 no token answer carries them and `PATCH /api/tokens/:id` refuses them too. Sending one is a `400` that names its
replacement and lists it in `removed`:

| Removed | Send instead | Read instead |
|---|---|---|
| `spaces: ['a','b']` | `rights.perSpace`, keyed by space id | Every space when `rights.floor` holds a rung above `none` or `rights.spaceAdmin.floor` is `true`; else the spaces with such a rung in `rights.perSpace` and those in `rights.spaceAdmin.spaces` |
| `admin: true` | `rights.instanceAdmin: true` | `rights.instanceAdmin` |
| `readOnly: true` | `rights.floor` with read rungs | No `write` or `admin` rung in `rights.floor` or `rights.perSpace`, and neither `rights.instanceAdmin` nor a `rights.spaceAdmin` grant |

The matrix can express everything the three could: every pre-matrix token has its matrix derived from exactly
those three fields, and a check holds that derivation to never granting more than the original.

**The refusal names the replacement rather than answering *unrecognised field*.** A strict schema alone
would tell you that you are wrong without telling you what to do, on the endpoint most integrations meet
first.

**Existing tokens keep working, but the old fields are not read at all.** **A token that reaches this
instance with no rights matrix reaches nothing.**

What keeps a pre-matrix token working is that it never arrives without a matrix. One is derived from those
three fields **in memory, on every start**, and every other way a token comes into being carries one
already — a personal access token gets one when it is created, and an OIDC session carries one per request
from its claim mapping. The fields may still sit in `config.json`; nothing enforces from them.

**A space-restricted administrator minting a token is judged on the matrix.** The mint route decides *outside
your scope* with the same function the edit routes use, so a matrix-only request needs no `spaces` array. A
request without `rights` is judged on the matrix the token would be stored with, which is a `write` floor on
every space: an instance administrator gets that token, and a space-restricted administrator is refused (`403`)
and must name its own spaces in `rights`.

**A token made for one purpose does not mint.** A peer-bound token (`peerInstanceId`) and a library access token
(`schemaLibrary`) each exist for a single door, so `POST /api/tokens` answers `403` to either one before it reads the
body: a peer token whose rights were raised would otherwise hand out tokens with its own matrix and no peer binding,
which a peer's revocation would not reach. Mint with your own token. The same two kinds cannot approve an AI connector
either (see [MCP](16-mcp.md)); a connector's own token can.

**A peer-bound token stores no file as this instance's own upload.** A peer delivers files through the sync door
(`POST /api/files/:spaceId`, as an arrival), and that door refuses `description`, `tags`, `properties` and `ttlDays` with a
`400`: a peer's file metadata arrives by metadata sync. The `write_file` tool, on MCP and on `POST /api/write_file`, is a
user door and answers a peer-bound token `403` (it is not offered in that token's `tools/list`).

**A peer-bound token reaches only the sync doors.** It is a peer's sync credential, so every route and tool but the ones
the sync protocol uses answers it `403 { code: "peer_door" }`: `/mcp` and every REST tool door included. The doors it
reaches are `/api/sync/*`, `GET` and `POST /api/files/:spaceId` (file sync's list, download and upload) and
`POST /api/notify`. On the file door it also meets the sync doors' own checks: a space no network shared with that
peer carries is `403`, and an upload from a peer this instance only pushes to is `403`. Use your own token for
everything else.

> **What `rights.instanceAdmin` is *not*:** holding the `admin` rung in every space is a different thing. That grants those spaces, and says nothing about spaces created
> tomorrow or about instance-shaped routes like joining a network — only `instanceAdmin` or an all-spaces
> floor does. **Creating a space is `createSpaces`** (or `instanceAdmin`), on every door — `POST /api/spaces`,
> `save_space` and a network join — and the token that creates a space becomes its administrator: the space is
> added to its `rights.spaceAdmin.spaces`, audited as `token.creator_grant`.
>
> **OIDC sessions are unaffected.** They derive their matrix per request from the claim mapping and store
> none, so a grant to one — such as a creator's — has nowhere to persist; the mapping is what decides what an
> OIDC session reaches.

**Response** `201`:

```json
{
  "token": { "id": "...", "name": "MCP Agent", "prefix": "ythril_x", ... },
  "plaintext": "ythril_xK9mPq..."
}
```

> **Two keys, and only one of them is a credential.**
>
> | key | what it is |
> |---|---|
> | `token` | **The record**, not the secret — id, name, prefix, flags, scoping. Safe to log, store and display. It carries no credential. |
> | `plaintext` | **The secret.** Shown once, never retrievable again. Treat it as you would a password. |
>
> The names invite the opposite reading, and the mistake is silent, so nothing tells you it happened.
>
> `prefix` on the record is the first characters of the secret, kept so a token can be identified in a list.
> It is not enough to authenticate with, and it is the only part of the secret the record contains.
>
> Every other route reinforces the misleading reading: `PATCH /api/tokens/:id` returns `{ "token": … }` and
> `GET /api/tokens` lists records under the same word — all metadata, never a credential.
> `POST /api/tokens/:id/regenerate` is the one that cannot be misread: it returns `{ "plaintext": … }` alone.

#### Library Access Tokens

A **library access token** (`schemaLibrary: true`) grants read-only access to the public schema library endpoints (`GET /api/schema-library/public*`) only. It cannot access brain data, files, MCP tools, or any space.

```json
{ "name": "Remote Catalog Reader", "schemaLibrary": true }
```

Use cases:

- The remote instance's `/public` endpoint is behind an auth proxy (Cloudflare Access, nginx auth, etc.) that requires a Bearer token.
- A consumer instance adds a foreign catalog and stores this token as the catalog's `accessToken`. It is forwarded as `Authorization: Bearer` on every catalog browse request.

Constraints: its `rights`, if sent to create or to `PATCH`, may hold no `instanceAdmin`, no `floor`, no `perSpace` grant and no `spaceAdmin` grant — any of them answers `400` (*"A schemaLibrary token cannot have admin or space access"*). Every route outside the library answers it `403`, whatever its `rights` say. Multiple library access tokens may coexist.

---

### Regenerate a Token

```http
POST /api/tokens/:id/regenerate
```

Issues a new plaintext credential for an existing token record. The old value is invalidated.

**Response** `200`:

```json
{ "plaintext": "ythril_newValue..." }
```

---

### Edit a Token

```http
PATCH /api/tokens/:id
{ "name": "new label" }
```

The editable fields are **`name`** (1–200 chars, same bound as create), **`rights`** (the per-space matrix
— see [Create a Token](#create-a-token) for the shape and the capping rules), **`mfa`**
(`inherit` | `exempt` | `required`) and **`rateLimitPerMinute`**: a whole number, or `null` to clear it so the token
inherits the instance value again, refused with `403` above the instance ceiling and `400` when malformed, as on
create, and **`expiresAt`**: an ISO 8601 datetime, or `null` for never, validated as on create (a malformed one gets
the same `400`). A date in the past is refused with `400` and a body of the same shape (`{ "error": "expiresAt: is in
the past; …" }`): it would cut every client off at once, so end a token now with `DELETE` (revoke). Create still
accepts a past date. The stored value sent back unchanged is not an edit, so an expired token read back
round-trips. Changing the expiry of a token with `mfa: "exempt"` asks a current TOTP code when the instance's second factor is on (`403` `MFA_REQUIRED` without one), even from that token itself, as granting the exemption does. A token bound to a network peer (`peerInstanceId`) keeps the expiry
its network handshake sets: a different `expiresAt` on one is a `400` naming the field. Send any combination, any
one of them alone included. The secret is untouched; use regenerate to rotate it. Audited as `token.update`, with
the second factor, the quota and the expiry recorded on both sides of the diff.

| Refusal | Meaning |
| --- | --- |
| `400` | `rights` would give a [library access token](#library-access-tokens) admin or space access |
| `409` | the edit would take `instanceAdmin` from the last administrator token that counts (see [Revoke a Token](#revoke-a-token)), or set `mfa: "required"` on it while no second factor is set up: set up the second factor first. Nothing is changed |

> **A SPACE ADMINISTRATOR may manage only the tokens of the spaces it administers.** A token is X's administrator
> when its rights grant `spaceAdmin` for X (`rights.spaceAdmin.spaces` names X). The `admin` rung on all four data
> areas of X is **not** the same thing: it is full access to X's data, not authority over X's tokens or settings.
> A space administrator is admitted here, and then held to a narrower rule than an instance administrator:
>
> - its authority is the spaces it administers and **nothing else**. Data access it also holds, a floor
>   (even `knowledge: read`) or a row on another space, never widens which tokens it may manage;
> - it may set `rights.perSpace[X]` and grant `spaceAdmin` only for spaces X it administers;
> - it may **never** set `instanceAdmin` or `createSpaces`, and never grant the space-admin floor;
> - it may **never** set `floor` — a floor applies to every space *including ones that do not exist yet*, so however
>   modest its rungs look, it is instance-wide in effect. It is refused rather than capped, because there is no
>   per-space version of it to cap to;
> - it may only edit a token whose own reach is inside the spaces it administers. A token that reaches every space
>   (a floor), holds `instanceAdmin` or `createSpaces`, is bound to a network peer, or has no rights matrix is refused.
>
> A token holding the **space-admin floor** (`rights.spaceAdmin.floor`) administers every space, so it may manage
> any space's tokens, but still not one that holds `instanceAdmin` or `createSpaces`, is bound to a network peer or
> has no rights matrix, and it may not grant `instanceAdmin` or `createSpaces`. Only an instance administrator has
> no limits here.
>
> Each refusal answers `403` with a `refusals` array naming what was rejected, so a client can report the specific
> reason rather than "forbidden". `POST /api/tokens`, `PATCH`, rotate, `DELETE` and a personal-view copy apply the
> same rule.
>
> **`GET /api/tokens` is scoped by the same authority**: an administrator of named spaces sees only the tokens whose
> reach is inside them. A space-admin floor and an instance administrator see every token, including ones they may
> not manage.

<!-- markdownlint-disable-next-line MD028 -->

> **What a space administrator reaches.** It reaches the token routes and is then held to exactly the rules above.
> It also reaches **its own space's settings** — see
> [Update a Space](06-spaces-api.md#update-a-space) for which routes and which single field is refused.
>
> What it never reaches is anything instance-shaped: creating a space, joining a network, instance settings,
> the database page. There is no space to scope those to, which is what makes them the instance's.

<!-- markdownlint-disable-next-line MD028 -->

> **Granting `mfa: "exempt"` costs a live TOTP code on the request** whenever MFA is enabled instance-wide —
> the same rule create has, and for the same reason. Admin authentication here is satisfied by an admin token
> that is itself exempt, so without it one exemption could grant the next until the instance-wide switch
> protected nothing. Send the code as `x-totp-code`; without it the answer is `403 MFA_REQUIRED`. The check
> runs before anything is written, so a refused exemption never leaves a half-applied edit. A wrong code is
> counted: after five in 15 minutes the token is locked and the answer is `429 MFA_LOCKED` (`retryable: false`,
> wait `retryAfterSeconds`; `MFA_INVALID` is the same refusal on the ordinary MFA-gated routes) — see
> [the lockout](03-auth-and-limits.md#wrong-second-factor-codes-lock-the-token). The quota ceiling is asked
> first on create, so a body it refuses neither spends nor counts a code.

**Response** `200`: the updated token record (hash excluded).

```json
{ "token": { "id": "…", "name": "new label", "rights": { "...": "…" }, "...": "…" } }
```

#### Sending a token you read back

The response carries the whole record. You can PATCH that record straight back — the fields this route does
not edit are accepted **as long as they are unchanged**, so read-modify-write works without stripping
anything first:

```http
GET  /api/tokens          →  { "tokens": [ { "id": "t_1", "name": "old", "createdAt": "2026-03-25T14:00:00.000Z", … } ] }
PATCH /api/tokens/t_1        { "id": "t_1", "name": "new", "createdAt": "2026-03-25T14:00:00.000Z", … }   →  200
```

Changing one of those fields is a `400` that names it, rather than being silently dropped:

```json
{ "error": "Cannot change `peerInstanceId` on this route. `peerInstanceId` is set when the token is minted. Sending these fields UNCHANGED is fine — a token you read back round-trips." }
```

They are `createdAt`, `peerInstanceId`, `schemaLibrary`, `oauthClientId` and `approvedByTokenId`: set when the token is minted, and
not editable on any route.

**A field you can edit is no edit while it is unchanged.** `rights`, `mfa`, `rateLimitPerMinute` and `expiresAt` are held to their rules only
when they differ from the stored value. So you can rename a token that holds more than you could grant.

**What the server itself keeps is ignored, not compared:** `id`, `hash`, `prefix`, `rateLimitEffective`, `lastUsed` and `lastUsedIp`.
A token may be used between your read and your edit, so an older `lastUsed` does not stop the edit.

A field name this route has never heard of is still a `400` — a mis-spelled `spaceIds` must not be accepted
and dropped.

Returns `404` if no token has that id, `400` for a name that is empty, holds only spaces or is over 200 characters, and `400` for a body
without a field to edit. The spaces around a name are not kept, here and on `POST /api/tokens`.

---

### Revoke a Token

```http
DELETE /api/tokens/:id
```

**Response** `204`.

| Refusal | Meaning |
| --- | --- |
| `404` | no token with that id |
| `403` | you are not an instance administrator and this token is not yours to manage: it reaches spaces you do not administer, holds `instanceAdmin` or `createSpaces`, is bound to a network peer, or has no rights matrix. The body carries `refusals` naming which — the same shape `PATCH` answers with |
| `409` | it is the last administrator token that counts: no other has `instanceAdmin`, has not expired, is no library access token, is bound to no network peer, is no connector's token and, while no second factor is set up, asks for none (`mfa: "required"`). A token that expires in the future counts while it is live |
| `500` | the token was listed but could not be removed, and **is still valid**. A server-side inconsistency between the token list and the stored config; retrying will not help |

**The scope refusal is answered before the last-admin check**, deliberately: the other order would tell a
caller whether a token it may not touch is the instance's only administrator.

`POST /api/tokens/:id/regenerate` narrows the same way and for the same reason — rotation invalidates the old
secret instantly and hands the replacement only to the caller, so it is as destructive as revocation and
quieter about it.

---
