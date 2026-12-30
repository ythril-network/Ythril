# Chrono

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Chrono

### Create a Chrono Entry

> **Versions and order.** A chrono entry's `seq` is its version: every create, update and delete stores a higher one than the entry read, and one whose next version would
> pass the ceiling is `409` `record_version_at_ceiling` with nothing written. Redacting a lapsed entry's content stores no version. Chrono lists default to landing order, newest
> arrival first. See [Brain API](04-brain-api.md#write--read-semantics).

```http
POST /api/brain/spaces/:spaceId/chrono
```

**Body**:

`id` is optional here too — a **UUID v4** naming an **existing** entry to update, exactly as for a
fact. See [Retry Safety](04-brain-api.md#retry-safety).

```json
{
  "title": "Release v1.0",
  "type": "milestone",
  "startsAt": "2026-06-01T00:00:00Z",
  "description": "First public release",
  "status": "upcoming",
  "confidence": 0.9,
  "tags": ["release"],
  "linkEntities": [],
  "linkFacts": []
}
```

`superseded` (boolean) marks an entry no longer true, on the create as on the `PATCH`; see [Marking a record as no longer true](04f-write-semantics.md#marking-a-record-as-no-longer-true).

- `type` — `event`, `deadline`, `plan`, `prediction`, `milestone` **unless the space declares its own chrono
  types**, in which case those **replace** this list rather than extending it. A space with
  `typeSchemas.chrono` set accepts its declared type names and **rejects all five built-ins**; a write with a
  type outside the space's list returns `400` naming the ones it will accept
  (`` `type` must be one of: … ``). Read the current list from `typeSchemas.chrono` in
  `GET /api/spaces/:id/meta` before offering a choice.
- `status` — `upcoming` (default), `active`, `completed`, `overdue`, `cancelled`.

  **What a passed due moment MEANS is the type's to decide, and by default it means late.** With no setting,
  an entry whose due moment (`endsAt`, or `startsAt` if it has none) has passed and that is not
  `completed`/`cancelled` is returned as `overdue` — **derived on read**, so you never need to set it
  yourself.

  **WHICH DOOR YOU READ THROUGH USED TO DECIDE WHICH STATUS YOU GOT, and since 5.0 it is a parameter.**
  A read of one entry and `recall` derive; `filter` and sync return the value the collection HOLDS — both are
  correct, and a predicate read must see the stored one or it cannot be used to repair anything. What
  was wrong is that the two were indistinguishable from outside. Reported in substance by the canary
  operator, 2026-09-15, after a fortnight-old episode read `active` through one door and `overdue`
  through the other: *"'I checked the status' is not a claim anyone can evaluate without the door being
  named"* — every attempt they made to confirm the suspicion queried the collection, got `active`, and
  read as a clean bill of health.

  | where | what `status` means |
  |---|---|
  | `GET .../chrono/:id` and `recall` | DERIVED, always |
  | `filter` / `POST /api/filter` | STORED, unless you send `deriveStatus: true` |
  | sync | STORED, always — a peer must replicate what was written, not a reading of it |

  **And it governs the PREDICATE, not only the rows.** `filter` with `deriveStatus: true` and
  `status: "active"` excludes what is now derived-overdue. A `status` nested inside `$or`/`$and` is refused
  rather than rewritten: the derived clause is itself a disjunction, so folding it into yours would change
  what yours means.

  `deriveStatus` defaults **false** on both doors, so nothing an existing caller does changes. Sending it
  on any collection but `chrono` is refused rather than ignored: a silently dropped flag is a caller who
  believes they asked for something.

  **And it degrades rather than breaking**, which is why nobody catches it in review. A record read
  shortly after it is written still says `active`, so code built against the stored literal demonstrably
  works the day it ships and starts failing only as records outlive their due moment. Theirs presented
  as a change in alert volume.

  **Turn it off for a type whose records are events rather than deadlines.** Set `whenDuePasses: "nothing"`
  on a chrono type in `typeSchemas.chrono`, or on the space's `meta` to cover every type that says nothing,
  and those records return the status you STORED. For entries recording something that happened — a deploy,
  a backup run, an alert episode — a past date is the normal condition and does not mean late. *New in 4.3.*

  | `whenDuePasses` | what a past due moment does |
  |---|---|
  | absent | the default: reads as `overdue` |
  | `"overdue"` | the same, stated explicitly |
  | `"nothing"` | nothing — the stored status is returned |

  Resolution is **schema > space**, matching `retention` and `suppressEmbeddings`. There is no per-record
  override: the meaning of a past date belongs to the kind of thing, not to one instance of it.

  **Storing `overdue` is accepted, and a filter on `status: "overdue"` finds it.** With `deriveStatus: true` that
  filter returns both kinds, the derivable ones and the ones somebody marked; without it, only the marked ones.
  It is still not worth setting: a stored `overdue` never
  reverts, so an entry marked by hand stays overdue after you move its dates forward, where a derived one
  corrects itself. On a `"nothing"` type the filter returns only the stored ones, which is the same rule
  read consistently rather than a second behaviour.

- `startsAt` — the day or the time the entry is about, required. See [the dates of an entry](#the-dates-of-an-entry) for the forms you can send.
- `endsAt` — optional, in the same forms. When present it **replaces `startsAt` as the due moment**, so an entry that
  began last month and ends next year is not overdue. **Nothing validates the order**: an `endsAt` earlier
  than `startsAt` is stored as sent, and on a type that derives the entry then reads as `overdue`
  immediately. Check it yourself if that matters.
- `confidence` — `0`–`1` (optional, useful for predictions)
- `linkEntities` — array of UUID v4 entity IDs (not names); returns `400` if any value is not a valid UUID, and under `strictLinkage` if any names nothing. The 4.x `entityIds` is refused, and the refusal names this field
- `linkFacts` — array of UUID v4 fact IDs (not names); same rules. The 4.x `memoryIds` is refused, and the refusal names this field

`edges` is accepted too: labelled relationships from this entry to records that already exist (`{ "to", "label", … }`,
see [A record and its relationships in ONE call](04-brain-api.md#a-record-and-its-relationships-in-one-call)). An entry
the space refuses answers `400` and stores nothing, the chrono entry included ([A refused connection writes nothing](04-brain-api.md#a-refused-connection-writes-nothing)).

**Response** `201` — the created `ChronoEntry`.

### The dates of an entry

`startsAt`, `endsAt` and `recurrence.until` are stored in one of two forms: a **whole day** (`2026-12-24`) or a **time in UTC**
(`2026-12-24T09:00:00.000Z`). A whole day never becomes a time. You may send any form with one clear meaning, and the answer holds the stored one:

| you send | stored |
|---|---|
| `2026-12-24` | `2026-12-24` |
| `2026-12-24T10:00+01:00`, `2026-12-24 10:00:00+0100`, `20261224T090000Z` | `2026-12-24T09:00:00.000Z` |
| `24.12.2026`, `2026/12/24`, `24/12/2026` | `2026-12-24` |
| `24 Dec 2026`, `Dec 24, 2026`, `24. Dezember 2026`, `24 grudnia 2026` | `2026-12-24` |

An offset is not kept: `2026-12-25T00:30+01:00` is stored as `2026-12-24T23:30:00.000Z`, the same moment with another written day. When the
day itself is what matters, send the day alone.

A date without one clear meaning is a `400` that names the field and what to send, on every door that writes an entry. A bulk write refuses
that item alone, with the same words in `errors`, and says in `normalised` what was sent for each date it stored in another form:

| you send | why it is refused |
|---|---|
| `2026-12-24T10:00` | no zone: another moment in each country. Send `2026-12-24T10:00+01:00`, or the day alone |
| `03/04/2026` | two readings: 3 April or 4 March |
| `24.12.26` | a year of two digits |
| `2026-02-30` | no day of the calendar |
| `2026-12`, `tomorrow` | names no day |

What may not refuse keeps the text instead: a sync, a restore and an import ([Entries with an unclear date](#entries-with-an-unclear-date)).

---

### Update a Chrono Entry

```http
PATCH /api/brain/spaces/:spaceId/chrono/:id
```

> **`POST .../chrono/:id` was removed in 3.0** and now answers `404`. It was the only POST-that-updates in
> the brain API; it performed no property validation and wrote no audit snapshot. `PATCH` takes the same
> body and does both.

**Body**: partial object with any updatable fields (`title`, `type`, `status`, `startsAt`, `endsAt`, `confidence`, `tags`, `linkEntities`, `linkFacts`, `edges`, `description`, `properties`, `recurrence`, `suppressEmbeddings`, `ttlDays`), plus `deleteFields`.
`edges` upsert and never remove. An entry the space refuses — its schema, or on a `strictLinkage` space a far end that
names nothing — answers `422` with the `schema_violation` body and changes nothing; a `linkEntities` or `linkFacts` id
that names nothing answers `400` `{ "error" }`. A chrono entry that does not exist is `404` first, and the refusal
comes before an `If-Match` `412`.

**Changing a chrono entry's `type` is judged against the type it leaves and the type it lands on.** In a `strict`
space a property key the new type does not declare is *introduced* by the retype, so it refuses the write unless the
same request names it in `deleteFields` (`properties.<key>`); see
[Property keys a type does not declare](06a-schema-api.md#property-keys-a-type-does-not-declare). A chrono type's
[rules](06a-schema-api.md#rules) judge the entry too, and a rule's `self.title` is the entry's title.

> **`deleteFields` arrived in 3.1, and it is the only way to remove anything.** `properties` MERGE — patching
> one key keeps the others — and an omitted field means *leave it alone*, so before 3.1 there was no request
> that could unset a chrono field at all: a key written once was permanent. Send dot-notation paths, applied
> **after** the merge:
>
> ```json
> { "properties": { "venue": "Hall B" }, "deleteFields": ["properties.oldKey", "description"] }
> ```
>
> Chrono's **required** fields — `title`, `startsAt`, `status` — are refused by name, alongside the
> server-owned `id` / `type` / `spaceId` / `createdAt` / `updatedAt`. A path that cannot be honoured answers
> `400` naming it rather than being accepted and doing nothing. A *property* of the same name
> (`properties.title`) is an ordinary user key and stays deletable.
>
> Same parameter, same refusals, on the `update_chrono` MCP tool. See
> [Partial Update with deleteFields](04f-write-semantics.md#partial-update-with-deletefields) for the shared rules.

**Response** `200` — the updated `ChronoEntry`.

---

### List chrono entries

There is no `GET .../chrono`, and there has not been since 5.0 — listing a collection is one shape for all
of them:

```http
POST /api/filter
Content-Type: application/json

{ "space": "work", "collection": "chrono", "limit": 50, "deriveStatus": true }
```

The answer is `{ results, count, total, limit, skip, truncated }` — `results` where the route said `chrono`.
`limit` defaults to 200 and has no maximum; the route's 50/500 are gone.

#### `deriveStatus` is the one you cannot skip

**A chrono status means two things and you have to say which.** An entry past its due moment reads `overdue`
whatever it was stored as, unless its type's `whenDuePasses` says a passed date means nothing. The deleted
route derived it unconditionally; `filter` returns the STORED value by default, because a predicate has to
be able to match what is on disk — which is what you want when repairing data, and not what you want when
showing somebody their open items.

`deriveStatus: true` gives you what the route gave you, for the rows AND for a `status` you filter on. It is
refused on any other collection rather than ignored.

#### Dates in a filter

A date you compare `startsAt`, `endsAt` or `recurrence.until` with may be written in any form with one clear meaning, in
`filter` and in the `filter` of `recall`, at any depth. It is read as the day or the moment it names:

```json
{ "space": "work", "collection": "chrono",
  "filter": { "startsAt": { "$gte": "24.12.2026", "$lt": "2026-12-31T18:00+01:00" } } }
```

- **A bound takes or leaves a whole day together with its first moment.** A whole day (`2026-12-24`) begins at 00:00 UTC, so
  `$gt: "2026-12-24"` leaves out an entry of `2026-12-24T00:00:00.000Z` too, and `$lte` takes both.
- **`$eq`, `$ne`, `$in`, `$nin` and `$all` tell the two apart:** a whole day is a value of its own.
- **A date with no clear meaning is a `400`** that names the field and what to send: `03/04/2026` is 3 April or 4 March, and
  `2026-12-24T10:00` is another moment in each country until it has its zone.
- **A year or a month alone (`2026`, `2026-12`), a `$regex`, `null` and a date inside `$expr` are compared as you sent them.**

#### Entries with an unclear date

An entry stored before 7.0 or by an RDF import can hold a date with no clear meaning. The date stays as it was written, and a filter and a sort
compare it as text. An entry whose due moment (`endsAt`, or `startsAt` without one) is such a date is never `overdue`: it keeps
its stored status, in the rows and in a `status` you filter on with `deriveStatus`.

An unresolved version of an entry keeps its dates as they were sent. When its due moment is not written as `2026-12-24` or
`2026-12-24T10:00:00.000Z`, it keeps its stored status too.

Every row of `filter` names such dates in `unclearDates`, for example `"unclearDates": ["startsAt", "recurrence.until"]`; a row
without one has no such field, and a date your `projection` leaves out is not named. `unclearDates: true` answers only these
entries, without the [unresolved versions](04-brain-api.md#forks-list-them-and-keep-one-side) of an entry, which cannot be edited:

```json
{ "space": "work", "collection": "chrono", "unclearDates": true }
```

The field is computed at each read and never stored. Write the date again in a clear form and it is gone.

**After a start, the server reads the stored dates of each space once more** and turns the clear ones that are not in the standard form yet.
Until it has read a space, a filter on a date can miss an entry there, so `filter` names that space in its answer:
`"datesBeingRead": ["work"]`. Ask again once the field is gone.

#### The route's own filters, as predicates

`tag`, `type`, `description`, `properties` and `search` are arguments `filter` takes by name — documented
once, with what each refuses, in [the filter body](04d-brain-ops-api.md). The four that were chrono's own
are predicates now, because each is an exact set or range rather than a rule that could drift:

| the route | `filter` |
|---|---|
| `?tags=a,b` (ALL) | `filter: { tags: { "$all": ["a", "b"] } }` |
| `?tagsAny=a,b` (ANY) | `filter: { tags: { "$in": ["a", "b"] } }` |
| `?after=…&before=…` | `filter: { createdAt: { "$gt": "…", "$lt": "…" } }` |
| `?status=active` | `filter: { status: "active" }`, with `deriveStatus` deciding which status that means |

```json
{ "space": "work", "collection": "chrono", "deriveStatus": true,
  "filter": { "tags": { "$all": ["incident"] }, "createdAt": { "$gt": "2026-01-01T00:00:00Z" } } }
```

---

### Delete a Chrono Entry

```http
DELETE /api/brain/spaces/:spaceId/chrono/:id
```

**Response** `204`, or `409` when something still points at it and the space has
`strictLinkage` on. The body carries `error`, `blocking` (what refused it) and
`references` (everything pointing at it). A file LINKED to this entry blocks the delete; clear the link first (`linkChronos: []` on the file, or `DELETE .../links/:id`).

> **This changed in 4.0 and a running script can hit it.** The same delete always succeeded before, because
> those link fields had no reader anywhere in the server — the reference was stored and replicated and
> nothing could see it, so the referring record was quietly left pointing at a chrono entry that no longer
> existed. With `strictLinkage` off it still always succeeds.

**The edges that name the entry.** With `strictLinkage` on, an edge that names it at either end blocks the delete like a link does. With it
off, and when the entry expires, those edges go with it: each one this instance wrote is removed with a tombstone and, for a delete somebody
made, an `edge.deleted` webhook. An edge another instance wrote stays.
