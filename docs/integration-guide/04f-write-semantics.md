# Brain API — Write & Read Semantics

> Part of the [Ythril Integration Guide](../integration-guide.md).

How a brain record behaves when you write it, update it and read it back: expiry, stamp integrity, what a
`PATCH` does to `tags` and `properties`, optimistic concurrency, what a read never sends, retiring a record
from semantic search, partial updates with `deleteFields`, and the codes every schema violation carries.

**These rules are not about facts.** They apply to entities, edges and chrono entries the same way. The
endpoints themselves are in
[Brain API](04-brain-api.md), [Entities, Edges & Graph](04b-graph-api.md) and [Chrono](04c-chrono-api.md).

---

## Write & read semantics

### Record Expiry (TTL)

Any record — fact, entity, edge, or chrono entry — can be given an expiry after which it is
**deleted automatically**. Deletion runs through the normal delete path, so it writes a tombstone that
propagates over sync: an expired record cannot resurrect from a peer (which a raw MongoDB TTL index,
deleting below the application, would allow). A peer applies it under the sync deletion rule: to the records the
sweeping instance wrote, and, below an upstream, to the records that upstream relayed ([details](../sync-protocol.md#tombstone-deletion-authorisation)).

Two ways to set it, both usable together:

- **Per-record** — send `ttlDays` on any write (create or update):
  - `ttlDays > 0` → the record expires that many days after the write (integer, max `36500` ≈ 100 years).
  - `ttlDays: 0` or `ttlDays: null` → the record **never** expires, overriding any space default.
  - `ttlDays` omitted → the space's auto-TTL default is applied **only if the record has no expiry yet**
    (an existing expiry is never silently re-slid by an unrelated edit).
  - A present-but-invalid `ttlDays` (negative, non-integer, out of range) is rejected with `400`.
- **Space-wide default** — set `recordTtlDays` on the space (`PATCH /api/spaces/:id`, or the Danger Zone in the
  space's settings). Every new or updated record in that space that doesn't specify its own `ttlDays` expires
  after that many days. It takes **one window per kind of record** — see
  [The space tier is five windows](#the-space-tier-is-five-windows).

```json
{ "fact": "Temporary scratch note", "ttlDays": 7 }
```

The expiry surfaces as `_expireAt` (an ISO timestamp) on the record — **not `expiresAt`**, which is a different field on different things (a token, a recall graph download, a file-meta thumbnail) and is never present on a brain record. Reading back the wrong one returns nothing whether the expiry was set or not, so a working `ttlDays` looks broken. The sweep runs periodically on every
instance; expiry is eventual (granularity is days), not to-the-second. A `ttlDays`-only update (no other
fields) is a valid write — use it to set, extend, or clear an existing record's expiry.

**The sweep is paced, and a record it cannot delete does not hold up the rest.** It runs every **5 minutes** and deletes up to **500** records per collection per cycle, so a backlog (a policy switched on over old history) drains over several cycles rather than in one burst. A record whose delete fails is skipped for the cycle and the sweep carries on with the ones behind it; the cycle then reports it once, with how many records failed, in the server log and in `ythril_housekeeping_records_failed_total` ([Setup API](11-setup-api.md)), and the next cycle tries it again. A cycle looks at no more than **2000** distinct records per collection, so beyond that many records that keep failing the rest wait for the next cycle, and the log says so. A space whose database operations time out ends its own sweep for the cycle and is reported; the other spaces are swept ([Background jobs](11-setup-api.md#background-jobs-and-the-spaces-they-walk)).

`ttlDays` is accepted on the **MCP** write tools as well (`save_fact`, `update_fact`, `save_entity`,
`update_entity`, `save_edge`, `update_edge`, `save_chrono`, `update_chrono`, `write_file`) and per item in
`save_bulk` / `POST /bulk`, with the same semantics — so agents can set an expiry directly.

**Files** carry TTL too: pass `ttlDays` as a **query parameter** on the upload — `POST /api/files/:spaceId?path=…&ttlDays=30`
(a query param so it works for raw-binary bodies) — or the `ttlDays` field on the MCP `write_file` tool. The
expiry is stamped on the file's metadata record; when it lapses, the sweep runs the **full file delete**
(the blob, its embedding chunks, conversion artifacts and any queued job — not just the record), the same as
`DELETE /api/files/:spaceId`. The space-wide `recordTtlDays` default applies to uploads that omit `ttlDays`.

#### Per-type retention — `record > schema > space`

A space-wide TTL is the wrong axis for a space that mixes telemetry with knowledge. Deploy `event`s are
content-free by design, so they cluster tightly and **displace real answers in recall**; `health-snapshot` and
`metrics-snapshot` records exist to be trended, and a 90-day cap is one quarter with no year-over-year. One
number cannot serve both.

Retention therefore resolves in three tiers:

| tier | where | reaches |
|---|---|---|
| **record** | `ttlDays` on the write | that one record. Wins outright; `0`/`null` means never expire |
| **schema** | `typeSchemas.<collection>.<type>.retention` | every record of that type, in any of the four typed collections |
| **space** | `recordTtlDays` | everything else of that KIND, including records with no type at all — one window per kind, see below |

The middle tier lives **on the type**, beside `namingPattern` and `propertySchemas`, because retention is a
per-type rule and that is where the per-type rules already are:

```json
{
  "meta": {
    "typeSchemas": {
      "chrono": {
        "event":            { "retention": { "days": 90, "contentDays": 14 } },
        "health-snapshot":  { "retention": { "days": 3650 } }
      },
      "entity": {
        "ticket":  { "retention": { "days": 365 } },
        "roadmap": { "retention": { "days": 3650 } }
      }
    }
  }
}
```

> **There is no per-type retention map on the space object** (no `chronoRetention`): a per-type window is
> configured in one place. Use `typeSchemas.<collection>.<type>.retention`.

#### The space tier is five windows

`recordTtlDays` takes **one window per kind of record**, because a space does not hold one kind of thing. A
`tickets` space holds ticket *entities* that must outlive their status-change *chronos*; an `alerts` space holds
durable `alert-rule` entities beside `episode` chronos that are pure telemetry. The schema tier cannot express
either — it keys on a type *name*, and this is about a whole collection.

```json
{ "recordTtlDays": { "entity": null, "fact": null, "edge": null, "chrono": 90, "file": 30 } }
```

| | |
|---|---|
| buckets | `entity`, `fact`, `edge`, `chrono`, `file` — **five**, because files share this tier: they have no type, so the schema tier cannot reach them, and they are the largest and most obviously disposable of the five |
| a bucket set to `0` or `null` | no window for that kind. Same as absent — there is no tier above the space for a bucket to inherit from |
| **a partial object MERGES** | `{"chrono":90}` sets chrono and leaves the other four alone. **This is the opposite of the `typeSchemas` rule**, where a named type is replaced wholesale — there the value is a whole definition you are holding, here each bucket is one independent number |
| a bare number | the **legacy shape**, accepted forever, and it means all five. It also *replaces* a stored object: someone sending `90` means all five, and merging that would invent an intent they did not express |
| all five cleared | stored as no retention at all, so `{}`-vs-absent is never a distinction you have to reason about. An object mentioning **no** bucket is rejected with `400` — it would make "clear everything" and "change nothing" the same request |

No migration is needed for a space that set the scalar: it is read as all five buckets, permanently.

Two tiers per type, the same shape the audit log uses for its change payloads:

| field | effect |
|---|---|
| `contentDays` | **Chrono only.** The recallable part goes — `description`, `matchedText`, the embedding and `embeddingModel` — and `contentRedacted: true` is set with `contentRedactedAt`. The record stays and **so does `properties`**: it goes semantically silent while remaining queryable by field. Rejected on other collections rather than silently ignored. |
| `days` | The record is deleted, through the normal delete path, so it tombstones and propagates to peers. |

**Why `properties` survives redaction:** the thing that displaces knowledge in recall is the *vector*, plus the
free text that produced it. `properties` is structured, small, and reachable only by an explicit field query, and
for a telemetry record it is often the entire value — an alert episode's `alertname` / `fingerprint` /
`notifyCount` / `outcome` is what the record is *for*. Removing it bought nothing this feature exists to buy. If
you want the structured data gone too, that is what `days` is.

Rules worth knowing before you configure it:

- **A per-record `ttlDays` still wins**, including `0`/`null` for "never expire". Someone said what they wanted
  for that record.
- **A type with only `contentDays`** still deletes on that collection's `recordTtlDays` window. Setting a content
  window means "redact sooner", not "exempt from deletion".
- **A `contentDays` at or past the delete window is ignored**, because it could never fire, and a policy that
  silently does nothing is worse than a rejected one.
- **It applies to records you already have.** A background pass stamps existing records from **their own
  `createdAt`**, not from when you enabled the policy — so switching it on prunes the backlog rather than
  granting everything a fresh full window. It never re-slides an expiry a record already has, so a deliberate
  per-record `ttlDays` is safe from it, and the first time it reaches a space+type it logs one `info` line
  naming the window: a dormant policy that starts deleting records should say so.
  - **This is the schema tier only.** Changing the space-wide `recordTtlDays` does *not* reach back over records
    written before the change — that would start deleting history on every space that has ever set one.
- The schema lives in space meta, so this tier is **governed and replicated**: in a network the policy is agreed
  and each instance then expires its own copy locally, and the tombstones converge.
- **A type defined by `$ref` has no window.** A schema-library entry cannot carry `retention` — its schema
  rejects the field, because one entry is referenced by any number of spaces and a delete policy is not a
  property of the shape. Resolve the `$ref` to an inline definition first, or use the space-wide default.
- Set the space-wide number in **Settings → Spaces → Danger Zone**; set a type's window on the type, in the
  **Schema** tab, beside its naming pattern and property rules. Both are editable in the UI — the delete window
  on any type, and the content window on chrono types, where the editor also refuses a content window that
  could never fire.

---

### Stamp integrity — when a record's own timestamp disagrees with the server's

A record may carry its own idea of when it happened, as a property: `stampedAt`, `postedAt`, or whatever your convention
is. That value comes from the author, and **an estimated timestamp looks exactly like a measured one once it is written
down**. The server holds a number the author did not supply — `createdAt` — so it can compare the two, and you cannot.

On create, if the record carries one of the configured stamp properties and it disagrees with `createdAt` beyond the
space's threshold, the record gets a `stampSkew` field:

```json
{
  "property": "postedAt",
  "stamp": "2026-08-09T0942Z",
  "skewMs": -28800000,
  "thresholdMs": 2400000
}
```

`skewMs` is **signed**: negative means the author's stamp is *earlier* than the write. `stamp` is quoted back exactly as
sent, because the point is that it looked right. `thresholdMs` is what it was judged against, so a record read years later
still says what the rule was at the time.

**It is a warning, never a refusal.** The record is stored exactly as sent. A legitimately backdated record is a normal
thing — a historical import, a backfilled document — and what is being reported is a wrong number, not a corrupt record.

**The field is set only when the threshold is exceeded.** Absence means agreed, or unstamped, or not checked. That makes
presence the signal, and this the whole integrity check:

```http
POST /api/filter
{ "collection": "facts", "filter": { "stampSkew": { "$exists": true } } }
```

The compact form `2026-08-09T0942Z` — no colon, no seconds — is parsed, as are ordinary ISO 8601, an explicit offset, and
epoch seconds or milliseconds. A property that is not a timestamp at all is **not checked** rather than reported as skew.

#### Configuring it, per space

In the space's `meta`, written by `PATCH /api/spaces/:id`, `schema_update` and `save_space` (the settings page has no
control for it):

```json
{ "meta": { "stampSkew": { "warnMinutes": 40, "properties": ["stampedAt", "postedAt"] } } }
```

| Field | Default | Meaning |
|---|---|---|
| `warnMinutes` | `40` | Warn beyond this much disagreement. **`0` disables the check** — it does *not* mean "warn on any difference", because a caller's stamp and the server's clock never agree to the millisecond |
| `properties` | `["stampedAt", "postedAt"]` | Which properties to check, in order. The **first one that parses** decides; naming your own **replaces** the defaults rather than adding to them |

The object is **replaced whole**: a field you leave out is gone, so send both when you change one. Writing it needs
`schema` `write` (`warnMinutes: 0` switches the check off, so the audit log records that number on `space.update`),
and on a space in a network it travels with the schema to every member — one on the release before this one refuses a
layer carrying it, which the write answers as a `warnings` row naming the members behind
([Network Schema Layers](06a-schema-api.md#what-a-schema-write-answers-on-a-space-in-more-than-one-network)). Before
5.7.0 the key was documented here and refused by the body, so a `PATCH` of it answered `400`.

---

### What a `PATCH` does to `tags` and `properties`

**`properties` MERGE on every record type.** A patch that names one key keeps the others — the stored map with
your keys laid over it, one level deep. This is the same rule as an upsert and the same rule a converged retry
follows, so there is one thing to know across facts, entities, edges and chrono entries.

**`tags` differ by type, deliberately:**

| Endpoint / tool | `properties` | `tags` |
|---|---|---|
| `PATCH .../entities/:id`, `update_entity` | merge | **union** with the stored tags |
| `PATCH .../edges/:id`, `update_edge` | merge | **union** with the stored tags |
| `PATCH .../facts/:id`, `update_fact` | merge | **replaces** the stored tags |
| `PATCH .../chrono/:id`, `update_chrono` | merge | **replaces** the stored tags |

**A `PATCH` can change a record's CONNECTIONS too.** The connection fields are accepted on the update verb of every door
that accepts them on create, on both surfaces, each for the kinds the record can link to: an entity takes `edges` only,
a fact `linkEntities` and `edges`, a chrono entry `linkEntities`, `linkFacts` and `edges`, and file metadata
`linkEntities`, `linkFacts` and `linkChronos`. `linkFiles` is taken by no record write; a link to a file is made on the
file. A connection field a record does not take is an unknown field. They mean exactly what they mean on a create:

| field | on a `PATCH` |
|---|---|
| `linkEntities` and its siblings | **REPLACES** the links of that kind. `[]` detaches them all; a kind you do not name is untouched |
| `edges` | **UPSERTS** each one. An edge you do not name is left alone; there is no list here that removes one |

A body carrying only a connection field is a valid patch. Change a record's links this way rather than by
deleting and re-creating it, which costs the record its id and its history.

**A reference written while its entity is deleted or merged is taken back (`strictLinkage` spaces).** A write checks that an edge's entity ends and a link's
target exist, and a delete or merge of that entity can commit between the check and the write; no write conflict is reported, because the two touch different
documents. So each side checks again after its own write: an edge whose entity is gone is refused `409` `endpoint_removed`, a link written as part of a record is
taken back with a `link_target_removed` warning (a link written on its own is refused `409` with the same code), and the delete or merge settles what landed
against the entity meanwhile. A **delete** takes back only rows THIS instance wrote that landed once the delete began (older rows are left, and a peer's rows are
never removed by it); a **merge** moves what landed against the absorbed entity to the survivor, as the merge itself moves every other edge of it, a peer's
included (written as a new local version that replicates, and a colliding duplicate removed with its tombstone), and moves nothing past the merge's own bound of
relinks. A write whose edge or link a merge moved is not refused: it is written, on the survivor, and only a row that was actually taken back is refused or
reported. See [Upsert an Edge](04b-graph-api.md#upsert-an-edge) and [Links](04g-links-api.md).

**An edge follows a file that moves, and goes with a fact, chrono entry or file that is deleted.** `strictLinkage` changes neither for a
file; for a fact or a chrono entry it refuses the delete while an edge names it, so only one that expires takes its edges there. A move gives an edge this instance wrote a new id, because an edge's id is made of its ends (it keeps the old one only where another record already holds the new one); a delete removes only the edges this
instance wrote. See [Files](05-files-api.md#a-file-is-identified-by-its-path-and-that-is-the-one-record-type-where-it-is).

**A connection the write cannot honour changes nothing — the other fields of the patch included.** An `edges` entry
the space's schema refuses, or on a `strictLinkage` space whose far end names nothing (of any kind), answers `422`
with the `schema_violation` body and `field` naming the entry (`edges[0].to`); a `link*` id that names nothing, or a
malformed one, answers `400` with `{ "error" }`. The order is: a record that does not exist is `404`, then the
refusal, then an `If-Match` mismatch `412`. A create answers the schema refusal `400` instead of `422`
([A refused connection writes nothing](04-brain-api.md#a-refused-connection-writes-nothing)).

**What is not a refusal is a failure after the record was written.** The patch's fields are stored first and its
connections after, so the store failing in between answers with that failure's status and `written` at the top level
of the body, never retryable (`retryable: false`) and with no `Retry-After`; `written` is `{ kind, id, edges }`. The
status follows the cause's class — `422` for a schema refusal that only showed up after the record landed, `400` for a
reference, `409` for a conflict, `503` or `500` for the store — and a refusal cause adds `refusal`, its words. Do not send the patch again as if nothing happened: `written.edges` lists what landed, and an `edges` entry
sent again is upserted, not duplicated. An MCP tool carries the same object in `structuredContent`, and
`POST /api/<tool>` under `data`.

**Removing a key is `deleteFields`' job, never an absence.** Omitting a property does not delete it, and sending
an empty `properties: {}` is a no-op rather than a wipe. If you need a key gone, name it:
`deleteFields: ["properties.oldKey"]`.

**A property value is a string, a number or a boolean — and on an entity that is enforced, on every door.**
`POST .../entities`, `PATCH .../entities/:id`, `POST .../bulk` and both MCP entity tools all refuse a nested
object or an array with **`properties` values must be string, number, or boolean**. The merge is one level
deep, so there is no level below it for a structure to live in.

**Structure belongs in records and edges, not in a property bag.** A nested value in a property is usually a
graph in the wrong place, and the reason is not the API's — it is that a property bag cannot be improved a
piece at a time. Storing the phases of a plan as one nested value means rewriting the whole value to change
one phase; storing each phase as a record with scalar properties, linked to what it belongs to, means editing
the phase. The second shape is also the one `graph_traverse`, `space_meta`'s `actualSchema` and the
backlink scans can see at all.

> **Stored data is not rewritten.** A nested property value already on a record stays there until you remove
> it with `deleteFields: ["properties.theKey"]`.
>
> **Changed in 2.4.1:** fact and chrono `PATCH`es merge `properties` instead of replacing the map — if you
> relied on the replace to clear keys, switch to `deleteFields`.

### Updating by id: use PATCH

`PATCH` is the update verb for every brain record type, without exception. Posting to a record **id** is a
**404** for all four.

| type | update by id | POST-as-update |
|---|---|---|
| fact | `PATCH .../facts/:id` | **no** (404) |
| entity | `PATCH .../entities/:id` | no — but a collection POST with a matching `id` upserts |
| edge | `PATCH .../edges/:id` | no — a collection POST upserts on `(from, to, label)` and `validFrom` when set |
| chrono | `PATCH .../chrono/:id` | **no** (404) — see below |

**Removed in 3.0: `POST .../chrono/:id`** — send `PATCH .../chrono/:id` instead; the body is the same shape.

To make creates idempotent by retrying, send a client-supplied UUID v4 in the **collection** POST body: it
converges on the same record, for every type (see [Retry Safety](04-brain-api.md#retry-safety)).

**What moving a flow onto `PATCH` changes:**

| | the removed `POST .../chrono/:id` | `PATCH .../chrono/:id` |
|---|---|---|
| property validation | **none** — the `type` allowlist was the whole of it | full, the same as every other type |
| audit snapshot | **none** | stores before **and** after, so the change appears in the audit trail |

If a `PATCH` refuses a record the removed route accepted, that record is outside the space's schema.

### Optimistic concurrency (`If-Match`)

Brain-record `PATCH`es are last-write-wins by default. Two clients that read the same record, edit the
**same field**, and both save produce one silent loser: their value disappears with a `200` and no trace.
(Editing *different* fields is safe — a `PATCH` only writes the fields you send, and the record's search
vector is rebuilt from the record as **stored**, so a concurrent edit to another field cannot leave the two
disagreeing.)

To make your write conditional, send back the `seq` you read as an `If-Match` header:

```http
PATCH /api/brain/spaces/research/entities/8f2c…
If-Match: 41
```

If that record's `seq` has moved, nothing is written and you get **412 Precondition Failed**:

```json
{
  "error": "This entity has changed since you read it. Re-read it and re-apply your change.",
  "currentSeq": 46
}
```

`currentSeq` is read at the moment of the failure, so it is the value to retry with. If it is **absent**,
the record was deleted rather than changed — the message says so.

Notes:

- **The header is optional.** Omit it and the write proceeds unconditionally.
- **All four record types**, on the `PATCH` route: `facts`, `entities`, `edges`, `chrono`.
- **`seq` is on every record** and is returned by every read. It is the record's **version**: a local write stores
  a `seq` above the one it read for the record, and above any deletion this instance holds for its id, so the version
  of one record only goes up on one instance. It is drawn from a per-space counter, so consecutive writes to one
  record will not give you `1, 2, 3`: echo back what you read, compare, and do not reason about the gaps. The first write
  of a space after the server starts or a restore ends can raise the counter by up to 100,000 (the instance keeps a version mark in
  `config.json` that a restart, a restore onto an empty database or a wipe continues from), so a record's `seq` may jump
  by that much between two edits. Only compare versions; never add to one, check it for a step or derive a count from it.
- **A write without `If-Match` is conditional all the same, on the version it read.** If the stored version moved between its
  read and its store (a peer's copy arrived), it reads the record again and writes above what it now finds, up to three
  times; after the third miss on a record that is still there it answers `409` `write_race_lost` on REST and MCP alike, with nothing
  written: `{ "error": "…", "code": "write_race_lost", "id": "<the record>" }`. Retry it. A file upload (one request, chunked, or MCP `write_file`)
  that loses the race has written nothing either: the stored file keeps its old bytes, which its record still describes. With `If-Match` there is one try: the version
  you named, and a miss is the `412` above.
- **A version above the ceiling is refused, never wrapped.** A record whose next version would pass
  2^50 minus 2^40 is `409` `record_version_at_ceiling` on REST and MCP alike, with nothing written:
  `{ "error": "…", "code": "record_version_at_ceiling", "id": "<the record>" }`. A merge that would stamp such a record is refused
  whole, and a bulk row answers the same `code` on its own row.
- Bare (`41`), quoted (`"41"`) and weak (`W/"41"`) forms are all accepted, as is `*`, which asks only that
  the record still exist.
- **A value that is not a `seq` — `If-Match: abc` — is a `400`, never ignored.** Silently dropping an
  unparseable precondition would leave you believing your write was protected when it was not.
- **The check is part of the write**, not a read before it. There is no window between the two in which
  another writer can land.
- **MCP has no equivalent**, and this is a property of the transport rather than an oversight: MCP tools
  take arguments, not headers, so there is nothing for an `If-Match` to travel in. Agents that need a
  conditional write should use the REST route.
- **File-metadata records are not covered**, and say so. They do carry a `seq`, but it advances only on an
  AUTHORED write: a change to a record's derived fields — the excerpt a conversion produced, a processing
  state — leaves the number where it was. So it does not identify every version of the row, and a precondition
  on it would pass over an edit you have not seen. `PATCH /api/brain/spaces/:spaceId/files` therefore
  **refuses** an `If-Match` with a `400` rather than accepting and dropping it. Its search vector is still rebuilt from the record as stored, through the same background
  queue as everything else, so a concurrent edit cannot leave the record and its vector disagreeing — you
  simply cannot make *this* write conditional.

The same header, in the same spellings, is honoured on space-meta writes against `meta.version` — see the
[Spaces API](06-spaces-api.md).

#### A converging create never overwrites a concurrent write

The create endpoints (`POST /facts`, `/entities`, `/chrono`, `/edges`, their MCP `save_*` tools, and every item
of a bulk write) protect a converge without being asked. A create that names an existing record by `id` — or an
edge whose identity is already stored — is decided against the record as it was read, and lands only if nobody
changed it in between. If somebody did, the write is decided again against what the record now says, so the
other write's change is kept and merged rather than overwritten.

Losing that race a second time answers **409** on both doors (on MCP, the tool result is an error with status
`409`), with nothing written:

```json
{ "error": "the fact '3f2b1c9e-…' was changed by another write, or the space's schema was saved, while this one was being applied; nothing was written — retry it" }
```

It takes a record under continuous concurrent writes to see it. Resending the same request is the remedy. On a
bulk write the same case is an item error with that reason, and the rest of the batch is written — except what
hangs off that record: its own `edges`, and a top-level edge with an end at it, are not written either, and each
says it depends on an item of this request that was not written, carrying that reason.

**A functional create that loses a race is decided again, and refused.** An edge under a `functional` label in a
`strict` space is subject to the same re-decision. Two writers that both find the subject free cannot both store an
edge: the one that loses is decided again against what the winner wrote and refused with the ordinary `functional`
violation, the one a write made afterwards gets, with nothing written. Only a writer that keeps losing, because
the subject keeps changing under it, answers `409` as above. Writing the same edge twice is not a loss — both writers
converge on the one edge. This holds for open-ended edges: only edges whose periods overlap count against each other, and the race guard sits on an edge with no `validUntil` only. Two concurrent writes of overlapping closed periods (each with a `validUntil`) are held by the write-time count alone, so both can land when each counted before the other stored; `validate-schema` reports the overlap afterwards.

**An `inverseFunctional` label holds one edge per object, the same way.** `owns` with `inverseFunctional: true` lets a
pet have one owner: a second `X owns Fluffy` (or a row stored under the inverse name, `Fluffy ownedBy X`) is refused in
`strict` with `inverse_functional` (`label`, `count`; field `inverseFunctional`), reported in `warn`, and two writers
racing into one object are decided as above, the loser refused (`ythril_inverse_functional_race_lost_total`). The
merge, the dry run and arrivals report it as they report `functional`; an arrival is recorded, never refused.

**A symmetric `functional` label holds one edge per end.** `marriedTo` (symmetric, functional): after
`Bob marriedTo Mia`, a write of `Ann marriedTo Bob` is refused at Bob. Two writers racing `Ann marriedTo Bob` and
`Bob marriedTo Cid` in a `strict` space, each finding Bob free, are decided as above: one is stored, the other refused
`functional` (`ythril_functional_race_lost_total`); the two directions of one marriage converge and lose no race. This
holds this instance's own writers: an edge that arrives from a sync peer, a merge or an import is stored and reported, as
for every functional label. A label declared symmetric and functional while edges are already stored holds those edges
by the count until each is written again; a label that stops being either one refuses nothing more at its other end.

**A converge keeps the previous lexical text until its embedding job runs.** Rewriting an existing fact, entity, chrono entry or edge
by its id (or its triplet) without `waitForEmbedding` stores the new content and queues a job, and the record keeps the
vector **and the lexical text of its previous content** until that job has run, so the two always describe the same words
(the job told them apart by that text, and a new text beside an old vector made it conclude the record was already embedded and never
re-embed it). That is the window an update and a peer's arrival already have, a few seconds on a live worker. A record whose job could
not be queued is found by [`POST /api/spaces/:id/reembed`](06-spaces-api.md#re-embed-backfill), which queues an updated record as well as one with no vector.

### The period an edge holds for

An edge can say when the relationship holds: `validFrom` and `validUntil`, on `POST /api/brain/spaces/:spaceId/edges` and
`PATCH /api/brain/spaces/:spaceId/edges/:id`, MCP
`save_edge` and `update_edge`, `save_bulk` (top-level edges and edges inside an item) and the `edges` written with a record. Both are optional;
an absent bound is open, so an edge with neither holds always, as every edge did before.

**The forms.** A year (`2021`), a month (`2021-03`), a day (`2021-03-15`), or a date-time with its offset (`2021-03-15T09:30:00+01:00`,
seconds and fraction optional), years 0000 to 9999. A date-time without an offset is refused: it is local time somewhere. Each bound is stored as
one UTC instant in the fixed-width form `YYYY-MM-DDTHH:mm:ss.sssZ`, and the precision you sent is not kept (`2021-03` reads back as
`2021-03-01T00:00:00.000Z`).

**Half-open.** The period is `[validFrom, validUntil)`: it holds from `validFrom`, inclusive, up to `validUntil`, exclusive. A date without a time
names the whole of that year, month or day, so a date-only `validUntil` is stored as the first instant **after** it: `validUntil: "2023"` holds
through 31 December 2023 and is stored as `2024-01-01T00:00:00.000Z`. `validFrom: "2020", validUntil: "2023"` is the four years 2020 to 2023.

**Refusals.** A bound that is not one of the forms is refused (`400`, the sentence names the field; MCP an error with the same sentence). A
period that holds for no instant, `validFrom` at or after `validUntil`, is refused naming both, also when one of the two is the stored edge's: a
`PATCH` or a converging `save_edge` that sets `validUntil` before the stored `validFrom` writes nothing. In `save_bulk` the item is refused with that
reason and the rest of the batch is written.

**Changing and clearing.** A bound you send replaces the stored one; a bound you omit is kept. `deleteFields: ["validUntil"]` (or `validFrom`)
removes it, which opens the period on that side. A bound sent and named in `deleteFields` in one request is removed, as for every field (the deletion wins).

**Two periods are two edges.** `validFrom` is part of the edge's identity when set: Ada at Acme from 2020 to 2022 and again from 2024 are two edges
with two ids, and neither write lands on the other. So a `save_edge` (or a bulk or inline edge) lands on a stored edge only when it names the same
start, or both name none: to close the 2024 period, send `validFrom: "2024"` with the `validUntil`. A different start, or none, is another edge; a
converging write cannot remove the stored start (`400`). A `PATCH` / `update_edge` that changes or removes `validFrom` moves the edge onto the id
its new start derives, as a new `label` does: the old id gets a tombstone and the answer carries the new id; an edge another instance wrote is
changed in place. An edge with no start keeps the id it always had. The other shape is yours to choose too: one edge for the relationship, with
an edge per period hung off it (any number of edges may start at an edge); nothing refuses it, and our own writers (ingest, extraction) write
two edges.

**Not retention.** `ttlDays` and the retention windows decide how long the RECORD is kept; the period says when the RELATIONSHIP was true. An
edge whose period ended is a true record about the past (where Ada worked in 2021) and stays until its retention says otherwise. The period is
replicated and counted in the space hash like any other field you write ([Sync API](09-sync-api.md)).

#### An edge read at a moment

A walk ([`POST /traverse`](04b-graph-api.md#traverse-graph), MCP `graph_traverse`) and [recall's expansion](04h-graph-augmented-recall.md)
follow only the edges whose period holds at their moment, so `Ada works_at Acme` from 2020 to 2023 is reached with `asOf: "2021"` and not with
`asOf: "2024"`:

- `asOf` — one instant, in the forms a bound takes (`2021`, `2021-03`, `2021-03-15`, or a date-time with its offset); a date names its first
  instant. An edge holds when it started by then and has not yet ended.
- `validBetween: [from, until]` — the edges whose period overlaps the window `[from, until)`. The end reads as an edge's own end does, so
  `["2024", "2025"]` is the whole of 2024 and 2025.
- Neither: **now**, read once at the start of the call. A relationship that has ended, or not begun, is not followed: a past employer is not
  answered as a current one. The answer says which instant that was (`asOf` on a walk, `traverseAsOf` on `recall` and `similar`): send it
  back when you page (`skip`), so every page reads one moment.
- `validity: "any"` — every edge, whatever its period.

An edge with no period always holds. A value that is no instant, `asOf` beside `validBetween`, a window that holds no instant (its end read as the first instant after it, so `["2024", "2024"]` is the whole of 2024 and `["2025", "2024"]` is refused), and
`validity: "any"` beside either are each a `400` naming the field. The period is applied inside each hop's edge read, so a walk at a moment
sends the same reads as one without. [`filter`](04d-brain-ops-api.md#structured-query-read-only) takes `asOf` and `validBetween` on `edges`
only, and answers every edge when you name neither: it is the literal read.

### An edge written under an inverse name is stored as the declared edge

One relationship is one stored edge. When an edge label declares `inverseOf` (`owns` declares `inverseOf: "ownedBy"`), an
edge written under the inverse name is stored as the declared edge: `Fluffy ownedBy Mia` is stored as `Mia owns Fluffy`,
its ends swapped, their `fromKind`/`toKind` swapped with them, and its id the one `Mia owns Fluffy` has. Writing it again,
in either spelling, lands on that one edge. A label declared `symmetric` (`marriedTo`) works the same way backwards: once
`Mia marriedTo Bob` is stored, a write of `Bob marriedTo Mia` lands on it; the first write's direction is the one kept.

A relationship can already be stored under another spelling than the one you write: a row saved as `Fluffy ownedBy Mia` before `owns` declared its
inverse is **kept as stored**, and a write of `Mia owns Fluffy` (or of `Fluffy ownedBy Mia`) lands on that row instead of storing a second edge. The
same holds for a relabel (`409 edge_identity_taken` when the relationship it would become is already stored, in any spelling), a merge (the
survivor's edge and the absorbed one are one relationship, so the absorbed one is dropped), and a SPARQL Update or an RDF import (a statement in
either spelling is the stored edge). A functional label counts such a legacy row against its declared subject.

Two writers racing the two directions of a symmetric label on one instance (`save_edge Mia marriedTo Bob` and `Bob marriedTo Mia` at the same
moment) store one edge: the instance holds the pair under a local guard, and the loser is re-planned onto the winner. Two *different instances*
writing the two directions at the same moment, before either has synced, each store one, so after syncing the two peers hold both directions;
the guard is local to an instance and is never replicated. Delete the extra one.

This holds on every door that creates an edge: `POST /edges` and MCP `save_edge`, the `edges` of a bulk write and of
its items, the inline `edges` of an entity, fact or chrono write, RDF import and SPARQL update. Nothing is refused for
the inverse name, in any `validationMode`. The rules are those of the declared edge: `owns`'s `endpoints` judge
`Mia owns Fluffy` (a `Person` to a `Pet`), and a `functional` label counts an inverse write against the declared
subject, so under a functional `keeps` with `inverseOf: "keptBy"`, `Rex keptBy Mia` is a second edge kept by Mia.

A sub-label or an equivalent label (`subLabelOf`, `equivalentLabel`, [06h](06h-edge-label-readings.md#sub-labels-and-equivalent-labels))
is a relationship of its own, unlike an inverse name: where `owns` declares `subLabelOf: ["relatedTo"]`, a write of `Mia relatedTo Fluffy`
beside a stored `Mia owns Fluffy` stores a second edge, and `functional` and `inverseFunctional` count each label's own edges. Only reads
widen: a walk or a SPARQL pattern of `relatedTo` finds the `owns` edge too.

The answer says what it did, with the label and ends as you sent them:

```json
{ "_id": "a9b72daf-…", "from": "<Mia>", "to": "<Fluffy>", "label": "owns", "normalisedFrom": { "label": "ownedBy", "from": "<Fluffy>", "to": "<Mia>" } }
```

`POST /edges` and MCP `save_edge` carry `normalisedFrom` beside the edge. A bulk write answers a `normalised` list, present only when an
edge was normalised: `{ "type": "edge", "index": 0, "normalisedFrom": … }` for a top-level edge, and the item's
`type` and `index` with the edge's own `edge` index for an item's inline edge. A record write with inline `edges`
(an entity, fact or chrono entry, created or updated, REST or MCP) answers `normalised: [{ "edge": 1, "normalisedFrom": … }]`
the same way, present only when an inline edge was normalised.

A chrono entry of a bulk write whose date was stored in another form than you sent has a row in the same list, with each such date as you sent it:
`{ "type": "chrono", "index": 2, "normalisedFrom": { "startsAt": "24.12.2026" } }` ([The dates of an entry](04c-chrono-api.md#the-dates-of-an-entry)).

`PATCH /edges/:id` (and MCP `update_edge`) with `label` set to an inverse name moves the edge onto the declared one: patching a stored
`Mia owns Fluffy` to `label: "ownedBy"` stores `Fluffy owns Mia`, and the answer carries `normalisedFrom` with the label you asked. A patch that does not name a label keeps the edge as
stored. An edge that arrives from a peer under an inverse name is stored as the peer sent it.

### What a read never sends, and what you can drop

**The embedding vector is never returned — by any endpoint, on either door, and there is no parameter that
asks for it.** `POST /api/filter` merges a mandatory exclusion into whatever projection you send and strips an
explicit `"embedding": 1` out of it, so the vector cannot be opted back in; every read of a record collection
projects it out before the document leaves the database. If you have been hunting for a flag to switch it off,
this is why you could not find one. **`deliveredBy` and an edge's write guards (`_functionalGuard`, `_symmetricGuard`,
`_inverseFunctionalGuard`, `_bothEndsGuard`) are withheld the same way**: the first names the peer that delivered a record, the others are
this instance's own locks on an edge's ends, so no read, webhook or live-view event carries either, and a `projection` that names one is not
honoured. **A filter that names one is refused**: a predicate naming a withheld field as a field key, or as a
`"$field"` path inside `$expr`, is a `400` naming it, and only `{"<field>": {"$exists": true}}` (or `false`) is
accepted on one. Expression routes that reach a field without a field key (`$$ROOT`, `$$CURRENT`, `$getField`,
`$objectToArray`, `$jsonSchema`) are not refused yet.

The same goes for a record's landing fields: `pos` and `posAtSeq` (where this instance stored it, and the version that position was
taken for) and `writtenHere` (whether this instance wrote it). They are this instance's own and are never returned or projected; a list may be
ordered by `pos` (the default list order is landing order), and no answer carries it.

> **On 3.1.0 or earlier** the per-collection list routes returned every record's vector — use
> `POST /api/filter` with a projection for any bulk read there.

What you *can* control:

| lever | where | what it drops |
|---|---|---|
| `projection` | `POST /api/filter`, **and recall / find-similar** | any field you do not name. On recall it applies recursively, so a `traverse` answer's `_graph` is projected at every depth |
| `includeFileContent: false` | recall, find-similar | file-passage **bodies**, keeping path, heading, chunk index, tags and properties |
| `includeDiagnostics: false` *(the default)* | recall, find-similar | `matchedText`, `embeddingModel` and `seq` — **recursively**, so a `traverse` answer's `_graph` follows it at every depth. **NOT the per-stage scores** — see below |
| `includeDiagnostics` *(body field, default off)* | `POST /filter` | `matchedText` and `embeddingModel`. **`seq` is NOT dropped here**, unlike on recall: it is the `If-Match` value, and withholding it would take away conditional writes. Send `includeDiagnostics: true` to get the two fields back |

A projection is worth reaching for rather than skipping: a bare query over a dozen records with full
descriptions and properties is the cheapest way to overrun a token budget, and naming the four fields you
actually branch on turns that into a page you can read.

**The per-stage scores always come back on both doors and no parameter removes them — they are the ORDERING.** See [the recall API page](04a-recall-api.md#the-per-stage-scores-are-the-ordering).
**REST and MCP return the same recall content.** The three RECORD fields are off by default on both
(`includeDiagnostics: true` restores them) and the three SCORES are on by default on both.

What still differs is the **shape**, deliberately, because each is natural to its transport: a REST result is
flat — record fields beside `score` — while an MCP result nests them under `record`. The *field set* a caller
can read is identical, at the result level and at every depth of `_graph`, and a gate compares the two.

**Every read takes a projection.** Listing a collection is `POST /filter`, which takes `projection` like every
other read, so there is one answer for every read on this surface.

### Retiring a record from semantic search

`suppressEmbeddings` is a boolean on **all four** record types (`facts`, `entities`, `edges`,
`chrono`), settable on the `PATCH` route and on the matching MCP `update_*` tool:

```http
PATCH /api/brain/spaces/:spaceId/chrono/:id
{ "suppressEmbeddings": true }
```

> **Removed in 4.0: `excludeFromVectorSearch`** — it is refused and not stored; send `suppressEmbeddings`.

It **may be the only field in the request** — retiring a record is a complete edit, not a modifier on some
other change.

**It is implemented as the absence of a vector, not as a query-time filter.** Setting it enqueues an embed
job that unsets the embedding; clearing it enqueues one that computes a fresh embedding. The job handles both
directions, so the flag is enforced once in the store rather than remembered at every call site.

The consequence is worth stating plainly, because it is the reason to choose this over a filter of your own:

| reader | sees a suppressed record? |
|---|---|
| `recall`'s ranked results, `similar`, duplicate/contradiction scans | **no**, and there is no parameter that asks for it back |
| `GET`/`PATCH` by id, `query`, `list`, exports | **yes**, unchanged and complete |
| the `graph_traverse` tool | **yes** |
| **`recall(traverse: n)` — the graph expansion** | **yes** |

That last row is the one people ask about, so it is spelled out rather than folded into "traverse". Recall's
own expansion walks **edges** out of a match: it never consults a vector, so a suppressed record is reached
exactly as it always was and appears in `_graph` like any other neighbour.

**A record retired from ranking is therefore still findable through its relationships.** It stops competing on
meaning; it does not disappear from the graph. That is usually the point — a record that would otherwise crowd
recall stays reachable from the things that reference it.

So an audit that must include retired records has to be a **structured read**, not a recall. If you point a
semantic search at retired records today by applying a filter you control, the flag will not reproduce that
behaviour — it removes the vector the search ranks on, and the result is a quietly shorter answer with no
error. Nothing in the record's own data is lost.

#### One switch, three tiers, one name

`suppressEmbeddings` on a record is the **top tier of one mechanism**, and the space and its type schemas
carry the same setting under the same name. They resolve `record > schema > space` — the same order `ttlDays`
uses — and `brain/suppress-embeddings.ts` is the one place that resolves them:

| tier | where it lives | name |
|---|---|---|
| record | the record itself — **set it on the CREATE**, or later via `PATCH` / an MCP `update_*` tool | `suppressEmbeddings` |
| type | `typeSchemas.<kind>.<type>` on the space meta | `suppressEmbeddings` |
| space | space meta (the Danger Zone in the UI) | `suppressEmbeddings` |

**A create can state it**, on all four record types. Setting it on the create stores the flag, skips the
vector, and **queues no embed job** — so a record that is never meant to be searchable is never searchable,
not even for the moment between a create and an update.

Only `suppressEmbeddings` is read, on create and on update; the old name `excludeFromVectorSearch` is not.

**A record with no vector and no `suppressEmbeddings` of its own is not a bug** — read `GET /api/spaces/:id/meta` before treating it as one, because a tier below
is answering. Files have no type and therefore skip the middle tier entirely: a file is governed by the
record flag or the space setting. **That covers everything derived from the file**: a suppressed file's
conversion passages, and the captions, transcripts and video chunks of its image, audio or video, are stored with
their text (so lexical search finds them) and **no vector** — the embedder is not called, which matters for an
external embedding endpoint — and so are the passages of a file a peer delivered, whose bytes this instance
converts by its own settings. A passage or an extracted image whose parent file is suppressed, or gone, is
suppressed as well.

> **`suppressEmbeddings: false` means *not stated*, not *do embed*.** It falls through to the tiers
> below instead of overriding them, so sending `false` **cannot** re-embed a record whose type or space
> suppresses embedding — the write succeeds, and nothing changes. On a record no other tier suppresses,
> `false` does restore the vector. To un-suppress a whole type or space, clear its `suppressEmbeddings` and
> then run [`POST /api/spaces/:id/reembed`](06-spaces-api.md#re-embed-backfill), because nothing backfills on
> its own. That call also queues a record whose text changed while its job could not be queued (it keeps the vector and the lexical
> text of its previous content, so "has no vector" cannot see it).

### Marking a record as no longer true

A fact you stored is now wrong, and the history matters. `superseded` says so on the record itself:

```json
{ "superseded": true }
```

It is a boolean on **all four** record types (`facts`, `entities`, `edges`, `chrono`), accepted on the
create and on the `PATCH`, and on both doors — `POST /api/brain/spaces/:id/facts`, `save_fact`,
`update_fact` and their siblings all take it. Send it on the create when you already know: an agent that
learns a correction and the claim it replaces in one turn would otherwise write the record, patch it, and
leave a window in which a recall hands back a claim it knows is stale.

**It does not touch the vector.** A superseded record still embeds, still ranks, and comes back from
`recall`, `query`, `list`, `get` and `traverse` carrying `superseded: true`. That is the point: hiding it
would answer *"where does she work?"* by making *"where DID she work?"* unanswerable. Retrieval marks; you
decide what the mark means.

| you want | send |
|---|---|
| this is no longer true, keep it readable | `superseded: true` |
| this should never be RANKED again | `suppressEmbeddings: true` — removes the vector, see above |
| this should be deleted on a schedule | `ttlDays` — a different statement, see Record Expiry |

Only ever read as `true`. `superseded: false` on a create means the same as leaving it out; on a `PATCH`
it clears the mark.

**Say what replaced it with an edge, not with a second field.** Draw a `supersedes` edge from the new
record to the retired one:

```json
POST /api/brain/spaces/work/edges
{ "from": "<new fact id>", "fromKind": "fact", "to": "<old fact id>", "toKind": "fact", "label": "supersedes" }
```

That edge is walked, so `POST /api/brain/spaces/:id/traverse` from either record reaches the other. Leave it
out when nothing replaced the claim — *"she left and has no new job"* is a retirement with no successor, and
that is why the mark and the edge are two things rather than one field holding an id.

**Filtering on it is index-served**, so *"only what is still believed"* costs nothing extra:

```json
POST /api/filter
{ "space": "work", "collection": "facts", "filter": { "superseded": { "$ne": true } } }
```

> **A reviewer resolving a contradiction writes this for you.** `POST /api/contradictions/:id/resolve` with
> `resolution: "superseded"` marks the losing record and draws the `supersedes` edge, for every pair kind that
> can be an edge endpoint. The response carries `markedRecord` so you can tell the mark landed. **The mark does
> not depend on the edge:** when the space's edge schema refuses the `supersedes` edge (a functional label, an
> endpoint rule), the loser is still marked and the finding closed, and `notes` says `linkRefused`; a retry of
> the same choice converges, and a different winner is `409 resolvedOtherwise` — see
> [Contradictions](14-duplicates-and-webhooks.md#notes--what-the-resolve-could-not-do-as-asked).

### Partial Update with deleteFields

**All five** `PATCH` update endpoints — entities, edges, facts, chrono entries and file metadata — accept an optional `deleteFields` array of dot-notation paths. This allows callers to remove specific fields from a document in the same atomic operation as normal property/tag updates.

```http
PATCH /api/brain/spaces/:spaceId/entities/:id
PATCH /api/brain/spaces/:spaceId/edges/:id
PATCH /api/brain/spaces/:spaceId/facts/:id
PATCH /api/brain/spaces/:spaceId/chrono/:id
PATCH /api/brain/spaces/:spaceId/files?path=…
```

> **`properties` MERGE on all five, file metadata included**, and `deleteFields` is how a file property is
> cleared. That holds for a file's **content rewrite** too (`write_file`, `POST /api/write_file`, the upload): the
> `properties` it sends are merged over the stored ones, and `{}` or no `properties` keeps the bag. A caller that resends the whole object gets the same result; one that patches a single key keeps
> what it did not name.
>
> **The lists replace on every type**: `tags`, `linkEntities`, `linkFacts` and `linkChronos` are
> overwritten by what you send. Only `properties` merge. And **patching an edge's `label` changes its `_id`** — see the graph API page, which owns edge identity.
>
> **A file's property VALUES are checked on all four of its doors** — `write_file`, `update_file_meta`,
> `PATCH .../files` and the upload all refuse a nested object or an array.

<!-- markdownlint-disable-next-line MD028 -->

> **On a chrono entry `deleteFields` is the only way to unset anything**: its `properties` merge and an
> absent field means "leave alone".
>
> Chrono's **required** fields — `title`, `startsAt`, `status` — are refused by name, alongside the
> server-owned `id` / `type` / `spaceId` / `createdAt` / `updatedAt` and the schema stamp `schemaFingerprint` (on every record type). A path that cannot be honoured answers
> `400` naming it rather than being accepted and doing nothing, so a delete that silently misses is not a
> state this API can reach. A *property* of the same name (`properties.title`) is an ordinary user key and
> stays deletable.

**Example — delete a property key while adding a new one:**

```json
{
  "properties": { "newKey": "value" },
  "tags": ["current-tag"],
  "deleteFields": [
    "properties.oldKey",
    "properties.anotherStaleKey",
    "description"
  ]
}
```

**Path semantics:**

| Path | Effect |
|------|--------|
| `"properties.oldKey"` | Deletes that key from the `properties` map |
| `"description"` | Deletes the top-level `description` field |
| `"properties"` | Deletes the entire `properties` map (only if the space schema allows it) |
| `"weight"` | Deletes the `weight` field (edges only) |
| `"properties.items.*.stale"` | Wildcard: deletes `stale` from every object inside the `items` array |

**Rules:**

- `deleteFields` is applied **after** the normal merge — so you can add new properties and delete stale ones in the same request.
- **Naming the same field in both halves is allowed, and the deletion wins.** `{"tags": ["a"], "deleteFields": ["tags"]}` stores no tags, because the delete is the later instruction. This follows from the rule above rather than being a separate one.
- **Two spellings of one language are a rename.** `{"properties": {"label@de": "Stuhl"}, "deleteFields": ["properties.label@DE"]}` stores `label@de`: the removal takes every other spelling of that language and leaves the text the request writes.
- Paths targeting non-existent keys are silently ignored (no error).
- System fields (`id`, `_id`, `name`, `type`, `spaceId`, `createdAt`, `updatedAt`) **cannot** be deleted. Attempting to do so returns `400`.
- Paths with empty segments (e.g. `"properties..key"`) are rejected with `400`.
- If the result after `deleteFields` + merge violates a `required: true` property schema in `typeSchemas` (with `validationMode: "strict"`), the request is rejected with `422` listing the missing required keys. No partial mutation occurs.
- **A retype in a `strict` space takes its undeclared keys off with `deleteFields`.** Changing a record's `type` (an
  entity or fact type, a chrono `type`, an edge `label`) onto a type that does not declare a property key the record
  carries *introduces* that key, and the write is refused. The write that goes through names those keys in
  `deleteFields` (`properties.<key>`) and leaves them out of `properties`; a write that holds more than 100 needs two
  saves. The Brain page asks before doing it ("This cannot be undone"), and nothing is removed in `warn` or `off`.
- `deleteFields` can be the **only** parameter in the request body (no other updates needed).
- Omitting `deleteFields` leaves the ordinary merge behaviour.
- **Re-embedding:** deleting any content field (`properties`, `description`, `tags`, `fact`) triggers re-embedding of the affected document. Bulk `deleteFields` updates may incur embedding service latency.

**Response** — same shape as a normal `PATCH` update (`200` with the updated document).

**Error responses:**

| Status | Condition |
|--------|-----------|
| `400` | `deleteFields` is not an array of strings, contains empty strings, or targets a system field |
| `422` | Post-deletion state violates a `required: true` property schema in strict validation mode |

> **⚠️ Warning:** Fields deleted via `deleteFields` are **permanently removed**. Recovery requires audit logs or a backup. The explicit path list design is intentional — accidental data loss requires consciously naming each field to remove.

**MCP tools:** all five — `update_fact`, `update_entity`, `update_edge`, `update_chrono` and
`update_file_meta` — accept a `deleteFields` array with the same semantics.

### A record of a subtype is held to its ancestors

With RDF on, a type that declares `subTypeOf` or `equivalentTo` ([Type Relations](06i-type-relations.md)) is written as its own
definition **and** every ancestor's and equivalent's together: a `Cat` (`subTypeOf: ["Animal"]`) must carry `Animal`'s required
`legs`, gets `Animal`'s defaults, is held to `Animal`'s rules and naming pattern, and may carry `Animal`'s properties without them
being undeclared keys. Every door that writes a record holds it so, in the space's `validationMode`: the record routes,
`save_*` and `update_*`, bulk items, inline `edges`, a merge, an RDF import and a SPARQL update. An arriving record is recorded,
never refused. A `required` row the type inherits names where it comes from: `"inheritedFrom": "Animal"`.

An edge label's `endpoints` naming a type admit its subtypes and equivalents too: `endpoints.from: ["Animal"]` admits a `Cat`.
Declaring a relation rewrites no stored record: the [dry run](06a-schema-api.md#validate-schema-dry-run) lists the stored ones it breaks.

### Schema violation codes

Every schema violation the server reports is a row `{ field, value?, reason, code, params }`: `reason` is the English
sentence it always was, and **`code` and `params` say the same thing for a program**, so a screen words it in its own
language and falls back to `reason` for a code it does not know. The sentence is built from the code and params by one
function, so the two never disagree. A row about an undeclared key also carries `declared`, a rule that could not
judge the record carries `outcome`, and a `required` row a subtype inherits carries `inheritedFrom`, as before ([Schema Validation](06a-schema-api.md#schema-validation)).

It is the same row on every door, REST and MCP alike: a refusal's `introduced`, `preExisting` and `violations`, a write's
`warnings`, a bulk item's `violation` and `warning` ([Bulk Write](04d-brain-ops-api.md#bulk-write)), a merge preview's
endpoint warnings, the dry run's rows ([Validate Schema](06a-schema-api.md#validate-schema-dry-run)), an unconverted
item's `violations` ([Converting Records](06e-converting-records.md)), a push answer's `schemaViolations`, an import's
report and an ingest's `writeErrors`. On MCP it is in `structuredContent`, beside the text.

`params` is a flat object of plain values (a text, a number, a boolean or a list of texts) and holds only what the
sentence says, never the record's value. A list is cut as `declared` is: 50 names, then `…(+N more)`. Where a
violation is a JSON Schema keyword's concept the code is that keyword in lower_snake and the params are named as
[Ajv](https://ajv.js.org/api.html#validation-errors) names that keyword's error params; the rest are Ythril's own
rules. The list is `SCHEMA_VIOLATION_CODES` in
[`server/src/spaces/schema-violation-codes.ts`](https://github.com/ythril-network/Ythril/blob/main/server/src/spaces/schema-violation-codes.ts):

| `code` | `params` | Follows | Example `reason` |
|--------|----------|---------|------------------|
| `type_not_allowed` | `allowlist`, `allowedValues` | Ythril: a kind with declared types admits only those | `not in entityTypes allowlist: person, org` |
| `ref_unresolved` | `entry` | Ythril: a `$ref` to a library entry this instance lacks | `schema library entry 'gone' not found — update or remove this $ref` |
| `naming_pattern` | `type`, `pattern` | Ythril: `namingPattern` on the record's name | `does not match naming pattern for type 'person': ^[A-Z]` |
| `naming_pattern_not_evaluated` | `type`, `pattern` | Ythril: the pattern was not run | `naming pattern for type 'person' not evaluated, so nothing was checked: (a+)+ — …` |
| `endpoint_type` | `label`, `end`, `allowedValues` | Ythril: an edge label's `endpoints` | `'employs' declares its from endpoint as one of: org` |
| `functional` | `label`, `count` | Ythril: a `functional` label | `'employs' is declared functional: one subject may have at most one. 1 other edge(s) …` |
| `inverse_functional` | `label`, `count` | OWL 2 InverseFunctionalObjectProperty | `'owns' is declared inverseFunctional: one object may have at most one. 1 other edge(s) …` |
| `identity_contradiction` | `label`, `other`, `via` | OWL 2 SameIndividual, DifferentIndividuals ([Identity](06i-type-relations.md#identity-sameas-and-differentfrom)) | `'differentFrom' tells apart records a sameAs chain of 3 edge(s) makes one thing (through '…')` |
| `identity_disjoint_types` | `fromType`, `toType`, `disjointOf` | OWL 2 DisjointClasses | `'sameAs' would make one thing of a Employee and a Company, which Person declares disjoint` |
| `identity_not_checked` | `label`, `bound`, `limit` | Ythril: a warning, never a refusal in any mode | `'sameAs' was not checked against the identity edges already held: the walk reached its documents bound of 200; …` |
| `required` | `missingProperty` | JSON Schema `required` | `required property 'id' is missing or empty` |
| `additional_properties` | `additionalProperty` | JSON Schema `additionalProperties: false` | `property 'statuz' is not declared on this type` |
| `type` | `type`, `got` | JSON Schema `type` (`date` is a text) | `expected type 'number', got 'string'` |
| `enum` | `allowedValues` | JSON Schema `enum` | `must be one of: open, closed` |
| `minimum` | `comparison`, `limit` | JSON Schema `minimum` | `must be >= 0` |
| `maximum` | `comparison`, `limit` | JSON Schema `maximum` | `must be <= 150` |
| `pattern` | `pattern` | JSON Schema `pattern` | `does not match pattern: ^[a-z]+$` |
| `pattern_not_evaluated` | `pattern` | Ythril: the pattern was not run | `pattern not evaluated, so nothing was checked: (a+)+ — …` |
| `rule` | `rule`, `message`, `hash` | Ythril: a CEL [rule](06a-schema-api.md#rules) | `A person must be an adult (rule 3f9a1c02)` |
| `rule_not_evaluated` | `rule`, `message`, `hash`, `cause` | Ythril: the rule could not judge the record | `… — could not be evaluated on this record (an evaluation error) (rule 3f9a1c02)` |
| `rule_too_large` | `rule`, `message`, `hash`, `path`, `bound`, `limit` | Ythril: a value the rule reads is over the caps | `… — too large to check: self.properties.a is longer than 10000 characters (rule …)` |
| `link_target_removed` | `entityId` | Ythril: a warning, the linked entity was deleted meanwhile | `link_target_removed: the entity '…' was deleted while this record was written, …` |
| `reference_not_found` | `refField`, `refKind`, `space`, `ids` | Ythril: with `strictLinkage`, an edge end names nothing | ``` `from` references 1 entity ID that does not exist in space 'qa': "…". … ``` |
| `conversion_error` | `errorKind` | Ythril: only on an unconverted item | `TypeError` |
| `unit_not_convertible` | `property`, `unit`, `usualUnit` | UCUM: a quantity's unit is of another kind than its usual unit; refused in every mode ([companion keys](06g-languages-and-quantities.md)) | `m is a length and cannot be compared with kg. Use a weight unit such as g, kg or [lb_av].` |
| `language_tag_invalid` | `key`, `tag` | RFC 5646: a language companion names no valid tag; refused in every mode | `"english" is not a language tag. Use a code such as en or en-GB.` |
| `companion_kind_mismatch` | `key`, `property`, `carries` | product: a companion of the wrong kind for its marked property; refused in every mode | `"weight@g": weight is a quantity; its unit is written as weight@unit.` |
| `language_repeated` | `property`, `language`, `keys` | RFC 5646 (case is not significant): two keys name one language; refused in every mode | `"label@DE" and "label@de" are both label in de; keep one.` |
| `unit_unknown` | `unit`, `reason`, `suggestions` | UCUM: a quantity's unit is no code this instance reads; refused in every mode | `"kilo" is not a UCUM unit. Did you mean kg?` |

`cause` is one of `engine_unavailable`, `type_mismatch`, `evaluation_error`, `not_boolean`; `bound` one of
`characters`, `list`, `map`, `depth`; `end` is `from` or `to`; `comparison` is `>=` or `<=`. The row's place follows
RFC 9457's extension members (a machine-readable member beside the human-readable text), and on MCP a refusal is a
tool result with `isError`, as the MCP specification reports a tool execution error. An unknown-field row
(`code: "unknown_field"`) sits in the same `warnings` list but is about the request body, not the schema, and has no
`params`. **An unconverted item stored before 6.6** has `field` and `reason` only and is listed as it is, without a
`code`: word it by `reason`.
