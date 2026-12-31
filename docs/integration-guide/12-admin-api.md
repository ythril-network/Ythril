# Admin API

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Admin API

## Reference integrity

Every link between brain records — an edge's `from`/`to`, and the records a fact, chrono entry or file
is linked to (`linkEntities`, `linkFacts`, `linkChronos`) — names the target by its **id**,
which is a **UUID v4**. A name is not a reference.

**A reference that cannot resolve is refused.** A `link*` id answers `400` with `{ "error" }` on a create and an
update alike; the far end of an inline `edges` entry answers the `schema_violation` body (`400` on a create, `422` on
an update, a structured `schema_violation` from an MCP tool) — each naming the field and the offending value (for an
inline `edges` entry, the entry: `edges[0].to`), and **nothing is stored**, the record included. Both halves are checked:

- the value is a UUID v4, and
- a record with that id exists in the target space (for the far end of an inline `edges` entry, one of the kind its `toKind` names).

Format alone was never sufficient — a syntactically perfect id pointing at nothing dangles exactly as
silently as a name did, and the only symptom is a later traversal that quietly returns nothing.

### Opting out

A space may set `meta.strictLinkage: false` to accept unresolved references. This exists for **staged
imports**, where records legitimately reference targets that are created later in the run. It is a
deliberate per-space choice to accept dangling links, and it is **off by default** — you do not get lax
linkage by saying nothing.

Bulk writes (`POST /bulk`, `save_bulk`) check references for **format and existence** under strict linkage,
exactly as the single-record writes do, and an item's own `edges` the same way, before the item is written. A record created earlier in the same payload is referenced by its
`$ref` key, which always resolves; a literal id cannot name a record the payload creates, because ids are
minted by the server.

Restoring a space export is unaffected: import writes records directly rather than through these
routes, so an export whose records reference each other round-trips regardless of the setting.

### Reload Config

```http
POST /api/admin/reload-config
Authorization: Bearer <admin-token>
X-TOTP-Code: <code>   # required when MFA is enabled
```

