# Space Activity API: is a space used, and does it answer?

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Space Activity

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
      "scored": 38,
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
tell the two apart. `meanTopScore` is the mean similarity of the best hit across the `scored` searches: the
answered ones whose best hit had a similarity. A `filter` ranks nothing and has none. So the mean stays inside 0…1
and is `null` when nothing was scored (rather than `0`, which would read as "answers are bad" instead of "there
were none").

`meanMs` is over all classes of call, `over1s` counts those slower than a second, and `maxMs` is a true
maximum. A call that used several spaces gives each an equal part of its time in `meanMs`, and its whole time in
`over1s` and `maxMs`. **There is no percentile**, deliberately: a mean stored per hour cannot be recombined into a p95, so
a p95 here would either be a fabrication or require keeping every sample.

| field | counts |
|---|---|
| `recall` | the searches: `recall`, `similar` and `filter` — demand on the brain |
| `writes` | anything that changed a record or added a file, including curation (resolving a conflict, merging a duplicate) |
| `calls` | all four classes: recall, reads, writes and file traffic |

A call that is answered counts the same way through every door: its REST route, `POST /api/<tool>` and MCP. When the
client leaves before the answer, a tool call still counts. Of the other routes only an RDF export, a SPARQL query and a
SPARQL update then count.

**What counts as a search.** A `filter` that only lists counts as a read: one with no condition, or with
conditions only on `_id`, `path`, `from`, `to`, `fromKind` and `toKind`, and with no name, period or schema version.
A `filter` refused for a wrong argument counts as a search that was not answered. A SPARQL query counts as a read too,
since it has no "found nothing" to report.

**Which spaces a search counts in:**

- **Each space it names**, answered when something was found there, even if the answer had no room for it.
- **No space named:** each space with a record in the answer. A search by a token that reaches exactly
  one space counts there, answered or not.
- **`similar` with `crossSpace`:** the space it names, and every other space with a record in the answer.

"In the answer" means among the best `topK`, or on the page of a `filter`, even if `skip` or the size limit kept the
record out of the reply.

**Curation** of conflicts, duplicates and contradictions names an item and no space. An act counts one write in the
space whose queue held the item, and a bulk act one in each space where it settled something. An act that was refused,
or that found nothing left to settle, counts nowhere. A duplicate or contradiction scan is not counted: it changes no
record. An act on a fork or on an unconverted value names its space, so it counts there as every other write does.

Operator work on the instance — creating a space, casting a network vote, rotating a token — is **not**
counted, even though those requests carry a space id. Counting them would credit a brand-new empty space with
activity it never had.

A call that was **refused is not counted either**: a request with no valid credential, and one answered `401`,
`403` or `429`, did not use the space, so it never shows as activity. Only a request that was let in counts, and it counts
when it fails too: a search that ends in an error, also for a wrong argument, is one that was not answered.

An id that is not a configured space does not count either: a request for `/api/brain/<made-up-id>/…` leaves no row,
and the counts of a call that finishes after its space was deleted or renamed are dropped rather than written back
under the old id. (The audit log still records what was attempted.)

Buckets are hourly and in UTC, kept for 90 days. A window with no calls returns an empty `spaces` array.

---

## Space Activity — every space at once (admin)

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

## Reset a space's recorded usage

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
