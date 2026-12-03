# Space Schemas & Validation

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Space Schemas & Validation

> **On a space in a network, every schema write is a vote** (Q-52). `PUT /schema`, the single-type upsert and
> delete below, and the schema library's apply open a `meta_change` round exactly as `PATCH /api/spaces/:id` does
> and answer `202 { "status": "vote_pending", "rounds": [{ "networkId", "networkLabel", "roundId", "round" }] }`; nothing is written until the round passes. Where
> this instance's own yes already carries it (a club organiser, a publisher, a network with no other member) the
> answer is `200 { "space": … }`. A space in no network is written at once, as before. A pub/sub **subscriber's** edit opens no round on that network: it is written to this instance's own definitions at once (`200`, never `202 vote_pending`), under the publisher's layer, which outranks it, and a proposal aimed at that network with `targetNetwork` is refused (`400 network_layer_is_the_publishers`): that layer is the publisher's. The one exception, the [schema from an RDF file](06f-exports.md#rdf-schema-import) (`POST /api/spaces/:id/schema-rdf`, MCP `import_schema_rdf`), opens no round: it refuses a networked space (`409 schema_rdf_networked`), handing back the proposed types.

### Get Single Type Definition

```http
GET /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName
Authorization: Bearer <token>
```

Returns a single type definition from the space's `typeSchemas`. `:knowledgeType` must be one of `entity`, `fact`, `edge`, `chrono`.

**Response** `200`:

```json
{
  "knowledgeType": "entity",
  "typeName": "service",
  "schema": {
    "namingPattern": "^[a-z][a-z0-9-]{1,60}$",
    "propertySchemas": {
      "status": { "type": "string", "enum": ["active", "deprecated"], "required": true }
    }
  }
}
```

Returns `404` when the space or the requested type name does not exist. Returns `400` for an invalid `:knowledgeType`.

---

### Replace Full Schema (Bulk Overwrite)

```http
PUT /api/spaces/:id/schema
Content-Type: application/json
Authorization: Bearer <token with schema:admin on the space>
```

**This is the `schema` area's `admin` rung, and it is the only route that carries it.** One call rewrites the
whole type map, and `typeSchemasMode: "replace"` is how a type is DELETED — so it is the area's irreversible
operation. Editing a single type is `schema` `write`, on the two granular routes below. An instance
administrator and a space administrator both still pass, because both hold `admin` on `schema`.

Full-replace semantics for the entire `meta.typeSchemas` map. Use this when you want to overwrite all type definitions across all knowledge types in a single call (for example, restoring an exported schema). For incremental updates, prefer `PUT /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName` (single type) or `PATCH /api/spaces/:id` (deep-merge). A map that grows the schema past the storage hard limit is refused `507`, one whose stored text would pass 16 MiB `413` (see the single-type write below), and neither writes the backup of the schema it replaces; two terms of an RDF space on one address are refused `422` `rdf_term_clash`; a schema the space's rules cannot be read together with is refused `400` with the parse's message. Nothing is written in any of them.

On a space in no network, the previous `typeSchemas` (when it holds any type) is first backed up to `_schema-backup-<ISO-timestamp>.json` inside the space's file store, so a bad replacement can be recovered or re-imported, and the replacement is then applied at once. Backup write failures are logged but never block the replacement. On a networked space nothing is written until the round passes, so no backup file is made: the round is the review, and a passed round applies as a merge (below).

`$ref` values inside any property schema are validated against the instance's schema library — unknown refs return `422` with the list of missing entries.

**On a space in a network, a replace removes nothing, and the answer says so.** A networked space's schema is
the network's: the edit (every schema write but the [schema from RDF](06f-exports.md#rdf-schema-import), which refuses a networked space) opens a `meta_change` round (`202`, or `200` where this instance's own yes passes it; on a pub/sub network this instance subscribes to it opens none and is written to its own definitions), and
a passed round is applied as a **merge** on every member and here — deleting a type across a network could break a
member's customisation, its reuse of the type, or another network the space is in. So a type the replacement
leaves out is kept, and the answer (`PUT /:id/schema`, `DELETE /:id/meta/typeSchemas/:kt/:type`, `PATCH /:id` with
`typeSchemasMode: "replace"`, the schema library's apply, and MCP `schema_update`) carries
`"appliedAsMerge": true`, `"keptTypes": ["entity:Profile"]` and a `mergeNote` sentence. Members are sent a change
note saying which types were kept, and each can retire a type locally.

**Request body**:

```json
{
  "typeSchemas": {
    "entity": {
      "service": { "namingPattern": "^[a-z][a-z0-9-]{1,60}$" },
      "person":  {}
    },
    "fact": { "decision": {} },
    "edge":   { "depends_on": {} },
    "chrono": { "release": {} }
  }
}
```

**Response** `200` — the updated space document.

**Errors:**

- `400` — body fails `TypeSchemas` validation, answered as `{ "error", "issues": [{ "code", "path" }] }`
  ([Error Format](03-auth-and-limits.md#error-format)). A rule this instance could not apply is refused here too, with
  the rule's name in the issue path ([Rules](#rules)).
- `404` — space not found.
- `422` — a `$ref` names a schema-library entry that does not exist, or one filed under another knowledge type. The same `422` answers a schema save on every door and the dry run (`POST /api/spaces/:id/validate-schema`, MCP `schema_validate`).

---

### Upsert Single Type Definition

```http
PUT /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName
Content-Type: application/json
Authorization: Bearer <token with schema:write on the space>
```

Adds or updates a single type definition in the space's `typeSchemas`. All other type definitions (including those of other knowledge types) are left unchanged. The request body is a `TypeSchema` object.

**Request body**:

```json
{
  "namingPattern": "^[a-z][a-z0-9-]{1,60}$",
  "propertySchemas": {
    "status": { "type": "string", "enum": ["active", "deprecated"], "required": true }
  }
}
```

An empty object `{}` is valid and registers the type name as allowed (no extra constraints).

**A type whose `rules` differ from the stored ones needs `schema` `admin`, not `write`.** A rule can start refusing
writes exactly as `validationMode` can, so it is priced at the same rung on every route that carries one. Sending the
type back with the rules it already has is not an edit of them, so a `schema` writer may still change the rest of a
type that carries rules. The refusal is the `403` `PATCH /api/spaces/:id` answers
(`Not allowed to change meta.typeSchemas.<kind>.<type>.rules (admin on schema)`), and a read-only token is refused
before it.

**Response** `200`:

```json
{
  "knowledgeType": "entity",
  "typeName": "service",
  "schema": { "..." : "..." }
}
```

**Constraints:**

- `:knowledgeType` must be one of `entity`, `fact`, `edge`, `chrono`.
- The body is validated by the same `TypeSchema` rules as the full `PATCH /api/spaces/:id` endpoint (property schema `mergeFn`/`type` compatibility, field max lengths, rules, etc.), and refused as `{ "error", "issues" }`.
- **A write to a space in a network is merged and priced against the space's own definitions**, never against the effective schema a network layer is laid under, so saving one type never turns a network's definition of it into yours.
- No count of types is refused: a space holds as many as its storage allows. A write that grows the schema while the storage hard limit is reached is refused `507` `storage_exceeded` with the quota's sentence (area, what is used, what is allowed: MiB at a small limit, GiB at a large one, the used figure always visibly over the limit), and a schema whose stored text would pass 10 MiB, the most a peer takes a schema snapshot of, is refused `413` `schema_too_large` naming both sizes in bytes; a write that does not grow the schema is never refused, so a space already over the bound still takes a settings change or a shrink. Nothing is written in either refusal, and the same holds on every schema write door, space create and the RDF schema import's dry run included. A type that would give two terms of an RDF space one address is refused `422` `rdf_term_clash`, and one the merged schema cannot be read with is refused `400`.
- The meta version counter is incremented and the previous version is pushed to history (same as full PATCH).

---

### Delete Single Type Definition

```http
DELETE /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName
Authorization: Bearer <token with schema:write on the space>
```

Removes a single type definition from the space's `typeSchemas`. All other types are left unchanged.

**Response** `204` (no body) on success.

Returns `404` when the space or type name does not exist. Returns `400` for an invalid `:knowledgeType`.

---

### Network Schema Layers

```http
GET /api/spaces/:id/schema-layers
PUT /api/spaces/:id/network-precedence
```

A space in networks that send schema (pub/sub and braintree) keeps each network's schema as its own **layer**
beside this instance's own definitions, and enforces own ⊕ layers in **precedence**: the network first in the list
wins where two define the same type, property or field differently (F-39.2). The GET answers:

```json
{
  "spaceId": "research",
  "own": { "typeSchemas": { } },
  "layers": [{ "networkId": "…", "networkLabel": "Publisher A", "meta": { }, "unknownFields": ["…"], "refusedRounds": [{ "roundId": "…", "reason": "…" }] }],
  "precedence": ["…", "…"],
  "clashes": [{ "kind": "entity", "type": "person", "property": "tier",
                "values": [{ "networkId": "…", "value": { "type": "number" } }, { "networkId": "…", "value": { "type": "string" } }] }],
  "fields": [{ "kind": "entity", "type": "person", "property": "tier",
               "own": { "type": "string" }, "effective": { "type": "number" }, "winner": "…", "hidden": true }]
}
```

In each clash the network listed first is the one that applies. A clash never stops either network's records.

**`own` is this instance's own definitions, and the space runs on something else when a layer outranks them.**
`GET /api/spaces`, `GET /api/spaces/:id/meta` and `space_meta` answer the effective schema (own definitions with every layer laid under them in
precedence); `own` here is what this instance itself defined. **`fields` is the answer to "did my edit take
effect?"** It lists every place a layer supplies — a top-level field such as `purpose`, one of a type's own fields,
or one property of a type — with `own` (absent when this instance holds nothing there), `effective` (what the space
runs on), `winner` (the network whose layer supplies it) and `hidden: true` when `own` is set and differs from
`effective`: an edit that was stored and that a network's layer outranks. It is read fresh from the own definitions
and the layers on every call and recorded nowhere, so reordering the networks, a layer arriving, a rename or leaving a
network changes it with no vote. A place no layer supplies is the own definitions' and is not listed.

**`unknownFields` and `refusedRounds` say what this instance could not read.** A layer is read tolerantly: the meta keys
and type fields this release knows are kept, and the names of the ones it has never heard of (a newer peer's) are
listed per layer, bounded in count and in the length of a name, instead of the layer being refused. A value that
is wrong for a key this release does know still refuses the whole layer. `refusedRounds` lists the passed or open
`meta_change` rounds this instance could not read: it cast no yes on them and applied none of them, and `reason`
says which type failed and why.

The PUT sets the order, highest first — `{ "networks": ["…", "…"] }` — rebuilds the space's schema and answers as
the GET does. Networks left out keep the order they were joined in, after the ones named; an id that is not a
network carrying the space is `400`, naming it. Rights: `schema: read` to see, `schema: admin` to reorder. MCP:
`space_schema_layers` and `space_set_network_precedence`, same parameters and answers. Audited as
`space.precedence.update`.

#### Settling a clash: propose a definition to one network

```http
PATCH /api/spaces/:id
```

```json
{ "targetNetwork": "…", "meta": { "typeSchemas": { "entity": { "person": { "propertySchemas": { "tier": { "type": "number" } } } } } } }
```

`targetNetwork` proposes `meta` to ONE network carrying the space as **that network's** definition, instead of
editing this instance's own (F-39.5). It merges over the network's layer — a named type is replaced whole, so send
the network's full definition of the type with your change in it — opens a `meta_change` round on that network
alone, and once passed lands in its layer on every member, the proposer included. Your own definitions are not
touched. The answer is the ordinary one: `202 vote_pending` naming the round, or `200` where this instance's own
yes carries it (a club organiser, a publisher).

Refused with `400`: a network that does not carry the space, a body without `meta`, and a body with anything but
`meta`, `typeSchemasMode` and `convertRecords` — a label, a quota or a TTL is this instance's, not the network's to vote on. Rights:
`networks: write` for `targetNetwork`, beside what each `meta` field needs. MCP: `targetNetwork` on
`schema_update`, same parameter and refusals.

#### Saying what happens to the records already stored: `convertRecords`

```http
PATCH /api/spaces/:id
```

```json
{ "meta": { "typeSchemas": { "entity": { "person": { "propertySchemas": { "name": { "type": "string" } } } } } },
  "convertRecords": { "steps": [{ "op": "renameProperty", "kind": "entity", "type": "person", "from": "fullName", "to": "name" }] } }
```

`convertRecords` is the choice made with a schema change, never part of the schema: `{}` stamps the records that already conform and
rewrites nothing, and `steps` rename a property, map the values of an enum, rename a type or split a type by a condition. It goes with a
`meta` (`400` `convert_needs_meta` without one) and pays the Convert act's price, because it starts the same rewrite of every record of a
type ([the price](06e-converting-records.md#the-convert-act-and-the-status-of-a-run): `403` `space_admin_required`, `429`
`schema_convert_rate_limited`). A step the
schema cannot honour refuses the whole save with `400` `bad_conversion_step` and the index of the step as `step`; nothing is written. MCP:
`convertRecords` on `schema_update`, same parameter, refusals and rights. **The steps, a worked example of each, what a run does to a
record, the Convert act, the list of records that could not be converted and the network case are on
[Converting Records](06e-converting-records.md).**

#### What a schema write answers on a space in more than one network

A write that reaches **more than one** network opens a round in each, and the answer carries
`"layers": [{ "networkId", "networkLabel", "outcome": "applied" | "vote_pending" }]` beside its own outcome, on `PATCH`,
the two `PUT` routes, `DELETE` of a type, `schema_update` and `update_space` alike: for each network, whether its round
passed on this instance's own vote or is still open. A space in one network, or none, is answered as before. **What
happens after that is not in the answer** — a round that fails, or a layer that outranks the edit once it lands — and
is read on `GET /api/spaces/:id/schema-layers` (`fields`, `refusedRounds`).

**A round carries only what the write changed.** The types and fields the write touched are proposed, diffed against
the meta it read, never the whole effective schema: one network's types do not leak into another network's layer or
into this instance's own definitions. A member applies a round **whole or not at all**: one that cannot read a part of
it applies none of it and casts no yes on it (`refusedRounds`). The overwrite warning on a concluded round compares a
field against the value it held when the round was proposed, so a first conclusion no longer warns of an overwrite
nobody made.

**A write that sets a key an earlier release refuses answers success plus a `warnings` row.** Members on the release
before this one refuse a layer carrying `stampSkew` or `rules` whole, once per cycle, and a writer on this release is
not told by the sync. So the write itself says it:

```json
{ "code": "members_may_refuse_new_keys", "keys": ["rules"], "since": "5.7.0", "memberCount": 2,
  "members": ["Publisher A"], "message": "…" }
```

`members` names the members whose recorded version is older than `since` or unknown, and only for a caller who holds
`networks: read` on the networks that carry the space; any other caller gets `keys`, `memberCount` and no names. The
write is applied regardless. Upgrade every instance of the network ([Upgrading](02b-upgrading.md)).

**A rebase proposal says it too.** `rdf.rebase: true` on a space in a network opens a `space_rebase` round ([the rebase vote](08-networks-api.md#the-rebase-vote-space_rebase)) that only release 6.6.0 and later read; an older member neither votes on it nor applies it. The `202 vote_pending` answer (REST) and the structured content (MCP) then carry a row of the same shape with the code `members_may_not_read_round`, `keys: ["space_rebase"]` and `since: "6.6.0"`, `members` shown on the same terms. The round is open regardless.

### Schema versions

```http
GET /api/spaces/:id/schema-versions[?fp=<fingerprint>[&against=current|<fingerprint>]]
GET /api/spaces/:id/schema-versions?kind=<kind>[&type=<type>[&fps=<fingerprint>,<fingerprint>...]]
Authorization: Bearer <token with schema:read on the space>
```

A record written while it conformed carries the fingerprint of the schema it conformed to (`schemaFingerprint`, [Get Space Meta](06-spaces-api.md#get-space-meta)); a **schema version** is that fingerprint and the schema it names. This one route lists a space's versions, reads one, or compares two, by its query, and places a type's records against them; MCP `space_schema_versions` takes the same parameters (`space`, `fp`, `against`, `kind`, `type`, `fps`, `skip`, `maxChars`, `maxBytes`, `maxTokens`; `fps` as an array of strings there, one comma-separated value here) and answers the same bodies and refusals.

| Query | Answer |
|---|---|
| no `fp` | the list, one page: `{ "versions": [{ "fp", "current", "held", "origin"?, "since"?, "counts" }], "count", "total", "limit", "skip", "truncated", "nextSkip"?, …the budget figures }` |
| `fp` | that version: `{ "fp", "current", "held": true, "schema": { "typeSchemas", "rules" }, "unread"? }` |
| `fp` and `against` | what changed from `fp` to `against` (`current`, or another fingerprint): `{ "from", "to", "types", "spaceRules", "allowlists", "unread", "renames" }` |
| `kind` | the kind's types, one page: `{ "kind", "current", "recordFacts"?, "types": [{ "type", "declared", "networks"?, "older"? }], "count", "total", "limit", "skip", "truncated", "nextSkip"? }` |
| `kind` and `type` | the type's history, one page: `{ "kind", "type", "current", "declared", "recordFacts"?, "cut"?, "definitions": [{ "rep", "current", "since"?, "until"?, "origin": { "edited", "networks", "fetched" } }], "count", "total", "limit", "skip", "truncated", "nextSkip"? }` |
| `fps`, `kind` and `type` | where each version stands for the type: `{ "kind", "type", "current", "standings": [{ "fp", "standing", "definition"?: { "rep", "since"?, "until"? } }] }` |
| `fp`, `against`, `kind` and `type` | the comparison narrowed to the type: `{ "from", "to", "kind", "type", "types", "spaceRules", "allowlists", "unread", "renames" }`, with only the type's entry, the space rules that reach the kind, the kind's allowlist, and the renames of the type, to it and of its properties |

**The list** names the current version first, then the versions this instance keeps, newest first, then each network layer the space runs on that no kept row holds, then every fingerprint the records carry that this instance holds no schema for (`held: false`). `origin` says how a kept version came here (`own`, a network's `layer`, or `fetched` from a member) and `since` when it was kept; a current version that is exactly a network's layer is that `layer`, as the sync door keeps and serves it. `counts` are the records of each stamped collection carrying the version (`entities`, `edges`, `facts`, `chrono`), read from the schema version index of each collection, no record. The order is the listing order, not a version history. `skip` and the size ceilings page it, as every held list pages: whole versions only, `count` on this page of `total`, the `limit` and `skip` that applied, and `truncated`; a page the budget cut answers `truncated: true`, `nextSkip` (the `skip` of the next page) and the budget figures (`returned`, `budgetChars`, `budgetBytes`, `charsReturned`, `bytesReturned`, and `budgetBoundBy`, the ceiling to raise). The list takes no row `limit`: only the budget cuts it. A version and a comparison are one unit each, answered whole.

**A carried version can be not held.** The versions are kept while a record here carries them, but a record can arrive stamped with a version this instance never received: the fetch from the member that sent it gave up, the member would not share it (`not_shared`), or an import skipped it ([Sync Protocol](../sync-protocol.md#a-snapshot-is-fetched-from-the-member-that-sent-the-record)). Such a version is listed with `held: false`, and reading or comparing it answers `404 unknown_fingerprint`.

**A comparison** lists every type with a change (`types: [{ "kind", "type", "changes": [{ "place", "from"?, "to"?, "class" }] }]`), every space rule with one (`spaceRules`, with the kinds it governs on either side, since a space rule's change reaches every type of those kinds) and every kind whose "declares any type" state differs (`allowlists`). Each change has one `class`: `structural` (it can change whether a record conforms), `wording`, `write` (what a write does with a value) or `lifecycle`. The class of each schema key is set in the server's code, and **a key the server does not know is `structural`**, so an unfamiliar change is shown, never hidden. A place either version's text holds that this release cannot read is listed in `unread`, and the pair is never answered as the same. `renames` names every rename between the two versions, however many lie between ([Renames kept in the schema](06e-converting-records.md#renames-kept-in-the-schema)).

**A kind's types** (`kind`: `entity`, `fact`, `edge` or `chrono`) are every type the current schema declares for the kind, sorted by name: `declared` is `own` (the space's own definitions declare it) or `layer` (only a network layer does; `networks` names those layers), and `none` for a name the kind's records carry that no current schema declares (a renamed or removed type; listed only when a record carrying a version has it, and only a name a schema could declare). `older` is on each `own` row: whether some record of the type is not on its current definition. **`older` is true exactly when** `POST /api/filter` with `{ "<type field>": T, "schemaVersion": "older", "schemaChanged": "any" }` finds a record (the type field is `label` for an edge, `type` otherwise): records of a version this instance does not hold or cannot classify count, as the filter counts them. It is read by index seeks, never by walking the records, and it carries no number. No answer of these forms counts records.

**A type's history** (`kind` and `type`) lists its definitions: each groups the versions its records carry (and the current version, when the type is declared) that define the type alike, any change counted. `rep` names one version of the definition (the current version for the `current` one), so `fp=<rep>&against=current&kind=…&type=…` shows what changed. `since` and `until` are keeping times, when this instance first kept a version of it, in keeping order; a version this instance fetched from a member was kept when it was fetched, so a definition only fetched has no span. `origin` says where the definition began, as it is held now, not where it was first seen: its oldest version a record carries is walked back over own versions that did not change the type (a record can carry a later version than the one that changed it), to the version that did. `fetched` from a member; `edited` when the space's own definitions changed the type there (`null` when an own definitions text it needs is no longer kept, so the answer never guesses "edited here"); `networks`, the network layers whose change of the type it took. Past 64 definitions, or 4,096 comparisons, the earlier ones are not listed and the answer says `cut: true`; their records are still matched by `older`. A type no current schema declares (`declared: none`) has no current definition.

**Where versions stand** (`fps`, at most 100 fingerprints, with `kind` and `type`): `standing` is `current` (the version defines the type as the current one does), `older`, `notHeld` (this instance holds no text of it, or this caller may not have it) or `unclassified` (a place of its text this release cannot read, or a record of it whose type is not a string). `definition` is the definition that holds it, for `current` and `older`. A client must read a `standing`, `declared` or `code` it does not know as "cannot tell".

**A record whose type field holds an array** is matched by no type: its version counts as unclassified, in `older` and in a type's history alike.

**Who sees what.** A token bound to a peer sees only the versions the sync door would serve it: one built from a network it is not in is left out of the list, and reading or comparing it answers `404 unknown_fingerprint`; in a type's forms such a version stands `notHeld`, network ids are cut to the networks it shares, and a current version it may not read answers the three type forms `404 unknown_fingerprint`. A local token sees every version. A personal view is answered as an unknown space, as on `GET /meta`. **The record facts** (`older` and the `none` rows, which are read from the records) are answered only to a caller holding `knowledge: read` on the space, or an administrator; any other `schema: read` caller gets the rest, and the answer says `recordFacts: "withheld"`. Definitions, spans, origins, standings and comparisons are schema data and need `schema: read` alone; without `knowledge: read` a type's definitions are read from the version texts alone (the versions that declare the type), never from the stamps its records carry, so a name no version declared answers the same whether or not a record carries it, and a version stands by its text (`current` or `older`): the standing `unclassified`, which says its records name no type, is answered only with `knowledge: read`.

**Refusals**, the same on both doors, each with its `code`: `400` `bad_fingerprint` (`fp`, `against` or a member of `fps` is not 64 lowercase hex), `404` `unknown_fingerprint` (not held, or not this caller's to read: the sync door's spelling), `400` `against_needs_fp` (`against` without `fp`), `400` `bad_kind` (`kind` is not one of the four), `400` `type_needs_kind` (`type` or `fps` with `type` but no `kind`), `400` `kind_needs_type` (`fps` and `kind` without `type`; `kind` with `fp` but no `against` or `type`), `400` `fps_needs_type` (`fps` alone), `400` `too_many_fps` (more than 100), a `400` with its message and no code for a `type` that is not a name of 1 to 200 characters, for `fps` together with `fp` (two forms) and for a malformed `skip` or ceiling, and two `503`s, each `retryable: true`: `schema_index_building` while a collection's schema version index is still being built (retry after the housekeeping cycle), and `schema_versions_busy` when placing the records against the versions took longer than a request may (the versions already compared are kept, so trying again has less left to do).

### Validate Schema (Dry Run)

```http
POST /api/spaces/:id/validate-schema
Content-Type: application/json
Authorization: Bearer <token with schema:read on the space>
```

Scans existing data against the current (or proposed) schema definition without writing anything. Pass a `meta` body to test a schema change before applying it, or omit to validate against the current schema.

**It needs `schema` `read`, the same rung `GET /:id/meta` needs** — it is a dry run, so there is nothing to
authorise beyond seeing the space's shape. Until 4.4 it demanded a space administrator (`admin` on all four
areas) despite advertising `read`, which meant a token granted exactly what the rights panel asked for was
refused with `Admin token required`. The same correction reached the four routes above it in 4.4: each is now
guarded at the rung it advertises rather than at "administers the whole space".

**Request body** (optional) — the same parameters on MCP `schema_validate`:

| Parameter | Meaning |
|---|---|
| `meta` | The schema to check, in the shape `GET /:id/meta` returns it. Parsed exactly as a schema save parses it, so a rule or type the save would refuse is refused here in the same words (`400`; a `$ref` to a missing or wrong-kind library entry `422`, as on the save). Omit it to check the space's stored schema |
| `sample` | `{ "kind": "entity" \| "edge" \| "fact" \| "chrono", "record": { … } }` — check **one record you supply** instead of the stored ones, in the STORED shape (`name` for an entity, `fact` for a fact, `title` for a chrono entry, `label` for an edge, with `type`, `description`, `tags`, `properties`; a field left out is empty). Nothing stored is read, it costs one evaluation, and it is not rate limited — **and, in either mode, a check runs only rules you could save**: a call with a `meta` whose rules (`rules`, or any type's `rules`) differ from the stored ones needs `admin` on `schema`, the right to save them, and is otherwise refused `403` (see *What it costs*) |
| `against` | What each stored record is judged by: `current` (default), the space's schema as it stands, or `stamp`, the [schema version](#schema-versions) the record carries in its `schemaFingerprint`, so a record is held to the schema it was written under. `stamp` checks stored records only: with `meta` or `sample` it is `400` `against_needs_stored`. The answer always echoes `against`, so a caller can tell a server that does not know the key (it echoes none) |
| `limit` | Violating records per page, 1 to 500 (default 500) |
| `after` | The `nextAfter` of the previous page. Opaque; one this check did not give is a `400` |
| `maxChars`, `maxBytes`, `maxTokens` | The size ceilings every budgeted read takes, on a stored-data check: the page is cut to **whole violating records** that fit, and `nextAfter` continues it; the first violating record is returned whole even when it alone is over the ceiling, with `truncated: true`, or it could never be read. **Default `maxChars`: 50 000 on REST, 25 000 on MCP** — the one default the two doors deliberately differ on — and the answer discloses the number it used (`budgetChars`, `budgetBytes`). A value that is not a positive integer is a `400` |

A key the check does not take is dropped, never followed: a `projection` or `fields` in the body changes nothing about
what is read. **A body that fails validation is refused `400` with the whole refusal, `{ "error", "issues" }`** — the
one body every parse door answers ([Error Format](03-auth-and-limits.md#error-format)) — and MCP `schema_validate` answers
the same sentence with the same `issues` as the result's `structuredContent`.

```json
{
  "meta": {
    "validationMode": "strict",
    "typeSchemas": {
      "entity": { "service": {}, "person": {} }
    }
  }
}
```

A one-record check, trying a rule before saving it:

```json
{
  "meta": { "typeSchemas": { "entity": { "person": {
    "propertySchemas": { "age": { "type": "number" } },
    "rules": { "adult": { "rule": "self.properties.age >= 18", "message": "A person must be an adult" } }
  } } } },
  "sample": { "kind": "entity", "record": { "name": "Ada", "type": "person", "properties": { "age": 12 } } }
}
```

answers one record with `{ "field": "rules.adult", "reason": "A person must be an adult (rule 3f9a1c02)", "code": "rule", "params": { "rule": "adult", "message": "A person must be an adult", "hash": "3f9a1c02" } }`.

**Response** `200`:

```json
{
  "spaceId": "eng-kb",
  "meta": { "validationMode": "strict", "typeSchemas": { "entity": { "service": {}, "person": {} } }, "..." : "..." },
  "against": "current",
  "checked": { "entities": { "checked": 200, "total": 14200 }, "edges": { "checked": 0, "total": 830 }, "...": "..." },
  "complete": false,
  "truncated": false,
  "budgetChars": 50000,
  "budgetBytes": null,
  "charsReturned": 184,
  "bytesReturned": 184,
  "violations": [
    {
      "collection": "entities",
      "_id": "550e8400-e29b-41d4-a716-446655440000",
      "violations": [
        { "field": "type", "value": "concept", "reason": "not in entityTypes allowlist: service, person",
          "code": "type_not_allowed", "params": { "allowlist": "entityTypes", "allowedValues": ["service", "person"] } }
      ]
    }
  ],
  "staleGuards": [ { "_id": "7c9e6679-7425-40de-944b-e07fc1f90ae7", "label": "reports_to" } ],
  "nextAfter": "WyJlbmcta2IiLCJlbnRpdGllcyIsIjU1MGU4NDAwLi4uIl0",
  "progress": { "checked": 200, "total": 15030 }
}
```

`meta` is the schema the check ran with, on REST in a stored-data check against `current` only: against the stamp no one schema judged the page, and MCP `schema_validate` never echoes it. **Against the stamp, a record no version can judge is counted, never listed or judged by the current schema in its place**: `skipped: { "unversioned": n, "notHeld": { "<fingerprint>": n }, "unread": { "<fingerprint>": n } }`, present only in that mode, counts the records of THIS call with no stamp (`unversioned`), those whose version this instance does not hold (`notHeld`, per fingerprint; see [Schema versions](#schema-versions) for why a carried version can be not held), and those whose kind and type sit under a place of their version's text this release cannot read, such as a type a later release wrote (`unread`, per fingerprint): such a record is not judged by the rest of the text, as the filter and a comparison answer that version unclassified. A version's text holds its types and rules only: `validationMode`, `strictLinkage` and the other settings are the space's current ones in both modes, and an edge's `functional` count spans the edges of its own version on the page: check against `current` for a count across versions.

**It says how much it checked, and pages by cursor** (`Q-129`). One call reads at most 10,000 records, walking each
member space's four collections in turn by `_id`, **and stops reading at the record that fills the page**: `limit`
violating records (or `limit` stale guards, or the byte budget — below), the 10,000-record bound, or the end. It does not
read on to count violations it will not show, and the next call continues right after the last record this one read, so no
record is read twice. `checked` reports, per collection, how many records this call read against how many the collection
holds; `progress` (stored data only) is `{ "checked", "total" }`: **`checked` is the number of records THIS call read — add
it up over your pages, and it reaches `total` when the walk ends** — and `total` is the space's record count when the check
started, taken from the collections' metadata, so a space that grows while you page can read above 100%.
`complete` is `true` only when the walk reached its end, and then `nextAfter` is absent. **While records are left the answer
carries `nextAfter`: send it back as `after` for the next page.** A page that filled its `limit` exactly on the last
violating record still carries `nextAfter`, and the next page is empty and `complete`. A clean answer with `complete: false` is a
clean answer for the records read so far — not for the space. This is the server's one `after` / `nextAfter` keyset
spelling; the `skip`, `count`, `total`, `nextSkip` and `totalViolations` fields this answer carried before 5.7.0 are gone,
and `limit` and `after` are taken in the body only.

**It is held to a byte budget**, as every read is (`maxChars`, `maxBytes`, `maxTokens` above): rows are cut to whole
violating records, the answer discloses `budgetChars`, `budgetBytes`, `charsReturned`, `bytesReturned`, and `truncated` is
`true` when the budget — not `limit` — ended the page (`budgetBoundBy` names the parameter to raise). The page always holds
its first violating record, however large. The cut continues by `nextAfter`, and `progress.checked` stops at the record before
the one that did not fit.

**What it shows whom.** The stored value of the property that broke the schema is shown only to a caller who may read
the space's knowledge (`knowledge` `read`, or an instance administrator): any other caller gets each row with its
`field` and `reason` and **no `value`**. A rule's row never carries a value for anybody — its reason is the rule's
message. The records are read through a fixed projection, never one a caller names, and no vector is read. A
`sample` check shows the values of the record you sent, whoever you are: they are yours.

**What it costs.** A stored-data check is counted with the other heavy calls — five runs a minute per token, shared
between this route and `schema_validate` (`429` beyond it) — and runs once per space at a time (`409` while another
is running). It yields to the event loop between pages, so it cannot stall the server. A `sample` check is neither
counted nor serialised — and **both modes run only rules you could save**. A rule is evaluated on the event loop, and the
heaviest rule set a save accepts takes about half a second on one record; a sample is off the rail and the stored-data walk runs the
rules over up to ten thousand records, so at `schema` `read` either would let a read-only token block the server for most of every
minute. So a call (a `sample` or the stored-data check) whose proposed `meta` changes a rule — a new or changed `meta.rules`
entry, a new or changed rule on any type, or one left out — is `403` unless the caller holds what saving that rule takes (`admin`
on `schema`, as `PATCH /api/spaces/:id` asks of `meta.rules` and of a type's `rules`). The refusal comes before the rail is charged, so it costs no slot. The answer is one sentence naming each rule
field and what it needs, the same on REST (`{ "error" }`) and on MCP (the tool's refusal, `Error: …`), for example
`… could not: meta.rules (admin on schema), meta.typeSchemas.entity.person.rules (admin on schema). Check with the stored rules, or ask for the right to change them.`
What stays open to a `schema` `read` token, in both modes, is **the stored rules** (omit `meta`) and **a proposed `meta` whose rules equal the stored
ones** — rules are compared as content, in any key order, and the effective meta and this instance's own definitions both count as
stored — whatever else in it differs, because the Schema tab always sends the whole staged meta. A `meta` the save would refuse is
still `400` first, in the save's words.
Rights: `schema` `read` on both doors, and `admin` on `schema` for a check of rules you changed; audited as `space.schema.validate` when the instance logs reads.

**`staleGuards` lists the stored edges that hold a write guard for a subject they are not under**, as
`[{ _id, label }]` (`[]` when there are none). The write guard is the instance's own lock on a functional label's
subject: it is never returned by a read, sent to a peer or exported, and it is not part of the schema. An edge holding
one for another subject does not break any rule, so it is **never a violation** — it is not in `violations`, which means
what it always did. The list is that of the edges **among the records this call read**, at most `limit`, held to the byte
budget with the violations; a page that holds `limit` guards ends there, so a guard is named once across the pages. The
first write that meets such a guard clears it and goes on to land, so the list is how to see them before a write does.

---

### Validate a schema offline (`@ythril-network/schema`)

An app that writes a schema — a space template, a generator, a flow — can run the validator the server runs, without an
instance. The vocabulary and the validator are the package `@ythril-network/schema` (`schema/` in this repository); the server
imports it, so its answer is the answer an instance gives, refusal text included.

```ts
import { validateSpaceMeta } from '@ythril-network/schema';

const result = validateSpaceMeta(meta, { library: entriesMyRefsName });
if (!result.ok) throw new Error(`${result.message}\n${result.failed.join('\n')}`);
```

- **`meta`** is a space's `meta`, not the space: leave out `id`, `label` and the other space fields. The server-owned fields a
  `GET` returns (`version`, `updatedAt`, ...) are dropped, as `PATCH` drops them.
- **`library`** is the schema-library entries the meta's `$ref`s name (`{ name, knowledgeType, schema }`). The package never
  reads an instance: without them a `$ref` is answered as an entry that does not exist, the `422` text above. A `$ref` to a
  missing entry or to an entry of another kind is a `422` on every door that stores a schema, and on the dry run
  (`POST /api/spaces/:id/validate-schema`, MCP `schema_validate`) too: `{ error }` with the sentence `message` holds here.
- **What it checks** is what a write checks before it stores a meta: the bodies (`.strict()`, so an unknown key is refused),
  the patterns (ReDoS), the CEL rules (parse, what they read, cost) and the library references. It does not scan stored records:
  that is the dry run above, which needs the space's data.
- **`tolerant: true`** reads the meta as a peer's: a key this release does not know is listed in the answer's `unknown`
  instead of refused (a known key that is wrong still refuses). Leave it off for a schema the app writes.
- **Paths**: `message` names the meta's own paths (`typeSchemas.entity.person...`); a `PATCH /api/spaces/:id`
  refusal names the same fault under `meta.` (`meta.typeSchemas.entity.person...`), because that body carries the meta there.

`parseTypeSchema(kind, name, definition)` answers the single-type upsert's refusal (`{ error, issues }`), and the types
(`SpaceMeta`, `TypeSchema`, `PropertySchema`, ...), the tuples (the knowledge types, the merge functions, ...) and the
limits (the purpose cap, the rules per type, ...) are exported for an app to type what it writes. The package is
versioned with the release it was cut from; its README lists every export. It is licensed **Apache-2.0** (its own
`schema/LICENSE` and `schema/NOTICE`), unlike the rest of the repository, so an app of any licence can depend on it.

### Generate TypeScript types for a space's properties

`typesOfSpaceMeta(meta, { library })` from `@ythril-network/schema` writes a space's type schemas as a TypeScript source, for an app
that reads and writes the space's records with types.

```ts
import { typesOfSpaceMeta } from '@ythril-network/schema';

const { source, untranslated } = typesOfSpaceMeta(metaAnswer, { library: entriesMyRefsName });
```

- **What it writes**: per type `<Kind><Name>Properties`, the properties a create carries (a required property without a
  default is required, no undeclared key), and `<Kind><Name>StoredProperties`, what a stored record may hold (every member
  `unknown`, any other key allowed, among them keys the instance writes). `SpaceTypes[kind][typeName]` gives both as
  `{ properties, stored }`. A patch is `Partial<...>` of the create type. An entity's untyped property is
  `string | number | boolean`; a fact's, an edge's or a chrono entry's is `unknown`.
- **Required members hold under `strict` only.** The types state the `strict` contract; under `warn` or `off` the server
  accepts writes the types refuse, and a stored record may lack a required key.
- **A snapshot**: regenerate the source after a schema change or a `validationMode` change.
- **Which package**: convert with the package of the server the meta was read from, or a newer one. A field a newer server added is stripped and reported, not translated.
- **What it takes**: the `GET /api/spaces/:id/meta` answer or the MCP `space_meta` answer as it is (`spaceId`, `stats` and
  the server-owned fields are ignored; a library type is read from the definition beside its `$ref`), or a meta the app
  holds. `library` resolves a bare `$ref` and confirms an expanded one's kind.
- **What it reports**: it never refuses as a whole. A type the parse refuses is skipped, and everything the source does not
  carry (CEL rules, naming patterns, retention, endpoints, unresolved or wrong-kind `$ref`s, renamed identifiers, an enum
  longer than the package's bound, written as its base type) is an `untranslated` entry `{ reason, kind?, type?, field?, detail? }`. The reasons are a fixed list the package exports; its README names it and the bound.
- **Reading it back**: `spaceMetaFromTypeScript(source)` from `@ythril-network/schema/from-typescript` reads a space's type schemas back out of the source `typesOfSpaceMeta` writes: `{ ok: true, meta, notRead }`, or a refusal of up to ten named reasons for any member it cannot say exactly. It compiles with the app's own `typescript` (an optional peer, `>=5.4` with no ceiling, so an app on a newer one still installs the package; without a usable one it rejects naming `npm install typescript@6` and the `typescript` option) and reads nothing but the source and the compiler's lib. `notRead` names, by path, what the source cannot carry (a date's kind, a pattern, a bound, a default, a description): a write replaces each type whole, so merge the result over the stored meta first. The package's README has the export table and every reason ([Read a space meta from TypeScript](https://github.com/ythril-network/Ythril/blob/main/schema/README.md#read-a-space-meta-from-typescript)).

### Schema Validation

Each space can define a schema in its `meta` block that governs what data is accepted. The `validationMode` controls enforcement:

| Mode | Behaviour |
|------|-----------|
| `off` | A property's value and an undeclared key are not judged, and no [rule](#rules) is evaluated; those writes are accepted. One class is refused in **every** mode, this one included: a companion key of a marked property that breaks the naming rule ([languages and quantities](06g-languages-and-quantities.md)). This is what an **absent** `validationMode` resolves to. |
| `warn` | Violations are returned as `warnings` in the response but writes proceed. A key the type does not declare and a rule a record breaks are violations like any other. |
| `strict` | Violations the write introduces refuse it with the body below — `400` on a REST create, `422` on a REST update. |

> **A space you create is `strict`, not `off`.** New spaces are seeded with `validationMode: "strict"`
> and `strictLinkage: true`. Only a space whose meta never had the field — one created before those
> defaults, or through a path that does not seed meta — falls back to `off`. With no `typeSchemas`
> defined yet, `strict` still accepts every type and label, so it never blocks a brand-new empty space;
> it starts mattering the moment you define a schema.

**Every write validates the record as it will be.** A `PATCH` (and the matching `update_*` MCP tool)
validates the **merged** result — the stored record with your patch applied — not the patch on its own.
Validating the fragment would fail every partial update that does not restate every required property, so
the answer would be meaningless. In `strict` mode a violating update is refused with `422` (the same body on a create is a `400`):

```json
{
  "error": "schema_violation",
  "message": "The change violates this space's schema: status.",
  "introduced": [ { "field": "properties.status", "value": "nonsense", "reason": "must be one of: open, closed", "code": "enum", "params": { "allowedValues": ["open", "closed"] } } ],
  "preExisting": [],
  "violations": [ { "field": "properties.status", "value": "nonsense", "reason": "must be one of: open, closed", "code": "enum", "params": { "allowedValues": ["open", "closed"] } } ]
}
```

Every row carries `code` and `params` beside its `reason`, on every door: the codes are in [Schema violation codes](04f-write-semantics.md#schema-violation-codes).

**This is the one refusal body, on every door.** The REST create and update routes, the MCP write tools (as
`structuredContent`, with `isError`), the `POST /api/<tool>` twin and a refused [merge](04b-graph-api.md#merge-two-entities)
answer it, and a refused bulk item carries it as `violation` beside its published `reason` string
([Bulk Write](04d-brain-ops-api.md#bulk-write)). `violations` is the union of the two lists. **Every list is cut to 20
rows after the classification** — never before it, so a new key sorted behind twenty stored ones cannot be the row that
is left out — and `truncated` is **how many rows were left out** of `introduced` and `preExisting` together; it is
absent when none were. (It was `true` before 5.7.0.) A row quotes what the caller sent through one bounded renderer: a
property name is cut at 256 characters and a string `value` is bounded and escaped, so a megabyte key is a sentence,
not a megabyte. A number, a boolean, `null` or a list in `value` is returned as it was sent.

**An inline `edges` entry is judged by the same rules and refused in the same shape**, with the record's own status for
that verb, `field` naming the entry (`edges[0].to`), and nothing stored — the record included. A record that does not
exist is `404` before it, and it comes before an `If-Match` `412`. A write that fails after the record was stored is not
a refusal and says so: [A refused connection writes nothing](04-brain-api.md#a-refused-connection-writes-nothing).

`introduced` and `preExisting` are the same violations, split by **whose fault they are**:

| Field | Meaning |
|-------|---------|
| `introduced` | Not present before this write, **or** present before and about something this write changed. Your change caused it. |
| `preExisting` | Present before, still present, and about something the write left alone. Your change neither caused nor fixed it. |

**A stored break does not shelter a new one.** A record whose `status` is already wrong, written again with a
*different* wrong `status`, has introduced a violation; sent back unchanged (a round-tripping editor) or left alone, it
has not. For a [rule](#rules) the paths asked about are the ones the rule reads — the fields it names, the properties
whose value it reads, the properties it only tests for, and the whole record when it reads `self` whole. This holds on
every door that classifies: REST, MCP, bulk, inline `edges`, merge and arriving records. The one exception is the
[undeclared-key row](#property-keys-a-type-does-not-declare), which is about a key's *presence*.

A record can be non-compliant before you touch it — written before the schema tightened, imported, or
synced from a peer with different meta.

**Only `introduced` blocks.** A violation the record already had is reported and does not refuse your patch.
It is already stored, so refusing would not improve the data; it would only stop the record being maintained.
Until 3.1 both kinds blocked, and the consequence was that tightening a schema retroactively froze every
record that no longer fitted — an operator could not correct a typo in a description without also resolving a
field their edit never touched.

Validation is still of the merged result, so including the offending field in a write repairs it. The
`message` says which of the two situations applies, so you are not sent after a field you did not touch, and
`preExisting` is in every response — a client that wants to insist on full compliance can refuse on it itself.

In `warn` mode the write proceeds and the violations are returned as `warnings` on the success answer — the same
rows, at most 20 of them, with `warningsTruncated: true` when rows were left out. REST routes and MCP tools answer
them alike (`structuredContent.warnings`, see [MCP](16-mcp.md#schema-warnings-and-refusals-on-the-write-tools)).

**An upsert onto an existing record is an update, and is validated the same way.** `POST .../entities`
with an `id` that already exists merges into the stored record, so it is the merged form that is checked —
you can set one property without restating the rest. For edges the identity is `(from, to, label)` with no
id involved at all, so **every** repeat `POST .../edges` merges. An upsert that lands on nothing is an
insert, and there the payload *is* the record: required properties must be present.

*New in 2.2.* Previously an update was validated only when the request used `deleteFields`; every other
patch could write a value the same space rejects at create time. *New in 2.3.* An upsert was validated against the incoming payload
rather than the merged record, so a partial upsert onto a complete record was refused for properties that record already had.

**Schema structure — `typeSchemas`:**

The schema is expressed as a single `typeSchemas` object on the space `meta`. It groups configuration by knowledge type (`entity`, `edge`, `fact`, `chrono`) and then by type name (e.g. `"service"`, `"depends_on"`). Each entry is a `TypeSchema` object:

```typescript
interface TypeSchema {
  $ref?: string;                                  // "library:<name>" — use a schema-library entry instead
                                                  //   of the inline fields. When set, inline fields on the
                                                  //   same object are IGNORED, not merged.
  description?: string;                           // what this TYPE is for, in your own words. Free
                                                  //   text, never parsed, max 4000. An assistant reads
                                                  //   it; nothing validates against it. See 06-spaces-api.md.
  namingPattern?: string;                         // entity only — regex for name validation
  iri?: string;                                   // the type's RDF address; see `meta.rdf` in 06f-exports.md
  renamedFrom?: string[];                         // earlier names, newest first; see 06e-converting-records.md
  retention?: { days?: number; contentDays?: number };  // per-type retention, the middle tier of
                                                  //   record > schema > space. `contentDays` is chrono-only
                                                  //   and is rejected elsewhere. See 04-brain-api.md.
  propertySchemas?: Record<string, PropertySchema>;
  suppressEmbeddings?: boolean;                   // skip embedding this type. Absent = NOT STATED, falls through to the space setting —
                                                  //   it does not mean false. Does NOT backfill when switched off (see below).
  whenDuePasses?: 'overdue' | 'nothing';          // CHRONO only, rejected elsewhere. What a passed due moment MEANS for this type. Absent = today's
                                                  //   behaviour (`overdue`). `nothing` returns the STORED status, for records of events that happened
                                                  //   rather than deadlines. schema > space. See 04c-chrono-api.md.
  endpoints?: { from?: string[]; to?: string[] };  // EDGE only — what kind of entity may sit at each end.
                                                  //   Each side independently optional; absent = any. Members
                                                  //   are entity type names, plus `UNTYPED`. Two arrays mean
                                                  //   the CROSS PRODUCT. See below.
  functional?: boolean;                           // EDGE only — at most one edge with this label per subject,
                                                  //   i.e. one edge per `(from, label)`, whatever its `to`. Absent = many.
  inverseOf?: string;                             // EDGE only — the name this label reads as from its other end (`owns`: `ownedBy`); no label of the schema. Exports as `owl:inverseOf`.
  symmetric?: boolean;                            // EDGE only — reads the same from both ends; not with `inverseOf`, and `endpoints.from` equals `.to`. Exports as `owl:SymmetricProperty`.
  transitive?: boolean;                           // EDGE only — a chain of this label implies the label end to end; not with `functional`. Exports as `owl:TransitiveProperty`.
  rules?: Record<string, { rule: string; message: string }>;  // the type's own CEL rules, by name; part of the
                                                  //   type, so replaced with it. Checked when saved.
}
interface PropertySchema {
  description?: string;  // what this property MEANS, in your own words. Free text, never parsed, max 2000
  type?: 'string' | 'number' | 'boolean' | 'date';
  enum?: (string | number | boolean)[];
  minimum?: number;    // for a quantity, in its usual unit (as maximum and default)
  maximum?: number;
  pattern?: string;    // regex, ReDoS-protected
  mergeFn?: 'avg' | 'min' | 'max' | 'sum' | 'and' | 'or' | 'xor';  // entity merge hint
  required?: boolean;  // if true, property must be present on every write
  default?: string | number | boolean;  // value inserted when property is absent
  iri?: string;        // the property's RDF address; see RDF names in 06f-exports.md
  carries?: { kind: 'languages' } | { kind: 'quantity'; unit: string };  // see 06g-languages-and-quantities.md; a usual unit
                       //   changed to one of its kind converts the stored records (stampUnit), refused in a library entry
  renamedFrom?: string[];  // earlier names, newest first; see 06e-converting-records.md
}
```

**`typeSchemas` example:**

```json
{
  "typeSchemas": {
    "entity": {
      "service": {
        "namingPattern": "^[a-z][a-z0-9-]{1,60}$",
        "propertySchemas": {
          "status": { "type": "string", "enum": ["active", "deprecated"], "required": true },
          "score":  { "type": "number", "minimum": 0, "maximum": 100, "mergeFn": "avg" }
        }
      },
      "team": {}
    },
    "edge": {
      "depends_on": {},
      "owns": {}
    },
    "fact": {
      "default": {
        "propertySchemas": {
          "confidence": { "type": "number", "minimum": 0, "maximum": 1, "default": 1 }
        }
      }
    },
    "chrono": {
      "milestone": {
      }
    }
  }
}
```

What the schema enforces:

- **Entity type allowlist** — the keys of `typeSchemas.entity` (e.g. `"service"`, `"team"`) define the allowed entity `type` values (as many as the space's storage allows).
- **Edge label allowlist** — the keys of `typeSchemas.edge` define the allowed edge `label` values, and that entry carries the edge's permitted ends and whether a subject may have more than one. The edge property `type` is free text that no door validates (surrounding whitespace is trimmed where it is written through REST or `update_edge`), so the schema's "edge type" is keyed by the `label`.
- **Chrono type allowlist** — the keys of `typeSchemas.chrono` define the allowed `type` values.
- **Fact type allowlist** — the keys of `typeSchemas.fact` define the allowed `type` values.
- **Naming patterns** (`namingPattern`) — per entity type, a regex for validating `name` (max 500 chars, ReDoS-protected).
- **Property value constraints** (`propertySchemas`) — per type, define `type` (string/number/boolean/date), `enum`, `minimum`/`maximum`, `pattern` (regex, ReDoS-protected), `required`, `default`, and `mergeFn`.
- **Undeclared property keys** — a type that declares at least one property is a closed list: a write that *adds* a key outside it is refused in `strict`, flagged in `warn` and ignored in `off` ([below](#property-keys-a-type-does-not-declare)).
- **Rules** (`rules`) — per type and per space, an expression a record must satisfy, with the message a breaking write is told ([below](#rules)).
- **Tag suggestions** (`tagSuggestions`) — **removed in 3.0.** Both the per-type and the space-wide list
  are gone from every surface: neither is accepted, stored or returned. They were consumed by nothing —
  record forms suggest from the tags already in use in each collection, which is self-maintaining, and
  the MCP schema guidance never read either list.

**Top-level `meta` fields:**

| Field | Description |
|-------|-------------|
| `typeSchemas` | Per-type schema definitions (see above). **The PATCH merge is exactly two levels deep, and the second one REPLACES.** A knowledge type you do not mention is preserved; a *type name* you do not mention inside one is preserved; but a type name you **do** mention has its definition object **replaced wholesale**, not merged. So `PATCH {"meta":{"typeSchemas":{"chrono":{"event":{"retention":{"days":90}}}}}}` leaves `entity` and every other chrono type untouched — and wipes `event`'s own `propertySchemas`, `namingPattern` and `tagSuggestions`. **Read the type first and send it back complete.** Deleting a type needs `PUT /:id/schema` (full replace), because under merge semantics an absent type is indistinguishable from a removed one. |
| `strictLinkage` | When `true`, every reference — an edge's `from`/`to` (the far end of an inline `edges` entry on a record write included, of whichever kind its `toKind` names), and the ids in `linkEntities`, `linkFacts` and `linkChronos` — must be a valid UUID v4 naming a record that exists, and entity deletion is blocked while inbound backlinks exist. **Default: `true`** — and an absent value also resolves to `true`. Turning it off is a deliberate per-space choice to accept dangling references (the case it exists for is bulk import, where targets are resolved in a later pass); you do not get that by saying nothing. |
| `whenDuePasses` | **Chrono only.** What a PASSED due moment means across this space, for chrono types whose own schema is silent: `overdue` (the built-in behaviour) or `nothing`, which returns the STORED status. The OUTER tier of **schema > space** — a chrono type schema that states a value overrides it, and absent here is the built-in behaviour, so an instance that sets nothing sees no change. Set `nothing` on a space whose chrono entries mostly record events that happened — a deploy, a backup run, an alert episode — where a past date is the normal condition and does not mean late, then override per type where a real deadline lives. See [the chrono API](04c-chrono-api.md). |
| `suppressEmbeddings` | When `true`, records in this space are **not embedded**, so they never appear in semantic recall. **Default: `false`** — suppression is opt-in. This is the LOWEST of three tiers, all three spelled the same: a per-record `suppressEmbeddings` wins, then a type's own `suppressEmbeddings`, then this. (The record tier was called `excludeFromVectorSearch` before 3.1.0; 4.0 removed that spelling and sending it is now refused.) A type schema that says nothing falls through to this value rather than overriding it with `false`. Intended for records that are **state rather than prose** — a row whose text never changes but whose numbers are patched constantly, which would otherwise re-embed identical text on every write. **Switching it off does not backfill on its own** — records written while it was on have no vector and nothing revisits them. Run [`POST /api/spaces/:id/reembed`](06-spaces-api.md#re-embed-backfill) afterwards to queue the missing ones. |
| `stampSkew` | The stamp-integrity check ([Write Semantics](04f-write-semantics.md#stamp-integrity--when-a-records-own-timestamp-disagrees-with-the-servers)): `{ warnMinutes?, properties? }`, **replaced whole** — a field you leave out is gone. Needs `schema` `write`; `warnMinutes: 0` switches the check off, and the audit log records that number. |
| `rules` | Space-level [rules](#rules): a map of name to `{ rule, message, kinds? }`, **replaced whole** — send the map without a rule to delete it, `{}` to clear them. Needs `schema` **`admin`**, the rung of `validationMode`. |
| `purpose` | Short description of the space (max 4000 chars). Returned by `space_meta`. |
| `usageNotes` | Extended Markdown-formatted guidance for LLM clients (max 50 000 chars — the settings form shows a live count and accepts the same limit). Returned by `space_meta`. |

### How an edge label reads from both ends

An edge label can say how it reads from its other end, so one relationship is stored once and found from both sides:

- **`inverseOf`** names the label read backwards: `owns` with `inverseOf: "ownedBy"` makes `Fluffy ownedBy Mia` the same
  relationship as `Mia owns Fluffy`. The inverse name is not a key of `typeSchemas.edge`; the edge label allowlist admits it.
- **`symmetric: true`** makes a label read the same both ways (`marriedTo`); its `endpoints.from` must equal `.to`.
- **`transitive: true`** says a chain of the label holds end to end (`partOf`); not with `functional`.

A declaration that contradicts itself or another label (an inverse name that is a label, claimed by two labels, or a
reserved name; `inverseOf` with `symmetric`; `transitive` with `functional`) is refused when the schema is saved, and
dropped and named when it arrives from a peer.

What the declarations change, on REST and MCP alike:

- **Writes.** An edge written under an inverse name, on any door, is stored as the declared edge (`Mia owns Fluffy`, under
  that edge's id, ends and end kinds swapped), and a symmetric label written backwards lands on the edge already stored.
  The answer says what you sent: `normalisedFrom: { label, from, to }` on an edge write (`save_edge`, `POST /edges`) and on
  a relabel onto an inverse name (`update_edge`, `PATCH /edges/:id`); `normalised: [{ edge, normalisedFrom }]` on a record
  write whose inline `edges` were normalised (entities, facts and chrono entries, create and update), by the edge's index
  in `edges`; and the `normalised` rows of a bulk write. Nothing is refused for the inverse name, in any mode: `endpoints`
  and `functional` judge the declared edge, so a functional `keeps` with `inverseOf: "keptBy"` counts `Rex keptBy Mia`
  against Mia ([Write Semantics](04f-write-semantics.md)).
- **Reads.** A traversal or a recall expansion asking `ownedBy` finds the stored `owns` edge from Fluffy, answered under
  the asked name with `storedAs` naming the row as stored; a symmetric label is read from either end
  ([Graph API](04b-graph-api.md)). `graph_traverse` asking only transitive labels and no `maxDepth` walks to depth 10
  instead of 3, still bounded by `limit`, and answers `transitiveDepth: true`.
- **Rows stored before the declaration.** A row stored under the inverse name stays as stored, is found under both names,
  and is judged as the declared edge: the dry run ([Validate Schema](#validate-schema-dry-run)) and what arrivals record
  read its ends from the other side and count `functional` at the declared subject. An edit that does not change its
  label is not refused for a break it already had.

### Property keys a type does not declare

A type that declares **at least one property** (`propertySchemas` with a key) is a closed list. A write that **adds** a
property key outside it is judged by the space's mode: `strict` refuses it, `warn` stores it and names it in
`warnings`, `off` stores it quietly. The row says which key and what the type does declare:

```json
{ "field": "properties.statuz", "value": "x",
  "reason": "property 'statuz' is not declared on this type", "declared": ["owner", "status"],
  "code": "additional_properties", "params": { "additionalProperty": "statuz" } }
```

`declared` is sorted and bounded (at most 50 names, each cut at 256 characters). The rule is the same on every door:
the record routes, `save_*` and `update_*`, the bulk items, the inline `edges` of a record write, a merge, and an
extraction. What it does **not** do:

- **A type that declares no property is open**, on both doors: absent `propertySchemas`, or `{}`, accepts any key. A
  `null` value is an absent key.
- **A key the record already stores is never refused.** Only a write that *adds* a key is. Changing a stored key's
  value, or editing any other field of a record that carries stored undeclared keys, is not the write's fault
  (the P-6 split above), so a schema that is tightened later does not freeze the records written before it.
- **A retype is judged against the type it leaves and the type it lands on.** A key the new type does not declare is
  introduced by the retype when the old type declared it, or declared nothing; a key undeclared on both is
  pre-existing. To take keys off in the same write, send them in `deleteFields` (`properties.<key>`, at most 100 a
  write); the UI's retype dialog does exactly that.
- **A merge is a write of the survivor.** A key the survivor already stores is not blamed; a key brought in from the
  absorbed record that the survivor lacks is introduced, and a `strict` space refuses the merge naming only that key.
- **A peer's or a restore's document is stored as sent** and only *recorded* ([below](#what-arrivals-record)).
- **The extractor's own keys are exempt.** The conversation extractor writes `aliases` on entities, `since` and
  `until` on edges, and `speaker`, `statedOn` and `attributed` on claims; the shipped `conversation` types declare
  them, and the extractor's writer is exempt for them even in a space that narrowed those types. The exemption is an
  argument the extractor's writer passes in-process and can never be asked for by a request.

**Rolling this out.** A strict space that holds records carrying keys their type never declared refuses an *edit that
adds another one*, never the records themselves. Before upgrading a space, `POST /validate-schema` on the upgraded
instance lists every stored record with an undeclared key (`field: "properties.<key>"`, with `declared`), and a `warn`
space shows the same rows on every write. Declare the keys you mean to keep.

### Rules

A **rule** is an expression, written in CEL (the Common Expression Language), that a record must satisfy, and the
message a record that breaks it is told. A rule lives in one of two places and each is a map of name to rule:

```json
{ "typeSchemas": { "entity": { "person": {
    "propertySchemas": { "age": { "type": "number" }, "born": { "type": "string" } },
    "rules": {
      "adult":   { "rule": "self.properties.age >= 18", "message": "A person must be an adult" },
      "name-ok": { "rule": "size(self.title) > 3",      "message": "A name needs at least four characters" }
    }
} } },
  "rules": {
    "tagged": { "rule": "size(self.tags) > 0", "message": "Tag every record", "kinds": ["entity", "fact"] }
  } }
```

- **A type's own `rules`** (`typeSchemas.<kind>.<type>.rules`) govern records of that type. They are part of the type:
  **replaced with it** by `PATCH`, the `PUT` routes and a vote round.
- **`meta.rules`** govern the space. `kinds` names the knowledge types a rule governs; **leave it out and the rule
  governs every kind whose record has the fields the rule reads** (`self.title` governs entities, facts and chrono
  entries, not edges). The map is **replaced whole**; to delete a rule, send the map without it.
- **A rule reads `self`**: `self.title` (the entity's name, the fact's text, the chrono entry's title), `self.type`,
  `self.description`, `self.tags` and `self.properties.<name>`; an **edge** has `self.label` instead and never its ends
  (`from`/`to` — an edge is checked before they exist). It must answer true or false. Dates are strings: compare
  ISO dates as text, and `timestamp()` needs a full RFC 3339 instant. `size()` counts characters (code points).
  `matches()` takes a string **literal** pattern only, so a record can never choose the regex run over it.
- **A property the rule reads that the record lacks makes the rule not apply** to that record. `has(self.properties.x)`
  is how a rule tests for presence.
- **A type's rule may read only the properties its type declares**; a space rule reads the open `properties` map.

**Limits** (each is refused when saved, naming the rule): a rule name is a lower-case letter then letters, digits,
`_` and `-`, at most 64 characters, and not a name every object answers to (`constructor`, `__proto__`, `toString`, …);
a rule is at most 1000 characters and its message at most 300; at most 50 rules on a type, 50 on the space, and 50
that **apply to one record** (its type's plus the space's for its kind); an expression has at most 200 parts and no
loop inside a loop. The rules that apply to one record are also priced together when saved and refused above a fixed
budget, the same way every time. At evaluation a rule reads strings up to 10,000 characters, lists of up to 100 and maps
of up to 200 entries; a record over those on a path the rule reads is **too large to check** for that rule.

**A rule this instance could not apply is refused when the schema is saved**, in the one refusal shape
(`{ "error", "issues": [{ "code", "path" }] }`, the `path` ending in `rules.<name>`): it does not parse, reads a field
or property that is not there, calls a function that does not exist, or could answer something other than true or
false. It is `400` on `PATCH`, the `PUT` routes and library writes, and the same
words on `schema_validate`. Saving needs `schema` **`admin`**.

**What a record that breaks a rule is told.** One row per rule, on `rules.<name>` for a type's rule and
`meta.rules.<name>` for a space's, and no `value`; a row that is not a plain violation says which in `outcome`:

| Outcome | `outcome` | `reason` |
|---|---|---|
| violated | absent | the rule's message, then `(rule <8 hex>)` — a short hash of the rule's text, so an edited rule is a new violation |
| could not be evaluated | `could_not_evaluate` | the message, then `— could not be evaluated on this record (…)` and the hash: a runtime error, or an answer that was not true or false |
| too large to check | `too_large` | the message, then `— too large to check: self.<path> is …` and the hash |

All three are violations: classified **introduced or pre-existing** as above, so one a record already had does not
refuse an unrelated edit, and a strict space refuses only the introduced ones. A record that arrives from a peer or
an import is stored and recorded. `off` evaluates no rule on any door, the dry run included.

**A stored rule that stops compiling is skipped, not enforced.** A property removed from its type, a hand-edited
`config.json`, a layer from another release: one dead rule must not refuse every write of its type. It is skipped
(the other rules still run), named by `invalidRules` on `GET /api/spaces/:id/meta` and `space_meta` (names only, such
as `typeSchemas.entity.person.rules.adult` or `meta.rules.tagged`), counted in `ythril_schema_rules_invalid`, said
once in the log, and shown as a warning in the security posture. The check that counts and logs them runs at every
start (and after the first-run setup), after the shipped library entries are seeded; `invalidRules` itself is read
fresh with every `space_meta`. `schema-library.json` has no watcher, so a hand edit of it takes a restart. **If the rule
engine itself cannot load, the opposite holds: every rule reports "could not be evaluated"** (a strict space then
refuses the writes its rules govern), the posture check fails and `ythril_schema_rule_engine_available` is `0`.

**A resent type is judged whole.** `PATCH` and `schema_update` judge every type the body carries, changed or not: a
type sent back holding a rule that no longer compiles is refused, so the stored rule is fixed in the same save. (A
vote round carries only what its proposal changed, and a member judges only that.)

Try a rule before saving it with [`sample` on `validate-schema`](#validate-schema-dry-run) or MCP `schema_validate` (a caller who could
not save the rule is refused the trial, `403`).

### What arrivals record

A document a peer sends (push or pull) or an import restores is **stored as it arrived**, never refused for the local
schema — the sender validated against its own. What it carries against the *receiving* space's schema is **recorded**,
at one site, with these properties: only a document that was *stored*; only a violation the copy it replaced did not
already carry (the write classifier's verdict, so a key already stored is not recorded again and a changed bad value
is); in a space whose `validationMode` is `off`, only a companion key that breaks the naming rule (what every mode refuses at a door); names and counts, never a value; and a recorder that fails
never stops the write (it warns once and is counted in `ythril_schema_recorder_failures_total`).

| Where it is said | What |
|---|---|
| a single-record sync route's answer | `schemaViolations`: the document's own rows (at most 20, values kept — they answer the sender about its own document) |
| a batch sync answer | `schemaViolations` as a **count of documents recorded**, per family; a stored-and-skipped document answers none |
| a pull's sync-history row | `schemaViolations: [{ spaceId, records, top: [{ name, count }] }]` — per space, how many documents and the field names most of them carried (no id, no value); [Networks](08-networks-api.md#sync-history) and MCP `network_sync_history` |
| an import's answer | per family, the first 50 documents by id and by `field`/`reason` — never a value — with `schemaViolationsTotal`, and `schemaViolationsTruncated: true` past 50 ([Admin](12-admin-api.md)) |
| the log | one line per space and peer per window, names and counts |
| metrics | `ythril_schema_violations_recorded_total{source}` |

**An arriving edge is judged by its label's `endpoints` and `functional` rules too**, against what *this* instance stores, so
`fromType`, `toType` and `functional` are recorded like any other field. The type of an end is the type of the entity this
instance holds (an entity that arrives in the same page counts); an end that resolves to nothing — a dangling end, or an entity
that arrives later — is not checked, and an edge is not judged again when its missing end arrives. `functional` is counted
against the edges this instance stores plus the earlier edges of the same page, and the row falls on the **arriving** edge that
gives its subject another one: the stored edge is never recounted, and an edge that arrives again as a newer version records
nothing the copy it replaced did not. A **fork** (an unchosen version of an edge, `forkOf` set) neither counts nor is counted for
`functional`: a fork of an edge of a subject that already holds two adds none, and a fork row earlier in a page is not another
edge for a later one. An end that names an entity **fork row** is treated as unresolved too (not checked), and never stops the
rest of the page from being recorded. The edge is stored in every mode, `strict` included. An edge arriving under a
declared **inverse name** (`Mia ownedBy Fluffy`, from a peer or a restore that predates the declaration) is stored as sent and
judged as the edge it declares (`Fluffy owns Mia`): the stored label's rules, its ends and their kinds read from the other
side, and `functional` counted at the declared subject ([below](#how-an-edge-label-reads-from-both-ends)).

### Where schema validation runs

An edge label's `endpoints` and `functional` fields, what they admit and where they are enforced, are on the edge page:
[An edge label can declare its ends](04b-graph-api.md#an-edge-label-can-declare-its-ends-and-whether-a-subject-may-have-more-than-one-37).

Schema validation runs on:

- Individual writes: `POST /entities`, `POST /edges`, `POST /facts`, `POST /chrono`, and the `PATCH` of each
- Bulk writes: `POST /bulk` (per-item; strict skips violating items, warn records warnings; a refused item carries the refusal body as `violation`)
- Inline `edges` of an entity, fact or chrono write
- MCP tools: `save_fact`, `save_entity`, `save_edge`, `save_chrono`, `save_bulk`, and the `update_*` tools
- Entity merge (`POST /entities/:survivorId/merge/:absorbedId`, the duplicate review's merge, `graph_merge`)
- Extraction (`ingest`), checked before anything is written

Arriving records (sync, import) are recorded, not refused ([above](#what-arrivals-record)).

**Security:** Regex patterns in `namingPattern` and `propertySchemas.pattern` are protected against ReDoS: patterns are limited to 500 characters, test values to 10K characters, and structural analysis rejects nested quantifiers and alternation-with-quantifier patterns.

**`mergeFn` in `propertySchemas`:** Optional merge function for entity properties. Used as the default `suggestedFn` when merging entities via `POST /entities/:survivorId/merge/:absorbedId`. Valid values depend on the declared `type`:

| Type | Valid `mergeFn` values |
|------|----------------------|
| `number` | `avg`, `min`, `max`, `sum` |
| `boolean` | `and`, `or`, `xor` |
| `string` | *(not supported — merge resolution is always explicit)* |

Incompatible `mergeFn`/`type` combinations (e.g. `sum` on `boolean`) are rejected with `400` at schema save time.