**Requires admin token** (and TOTP code when MFA is enabled). Re-reads `config.json` from disk. Useful after manual edits. Any spaces added to the config since the last load are automatically initialized (MongoDB collections, indexes, vector search index, and file directories created; the vector index is then confirmed in the background as at start-up, so the space's `indexStatus` on `GET /api/spaces` is `building` and then `ready` or `failed`, for a retried space too). The built-in `general` space is ensured to exist. **A space whose initialisation fails does not stop the others from being initialised, and is not reported as applied**: the reload initialises every space it can, then answers `500` naming the spaces that are still not initialised (`503` with `Retry-After` when the failure was the database not answering), and the next reload tries those spaces again, whatever the file changed. Start-up does the same: a space that cannot be initialised is named once (`space init failed for space '<id>': … — retried next reload`), the others are initialised and confirmed, the server starts, and the next reload retries it. A reload refused this way moves `ythril_config_reload_failed_total` and holds `ythril_config_reload_pending` at `1` ([Setup API](11-setup-api.md)), exactly as a refused watched reload does; any reload that applies everything clears the gauge.

**A space added by hand is served once a reload found no links from before 5.0 in it.** From the moment the server takes the edit in, the
space takes no writes, and a read that has to follow its links (a walk, the preview of a deletion) is not answered: both get `409` with
`code: "space_being_checked"` (a write of a network member gets `423`, `space_held`), whatever `completeLinkage` says in its row. The reload asks its collections. A space that holds no such links is marked, initialised and served by that same reload. One that holds them, or that
could not be asked, stays closed: the reload answers `500` with its id and the reason (`503` when the database did not answer), the server log
names the step, its `space.reload_added` row has the status `409` (or that of the failure), and every later reload asks it again. For a space that
holds them, stop the server and start the same version again: if it ends, its last line says what to do. When the edit also names a rename that
is not finished, the rename goes on only when neither of its two ids holds such links. An edit that a write of the server took in before the watcher looked
is reloaded as well; nobody has to change the file again.

**A reload never drops a space silently.** A space the running instance has and the file no longer lists is
KEPT, and the log says so. To remove a space by editing the file, list its id in a top-level `"removeSpaces": ["id"]`;
the reload removes it from the configuration (its data stays until you delete the space) and clears the list. A
rename or delete interrupted by a crash completes as before. A space a reload removes is taken out of every token's rights too ([Tokens API](07-tokens-api.md#list-tokens)). Every space a reload adds, removes or keeps is
written to the audit log as `space.reload_added`, `space.reload_removed` or `space.reload_kept`, by the watcher
as well as by this endpoint.

**Each space id counts once.** When the file lists an id more than once, the first entry is used, at start-up and on a
reload alike, and the file is saved with that entry only; a space that holds records comes before an entry with the
same id that a release before 6.0 used to group other spaces. When the file cannot be saved, the reload still
applies, and the save is tried again at the next reload or start. The entries left out are kept beside it in
`config.json.duplicate-spaces-<hash>` (encrypted when `config.json` is), a log line names the id, and the audit log gets
`space.reload_duplicate_dropped`. Take from that file what you still need, then delete it: it is not read again.

> **Manual edits are picked up automatically.** The server watches `config.json` and reloads within about two seconds of the file changing, running the same work this endpoint does — including initialising any space you added by hand. You do not have to call it after an edit; it remains available for scripts that want the reload to be synchronous, and for reloading `secrets.json` at a moment of your choosing. The server's own writes to the file are not reloads: the watcher compares the file as it is at that moment with what the server last wrote. This endpoint and the watcher take turns: a call made while a watched reload is running waits for it, then reloads. During a shutdown the server stops watching the file and no schedule is armed again, so a reload then applies the configuration and answers `{ "ok": true }` without restarting the sync, backup or scanner schedules.
>
> **If the file cannot be read at the moment it changes** (a bind mount that blinked mid-rename), the edit is not applied and the server log says so once (`config.json changed but could not be read just now`); the next change to the file, a call to this endpoint, or a restart applies it.
>
> **An edit that meets a server write is merged, not overwritten.** The server holds the config in memory and writes the whole file back whenever anything changes it (creating a space, saving settings, sync bookkeeping). When the file on disk is no longer the version the server last read or wrote, someone else edited it, and the server merges the two before it writes: a value only you changed keeps your edit, a value only the server changed takes the server's, and a record you added or removed (a space, a token) stays added or removed. The log says `config.json was changed by another hand while the server wrote it; both changes are kept`, and the watcher then reloads the merged file as it reloads any edit. Where you and the server changed the same value differently, the server's value is kept and a warning names it (`the server and another hand both changed spaces[id=notes].label; the server's value was kept there`). A file that does not parse at that moment (saved half way) is copied aside as `config.json.unmerged-<time>`, a warning names the copy, and the server's version is written; take your edit from the copy and save it again. Stopping the server, editing, and starting it again remains the way that never needs a merge. Do not edit the spaces or `pendingSpaceOp` in the file while a [rename of a space](06-spaces-api.md#rename-a-space) runs: the rename judges by them what it moved.
>
> **A WATCHED reload that fails is not retried, and this endpoint is not how you find out.** The two paths report differently on purpose: call this endpoint with an unreadable file and you get a `500` naming the problem, because there is a caller to answer. The watcher has none — it logs and carries on. It also claims the file's version (its modification time, size and inode) *before* reloading, so a half-written file is not re-read every tick, which means a failed watched reload leaves the running configuration older than the file **until something writes the file again or the instance restarts**. Watch `ythril_config_reload_pending` for it: `1` while that is true, `0` once a reload succeeds. Writing the file atomically — a temporary file renamed over the target — avoids the case entirely, because a reader then sees the old file or the new one and never half of either.

Reloading also flushes the token and OIDC caches, so a token revoked by a manual edit — or an updated OIDC block — takes effect immediately rather than after the cache expires. Legacy tokens that lack a `prefix` field are **not** removed: `findMatchingToken()` verifies them via a fallback scan and backfills the prefix on first use, so a reload never invalidates existing tokens.

**And it re-arms the schedulers whose cron expression is fixed when they start** — the sync engine, the duplicate
scanner and the contradiction scanner. It did not always: changing `dupeScanner.schedule` reloaded the
config and left the scanner running on the schedule it had at boot, and **enabling a scanner that was off did
nothing at all** until the instance was restarted — while this endpoint answered `{ "ok": true }`.

The jobs that repeat on a fixed interval — every job named under `ythril_interval_tick_skipped_total` in the
[Setup API](11-setup-api.md) — are deliberately **not** restarted: they re-read the config on every run, so a
change reaches them on the next tick. Restarting them would only reset the phase of a six-hour timer, pushing
the next run up to six hours away each time a setting is saved.

**Response** `200`:

```json
{ "ok": true }
```

---

### Export Space

```http
GET /api/admin/spaces/:spaceId/export
Authorization: Bearer <admin-token>
```

Dumps the entire knowledge base of a space as a single JSON document. Requires admin token + TOTP when MFA is enabled.

**Response** `200`:

```json
{
  "exportedAt": "2026-04-11T10:00:00.000Z",
  "spaceId": "eng-kb",
  "spaceName": "Engineering Knowledge Base",
  "version": "1.0.0",
  "instanceId": "3f0c2a1e-...",
  "facts": [ { "_id": "...", "fact": "...", "tags": [], "...": "..." } ],
  "entities": [ { "_id": "...", "name": "...", "type": "...", "...": "..." } ],
  "edges":    [ { "_id": "...", "from": "...", "to": "...", "label": "...", "...": "..." } ],
  "chrono":   [ { "_id": "...", "title": "...", "type": "...", "...": "..." } ],
  "links":    [ { "_id": "...", "from": "...", "fromKind": "fact", "to": "...", "toKind": "entity", "...": "..." } ],
  "files":    [ { "_id": "...", "path": "...", "...": "..." } ],
  "schemaSnapshots": [ { "fp": "49bea0b1...", "text": "{\"format\":1,...}",
                         "links": { "own": "...", "layers": [ { "networkId": "...", "fp": "..." } ], "served": [] } } ]
}
```

- **The envelope names the instance that wrote it** (`instanceId`) beside the space (`spaceId`). The import reads both to
  tell a restore of this instance's own backup of this space from any other (below).
- **Every replicated family is exported, keyed by its collection name** — facts, entities, edges, chrono, links and
  file metadata.
- **Of the files collection, only the rows a backup holds**: no conversion chunk or face record (a row with a string
  `parentFileId`, which every instance derives from the blob) and no legacy read spill (`_tmp/graph-<uuid>.json`,
  `_tmp/results-<uuid>.json` at the root, in any spelling of the separators). A soft-deleted (flagged) row IS exported.
  The import drops by the same rule, so an export and an import never disagree about what a backup is.
- What this instance DERIVES with its own model is left out — `embedding`, `embeddingModel`, `embeddingConfiguration` and `matchedText` — so
  exported data is model-independent; the import re-embeds. So are an edge's write guards (`_functionalGuard`, `_symmetricGuard`, `_inverseFunctionalGuard` and `_bothEndsGuard`): this
  instance's own locks on a functional label's subject, a symmetric label's pair of ends, an inverse-functional label's object and both
  ends of a label both symmetric and functional, never a backup's to carry. So is a typed record's `_converted` (its
  quantities in their usual units by this instance's table): an import computes its own, and a restore's raw load leaves it to the
  sweep that restamps the space. So is a file record's `bytesAbsentSince`
  (the day this instance's disk was first found without the file's bytes): a restore or an import clears it, because the
  disk it described is not the disk the backup came from, and the space's files then wait out the absent-bytes sweep's longer
  wait again. A retired file record's `retiredBy` (why this instance retired it, `bytes-lost`) is not kept either: a restored
  retired record is told by the change feed as a plain delete.
- The record's own local state is kept: the retention stamps (`_expireAt`, `_contentExpireAt`), a file's
  `syncBase`, who delivered the record (`deliveredBy`), whether this instance wrote its current version
  (`writtenHere`), and on a fork row the decision still owed here (`_resolvedElsewhere`). The record's landing position
  (`pos`, `posAtSeq`) is not kept: a restore takes a fresh one, so it is not exported, and a tombstone's own local fields
  (`storedVia`, `issuedHere`, `pos`, `posAtSeq`) are this instance's alone. JSON writes the stamps as ISO strings; the
  import turns them back into dates.
- Binary file content is **not** included — only file metadata. Use the Files API to download actual files.
- **After the families, `schemaSnapshots`**: the schema versions the exported records use. It holds every version this
  instance keeps whose fingerprint an exported record carries (`schemaFingerprint`), plus every version those link,
  transitively, whatever network built it: the records already carry those fingerprints, and an export is an
  administrator's explicit act. Each element is `{ fp, text, links }` and nothing else: how this instance came to hold
  the version (its origin, network and sender) is not exported. `links` does name the networks of the layer and
  served versions it points at, on purpose: the importer keeps those versions with it. A version this instance does not
  hold is not in it.
  `schemaSnapshots` is no replicated family and no sync door serves it.
- **A version too large for an importer to read is left out.** Every importer, released ones included, refuses a body
  holding an element over 10 MB, and a JSON-escaped text grows; an element that would come near that is left out,
  counted in the audit row (`schemaSnapshotsOmitted`) and named in one warn line (the space, the fingerprint's prefix, the
  bytes). Its records are still exported; after an import the version is fetched from a member, or none
  is held.

---

### Import Space

```http
POST /api/admin/spaces/:spaceId/import
Content-Type: application/json
Content-Encoding: gzip            (optional: gzip, deflate or br)
Authorization: Bearer <admin-token>
```

Restores an export into a space. Requires admin token + TOTP when MFA is enabled.

**A body of any size.** The import does not go through the server's 10 MB JSON parser: the caller is authenticated before
a byte of the body is read, the body is inflated by its `Content-Encoding` and written to disk under the data root
(`import-spool/`, through the master secret's encryption when one is configured), then read whole once to validate it,
and only then restored a page at a time, a page closing at **500** documents or about **32 MiB** of them, whichever comes
first. Its bounds are two config keys, read live:

| key | default | answered when exceeded |
|---|---|---|
| `importBodyMaxBytes` | 1 GiB (1 073 741 824) | `413`: counted on the INFLATED body, so a small compressed body cannot expand past it |
| `importMaxDocuments` | 5 000 000 | `413`: documents in every family together, the elements of `schemaSnapshots` counted with them |

Both must be positive whole numbers; any other value refuses the config at load or reload. A reverse proxy's own
body limit (nginx `client_max_body_size`, [Hosting](02-hosting.md)) is the outer cap. The body is read at a pace, as
the RDF export asks of its reader ([Exports](06f-exports.md)): an upload that sends nothing for a minute, or less than
16 KiB/s over a minute of the server waiting on it, is cut off, so one slow sender cannot hold the instance's one import.
Time the server spends spooling does not count against the sender.

**Refused before anything is written, and nothing is kept** (each with `Connection: close`, read whole by a client still
sending):

| Status | Code | When |
|---|---|---|
| 415 | (none) | A body that is not JSON: the content type must be `application/json`, and the encoding one of the three above |
| 400 | (none) | A malformed body, anywhere in it: not one object, a family (or `schemaSnapshots`) that is not an array or appears twice, a document or element over 10 MB or nested deeper than 64 levels, a body cut off or never closed; or a compressed body that does not inflate |
| 400 | `export_before_5_0` | The export holds facts under `memories`, or links in a list on a record (`entityIds`, `memoryIds`, `chronoIds`), as a version before 5.0 wrote them. This version reads neither: import it on an instance of the version that wrote it, upgrade that instance to 6.5, start it once and make a new export there |
| 408 | `space_import_upload_stalled` | The upload sent nothing for a minute |
| 408 | `space_import_upload_too_slow` | The upload sent less than 16 KiB/s over a minute of the server waiting on it |
| 409 | `space_being_imported` | Another import standing on this instance, or another import still being received: one import runs at a time |
| 413 | (none) | Either ceiling |
| 429 | `space_import_upload_cooldown` | The same caller (its token) was refused `408` within the last minute: `Retry-After` says when to send again; other callers are not held back |
| 503 | `shutting_down` | The instance is stopping; a registered import resumes after the next start |
| 507 | (none) | A disk without room for the body |

A well-formed schema snapshot element whose text is not the version its fingerprint names refuses nothing: that element
alone is skipped and counted (below).

**The import is a space act.** Once the body is valid it is registered as an act of kind `import` on the space, and
while it stands the space takes no local write and no peer's push (`409`, `code: "space_being_imported"`), as during a
wipe. The door waits for it within the act budget and answers `200` with the result below, or `202`
`{ "queued": true, "spaceId": "..." }` when it is still running; a queued import's outcome is its completion row in
the [audit log](13-audit-log-api.md) (`space.act_completed`, path `internal:space-act:import:<space>:<act id>`, its
`changes` the totals below). A crash
resumes it from its spooled body at the next start; a resumed run reports the records the first run landed as
`updated`. An import never needs abandoning: its body was validated before it was registered, a store failure is
retried, and a resumed import whose body is gone from disk completes as failed (its completion row has a status of
`410`) and writes nothing. One whose body can no longer be read (corrupted on disk, or saved under a master secret
since changed or removed) completes as failed with `422` and is not retried; what it landed before stays. The spool is removed when the act completes, and at the next start when no standing import
names it. When the import completes it forgets what the space RECEIVED from each peer (as a restore of the whole
instance does), so the next sync reads every member from the start.

**Request body** — the export's shape. Each array is optional; the envelope keys are read wherever they sit. A key the
import does not know is skipped and never landed; one whose value is an array is also named in the answer
(`unknownKeys`, below) and in one warn line:

```json
{
  "instanceId": "3f0c2a1e-...",
  "spaceId": "eng-kb",
  "facts": [ { "_id": "...", "fact": "...", "tags": [] } ],
  "entities": [ { "_id": "...", "name": "...", "type": "..." } ]
}
```

Each document must have a string `_id` and a `seq` that is a non-negative integer below the protocol's ingest
ceiling (`2^50 − 2^40`); file metadata older than seqs may carry none. Documents with an existing `_id` in the space
are **replaced, whatever their seq** — an import is a restore, so a backup restored over newer data wins; new
`_id`s are inserted. A body holding the same `_id` twice stores the copy with the highest seq, and of equal seqs the
earlier one, wherever in the body the copies are. <!-- replicated-family-order -->
The families land in a fixed order (facts, entities, chrono, files,
edges, links) whatever their order in the body. The schema snapshots land last, after every record, inside the
same act.

What the import stores of each document:

- **Kept**: everything the export carried as the record's content, plus its retention stamps (as dates — they ARE
  the record's own retention, since a per-record `ttlDays` is never stored) and `deliveredBy`. A record that
  carries no stamp is stamped by THIS space's retention policy (type schema over space), counted from its own
  `createdAt`. **Never the replaced copy's**: a stamp or `syncBase` the export does not carry is not taken from the
  record the import overwrites — a record restored to "never expires" no longer keeps the replaced copy's expiry.
- **Kept only from this instance's own backup of this space**: a file's `syncBase` (what this instance last agreed
  with each peer about the file) and a fork row's `_resolvedElsewhere` (a decision this instance still owes). The
  backup is OWN when its envelope names this instance (`instanceId`) and this space (`spaceId`); any other — another
  instance, another space, an export older than `instanceId`, a body with no envelope — is FOREIGN, and both fields are
  dropped. This is a convenience, not an authority: an administrator can write any envelope, and what it decides is
  limited to these two fields. The cost of the safe direction: an older own backup taken before `instanceId` existed, or
  a backup restored onto a rebuilt instance, turns a file that diverged from a peer into a conflict copy at the next
  sync instead of a replacement — visible, and nothing is lost.
- **Dropped**: `embedding`, `embeddingModel`, `embeddingConfiguration` and `matchedText` (re-embedded here); an edge's write guards
  `_functionalGuard`, `_symmetricGuard`, `_inverseFunctionalGuard` and `_bothEndsGuard` (a restored edge arrives unguarded, and a second edge under a functional label is still refused
  when one is written); every file row a backup does not hold (a chunk, a face record, a legacy spill — the export's
  own rule); and every file-metadata key that is not on the sync wire (`sizeBytes`, `sha256`, `excerpt` and the like
  describe bytes this instance may not hold). File metadata is merged onto what is stored, as sync merges it — except
  that an export is a full record, so every authored key (the description, tags and properties, for example) the
  exported row lacks is **removed** from the row it replaces. A row the export carries flagged `deletedAt` (a file
  this instance had soft-deleted) is restored flagged, never as a live file (`flagsKept` below).
- **Not landed: what THIS instance deleted after the backup.** A document whose tombstone this instance issued at a
  version at or above the document's — for a file row, its path's file tombstone, a row with no seq counting as 0 — is
  left out and named in `deletedOnRestore`. Nothing is written for it, so no tombstone is made or moved.
- The space's version counter is not moved: an arrival never moves it, a restore's included. A restored record keeps
  the version it was exported at and takes a fresh position in this instance's stream, so it is offered to peers again.
- **Schema snapshots land as fetched.** Each element of `schemaSnapshots` is kept only when its text is at most the
  snapshot cap, hashes to its `fp` and is the canonical text of a schema snapshot: the checks a version fetched from a
  member passes. Its `links` are kept when they have the shape of links, and otherwise it keeps none. It lands as a version this instance fetched, own backup or foreign
  alike (the envelope decides nothing about it), naming the envelope's `instanceId` as its sender only when that has an
  instance id's shape. A version that is current here or a network's layer this instance holds is taken back as its
  own by the housekeeping cycle, or by the next schema save or layer stored. A version already held is left as it is
  (`held`). An element that fails a check, or whose write the store refuses, is skipped and counted (`refused`): its
  records have landed, and the gap scan asks members for the version. A store that is not answering fails the act,
  which is retried, as a record write would.

**Instance restore and space import differ here on purpose.** A [restore of the whole instance](12a-data-management-api.md)
puts the database back as it was, records deleted after the backup included. A space import restores the state of the
space when the export was taken, as seen from the network now: what this instance deleted since is left out, and what
the network changed since comes back with the next sync — like an instance reconnecting after being offline since the
backup ([decision 13](../decisions/13-a-restore-is-a-set-of-space-acts-and-forgets-only-what-it-received.md)).

**`503` with `code: "edge_identity_building"`**: the body carries a fork edge (a row with a `forkOf`) and the space still has the full unique edge identity index, which counts a fork as a duplicate of its subject. The import act fails and is retried automatically; the families before `edges` stay stored. Nothing is lost: a restore is idempotent, and the retry lands the edges once `ythril_edge_identity_building_spaces` no longer counts the space (the owed job swaps the index within a minute). A space created by this release, or one with no edge yet, never answers it ([Upgrading](02b-upgrading.md)).

**Response** `200`:

```json
{
  "spaceId": "eng-kb",
  "results": {
    "facts": { "inserted": 5, "updated": 2, "errors": 0 },
    "entities": { "inserted": 3, "updated": 1, "errors": 0 },
    "edges":    { "inserted": 0, "updated": 0, "errors": 0 },
    "chrono":   { "inserted": 0, "updated": 0, "errors": 0 },
    "links":    { "inserted": 0, "updated": 0, "errors": 0 },
    "files":    { "inserted": 0, "updated": 0, "errors": 1, "derived": 2,
                  "refused": [ { "_id": "notes/a.md", "reason": "seq \"7\" is not a non-negative integer" } ] }
  },
  "schemaSnapshots": { "landed": 2, "held": 1, "refused": 0 },
  "unknownKeys": [ "notes" ],
  "unknownKeysTotal": 1
}
```

Beside `results`, for the whole body:

| field | what it holds |
|---|---|
| `schemaSnapshots` | what became of the body's schema snapshots (above): `landed`, the versions this import kept; `held`, those already kept here; `refused`, the elements skipped. One warn line names the first few refused fingerprints with why |
| `unknownKeys` | the keys of the body whose value is an array and that the import does not read: skipped, never landed. **The first 10**; `unknownKeysTotal` is how many there were. A key whose value is no array is not named |

Per family, alongside the counts, and each present only when it has something to say:

| field | what it holds |
|---|---|
| `refused` | the documents NOT stored, `{ _id, reason }` — a malformed id or seq, a value the store refuses, a uniquely-indexed duplicate of a record held under another id, or (when the store failed part-way through a page) every document of the page after the fault. **The first 10 are named**; `errors` is the total. Documents written before a part-way fault are counted in `inserted`/`updated`, not here |
| `derived` | how many file rows were left out because a backup does not hold them (chunks, face records, legacy spills) |
| `flagsKept` | files only: how many restored rows kept the `deletedAt` flag their export carried (files this instance had soft-deleted, brought back as the audit records they were rather than as live rows with no bytes). Present only when any did. A feed marker (what a deleted file leaves for the file change feed where soft delete is off) is never exported, so it is never restored or counted here |
| `keysRemoved` | files only: how many authored keys (a description, its source, the properties, the tags, a suppression mark) the restored rows lost because their export row lacks them. It counts the keys the replaced rows held, so a key a row never had is not counted. Present only when any were removed |
| `deletedOnRestore` | ids of documents NOT landed because this instance deleted them after the backup (above). **The first 10**; `deletedOnRestoreTotal` is how many there were |
| `restoredOverTombstone` | ids of records restored over a deletion this instance holds from a PEER. The next sync settles each by the [deletion rule](../sync-protocol.md#tombstone-deletion-authorisation): a peer that still serves the deletion deletes the record here again, and a peer holding it refuses the restored copy unless the record's author pushes it past another issuer's deletion. A deletion pruned on every peer is not served again, so that record comes back everywhere. **The first 10**; `restoredOverTombstoneTotal` is how many there were |
| `due` | ids of records that landed already past their retention stamp: the next sweep deletes them, and each deletion is a tombstone peers apply. **The first 10**; `dueTotal` is how many there were |
| `schemaViolations` | documents stored carrying something the space's schema does not accept that the copy they replaced lacked (below); `schemaViolationsTotal` and, past 50, `schemaViolationsTruncated: true` |

**A document that breaks the space's schema is STORED, and reported.** It is not refused: a backup taken before
a schema change would be rejected by the instance's own current rules, which would make backups unrestorable —
the very thing an import exists for. This is the same answer sync gives on the same kind of payload, and for the
same reason, and the two ask the same module ([What arrivals record](06a-schema-api.md#what-arrivals-record)): a
document is reported only when it was stored, only for what the copy it replaced did not already carry, and not at all
in a space whose `validationMode` is `off`. An undeclared property key is one of the things reported.

Each affected collection carries a `schemaViolations` array naming the documents and what was wrong with each —
**by `field`, `reason`, `code` and `params`, never a value**, a restore's answer being no place for a backup's data
([Schema violation codes](04f-write-semantics.md#schema-violation-codes)):

```json
"entities": {
  "inserted": 3, "updated": 1, "errors": 0,
  "schemaViolations": [
    { "_id": "e1b2c3d4-...", "violations": [ { "field": "properties.owner", "reason": "required property 'owner' is missing or empty", "code": "required", "params": { "missingProperty": "owner" } } ] }
  ],
  "schemaViolationsTotal": 120,
  "schemaViolationsTruncated": true
}
```

Per record rather than a count, deliberately: a number tells you something in a 50 000-record restore is wrong
and nothing about which one — and bounded, because a list of names is not: **the first 50 documents are named**, each
with at most 20 rows; `schemaViolationsTotal` is how many documents there were, and `schemaViolationsTruncated` is
present only when it is more than were named. The array is absent when there is nothing to report. The restore also
says it once in the log and counts the documents in `ythril_schema_violations_recorded_total{source="import"}`.

**Imported records are queued for embedding.** The import writes through the same arrival writer every sync door
does, which writes and enqueues in one call — a restored file included, whether or not its blob is here yet. A
reindex is still the tool for rebuilding vectors after an embedding-model change; it is not required to make an
import searchable.

**What an import deliberately does NOT do**, though sync does:

- **It does not reallocate `seq`.** An exported document keeps the one it had, so a restored instance and its
  peers still agree about which copy of a record is newer.
- **It does not refuse over a peer's tombstone.** Such a record lands and is named (`restoredOverTombstone`); the next
  sync, not the import, judges the peer's deletion.
- **It does not guard by seq.** Sync keeps a stored copy that is newer than the incoming one; a restore replaces.

**Files are stored without schema validation**, because a file has no `type` and therefore no type schema.

---

### Wipe Space

`POST /api/admin/spaces/:spaceId/wipe` empties a space, or some of its collections, and keeps the space. Its request,
answers, behaviour and the matching MCP tool are documented with the deletion it shares its rules with:
[Space Deletion and Wipe → The admin wipe route](06c-space-deletion-and-wipe-api.md#the-admin-wipe-route).

---

### Personal views: orphans, claims, retired ids and the migration report

Four doors exist for the 6.0 upgrade, which turned every pre-6.0 grouping of spaces into personal views ([Upgrading](02b-upgrading.md)).
Each needs an **instance admin** token, has an MCP twin with the same parameters, and answers refusals as
`{ "error", "code" }`. The views a token owns and its own doors (`/api/views`) are in
[Personal views](06d-personal-views.md); a view id given to a wipe, a delete or any other space door above answers as a
missing space (`404`).

| Door | MCP tool | Answer |
|---|---|---|
| `GET /api/admin/views/orphans` | `view_orphans` | `{ "orphans": [{ "ownerKind": "token", "count": 3 }], "unclaimed": [{ "name": "team", "members": ["qa", "research"] }] }` |
| `POST /api/admin/views/claim` `{ "name": "team" }` | `view_claim` | `201 { "view": {…} }` — a view owned by the calling admin with the definition's members; `404` `view_claim_unknown` for a name that is not unclaimed |
| `POST /api/admin/views/retired/:id/purge` `{ "confirmOidcClaims"?: true }` | `view_purge_retired` | `{ "released": "<id>" }` |
| `GET /api/admin/views/migration` | `view_migration` | `{ "migrated": ["team"], "networksLostIds": [{ "networkId", "label", "spaceIds" }], "unclaimed": […], "retiredSpaceIds": ["team"] }` |

- **Orphans** counts the views whose owner holds no token, per owner kind (`token`, `oauth`), naming neither a view nor an
  owner. `unclaimed` lists the migrated definitions that no live admin token could own when they were converted.
- **Claim** consumes the definition: it takes it for the calling admin only, and another admin who wants the same view
  asks the first to copy it (`POST /api/views/:id/copy`), so a second claim of the name is `404`. A name the admin already
  holds becomes `<name>-2`, and an admin at the cap of 50 views is refused `409` `view_limit_reached`.
- **Purge** drops everything a retired space id still holds (its collections, vector indexes, files directory and
  activity rows) and releases the id so a space can be created under it again. It is `404` `retired_id_unknown` for an id
  that is not retired, `409` `retired_purge_unconfirmed` while OIDC maps spaces from a claim and `confirmOidcClaims` is not
  `true`, `409` `retired_purge_rename_stands` while an interrupted rename from or to that id is not over (data of a
  space that is still wanted may stand there), and it is safe to repeat: when a step fails the id stays reserved and the next call resumes.
- **Migration** reports what the upgrade did, so it can be read after the boot log is gone: the proxy ids converted, the
  networks that lost one (the peers see this member as having left that network space), the definitions still unclaimed
  and the ids still reserved.
- **Audit:** a claim is `view.claim` and a purge is `space.retired_id.purge`, each with the owner key and a member count
  and no name ([Audit Log](13-audit-log-api.md)).

---

## Data Management API

Backups, restore, maintenance mode and database migration (`/api/admin/data`) are in [Data Management API](12a-data-management-api.md).

---

## Local connector (workstation mode)

These three exist for **workstation mode**, where Ythril runs on a machine an operator also uses directly and a small local
agent performs the steps a container cannot: opening a firewall port, installing a service, starting a tunnel. All three
require **admin + MFA**, and all three are a thin control plane over the agent's own `/v1` API — the agent is reached at
`YTHRIL_LOCAL_AGENT_URL`.

See [the workstation-mode guide](../workstation-mode-guide.md) for what the agent is and how it is installed.

### GET /api/admin/local-agent/status

Reports whether the connector is usable, and says why when it is not:

```json
{ "configured": true, "reachable": true, "canExecute": true }
```

| Field | Meaning |
|---|---|
| `configured` | The server has a local-agent URL |
| `reachable` | The agent answered its `/v1/status` |
| `canExecute` | The agent will run privileged actions |
| `message` | Present when any of the above is false, in plain language |

**This route answers `200` even when the connector is broken.** That is deliberate: "is the connector working" is the
question being asked, so an unreachable agent is an *answer* rather than an error, and the UI renders the manual-commands
fallback instead of a failure. A `5xx` here would be indistinguishable from the server itself being unwell.

### POST /api/admin/local-agent/bootstrap

```json
{ "os": "windows" }
```

Installs and starts the connector. `os` is optional and inferred when omitted. Idempotent —
`{ "ok": true, "message": "Local connector already running." }` when it is already up.

### POST /api/admin/local-agent/enable-networks/execute

```json
{ "hostname": "ythril.example.com", "os": "windows" }
```

Performs the host-side steps that let this instance accept peer connections. `hostname` is validated against RFC 952 /
1123 label rules, both fields are required, and the OS is not inferred here because the steps differ per platform and a
wrong guess would run the wrong ones. Four more fields complete the body: `acknowledgeCriticalChanges` (must be `true`: the steps change the host, and the call is refused without it), `autostart` (boolean, default `true`), `overwriteDns` (boolean, default `false`) and `localOrigin` (an `http` or `https` URL the tunnel forwards to; the server derives it from its own `PORT` when it is omitted).

---
