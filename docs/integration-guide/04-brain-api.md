# Brain API

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Brain API

Base path: `/api/brain`

> **Personal views:** a read operation accepts the caller's own view (`@team`, percent-encoded `%40team` in a path) in place of a space and reads each member the token can read, naming them in `viewMembers`. A write operation never does: a view id there answers `404 Space '@team' not found` (see [Personal views](06d-personal-views.md)). To write, name a member space as the `space`; the pre-6.0 write-routing parameter is refused by name ([Upgrading](02b-upgrading.md)).

### Route prefix

Every fact endpoint lives under the `/spaces/:spaceId/` prefix — the same prefix used by all other brain resource types (entities, edges, chrono, stats). For example:

```http
POST /api/brain/spaces/general/facts
```

> **Removed in 2.0:** the two-segment shape `/api/brain/:spaceId/facts` (e.g. `/api/brain/general/facts`) answers `404`. Port any client still using it to the `/spaces/:spaceId/` prefix.

## Retry Safety

**A request that times out has not necessarily failed.** If you retry a create, whether you get one record or
two depends on the record type — so this is the first thing to read if anything you write is retried, and
anything an agent writes is retried.

| type | retried create | how |
|---|---|---|
| **edge** | **idempotent** | the natural key `(from, to, label)`, and `validFrom` when the edge has one — a retry lands on the same edge |
| **fact** | **not idempotent** | see below; a blind retry can produce a second record |
| **chrono** | **not idempotent** | same |
| **entity** | **not idempotent** | same; reconcile by `name` if your space treats names as unique |

