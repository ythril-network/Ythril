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
record from another record is that record's own and is left alone. **An edge belongs to neither end, so it goes with either:** deleting
a fact, a chrono entry or a file removes every edge this instance wrote that names it, whichever end that is, with a tombstone for each;
an edge another instance wrote stays. With `strictLinkage` on, an edge that names a fact or a chrono entry refuses its delete instead. If the database fails while the links and edges of a deleted fact or
chrono entry are removed, the call answers an error although the record is gone: a retry answers `404`, and what is left has to be deleted one by one
(the server log names the record). The delete of a file is the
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

### Data from before 5.0

**Since 7.0 no start converts the 4.x lists, and the server does not start over a space that still holds links in them.** The starts of 5.x and
6.x converted them, so an instance that ran on one of them has nothing to do, unless the log there named a space it could not convert.

A start first finishes the deletions and renames that were interrupted. Then it asks every space whether a record still holds a link in a list. A
space that is not marked as converted and holds none is marked. Over one that holds a link the start ends with exit code 1 before the server takes
a request. No link is converted or removed, and **the last line in the log** (`FATAL`) names every such space, the reason and what to do. It names
the start on 6.5 only when nothing else is left to do, because that start can lose links in every other case. So do what the line says, start 7.0
again and read the next line:

| The last line names | What to do |
| --- | --- |
| Links in lists from before 5.0 | Start this data on the latest 6.5 release until its log says `Link conversion: <space> converted`, then start 7.0 again; or run `npm run links:convert` from a source checkout of this version. The log can say it only at a second start of 6.5; when that one does not say it either, open an issue |
| Facts under the collection name from before 5.0 (`<space>_memories` beside `<space>_facts`) that hold links, or that a list of the space links to while `<space>_facts` does not have them | [Merge the two](#facts-in-two-collections), then start 7.0 again |
| A space that the database could not read | Repair what the database reports, then start 7.0 again; the next start asks again |
| A rename or a deletion that could not be finished, and that such links can depend on | Repair what the reason names, then start 7.0 again. Until then [leave `pendingSpaceOp` in `config.json` as it is](06c-space-deletion-and-wipe-api.md#a-rename-or-a-deletion-that-could-not-be-finished), and do not start the data on 6.5 |
| The same, and that its spaces hold no such link | Finish it as above. A rename that cannot be finished can be [ended](06-spaces-api.md#rename-a-space) instead; the line says how |
| A space that 6.5 would take for converted, because its row could not be written into the settings file | Repair what the reason names, then start 7.0 again. Do not start the data on 6.5 before that: it would clear the lists |

- **A space that is marked as converted** is asked as well. When a record lists a link that has no link record, was not removed and names a record
  that exists, nothing is cleared, the space loses its mark, and the start ends over it as over any other. A fact that is only in
  `<space>_memories` counts as one that exists.
- **A marked space that cannot be read, and an unfinished rename or deletion without such a list,** do not end the start by themselves. The last line
  names them when they come before the step of another space.
- **A deletion or a restore that is only registered changes no step.** Its space ends the start as any other. A start on 6.5 deletes the one. For
  the other its log can say `Link conversion: not run for <space>, because a restore or an import still stands there`, or that the conversion failed:
  one more start of 6.5, after the restore has ended, converts the space.
- **`general` is asked also when `config.json` does not list it.** When it holds such a list, the start adds it there without the mark, so that 6.5
  converts it.
- **Data of 4.x that was started on 7.0 directly** can no longer be read by 4.x: the start gives its collections of facts their name of today before
  it asks. Do the step that the last line in the log names. To go back to 4.x, restore the backup you made before the upgrade.
- **A personal view** is never asked, marked or reported: it is not a space and holds no records of its own, and a link read through it is answered
  by its members.

**No space is created over such lists, and none is renamed onto them.** A space that left `config.json` leaves its collections in the database. When
one of them holds a link in a list, a new space with that id, a join that brings one and a rename to that id are refused with `409`, the reason and
the way out, and nothing of that id is changed. [First setup](11-setup-api.md#complete-setup-json) is refused the same way over a database whose
space `general` holds such a list.

**A space that is added to `config.json` while the server runs is refused rather than answered** until a reload has asked it
([Admin API](12-admin-api.md#reload-config)). A walk along its links, a search that expands along them and the check for what still points at an
entity return an error naming the space and the way out. Answering with an empty link set would be a lie every reader believes, which is the one
outcome worse than an error. A `filter` over `links` lists the link records that are stored, and there are none yet for what the old lists hold.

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
both as they are and says so in a `WARN` line. The instance serves `<space>_facts` and does not see the other. [The start ends](#data-from-before-50)
when the older one holds a link and the space is not marked as converted, and, marked or not, when a chrono entry or a file of the space lists a link
to a fact that is only in the older one. `npm run links:convert` leaves such a space as it is and names it. To bring the facts over
**with their links**, do this for each such space, while no restore or import stands on the instance, and not while the last line of a start names
[a rename or a deletion that could not be finished](06c-space-deletion-and-wipe-api.md#a-rename-or-a-deletion-that-could-not-be-finished), which comes first:

1. In `mongosh` on Ythril's database, look at `db.getCollection("ythril_counters").findOne({ _id: "<space>" })`. While it says
   `positionsOwed: "carry"`, leave the server running if it runs: it is still giving the served facts their place in the sync, and facts that
   are copied before that has ended can stay unsent to an instance that lacks them. When the start ends, no server can finish that; go on. Then
   stop the server if it runs, and leave the database running. Make a copy of the database (`mongodump`).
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

3. Drop the old collection: `db.getCollection("<space>_memories").drop()`.
4. Start the server **with this version, not 6.5**: a start of 6.5 clears the lists of a space that is marked as converted without asking what they
   hold, so the links you just copied would be lost. When one of them is left to convert, this start ends, its last line names the space, and the way
   out above converts it, also when that is a start on 6.5.

A fact or a link that was deleted from `<space>_facts` and is still in the older collection can come back.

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
| `400` | under `strictLinkage`, either end failing to resolve |
| `404` | the `from` record does not exist — a link hanging off nothing is the dangling half this refuses to create |
| `409` | `link_target_removed` (`{ "error", "code", "id" }`, `id` the entity; `strictLinkage` spaces): the entity the link points at was deleted or merged between the check of the ends and the write of the row. The row was taken back (or moved with a merge), nothing is stored under this id, and no `updated` event goes out. Read the graph again before retrying. The same on MCP (`save_link`) |
| `503` | the database could not answer while the ends were being looked up. Retryable; **never** the `404` or `400` above, which are decided only after the database has answered ([Auth and limits](03-auth-and-limits.md#a-failure-of-the-store-is-a-503-and-says-so-in-a-field)) |

---

### Delete a Link

```http
DELETE /api/brain/spaces/:spaceId/links/:id
```

**Response** `204`, or `404` if the id is not a link.

The two records at either end are untouched. The link record IS the whole connection, so removing it
removes the connection — there is no second copy on either end to contradict it. A tombstone is written, so
the removal reaches peer instances on the next sync instead of being restored by one that still holds it. Which
peers apply it follows the sync deletion rule: every peer holding a link this instance wrote, and on a pub/sub or tree
network everything downstream of this instance; a link another instance wrote stays in place on a mesh peer.
