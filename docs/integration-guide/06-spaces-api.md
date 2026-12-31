# Spaces API

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Spaces API

Base path: `/api/spaces`. Deleting a space, and emptying one, is described in [Space Deletion and Wipe](06c-space-deletion-and-wipe-api.md).

### List Spaces

```http
GET /api/spaces
GET /api/spaces?counts=true
```

Returns the spaces the requesting token's `rights` reach: every space for a token
with a floor or `instanceAdmin`, the named spaces for any other. **A personal view is not listed here, because it is not a space** — `GET /api/views` lists yours
([Personal views](06d-personal-views.md)). Instance administrators also receive `retiredSpaceIds`, the ids the 6.0 upgrade
reserved ([Upgrading](02b-upgrading.md)); no one else sees the field. A space set to refuse unknown write fields carries `"unknownWriteFields": "refuse"` ([below](#unknown-top-level-fields-on-a-brain-write-unknownwritefields)).

Add `?counts=true` to include per-space document counts (facts, entities,
edges, chrono). Useful for agents deciding which spaces are populated and
worth querying. A space's `actPending` (here and on MCP `list_spaces`) is the act owed or running on it, shown to instance administrators only: a deletion, wipe or rename of the space, or a restore or migrate of the whole instance ([Admin API](12a-data-management-api.md#post-apiadmindatarestore)); a space with one takes no writes until it completes. It reads `{ kind, since, attempts, state, nextRetryAt?, lastError?, needsAbandon?, backupId? }`: `lastError` is our sentence for the last failure, `needsAbandon` marks a restore whose backup cannot be read, and `backupId` names a restore's backup. Its `kind` is the server's word, and a client that meets a kind it does not know shows the space as busy.

**Response** `200`:

```json
{
  "spaces": [
    {
      "id": "general",
      "label": "General",
      "builtIn": true,
      "description": "Default workspace space.",
      "counts": { "facts": 42, "entities": 10, "edges": 5, "chrono": 3 },
      "maxGiB": 2,
      "usageGiB": 0.05,
      "usageFilesGiB": 0.02, "usageUploadsGiB": 0, "usageRecordsGiB": 0.03, "usagePendingGiB": 0
    }
  ],
  "docExtractionCeiling": "auto",
  "storage": {
    "usageGiB": { "files": 0.02, "brain": 0.04, "total": 0.06 },
    "limits": { "totalLimitGiB": 200, "warnAtPercent": 80 }
  }
}
```

> **Note:** `counts` fields are only present when `?counts=true` is passed. **A space whose count failed in the database has no `counts` key and is named in `countsIncomplete`**, a top-level array beside `spaces` (absent when every count succeeded): it is never an empty space, the listing still answers `200` with the other spaces counted, and the failure is logged. MCP `list_spaces` answers the same, `countsIncomplete` beside `spaces` in its structured answer (its text half stays the bare array, where the failed space has no `counts` either); it used to answer zeros for such a space. `storage.usageGiB` is the instance total (files + brain), and `storage.limits` echoes the configured quota (`totalLimitGiB`, `warnAtPercent`); each space object carries [its own figures](#what-a-space-holds-usagegib-and-its-parts). `docExtractionCeiling` is the instance document-extraction ceiling (`off` / `ocr` / `vlm` / `repair` / `auto`) — the highest mode any space may pick; the admin UI uses it to constrain each space's extraction dropdown. `mediaCeilings` (`{ image, audio, video, text }`, on every `200`) is the same contract per media class: the highest media-embedding level the instance's policy allows (`auto` = no policy limit); offer a space no level above it, because the runtime would cap it silently.

#### What a space holds: `usageGiB` and its parts

`usageGiB` is everything the space holds, which is what its `maxGiB` limits. It is the sum of four figures, so a space that is full says what
fills it:

| Field | What it counts |
|---|---|
| `usageFilesGiB` | the files of the space |
| `usageUploadsGiB` | the parts of uploads that are not finished |
| `usageRecordsGiB` | its records, with what is kept beside them: search vectors, text parts, the triples of a space with RDF |
| `usagePendingGiB` | the vectors and text parts still to be computed for what is stored already |

**Changed in 7.0**: `usageGiB` was the files alone. The instance's `storage.usageGiB.brain` counts the database's indexes too, which belong to no single
space, so the spaces' figures add up to less than the instance's total.

A reading is kept for up to 30 s: a reload within that time measures nothing again, and what was written or deleted meanwhile shows at the next reading.
A deleted file, the end of an upload in parts, a wipe and a rename show at once. A write is never judged by this reading.

#### `usageGiB` can be a FLOOR, and `usageIncomplete` is how you know

A directory the instance cannot read contributes nothing to the figure, and neither do records when the database does not say how much it holds. That used
to be indistinguishable from an empty space — both report `0` — so a quota being approached could read as 0% used, and a hard limit compared
against a floor never fires. A list waits at most 5 s for what the records and unfinished uploads of its spaces take; a space that was not measured by then
shows its last figure, or says so here when it has none, and the lists after it do not wait for that measurement again.

**`usageIncomplete` is present only when the number is a lower bound**, and it names what could not be read.

**Response** (trimmed to the storage fields):

```json
{
  "spaces": [
    { "id": "general", "usageGiB": 0.02, "usageFilesGiB": 0.02, "usageUploadsGiB": 0, "usageRecordsGiB": 0, "usagePendingGiB": 0,
      "usageIncomplete": ["3 path(s) unreadable, first: /data/files/general/x: EACCES", "records: the database did not say how much it holds"] }
  ],
  "storage": {
    "usageGiB": { "files": 0.02, "brain": 0.0, "total": 0.02 },
    "usageIncomplete": { "files": [], "brain": ["dbStats: not authorized on ythril to execute command"] }
  }
}
```

- **Per space** it is a flat list of strings; **instance-wide** it is split by area (`files`, `brain`), because
  the two halves fail for unrelated reasons an operator acts on differently — a filesystem permission versus a
  database grant.
- An **absent** field means the measurement was whole. A caller that ignores the field is never misled about a
  healthy space, only about an unreadable one, which is why it is a field rather than a flag on every response.
- An **absent files directory is not incompleteness**: a space that has never held a file uses no files, and
  reporting that as unmeasurable would put every fresh instance permanently in the degraded state.
- The instance also publishes `ythril_storage_usage_complete{area}` for alerting — see the metrics table in
  `11-setup-api.md`.

**On MCP, `list_spaces` reports the same fields** — `maxGiB`, `usageGiB` with its four parts, and `usageIncomplete` — from the
same measurement.

---

### Create a Space

**The `createSpaces` right** — `POST /api/spaces` needs a token holding `createSpaces` (or instance admin), and a valid `X-TOTP-Code` when MFA applies to it. It is the same predicate `save_space` and a network join ask, and the same `403` sentence on both doors: `This token may not create spaces: creating one needs the createSpaces right, or instance admin.` **The token that creates a space administers it**: the space is added to its `rights.spaceAdmin.spaces` in the same write, unless it already administers the space, and the grant is audited as `token.creator_grant`. An OIDC session has no stored rights to add it to, so its identity mapping decides what it reaches. **Changed in 5.6.0**: this route used to require instance admin.

```http
POST /api/spaces
Authorization: Bearer <admin-token>
```

```json
{
  "id": "research",
  "label": "Research Notes",
  "description": "Papers, notes, and findings from the AI research team.",
  "folders": ["papers", "notes"],
  "maxGiB": 2
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `id` | no | Lowercase `^[a-z0-9-]+$`, max 40 chars. Auto-generated if omitted. |
| `label` | yes | Human-readable display name, max 200 chars. |
| `folders` | no | Pre-create these directories on disk at space creation time. |
| `maxGiB` | no | The most the space may store, records and files together (positive number in GiB). A write there is no room for is refused `507` ([Storage Quotas](17-quotas-pagination-oidc.md#storage-quotas)). |
| `faceDescriptorDims` | no | Width of this space's face descriptors (integer, 64–4096, default 128). Changeable later **only while the space has never held a face descriptor** — see below. |

**`faceDescriptorDims` is refused by the space's STATE, not by the surface you ask on.** The space's face
gallery stores vectors at this width and nothing re-derives them, so re-dimensioning the index under stored
vectors would leave them indexed as a different size — every similarity score wrong, with no error reported
anywhere. That is what the rule protects, and it is why the rule is about vectors rather than about time.

So `PATCH /api/spaces/:id` and the `update_space` MCP tool both **accept** the field, and answer **409** in
exactly two states, each naming the number it found:

| State | Refusal |
| --- | --- |
| The space holds face descriptors | It says how many, and at what width |
| Its face index is built at a different width | It says which width the index is at |

On a space that has never held a face descriptor it succeeds. Sending the width the space already has is
always accepted and changes nothing, so a client re-sending its whole config can still save an unrelated
edit. To move a POPULATED gallery there is still no path: create a new space at the new width and
re-process its images.

Setting it at creation remains the reliable route, because it is the only one that cannot be refused.

Use it when you point `faceRecognition.externalModel` at a recogniser that does not emit 128 dimensions —
most current open models emit 512.

**Response** `201`: the created space object, wrapped in a `space` field:

```json
{ "space": { "id": "research", "label": "Research Notes", "indexStatus": "building" } }
```

> **Async vector-index build:** creating a real space returns immediately with `indexStatus: "building"`. The space is writable straight away, and a `recall` finds what was written in the last few minutes from the collection itself while the Atlas vector indexes finish building and `indexStatus` flips to `"ready"`; older records reach a recall only through the index, and while an index is being built (or rebuilt) over them the answer says `index_not_ready` in `degraded` (this can take up to a few minutes; `"failed"` means a build that really failed or timed out, never a search service that was merely late). While the database's search service is not answering, the space stays `"building"` and `GET /api/spaces` adds `indexWaiting: true` (and `indexWaitingSince`, an ISO time) to it: it is waiting, not failing, and its indexes are built by themselves when the service returns. Both fields are derived when the list is read, never stored and never replicated, and only a `building` space carries them. Poll the space via `GET /api/spaces` if you need to gate recall on readiness. Spaces created before this behaviour have no `indexStatus` and should be treated as ready.
>
> **A collection has a search index only while it holds a record.** A new space starts with none and reads `ready`
> as soon as the check runs; a collection's vector index (and, on `files`, the face gallery) is built when its first
> record arrives and dropped a minute after its last one is deleted (`SEARCH_INDEX_DROP_DELAY_MS`). This is invisible to
> a search: an empty collection answers empty with no `degraded` reason, and (with the default fresh-write window,
> `DUPE_FRESH_WINDOW_MS`; at `0` a first record counts as older and an unbuilt index is flagged) a first record is
> returned at once — the fresh-write channel scores the newest records from the collection itself while their index builds.

**A database that cannot answer while a space is created is a `503`**, retryable and with `Retry-After`, in our words
and never the `409` or `404` of the driver's message that the same failure was once read as ([Auth and limits](03-auth-and-limits.md#a-failure-of-the-store-is-a-503-and-says-so-in-a-field)).

**An id whose space was deleted a moment ago can be `503` `space_still_being_removed`.** A delete gives the search service
15 seconds to drop the deleted space's search indexes and then goes on without it; if that call is still running, a space created
under the same id would have its new index removed by it. So a create under that id waits up to those 15 seconds for the drop to
settle and, if it is still running, answers `503` `{ "error", "code": "space_still_being_removed", "retryable": true }` with
`Retry-After`. Nothing was written: send the same request again. `save_space` answers the same (`Error (503)`, `structuredContent`
`{ "outcome": "retry", "code": "space_still_being_removed", "retryable": true }`), and so does a rename whose `newId` is such an id
([Rename a Space](#rename-a-space)).

---

To read several spaces under one id, make a [personal view](06d-personal-views.md#make-one-over-several-spaces): it creates no space.

---

### Rename a Space

```http
PATCH /api/spaces/:id/rename
Content-Type: application/json
Authorization: Bearer <admin-token>

{ "newId": "new-space-name" }
```

`newId` must be lowercase alphanumeric + hyphens, 1-40 chars (`/^[a-z0-9-]+$/`).

Instance admin, or a token administering the space (`spaceAdmin`), with `X-TOTP-Code` when MFA applies. MCP:
`space_rename` with `{ "space", "newId" }` — the same caller, answer and refusals.

The rename atomically:

- Moves all MongoDB collections (facts, entities, edges, chrono, tombstones, files, etc.) to the new prefix.
- Moves the file directory from `/data/files/{old}` to `/data/files/{new}`.
- Updates all network `spaces[]` arrays and records the old id in each network's `spaceMap`, so the space
  keeps crossing the wire under the id the network knows it by. A space that was already mapped keeps its
  network id as the first key and gains the old local id as an inbound alias — kept for members that joined
  under that name. Renaming a space back to its network id removes the mapping instead.
- Moves every token's rights for the space to the new ID: its `rights.perSpace` row, and its entry in
  `rights.spaceAdmin.spaces` when the token administers the space by name.

**Response** `200`:

```json
{ "space": { "id": "new-space-name", "label": "My Space", ... } }
```

| Status | Meaning |
|--------|---------|
| `400`  | Invalid `newId` format, or trying to rename a built-in space (e.g. `general`) |
| `404`  | Source space does not exist |
| `409`  | `newId` already exists |
| `409`  | The database still holds collections of `newId` with [links from before 5.0](04g-links-api.md#data-from-before-50). Nothing is moved; the sentence names the way out |
| `409`  | The space, or `newId`, is one of the two a held rename names: an earlier rename was interrupted after part of the data had moved, and before it could finish its new id was given to another space or its old space left the config. `DELETE /api/spaces/:id` and both wipe doors refuse both spaces the same way, and the wipe doors refuse either space while an interrupted rename between them is not over. The sentence names the two; an admin sorts out which data belongs to which space and then removes that rename's entry from `pendingSpaceOp` in `config.json` (an entry under its `behind` is another operation and takes its place; while the [last line of a start says to leave](#a-rename-or-a-deletion-that-could-not-be-finished) the entry, leave it). Taking either space out of the config does not end it. Until then neither space syncs with a peer, and whoever may read `newId` can see what had moved into it; a change made in `newId` meanwhile, a delete or a file move included, can reach what had moved too, so settle it before anyone works there. Every other space can be renamed, deleted and wiped meanwhile |
| `409`  | The rename had failed part-way, and an admin ended it since by removing its entry from `pendingSpaceOp` in `config.json`. Nothing is renamed by this answer: the space keeps its old id, and what had moved stays under `newId`. To finish the rename instead, an admin puts the entry back (`{ "type": "rename", "spaceId": "<old id>", "newId": "<new id>", "startedAt": "<ISO time>" }`) and the rename is repeated |
| `409`  | `code: "space_name_in_use"` — another space already syncs under `newId` in one of this instance's networks; nothing is moved. Pick another name |
| `409`  | `code: "space_being_restored"` or `"space_being_migrated"` — a restore or migration of the instance stands, so the rename is refused at once and nothing is registered; send it again once the act completes ([acts](06c-space-deletion-and-wipe-api.md#every-kind-of-act)). A standing deletion or wipe of the space is refused `409` as well, without a code |
| `500`  | Rename refused part-way: what moved is moved back and the space stands whole under its old name, and the rename is over (repeat it). If collections stood under `newId` before this rename, the answer names them, leaves them where they are and does not call the space whole: they are a deleted space's, or this space's own from an earlier failed rename whose entry an admin removed (see the `409` row above for the way to finish that one). If a move back is refused too, the answer names what stays under `newId`, the space stays closed to writes, and repeating the same rename finishes it. If `newId` was given to another space meanwhile, no repeat can finish it: the answer is the `409` of a held rename (above) at once. Nor while one collection holds records under both ids: the answer names it on every repeat, none of its records is dropped, and an admin sorts them out, but not while the last line of a start says to leave [the entry](#a-rename-or-a-deletion-that-could-not-be-finished). The sentence names which step stopped, in our words, with no server path in it |
| `503`  | `code: "space_still_being_removed"`, `retryable: true`, with `Retry-After` — `newId` is the id of a space deleted a moment ago whose search-index drop is still running; nothing is registered or moved. Send it again in a few seconds ([Create a Space](#create-a-space)) |
| `503`  | The database could not answer, in a step of the rename or while finishing a pending one. Retryable, with `Retry-After`, in our words and not the driver's; it is never reported as one of the refusals above ([Auth and limits](03-auth-and-limits.md#a-failure-of-the-store-is-a-503-and-says-so-in-a-field)) |

**A rename or delete that did not finish does not block the next one.** Each records its intent before it moves
anything, and an interrupted one is finished forward (a delete is never undone; a rename that the store refused is moved back, see the `500` row above). That used to happen only at
restart, so until then every other rename and delete answered `500` *"… is still pending … It resumes
automatically on restart"*. Now the next rename or delete on the instance finishes the pending op first and then
proceeds; it is refused only when finishing it fails again, and the `500` then says *"resuming it just now did not
complete: …"* followed by the reason. A space being deleted or renamed away also stops taking file writes at once, so the
media worker cannot keep writing under a tree the delete is removing.

#### A rename or a deletion that could not be finished

A start takes an interrupted rename or deletion up again before it serves a space. When it cannot finish it and a link
[from before 5.0](04g-links-api.md#data-from-before-50) can depend on it, the start ends, and its last line gives the reason. No link is lost as long
as nothing is changed by hand: leave the entry in `pendingSpaceOp`, move no collection and no file, and do not start the data on 6.5.

1. Stop the server and copy the database (`mongodump`), the files directory and `config.json`.
2. Repair what the reason names, for example a full disk, a folder that cannot be written or a database that does not answer, and start this version
   again. It finishes the operation, or its last line gives the next reason.
3. When the reason stays the same, or says that the new id was given to another space or that the old space left the config, open an issue with that
   line. Which records belong to which space then has to be read out of the data itself.

---

### Re-embed backfill

```http
POST /api/spaces/:id/reembed
Authorization: Bearer <token with knowledge:admin on the space>
```

**Also `POST /api/space_reembed` and the `space_reembed` MCP tool** — same arguments, same rung (and a personal token the instance asks the second factor of is refused `403` by the tool: it cannot present the code), same
procedure. The tool arrived at 5.0: the capability had existed on REST since 4.4 and was invisible to the
parity check because the capability map paired this route with `space_reindex`, which does the opposite
thing. If you are choosing between them, read the next paragraph but one.

**A personal view id is not a space and answers as a missing space (`404`) here and on `reindex`, on REST and on MCP,
before any work is queued** — a view holds no records and no index; backfill or reindex each member by its own id.

Queues an embedding job for every record in the space that the embedding worker would change: one that **has no vector** (none
stored, or a stored `null` or `[]`), or whose **stored text is stale**. This is the way back from `suppressEmbeddings`: suppression
leaves records unembedded, and nothing revisits them on its own, so recall stays blind to whatever was written while it was on.

It is also the repair for an embedding that never got queued (an enqueue failure is swallowed rather than failing the
write). An **updated** record keeps the vector and lexical text of its previous content, which "has no vector" cannot see:
it is found by comparing each record's stored text with the text it builds today. A suppressed record is owed a job when its
lexical text is missing or old (the job writes the text, no model call) or it still holds a vector (the job removes it); a derived
record with no text of its own, while it still holds a vector or a text (the job clears them). **It reads every record of the space
once per call**; `limit` bounds what is queued, never what is read.

> **This is not `reindex`, and the two are easy to confuse because both re-embed.**
>
> | | this | [`POST /api/brain/spaces/:spaceId/reindex`](04d-brain-ops-api.md) |
> |---|---|---|
> | touches | only the records the worker would change, chiefly **no** vector or a **stale** stored text | **every** record, rebuilt even when its text is unchanged |
> | for | the way back from `suppressEmbeddings` | recovery after changing embedder, model, dimensions or prefix scheme |
> | returns | counts, awaited — the counts are the answer | `status: "started"`; progress is `reindexRun` on `space_meta` / `reindex-status` |
> | bounded | `limit`, and `truncated` tells you to call again | runs to completion in the background, and survives a restart (a run its server could not resume at start is picked up by a watcher; see [Reindex](04d-brain-ops-api.md)) |
>
> Both QUEUE their records for the embedding worker, and both yield to local writes: the worker takes a write
> somebody is waiting to search for ahead of a backfill, and a backfill ahead of a reindex, while giving each lower
> lane at least one claim in eight so none waits for ever. A record a peer sent waits with the backfill. A derived
> record with no text of its own (a face crop, a converted copy of a document) is a candidate only while it still holds a vector or a
> text to clear, so a second call after the queue has drained reports `enqueued: 0` — except for a record whose text **cannot be
> built** (a field of the wrong type, which a sync can store): owed on every call, its job fails in `list_embed_jobs` until corrected.
>
> Reaching for `reindex` when you wanted this one re-embeds the whole space to fix a handful of records.

**Body — all fields optional.** An empty body sweeps every record kind at the default limit.

| Field | Description |
|-------|-------------|
| `kinds` | Narrow the sweep: any of `fact`, `entity`, `edge`, `chrono`, `file`. Omitted means all five. |
| `limit` | Maximum records to queue in one call. Default 5000, maximum 50000. |

An unknown field is a `400` rather than being ignored — a caller who meant to narrow the sweep and silently got
all of it would be worse off than one who got an error.

**Response** `200`:

```json
{
  "spaceId": "research",
  "enqueued": 1284,
  "skippedSuppressed": 0, "stale": 12,
  "byKind": { "fact": 900, "entity": 384 },
  "remaining": 0,
  "truncated": false
}
```

| Field | Meaning |
|-------|---------|
| `enqueued` | Records a job was queued for. Embedding happens in the background afterwards. |
| `skippedSuppressed` | Suppressed records left alone: suppression **still applies**, their text is current and they hold no vector. A suppressed record with stale text, or one still holding a vector, is not one: it is queued. See the note below. |
| `stale` | Of `enqueued`, the records whose stored text differs from their current text and that hold a vector (made from text the record no longer has) or are suppressed (their lexical text is missing or old). A record with no vector that is not suppressed is queued without counting here; a stale record past `limit` counts in `remaining` only. |
| `byKind` | Where the gap was, per record kind. |
| `remaining` | Records left after `limit` **that are owed a job**. Counted over the whole space, not over this page, each once: `enqueued + remaining + skippedSuppressed` counts each owed or skipped record exactly once (a record already up to date is in none). A suppressed record whose text is current and that holds no vector is never counted here, nor is a vector made by an earlier model (a [reindex](04d-brain-ops-api.md)'s job) or a chunk whose parent file is gone and that holds no vector (the chunk sweep's). See the note below. |
| `truncated` | `true` when `remaining > 0` — call again to continue. |

> **Turn suppression off first.** A record still suppressed at any tier (for a file, also its parent) is never given a vector, so that a
> backfill cannot re-index what an operator asked to keep out of recall. Running this while suppression is on is not an error: it
> writes searchable text only, and what it leaves alone comes back under `skippedSuppressed`, which tells you the setting is still on.

**It queues rather than embeds.** A large space would time out mid-way through inline embedding, having done
partial work with no record of where it stopped. Queuing is idempotent per record, so repeating the call over the
same space converges instead of duplicating work. **Nothing is truncated silently** — when more candidates remain than
`limit` allowed, `remaining` says how many.

**`remaining` counts only work that is owed, and that distinction is load-bearing.** A suppressed record whose text is current and that holds no vector never reaches `remaining`; it is reported under `skippedSuppressed`. A space whose suppression is still on, with every text current and no vector held, answers `remaining: 0`, `truncated: false` — *there is no work*, which is not *there is work left*. A suppressed record whose text is stale is owed its text (no model call): it is queued, counted in `stale` and `enqueued`, in `remaining` when past `limit`, and never under `skippedSuppressed`.

**The call reads the whole space each time, and there is no cursor.** A repeat call re-reads from the start, and what you queued stays stale until the worker has drained it, so `enqueued` and `remaining` do not move before then.

> **Fixed in 2.6.1.** `remaining` once counted suppressed records and the query had no sort, so a page of suppressed records at the front blocked every embeddable record behind it and `truncated: true` never converged. It terminates now.

---

### File stamp report

```http
POST /api/spaces/:id/file-stamp-report
Authorization: Bearer <instance-admin token>
```

**Also `POST /api/file_stamp_report` and the `file_stamp_report` MCP tool** — the same arguments, the same answer, the
same refusals.

Between 4.0 and 5.5 an instance that pulled a peer's file bytes wrote the file row under **its own** author and a
fresh local seq, instead of keeping the peer's — a *stamp*. The stamp is still there: the real author's later edits
lose the seq compare, a delete the author makes is judged against the wrong author, and a network with `merkle: true`
logs `MERKLE_DIVERGENCE` every cycle for a space where nothing else is wrong. This reports which file rows of one
space this instance **likely** stamped, and the evidence for each. **It is a report only**: no automatic repair exists,
because a row this instance genuinely uploaded cannot be told from a stamp by anything stored here (see
[the decision record](../decisions/08-a-file-stamp-is-reported-never-repaired.md)). The repair is a manual act on the
file's real author's instance.

**What it does.** It reads the local file rows of the space that are *candidates* (below), then asks each peer holding
the space — through the networks that currently carry it, one peer at a time — for its file feed
(`GET /api/sync/filemeta?full=true`, the feed a pull reads) and compares row by row. **No path is sent to a peer**; it
reads their feed. The feed rows it keeps are held in memory for the run and dropped at its end.

**What it writes.** No file row, counter or space collection. It records **one audit entry**, `file.stamps.reported`,
for the call — written as an act, not a read, because the call spends this instance's credentials on its peers (see
[Audit Log](13-audit-log-api.md)).

**Who may call it.** Instance admin only, on all three doors. A token that is read-only, an ordinary write token, or
one that administers this space but is not instance admin is refused — `403` on both REST doors, and on MCP the
tool error every MCP refusal is: the report names peer instances and spends the instance's peer credentials, as the
manual network sync routes do. The MCP tool is hidden from `tools/list` for any other token.

**Cost.** It shares the five-a-minute heavy-call budget with `delete_space_data` and ingest starts, one count per token
across the three doors; the sixth call in a minute is a `429` whose sentence names the report. While a report for a
space is running, another call for that space is a `409` on every door. A space that does not exist is `404`, and so is a personal
view id: a view holds no rows, and this report is not a read a view takes.

**Body — all fields optional.**

| Field | Description |
|-------|-------------|
| `limit` | Rows per answer: an integer 1–5000. Default 1000. |
| `after` | A path: the `nextAfter` of the previous answer. A string of at most 1024 characters. A cursor only — it is never read as a file path. |

An unknown field, or a value of the wrong type or outside the range, is a `400` naming the parameter, on every door.

**Candidates — the rows it reports on.** A file row of this space that is live (not deleted), authored by this instance,
and carries a `syncBase` entry for a peer (a record that this instance exchanged the bytes with that peer). Three kinds
of row are **not** listed, and the answer states each rule in one sentence in `rules`:

- a row a peer authored: one this instance may have edited cannot be told from a legitimate local edit;
- a row with no `syncBase` entry, which includes every file moved here — a move drops it, so there is nothing to compare;
- a deleted row.

**Response** `200`:

```json
{
  "space": "research",
  "startedAt": "2026-10-09T08:00:00.000Z",
  "candidates": 2,
  "checked": 2,
  "likely": 1,
  "cannotTell": 1,
  "truncated": false,
  "rows": [
    {
      "path": "docs/spec.pdf",
      "verdict": "likely-stamped-here",
      "reason": "…",
      "ours": { "seq": 1042, "createdAt": "2026-08-01T00:00:00.000Z", "updatedAt": "2026-08-01T00:00:00.000Z", "sha256": "…" },
      "peer": { "instanceId": "…", "author": "…", "seq": 7, "createdAt": "2026-06-01T00:00:00.000Z", "updatedAt": "2026-06-01T00:00:00.000Z", "sha256": "…" }
    }
  ],
  "rules": ["…"]
}
```

| Field | Meaning |
|-------|---------|
| `space` | The space reported. |
| `startedAt` | When the run started. |
| `candidates` | Rows in this answer — each gets a verdict. |
| `checked` | Rows the run reached a conclusion about. A row it could not reach before its total deadline says so as its reason and is not counted here. |
| `likely` / `cannotTell` | Rows by verdict; they add up to `candidates`. |
| `truncated` / `nextAfter` | `truncated: true` means there are more rows after this page; send `nextAfter` (the last row's path) as `after` to continue. |
| `rows` | Ascending by path. `ours` is the local seq, times and hash as read; `peer` is the peer whose feed the verdict rests on, named by instance id only. |
| `rules` | One sentence per exclusion rule (above). Never a count, never a path. |

**The verdict is `likely-stamped-here` or `cannot-tell`, and `likely` is as far as it goes.** A row is *likely* only
when every piece of evidence holds: a peer holding the space reports an author that is **that peer** (not this
instance, and not a third instance), the peer's copy was created more than two minutes earlier than this one, both
sides carry the same `sha256`, and nothing in the row's description, tags or properties was edited here (a description
this instance made from the bytes, or the peer's own words copied in by the 5.6.3 drain, does not count as an edit).
`reason` is a fixed sentence from one enumerated set; it never carries peer text. A *cannot-tell* row says which piece
of evidence was missing: the peer says the author is this instance, names a third author, holds nothing or only an
arrival placeholder for the path, the creation times are within the tolerance or unparsable, a hash is absent or
differs, the row's description was edited here, the peers disagree, or the peer could not be asked (unreachable,
refused, too old to serve the feed, address refused, no credentials, or not reached before the deadline).

**Read a `likely` row as a lead, not a finding:**

- The peer is the only witness, and could claim this instance's own file. The same bytes created independently on both
  sides cannot be excluded from the data.
- **The named peer may itself hold a stamp.** A relay that pulled the file from the real author and stamped it
  reports itself as the author; it is named, wrongly. The wire carries nothing that tells the two apart.
- **A clock off by more than two minutes can turn a genuine own file into `likely`.** The tolerance is a fixed constant
  of the report, not the stamp-skew warning setting (`stampSkew.warnMinutes`), and no setting changes it.
- A `likely` row can occur on any network type — a peer's seq at or above the stamp's makes this instance's push be
  refused — but is most common where files only flow one way into this instance: a pull-only or subscriber relation, or a
  braintree child.
- Each row shows both seqs and both creation times. An edit on the peer replaces this instance's row only once that
  instance's counter passes this row's seq.

**Bounds.** One feed page times out after 10 s; the whole run after 60 s, which is below the HTTP timeouts. Peers are
walked one at a time, each from the start of its feed and at most 50 pages of 500 rows, so a file whose row lies further
into a peer's feed is `cannot-tell` (not reached) on every call, whatever `after` says. A peer that refuses, is too old,
or fails stops being asked for the run and every row it would have answered is `cannot-tell`; nothing is retried. A peer
in several networks that carry the space is asked through one, the first by network id that answers.

---

### Update a Space

```http
PATCH /api/spaces/:id
```

Update space properties. Requires an admin token (+ TOTP if MFA is enabled). At least one of `label`, `description`, or `meta` must be provided.

> **A SPACE ADMINISTRATOR reaches this route too, for its own space.** A token holding the `admin` rung on all
> four areas (`knowledge`, `files`, `schema`, `dataQuality`) of space X administers X, and may change X's
> settings without being an instance admin. Administering X grants nothing on space Y: the check is against the
> space id in the URL, not against "administers something".
>
> **`maxGiB` is the exception and answers `403`.** It is that space's share of the *host's* disk, so it is the
> instance's to give. Every other field in the body is accepted. The refusal names who can change it, so the
> right escalation is obvious rather than guessed.
>
> The same admission applies to `PATCH :id/rename` — a space's own configuration. It does **not** apply to
> `POST /api/spaces` (create), `POST /api/spaces/reorder`, or `DELETE /api/spaces/:id`: those are
> instance-shaped, and destroying a space is not one of its settings.
>
> **And `PATCH :id` itself is now governed FIELD BY FIELD**, since 4.4. See the table below: a `files`
> writer can set a media level without being handed the whole space, and `maxGiB` still needs the instance
> administrator. A body mixing a field you may set with one you may not is refused WHOLE, with every
> refused field named — a half-applied settings save is worse than a refused one.
>
> **The other five routes this note used to list have moved DOWN rather than out**, in 4.4: `PUT :id/schema`,
> the single-type `PUT`/`DELETE` on `:id/meta/typeSchemas/...`, `POST :id/validate-schema` and
> `POST :id/rebuild-indexes` are now guarded at the area rung they advertise. A space administrator holds
> `admin` on all four areas, so every one of them still admits the same people — through the rung instead of
> through a separate check, which is what makes the rights panel's rows true.
>
> MFA is unchanged. A space administrator is still a human with an authenticator, and exempting one would make
> the role a way around an instance-wide second factor.

**`POST :id/validate-schema` answers `staleGuards` beside `violations`**: `[{ _id, label }]`, the stored edges that
hold a write guard for a subject they are not under (the guard is this instance's own lock on a functional label's
subject, and no read returns it). They are not schema violations, so `violations` is unchanged.
It checks one record you send (`sample`) or the stored data, and pages by `after` / `nextAfter`.
See [Validate Schema](06a-schema-api.md#validate-schema-dry-run).

**A schema field in the body is parsed before anything is stored, and refused as `{ "error", "issues" }`** — a rule the
instance could not apply, a name that is an object's internals, a `$ref` of the wrong kind. Every type the body
carries is judged, changed or not, so a type sent back whole with a rule that no longer compiles is refused and the
stored rule is fixed in the same save. On a space in networks the write is merged and priced against the space's
**own** definitions and proposes only what it changed; see [Network Schema Layers](06a-schema-api.md#network-schema-layers).

#### Unknown top-level fields on a brain write (`unknownWriteFields`)

This instance's answer to a top-level field a brain write does not take (`"refuse"`; `"warn"`, `""` or `null` clear
it): [Brain API](04-brain-api.md#a-create-tells-you-which-fields-it-did-not-understand) describes it.

#### What each field in the update body requires

Every field answers to the area that owns it rather than to the route, and a refusal is a `403` naming each field
and its requirement. The table moved to [Tokens API → What each field of the space update body requires](07-tokens-api.md#what-each-field-of-the-space-update-body-requires);
the schema fields in it (`meta.typeSchemas`, `meta.validationMode`, `meta.strictLinkage`, `meta.stampSkew`,
`meta.rules`, `targetNetwork`) are described in the [schema guide](06a-schema-api.md), `meta.rdf` in [Exports](06f-exports.md#rdf-names-metardf-and-iri).

**Optimistic concurrency (`If-Match`).** Meta writes are last-write-wins by default: if two clients read a space, both edit it, and both save, the second save replaces the first in full. To make your write conditional, send the `meta.version` you read as an `If-Match` header:

```http
PATCH /api/spaces/research
If-Match: 7
```

If the space's `meta.version` is no longer 7, the request is rejected with **412 Precondition Failed** and a body naming both versions — re-read the space, re-apply your change, and retry:

```json
{
  "error": "Space meta has changed since you read it (you expected version 7, it is now 9). Re-read the space and re-apply your change.",
  "expectedVersion": 7,
  "currentVersion": 9
}
```

Notes:

- **The header is optional.** Omit it and the write proceeds unconditionally, exactly as before — existing clients are unaffected.
- `meta.version` is returned by `GET /api/spaces`. A space that has never had meta written is version `0`, so `If-Match: 0` means "only if nobody has configured this yet".
- Bare (`7`), quoted (`"7"`) and weak (`W/"7"`) forms are all accepted, as is `*` (matches any existing space).
- A value that is not a version — `If-Match: abc` — is rejected with **400**, never ignored. Silently ignoring an unparseable precondition would give you the false impression that your write was protected.
- The same header is honoured by **every route that writes space meta**: `PUT /api/spaces/:id/schema` (checked before that route writes its schema backup file), and the single-type `PUT` and `DELETE` on `/api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName`.

**Read-modify-write needs no stripping step.** `GET /api/spaces/:id/meta` returns the meta fields alongside
`version` and `updatedAt`, which the server owns and you cannot set. `PATCH` **ignores** those (and
`previousVersions`) rather than rejecting the request, so you can send back what you read:

```http
GET  /api/spaces/research/meta      →  { "spaceId": "research", "spaceName": "Research",
                                          "purpose": "...", "typeSchemas": { ... },
                                          "version": 7, "updatedAt": "...", "stats": { ... } }

PATCH /api/spaces/research          →  { "meta": { "purpose": "...", "typeSchemas": { ... },
                                                   "version": 7, "updatedAt": "..." } }   ✅ accepted
```

Ignoring is not accepting: the version the `If-Match` check reads cannot be written from a request body, and
the server still bumps it.

**Two things `meta` still rejects with a `400`, both deliberately:**

- **The response envelope.** `spaceId`, `spaceName` and `stats` are the shape of the `GET`, not part of `meta`.
  Posting the whole response body as `meta` is a real mistake and you should hear about it.
- **Any other unknown key.** A typo like `validationMdoe` must not be silently ignored — you would come away
  believing you had turned validation on. The tolerance covers only the fields that genuinely belong to `meta`
  and that we ourselves emit.

#### The same rule now applies at the TOP level of every space body

Until 3.1 the rule above stopped at `meta`. The outer body dropped anything it did not recognise, so one
misspelling got two different answers depending on how deep it sat:

```http
PATCH /api/spaces/research   { "meta": { "validationMdoe": "strict" } }   →  400  refused
PATCH /api/spaces/research   { "label": "x", "validaitonMode": "strict" } →  200  label applied, typo gone
```

**This is a breaking change.** A request carrying a field the API ignores now returns `400` naming the key,
where it used to return `200`. If you have been sending one, you will hear about it on the first call rather
than discovering later that a setting never took effect — which is what a misspelt `faceDescriptorDims` did:
it created a space at the default descriptor width and reported `201`.

**Round-tripping still works.** The fields a listing emits that a `PATCH` does not accept — `id`, `builtIn`,
`folders`, `usageGiB` and its parts, `indexStatus`, `networks` — are stripped before validation, the same way
`version` / `updatedAt` / `previousVersions` / `needsReindex` already were inside `meta`. So taking a space
out of the list, editing one field and writing the whole object back is still the supported pattern:

```http
GET   /api/spaces            →  { "spaces": [ { "id": "research", "label": "Research",
                                                "builtIn": false, "folders": [], "usageGiB": 0.4,
                                                "indexStatus": "ready", "meta": { ... } } ] }

PATCH /api/spaces/research   ←  that entry, unchanged except "label"                        ✅ accepted
```

Only fields we ourselves emit are dropped. Anything else is a typo, and a typo is refused.

A single space has no endpoint of its own: read it from the listing above, or read its metadata from
`GET /api/spaces/:id/meta`.

**Removing a type schema.** `PATCH` deep-merges by default, so omitting a type does not delete it; naming a type replaces its whole definition in the layer written, so send the complete type as `GET /api/spaces/:id/meta` returned it plus your change (send `If-Match` to refuse a write over a version you have not read) — a merge that could delete would make every PATCH potentially destructive, and a client that round-trips a space would silently drop schemas whenever its serialiser emitted `null` for an unset field. There are three ways to delete:

- `DELETE /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName` for one type (404 if it does not exist).
- `PUT /api/spaces/:id/schema` to replace the whole map. On a space in no network it writes a timestamped backup of the previous schema first and then applies the replacement at once. On a networked space it is a vote, like every schema write there but the [schema from RDF](06f-exports.md#rdf-schema-import), which refuses a networked space: it opens a round (`202 vote_pending`, or `200` where this instance's own yes carries it; a pub/sub subscriber's edit opens none on that network and is written to its own definitions), nothing is written until the round passes, and a passed round applies as a **merge**, so a type the replacement leaves out is kept (see [Replace Full Schema](06a-schema-api.md#replace-full-schema-bulk-overwrite)).
- `PATCH /api/spaces/:id` with `"typeSchemasMode": "replace"` alongside `meta.typeSchemas`. The payload becomes authoritative: types absent from it are removed. This is the same request as any other meta change, so it takes the same network-vote path.

```jsonc
// Authoritative: the space ends up declaring exactly `flow`, and nothing else of any kind.
PATCH /api/spaces/flows
{ "typeSchemasMode": "replace",
  "meta": { "typeSchemas": { "entity": { "flow": { "namingPattern": "^f-" } },
                             "fact": {}, "edge": {}, "chrono": {} } } }
```

**A type and a property can each say what they are FOR, in prose.** `description` on a type schema (4000
characters) and on any `propertySchemas` entry (2000) is free text that is stored, returned by
`space_meta` and by the space listing, and **never parsed**. The type says a value is a number;
the property description says it is the retry BUDGET rather than the retry count.

```jsonc
PATCH /api/spaces/ops
{ "meta": { "typeSchemas": { "entity": { "service": {
    "description": "A running service we operate. One record per deployed instance, not per repository.",
    "propertySchemas": {
      "retries": { "type": "number", "description": "How many are allowed, not how many happened." }
    } } } } } }
```

**It is deliberately prose and not an ontology.** The need it answers — an agent working out which type
to write to, which property carries meaning, whether two types in different spaces are the same thing —
has a MODEL as its reader, and a model reads sentences. What prose cannot do is anything the ENGINE must
act on: a query cannot widen to subtypes it cannot parse, and `traverse` cannot follow a hierarchy
because a sentence says there is one. Those stay unbuilt until something would act on them, because a
vocabulary that nothing enforces looks machine-readable and is not — which is worse than prose, not a
lesser version of it.

**A regex that cannot be evaluated is refused here, with a `400` naming the construct.** `namingPattern` and
`propertySchemas.*.pattern` are both checked when the schema is saved: a quantified group containing a
quantifier — `^D[0-9]+:[0-9]+(,D[0-9]+:[0-9]+)*$`, the ordinary way to write "a comma-separated list of
these" — can backtrack exponentially, so the server will not run it against a value. Rewrite it without the
group; a character class usually does the same job (`^D[0-9]+:[0-9,:D]*$`).

The refusal is at save time because the alternative is worse and used to be the behaviour: the pattern was
stored, never applied, and every write of that type was rejected with `does not match pattern` — naming the
caller's value for a check that never ran. A pattern stored before this now reports `pattern not evaluated,
so nothing was checked`, which points at the schema instead.

`typeSchemasMode` defaults to `merge`, which is the behaviour this endpoint has always had: a type you do not name is kept, and naming a type replaces its whole definition in the layer written (a network's composed type still unions layers), so a property you leave out of a named type is dropped. Under `replace`, a knowledge type sent as `{}` clears it, and omitting a knowledge type entirely also clears it — so send all four keys unless you mean to empty the ones you leave out. Omitting `meta.typeSchemas` altogether still changes nothing, in either mode; `replace` says how to apply schemas that are present, not that absent ones should be erased.

```json
{
  "label": "Research Notes (Updated)",
  "description": "Updated description surfaced to MCP clients as space-level instructions.",
  "meta": {
    "purpose": "Team engineering knowledge base.",
    "validationMode": "strict",
    "typeSchemas": {
      "entity": {
        "service": {
          "namingPattern": "^[a-z][a-z0-9-]{1,60}$",
          "propertySchemas": {
            "status": { "type": "string", "enum": ["active", "deprecated", "planned"], "required": true },
            "score":  { "type": "number", "minimum": 0, "maximum": 100, "mergeFn": "avg" }
          }
        },
        "team": {},
        "technology": {},
        "concept": {}
      },
      "edge": {
        "depends_on": {},
        "owns": {},
        "related_to": {}
      },
      "fact": {
        "default": {
          "propertySchemas": {
            "count": { "type": "number", "mergeFn": "sum" }
          }
        }
      }
    },
    "strictLinkage": true
  }
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `label` | no | New display name, max 200 chars. |
| `meta` | no | Space schema definition (see [Schema Validation](06a-schema-api.md#schema-validation) below). |

**Response** `200`: the updated space object.

If the space participates in a network and `meta` is included, the update opens a governance vote in every network
carrying the space. **When this instance's own vote already passes a round, it concludes at once** — a club
organiser, a pub/sub publisher, or the only member of a closed network — and the answer is the ordinary `200` with
the updated space. Otherwise the change waits for the other voters and the answer is `202` (`round` is as [the vote list](08-networks-api.md#list-open-vote-rounds) shows it, `summary` included):

```json
{ "status": "vote_pending", "rounds": [{ "networkId", "networkLabel", "roundId", "round" }], "message": "Meta change requires network vote" }
```

**Two meta votes can be open at once, and they no longer overwrite each other.** A round records the
fields it proposes and the `meta.version` it was computed against; when it passes, only those fields are
applied, re-merged into whatever the meta says at that moment. Rounds stay open for
`votingDeadlineHours`, so a second proposal landing before the first concludes is ordinary — previously
the later round wrote back a full snapshot taken when it opened, silently reverting the earlier one's
edit with a correctly-recorded carried vote to hide it.

When two rounds change the **same** field the later one to conclude wins: the network voted for that
value, and refusing to apply a carried motion would relocate the silent loss rather than remove it. The
overwrite is written to the server log naming the field, the round's base version and the current one, so
the superseded operator can find out.

A round proposed by a peer running an older build carries neither field and is applied wholesale, exactly
as before — its proposer computed the snapshot as the complete intended result, so field-merging an
unknown changed-set would apply nothing at all.

> **MCP tool:** `update_space` — accepts `label` and `purpose`. Requires administration of the space (`rights.spaceAdmin`) or of the instance.

---

### Get Space Meta

```http
GET /api/spaces/:id/meta
Authorization: Bearer <token>
```

Returns the full schema definition for a space along with derived stats.

| Parameter | Default | What it does |
|---|---|---|
| `resolve` | `true` on both doors | A type linked to the schema library comes back as its stored reference AND the library entry's definition, side by side: `{ "$ref": "library:service-v1", "description": …, "propertySchemas": { … } }`. `?resolve=0` (or `false`, or any value but `1`/`true`) returns the stored form alone, `{ "$ref": "library:service-v1" }`. MCP `space_meta` takes the same `resolve` (a boolean) with the same default. A reference this instance cannot resolve reads `{ "$ref": …, "_unresolvedRef": … }` |

**A library type writes back whole.** Every door that accepts type schemas — `PATCH /api/spaces/:id` and MCP
`schema_update`, `PUT /api/spaces/:id/schema`, the single-type `PUT`, `POST /api/spaces` and `save_space`, the
dry-run validate — treats the definition beside a `$ref` as the server's: sent back exactly as the meta returned it,
it is dropped and the reference is stored, so a `GET` → edit elsewhere → `PUT` round trip never cuts a type loose from
its library entry. **An edited field beside a `$ref` is a `400`** naming the field: the type's definition is the
library entry, so the edit would otherwise be lost. Change the entry (`PUT /api/schema-library/:name`), or drop
`$ref` to define the type inline. The same `400` arrives if the entry itself changed after you read the meta — read
it again.

**`stats` and `actualSchema` are current as of the last committed write.** Both come from what the space holds,
kept between reads and replaced by the first read after any write to the space's records, edges, links, chrono
entries or files — so a meta read costs the same on a space of a hundred thousand records as on an empty one,
and a read after a write shows that write. The declared schema is read fresh every time, so a schema edit shows at
once. A restore (Settings → Database) empties the kept answers, as it does every other thing derived from the
old database.

**Requires `schema: read` in that space** (`knowledge: write` includes it). Any other token is refused with
`403` — as are `GET /api/spaces/:id/completeness` and the single-type
`GET /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName`. Before 2.8.0 these three answered `200` for any
authenticated token, which is a fixed defect rather than a behaviour to rely on: a space's `purpose`, `usageNotes` and
type schemas are readable only by tokens that may reach the space.

> **A bare space id — `/api/spaces/<id>` with no sub-path — is not an endpoint.** It answers
> `404 {"error":"Not found"}`, the generic API catch-all, for **every** id, whether or not your token may reach it. So
> that status carries no information about permission and must not be branched on. Use the `/meta` route above
> instead: it answers `403` when scope refuses and `404 {"error":"Space 'x' not found"}` when the space genuinely does
> not exist, and the two bodies are how you tell them apart.

**Response** `200`:

```json
{
  "spaceId": "eng-kb",
  "spaceName": "Engineering Knowledge Base",
  "purpose": "Team engineering knowledge base.",
  "usageNotes": "Markdown-formatted usage guidance for the web UI.",
  "validationMode": "strict",
  "typeSchemas": {
    "entity": {
      "service": {
        "namingPattern": "^[a-z][a-z0-9-]{1,60}$",
        "propertySchemas": {
          "status": { "type": "string", "enum": ["active", "deprecated"], "required": true }
        }
      },
      "team": {}
    },
    "edge": {
      "depends_on": {},
      "owns": {}
    }
  },
  "stats": { "facts": 142, "entities": 53, "edges": 87, "chrono": 12, "files": 31 },
  "needsReindex": false,
  "reindexRun": { "running": false, "remaining": 0, "failed": 0 },
  "invalidRules": [],
  "schemaFingerprint": "49bea0b1b287256c8bf200fb74fabfa5505e43634da1aba9ec7e44717c868186"
}
```

`invalidRules` names the stored [rules](06a-schema-api.md#rules) that no longer compile, or read a property their type
no longer declares — `typeSchemas.<kind>.<type>.rules.<name>` or `meta.rules.<name>`, **names only, never a rule's text
or message**. Such a rule is skipped, not enforced, until it is fixed; `[]` when all is well. It is a field of the
answer beside `stats`, not of the stored meta, and `space_meta` answers it too. `schemaFingerprint` names the schema the space runs on as it stands: the SHA-256 (lowercase hex) of the schema's canonical text, its `typeSchemas` and `rules` with the keys sorted and every library `$ref` this instance resolves written inline, and nothing else of the meta (`purpose`, `usageNotes`, `validationMode` and the rest do not move it). The same schema is the same fingerprint on every instance, and a space with no schema has the empty schema's. Each version a space uses is kept privately by the instance under its fingerprint, never as a file of the space (the per-type files `schemas/<space>_<kind>_<type>.json` that 6.5 wrote are no longer written): kept while a record here carries it, while it is current or a network's layer, and while a kept version links it; once none holds, the housekeeping cycle removes it no sooner than a day after it first found it unused. A record can still carry a version this instance does not hold: one it arrived with whose fetch gave up, that its sender would not share, or that an import skipped ([Sync Protocol](../sync-protocol.md#a-snapshot-is-fetched-from-the-member-that-sent-the-record)); [Schema versions](06a-schema-api.md#schema-versions) lists it with `held: false`. It is derived, so a meta sent back with it is not refused: it is stripped on the way in, like `version`; `space_meta` answers it too. `typeHierarchy`, `schemaSummary` and `rdfBaseConflict` are derived and stripped likewise, and absent when they have nothing to say: `schemaSummary` is a short text of the declarations for an agent ([Asking for a type](06i-type-relations.md#asking-for-a-type)); `typeHierarchy` is present for a space that declares a type relation or ignores a field of an edge label, and lists, per kind, each related type's direct parents, direct children, equivalents and `disjointWith` (not the whole closure), `ignored`, the first 1,000 relations and edge label fields the space ignores, with their number in `ignoredTotal`, and `tooLarge`, the kinds that inherit [too much to be read](06i-type-relations.md#how-much-types-may-inherit); `rdfBaseConflict` is the RDF base a network offers that this space did not take, for a caller who may read the network ([Type Relations](06i-type-relations.md#asking-for-a-type)).

`needsReindex` is `true` when the space holds embeddings from a different model than the one configured, and
recall in the space refuses while it is. A reindex clears it when it has rebuilt every record — not when it starts.
[`GET /reindex-status`](04d-brain-ops-api.md#check-reindex-status), which a personal view takes, answers `true`
when **any** member the view read needs one; `/meta` itself reads the schema area, so a view id there answers as a
missing space.

`reindexRun` is a running reindex's progress: `running` while one is going, `remaining` records still to rebuild,
`failed` records whose rebuild gave up. It is here because `space_reindex` returns as soon as the run *starts*:
poll until `reindexRun.running` is `false` to learn it finished. `GET /api/brain/spaces/:spaceId/reindex-status`
answers the same two fields from the same function.

> **MCP tool:** `space_meta` — returns the same information, `needsReindex` and `reindexRun` included. Available to
> all tokens (not admin-only). Before this field existed, the `space_reindex` tool's own description told MCP
> callers to poll the REST status route — which a client with no HTTP door cannot do.

---

### Get Space Completeness

*New in 2.1.*

```http
GET /api/spaces/:id/completeness
Authorization: Bearer <token>
```

How much of what the space *declared* it would hold, it actually holds. A space is "set up" long before
it is usable: schemas declare types nothing instantiates and properties nothing fills, entities pile up
with no edges between them, files land that recall cannot see. None of that errors.

Separate from `/meta` on purpose — that endpoint is read on every schema edit and stays cheap, while this
one walks the collections. Read-only; the Brain's Overview panel is its main consumer.

**Response** `200`:

```json
{
  "spaceId": "eng-kb",
  "score": 74,
  "truncated": false,
  "checks": [
    {
      "id": "file-not-recallable",
      "severity": "warn",
      "scope": "file",
      "affected": 3,
      "total": 31,
      "weight": 3,
      "earned": 2.7096774193548385,
      "sample": ["contracts/2024-addendum.pdf", "scans/plan-b.tiff"],
      "targetTab": "files"
    },
    {
      "id": "declared-type-unused",
      "severity": "info",
      "scope": "edge",
      "affected": 1,
      "total": 2,
      "weight": 1,
      "earned": 0.5,
      "sample": ["owns"],
      "targetTab": "edges"
    }
  ]
}
```

**The checks are the primitive; `score` is their weighted roll-up.** A percentage nobody can decompose is
a number nobody can act on, so every point lost belongs to a named check with a sample and a destination.

| Field | Meaning |
|---|---|
| `score` | `0`–`100`, the weighted roll-up of `earned / weight` across `checks`. `null` only when no check applied at all. |
| `checks` | **Only checks that applied.** A check with no denominator is absent, not present with `total: 0` — a question this space cannot be asked is not one it failed. |
| `id` | Which check. A check id appears **once per knowledge kind** — an unused entity type and an unused edge label are different findings. |
| `severity` | `warn` = records are already wrong or invisible. `info` = the space is thinner than it declared. |
| `scope` | `entity` / `fact` / `edge` / `chrono` / `file`, or `space` for a finding about the space itself. |
| `affected` / `total` | How many of the checked things are wrong, out of how many were checked. |
| `weight` / `earned` | The check's contribution to the score, and how much of it this space kept. Credit is proportional: 1 unlinked entity in 40 does not score like 40 in 40. |
| `sample` | At most 5 identifiers — type names, `type.property` keys, or record ids/paths. |
| `targetTab` | The Brain tab holding the affected records, or `null` for a `space`-scoped finding. |
| `truncated` | `true` when a type declared more than 50 properties and the tail was not examined. Surfaced rather than silently dropped. |

**The checks:**

| `id` | What it finds |
|---|---|
| `declared-type-unused` | A key in `typeSchemas.<kind>` with no matching records — the schema describes an intention, not the contents. |
| `undeclared-type-in-use` | Records whose `type` (or edge `label`) is absent from a **non-empty** allowlist — exactly what `validationMode: "strict"` would now reject. An empty allowlist accepts everything, so it is not checked at all. Untyped records are out of scope: validation only fires on a value that is present and unknown. |
| `declared-property-never-filled` | A `propertySchemas` key no record of that type carries. Presence on *any* record clears it — this is not a fill-rate measure. |
| `entity-without-edges` | Entities with no inbound or outbound edge. An entity graph with no edges is a list. |
| `file-not-recallable` | File records that are neither embedded themselves nor chunked by the conversion pipeline — recall cannot reach them in any form. |
| `meta-purpose-missing` | `meta.purpose` is unset, so MCP clients get no directive at handshake. |
| `schemas-declared-but-unenforced` | `typeSchemas` is non-empty while `validationMode` is `off`. |

The checks are those of one space: this route reads the schema area, so a personal view id answers as a missing space (`404`); ask each member.
