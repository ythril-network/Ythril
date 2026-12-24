# Brain Stats, Maintenance & Bulk Operations

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Brain Stats, Maintenance & Bulk Operations

### Space Stats

```http
GET /api/brain/spaces/:spaceId/stats
```

**Response** `200`:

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

**`files` counts the files the space has, and `filesAwaitingBytes` counts the records left out of it.** A file record whose
bytes are gone from this instance's disk is not a file it can list or serve, so it is not in `files` (nor in `space_meta`'s
`stats.files` or the completeness facts, which answer the same number). It is counted in `filesAwaitingBytes` while it waits for a
peer to deliver the bytes back, and is then removed on this instance only
([the rule and its waits](05-files-api.md#delete-a-file)). A count that stays above 0 for longer than the waits is held by
one of the reasons `ythril_files_absent_bytes_held` names ([Setup API](11-setup-api.md)).

**MCP `space_stats` answers this same body**, `embedQueue` included, from the same function ([MCP](16-mcp.md#example-space_stats)).

**`embedQueue` — how much of this space is not searchable yet.** Writes do not wait for the embedding
model; a background worker embeds each record moments later. Until it does, the record exists but is
**absent from recall** rather than ranked lower, because both retrieval channels need the vector.

| field | meaning |
|---|---|
| `pending` | queued, not started. Normally 0, briefly non-zero after a burst of writes or a sync pull |
| `processing` | in flight right now |
| `failed` | gave up: a failure a retry cannot fix, or a job that spent its attempts retrying with backoff. **A non-zero value that does not clear is the signal that something is wrong** — usually a misconfigured embedding endpoint (a refused request, a wrong model or key, an address the server will not call). An endpoint that **cannot be reached** does not end a job `failed`: the job stays `pending` and waits (`transientFailures` rises), so alert on that too |

Use it to answer "is this space ready to search". A steady `pending` that never drains, or any lasting
`failed`, means recall is quietly returning less than the space contains. Rewriting a record requeues it,
which is the way back from `failed` without an operator touching the queue.

Through a personal view the numbers are those of the **members the view read**, summed — matching the record counts above.

---

### Entity Type Statistics

```http
GET /api/spaces/:id/entity-types/:type/stats
```

For exactly one entity type (never its sub-types, unlike `filter`'s `type`): how many entities it holds, how many fill each field, and the newest
and last changed entity. MCP `entity_type_stats` (`space`, `type`) answers the same body. *New in [Unreleased].*

- **Rights:** `knowledge: read`, as stats above, since the body names entities; `schema: read` alone is `403`, a peer-bound token
  `403 peer_door`, an unknown space answered as stats answers it. `HEAD` answers the status and counts nothing.
- **`:type`:** 1 to 200 characters, URL-encoded; longer is `400`. An unknown type answers `count: 0`, `fields: []` and null ends.
- **A personal view** is answered per member in `members`, never summed: one type name in two spaces means two things.
- **Filled is not complete:** a value is filled unless it is `null`, `''` or `[]` (`' '`, `0`, `false` and `{}` are filled); completeness
  (`GET /api/spaces/:id/completeness`) counts a key that is present, so a key holding `''` is complete and not filled.
- **`fields`:** the declared keys in the schema's order, then the keys the first `fieldsSampled` entities use, by name; at most 50
  (`truncated.fields` when more existed). Keys are literal: `dims.width` is that key. `fieldsSampled` is the number of entities the key pass read: at most 1000, fewer for a smaller type.
  An unchosen version awaiting review (a fork) is neither counted nor named.
- **The schema is told only to a caller who may read it:** in a member where the token does not read the schema (an instance
  administrator reads every schema), the declared keys and the `declared` flag are left out of `fields`: it lists the keys the first
  `fieldsSampled` entities use and nothing the schema alone says.
- **Bounds, always said:** `count`, `newest` and `lastChanged` are exact up to 200 000 entities; past that `truncated` has
  `scan: "entities"` and `limit`, `count` is the limit; `newest` and `lastChanged` stay exact, each read from an index. The fill is counted over the first `scanned`
  entities (never more than `count`), fewer on a large type with many fields, and then `truncated.fill` is `{ scanned, of }`: read each `filled` as a share of
  `scanned`. `truncated` is `null` when nothing bit.
- **Time:** a count the store does not finish in time is `503` `{ error, code: "type_stats_busy", retryable: true }` with a `Retry-After` header; ask again. The passes share one deadline, so a call waits that limit once. A
  repeated read is free until an entity of the space is written.

```json
{ "spaceId": "eng-kb", "members": [{
  "spaceId": "eng-kb", "type": "Service", "count": 412, "scanned": 412, "fieldsSampled": 412,
  "fields": [{ "name": "owner", "declared": true, "filled": 398 }, { "name": "repo", "declared": false, "filled": 377 }],
  "newest": { "id": "a1f0c2", "name": "billing-api", "at": "2026-12-01T09:14:02.000Z" },
  "lastChanged": { "id": "77b3e9", "name": "search-gateway", "at": "2026-12-08T17:40:51.000Z" },
  "truncated": null }] }
```

An end is `{ id, name, at }` (`at` null for an entity without that date; a tie goes to the lower id), or `null` for a type with no entity.

---

### Space Activity

Is this space earning its keep? `stats` says how much is *in* a space; this says whether anyone is getting
anything *out* of it.

```http
GET /api/brain/spaces/:spaceId/activity?hours=24
```

`hours` defaults to 24 and is clamped to 1…2160 (90 days, the bucket retention). Activity is instance-level
observability keyed by space, not a read of a space's data, so a personal view id answers as a missing space here:
ask each member. A read made through a view is counted as one call in each member it read.

**Response** `200`:

```json
{
  "spaceId": "reporting",
  "hours": 24,
  "spaces": [
    {
      "space": "reporting",
      "calls": 412,
      "recall": 380,
      "answered": 41,
      "writes": 12,
      "meanMs": 63,
      "maxMs": 1840,
      "over1s": 3,
      "meanTopScore": 0.31,
      "lastUsedAt": "2026-08-01T14:00:00.000Z"
    }
  ]
}
```

**Read `recall` and `answered` together — that is the point of the endpoint.** 380 queries and 41 answers is
not a popular space; it is a space people keep failing to get an answer out of, and a call count alone cannot
tell the two apart. `meanTopScore` is the mean best-hit score across **answered** recalls only, so it stays
inside 0…1 and is `null` when nothing was answered (rather than `0`, which would read as "answers are bad"
instead of "there were none").

`meanMs` is over all classes of call, `over1s` counts those slower than a second, and `maxMs` is a true
maximum. **There is no percentile**, deliberately: a mean stored per hour cannot be recombined into a p95, so
a p95 here would either be a fabrication or require keeping every sample.

| field | counts |
|---|---|
| `recall` | `recall`, `query` and `similar` — demand on the brain |
| `writes` | anything that changed a record or added a file, including curation (resolving a conflict, merging a duplicate) |
| `calls` | all four classes: recall, reads, writes and file traffic |

Operator work on the instance — creating a space, casting a network vote, rotating a token — is **not**
counted, even though those requests carry a space id. Counting them would credit a brand-new empty space with
activity it never had.

A call that was **refused is not counted either**: a request with no valid credential, and one a guard answered
`403` or `429`, did not use the space, so it never shows as activity. Only a request that was let in counts. Nor
does an id that is not a configured space: a request for `/api/brain/<made-up-id>/…` leaves no row, and the counts
of a call that finishes after its space was deleted or renamed are dropped rather than written back under the old
id. (The audit log still records what was attempted.)

Buckets are hourly and in UTC, kept for 90 days. A window with no calls returns an empty `spaces` array.

---

### Space Activity — every space at once (admin)

```http
GET /api/admin/space-activity?hours=168
Authorization: Bearer ythril_…   # admin token
```

Same row shape as the per-space endpoint, for **all** spaces in one response, busiest first.

```json
{
  "hours": 168,
  "retentionDays": 90,
  "spaces": [
    { "space": "reporting", "calls": 412, "recall": 380, "answered": 41, "meanTopScore": 0.31, "…": "…" },
    { "space": "handbook",  "calls": 95,  "recall": 88,  "answered": 84, "meanTopScore": 0.72, "…": "…" }
  ]
}
```

**Two endpoints on purpose.** This one is admin-only because it is inherently cross-space — a space-scoped
token has no business learning how heavily every other space is used, and the per-space route above exists
for exactly that caller. And it is one request rather than N: calling the per-space endpoint once per row is
a front-end N+1, which on a sixty-five-space instance means sixty-five requests to draw one table.

**The overview lists configured spaces only.** A row stored by an earlier release for an id no space has (the
tail of what unauthenticated requests used to create) is not listed; it ages out with the 90-day retention.

**A space with no traffic in the window is absent, not zero-filled.** The caller already knows which spaces
exist; what it cannot know is which ones the window covers, so the absence carries the information. It also
keeps a never-asked space from being ranked as though it answered badly — those are different problems with
different fixes (find out why nothing queries it, versus fill the gap it cannot answer).

`hours` defaults to 168 (7 days) and is clamped to `retentionDays × 24`. A week rather than a day is the
useful default here: usefulness is a question about a habit, and a space queried every Monday looks dead in a
24-hour window.

---

### Check Reindex Status

```http
GET /api/brain/spaces/:spaceId/reindex-status
```

**Response** `200`:

```json
{ "spaceId": "general", "needsReindex": true, "reindexRun": { "running": true, "remaining": 1830, "failed": 0 } }
```

- `needsReindex` — the stored vectors were made by a different embedding model than the one configured. Recall in the space **refuses** while it is `true`, and it stays `true` until a reindex has rebuilt every record.
- `reindexRun.running` — a reindex of this space is under way. Poll until it is `false`: that is when every record has been rebuilt.
- `reindexRun.remaining` — records still waiting to be rebuilt.
- `reindexRun.failed` — records whose rebuild gave up. They are listed, with the reason, by [the brain embed queue](#vectorless-records--the-embed-queue-for-brain-records) (`status: failed`), and `retry_embed_record` takes them again.

`space_meta` carries the same `needsReindex` and `reindexRun` on both doors, from the same function.

---

### Reindex Space

```http
POST /api/brain/spaces/:spaceId/reindex
Authorization: Bearer <token with knowledge:admin on the space>
X-TOTP-Code: <code>        # a personal token on an instance with MFA on
```

Asks what [`POST /api/spaces/:id/reembed`](06-spaces-api.md#re-embed-backfill) asks: `knowledge: admin` on the space, a token
that is not read-only, and, on an instance with MFA on, the second factor of a personal token (`403 MFA_REQUIRED` without the code,
`403 MFA_INVALID` with a wrong one). A peer-bound token is refused on a space that is held. The `space_reindex` tool asks the same rung and, where the second factor is asked, refuses a personal token `403`: MCP cannot present the code.

Re-computes **every** embedding in the space with the current configuration — including the passages of converted documents and the captions and transcripts of media — even where a record's text has not changed, because a new prefix scheme, a new dimension or new weights behind the same model name make a different vector from the same text. **Runs in the background:** the call records the run and returns; every record is then queued and rebuilt by the embedding worker, behind any write somebody is waiting to search for. A run survives a restart and continues where it was. A run whose space could not be read while the server was starting is picked up by a watcher that looks every **5 seconds**, and a run whose sweeper died is taken over after **a minute** (an atomic lease on the run: only one sweeper ever works on a run); each such space is named in the server log (`Reindex resume failed for space '…' … — retried next tick`), and `ythril_reindex_in_progress` keeps its last value while a space cannot be read. Poll [`reindex-status`](#check-reindex-status) for progress.

> **Not the same as the backfill, and this is the pair people pick wrong.** [`POST /api/spaces/:id/reembed`](06-spaces-api.md#re-embed-backfill) touches only the records the embedding worker would change — chiefly those with **no** vector, or whose stored text is **stale** — is awaited, and returns counts — it is the way back from `suppressEmbeddings`. This one rebuilds every vector in the space, which is what you want after changing embedder or model and a great deal of work if you only meant to fill a gap. Tools: `space_reindex` and `space_reembed`.

**Response** `200` — the run was *recorded*; `reindexed`/`errors` are always `0` here and kept for older clients (the progress is `reindexRun` on the status endpoint), and `status` is `"started"`:

```json
{ "spaceId": "general", "reindexed": 0, "errors": 0, "status": "started" }
```

Returns `409 { "error": "A reindex of 'general' is already running" }` while **this space** has a run going. Any other space starts: the records are queued, the queue embeds one at a time, and a second space's run waits in the same queue rather than being refused. (Before, one reindex ran per instance and every other request was refused; a client that retries on `409` still works, it simply sees none for different spaces.)

A personal view id (`@team`) answers as a missing space (`404 Space '@team' not found`), on both doors and before any work is
queued: a view holds no index, so there is nothing to rebuild. Reindex each member space by its own id.

**What a run does when the embedder is away or refuses.** A rebuild that fails because the embedder cannot be reached leaves the record exactly as it was and is retried; nothing is stripped. A rebuild that fails for another reason (a wrong key, a wrong model name) keeps the stored vector while the record's text is unchanged and the vector was made under the embedding settings in force (the same model, vector width and prefix scheme), however the job ends; any other vector is kept while the job is tried again and dropped on its last try. A record the embedder refuses as too large, or whose text changed, loses its vector at once. A failed rebuild is counted in `reindexRun.failed`. A vector stored before this release records no settings, so it is kept only until the job's last try; and new weights published under the same model name cannot be told apart from the old ones.

> **Reindexing does NOT repair a missing or refusing search index.** It re-computes the embeddings *stored on*
> your records. Recall queries those vectors through a separate `$vectorSearch` index, and that index
> can be missing while every record still holds a perfectly good embedding — after restoring a backup,
> or after an index build that search refused. Recall then answers with `degraded: ["index_not_ready"]` (or
> `index_unavailable`) and what it could find without the index, so older records are missing from it. (A database search process that is merely late is not this case: the
> instance finds it by itself and builds the indexes when it answers; see `indexWaiting` on `GET /api/spaces`.)
> Reindexing every record in the space will not create it. Use the rebuild endpoint below.

### Reorder spaces

```http
POST /api/spaces/reorder
```

```json
{ "ids": ["general", "research", "photos"] }
```

Admin + MFA. Sets the display order of spaces in the UI's sidebar and space pickers. `ids` must name **every** space you
want ordered — a space whose id is absent keeps its existing position relative to the ones you did name.

| Field | Required | Description |
|-------|----------|-------------|
| `ids` | ✅ | Space ids in the desired order, 1–40 characters each, at least one entry, each id once |

**Response** `200`: the reordered spaces as `{ id, label, builtIn, folders, … }`. `400` if any id names no space — the
whole call is rejected rather than partially applied, so a typo cannot silently reorder a subset. `400` with
`code: "space_id_repeated"` if an id is named more than once; the sentence names it and nothing is changed.

---

### Which tokens can reach a space

```http
GET /api/brain/spaces/:spaceId/token-access
```

**Admin only** (on top of the space's own read right), because it enumerates the instance's tokens. Powers the Overview
tab's token-access matrix.

**Response** `200`:

```json
{
  "tokens": [
    { "name": "ci-writer", "level": "full", "allSpaces": false, "peer": false, "expiresAt": null }
  ]
}
```

| Field | Meaning |
|---|---|
| `level` | `admin`, `readOnly`, or `full` |
| `allSpaces` | `true` when the token has no space allow-list, so it reaches every space |
| `peer` | `true` for a token belonging to a peer instance rather than a person or client |

It returns the **minimum** the matrix needs and **never** a hash, a prefix, or any other secret material. A token reaches
this space when it has no allow-list or lists this space; `schemaLibrary` tokens have no space access at all and never
appear.

---

### Media embedding queue for a space

```http
GET /api/brain/spaces/:spaceId/embedding-queue/media
```

The **media** half of the queue — file chunks produced by the conversion pipeline. For brain records (facts, entities,
edges, chrono) see [Vectorless records](#vectorless-records--the-embed-queue-for-brain-records), which is a separate
collection with a separate worker.

> **Before 3.1 this path was `/embedding-queue` with nothing after it, and there is no alias.** Update the path;
> the response is unchanged.

**Response** `200`:

```json
{
  "pending": 3, "processing": 1, "complete": 412, "failed": 2,
  "failedSample": [ … ], "failedByReason": [ { "reason": "ffmpeg exited 1", "count": 2 } ]
}
```

Through a personal view the numbers are summed across the members the view read. `failedByReason` is grouped across all
of them before truncation, so a view's grouping describes its members rather than whichever one was read first.

---

### Retry every failed media job in a space

```http
POST /api/brain/spaces/:spaceId/embedding-queue/media/retry-failed
```

Re-queues **all** failed media jobs in the space, each as a whole new run (attempts and error cleared, nothing a deferral carried over). Requires `files: write`; it is a write, so a personal view id answers as a missing space (`404`) — name the member space.

**Response** `202`: `{ "retried": 7 }` — the number of jobs reset. A job that stopped being `failed` between the listing and the reset is not counted.

Retry-all is offered here and deliberately **not** for brain records: a media failure is usually about the worker, where a
brain record's failure is usually about that record. See the per-record retry above.

---

### Vectorless records — the embed queue for brain records

A brain record is written and its vector is computed **after** the response. If the embedder is unreachable or the text
chokes it, the record is **stored** and a job records the failure — it is not dropped. An unreachable embedder leaves the job
`pending` and waiting (below); a text it refuses leaves it `failed`. But a record without a vector is
**invisible to `recall` and to `query`'s semantic path**: the vector search cannot return it, and the lexical fallback
needs an embedding to score. These two endpoints are how you find those records and get them embedded.

This is the **record** half of the queue. `GET /embedding-queue/media` is the **media** half — file chunks
from the conversion pipeline. They are separate collections with separate workers.

```http
GET /api/brain/spaces/:spaceId/embedding-queue/records
```

| Query param | Description |
|-------------|-------------|
| `status` | `pending`, `processing`, or `failed`. Omit for all three. An unknown value is a `400`, never a silently ignored filter |
| `limit` | Default `50`, max `200`. `0`, a negative, a non-integer, or more than `200` is a `400` — it used to be echoed back and served as 200 (`Q-109`) |
| `skip` | Rows to discard before the page (default `0`). A negative or non-integer is a `400` |

**Response** `200`:

```json
{
  "counts": { "pending": 2, "processing": 0, "failed": 1 },
  "jobs": [
    {
      "recordType": "fact",
      "recordId": "3f2c…",
      "spaceId": "general",
      "status": "failed",
      "attempts": 5,
      "maxAttempts": 5,
      "transientFailures": 0,
      "lastError": "embedding model unreachable",
      "createdAt": "2026-08-13T09:12:04.311Z",
      "updatedAt": "2026-08-13T09:18:47.902Z"
    }
  ]
}
```

`counts` aggregates **every** job in the space; `jobs` is one page of them. Page with `skip` — without it a space reporting
`failed: 500` would have no way to reach failure #201, and the point of this endpoint is that its failures are actionable.
`limit` and `skip` are echoed so a draining loop can tell what was applied, and a `skip` past the end returns an empty
`jobs` array with the counts intact, which is how the loop terminates.

Newest-first by `updatedAt`, with the record id breaking ties so the order is **total** and pages cannot overlap. `attempts === maxAttempts` with `status: "failed"` means the queue has **given up** — it
will not retry on its own, and the record stays unfindable until you retry it or rewrite it. Each row carries its own
`spaceId`, which through a **personal view** is the member space the record actually lives in — that is the space to retry it
in. `counts` is returned whether or not you filtered, so a caller can filter to `failed` and still see the whole picture.

**An embedder's refusal that no retry changes ends the job at once.** A job whose embedder answers **HTTP 413** (payload too large)
is `failed` after its first claim, with `attempts` at `maxAttempts` and the embedder's own message in `lastError`
(`Embedding request failed (HTTP 413): …`, with `[key]` where it repeated a configured model key), where it used to spend five attempts and the growing pauses between them (the last up to half an hour). A **400** keeps the
attempt budget on purpose: an embedder that is misconfigured (a wrong model name, a missing header) answers 400 for every
record, and ending each at once would end a whole backlog on its first claim. Reading `attempts === maxAttempts` as "the content
needs fixing" is unchanged.

**A stored file passage larger than the embedder accepts also ends at once.** A passage made before `embedding.maxInputBytes`
existed (6,000 bytes by default) is never embedded as a cut text, which would leave it `complete` with most of its words
unfindable by meaning. Its job is `failed` with `attempts` at `maxAttempts` and `lastError` beginning `This passage is larger than
the embedder accepts`, naming the bytes and the ceiling. **Re-convert its file** to split it into parts that fit: the MCP
`retry_embed_file`, or `POST /api/files/:spaceId/retry_embedding?path=<file>`. Both work on a file that completed, and the new run deletes the file's old
passages, in chunks, before it writes the new ones; both leave the file alone with `processing` (`409` on the route) while a worker holds it. `ythril_embed_jobs_failed_total{reason}` counts every job left `failed`, by why, and `ythril_embed_jobs_handed_back_total` counts every attempt handed back to a job that waits.

`transientFailures` counts the times the embedder did not answer at all, which hand the attempt back rather than spend it;
`attempts` is spent only on errors a retry cannot fix. What counts is an embed call that **could not reach its HTTP endpoint**
(connection refused or reset, no route to the host, the name not resolving, a timeout of the connection or of the call itself),
an HTTP answer of `408`, `429`, `502`, `503`, `504`, `520` to `524`, `529` or `530` (whatever its body says), and a lost embedding process (the request it was holding counts here too, until its own cap ends the job). A high `transientFailures` with `attempts` at zero is an outage waiting itself out.
It was described on the tool and returned by neither door until `Q-109`.

**An unavailable embedder costs a job waiting, not its attempts.** The server decides that from the failure itself (the connection
failed, a status of the wait set, a request never sent to a lost embedding process), not from the words of its message: such a job
stays `pending` with `lastError` naming the failure (`Could not reach embedding endpoint` for a connection), retried with a back-off
that grows from 5 seconds to half an hour, and is not marked `failed` for it. A file's run waits by the same rule when it was cut short by,
or met throughout, an unavailable embedder; it spends its attempt past a small limit of such hand-backs, and while the embedder is down the media
worker starts no file (see [When the embedder is unavailable](05b-media-embedding.md#when-the-embedder-is-unavailable)).
While it lasts the worker also stops claiming new jobs: after one unreachable failure it pauses, 5 seconds at first and doubling
to 60, and the first embed that works ends the pause. **Waiting is not failing, so an alert on `failed` or on
`ythril_embed_jobs_failed_total` does not see an outage:** `ythril_embed_jobs_handed_back_total` counts every attempt handed back
(it rises by one for each job and each retry, for an unreachable embedder, an HTTP status of the wait set and a lost process alike), and a
`pending` count that does not drain while `transientFailures` climbs says the same per space. Alert on a lasting rate of the
counter. **A wrong hostname reads as an outage**: a name that does not resolve is a failure to reach the endpoint, so a mistyped
`embedding.baseUrl` waits like a stopped server; the warning in the server log (once per endpoint per ten minutes) names it.
What still spends the budget and ends `failed`: an HTTP answer outside the wait set (`400`, `401`, `422`, a `500` among them), an address the
server refuses to call, a header value the runtime refuses and a certificate the runtime rejects (`525` to `527` are the same fault
seen through a proxy). **An HTTP answer is judged by its status alone, never by the words of its body:** a `400` whose body says
`timeout` or `embedding process lost` spends the budget like any `400`, and is never counted as a lost process. A lost process is
counted (three, then `failed`) only for the request it was holding, by the error the server itself raised.

**One transient failure does end a job: a lost embedding process.** The bundled embedding model runs in a child process
of the server. When that process is lost (it crashed, was killed, or stopped answering) the embed that was in flight
fails as transient: retried with backoff, the attempt handed back. But an input that crashes the model looks exactly
like that for ever, so the third time a record is the one in flight when the process is lost, its job is left `failed`
with `lastError` beginning `embedding process lost` and `attempts` **below** `maxAttempts` — that combination, and not
`attempts === maxAttempts`, is how you recognise it. Fix or shorten the record's content (a rewrite gives the job a
clean count), or retry it once the cause is understood (`POST /api/brain/spaces/:spaceId/embedding-queue/records/retry`,
or the MCP `retry_embed_record`; a retry and a new server version also give it a clean count). One lost process never
does this on its own, and only the record in flight is counted: a record that was merely queued behind it, or that asked
while the process was being replaced, fails with `lastError` beginning `embedding process unavailable`, is retried as
transient, and is never counted toward the three.

**MCP `list_embed_jobs` is the same act** (`Q-109`): the same `status`, `limit` and `skip`, the same refusals, and a personal
view's members read and summed exactly as here. It used to read only the named space and take no `skip`.

Requires `knowledge: read`. Deliberately readable by a token that cannot write: an operator who cannot fix the queue
still needs to be able to see it.

---

### Retry one record's embedding

```http
POST /api/brain/spaces/:spaceId/embedding-queue/records/retry
```

```json
{ "recordType": "fact", "recordId": "3f2c…" }
```

| Field | Description |
|-------|-------------|
| `recordType` | `fact`, `entity`, `edge`, `chrono`, or `file`. Anything else is a `400` |
| `recordId` | The record's `_id`, as the listing reports it. Required |

`:spaceId` is the member space the listing reported on the row (`spaceId`); a retry is a write, so a personal view id there
answers as a missing space (`404`).

Resets the job to `pending`, clears `attempts` and `lastError`, and wakes the worker. The record's stored text is
untouched — this re-embeds what is already there rather than re-writing it.

**Response** `202`:

```json
{ "result": "ok", "recordType": "fact", "recordId": "3f2c…", "spaceId": "general" }
```

| `result` | Status | Meaning |
|---|---|---|
| `ok` | `202` | Re-queued. The worker will pick it up; it has not embedded yet |
| `processing` | `200` | A worker already holds this job. **Left alone** rather than reset, so the run in progress is not interrupted. Not an error |
| `not_found` | `404` | No job for that record — either it embedded successfully, or the record is gone |

Per record rather than "retry all failed": a brain record's failure is usually about *that record* (a property the embedder
choked on, an input it answered 413 to; a fact over `embedding.maxInputBytes` is cut to it by the embedder call, not refused), where a media failure is usually about the worker. Retrying a thousand records that
will each fail again hides the problem. If a whole space needs re-embedding — after changing the embedding model, for
instance — use [Reindex Space](#reindex-space) instead.

Requires `knowledge: write`. Audited as `brain.retry_embedding`. The audit entry does not hold the reason of the failure, and
the retry clears `lastError`, so read the reason in the list before you retry.

Both endpoints are also MCP tools — `list_embed_jobs` and `retry_embed_record`. See [MCP](16-mcp.md).

---

### Reset a space's recorded usage

```http
POST /api/spaces/:spaceId/activity/reset
```

Deletes the hourly usage buckets behind the Overview **usage** panel for this space. Admin + MFA, scoped to the
space — clearing a usage record changes no fact, entity, edge or file, so it is an administrative act on the
space's own bookkeeping rather than a knowledge write, and it sits with the other destructive space operations.

**Response** `200`:

```json
{ "ok": true, "spaceId": "general", "cleared": 412 }
```

`cleared` is how many hourly buckets were removed. It is in the response because afterwards the panel reads zero
either way, and nothing on screen distinguishes a reset from a space that was genuinely idle. Audited as
`space.activity.reset` for the same reason — so that answer survives the request.

In-memory counters are flushed first. Without that, up to a minute of already-counted traffic would land in
Mongo moments later and the panel would appear to un-reset itself.

**Irreversible.** The buckets are deleted, not hidden. Note that usage is *already* transient — buckets carry a
90-day TTL — so this brings forward a deletion the store would have done anyway rather than destroying a
permanent record.

Returns `404` if no space has that id.

---

### Rebuild search indexes

```http
POST /api/spaces/:spaceId/rebuild-indexes
```

Recreates the space's `$vectorSearch` indexes. Needs the `admin` rung on the space's **`knowledge`** area,
plus MFA, and is recorded in the audit log as `space.indexes.rebuild`. It rewrites what recall searches rather
than any type definition, which is why the area is `knowledge` and not `schema` — the same area as
`POST /reindex` and `POST /:id/reembed`. Also available in the UI at **Settings → Spaces → Danger Zone →
Rebuild search indexes**.

**Runs asynchronously** — the call returns as soon as the build is submitted. **Until the build completes, a
recall over that space answers with `degraded: ["index_not_ready"]` and may be missing records older than the
fresh-write window** (what recent writes, keyword search and the other collections find is still returned),
which is why it sits in the danger zone; no records are modified.

```json
{ "ok": true, "spaceId": "general", "status": "rebuilding" }
```

Returns `404` when the space does not exist.

You should rarely need this: indexes are built when a space is created, retried on startup if the
database search process is slow to come up, and rebuilt automatically after a restore. It exists
because an index going missing is otherwise easy to overlook — recall says `index_not_ready` in `degraded`
while it lasts, but `/ready` reports `vectorSearch: ok` regardless, since it probes the capability
rather than each space's indexes.

---

### Bulk Write

```http
POST /api/brain/spaces/:spaceId/bulk
Content-Type: application/json
```

Batch-upsert facts, entities, edges, and/or chrono entries in a single HTTP call. All four arrays are
optional. Processing order: **facts → entities → chrono → edges last**, so an edge can name a record of any
kind that the same call created.

**An id you send ADDRESSES an existing record; it never becomes a new record's identity.** Identities are
minted here — a supplied id would make you a co-author of our primary key, and across a sync two instances
deriving ids from one key would collide by design. So an id you invent for a new record names nothing — and
on a space with `strictLinkage` (the default) an edge naming it is refused, because references on this door
are checked for shape AND existence, exactly as on the single-record endpoints. With `strictLinkage: false`
neither is checked, for staged imports whose targets arrive in a later pass.

**To connect records this call creates, use a `$ref` correlation key** — `{"$ref": "post-1"}` on an item and
`"$ref:post-1"` where it is referenced. See
[A batch that connects what it creates](04-brain-api.md#a-batch-that-connects-what-it-creates) for the full
rules, including what a key means on a space that uses link records.

**An item also carries its own `link*` fields and `edges`**, the same ones its single-record endpoint takes
and through the same code. Those name records that already exist; a `$ref` in an item's `edges` is refused
and points you at the top-level array, which runs late enough to resolve one. A `$ref:` key is resolved only at the two ends of a top-level edge: a `link*` field takes stored ids, and a `"$ref:n"` there is refused with a row that says so. A connection that cannot be
honoured — a refused edge, or on a `strictLinkage` space a far end that does not exist — is refused before the
record is written: it is reported against the item's index, the reason names the entry (`edges[1]`), and the record
is not written. If the record was written and its edges then failed, the `errors` row carries `written`
(`{ kind, id, edges }`: the record and the edges that landed) and the item is not to be sent again as a create. See
[An item carries its own relationships](04-brain-api.md#an-item-carries-its-own-relationships) and
[A refused connection writes nothing](04-brain-api.md#a-refused-connection-writes-nothing).

Each array is capped at 500 entries. Per-item validation failures are recorded in `errors` without aborting the remaining items.

**Request body:**

```json
{
  "facts":  [ { "fact": "Oceans cover 71% of the Earth's surface.", "tags": ["science"] } ],
  "entities":  [ { "name": "Earth", "type": "planet", "tags": ["science"] } ],
  "edges":     [ { "from": "<entity-id-A>", "to": "<entity-id-B>", "label": "orbits" } ],
  "chrono":    [ { "title": "Launch day", "type": "milestone", "startsAt": "2026-01-01T00:00:00Z" } ]
}
```

Each item accepts the same fields as its corresponding individual endpoint (`POST /facts`, `POST /entities`, `POST /edges`, `POST /chrono`), with one exception: **an entity's `type` is required in bulk** (an item missing it is skipped with `"missing required field: type"`), whereas the single `POST /entities` defaults `type` to empty.

**The body takes those four keys and no others, and a retired name is refused by name.** `{"memories": […]}` — the 4.x spelling — answers `400` naming `facts` as the replacement, and any other unrecognised top-level key answers `400` listing the four that are accepted. The same applies to a retired field **on an item**: `entityIds`, `memoryIds` and `chronoIds` are each refused with their `linkEntities` / `linkFacts` / `linkChronos` replacement.

**Each item's unknown fields are judged as a single write's are, one item at a time.** On a space set to `warn` (the
default) the item is stored and its `errors[]` row names each unknown field, `unknown_field:` first; up to 10 names per
item, then `(+N more)`. Across the batch at most **50** unknown-field rows are listed, then one `(+N more items)` row,
and the accepted list appears once. On a space set to `refuse` the item is not written: it is rejected as the other
item errors are, dependants that reference it (and its own edges) are told why and not written, the other items proceed, and the answer is `207`. An item
refused for another reason keeps its unknown-field rows. An edge nested in an item's `edges` takes the keys an edge written inline takes
([Brain API](04-brain-api.md#a-record-and-its-relationships-in-one-call) lists them once); any other key on it is
judged the same way and named `edges[0].<key>`, and a retired name on it is refused by name in both modes, as on the item. The top level is refused in both modes, as above. See
[Brain API](04-brain-api.md#a-create-tells-you-which-fields-it-did-not-understand).

**Response** `207`:

```json
{
  "inserted":    { "facts": 1, "entities": 1, "edges": 0, "chrono": 1 },
  "updated":     { "facts": 0, "entities": 0, "edges": 1, "chrono": 0 },
  "connections": { "links": 2, "edges": 1 },
  "errors":      [
    { "type": "edge", "index": 0, "reason": "missing required field: from" }
  ],
  "refs":        { "post-1": { "id": "3f2b1c9e-…", "kind": "entity" } }
}
```

- `inserted` — count of NEW documents written per type.
- `updated` — count of existing documents a write converged on, per type: a fact, entity or chrono item carrying the `id` of an existing record, and an edge whose identity — `(from, to, label)`, the kind of each end and the start of its period when it has one — is already stored. Before 5.7 a converging fact or chrono item was counted under `inserted`.
- `connections` — what the ITEMS' own `link*` and `edges` fields attached. **A different question from `inserted.edges`**, which counts the top-level `edges` array: that one is a collection you wrote, these are relationships hung off records you wrote. Folded together the number could not be reconciled against the payload you sent. `links` is the rows that were added; `edges` is the upserts, and this door does not tell a new one from an updated one for an item's own edges.
- `errors` — per-item failures (`type`, zero-based `index`, human-readable `reason`; plus `violation`, the structured refusal, on a row a schema refusal made; plus `written`, `{ kind, id, edges }`, on a row whose record WAS stored and whose connections then failed — the item exists, so send its missing edges as an update instead of sending it again). Valid items are still written even when errors are present. An item that depends on another item of the same call that was not written — an edge from a `$ref` whose item was refused — fails with a reason naming that item's failure (`it depends on an item of this request that was not written: <why>`) and carries that item's `violation`. An item whose record another request changed while this one was being applied is re-tried once against what the record now says; if that also loses, it fails with a reason saying so, and resending it is the remedy. **An edge follows its records' FINAL outcome**: an item's own edge, or a top-level edge either of whose ends is a record of the same call, is stored only if every such record was finally written — after its re-try, if it needed one — and then at the id it was written under; if one was not, the edge is not stored and its row names the first end that failed (`from` before `to`). The re-try costs one more round trip, only for the records that lost a race.
- `refs` — the id each `$ref` key was given, keyed by the key, with the kind of record it names. Only keys whose item was written appear, with the id it was finally written under. It is how you learn the ids a batch minted, for a second batch or a file's links, without reading them back.

Fact, entity and chrono items accept an optional `id` field (UUID v4). If `id` names an existing record, the item converges onto it (tags union, properties merge) and is counted under `updated`; a batch resent after a timeout therefore converges instead of duplicating. An `id` that names nothing does not become a new record's id — the record is minted as if no id were sent; the same holds for a record another request deletes while the batch is being applied: the item is re-tried as a new record, counted under `inserted`, and `refs` and its edges name the new id. If `id` is omitted, a new record is always inserted. See [Upsert an Entity](04b-graph-api.md#upsert-an-entity) for full identity semantics.

**A fork row is refused.** An item whose `id` names an unresolved version (a record whose `forkOf` is set) refuses the whole batch with `409` (code `fork_row_read_only`) before anything is written; a fork changes only by Review's resolve, a delete of its id, or an arriving copy.

**One read and one write per kind.** The whole batch is read at once and written in one block per kind, so a batch of 500 costs a handful of database round trips rather than several per item. Items are still decided in order and see the earlier items of the same call as written — a repeated edge identity becomes one edge and an update, a `functional` label counts the batch's earlier edges and any other writer's (an item that loses a race to another writer's edge under the label is decided again and refused like one that came after it), the duplicate-name warning sees the batch's earlier entities. An item that addresses something an earlier item of the same call also writes (the same `id`, the same edge) is applied after it, exactly as two separate calls would be.

**Schema validation:** When the target space has `validationMode` set to `strict` or `warn`, each item is validated against the space schema before writing. In strict mode, violating items are skipped and recorded in `errors` (e.g. `"schema_violation: not in entityTypes allowlist: Person, Service"`). In warn mode, violations are recorded as warnings but the item is written: each a `schema_warning: <field> — <reason>` row carrying the violation itself as `warning`, with its `code` and `params` ([Schema violation codes](04f-write-semantics.md#schema-violation-codes)). **A row a schema refusal made carries `violation`** beside its `reason` string: the refusal body a single-record caller reads (`error`, `message`, `introduced`, `preExisting`, `truncated?`, without the duplicate `violations` list), so a client branches on the same object here as on `POST /entities` and does not parse a sentence to find which of its fields to fix; `reason` stays a string and names only what the item introduced. An item that names a refused item through `$ref` is told the same `reason` and carries its `violation`. An undeclared property key, a rule and the inline `edges` of an item are judged as on every other door ([Property keys a type does not declare](06a-schema-api.md#property-keys-a-type-does-not-declare), [Rules](06a-schema-api.md#rules)); in a `warn` space the item's own inline edges are named in the warnings too (`edges[1].properties.k`). See [Schema Validation](06a-schema-api.md#schema-validation) for the full schema specification.

**Personal views:** a bulk write is a write, so a view id as `:spaceId` answers `404 Space '@team' not found`; name the member space that should hold the records.

---

### Structured query (read-only)

```http
POST /api/filter
```

Run a constrained Mongo-style read against one logical collection. This is how you read a collection —
there is no per-collection `GET` and no second POST beside it.

**IT ANSWERS THE TOOL ENVELOPE.** `POST /api/<tool-name>` is one shape for every tool, so a caller writes the
response handling once:

| | |
|---|---|
| `200` | `{ok: true, text, data}` — `data` holds `results`, `count`, `total`, `limit`, `skip`, `truncated` and the budget figures |
| `4xx`/`5xx` | `{ok: false, error, data}` — `error` is the same sentence the MCP door puts in its `content`, word for word |

A client of `/api/brain/filter` (removed in 5.0), which answered `{results, total, …}` at the top level, must
read them from `data` instead.

```json
{ "ok": true, "data": { "results": [ ... ], "count": 20, "total": 4831, "limit": 20, "skip": 0 } }
```

```json
{
  "collection": "entities",
  "filter": { "type": "service", "tags": "backend" },
  "projection": { "name": 1, "type": 1, "tags": 1 },
  "limit": 20,
  "maxTimeMS": 5000
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `collection` | ✅ | One of: `facts`, `entities`, `edges`, `chrono`, `files`, `links` |
| `filter` | — | Query filter object (defaults to `{}`). A predicate that names a field no read returns (`embedding`, `deliveredBy`, `_functionalGuard`, `_inverseFunctionalGuard`, `_symmetricGuard`, `_bothEndsGuard`) directly — as a field key, at the top level or inside `$and`/`$or`/`$nor`, or as a `"$field"` path inside `$expr` — is a `400` naming the field, the same words on both doors; only `{"<field>": {"$exists": true}}` (or `false`) is accepted on it. On `embedding` that asks whether the key is stored, not whether the record holds a vector: a stored `embedding: null` or `[]` is **no vector**, and the embedding worker and the [backfill](06-spaces-api.md#re-embed-backfill) treat it as none. A numeric comparison on a property a type marks as a quantity (`properties.<q>`) compares its value in the usual unit, whatever unit each record was written in: `{"properties.weight": {"$gte": 500, "$unit": "g"}}` (operator form `{"gte": 500, "unit": "g"}`), `$unit` naming the unit of the number; without it the number is in the usual unit, and where the types mark the property in different usual units the comparison is refused until `$unit` says which. A comparison beside a `null` test (`$ne: null`, `$in: [0.5, null]`) converts the number and keeps the test; a sibling that is neither is a `400`; a `$unit` beside no numeric comparison, on a property no member marks, or anywhere else is a `400` ([the rule](06g-languages-and-quantities.md#filtering-and-sorting-by-a-quantity)) |
| `projection` | — | Projection object (`1` include / `0` exclude). The non-`_id` keys decide the mode, and `_id` decides it only when it is the only key, so `{"_id": 1}` answers each row's `_id` alone. A field a read never sends cannot be asked for by name: the vector, `deliveredBy` and an edge's write guard are withheld from every answer, absent projection included, and an inclusion naming only withheld fields answers the `_id` alone |
| `limit` | — | Max rows, default `200` and NOT capped. What bounds an answer instead: the byte budget (`maxChars`/`maxBytes`) trims it, in whole rows, and returns `nextSkip` (the first row is returned whole even when it alone is over the ceiling, with `truncated: true`, or it could never be read), `maxTimeMS` bounds the query's duration, and through a personal view over more than one member a `skip + limit` past the merge ceiling is an explicit `400` naming the limit |
| `skip` | — | Rows to discard before the page (default `0`) — see below |
| `sort` | — | Field to order by. Per-collection allowlist; an unlisted field is a `400` naming the allowed ones. Omit for [landing order](04-brain-api.md#sorting-all-brain-list-endpoints) (the record that most recently landed on this instance first). `properties.<q>` sorts by a property a type marks as a quantity, by its value in the usual unit; where the types of a space, or the spaces a call reads, mark it in different usual units the sort is a `400` naming both. An ascending sort puts the records without the sorted field last, as a descending one does. `links` sorts by `createdAt`, `updatedAt`, `from` and `to`; a link has no name, title or type of its own.|
| `dir` | — | `asc` or `desc` (default `desc`). Only meaningful with `sort` |
| `maxTimeMS` | — | Query timeout in milliseconds (default `5000`) |
| `lang` | — | One BCP 47 tag: each property marked as text in several languages answers in that language under its plain key, its other language keys are left out, and each record says which language each property gave in `languages` ([Reading one language](06g-languages-and-quantities.md#reading-one-language)). A tag the reader cannot use (a list, `*`) is a `400` with `code: "bad_lang"`. Without it every key is answered as stored |
| `entityName` | — | *(facts, chrono)* Only records attached to an entity whose name CONTAINS this, case-insensitively. A JOIN rather than a predicate: the server resolves the name to ids per member space first, then reads the link records. A name matching nothing returns nothing, never everything. It narrows your `filter`, never replaces part of it: the join is ANDed with what you sent, so your own `_id`, `$or` or `from`/`to` keys still hold. On any other collection it is a `400` |
| `fromName` / `toName` | — | *(edges)* Only edges whose FROM / TO end is an entity whose name contains this. Direction is data: an edge from Alice to Bob matches `fromName` and not `toName`. Like `entityName`, it narrows your `filter` and never replaces a key of it. On any other collection it is a `400` |
| `asOf` | — | *(edges)* Only edges whose period (`validFrom`, `validUntil`) holds at this instant: `2021`, `2021-03`, `2021-03-15` or a date-time with its offset, a date naming its first instant. An edge with no period always holds. **Omitted, every edge is answered, whatever its period**: this is the literal read, unlike a [walk](04f-write-semantics.md#an-edge-read-at-a-moment), which reads as of now. Counted the same way in `total`. On any other collection, or beside `validBetween`, it is a `400` naming it |
| `validBetween` | — | *(edges)* `[from, until]`: only edges whose period overlaps the window `[from, until)`; the end reads as an edge's own end does, so `["2024", "2025"]` is the whole of 2024 and 2025. A window that holds no instant (the end read as the first instant after it, so `["2024", "2024"]` is the whole of 2024 and `["2025", "2024"]` is refused), or any other collection, is a `400` |
| `tag` | — | Only records carrying a tag that CONTAINS this, case-insensitively — `rel` finds `release`. For an EXACT tag use `filter: { tags: "release" }`. Refused on `links` |
| `type` | — | Only records of this type, its equivalents and every subtype of either, as each space read declares them (`subTypeOf`, `equivalentTo`; [Type Relations](06i-type-relations.md#asking-for-a-type)): `Animal` answers every `Cat` too, in one indexed query. Resolved per member: through a personal view each member reads the type by its own schema. A type a space does not relate reads as itself, so a space with no relation answers exactly as before. Refused on `links` |
| `exactType` | — | `true`: `type` answers the type alone, without its subtypes and equivalents (a raw `filter: { type: ... }` is exact too). Default `false`. Sent without `type` it is a `400` |
| `description` | — | Only records whose `description` CONTAINS this. Narrows that one field — `search` below also spans the record's name or title, which is why both exist. Refused on `links` |
| `properties` | — | Only records where some property VALUE contains this. Keys are not matched. It SCANS, so prefer a predicate on the property you mean when you know its name. Refused on `links` |
| `search` | — | Freetext substring over the collection's own text fields: `name`/`description` for entities, `fact`/`description` for facts, `label`/`description` for edges, `title`/`description` for chrono, `path`/`description` for files. The value is escaped, so it is a substring and never a regex. Refused on `links`, which has no text of its own |
| `path` | — | *(files)* The one file with this stored path. It is an ARGUMENT rather than `filter: { path }` because it is NORMALISED: backslashes read as separators, a leading slash ignored, so a Windows-style spelling and a leading-slash spelling both find `notes/a.md`. Exact after that — not a prefix, not a substring; for those use `search`, which also spans the description. Sending both spellings at once is a `400` rather than one of them silently winning. On any other collection it is a `400` |
| `deriveStatus` | — | *(chrono)* Present each entry's DERIVED status instead of the stored one: `overdue` where its due moment has passed, unless `whenDuePasses` on that type says a passed date means nothing. Default `false`, so this call answers with what the collection HOLDS — which is what you want when repairing data. On any other collection it is a `400` |
| `schemaVersion` | — | *(entities, facts, edges, chrono)* Only records by the [schema version](06a-schema-api.md#schema-versions) they carry (their `schemaFingerprint`). `current`: the space's current version. A 64-hex fingerprint: that version. `unversioned`: records with no stamp here, that is no conforming checked write here since 6.6 and none arrived with a valid stamp. `older`: records whose version differs from the current one for their type (see `schemaChanged`), plus records of a version this server does not hold or cannot classify; never an unversioned record. `sameAs:<fingerprint>`: the records saved under that definition of their type: those stamped with it, and those whose version defines their type as it does (any change counts, as `schemaChanged: "any"`); a version this server does not hold, or the caller may not have, matches only its own records. A token bound to a peer places `older` and `sameAs` only against the versions the sync door would serve it: any other version is not held for it. Resolved per member: through a personal view each member answers against its own current version. A record that arrives mid-call with a new version can be missed by that call. On `files` and `links`, which carry no stamp, it is a `400` |
| `schemaChanged` | — | With `schemaVersion: "older"` only, else a `400`: which changes make a record older. `structural` (default): a change that can alter whether the record conforms. `any`: wording, write and lifecycle changes too. Per type either way: a type defined the same in both versions is never older |
| `includeDiagnostics` | — | Add back the two fields a listed record carries for the SYSTEM rather than for you: `matchedText` (the pre-embedding source string — for a file chunk, the passage a SECOND time) and `embeddingModel` (identical for every record in a space). Default `false` |

Any other field is a `400`. See **Unknown body fields are refused** below.

> **Every field in this table is on both doors** — the MCP `filter` tool takes each with the same meaning and the same refusals, and `POST /api/filter` is the same call. The conveniences, the name fields and the schema-version fields are each assembled by one module, so `tag` cannot mean different things on the two doors, and a collection that cannot honour one says so rather than ignoring it.

**`links` is read-only through THIS route, and it does have write doors of its own** — `POST /api/brain/spaces/:spaceId/links` and `DELETE /api/brain/spaces/:spaceId/links/:id`, with `save_link` and `delete_link` on MCP. A link record says that one
record concerns another. Its `label` reads like a field name — `fact.entityIds` and its five siblings —
because each names the 4.x array the class replaced. That label is computed from the two kinds and goes into
the link's derived id, but it is never stored: the document has no label field. You write links by setting a
record's `link*` fields (`linkEntities`, `linkFacts`, `linkChronos`, …), or with `save_link`; querying this
collection is how you read them back as rows.

A link document is deliberately small: `from` and `to` with a `fromKind` and `toKind` (`entity`,
`fact`, `chrono` or `file`), plus `author`, `createdAt`, `updatedAt` and `seq`. There is no label, type,
weight or description, because the two kinds already say which of the six connections it is — and no
embedding, so a link never competes in a meaning-ranked search.

**Response** `200`:

```json
{
  "results": [ ... ],
  "collection": "entities",
  "count": 12,
  "total": 4831,
  "limit": 20,
  "skip": 0
}
```

`count` is **this page**. `total` is **every document the filter matches**, ignoring `limit` and `skip` — that is the
number you need to know whether a sweep is finished, and without it a short last page is indistinguishable from a
truncated one. Through a personal view it is the sum across the members the view read. It costs one count per member per call, bounded by
`maxTimeMS`, and it is always returned: a caller who does not know to ask for it is exactly the caller who ends up
guessing.

When you pass `sort`, the applied `sort` and `dir` are echoed back too.

**When you pass `schemaVersion`**, and only then, `data` carries `schemaVersion: { "members": [{ "spaceId", "current", "unclassified" }] }`: per member space read, its current version and how many of the records the filter matches, over the whole match and not the page, have a version this server does not hold or cannot classify. What it costs: `current` and a fingerprint are one predicate on the stamp, which the schema version index serves; `older` reads the schema version index of each member's collection plus the matching records, adds one count per member that has unclassified versions, and under a selective `filter` its default order can walk the collection's position index up to the whole collection, bounded by `maxTimeMS`; `unversioned` reads the whole collection. `older` and `sameAs` read each distinct stamp of the collection once from the index, never every stamped record, and the texts of versions not placed before in byte-bounded chunks; a placement is kept, so the next call reads no text. A record whose type field holds an array is matched by no type clause: its version counts as unclassified, so its records are in `older` and in `unclassified`. A collection whose schema version index is still being built answers `503 schema_index_building`; an `older` or `sameAs` placement that runs past `maxTimeMS` answers `503 schema_versions_busy` (the versions already compared are kept, so trying again has less left to do). A quantity filter or sort on a space whose converted values are stale answers `503 converted_values_building` with `retryable: true` and a `Retry-After`: it waits at most two seconds, all spaces of the call together, for a restamp already running, and never starts one.

#### Sortable fields, per collection

| Collection | Fields |
|---|---|
| `entities` | `createdAt`, `name`, `type` |
| `edges` | `createdAt`, `label`, `from`, `to`, `type`, `weight` |
| `facts` | `createdAt`, `type` |
| `chrono` | `createdAt`, `title`, `startsAt`, `endsAt`, `status`, `type` |
| `files` | `createdAt`, `updatedAt`, `path` |

The same allowlist, parser and error text as [Sorting](04-brain-api.md#sorting-all-brain-list-endpoints) on the list
endpoints. **`_id` is appended to every order**, including one you choose — that is what keeps the order *total*, so
`skip` pages through it without a row drifting between pages and being seen twice or missed.

#### Paging with `skip`

| Field | Default | Meaning |
|---|---|---|
| `limit` | `200` | Max documents, not capped — see the `limit` row above |
| `skip` | `0` | Rows to discard before the page. Must be a **non-negative integer** — a negative or fractional value is a `400`, not a silent `0` |

The result order is **total** — [landing order](04-brain-api.md#sorting-all-brain-list-endpoints) (the record that most recently landed on this instance first), with `_id` breaking every tie, or the order you choose with `sort` and `dir` (default `desc`; records with the same value come in landing order, in the same direction, `_id` still last; the records without the sorted field come last in either direction) — so no row can drift between pages and be
seen twice or missed. Concatenating `skip=0,5,10,…` gives you the collection exactly once, in order.

```json
{ "results": [ … ], "collection": "facts", "count": 3, "limit": 3, "skip": 4 }
```

`limit` and `skip` are echoed back, so a paging loop can distinguish *the page you asked for* from *what the server
capped it to*. A `skip` past the end returns an empty `results` — it does **not** return the last page, so a loop that
stops on an empty page terminates.

Through a **personal view** the page is computed over the **merged** set of the members the view read, not per member: the server takes
the first `skip + limit` rows from each member, merges them into the documented order, and returns the window. A deep
page therefore costs more through a view than on a plain space, but it is the same page.

#### A read result too large to return inline is bounded, and you page through the rest

`recall` and `similar` bound the response by **`maxChars`** (default **50 000 over REST, 25 000 over MCP** — the one
place the two doors deliberately differ) and, if you set it, by **`maxBytes`**, which has NO default and counts real
UTF-8 bytes. Set both and both apply: the answer stops at whichever it reaches first. `maxTokens` is a convenience
onto `maxChars`, converted at a fixed 3.5 characters per token (the `charsPerToken` override was removed in 5.0).

What fits comes back as the longest **prefix** of the ranked matches, every record whole, and `nextSkip` says where to continue from — send it back as **`skip`** for
the next prefix, with no match repeated and none missed. A match is counted together with its whole `_graph`
subtree, so a deeper or wider traversal means fewer matches fit — they are absent, not shortened.

`returned`, `count`, `truncated`, `budgetChars`, `budgetBytes`, `charsReturned` and `bytesReturned` are on
**every** response, whether the budget bit or not, so an absence never has to be interpreted — `budgetBytes` is
`null` unless you asked for a byte ceiling. `nextSkip` is there exactly when `truncated` is, and
`budgetBoundBy` (`maxChars`, `maxTokens` and/or `maxBytes`) names the parameter to raise when the size budget is
what cut the page — see the recall reference for how it is decided.
`count` stays the FULL total on a skipped page rather than shrinking as you advance.

**`remainderDump: true`** additionally keeps what did not fit as a **read spill** and reports it as
`remainder: {matches, records, spillId, path, download, expiresAt}`. It is off by default because most callers
want the next page rather than a download. `remainder` carries **only** what did not fit — a continuation, not a
copy. A search never writes into a space: the spill is kept outside every space, for your token alone, carries
no embedding vectors, and lives up to one day — it may be evicted earlier by your token's own newer spills. Read
it with `GET /api/brain/spills/:id` or MCP `read_spill`. A spill that cannot be kept leaves `remainder` out and
names the reason in `spillRefused`; `truncated` and `nextSkip` are unchanged.

> The full treatment is in [Prefiltered Recall and the byte budget](04a-recall-api.md).

`recall` and `similar` with `traverse > 0` return each match with its **whole** graph, or leave it out. A match
whose neighbourhood cannot be read whole — past the per-match node ceiling, a link scan past its bound, too many
routes to one node, or out of time — is named in `incompleteRows` and counted in `incompleteCount`, and
`graphTruncated: true` says at least one was; no returned graph is ever short. When the call's walk bound or its
deadline runs out, the answer stops at the last whole match with `truncatedBy` (`walk_budget` or `deadline`)
and `nextSkip`, the way the byte budget stops it. Nothing is written unless `remainderDump: true` is sent.

> The rule, the reasons and the bounds: [Graph-augmented recall](04h-graph-augmented-recall.md). The one spill
> left, its paging and its refusals: [Reading a spill](04a-recall-api.md#reading-a-spill-get-apibrainspillsid-and-mcp-read_spill).

Until 5.6.0 a large neighbourhood was cut to an inline cap and the whole graph kept as a spill behind
`graphComplete`. A caller then held a row whose graph was part of what it asked for, and had to fetch and merge
the rest; a row is now what was asked for or it is not there.

#### Unknown body fields are refused

These four read routes accept a fixed set of body fields and **reject anything else with a `400`** naming the offending
keys:

| Route | Accepted fields |
|---|---|
| `POST /filter` | `space`, `collection`, `filter`, `projection`, `limit`, `skip`, `sort`, `dir`, `maxTimeMS`, `entityName`, `fromName`, `toName`, `asOf`, `validBetween`, `path`, `tag`, `type`, `exactType`, `description`, `properties`, `search`, `includeDiagnostics`, `deriveStatus`, `schemaVersion`, `schemaChanged`, `lang`, `maxChars`, `maxBytes`, `maxTokens` |
| `POST /recall` | `space`, `query`, `topK`, `types`, `minScore`, `filter`, `traverse`, `tags`, `minPerType`, `maxPerType`, `maxTimeMS`, `rerank`, `includeFileContent`, `includeDiagnostics`, `includeRecordMeta`, `projection`, `lang`, `maxChars`, `maxBytes`, `maxTokens`, `skip`, `remainderDump` |
| `POST /traverse` | `startId`, `direction`, `edgeLabels`, `maxDepth`, `limit`, `asOf`, `validBetween`, `validity`, `includeChrono`, `includeMemories`, `includeFiles`, `includeEdges`, `projection`, `lang`, `includeDiagnostics`, `skip`, `maxChars`, `maxBytes`, `maxTokens`, `remainderDump` |
| `POST /similar` | `space`, `entryId`, `entryType`, `topK`, `minScore`, `targetTypes`, `traverse`, `includeFileContent`, `includeDiagnostics`, `includeRecordMeta`, `projection`, `lang`, `maxChars`, `maxBytes`, `maxTokens`, `skip`, `remainderDump`, `crossSpace` *(not deprecated: `space` pins the seed ENTRY here, `crossSpace` widens the SEARCH)* |

```json
{
  "error": "Unknown field(s): orderBy. Allowed: collection, filter, projection, limit, skip, sort, dir, maxTimeMS, maxChars, maxBytes, maxTokens",
  "unrecognized_keys": ["orderBy"]
}
```

**A parameter the server cannot honour is an error rather than a wrong answer that looks right** — an ignored
paging key would answer `200` with page one on every call.

`sort` and `dir` **are** accepted on `/query`; this table is the authoritative list rather than a summary of it. `client-bodies-match-server.test.js` compares every row here against the
sets the routes enforce, so a parameter cannot be added to a route and left undocumented, or documented as refused while
being accepted.

---

### List file metadata records

There is no `GET .../files` (removed in 5.0) — file metadata is a collection like any other, so it is read
the same way:

```http
POST /api/filter
Content-Type: application/json

{ "space": "work", "collection": "files", "limit": 50, "tag": "design" }
```

Rows carry what the collection stores — `path`, tags, description, properties, size, author, timestamps —
plus the embedding job's step progress for any file still in flight, joined per member space so a UI can
draw which stage is running instead of a spinner that never resolves.

Porting from the removed route, two of its query parameters need care, because neither is a plain predicate:

| the route | `filter` |
|---|---|
| `?path=` (exact, spelling-tolerant) | `path`, an ARGUMENT — see its row in the body table above. A bare `filter: { path }` is an exact equality and will miss a path spelled with the other separator |
| `?includeChunks=true` | there is no default here: `filter` returns CHUNK records too unless you exclude them with `filter: { parentFileId: { "$exists": false } }` |

**That second row is the one to read before porting a caller.** The route hid chunk records by default and
`filter` does not, because a default is a decision about what somebody meant and this door takes what they
said. A file converted to Markdown has one top-level record and one per chunk, so a listing that does not
exclude them looks like the same file many times over.