**An answer carrying `written` is not a failed create.** It means the record was stored and a later step — its
connections — failed, so the create must not be sent again, whatever the status; its `retryable` is `false`. See
[A refused connection writes nothing](#a-refused-connection-writes-nothing).

### Identity is server-generated

**You cannot choose a record's id.** `id` on a create names an **existing** record to update; an id that matches
nothing is ignored and the record is created with a fresh, server-minted UUID.

This is deliberate. Adopting a caller's id would make the caller a co-author of the primary key, and that has a
sharp edge across a network: the natural way to produce a stable id is to derive it from a stable key, so two
instances following the same convention would collide **by design** — and sync resolves a collision by `seq`
alone, so one version would silently replace the other with every reference still resolving to the survivor.

If you need to carry your own reference into Ythril, put it in **`name`**, **`description`**, or a property. Those
fields are for describing a record. `id` identifies one.

### How to make a create retry-safe

Use the duplicate check, which is on by default:

```js
// checkDuplicates is TRUE by default: the response carries `similar` when the write matched
// something already stored, so a retry that landed twice is detectable rather than silent.
const res = await post('/api/brain/spaces/general/facts', { fact });
if (res.similar?.length) {
  // The first attempt probably succeeded and its response was lost. Reconcile instead of retrying:
  // read the match, and delete this one if it is a duplicate of it.
}
```

Two things follow from that:

- **A duplicate check costs a vector.** `checkDuplicates: true` computes the embedding before the insert, so the
  write waits on the embedder and fails if it is unreachable. That is the trade: an answerable "is this already
  here?" in exchange for a synchronous dependency. Pass `checkDuplicates: false` to opt out, and accept that a
  retry after an ambiguous failure may duplicate.
- **For an edge, just retry.** `(from, to, label)`, and `validFrom` when set, is the natural key and a second write converges.

### What happens on a genuine update

When `id` names a record that exists, the write lands on it:

- `seq` and `updatedAt` advance, so it is a real write and appears in the audit log and in
  `ythril_brain_write_seq_total`;
- **tags union and properties shallow-merge**, they do not replace;
- the webhook event is `fact.updated` / `chrono.updated` / `entity.updated`, **not** the created event.

### Rules

- `id` must be a **UUID v4**. Anything else is a `400` — it becomes the record's identity across
  every peer in every network the space belongs to, so it is held to a shape.
- **Omitting `id`** creates a new record on every call.
- An id that names nothing is ignored and the record is created with a server-minted id — see
  [Identity is server-generated](#identity-is-server-generated).
- The MCP tools `save_fact` and `save_chrono` take the same optional `id`, with the same
  meaning.

---

### Write a Fact

```http
POST /api/brain/spaces/:spaceId/facts
```

```json
{
  "id": "3f2b1c9e-7d84-4a51-9e60-1b2c3d4e5f60",
  "fact": "Kubernetes pods are ephemeral by design",
  "type": "note",
  "tags": ["k8s", "architecture"],
  "description": "This means pod-local storage is lost on restart.",
  "properties": { "source": "k8s-docs", "confidence": 0.95 }
}
```

#### A record and its relationships in ONE call

Every write door — `facts`, `chrono`, `entities`, and their MCP twins — takes the relationships the
record needs alongside the record itself, **on the update verb as well as the create**.
Two fields, and they behave differently on purpose. What a `PATCH` does with them is in
[Write & Read Semantics](04f-write-semantics.md#what-a-patch-does-to-tags-and-properties).

**`linkEntities`, `linkFacts`, `linkChronos`** create LINKS. A link is unlabelled and which way it runs follows
from the kinds at its ends, so a bare UUID is the whole thing. Which a write takes follows from the kinds a link can
join: a fact links to entities, a chrono entry to entities and facts, a file to all three, and an entity to none (it
takes `edges`). So `linkFiles` is taken by no record write — a link to a file is made on the file, with
`PATCH .../files/meta?path=` or `update_file_meta` — and on a record, like any connection field the record does not
take, it is an unknown field, answered by the space's setting, and the write links nothing.

> **Changed in 5.0:** `entityIds`, `memoryIds` and `chronoIds` are refused — port them to `linkEntities`,
> `linkFacts` and `linkChronos`, ids unchanged.
>
> A connection is a record in the space's `links` collection and nothing else, so an ordinary edit of a fact
> cannot drop a link somebody else made. **A body carrying one of the old fields is REFUSED** whole, with the
> new field named in the message, so a body naming one stores nothing. What else a connection can be refused for,
> and what a failure after the record was stored answers, is in
> [A refused connection writes nothing](#a-refused-connection-writes-nothing).

```json
{
  "fact": "The 72-hour clock starts at detection, not at containment.",
  "linkEntities": ["3f2b1c9e-7d84-4a51-9e60-1b2c3d4e5f60"]
}
```

**`edges`** creates LABELLED relationships. An edge carries a label, a direction that is data rather than
derivable, and optionally `weight`, `type`, `description`, `tags` and `properties` — `posted_by` and
`addressed_to` from the same record to two parties are two different facts, and no array of bare ids can say
which is which.

An edge written inline takes `to`, `label`, `toKind`, `weight`, `type`, `description`, `tags`, `properties`,
`suppressEmbeddings`, `validFrom` and `validUntil`. `suppressEmbeddings: true` stores the edge without a vector, as on `POST …/edges`; a value that
is not a boolean is a `400`. `validFrom` / `validUntil` are the period the edge holds for, read and refused as on `save_edge`
([the period an edge holds for](04f-write-semantics.md#the-period-an-edge-holds-for)). This is the one list of an inline edge's keys, for a single record and for an item of a
bulk write alike. Any other key on it is judged as an unknown field of the record: named `edges[0].<key>`, warned
about in a `warn` space and refused in a `refuse` one. A retired name on it (`entityIds`, `memoryIds`, `chronoIds`,
`languages`, and the retired space field [Upgrading](02b-upgrading.md) names) is refused by name in either mode.

```json
{
  "name": "Incident 2026-09-04",
  "type": "incident",
  "edges": [
    { "to": "3f2b1c9e-…", "label": "reported_by" },
    { "to": "7a1e4d2b-…", "label": "affects", "weight": 0.8, "properties": { "severity": "high" } },
    { "to": "policies/incident-response.md", "label": "governed_by", "toKind": "file" }
  ]
}
```

**They differ on what an UPDATE does, and this is the part to read twice.**

| | on a create | on an update |
|---|---|---|
| `linkEntities` and its siblings | creates those links | **REPLACES** the links of that kind. `[]` detaches them all; omitting the field leaves them alone. Other kinds are never touched. |
| `edges` | creates those edges | **UPSERTS**. The same `(to, label)` written again is updated; nothing is ever removed. |

The difference is not an inconsistency. An unlabelled link set is something one record owns wholesale, so
replacing it is meaningful. An edge carries a label, properties and possibly a different author — clearing
the set would delete work nobody asked to delete. Remove one with `DELETE /api/brain/spaces/:spaceId/edges/:id`
or the `delete_edge` tool.

**The other end must already exist.** Neither field can connect two records the same call creates, because
identities are minted server-side. That case is `save_bulk`, which takes `entities` and `edges` in one
payload.

**On a space with `strictLinkage` (the default), a far end that names nothing is refused**, not stored — the same
rule the rest of the API applies, so a dangling relationship cannot be created by accident. It holds for a far end
of every kind (`toKind` entity, fact, chrono or file). A space with `strictLinkage: false` stores it, for staged
imports whose targets arrive in a later pass; see [Reference integrity](12-admin-api.md#reference-integrity). One
thing worth knowing under strict: a UUID is a legal filename, so a `toKind: "file"` end holding an entity id is not
a *shape* error. It is caught by the existence check instead, which is why that check is not optional.

#### A refused connection writes nothing

**A connection that cannot be honoured is refused before the record is written, and then nothing is stored** — not
the record, and not the entries of `edges` that came before the bad one. An `edges` entry is judged as the same edge
sent to `POST …/edges` would be: its label and end types against the space's schema, the second target of a
`functional` label (counting the other entries of the same body) and, on a space with `strictLinkage`, whether its far
end exists. The refusal names the entry — `edges[1].to` — so a body with several faults is corrected in one pass. A
`link*` id that names nothing is refused the same way.

**What was refused sets the status.** An `edges` entry the space refuses — its schema, or on a `strictLinkage` space a
far end that names nothing — is a `schema_violation`, the record's own schema refusal with the status it has on that
verb: a `POST` answers `400` and a `PATCH` answers `422`, both with the body documented under
[Schema Validation](06a-schema-api.md#schema-validation); an MCP tool answers the same body as a structured
`schema_violation` ([MCP](16-mcp.md)). A `link*` id that names nothing, and a malformed body (an id that is not a
UUID, a retired field), is a `400` with `{ "error" }` on every verb, a `PATCH` included. On an update, a record that
does not exist is `404` before any of this, and the refusal comes before an `If-Match` `412`. Under `validationMode: warn` a schema rule is reported as a warning and the
write proceeds, as for every other schema rule; `strictLinkage` is its own switch.

**What this does not cover is the window after the record is stored.** A single-record write stores the record, then
its edges — an edge needs both ends — and the two are not one transaction. If the store fails in between, or a far
end is deleted between the check and the write, the record exists and some of its edges may not. That answer says so,
with the status of the cause's class, the same on a `POST` and a `PATCH` — `422` for a schema refusal that only shows
after the record landed, `400` for a reference, `409` for a write conflict, `503` or `500` for the store — and:

```json
{ "error": "…", "retryable": false,
  "written": { "kind": "entity", "id": "3f2b1c9e-…", "edges": ["b81c0e5a-…"] } }
```

`written` names the record and the edges that DID land, at the top level of the body. It is never `retryable` and
carries no `Retry-After`, **even when the status is a `503`**: a create sent again without an id stores a second
record. When the cause is a refusal the body adds `refusal`, its words. Send the edges that did not land as an update
to `written.id`; an edge you send again that had landed is upserted, not duplicated. An MCP tool carries the same
object in `structuredContent`, `POST /api/<tool>` under `data`, and on `/bulk` and `save_bulk` it rides on the failed
item's row in `errors` ([Bulk](04d-brain-ops-api.md)).

#### A batch that connects what it creates

`POST /api/brain/spaces/:spaceId/bulk` and `save_bulk` take facts, entities, chrono entries and edges in
one payload, at most 500 of each. A longer array refuses the whole batch with a `400` naming it, before anything is
written — it used to be cut at 500 and answered with the same `207` as a clean batch (`Q-109`). So does an array holding anything but JSON objects (`{"facts":[null]}` names `facts[0]`): a `400` before anything is written, on both doors. Identities are minted server-side, so an id you invent for a record in the payload is not the id
it gets, and an edge naming it would point at nothing. Where the batch has no room under a storage limit the whole call is refused before anything is written: `507` with `storageExceeded: true`, as every other record write answers it (`save_bulk` returns it as an error result; see [Storage Quotas](17-quotas-pagination-oidc.md#storage-quotas)). A record over 10 MiB as JSON is refused as an item here, and with a `400` at the single-record doors.

Put `"$ref"` on an item and name it later in the same call:

```json
{
  "entities": [
    { "$ref": "post-1", "name": "2026-09-07 status", "type": "message" }
  ],
  "edges": [
    { "from": "$ref:post-1", "to": "3f2b1c9e-…", "label": "posted_by" },
    { "from": "$ref:post-1", "to": "7a1e4d2b-…", "label": "answers" }
  ]
}
```

**It is a correlation key, not an id.** It is scoped to the one call and never stored; the record's identity
is still minted by the write. The response answers with what each key was given, in `refs`:
`{ "post-1": { "id": "…", "kind": "entity" } }`. A key whose item was refused is absent, so every row in
`refs` names a record that exists — take the ids from there rather than reading the space back by text.

**Every record array is written before any edge**, so an edge can reference any record in the payload.
Within a single array a reference cannot point forwards: an item can only name something declared above it.

**A `$ref:` key is resolved only at the two ends of a top-level edge** (`from`, `to`). An item's link fields
(`linkEntities`, `linkFacts`, `linkChronos`) take stored ids, so a fact whose `linkEntities` names `"$ref:n"` is
refused with a row saying so, while the rest of the call is written. To attach a fact to an entity the same call
creates, connect them with a top-level edge, or save the entity first and pass its id.

**The KIND comes from the array, not from you.** `fromKind`/`toKind` exist because a bare UUID can name
records in two collections and a wrong guess stores a relationship that reads as correct and points at
nothing. A `$ref` cannot be ambiguous, so stating a kind becomes a CHECK — one that disagrees with the array
the key was declared in is refused rather than resolved.

**A key used twice is refused**, not overwritten: the second item is reported and not written. Two items
claiming one name is a mistake with two readings, and picking one silently means half your payload points
somewhere you did not intend.

**A key whose item was not written is not a key.** It is absent from `refs`, and an item referencing it fails
with a reason naming why that item was refused — not "unknown `$ref`", which would say it was never declared.
That holds for an item that lost a race to another request twice too: an edge is decided by what its records
finally did, so no edge is stored at an end that was never written.

**References are checked for EXISTENCE under `strictLinkage`**, the same rule the single-record doors apply.
This door used to be laxer — shape only, on a space that had not been converted to link records — and 5.0
removed that shape, so a well-formed id pointing at nothing is refused here as it is everywhere else. With
`strictLinkage: false` neither shape nor existence is checked. A resolved `$ref` always exists, so this costs a
batch nothing.

#### An item carries its own relationships

Every single-record write takes the link classes its kind can hold plus an `edges` array, so attaching a
record to three things is one call. **A batch item takes the same fields, through the same code**, so a
batch of hundreds of records needs no second pass to connect them.

```json
{
  "facts": [
    {
      "fact": "The 20s budget is what the canary's 502 was hitting.",
      "linkEntities": ["3f2b1c9e-…"],
      "edges": [ { "to": "7a1e4d2b-…", "label": "corrects" } ]
    }
  ]
}
```

**An item's own `edges` name records that ALREADY EXIST, and a `$ref` there is refused.** An item is applied
at the moment it is written, so a key declared further down the payload could not resolve — and resolving
only backwards would make whether a payload works depend on the order somebody happened to type it in. The
refusal names the top-level `edges` array, which runs after every record array and resolves a key to
anything in the call.

**A connection that cannot be honoured is refused before the record is written.** An `edges` entry with no
label, a label or end the space's schema refuses, a far end that does not exist on a `strictLinkage` space, or a
link class the record's kind cannot hold, is reported against that item's index, names the entry (`edges[1]`), and
the record does not exist afterwards. The alternative is an error plus a row you did not ask for, which on a batch
of five hundred is worse than either. The one case outside that is a failure after the record was stored: the
item's row then carries `written` and is not to be sent again as a create
([A refused connection writes nothing](#a-refused-connection-writes-nothing)).

**What each kind may hold is the link vocabulary's answer, not this door's.** An entity holds no link
classes — it is only ever the far end of one — and it still takes `edges`, because a labelled relationship
starts anywhere.

**Response** `201`:

```json
{
  "_id": "a1b2c3d4-...",
  "spaceId": "general",
  "fact": "Kubernetes pods are ephemeral by design",
  "type": "note",
  "tags": ["k8s", "architecture"],
  "description": "This means pod-local storage is lost on restart.",
  "properties": { "source": "k8s-docs", "confidence": 0.95 },
  "seq": 42,
  "createdAt": "2026-03-25T14:00:00.000Z",
  "updatedAt": "2026-03-25T14:00:00.000Z",
  "author": { "instanceId": "c6ff5d55-...", "instanceLabel": "My Ythril" }
}
```

#### A create tells you which fields it did not understand

**Every brain write names the top-level fields it does not take, and the space's setting answers them.** A space
set to `warn`, the default, stores the record anyway and returns a `warnings` row for each such field.
`{"fact": "...", "totallyMadeUpField": "xyzzy"}` returns `201` with:

```json
"warnings": [
  {
    "code": "unknown_field",
    "field": "totallyMadeUpField",
    "value": "xyzzy",
    "reason": "unknown field — ignored. This write accepts: checkContradictions, checkDuplicates, description, …"
  }
]
```

The example abbreviates the accepted list. The list is the route's own, derived from the tool that writes the same
record, and it is named **once per answer**, in the first unknown row, never in each row.

**The space's setting decides the answer.** Set the space to `refuse` (`PATCH /api/spaces/:id` with
`"unknownWriteFields": "refuse"`, see [Spaces API](06-spaces-api.md)) and the same write is refused before anything
is stored: a `400` whose body carries the unknown fields in `issues` (`code: "unrecognized_keys"`) and as `warnings`
rows, with the reason `unknown field — not accepted`. A retired name is refused by name in either mode. The keys of an
edge written inline in `edges` are judged the same way, named `edges[0].<key>`, on REST and on MCP.

**The setting itself** is set at the top level of the space `PATCH` body (or with `update_space`): `"refuse"`, or
`"warn"`, `""` or `null`, which clear it to the default; any other value is a `400` on every door. It is **this
instance's** setting: never carried in `meta`, replicated or voted on, so each member of a network decides its own; it
takes effect at once, also beside a meta change waiting for a vote; it needs `schema` admin, the rung of
`meta.validationMode`, because it turns writes that succeeded into refusals; and a meta-only `PATCH` drops it
silently. `GET /api/spaces`, `GET /api/spaces/:id/meta`, `list_spaces` and `space_meta` report it as `"refuse"` and
omit it when the space warns.

Under `refuse` the uniform options a route does not read are unknown fields for that route: `checkDuplicates` on an
update, `ttlDays` on a link, `waitForEmbedding` on an update. A client that reads a record and sends it back with
its server-written keys is refused too, so send only the fields you change.

**A refusal carries no received value.** A stored row's `value` is the caller's value, cut to 80 characters. A row on
a refusal, a `4xx` of any kind, has no `value`, so a refused body is never echoed back. A `412` and a `ConnectionsNotWritten` answer (the record was stored and its
connections were not) carry the rows as well; a plain store failure, where nothing was stored, carries none. Every row has
`"code": "unknown_field"`, a stable code to branch on, and the reason text may change; match the code.

**A near miss is named.** An unknown field one edit away from an accepted one, or differing from it only in case,
ends its reason with `— did you mean '<key>'?`.

The rows share the `warnings` array with schema violations, in the same `{code, field, reason, value?}` shape. An
object or array value is named by its type rather than reflected back, and a long string is truncated: a warning is
not a place to echo a payload.

**The same rule on MCP.** An MCP tool takes the same fields and answers them by the same setting. Under `warn` the
call succeeds, the rows are lines in its result text and in `structuredContent.warnings`; under `refuse` it returns
an error result that carries the same rows. `POST /api/<tool>` answers the same outcome: a refusal is
`{"ok": false, "error", "data"}` with the rows in `data.warnings`. `tools/list` publishes what each tool takes, and
[MCP](16-mcp.md) describes the argument. The two doors give the same answer to the same mistake; the only difference is which
setting the space holds.

**The UPDATE routes answer both questions too.** An update response carries `warnings` when there is
something to say, with the schema violations (in a `warn`-mode space) and the unknown-field rows in the same
array — an edit is told about a schema violation exactly as a create is.

**Both kinds of row are bounded, because the keys are the caller's.** At most **20** schema rows come back, each quoting
a property name cut at 256 characters and a string `value` bounded and escaped, with `"warningsTruncated": true` when
rows were left out; at most **10** unknown fields get a row, in the order the body carries them, and one last row says
how many more there were. A property key the record's type does not declare is a schema row like any other, and the
rows of the record's inline `edges` are in the same array, each naming its edge (`edges[1].properties.k`). See
[Property keys a type does not declare](06a-schema-api.md#property-keys-a-type-does-not-declare).

Their accepted-field lists differ from the creates', which is worth knowing before you copy one:
`deleteFields` is an update field, and `id` is a path parameter rather than a body key.

**Constraints**: `id` optional — a **UUID v4** naming an **existing** record to update. It is not a way to choose an id: identity is server-generated, so an id that matches nothing is ignored rather than adopted, and the record is created with a fresh one. Anything that is not a UUID v4 is a `400`. To carry your own reference, put it in `name` or `description`. See [Retry Safety](#retry-safety). **Constraints**: `fact` max 50 000 chars. `type` optional string — stored on the document and validated against the space's `typeSchemas.fact` allowlist when set. `tags` must be an array of strings. `description` optional string. `properties` optional object; property values should be a string, number, or boolean (unlike the ENTITY endpoints, the fact/edge/chrono write paths don't reject non-primitive values at the API layer — schema validation is the gate when the space defines the property). Every entity door does reject them: create, `PATCH`, `bulk` and both MCP tools, with one message. See [What a PATCH does to tags and properties](04f-write-semantics.md#what-a-patch-does-to-tags-and-properties) for why structure belongs in records and edges. Every id in `linkEntities` must be a UUID v4 **and** name an entity that exists — passing a name, a malformed id, or an id that resolves to nothing returns `400` and stores nothing. The 4.x `entityIds` is refused by name, and the refusal says to send `linkEntities` instead. This is the default; a space can opt out with `meta.strictLinkage: false` (see [Reference integrity](12-admin-api.md#reference-integrity)). `ttlDays` optional — see [Record Expiry (TTL)](04f-write-semantics.md#record-expiry-ttl). `waitForEmbedding` optional boolean — see below.

#### Catching a near-duplicate at write time (`checkDuplicates`, `checkContradictions`)

A write can tell you it looks like something you already have, before you have two of them:

```json
{ "fact": "Deploys are frozen on Fridays after 14:00 UTC", "checkDuplicates": true }
```

```json
{ "_id": "…", "fact": "…",
  "similar": [ { "_id": "…", "type": "fact", "score": 0.94, "summary": "Deploys freeze Friday 14:00 UTC" } ] }
```

Available on `POST …/facts`, `POST …/entities` and `POST …/chrono`, with the same meaning as on the MCP
tools.

| field | default on REST | effect |
|---|---|---|
| `checkDuplicates` | `false` | Report existing records that are semantically near-identical, as `similar` (`_id`, `type`, `score`, `summary`). |
| `checkContradictions` | `false` | Report near-neighbours that set the same single-valued property to a DIFFERENT value, as `contradicts`. A different question from redundancy, so it is a separate flag. |
| `dupeThreshold` | `0.92` | Score at or above which a neighbour is reported. Must be between 0 and 1. |

- **It never blocks the write.** The record is stored either way and the warning rides on the `201`. An agent
  correcting an outdated fact must be able to contradict the record it supersedes — the point is that it is
  told, not that it is stopped.
- **`checkDuplicates` is opt-in here and defaults ON over MCP; `checkContradictions` defaults OFF on
  BOTH doors.** The asymmetry is deliberate: the check implies `waitForEmbedding`, because it needs the vector
  before the insert so the new record cannot match itself. On REST — which is also how a fleet imports
  thousands of records — defaulting it on would make every integration pay the embedding model synchronously
  without asking.
- **`recall` is not a substitute**, and the scores show why: the same pair can score **0.94** on this
  check and **0.896** on recall, while unrelated topical neighbours sit at 0.845. No recall threshold
  separates the true near-duplicate from the coincidences, and the two scales are not interchangeable.
- `GET /api/duplicates` is the background scanner's review queue, not an on-demand similarity search — it
  lists what a scheduled sweep has already found.

A non-boolean flag (or a `dupeThreshold` outside 0–1) is a `400`, never a coercion: `"false"` is truthy, and
a hygiene check that silently turns itself off is worse than one that was never asked for.

#### When does a fact become searchable? (`waitForEmbedding`)

**By `recall`, at once.** The write stores the record and hands the embedding to a background queue, so the
write does not pay the model's latency. A worker embeds it immediately afterwards, and a failure retries with
backoff rather than being final.

A `recall` made before that lands still finds the record by its text and meaning: recall reads the records
written in the last few minutes (`DUPE_FRESH_WINDOW_MS`, 180 s by default) straight from the collection, and a
record that shares words with the query and is still waiting for its embedding is embedded during the recall, from
the same text the queue will embed, and ranked by that real similarity. It comes back with the score it will have
once the queue has run, so it sits where it will sit later, and the records that already hold vectors keep their
scores and order. At most `RECALL_FRESH_EMBED_CAP` such records (8 by default) are embedded per space and recall,
the ones sharing the most of the query's words first, and each text's vector is kept for the window, so recalling
the same record again costs no model call. If the embedder fails during the recall, the record is left out of that
answer (never given a made-up score) and the next recall tries again. A record that shares no word with the query
is found once its embedding lands, normally milliseconds later.

Two things still need the vector stored: `similar` (it starts from a record's own vector), and the duplicate check
of a **later** save, which compares against stored vectors only. A record saved with `suppressEmbeddings` is never
embedded, and recall keeps it out of the semantic ranking as before.

Send `"waitForEmbedding": true` when one of those matters:

```json
{ "fact": "Kubernetes pods are ephemeral by design", "waitForEmbedding": true }
```

| | `waitForEmbedding: false` (default) | `waitForEmbedding: true` |
|---|---|---|
| write latency | does not include the model | includes the model |
| found by `recall` when the call returns | yes, by its text (embedded during the recall) | yes |
| vector stored when the call returns (`similar`, a later save's duplicate check) | not yet | yes |
| embedder unavailable | write **succeeds**; the queue retries | write **fails** |

Use it when you will call `similar` on what you just wrote, when a sibling written next must be caught by its
duplicate check, or when a record that cannot be embedded should be a visible error rather than a background
repair. `checkDuplicates` and `checkContradictions` imply it — a duplicate check needs the vector before the
insert so the new record cannot match itself.

**A `PATCH` re-embeds through the same queue**, and always — you do not have to work out whether the fields
you sent were the ones the vector is built from. The record keeps its previous vector until the worker
catches up, which is a moment later; unlike a create, an updated record is never *absent* from `recall` in
the meantime, it is briefly ranked on its previous text. **If the embed then fails** (the embedder is down), the
previous vector is dropped rather than kept: it describes text the record no longer holds. Until a retry succeeds
the record is found by its current words and not ranked by meaning. A job that could not reach the embedder keeps its
attempts and waits, so `list_embed_jobs` shows it `pending` with `transientFailures` rising and `lastError` beginning
`Could not reach embedding endpoint`; a job whose failure a retry cannot fix is shown `failed`.
**A rebuild (a reindex's job) is the one exception to dropping the vector:** while the text is unchanged it keeps a stored vector made
under the embedding settings in force (model, vector width, prefix scheme) however the job ends, and any other vector while the job will
be tried again, dropping that one on the job's last try; it drops the vector at once when the embedder refuses the record as too large,
and at once when the text changed; see the reindex paragraph of the Brain user guide.
Its matched text is the current text on every path, embedded, suppressed or failed, so text you removed stops
matching at once.

That is deliberate and it is the correctness argument, not a convenience: the worker rebuilds the text from
the record **as stored**, so it sees every concurrent edit. An update that computed the vector itself could
only build it from the record as that request read it — so two clients editing different fields would both
succeed, lose nothing, and still leave the stored vector describing a record that exists nowhere. `PATCH`
does not take `waitForEmbedding`; if you need the new vector before you search, poll the record or re-read it.

---

### Write & read semantics

Expiry, stamp integrity, `PATCH` semantics for `tags` and `properties`, optimistic concurrency,
what a read never sends, retiring a record from semantic search, and partial updates with
`deleteFields` are in **[Write & Read Semantics](04f-write-semantics.md)** — they apply to every
brain record, not only to facts.

**A record's `seq` is its version, and a list's default order is not by it.** An edit stores a higher `seq` than the one it read, and an edit whose read version moved
meanwhile reads again and writes above it, up to three times; an edit that still finds the record moved on its third try is `409` `write_race_lost` (`{ "error", "code", "id" }`) on every route and tool that edits a record, a file's record included, with nothing written: send it again, which is the end of the retry. An edit sent with `If-Match` gets one try. A file upload that loses that race has written nothing either: the stored file keeps its old bytes. The version may jump by up to 100,000 after a server start or a restore, so only compare versions and never reason about the gap. A write whose next version would pass the ceiling is `409` `record_version_at_ceiling` on every create, update, delete and merge
route and tool, with nothing written. Every brain list (facts, entities, edges, chrono, `query`) defaults to **landing order**, the order records arrived on this instance,
newest first; `sort` and `dir` choose another and `skip` pages through whichever is used ([Write & Read Semantics](04f-write-semantics.md#optimistic-concurrency-if-match)).

### Read one fact by id

There is no `GET .../facts/:id` (removed in 5.0 — port reads to `filter`). One record is a predicate over
one collection, so it is `filter`:

```http
POST /api/filter
Content-Type: application/json

{ "space": "work", "collection": "facts", "filter": { "_id": "8f3c…" }, "limit": 1 }
```

**A record that is not there is `200` with `results: []`, not `404`** — branch on `results.length`. The
reasoning, and the `$in` form for a set of ids, are in
[Read one entity, or a set of them, by id](04b-graph-api.md).

**Response** `200`: `results` holds the full `FactDoc` (same shape as the write response).

> **What a stored record carries beyond the fields you wrote.** A read by id or a list returns the
> document as stored, minus the embedding vector, `deliveredBy` and an edge's write guard — which, as
> everywhere else, are never returned and cannot be requested by projection or read by a filter. Four of the remaining fields are the system's rather than yours:
>
> | field | what it is |
> |---|---|
> | `seq` | The sync counter, and the value to send as `If-Match` on a conditional write. Useful, not internal |
> | `matchedText` | The exact text this record's vector was built from. Derived from the fields above it, and for a file chunk it is the heading plus the passage — so the passage a SECOND time |
> | `embeddingModel` | Which model produced the vector. Identical for every record in a space |
> | `schemaFingerprint` | The fingerprint of the schema this record **conformed to when it was written here or when it arrived** (the current one is what GET meta and `space_meta` answer; an older one is a [schema version](06a-schema-api.md#schema-versions)). A fact, entity, edge or chrono entry only; absent when no checked write here left the record conforming since 6.6 and it did not arrive with a valid stamp |
>
> **`schemaFingerprint` is the server's claim, and it is kept true.** A create or update whose record fully conforms to the
> schema it was checked against is stamped with that schema's fingerprint, and the write's answer carries it. Every write
> that leaves the record unchecked or not conforming removes it: an update that leaves a violation (a `warn` or `off` space
> lets one through), an update whose record moved under it before it landed, the redaction of a chrono entry's content
> (it removes `description`, which a rule may read), the relink of an edge onto new ends (a merge), and, on every edge
> that names it as an end, a change of an entity's type (the edge was judged against the old type). A sync arrival
> keeps the stamp its writer gave it: that is the writer's claim, not checked here. A `schemaFingerprint` sent in a write
> body is ignored (not named as an unknown field, not stored), and `deleteFields` refuses it by name. Recall hits withhold it.
>
> **`matchedText` and `embeddingModel` are withheld by DEFAULT here** — `matchedText` is the passage a
> second time, on the read most likely to be made in bulk. Send `includeDiagnostics: true` to get them
> back — the same name `recall` uses, as a body field on `filter`.
>
> **`seq` comes back, always, and that is deliberate rather than an oversight.** `recall` withholds it along
> with the other two, but here it is the `If-Match` value: dropping it would remove the conditional-write
> path, which costs more than the bytes are worth. So the two doors withhold a *different* set by one field,
> on purpose.
>
> The structured [`POST /api/filter`](04d-brain-ops-api.md#structured-query-read-only) route accepts a
> `projection`, which is the way to bound a read to named fields.

---

### List facts

There is no `GET .../facts` (removed in 5.0 — port lists to `filter`). Listing a collection is one shape for
all of them — a predicate, a page, and the same envelope whichever collection you name:

```http
POST /api/filter
Content-Type: application/json

{ "space": "work", "collection": "facts", "limit": 100, "skip": 0 }
```

Every parameter the removed list route took, `filter` takes: `tag`, `type`, `description`, `properties`, `search`,
`entityName`, `sort`, `dir`, `limit`, `skip`. They are documented once, with what each refuses, in
[the filter body](04d-brain-ops-api.md). Two differences worth knowing before you port a caller:

| | the route | `filter` |
|---|---|---|
| a fact linked to an entity ID | `?entity=<id>` | a `filter` over `links` — `{ "to": "<id>", "fromKind": "fact" }` — whose `from` ids are the facts. A connection is its own record, so it is not a predicate over the fact. When a NAME will do, `entityName` still answers in one call |
| the page size | default 100, hard max 500 | `limit`, default 200 and no maximum |

**Compare your running sum against `total` and stop.** That is what `total` is for. Page with `skip`:
`filter`'s body is strictly allowlisted, so `offset` is a `400` that names `skip` rather than a silently
ignored key.

Through a **personal view** the page is computed over the merged set of the members the view read, not per member, so `skip`
means the same thing it does on a plain space. `skip + limit` is bounded there — a deep page needs that many
rows from every member — and exceeding the bound is a `400` naming the ceiling.

**`limit` has no maximum, and what is READ is bounded instead.** On a single space the rows are taken off the
database cursor only until they are twice the answer budget (`maxChars` / `maxBytes`), and the answer is trimmed
to the budget with `truncated: true` and `nextSkip` — so `limit: 1000000` costs one budget's worth of reading, not
the collection. Page on with `nextSkip`; compare against `total` to know when you are done.

---

> **A malformed optional field is REFUSED, not dropped.** Sending `"description": 12345` or
> `"properties": "not-an-object"` answers `400`, on a create as on a `PATCH`. The `warnings` array still reports only
> keys the server does not recognise — a known key with a wrong value is an error, not a warning.
>
> **`PATCH` enforces every value rule its `POST` enforces.** The 50 000-character limit on `fact`, the
> array-of-strings rules, the plain-object rule for `properties`, and the 0–1 bound on an edge `weight` and
> a chrono `confidence` all apply to both doors. What a create still demands and an update does not is that
> a field be PRESENT.

### Delete a Fact

```http
DELETE /api/brain/spaces/:spaceId/facts/:id
```

**Response** `204`, or `409` when something still points at it and the space has
`strictLinkage` on. The body carries `error`, `blocking` (what refused it) and
`references` (everything pointing at it). A chrono entry or a file LINKED to this fact blocks the delete; clear the link first (`linkFacts: []` on the referring record, or `DELETE .../links/:id`).

> **Changed in 4.0:** a linked chrono entry or file blocks this delete, so a script that deleted such a fact
> on an older version now gets `409` — clear the link first. With `strictLinkage` off it always succeeds.

**The edges that name the fact.** With `strictLinkage` on, an edge that names it at either end blocks the delete like a link does. With it
off, and when the fact expires, those edges go with it: each one this instance wrote is removed with a tombstone and, for a delete somebody
made, an `edge.deleted` webhook. An edge another instance wrote stays.

Deleting a record deletes its **forks** too: the versions sync kept when a peer wrote it differently at the same version (they carry `forkOf` naming it).
Each goes behind a tombstone of its own, for facts, entities, chrono entries and edges alike, and the entity delete preview counts them (`forks`). A
fork alone is deleted by its own id, like any record.

### Forks: list them and keep one side

Two copies of a record that carry one version and different bodies are both kept: the second as a **fork** of the first (its `forkOf` names the
first, its **parent**), rather than one silently replacing the other. Facts, entities, chrono entries and edges fork; links and files do not. A fork
row is an unresolved version: an update, a relabel, a save by its id or a merge naming it is `409` `fork_row_read_only`. Two routes read and settle
forks; the same two capabilities are the MCP tools `list_forks` and `resolve_fork`, with these parameters and these refusals.

```http
GET /api/brain/spaces/:spaceId/forks?kind=entity&limit=25&skip=0
```

`kind` is `fact`, `entity`, `chrono` or `edge`, and optional (every kind when omitted). `limit` runs from 1 to 200 (default 25) and a value outside that
is `400 limit must be an integer from 1 to 200`, not a smaller page; `skip` is a non-negative integer. Newest first (landing order, across kinds).

**Response** `200` `{ forks, total, skip, limit, counts, kinds, maxForksPerRecord }`. `total` counts the forks of the kind asked. `counts` holds every
kind's count whatever `kind` asked, and `counts.resolvedElsewhere` per kind how many of them another instance already resolved. `kinds` gives, per kind,
the `fields` two versions are compared by and the `mainField` shown word by word. `maxForksPerRecord` is how many forks one record may hold: a record at
that many drops the next differing copy (logged and counted), so resolve one before another version can be kept. Each row of `forks`:

| Field | |
|---|---|
| `kind`, `forkId`, `parentId` | the kind and the two records |
| `space` | the space the fork lives in, the one a resolve names. Through a personal view the list reads every member you may read and merges them, so this names the member |
| `fork`, `parent` | each version as a reader compares them: `_id`, the kind's body fields, `author`, `createdAt`, `updatedAt`, `seq`. `parent` is `null` and `orphaned` is `true` when the parent is gone |
| `edgeCount`, `linkCount` | the edges (either end) and links (either side) that point at the fork: a resolve moves them to the parent (`0` for an edge) |
| `siblings` | how many forks the parent holds, this one included |
| `resolvedElsewhere` | the other instances that resolved THEIR copy, each `{ by, byLabel?, at, proven, via?, viaLabel?, kept }`; `kept` is `original`, `this version` or `not yet known`. `byLabel` and `viaLabel` are the names this instance knows those instances under (its own label, a member of one of its networks, or the label stamped on one of the row's versions), absent for an instance it does not know. Empty when none |
| `fromName`, `toName` | an edge fork's endpoint names, as the edges list gives them (`fromName`/`toName`); absent for another kind and for an end that is gone |

```http
POST /api/brain/spaces/:spaceId/forks/:forkId/resolve
Content-Type: application/json

{ "kind": "entity", "keep": "fork", "ifMatchSeq": 12, "ifMatchParentSeq": 9 }
```

All five parameters are required: `kind`, the `forkId` in the path, `keep`, and both versions as listed (`ifMatchSeq` is the fork's `seq`,
`ifMatchParentSeq` the parent's; send `0` for an orphaned fork, and only then). `keep` is `"fork"` (the fork's whole body replaces the parent's) or
`"parent"` (the parent's stays). Either way:

- the **parent is written as a new edit of its own**, with a version above both the parent's and the fork's, so a peer holding either one takes this as the newer;
- **this instance's copy of the fork is deleted** behind a tombstone this instance issues, with any fork of the same body under another id. A peer applies that
  tombstone only where its deletion rules accept it (the fork's author's own, on a mesh); every other instance keeps its copy, lists it as resolved elsewhere,
  and its own user decides it with the same call;
- every **edge and link that pointed at the fork points at the parent** instead (one the parent already has is not duplicated, and an edge is re-keyed onto the id its new endpoints
  derive, unless another edge still holds that id: then it keeps its own).

For an orphan, `keep: "parent"` lets the deletion stand (the fork goes as an ordinary delete) and `keep: "fork"` makes the fork the record (an edge is
re-keyed onto the id its identity derives). The parent is written first, so a failure part-way leaves the fork stored and the same call resolves it again.

**Response** `200` `{ resolved: true, kind, keep, forkId, parentId, parent, edgesRepointed, linksRepointed, siblingsRemoved }`, `parent` being the stored
parent without its vector (`null` when an orphan's deletion stood). Refused: `400` for a missing parameter (`Invalid arguments for 'resolve_fork': (arguments):
missing required property '<name>'`, the MCP validator's words on both doors), a `keep` that is neither side, or `ifMatchParentSeq: 0` while the parent is
stored; `404` for an id that is not stored; `409` for a record that is not a fork, a fork whose id does not derive from its parent, or a fork or parent that
changed since it was listed (list again); `422` when the record type's schema refuses the body that would be kept (the schema's own sentence; the kept body is judged as the kind's own update judges its patch, so a violation the parent already had is not the keep's, and nothing is written); and the write refusals of an ordinary edit (`record_version_at_ceiling`). The audit entry `fork.resolve` records
the kind, the side kept, both ids, the mark the fork carried and both bodies. A token needs `knowledge: read` to list and `knowledge: write` to resolve.
Both are audited (`fork.list` as a read, `fork.resolve` naming the fork).

---

### The whole graph cloud in one read

```http
GET /api/brain/spaces/:spaceId/graph-cloud
If-None-Match: "<revision>"
```

Every entity of a space, or of your own personal view, and every edge between two of them, in one compact answer: what the Graph tab draws. The
records are the ones `filter` returns for the same space or view; the answer only spells them more compactly. `knowledge: read`, the global rate
limit. REST only for now (`help` lists it under `restOnly`); an agent reads the same records and edges through `filter`.

**Response** `200` `{ space, revision, members, memberRecords, ids, names, types, type, labels, edges, edgeLabel, edgesLeftOut }`:

| Field | |
|---|---|
| `members`, `memberRecords` | the spaces read (the space, or the view's members you may read) and how many records each gave; the records of a member follow those of the member before it |
| `ids`, `names` | one entry per record, in the same order |
| `types`, `type` | the type table, and each record's index into it (a record with no type has the empty type) |
| `labels`, `edges`, `edgeLabel` | the label table; `edges` as flat pairs of record indexes (edge `e` runs from `edges[2e]` to `edges[2e+1]`), and each edge's index into `labels` |
| `edgesLeftOut` | how many edges were left out because an end is not one of the records: a fact, a chrono entry, a file, or an entity outside the read |
| `revision` | the `ETag`, quoted: equal revisions, equal answers. A write or arrival of an entity or an edge, and a delete of one, changes it; a write of any other record does not. Empty while a write is still landing in the space: that answer has no revision `ETag` and is `Cache-Control: no-store`, so do not cache or key on it, and ask again |

Send the revision back in `If-None-Match` and an unchanged space answers `304` with no body; the revision costs a count of the entities and of the
edges per space, so a `304` is cheap but not free. `If-None-Match` takes a list, the `*` form, and a weak tag (`W/"<revision>"`) compared by its value.
Both the `200` and the `304` carry `Cache-Control: private, no-cache`: a cache may keep the answer but asks again each time, and a shared cache keeps none. An edge with an end that is a fact, a chrono entry or a file is left out even when that record has an
entity's id, and an edge's ends are looked up in the space the edge was written in. A space of more than 250 000 entities or 1 000 000 edges is refused
(`400`, never with a revision), never cut.

#### Every record kind: `kinds=all`

```http
GET /api/brain/spaces/:spaceId/graph-cloud?kinds=all
GET /api/brain/spaces/:spaceId/graph-cloud?kinds=all&all=1
```

Opt in with `kinds=all` and the answer holds the facts, chrono entries and files beside the entities, and the links as lines of their own. Without it
the answer and its refusals are exactly the ones above, so a client written for them keeps working. The fields it adds:

| Field | |
|---|---|
| `kinds` | `["entity", "fact", "chrono", "file"]`, the order the counts below use |
| `memberKindRecords` | four counts per member, member after member: the records of a member come kind by kind in `kinds` order, and `memberRecords` is still the sum of its four |
| `names` | an entity's name, a fact's text, a chrono entry's title, a file's path, cut to its first 160 characters (code points); the record itself holds the whole text. A record that is not an entity has the empty type |
| `links`, `linkLabel` | the links whose two ends are records of the answer, as flat pairs of record indexes like `edges`, each with its class label (`fact.entityIds`, `chrono.memoryIds`, ...) as an index into `labels` |
| `cut` | absent when nothing was cut; otherwise `{ records: { shown, total, byKind }, edges: { shown, total } }`, `byKind` one `{ shown, total }` per kind in `kinds` order |

Files are the space's live files, as the file listing shows them, and only for a token that may read the space's files (`files: read`); for any other
token the file count is 0 and no path is sent. An end of an edge or a link is a record of the kind it names, so an edge to a fact is drawn to the fact
even when an entity has the same id, and `edgesLeftOut` counts only the lines whose end is no record of the answer (missing, or a kind you may not read).
The revision moves on a write to any of the space's records (entities, edges, facts, chrono entries, files, links), a delete included. For a token that may
not read a space's files the revision holds a fixed marker for that space's files instead of their top and count, so no write of a file moves it, no count of
files reaches it, and it is never the revision a token that reads them is given. `cut.edges.total` counts the lines of the cloud this token reads: a link
from a file it may not read is not one of them. A record deleted between the count and the read is counted as cut once; the next read corrects it.

Over 250 000 records or 1 000 000 lines the answer is **cut**, never refused, and `cut` says how much: entities are kept first, then facts, chrono
entries and files, each kind spread over the view's members in order; edges and links are kept only between records that are shown, edges first, and
the rest are counted in `cut.edges`. Ask again with `all=1` (only with `kinds=all`) to raise the ceilings to 1 000 000 records and 2 000 000 lines,
with a deadline of 60 seconds and at most 48 000 000 characters of names together; past them the answer is cut again. A token runs one `all=1` read
at a time and the instance two: another is answered `503` with `Retry-After` (seconds). A read whose client disconnects stops.

A read stopped by its deadline (10 seconds, 60 with `all=1`) while it reads records or lines answers what it read, as a cut: `cut` holds the totals counted before
the first record was read, and the lines it did not reach are counted in `cut.edges` when the store can count them in a few seconds more. A deadline that passes
while the records are still being counted leaves no total to say what was cut, so that read is answered `503` as any read the store cannot finish.
A read the deadline stopped always carries `cut`, even when the count of the lines it did not reach could not finish (those lines are then left out of `cut.edges.total`),
and is answered `Cache-Control: no-store` with no revision `ETag`: what it shows depends on the load of that moment, so it is never kept under a revision. The same count
of a read the line ceiling stopped, when it cannot finish, leaves its lines out of `cut.edges.total` and is answered `200` with `cut`, never `503`.

---

### Import RDF

`POST /api/brain/spaces/:spaceId/import/rdf` (MCP `import_rdf`) writes the records an RDF document states, all or nothing: every statement is checked by the planners these routes use before anything is written, and a strict space refuses the whole file for one statement it cannot hold. A subject under the space's own base updates its stored record; every other subject is a new record with an id this instance mints. `knowledge: write`, for a dry run too. The parameters, the report and its status route are in [Exports → RDF import](06f-exports.md#rdf-import).

---

### Empty a space

```http
POST /api/delete_space_data
Content-Type: application/json

{ "space": "work", "confirm": true, "types": ["facts", "chrono"] }
```

`types` is a subset of `facts`, `entities`, `edges`, `chrono`, `files`, `links`. **Omit it and every type goes** — an
omitted `types` is not a safe default. A partial wipe clears only the tombstones and review findings
belonging to the types you named.

**Response** `200` `{ "ok": true, "text": "The answer is in data…", "data": { "facts": 12, "entities": 3, ... } }` — the
[tool-door envelope](16-mcp.md#the-same-tools-over-plain-http), because this path IS the `delete_space_data`
tool. Zeroes mean the space was already empty, not that anything refused.

`data.status` says what the call came to. `"wiped"`: the data is gone from this instance, and `data.deleted` holds the counts (a repeat carries `repeated: true` and no counts). Where a network carries the space, the proposer's own yes decided it (a club, a publisher, or the only member), so the wipe ran in this call and `data.rounds` lists the rounds that passed. A pub/sub subscriber wipes its own copy only, with `refills: true`, and it refills from its publisher at the next sync. `"vote_pending"`: no round has passed; nothing is wiped here yet, and `data.rounds` lists the open votes. Each member is wiped when a round passes there, and a single veto stops it there. `"passed"` with `queued: true`: a round passed and its change is still running, or is owed and retried at `data.retryAt`. Do not repeat the call. If this instance's change failed during the call, the answer is `ok: false` with `data.status: "passed"`, `data.rounds`, and `data.code: "space_act_failed"` (or the store's `503` code); do not retry, because the instance retries the change itself. A wipe no vote decided (a space in no network, or a pub/sub subscriber's own copy) is not a vote: when it outlasts the answer budget the answer is `data.queued: true` (with `data.retryAt` when it is owed) and when it failed during the call it is `ok: false` with `data.code: "space_act_failed"`, both with no `data.status` and no `data.rounds`; the change is retried automatically, and the space's `actPending` shows it. A repeat of the call while its vote is open or its change is applying answers that round with `data.repeated: true`. Throttled to 5 calls a minute per
token **on both doors**, and answered on a view id as a missing space (`404`) — name member spaces individually.

`confirm: true` is required. The act is irreversible: no undo, no trash.

**On a space that belongs to a network, the wipe is a vote.** Emptying a shared space is a governed act:
a round opens in every network holding the space, this instance votes yes, and the wipe happens on every
member when a round passes — one veto stops it. On a club or pub/sub network, or where this instance is the only member, this instance's own yes passes the round and the wipe runs in the same request: the reply is `200` with `data.status: "wiped"`. Otherwise the reply is still `200`, with
`data.status: "vote_pending"` and the open rounds (`data.rounds`, each `{ "networkId", "networkLabel", "roundId", "round" }` with `round` as the vote list shows it). **That is the success case** — do not retry it, and do
not read the absence of counts as a failure. Branch on `data.status`, which is the same field MCP returns. A wipe that is running, or retried after a failure, is covered by [Auth and limits](03-auth-and-limits.md) (`409 space_being_wiped`), and a retry of this call while its vote is open answers that vote again. A typed wipe refuses writes of its own types only. If the vote passed and this instance's change failed during the call, the answer is `500` (`503` for a store outage) with `data.status: "passed"` and `data.rounds`: do not retry, the instance retries the change itself. A wipe no vote decided answers the same failure without `data.status` or `data.rounds`. See [Space Deletion and Wipe](06c-space-deletion-and-wipe-api.md).

> **Changed in 5.0:** the per-collection bulk `DELETE` routes, which answered `{ deleted: <count> }`, are
> gone — port to this route with `types[]`. It is the `delete_space_data` tool: same arguments, same answer.

---

### Live Change Stream (Server-Sent Events)

```http
GET /api/brain/spaces/:spaceId/events
```

A [Server-Sent Events](https://developer.mozilla.org/docs/Web/API/Server-sent_events) stream that emits
one message per brain mutation in the space, so a UI can refresh live instead of polling. Each message:

```text
data: {"event":"fact.created","id":"a1b2c3d4-..."}
```

`event` is the change type (`fact.created` / `entity.updated` / `edge.deleted` / `chrono.created` / …,
or `bulk.write` for a batch); `id` is the affected record's ID when applicable. Comments (`:\n\n`) are
sent on connect and every 30 s as a keep-alive.

- **Auth:** space-scoped; read-only tokens may subscribe. A browser `EventSource` cannot set an
  `Authorization` header, and a raw token in the URL leaks into logs/history — so authenticate with a
  **single-use ticket**: `POST /api/brain/spaces/:id/events/ticket` with the normal `Authorization`
  header returns `{ ticket, expiresInMs }`; open the stream with `?ticket=<ticket>`. The ticket is
  single-use (mint a fresh one per connect, including reconnects), expires in ~60 s, and is bound to this
  space's stream. A non-browser client that can set headers should just use `Authorization` directly.
- **Scope:** events fire for writes made through the REST and MCP APIs on this instance. Changes applied
  by the **sync engine** — records pulled or pushed from a peer, and the bytes of a file a peer pushed or this
  instance pulled — are not emitted here: no webhook fires for them either. They appear on the next load.
- **Bounds:** at most **200** streams of this kind are open at once, instance-wide; the next is a `503` with
  `Retry-After`. A reader more than **256 KiB** behind is disconnected rather than buffered for. Reconnect with a
  FRESH ticket (the old one is spent) and re-read — every message means "something changed, re-read", so the
  re-read restores anything the gap missed. The Brain page does exactly this. A directory delete is one event
  per file it removed (`file.deleted`, as for a single file), so a directory of many files is a burst a slow reader
  can fall behind: reconnect and re-read.

```js
// Browser: mint a single-use ticket (token stays in the header), then open the stream with it.
const { ticket } = await fetch(`/api/brain/spaces/${space}/events/ticket`, {
  method: 'POST', headers: { Authorization: `Bearer ${token}` },
}).then((r) => r.json());
const es = new EventSource(`/api/brain/spaces/${space}/events?ticket=${encodeURIComponent(ticket)}`);
es.onmessage = (e) => { const { event, id } = JSON.parse(e.data); /* refresh the affected view */ };
// On es.onerror, mint a new ticket before reconnecting — the old one is already spent.
```

---

### Sorting (all brain list endpoints)

There are no `GET` list endpoints: a collection is read with
[`POST /api/filter`](04d-brain-ops-api.md#structured-query-read-only), and that is where sorting lives. It
takes `sort` and `dir` (`asc` / `desc`, default `desc`). The sort is applied server-side **before** paging,
so it orders the whole result, not only the page you fetch.

The sortable fields are fixed per collection; an unrecognized field is a `400` naming the allowed ones,
never a silent fall-back to the default order:

| Collection | Sortable fields |
|------------|-----------------|
| entities | `createdAt`, `name`, `type` |
| edges | `createdAt`, `label`, `from`, `to`, `type`, `weight` |
| facts | `createdAt`, `type` |
| chrono | `createdAt`, `title`, `startsAt`, `endsAt`, `status`, `type` |
| files | `createdAt`, `updatedAt`, `path` |

Beside these, `properties.<q>` sorts by a property a type marks as a quantity in a space the call reads, compared in its usual unit
([Filtering and sorting by a quantity](06g-languages-and-quantities.md#filtering-and-sorting-by-a-quantity)). In either direction, records
without the sorted field come last.

Records with the same value of the sorted field come in landing order (below), in the same direction: with `dir=desc` the one that
landed most recently first, with `asc` the earliest. Each sortable field, the type field (`label` on edges) and an exact tag
(`filter: { "tags": "release" }`) are served without sorting the collection, so such a page costs about the same on a large space as on a
small one. A substring convenience (`tag`, `description`, `properties`, `search`), a quantity sort, and a sort combined with an equality
filter read further: they cost more as the space grows, bounded by the list read deadline.

With no `sort`, results come in **landing order**: the record that most recently landed on THIS instance first, whoever wrote it and at whatever version, so a record a peer delivered an hour ago is at the top after a sync (a list ordered by version would bury it). It is the same default on every Brain list, on REST and MCP alike, and it is a total order, so `skip` pages through it without a row drifting between pages. The position it orders by is this instance's own: no answer carries it, and no `sort` can name it.

### Freetext search (`?search=`)

`filter` takes a `search` argument that matches a **case-insensitive substring** of the record's text
fields, applied server-side before paging (so it spans the whole set, like sort). The value is a
**literal** — regex metacharacters are escaped, so `a.b` matches the three characters `a.b`, not "a, any
char, b". It is refused on `links`, which has no text of its own.

| Collection | Searched fields |
|------------|-----------------|
| entities | `name`, `description` |
| edges | `label`, `description` |
| facts | `fact`, `description` |
| chrono | `title`, `description` |
| files | `path`, `description` |

For an exact match use a predicate instead: `filter: { name: ... }` for an entity, or the `path` argument
for a file, normalised the same way (see [the filter body](04d-brain-ops-api.md)).

---

---
