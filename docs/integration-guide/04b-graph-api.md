# Entities, Edges & Graph

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Entities, Edges & Graph

### Upsert an Entity

> **Versions and order.** An entity's and an edge's `seq` is its version: every create, update, delete and merge stores a higher one than the record read, and one whose next
> version would pass the ceiling is `409` `record_version_at_ceiling` with nothing written (a merge touching such a record is refused whole). The lists default to landing
> order, newest arrival first. See [Brain API](04-brain-api.md#write--read-semantics).

```http
POST /api/brain/spaces/:spaceId/entities
```

```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "name": "Kubernetes",
  "type": "technology",
  "tags": ["infra", "containers"],
  "description": "CNCF-graduated container orchestration platform.",
  "properties": { "cncf": true, "version": "1.32" }
}
```

**Response** `201`: Full entity doc.

> **`type` IS REQUIRED**, on this endpoint as on `save_entity`, the batch importer and `save_bulk`: a
> create that omits it answers `400`. `type` is what selects the per-type property schema, so an entity
> without one is an entity nothing can validate. *Changed in 4.0* — a client that relied on the empty-string
> default must now send a `type`.
>
> There is no vocabulary to pick from in a space that declares no entity types, and none is needed: any
> non-empty string is accepted. Name the kind of thing it is.

**Identity model**: If `id` is supplied (must be a valid UUID v4), the entity with that `_id` is updated; if no entity with that ID exists, the id is ignored and a new one is created with a server-minted id — see [Retry Safety](04-brain-api.md#identity-is-server-generated). If `id` is omitted, a new entity is always inserted with a freshly generated UUID v4. Name is a non-unique searchable label, not a primary key. Multiple entities with the same name and type can coexist in a space (e.g. several "Lisa" entities of type "person").

**Duplicate warning**: When inserting without `id` and entities with the same `name` + `type` already exist, the response includes a `warning` field:

```json
{
  "_id": "...",
  "name": "Lisa",
  "type": "person",
  "warning": "2 existing entities with name 'Lisa' and type 'person' already exist in this space. A new entity was created because no id was supplied. To update an existing entity, provide its id."
}
```

Tags are merged (deduplicated union), properties are shallow-merged (new keys added, existing keys overwritten).

**Constraints**: `name` required string; `type` required non-empty string (`400` if omitted); `id` optional UUID v4 (400 if invalid); `tags` optional array of strings; `description` optional string (included in embedding text); `properties` optional object where each value must be a string, number, or boolean; `edges` optional array of labelled
relationships from this entity to records that already exist (`{ "to", "label", … }`, see
[A record and its relationships in ONE call](04-brain-api.md#a-record-and-its-relationships-in-one-call)). An entry the
space refuses stores nothing, the entity included ([A refused connection writes nothing](04-brain-api.md#a-refused-connection-writes-nothing)).

---

### Read one entity, or a set of them, by id

There is no `GET .../entities/:id` (removed in 5.0 — port reads to `filter`). One record is a predicate over
one collection, so it is `filter` — the same call, the same envelope and the same refusals as a page of them:

```http
POST /api/filter
Content-Type: application/json

{ "space": "work", "collection": "entities", "filter": { "_id": "8f3c…" }, "limit": 1 }
```

**A record that is not there is `200` with `results: []`, not `404`.** A predicate matching nothing and a
record not existing are the same event to a filter. Branch on `results.length`, not on the status.

A SET of ids is `{"_id": {"$in": [...]}}`, the port for the removed `entities/by-ids` — unknown ids are
absent from `results`. Keep your own cap; 100 is a sensible number.
Matching a NAME is a predicate too: `{"name": "Kubernetes"}` is exact, and the sibling argument
`{"search": "kuber"}` is the case-insensitive substring across the searchable fields.

**A CHRONO entry is the exception, and it is the one that costs you if you miss it.** Its `status` is
DERIVED on read — an entry past its due moment is `overdue` whatever it was stored as, unless its type says
a passed date means nothing. `filter` returns the STORED value unless asked, because a predicate has to be
able to match what is on disk. Send `deriveStatus: true` for the derived status — it is refused on any other
collection rather than ignored:

```json
{ "space": "work", "collection": "chrono", "filter": { "_id": "8f3c…" }, "limit": 1, "deriveStatus": true }
```

---

### List entities

There is no `GET .../entities` (removed in 5.0 — port lists to `filter`). Listing a collection is one shape
for all of them:

```http
POST /api/filter
Content-Type: application/json

{ "space": "work", "collection": "entities", "limit": 50, "sort": "name", "dir": "asc" }
```

The answer is `{ results, count, total, limit, skip, truncated }` — `results` where the removed route said
`entities`, and `total` so a pager can tell a short page from the end of the match set.

`limit` defaults to 200 and has no maximum. Every narrowing parameter and
what each refuses is documented once in [the filter body](04d-brain-ops-api.md).

---

### Delete an Entity

```http
DELETE /api/brain/spaces/:spaceId/entities/:id
```

**Response** `204` when nothing references the entity (or the space has opted out with `strictLinkage: false`).

**Response** `409 Conflict` while anything still references it (the default; a space that opted out with `strictLinkage: false` deletes regardless). Delete or relink those items first — **or cascade**, which is `?cascadeToken=` and is documented under [Preview and Cascade a Delete](#preview-and-cascade-a-delete) below. The refusal body carries the preview route and the parameter name, so the next call is discoverable from the error itself.

**An entity's unresolved versions go with it.** A fork of the entity (a row whose `forkOf` names it, the other instance's version kept by sync) is deleted with it, each behind its own tombstone issued here. A record that names a fork (an edge end or a link target) blocks the delete as it blocks the entity's own, and the refusal, the cascade preview and the `409` row name the fork. A fork alone is deleted by its id through this route; every other write refuses it (`409 fork_row_read_only`).

**BOTH ENDS OF AN EDGE COUNT.** An edge pointing FROM this entity blocks the delete exactly as one pointing at it does, because either would be left dangling. The refusal names no direction; each edge row carries the end that matched instead — `from`, `to`, or `both` for a self-loop.

Everything that can reference an entity is checked: **edges** on either endpoint, and the LINKS from **facts**, **chrono entries** and **files**. Only an edge has ends, so `end` is absent on the other three — a link says one record is about another rather than terminating at it, and labelling them would send you looking for an edge that does not exist.

Face labels (`file.faceEntityId`) are reported too, with `type: "face"` — but they are deliberately **not blocking**, because a face label is something the system inferred rather than a link somebody wrote. `backlinks` is the blocking set; `references` is everything found, face rows included, so a UI can warn *"this will unlabel N faces"* while showing why the delete was refused.

Response body:

```json
{
  "error": "Cannot delete: entity still has references — edge e1b2c3d4-... (at its from end), fact m5f6a7b8-.... Delete or relink those first — or remove the entity with its blocking edges in one step, through the cascade below.",
  "backlinks": [
    { "type": "edge", "_id": "e1b2c3d4-...", "end": "from" },
    { "type": "fact", "_id": "m5f6a7b8-..." },
    { "type": "chrono", "_id": "c9d0e1f2-..." },
    { "type": "file", "_id": "f3a4b5c6-..." }
  ],
  "references": [
    { "type": "edge", "_id": "e1b2c3d4-...", "end": "from" },
    { "type": "fact", "_id": "m5f6a7b8-..." },
    { "type": "chrono", "_id": "c9d0e1f2-..." },
    { "type": "file", "_id": "f3a4b5c6-..." },
    { "type": "face", "_id": "photo.jpg#face-chunk0" }
  ],
  "cascade": {
    "hint": "Either clear these edges yourself, or call the preview below and repeat this DELETE with its `cascadeToken`, which removes the EDGES and this entity and nothing at the other end of them.",
    "preview": "GET /api/brain/spaces/{spaceId}/entities/{id}/cascade-preview",
    "parameter": "cascadeToken"
  }
}
```

The MCP `delete_entity` tool refuses with the **same sentence**, from the same check.

---

### Preview and Cascade a Delete

A `DELETE` on an entity is refused with `409` while anything still references it, in a space with
`strictLinkage` on. **There is a second way out**, and the refusal names it: preview exactly
what a cascade would remove, then repeat the delete quoting the token the preview returns.

```http
GET /api/brain/spaces/:spaceId/entities/:id/cascade-preview
```

**Response** `200`:

```json
{
  "entityId": "8c41…",
  "removes": [{ "type": "edge", "_id": "3f2a…" }, { "type": "edge", "_id": "9b7d…" }],
  "token": "b3d4…"
}
```

Then:

```http
DELETE /api/brain/spaces/:spaceId/entities/:id?cascadeToken=b3d4…
```

**Response** `204`, or `409` with the CURRENT preview attached if the token does not match.

**The token is bound to the SET, not to the entity.** It is a hash of the space, the entity and the sorted
list you were shown — so if an edge is added or removed between the two calls, the delete is refused and
tells you the list moved. **A record created after you looked cannot be deleted by a decision taken before
it existed**, which is the whole reason this is two calls rather than a `?cascade=true` flag: a flag saying
*"I checked"* cannot be checked.

It never expires and it is not a secret. A token that still matches means the list has not moved, which is
exactly when your decision is still good — and anyone who can compute it already knows the list, because
the `409` prints it.

**What it removes:** the EDGES and the entity. Nothing at the other end of those edges — a cascade takes
the relationships, not the records they join. A face label is not in the list either: the photo survives
and is unlabelled, which an ordinary delete already does.

**What it does NOT remove:** a fact, chrono entry or file that names the entity. Those are records of
their own rather than relationships, and they still block — the refusal names them, and you edit them to
drop the reference. **That refusal comes before anything is removed:** a cascade a fact, chrono entry or file
refuses deletes no edge either, and answers `409` with the current preview.

**How the edges go:** a chunk at a time (100 a chunk), each chunk ONE transaction — the edges' delete and their
tombstones land together or not at all, so an edge is never gone without the tombstone that tells peers to
delete it too. Each tombstone carries the deleted edge's own `seq` (`originalSeq`). A failure part-way leaves
the chunks before it removed and the rest untouched; preview again and repeat the delete to continue. Webhooks
and live updates carry one `edge.deleted` per removed edge, sent after its chunk committed.

**An empty list still needs the token.** Nothing would be removed today, and a delete that skipped the
token when the list was empty would behave differently depending on a race.

---

### Merge Two Entities

```http
POST /api/brain/spaces/:spaceId/entities/:survivorId/merge/:absorbedId
Content-Type: application/json
```

Merge two entities into one. The **survivor** keeps its identity (ID, name, type, description); the **absorbed** entity is deleted after all references are relinked.

**Request body** (optional):

```json
{
  "resolutions": [
    { "key": "score", "resolution": "fn:avg" },
    { "key": "label", "resolution": "survivor" },
    { "key": "category", "resolution": "custom", "customValue": "merged-category" }
  ]
}
```

**Behaviour:**

| Scenario | Status | Response |
|----------|--------|----------|
| No property conflicts, or all conflicts resolved | `200` | Merged entity + relinking info |
| Unresolved property conflicts remain | `409` | `MergePlan` with conflict details |
| Survivor or absorbed entity not found | `404` | Error |
| Invalid resolution | `400` | Error |
| The merged survivor would break a `strict` space's schema | `400` | the [standard refusal body](06a-schema-api.md#schema-validation) (`error`, `message`, `introduced`, `preExisting`, `violations`, `truncated?`) — nothing written |
| The merge would relink more than 2500 records | `422` | `{ error, code: "merge_too_large", relinks, bound }` — nothing written, and refused **before** anything is evaluated |
| The two entities' source addresses (from an RDF import) together pass the 8 a record keeps | `422` | `{ error, code: "source-addresses-over-bound", count, bound }` — nothing written; the addresses are never trimmed, so remove some from either entity first |
| The store did not finish the merge in time | `503` | `{ error, retryable: true }` — retry |

The same refusals answer the same statuses on every door that merges: this route, the duplicate review's
`POST /api/duplicates/:id/merge`, and the `graph_merge` tool (MCP, or `POST /api/graph_merge`).

**A merge is a write of the survivor, and is judged as one.** The survivor as it is stored is compared with the survivor
as the merge leaves it: a property key the survivor already stores is not blamed (it does not make every merge in a
`strict` space refuse), and a key brought in from the absorbed entity that the survivor lacks, and its type does not
declare, is **introduced** — the refusal names that key and nothing the merge left alone. In a `warn` space the merge
lands and the key is logged with both ids. The relinks are **counted before anything is evaluated**, and the merge plan
(the `409` conflict plan and the preview) counts first too: a merge over the bound reports no duplicate-edge or
endpoint-rule warnings, because it will not run. A rule on the survivor is judged like any other: an unchanged break
is pre-existing, a break the merge introduces refuses a strict space.

**Response `200`** (merge executed):

```json
{
  "merged": { "_id": "...", "name": "...", "properties": { ... }, ... },
  "absorbedId": "absorbed-entity-uuid",
  "relinked": true,
  "duplicateEdgeWarnings": [
    {
      "survivorEdgeId": "edge-1-uuid",
      "absorbedEdgeId": "edge-2-uuid",
      "from": "survivor-uuid",
      "to": "target-uuid",
      "label": "depends_on"
    }
  ],
  "endpointRuleWarnings": [],
  "deletedDuplicateEdgeIds": ["edge-2-uuid"]
}
```

**Response `409`** (unresolved conflicts — no mutation):

```json
{
  "survivorId": "...",
  "absorbedId": "...",
  "propertyConflicts": [
    {
      "key": "score",
      "type": "number",
      "survivorValue": 80,
      "absorbedValue": 100,
      "suggestedFn": "avg",
      "resolved": false
    }
  ],
  "absorbedOnlyProperties": [
    { "key": "extra", "value": "info" }
  ],
  "duplicateEdgeWarnings": [],
  "endpointRuleWarnings": []
}
```

**Per-property resolution options:**

| Property type | Valid resolutions |
|---------------|-------------------|
| `number` | `"survivor"`, `"absorbed"`, `"fn:avg"`, `"fn:min"`, `"fn:max"`, `"fn:sum"` |
| `boolean` | `"survivor"`, `"absorbed"`, `"fn:and"`, `"fn:or"`, `"fn:xor"` |
| `string` / other | `"survivor"`, `"absorbed"`, `"custom"` (with `customValue`) |

**Relinking:** Every edge, every link (how a fact, chrono entry or file names an entity) and every face label that references the absorbed entity is rewritten to reference the survivor, and the absorbed entity is deleted — all in ONE transaction, so a merge lands whole or not at all. An absorbed edge whose relinked identity `(from, to, label, endpoint kinds)` a survivor edge already holds is deleted rather than relinked, with its tombstone, and listed in `deletedDuplicateEdgeIds[]`; `duplicateEdgeWarnings[]` on the plan names those pairs in advance. The unresolved versions of a deleted duplicate go to the edge that holds the relationship; one that says the same relationship takes that edge's ends, their kinds, its label and the start of its period, so it can still be kept. A relinked edge gets a new id, because its id derives from its ends, except an edge another instance wrote and one whose new id another edge still holds: those keep their id. An edge is relinked only where its end IS the absorbed entity: an edge end of another kind (`fromKind` / `toKind` of `fact`, `chrono`, `file`) that carries the same id names another record and is left alone, by the plan, the bound and the relink alike.

**The absorbed entity's unresolved versions follow the survivor.** Each fork of the absorbed entity is re-minted onto the survivor (a new id that derives from the survivor, the new version and the body; the old id is removed behind a tombstone issued here), and every edge and link that named such a fork is pointed at its new id. The fork rows and what names them count toward the bound below, with the absorbed entity's own edges, links and face labels. If the two entities hold more than 10 unresolved versions together, the merge is refused `409` (`the two records hold N unresolved versions together, more than 10; resolve some in Review first`) before anything is written, because a peer would drop the forks past the cap. A fork is never itself merged, as survivor or absorbed.

**How large a merge may be.** One merge relinks at most **2500** records — the absorbed entity's edges, links and face labels together, with its unresolved versions and what names them. A merge over that is refused with `422 merge_too_large`, naming the count and the bound, **before anything is written**: the transaction a hub needs would hold every sync reader of the space for its whole length, and past a size the store cannot hold it at all. The bound is set from measurement (half of the largest merge that still committed on the test store). The `error` names both entities by name, each followed by its id in brackets, and states the absorbed entity's edges, links and face labels separately. It suggests only what a door can do: deleting at least as many of the absorbed entity's edges or links as the merge is over the bound — an edge's ends cannot be changed, so an edge cannot be moved, and no door removes a face label, so when the face labels alone exceed the bound it says that instead — and merging the other way round, only when that merge fits the bound, with what it would relink. The structured fields stay `code`, `relinks` and `bound`. **Each kind is counted only up to `bound + 1`** — past that the merge is refused whatever the true number, so a hub is not counted in full: a kind at `bound + 1` is stated as *more than* the bound, the deletion advice then names no number, and `relinks` is then a lower bound. A merge INTO a hub costs only what it relinks: the survivor's own edges are never read in full.

**`endpointRuleWarnings[]` — edges the relink moves onto an end their label forbids.** A merge is the one operation
that produces one in the ordinary course: every door that CREATES an edge — the edge routes, `save_edge`, a batch,
and the inline `edges` of an entity, fact or chrono write — refuses a broken `endpoints` or `functional` rule, but a
merge rewrites the `from`/`to` of stored edges, and merging entities of different types is the normal case rather
than a mistake — it is how a mistyped record gets fixed. (An edge that arrives from a sync peer or an import is
stored as it was written and is not refused either; a break of `endpoints` or `functional` under this instance's schema
is counted in the arrival's `schemaViolations` like any other rule.)

Each row is `{ edgeId, label, end, field, reason }`. `end` is which end of that edge the merge moves (`from`,
`to`, or `both` for a self-loop on the absorbed entity), `field` is `fromType`, `toType` or `functional` — the
same names a refused write uses — and `reason` says what the label admits. A `functional` row counts another edge
as a write does: one of a different identity (`to` and both kinds) under the same `from` and `label` once the relink
is done. The merge reports it and never refuses it, whatever else is writing.

**They are REPORTED, never blocking**, on the `409` preview and on the success body alike. Only an unresolved
property conflict makes a plan unresolved: a broken endpoint rule has no resolution to offer, and refusing
would leave duplicates unmergeable in any space that declared a rule after the data existed. Present on the
success body because that is when it matters — a plan with no property conflicts never produces a preview, so
reporting them only on the `409` would mean the commonest merge said nothing.

Only the end that MOVES is reported. The other end is unchanged by the merge; if it already breaks the rule
that is stored data, and [`POST /api/spaces/:id/validate-schema`](06-spaces-api.md) is what lists those.

**`suggestedFn`:** When `propertySchemas` includes a `mergeFn` for a conflicting property, it appears as `suggestedFn` in the conflict. The agent may accept or override it.

**Personal views:** Not supported. A merge writes, so a view id (`@team`) answers as a missing space (`404`) on both doors, before any record is read; name the member space that holds the entities.

---

### Upsert an Edge

```http
POST /api/brain/spaces/:spaceId/edges
```

```json
{
  "from": "550e8400-e29b-41d4-a716-446655440000",
  "to": "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
  "label": "depends_on",
  "weight": 0.9,
  "type": "causal",
  "tags": ["infra"],
  "description": "K8s uses Docker as its container runtime."
}
```

`superseded` (boolean) marks an edge no longer true, on the create as on the `PATCH`; see [Marking a record as no longer true](04f-write-semantics.md#marking-a-record-as-no-longer-true).

**Response** `201`: Full edge doc.

**An entity end that goes away while the edge is written is refused `409` `endpoint_removed`** (`strictLinkage` spaces; `{ "error", "code", "id" }`, `id` the entity). The ends are read before the edge is written, and a delete or merge of that entity can land in between; the write checks again afterwards, and when the entity is gone the edge is taken back (removed with its tombstone, so no peer is told of it) and nothing is stored. Read the graph again before retrying. A `PATCH` that sets an end's `fromKind` or `toKind` to entity answers the same. A batch (`save_bulk`) carries the code on the item's error row. The delete or merge does its half too. A **delete** takes back an edge or link THIS instance wrote that landed against the entity once the delete began (never an older one, so an expiry or an orphan delete leaves what was already there, and never a row a peer delivered: it is the peer's data, and sync's own link-violation record covers it). A **merge** moves what landed against the absorbed entity to the survivor, as the merge itself moves every edge of it: a peer's edge too (written in place as a new local version that replicates, so the peer judges it by its own rules), and a colliding duplicate is removed with its tombstone. So a write that loses the race ends one of two ways: refused `409` `endpoint_removed` when its edge was taken back, and answered as written when a merge moved it onto the survivor (read the survivor to find it; the answer is the edge as written, naming the id you sent).

| Field | Required | Description |
|-------|----------|-------------|
| `from` | yes | Source record id — an entity UUID v4 unless `fromKind` says otherwise, and a space-relative PATH when `fromKind` is `file`. Returns `400` `{ "error" }` for the wrong shape, and, when `strictLinkage` is on, `400` with the `schema_violation` body (`field` `from`) for an id that names nothing, of whichever kind `fromKind` names. |
| `to` | yes | Target record id, read the same way against `toKind` (`field` `to` on a refusal). |
| `fromKind` | no | What kind of record `from` points at: `entity`, `fact`, `chrono` or `file`. **Omit for an entity** — see below. |
| `toKind` | no | The same for `to`. |
| `label` | yes | Relationship label (e.g. `depends_on`, `related_to`) |
| `weight` | no | Numeric weight (0–1). Defaults to none. |
| `type` | no | The edge property `type`: free text (e.g. `causal`, `hierarchical`), trimmed of surrounding whitespace, and nothing validates it. What a space's schema declares and validates for an edge is its `label`. |
| `tags` | no | Array of strings. Merged (union) with existing tags on upsert. Included in embedding text and filterable via `recall`. |
| `description` | no | Optional prose description of the relationship. Included in embedding text. |
| `properties` | no | Optional key-value metadata object. Values must be string, number, or boolean. Shallow-merged on upsert. |

Upserts on `(spaceId, from, to, label)`, and the start of its period (`validFrom`) when it has one.

#### An endpoint is an entity unless the edge says otherwise (3.7)

An endpoint can be **any** of the four kinds of record, and the edge says which:

```json
{
  "from": "photos/2019/party.jpg",
  "fromKind": "file",
  "to": "550e8400-e29b-41d4-a716-446655440000",
  "toKind": "chrono",
  "label": "taken_at"
}
```

The case it exists for: a photo taken at a party. Its file meta wants to point at the people in it
(`entity`), at the party itself (`chrono`), and at what happened there (`fact`) — three collections, and a
bare `to` says nothing about which one to search. Guessing by trying each in turn is not an option, because
two records in different collections may share an id and the answer would then depend on the order the code
happened to try them.

**Omitting the field is the correct thing to do for an entity, and is not the same as sending `"entity"`.** An
omitted kind is stored as nothing at all, and every reader treats an absent kind as `entity`, so an ordinary
entity-to-entity edge carries no kind field. Nothing needs migrating.

| | `entity` | `fact` | `chrono` | `file` |
|---|---|---|---|---|
| **the id is** | UUID v4 | UUID v4 | UUID v4 | space-relative path |
| **`400` on** | not a UUID | not a UUID | not a UUID | leading `/`, a `..` segment, or a backslash |
| **looked up in** | entities | facts | chrono | file meta |

A path is checked for shape on every write, and for existence only under `strictLinkage` — the same rule as
the UUID kinds.

**A stated kind that is wrong is refused, not stored.** Under `strictLinkage` the endpoint is looked up in the
collection its kind names, so `"toKind": "chrono"` with an entity's id is a `400` rather than a dead link. A
kind that is not one of the four is a `400` in every space, strict or not.

**Correcting one is a `PATCH`.** Both fields are accepted by `PATCH /edges/:id`, and they are the only way to
fix a wrong or missing kind: an edge's identity is its `(from, to, label)` triplet (and `validFrom` when set) so the endpoint itself
cannot be moved, and delete-and-recreate does not survive a sync network — a peer applies a tombstone only to
what its issuer wrote (or, below an upstream, to what that upstream relayed), so a peer-authored edge comes back on a mesh. A corrected kind re-embeds on the next pass, because
the endpoint then resolves in the right collection.

**What the edge embeds changes with the kind.** An edge's vector is built from `from label to` with the
endpoints resolved to names: an entity's `name`, a chrono entry's `title`, a fact's `fact` (capped at 200
characters, so a long fact cannot crowd out the relationship itself), and for a file the path, which is
already its name. An endpoint that resolves to nothing falls back to the raw id.

**Both kinds cross the wire.** They are declared on the sync ingest schema, so a peer receives the edge
meaning what its author meant.

#### An edge label can declare its ends, and whether a subject may have more than one (3.7)

Two fields on an **edge** type schema ([Space Schemas](06a-schema-api.md)), refused on the other three collections
rather than silently ignored — they name things an entity, a fact or a chrono entry does not have.

```json
{ "typeSchemas": { "edge": {
  "reports_to": { "endpoints": { "from": ["person"], "to": ["person"] }, "functional": true },
  "belongs_to": { "endpoints": { "from": ["document", "person"], "to": ["project", "team"] } },
  "mentions":   { "endpoints": { "from": ["document"] } }
} } }
```

**Each side is independently optional, and absent means any.** `mentions` above pins the subject and leaves the
object open, which is the ordinary case: in a fourteen-label model `likes` legitimately permits seven of nine
types on `to`, and a rule that has to enumerate seven of nine is a list somebody will forget to extend.

**Two arrays mean the CROSS PRODUCT.** `belongs_to` above permits `document → team` as well as the two pairs you
probably had in mind. That is the semantics, not an omission: if you need exactly one pair, declare a label per
pair — which you can already do. There is deliberately no pairs form.

**Members are entity type names**, in the same vocabulary [`space_meta`'s `actualSchema`](#data-model-inferred-er)
reports, plus the literal
`UNTYPED` for entities that have no type. Untyped entities are ordinary, so they are admissible by SAYING so
rather than by being refused in silence — and an untyped entity at an end that names a type IS a violation. A
member may also be written `entity:<type>`; a bare name means the same thing. Any other knowledge-type prefix
(`fact:`, `chrono:`, `edge:`) is refused with a message saying why: the grammar is reserved for if those
records can ever be edge endpoints, so it cannot later be read as a type name that happens to contain a colon.

**`functional: true` means one edge per `(from, label)` at a time.** Only edges whose periods overlap count against each other: a job that ended before the next began is not another edge. "Another edge" is a different edge, not only a different
`to`: the same `to` reached as another kind (`toKind`, or `fromKind` at the other end) is a second edge too. Not per
`(from, to)` — that is already guaranteed by edge identity — and not per `to`, which is the inverse relation and has
its own name.

**Where the rules are enforced.** A write that would break either one is **refused**, on every door that creates or
edits an edge — the two edge routes, `save_edge`, `update_edge`, per item through `/bulk`, and the inline `edges` of
an entity, fact or chrono write (refused before the record is written, so nothing is stored). The violation names
`fromType`, `toType` or `functional` as its field, and the reason says which types the label admits. In a `warn`
space it is reported in the response instead of refused, like every other schema rule. An edge that arrives from a
sync peer or an import is stored as it was written and recorded in the arrival's `schemaViolations` (see
[What arrivals record](06a-schema-api.md#what-arrivals-record)), and a merge reports instead of refusing.

**Writers that run at the same time cannot both win.** In a `strict` space an instance's own writers — the two edge
routes, `save_edge`, `update_edge`, a bulk item and an inline edge — leave a subject at most one open-ended edge under a
functional label, even when two of them check at the same moment: the one that loses is decided again against the
winner and refused with the same `functional` violation a write made afterwards gets, on either door. A writer that
keeps losing, because the subject keeps changing under it, answers `409` and writes nothing, and a relabel onto an
identity another edge already holds answers `409 edge_identity_taken`. What this does not cover: a `warn` or `off`
space stores the second edge (`warn` reports it), and an edge that arrives from a sync peer, a merge or an import is
stored and reported (in the arrival's own record as well as in `validate-schema`), never refused — so a subject can
still hold two. Nor does it cover two concurrent writes of overlapping CLOSED periods (each with a `validUntil`): the race guard sits on an open-ended edge only, so the write-time count of overlapping periods alone holds them, and a pair that both landed is reported by `validate-schema`. The
guarantee is in place from a new space's set-up, and for a space that existed before the upgrade once the background
index pass has reached it; a space where it could not be built says so (`index _functionalGuard_1 on edges`, or the index of another write guard: `_inverseFunctionalGuard_1`, `_symmetricGuard_1` or `_bothEndsGuard_1`, under the `Space indexes` or `query indexes` step in
[Background jobs](11-setup-api.md#background-jobs-and-the-spaces-they-walk)) and is tried again by the next index pass,
and until then a race there behaves as it did before.

**A rule you declare later does not freeze the edges you already have.** Refusal is on what a write INTRODUCES:
if a stored edge already breaks the rule, an edit that leaves the ends alone still goes through, so declaring a
schema can never make a record unmaintainable. Re-writing the same edge — the same `from`, `to`, `label` and end
kinds — is likewise not a `functional` breach: an edge is not its own duplicate.

**An endpoint that resolves to nothing is not a type violation.** With `strictLinkage: false` a dangling
reference is a deliberate documented state, and `ErModel.danglingEdges` has a row for it; a `to` that cannot be
resolved is left unchecked rather than refused, so one setting's escape hatch is not read as another setting's
breach. Endpoint types are also only resolved for **entity** ends: a fact, chrono or file end has no type in
this vocabulary.

**And the stored edges are still auditable.** [`POST /api/spaces/:id/validate-schema`](06a-schema-api.md#validate-schema-dry-run) lists
every stored edge that breaks either rule — what the enforcement cannot reach, because it was written before the
rule existed, arrived from a peer, was merged or imported, or came in while the space was in `warn`. The same answer
carries `staleGuards`, which is a different list.

Both fields are also accepted on a **schema-library** entry, unlike `retention`. The difference is shape versus
policy: what may sit at the end of a `reports_to` is a fact about the relationship, and travels with an entry any
number of spaces reference; a delete window belongs to a type in one space.

#### An edge's `_id` is DERIVED from the relationship, and moves when the relationship does

An edge's `_id` is `uuidv5` over `(from, to, label)` and the start of its period when it has one, each part length-prefixed so no part can forge the
separator — and over the endpoint KINDS as well, because each collection assigns its own UUIDs and a fact may
hold the same id as an entity. `(X) -[mentions]-> (Y as entity)` and the same triplet with Y a fact are two
relationships, so they must be two ids.

**The kinds are appended only when at least one endpoint is not an entity**, so every peer derives the same
id for an ordinary entity-to-entity edge. If you derive ids yourself, omit the kinds for an entity-to-entity
edge; do not send `"entity"`.

A relationship is stored once: `(from, to, label, fromKind, toKind, validFrom)` is unique within a space (an edge with no start holds none, so two periods of one triplet are two edges). An entity endpoint stores nothing — `"entity"` is
normalised to absent. Two peers creating the same relationship therefore arrive at the same id **without talking**,
and the sync collision is an idempotent no-op instead of a duplicate key on every cycle. `spaceId` is
deliberately not part of the key: space aliasing lets one logical space carry a different local id on each
peer, so including it would derive differently on the two sides.

**That is identity, and it is not the `functional` rule.** Two edges that differ in `to` are two relationships, so
identity admits both; only a label declared `functional` in the space schema limits a subject to one edge, and in a
`strict` space that limit holds between writers that run at the same time too (see
[Schema API](06a-schema-api.md)). It is a limit among this instance's own writers: an edge from a sync peer, a merge
or an import can bring a second one, which `validate-schema` lists.

**This is a contract about ids, not only an implementation detail, because identity can change.** Mongo's
`_id` is immutable, so an edge whose identity changes is deleted and re-inserted under the id it now derives.
Two operations do that:

| what you did | what moves | what you get back |
|---|---|---|
| `PATCH /edges/:id` with a new `label` | the whole identity | a **different `_id`** in the response; the id you sent now `404`s |
| merging two entities | the relinked edges' endpoints | those edges come back under new ids |

**Read the id back from the response rather than reusing the one you sent** — the same discipline a file
`move` already asks for. Every other field patches in place and the id does not move; only `label` and the two
endpoints are identity.

An id you held across a merge answers `404`. To find where the relationship went, re-create the triplet with
`POST /edges` — an edge upsert is keyed on `(from, to, label)` and `validFrom` when set, rather than on an id, so it lands on the stored
row and hands you its current `_id`.

A merge resolves the collision case itself, by deleting the absorbed edge whose post-relink triplet a
survivor already holds.

An identity that is **already taken** by another edge is refused with `409 edge_identity_taken` naming the
edge in the way, rather than surfaced as an index violation — however the edge is relabelled, and when two relabels
race for the same identity.

**One case does not move: an edge this instance did not author.** The re-key deletes the old id with a
tombstone this instance issues, and a peer applies a tombstone to what its issuer wrote (the deletion rule in
[Sync Protocol](../sync-protocol.md#tombstone-deletion-authorisation)); a mesh peer would not apply it to an edge
another instance wrote, and the re-key does not depend on the topology it runs in. So an edge that arrived from a
peer keeps its original id when its identity changes. It is one row, it converges, and the only cost is that a third peer creating the same relationship
derives a different id and hits the unique index.

**A relabel re-mints the edge's unresolved versions.** When the re-key moves an edge to its new id, each fork edge of it is re-minted onto the new id (its own `label` is authored body and does not change), in the same transaction, within the same bound and cap as a merge. An edge written in place because a peer authored it keeps its forks where they are.

Edges created before 3.6 keep their original random ids, so not every stored `_id` is derived. There is no
migration and none is needed: a derived id only has to be agreed on by peers creating the same edge.

---

### List edges

Same shape, different collection:

```http
POST /api/filter
Content-Type: application/json

{ "space": "work", "collection": "edges", "limit": 50, "fromName": "Ada" }
```

Each row carries `fromName` and `toName` — the endpoint entities' names, resolved per member space. That
is a JOIN rather than a field, which is why a client holding ids cannot produce it and why `filter` does.

---

### Delete an Edge

```http
DELETE /api/brain/spaces/:spaceId/edges/:id
```

**Response** `204`.

---

### Traverse Graph

BFS traversal from a starting entity, following edges up to `maxDepth` hops.

> **Not to be confused with `recall`'s `traverse` parameter**, which shares the name and does a different
> job: it expands outward from whatever a *semantic query* matched, while this endpoint starts from an
> **entity id you already hold**. Use this one when you have the node; use
> [`recall` with `traverse`](04h-graph-augmented-recall.md#graph-augmented-recall-traverse-parameter) when you can only describe it.

```http
POST /api/brain/spaces/:spaceId/traverse
```

**Body**:

```json
{
  "startId":    "entity-uuid",
  "direction":  "outbound",
  "edgeLabels": ["depends_on", "references"],
  "maxDepth":   2,
  "limit":      50
}
```

| Field | Required | Default | Description |
|-------|----------|---------|-------------|
| `startId` | ✅ | — | UUID of the starting record — usually an entity; a fact or chrono entry works too. Blank is a `400` |
| `direction` | — | `"outbound"` | `"outbound"` follows edges from the node, `"inbound"` follows edges to it, `"both"` follows in either direction. **Stored edges only** — it does not narrow links; see below. Any other value is a `400`; REST used to fall back to `outbound` (`Q-109`) |
| `edgeLabels` | — | all labels | Filter traversal to specific edge labels only. Every entry must be a string, or the call is a `400`; REST used to read a list with a non-string in it as ALL labels (`Q-109`) |
| `maxDepth` | — | `3` | Maximum hops from `startId`, 1–10 on both doors; outside that is a `400`. **Changed** (`Q-109`): REST used to clamp it. Left out while every label in `edgeLabels` is declared `transitive`, the walk goes to `10` and the answer carries `transitiveDepth: true` |
| `limit` | — | `100` | How many nodes the **walk** may visit, **1–1000 on both doors, and outside that is a `400`** — REST used to clamp `limit: 5000` to 1000 silently (`Q-109`). A walk that hit it answers `limitReached: true`: a partial graph only a larger `limit` reaches |
| `includeChrono` | — | `true` | Also reach chrono entries LINKED to a traversed node. Set `false` for entity-only results. A non-boolean is a `400`, never coerced |
| `includeMemories` | — | `false` | Also reach facts LINKED to a traversed node, marked `kind: "fact"`. **Opt-in, unlike `includeChrono`** — see the note below. A non-boolean is a `400`. **This door's `false` is a real default**, so an unsaid flag brings no facts: recall's expansion differs and brings ATTRIBUTED claims when the flag is unsaid, because its caller asked a question rather than asked to explore — see [the recall page](04a-recall-api.md) |
| `includeFiles` | — | `false` | Also reach files LINKED to a traversed node, marked `kind: "file"` and carrying **file meta only**. Opt-in. A non-boolean is a `400` |
| `includeEdges` | — | `true` | Whether the response carries the `edges` list. **This does not change the walk** — edges are how the graph is traversed. A non-boolean is a `400` |
| `asOf` / `validBetween` / `validity` | — | now | **A walk reads as of now**: it follows only the edges whose period holds at `asOf`, or overlaps `validBetween: [from, until]`, and with neither at the moment of the call, so an ended relationship is not walked; `validity: "any"` follows every period. **The answer's `asOf` is the instant it read** (yours, or now): send it back as `asOf` when you page with `skip`, so every page reads the same edges and no node is skipped or repeated; a `validBetween` is answered as `validBetween` in its stored form, and `validity: "any"` answers neither. An edge with no period always holds. Forms, window and refusals (each a `400` naming the field): [An edge read at a moment](04f-write-semantics.md#an-edge-read-at-a-moment) |
| `projection` | — | none | Return each reached record's **body**, projected — see [Bodies in one call](#bodies-in-one-call-projection) below. Omitted, the answer is the lean one, unchanged. A non-object is a `400` |
| `includeDiagnostics` | — | `false` | With `projection`: add back `matchedText`, `embeddingModel` and `seq` on each body. Never the vector. A non-boolean is a `400` |
| `lang` | — | none | One BCP 47 tag: each reached node and edge body answers in that language under the plain key of each property marked as text in several languages, and says which in `languages`; the bodies are read even without `projection` ([Reading one language](06g-languages-and-quantities.md#reading-one-language)). A tag the reader cannot use (a list, `*`) is a `400` with `code: "bad_lang"`, answered before the walk |
| `skip` | — | `0` | How many nodes to skip before filling the byte budget — send back `nextSkip` to read on (`Q-132`) |
| `maxChars` | — | `50000` (MCP `25000`) | Ceiling on the answer in characters; whole nodes only |
| `maxBytes` | — | none | Ceiling in real UTF-8 bytes; both apply when both are set |
| `maxTokens` | — | none | A convenience onto `maxChars`, at 3.5 characters per token |
| `remainderDump` | — | `false` | Also keep the nodes that did not fit as a spill for `read_spill`, readable by your token alone for a day |

**The answer pages, and says when it is partial** (`Q-132`). What the walk found comes back as **whole nodes in hop
order** under the byte budget, each page carrying the edges from its nodes back to nodes already delivered — so every
edge arrives exactly once across the pages, and a page's edges only ever join nodes you hold. `count` is every node
the walk found, `returned` this page's, `nextSkip` present exactly when more follow. `truncated` is `true` for either
cut: the page's (`nextSkip`) or the walk's (`limitReached`). It used to cut the node list at `limit` with `truncated`
alone, no bound on the size of the answer and no way to read on. MCP `graph_traverse` takes the same parameters.

> **`includeMemories` means three things on a RECALL, and this table is the one to read for it.** An
> *attributed* claim is one an AI assistant originated rather than a person. It is stored with no vector, so
> nothing can rank it — which keeps a model's contributions out of the ranked slots somebody asked a question
> to fill, and would hide them completely if the expansion did not reach them.
>
> | `includeMemories` on `recall`'s `traverse` | what arrives |
> |---|---|
> | unsaid | the attributed claims of what the walk reached, and no other fact |
> | `true` | every linked fact |
> | `false` | none, attributed included — an explicit refusal is still a refusal |
>
> **On THIS door it is a plain `false`** and an unsaid flag brings no facts at all: a caller here is
> exploring a graph and says what it wants, where a recall asked a question and is owed the context.

**`truncated: true` has three causes.** The node cap filled; a link scan spent its budget; or **a hop's EDGE
read spent its budget**. The edge read is bounded separately because the node cap counts nodes EMITTED, and a
neighbour already visited or of a non-entity kind is skipped without spending any of it — so a walk through a
hub entity can answer `truncated: true` with the node cap unfilled. Treat the flag as *"there was more graph
than this answer contains"* rather than as *"the node cap filled"*.

**`direction` narrows stored edges and never links.** A link is a **record** with a `from` and a `to` — but which way it runs is fixed by the
KINDS at its ends rather than by the data. A fact names entities and an entity names nothing, so asking for
a fact's outbound links and its inbound links is not a choice between two answers; for an entity one of the
two is always empty. There is nothing for `direction` to select between, so it selects nothing.

Honouring it on links would empty the DEFAULT traverse: `outbound` from an entity would reach no linked records
at all, because nothing hangs off an entity. With
`includeChrono`, `includeMemories` or `includeFiles` on, the walk reaches the records that NAME this entity
whatever `direction` says. The traverse expansion inside `recall` behaves identically, deliberately: two walks
disagreeing about one parameter is worse than either reading of it.

**A declared label is read from both ends of its one stored edge.** When the space schema gives a label an inverse name (`inverseOf`) or makes it `symmetric`, `edgeLabels` and `direction` follow the meaning rather than the stored spelling: `{"edgeLabels": ["ownedBy"], "direction": "outbound"}` from a pet reaches its owner where only `owner owns pet` is stored, and a symmetric `knows` is reached from either end in every direction. Such an edge answers under the name you asked, its `from` and `to` read that way, with `storedAs: {label, from, to}` naming the row as stored; a symmetric edge, a walk with no `edgeLabels`, or one asking both names answers as stored. A row stored under the inverse name before it was declared still answers to both names. A label with declared sub-labels or equivalent labels (`subLabelOf`, `equivalentLabel`, [06h](06h-edge-label-readings.md#sub-labels-and-equivalent-labels)) follows their edges too, each answered under its own stored label: `{"edgeLabels": ["relatedTo"]}` reaches an `owns` edge where `owns` declares `subLabelOf: ["relatedTo"]`. In a view each member space reads a label by its own declarations. It costs no extra read per hop. `filter` and the edge lists stay literal: an inverse name matches there only rows stored under it.

**Response** `200`:

```json
{
  "nodes": [
    { "_id": "...", "name": "auth-service", "type": "service", "depth": 1 },
    { "_id": "...", "name": "user-service",  "type": "service", "depth": 2 },
    { "_id": "...", "name": "Unit collected by carrier", "type": "event", "depth": 1, "kind": "chrono" }
  ],
  "edges": [
    { "_id": "...", "from": "...", "to": "...", "label": "depends_on" },
    { "_id": "...", "from": "...", "to": "...", "label": "chrono.entityIds" }
  ],
  "truncated": false, "asOf": "2026-12-11T09:30:00.000Z"
}
```

- `nodes` — `startId` itself at **depth 0**, then every record the walk reached, each with the `depth` it
  was found at. **An empty `nodes` therefore means the id resolved to nothing**, which is a different
  answer from "it has no neighbours" — an isolated record comes back as one node rather than as nothing.
  The start node counts against `limit` like any other, so `limit: 1` answers the start alone, which is
  also the cheapest way to ask whether an id exists.

  > *Changed in 5.0:* `nodes` includes the start node at depth 0 — skip it if you want neighbours only.
- `edges` — **every** edge among the records in `nodes`, including a **self-loop** and including a second
  edge between a pair already joined once. An edge to a record that is not in `nodes` is not listed: a
  relationship to something the answer does not contain says nothing a caller can use.

  > *Changed in 5.0:* `edges` lists every edge among the nodes, self-loops and parallel edges included,
  > rather than one edge per node reached — a client that assumed one edge per node must not.
- `truncated: true` if `limit` was reached before exhausting the graph

Server-side cycle detection ensures each record is visited at most once, so cyclic graphs are handled safely.

#### An edge to a fact, chrono entry or file is followed, and no flag governs it

An edge declares the KIND at each end — `entity`, `fact`, `chrono` or `file` — and the writer refuses a kind
that does not match the record. So `supersedes` between two facts is a real, validated, stored, replicated
edge, and traversal follows it like any other. The node carries the `kind` of the collection it lives in.

**A walk can therefore START from a fact or a chrono entry**, not only an entity.

> *Changed in 5.0:* an edge to a non-entity record is followed; earlier versions dropped it silently. Read
> each node's `kind` before following its `_id`.

**No include flag gates this, and the asymmetry with the flags below is deliberate.** `includeMemories` and
`includeFiles` are opt-in because they follow IMPLICIT links — a record that happens to name this one — of
which a busy node has thousands. An edge document exists only because somebody drew it, so there are exactly
as many as were meant.

#### Chrono entries are nodes

A chrono-to-entity link is what joins a timeline to the graph, and traversal follows it — a chrono entry
that references a traversed node is returned as though joined by an **inbound** edge, which is what that
field is.

- **A chrono node carries `kind: "chrono"`. An entity node carries no `kind` at all.** Read `kind` before
  following an `_id`: the two live in different
  collections, and `type` cannot tell you which (a chrono's is `event`/`deadline`/…, an entity's is whatever
  the space calls it).
- **The synthetic edge is labelled `chrono.entityIds`** — a frozen token naming the 4.x field this link
  class replaced, and part of the link's derived id — and it carries its own id, shaped
  `<label>:<from>:<to>` — deliberately not a UUID, because there is no stored edge behind it and an id that
  looked like a real one would invite a lookup that cannot succeed. **Do not fetch a synthetic edge by id:**
  `GET /edges/:id` reads the edge collection only, so any id here answers `404`. Follow the NODE instead.
  Because the label is real, `edgeLabels` filters it like any other: an explicit filter that does not name it
  **excludes** chrono entries.

  > *Changed:* this id was the chrono's own `_id`. A client that used it to look up the chrono must take the
  > id from the NODE; an edge id never shares a node's id.
- **A chrono reached through its LINK is a leaf.** Traversal does not expand outward from one — a chrono
  entry links to entities, not to other chrono entries, so expanding would only walk back to entities
  already visited. **A chrono reached through an explicit EDGE is not a leaf**: an edge chains, and stopping
  there would answer one hop of a chain and call it the neighbourhood.
- Set `includeChrono: false` for entity-only results.

#### Facts are nodes too, on request

A fact-to-entity link is the same kind of thing, and `includeMemories: true` follows it. A fact node carries
`kind: "fact"`, its `name` is the fact's `fact`, and its `type` may be an empty string — a fact's type is
optional, unlike a chrono's. The synthetic label is `fact.entityIds`, and like the chrono label it is filtered
by an explicit `edgeLabels`. A fact reached through that link is a leaf, for the same reason a chrono is —
but a fact reached through an explicit edge is expanded, which is what makes a chain of `supersedes` edges
walkable in one call.

**Why this one is opt-in when `includeChrono` is not.** Chrono entries are sparse — an incident has ten, not ten
thousand — and were invisible without traversal. Facts are usually the most numerous record type in a space,
and every node returned counts against `limit`. On by default, a fact-heavy space would fill the answer with
facts and truncate away the entities you traversed for. Turn it on deliberately, and raise `limit` with it.

#### Files are nodes too, and only their meta comes back

`includeFiles: true` follows a file-to-entity link, so a document about an entity is reachable from it. The node is
the **file**, not its passages: `_id` and `name` are the path, and `description` and `tags` ride along when set.

**No passage text, ever.** A file's body is its chunks — the largest thing this product stores, and what
`recall` returns when you search for content. A structural walk must not pay for them, so a file node carries
none: no `content`, no `matchedText`, no `chunkIndex`. Once you know which document you want, read it with the
file API.

This also means **one node per file, not one per chunk**. Chunks live in the same collection as the file they
belong to and are distinguished only by `parentFileId`; the traversal excludes them explicitly. A forty-passage
document is one node.

Opt-in for the same reason as facts, and the synthetic label is `file.entityIds`.

#### Suppressing the edge list

`includeEdges: false` returns the same `nodes` with `edges: []`. It is a **response** switch, not a traversal
one: the walk still follows every edge it would otherwise, so the node set is byte-for-byte what you would get
with the list included. Use it when you want what is reachable and the connecting relationships would only cost
tokens — a large traversal spends much of its payload on edges.

If you need fewer edges *followed*, that is `edgeLabels`, which genuinely narrows the walk.

#### Bodies in one call: `projection`

A walk returns nodes as `_id`, `name`, `type`, `depth` (and `kind`), and edges as `_id`, `from`, `to`, `label`.
That is what makes it cheap. To read a subgraph's CONTENT in the same call, send a `projection`: each reached
record comes back with its body, rather than needing a `query` per collection over the ids — the same grammar `query` and `recall` take, applied to every node and every stored edge:

```json
{ "startId": "cd2c0dc6-e7b0-4759-a3a9-bd537e4f2d64", "maxDepth": 10, "limit": 1000,
  "includeChrono": false, "projection": { "description": 1, "properties": 1 } }
```

- **The walk's envelope always survives.** `_id`, `depth` and `kind` on a node; `_id`, `from`, `to` and `label`
  on an edge. A projection cannot remove them, because they are how the answer hangs together.
- **A field no read returns never comes back** — the vector, `deliveredBy`, an edge's write guard — and
  `matchedText`/`embeddingModel`/`seq` only with `includeDiagnostics`. A projection naming one drops it, so
  `{"_id": 1}` (or `{"embedding": 1}`) is the lean answer: an inclusion with nothing left to include.
- **An edge's `properties` come with it**, which is where a conditional edge keeps its instruction and
  predicate.
- **A link-derived edge** (`chrono.entityIds` and the like) has no stored document and is returned as it was;
  so is a node whose record was deleted between the walk and the read.
- It costs one read per collection per member space, bounded by the ids the walk already returned — the
  walk's own `limit` bounds it.

Same parameters on MCP `graph_traverse`.

---

### Data Model (inferred ER)

```http
GET /api/spaces/:spaceId/meta
```

The space's entity-relationship model, derived from the schema **and** from what is stored. Read-only, and
every number a real count of records **as of the last committed write**: the stored half is kept between reads
and replaced by the first read after any write to the space, and the declared half is read fresh each time, so
a schema edit shows at once. A read is therefore cheap however large the space is.

> **It arrives as `actualSchema` on the space meta**, beside the DECLARED schema. *Changed in 5.0:* the `er-model` route and the `er_model` tool are gone — read `actualSchema` instead. Both halves answer "what is this space like before I write to it", and having them together is what lets a type the space really holds be promoted into its declared schema. `space_meta` reads the schema area, so a personal view id answers as a missing space there:
> read one member at a time. It is available to every token including read-only ones. It answers what a space *contains*, where
> `space_meta` answers what its schema *permits*; an agent deciding how to write into an unfamiliar
> space usually wants both.

```json
{
  "spaceId": "ops",
  "entityTypes": [
    {
      "type": "service",
      "count": 128,
      "declared": true,
      "namingPattern": "^[a-z-]+$",
      "properties": [
        { "name": "tier", "type": "string", "required": true, "enumValues": ["gold", "silver"] }
      ],
      "linkedFrom": { "facts": 412, "chrono": 0, "files": 89 }
    }
  ],
  "relationships": [
    { "from": "deployment", "to": "service", "label": "targets", "count": 1204 }
  ],
  "danglingEdges": 0,
  "danglingByKind": {},
  "truncated": null,
  "totals": { "entities": 1771, "edges": 1929 }
}
```

**Both sources, because they disagree and the disagreement is the point.** Three cases, and a caller should
handle all three:

| `declared` | `count` | what it means |
|---|---|---|
| `true` | `> 0` | the ordinary case |
| `true` | `0` | a type nobody writes — the schema is aspirational, or the writers do not know it exists |
| `false` | `> 0` | **records outside the declared vocabulary.** Under `validationMode: "strict"` these can no longer be written, so they are history; under `warn` they are still arriving |

A model built from `typeSchemas` alone would show the second case and silently omit the third — which is
backwards, because the third is the one nobody knows about.

Notes:

- **`relationships` are type-level.** An edge joins two entity *instances*; a relationship is the edge set grouped by `(from type, label, to type)`, with `count` being how many real edges back it.
- **`danglingEdges`** counts edges with an end no record of its own kind (`fromKind`/`toKind`, absent = entity) holds; a deleted file counts as gone, and an edge to a fact, chrono entry or file that exists is not dangling. Normally `0`; non-zero with `strictLinkage` on is worth investigating.
- **`danglingByKind`** splits it by the kind of the end that is gone (`entity`, `fact`, `chrono`, `file`, or an unknown stored kind under its own name), counting an edge with both ends gone once, under its `from` end; only kinds with a count appear.
- **`truncated`** is `null` or `{ scan, limit }`. Both reads are capped, and a capped read says so rather
  than presenting a partial diagram as complete. `totals` is measured **before** the cap, so you can see
  what share of the space the model covers. `totals` and the per-type `count`s leave out fork rows (unchosen versions of a record), so each record counts once; `stats` in `space_meta` counts every stored row, fork rows included.
- **`notListed`** says what the model leaves out, and is absent when it leaves nothing out: `{ "entityTypes": 1200, "entities": 1350, "relationships": 0, "edges": 0, "limit": 5000 }`. Every declared type is listed, and so are the two rows in brackets below. Of the other types, the 5,000 with the most records are listed, and of the relationships the 5,000 with the most edges. A relationship is listed only beside both its types. `notListed` numbers the rest, in types and entities, in relationships and edges; `limit` is the 5,000. Links to a type that is not listed are in no number. Nor is an edge whose ends both exist and of which one is a fact, chrono entry or file: it joins no two types, and only `totals` counts it.
- **An entity with no `type` is bucketed as `(untyped)`** rather than dropped, so the per-type counts add up. An edge with no label has the label `""`.
- **A type, a label or an unknown stored kind of more than 200 characters reads `(name over 200 characters)`**, and such types count together in one row. A schema cannot declare a longer name. A record whose id has more than 200 characters counts in its type, but an edge from or to it is dangling, and a link from or to it is not counted. The path of a file may be longer.
- **`properties` lists what the schema declares**, not what records happen to carry. An undeclared type reports `[]` — the model does not infer a schema from data it has not been asked to validate.
- **The model is of one space.** A personal view id is refused here as a missing space, and the model is never merged
  across spaces: two spaces can use one type name for different things, and an edge cannot cross a
  space, so a merged model would show relationships that can never be joined.
