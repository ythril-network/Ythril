# Links

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Links

A **link** says one record CONCERNS another. A fact about an entity, a chrono entry about a fact, a
file about all three. It is not an edge and cannot become one: it carries no label, no weight, no
properties and no type, because saying **how** two things relate is what an edge is for.

**A link is a record of its own, and since 5.0 that is the only shape it has.** It lives in the space's
`links` collection, it replicates as itself, and neither record at its ends carries a copy — so an
ordinary `PATCH` of a fact cannot drop a link somebody else made.

**The six classes, and there is no seventh:**

| from | to | the label a link of this class carries |
|---|---|---|
| fact | entity | `fact.entityIds` |
| chrono | entity | `chrono.entityIds` |
| chrono | fact | `chrono.memoryIds` |
| file | entity | `file.entityIds` |
| file | fact | `file.memoryIds` |
| file | chrono | `file.chronoIds` |

An entity is only ever the **to** end. Nothing hangs off an entity, which is why there is no `entity.…`
class — the way to say something about two entities is an edge.

**A link belongs to the record it starts from, and goes with it.** Deleting a fact or a chrono entry removes the links it
holds. **Deleting a file removes the links this instance wrote from it** — from the file and from the records derived from it
(`<path>#chunk…`) — and writes a tombstone for each, so a peer does not restore them. A link **another instance wrote stays
with it**: the file's deletion does not carry it, and removing it here would be one instance deciding for another, so a file
uploaded at the path later is linked to what that instance linked until that instance removes the link. A link that points *at* a
record from another record is that record's own and is left alone. The delete of a file is the
[files API](05-files-api.md#delete-a-file); what a peer's copy of the deletion does to links is in the
[sync protocol](../sync-protocol.md).

**Those labels are FROZEN tokens, and they read like fields because they were.** Each names the 4.x array
the class replaced. A link's `_id` is a UUIDv5 over the pair, the two kinds and the label, so renaming one
would re-key every link record on every instance — the same connection would have two ids and neither door
would find the other's. Read them as names, not as fields to send.

### Attaching records when you write one

**Every write door takes the connections in the same call**, so creating a record and attaching it to three
things is one request rather than four:

| field | attaches to |
|---|---|
| `linkEntities` | entities |
| `linkFacts` | facts |
| `linkChronos` | chrono entries |

Each takes the ids you want attached. **A class you NAME is replaced wholesale and a class you omit is left
alone** — so `linkEntities: []` detaches every entity and leaves the fact links untouched, and there is no
add-only trap. Under `strictLinkage` every id must resolve, and the call is refused rather than storing a
link that points at nothing. A refused id stores nothing — the record included — and so does a refused entry of the
same call's `edges` ([A refused connection writes nothing](04-brain-api.md#a-refused-connection-writes-nothing)).

**An entity deleted while a record's write runs is reported, not refused.** The ids are checked before the write and a delete can land between the check and the
link rows; the write checks the entities again afterwards. A link whose entity is gone is taken back (removed with its tombstone), the record that carried it
stays written, and the answer's `warnings` carries a row whose `reason` starts `link_target_removed` and names the entity (`field` is `linkEntities`, `value` the
entity id) — on `fact` and `chrono` creates and updates, on the `link*` fields written inline with any record, and on a file's `linkEntities`
(`PATCH …/file-meta`, `update_file_meta`), REST and MCP alike. A batch's `connections.links` does not count it: its rows say how many links were written, and
carry no warning. A link created on its own (`POST …/links`, `save_link`) is the one write whose whole job is the link, so it is refused instead
([Create a Link](#create-a-link)).

**The 4.x spelling is REFUSED, by name.** A body carrying `entityIds`, `memoryIds` or `chronoIds` gets a
`400` naming the field to send instead — the same sentence on both doors, and the ids do not change. The
call is refused whole, so a body carrying one stores nothing. `[]` and `null` are
refused too: a present key is a write, and the call that meant "detach everything" is the one that must not
be read as "said nothing".

**What a record no longer carries is the LIST.** A fact read back does not carry the ids of the entities it
names, on either door and at any setting of `includeRecordMeta`. Ask the graph instead — `traverse`, or
`recall`'s `traverse` object, both of which return the records rather than ids to look up one at a time —
or filter the `links` collection directly.

### The conversion runs itself at boot

**You do not have to run anything.** Every start converts each space that still holds the 4.x lists and
marks the ones whose walk finished cleanly — additive, so an interrupted run is fixed by the next boot and
an already-marked space is skipped. **A personal view is never walked, marked or reported:** it is not a space and holds no
records of its own, the spaces it lists convert in their own right, and a link read through it is answered by
its members. A space whose restore or import still stands is left to the first start after that has ended or was abandoned; the
startup log names it.

**A space whose conversion FAILED is refused rather than answered.** Every link read on it returns an error
naming the space, and the failure is in the startup log. Answering with an empty link set would be a lie
every reader believes, which is the one outcome worse than an error.

**There is no way to turn a converted space back.** It was an ordinary reversible setting while the arrays
existed and both shapes could be read; with one shape left, turning it off would mean "read my links from a
shape that does not exist". The setting is refused for every caller, an instance administrator included.

**Running the conversion twice is a no-op.** A link's id is derived from the pair and the class, so a
second run recomputes the same ids, finds them stored, and writes nothing.

**There is no `GET`.** Links are a queryable collection like any other — `POST /api/filter`
with `collection: "links"` and the full filter grammar. A list endpoint here would be a second, weaker copy
of it.

### Facts in two collections

A start renames `<space>_memories`, the name from before 5.0, to `<space>_facts`. When both exist and the old one holds facts, it leaves
both as they are and says so in a `WARN` line. The instance serves `<space>_facts` and does not see the other. To bring the facts over
**with their links**, do this for each such space, while no restore or import stands on the instance:

1. In `mongosh` on Ythril's database, look at `db.getCollection("ythril_counters").findOne({ _id: "<space>" })`. While it says
   `positionsOwed: "carry"`, leave the server running: it is still giving the served facts their place in the sync, and facts that are copied
   before that has ended can stay unsent to an instance that lacks them. Then stop the server and leave the database running. Make a copy of
   the database (`mongodump`).
2. Copy the facts, in `mongosh` on Ythril's database. A fact that is in both collections stays as it is in `<space>_facts` and takes over
   the links of the older copy. With the second command, the server gives the copied facts their place in the sync with other instances,
   within a few minutes after its next start:

   ```js
   db.getCollection("<space>_memories").aggregate([
     { $merge: { into: "<space>_facts", on: "_id", whenNotMatched: "insert", whenMatched: [
       { $set: { entityIds: { $setUnion: [{ $ifNull: ["$entityIds", []] }, { $ifNull: ["$$new.entityIds", []] }] } } }
     ] } }
   ])
   db.getCollection("ythril_counters").updateOne({ _id: "<space>" }, [
     { $set: { positionsOwed: { $cond: [{ $eq: ["$positionsOwed", "carry"] }, "carry", "repair"] } } },
     { $unset: "positionsReadyAt" }
   ], { upsert: true })
   ```

3. Open `config.json`, find the space in `spaces` and remove its entry `"completeLinkage": true`, if it has one. This is the step that keeps
   the links: a start clears the 4.x lists of a space that has the mark, and converts them first in a space that does not. **A `config.json`
   that is encrypted** ([a master secret is set](02a-encryption-at-rest.md)) cannot be edited. Instead, run `npm run links:convert` from a
   source checkout of this version that is installed and built (`npm ci`, `npm run build:server`), with the server's environment. It converts
   every space, also one that has the mark. Go on only when it ended without a failed space.
4. Drop the old collection: `db.getCollection("<space>_memories").drop()`.
5. Start the server. After an edit in step 3, the log says `Link conversion: <space> converted` with the number of links it created, and the
   space has the mark again. When the log says that the conversion of the space failed or was left out, its lists are not cleared.

**When the server ran before step 4 was done, begin again at step 1.** Until then the old collection still holds every fact and its links.

A fact or a link that was deleted from `<space>_facts` and is still in the older collection can come back.

**A list on a fact that a start has cleared** comes back only from the older collection, while that exists, or from a copy of the database
made before that start.

---

### Create a Link

```http
POST /api/brain/spaces/:spaceId/links
Content-Type: application/json
```

```json
{
  "from": "3f2a…",
  "fromKind": "fact",
  "to": "8c41…",
  "toKind": "entity"
}
```

All four fields are required. `fromKind` and `toKind` are one of `entity`, `fact`, `chrono`, `file`, and
they are **not guessed from the id** — the same UUID could name records in two collections, and a wrong
guess produces a link that reads as correct and points at nothing.

**Response** `200` with the link record, including its `_id` and its `label` (`fact.entityIds`).

**It is an upsert, and `200` rather than `201` says so.** A link's `_id` is a UUIDv5 over the two records
and the class, so one connection has exactly one id for ever: creating a link that already exists succeeds
and changes nothing. Retry it as often as you like — it cannot produce a duplicate, and it will never
report a conflict.

**Refusals:**

| | |
|---|---|
| `400` | a `(fromKind, toKind)` pair outside the six — the error names the ones that are allowed |
| `400` | under `strictLinkage`, either end failing to resolve. Only the two ends of this link are asked: another link of the record that points at something gone does not refuse it |
| `404` | the `from` record does not exist — a link hanging off nothing is the dangling half this refuses to create. Also when it is deleted or moved while the link is written: nothing is stored under this path, but a file's move can have taken the link to the new path. Read the links there before you add it again |
| `409` | `write_race_lost` (`{ "error", "code", "id" }`, `id` the link): another call removed the link on every attempt of this one. Send it again |
| `409` | `link_target_removed` (`{ "error", "code", "id" }`, `id` the entity; `strictLinkage` spaces): the entity the link points at was deleted or merged between the check of the ends and the write of the row. The row was taken back (or moved with a merge), nothing is stored under this id, and no `updated` event goes out. Read the graph again before retrying. The same on MCP (`save_link`) |
| `503` | the database could not answer while the ends were being looked up. Retryable; **never** the `404` or `400` above, which are decided only after the database has answered ([Auth and limits](03-auth-and-limits.md#a-failure-of-the-store-is-a-503-and-says-so-in-a-field)) |

---

### Delete a Link

```http
DELETE /api/brain/spaces/:spaceId/links/:id
```

**Response** `204`, or `404` if the id is not a link. Of two calls that remove the same link at the same moment one
answers `204` and the other `404`. `409` `write_race_lost` (`{ "error", "code", "id" }`) when other calls added the link
again on every attempt of this one: send it again.

Adding or removing a link changes that link only, whatever other calls do to the record's links at the same moment.
Stating a whole set on a record write (`linkEntities` and its siblings) still replaces the set.

The two records at either end are untouched. The link record IS the whole connection, so removing it
removes the connection — there is no second copy on either end to contradict it. A tombstone is written, so
the removal reaches peer instances on the next sync instead of being restored by one that still holds it. Which
peers apply it follows the sync deletion rule: every peer holding a link this instance wrote, and on a pub/sub or tree
network everything downstream of this instance; a link another instance wrote stays in place on a mesh peer.
