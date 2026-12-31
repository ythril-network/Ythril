# Upgrading and Rolling Back

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Upgrading

1. Pull the latest image:

   ```bash
   docker compose pull        # if using a registry
   docker compose build       # if building from source
   ```

2. Restart the stack:

   ```bash
   docker compose up -d
   ```

Named volumes persist across upgrades. The server applies any pending MongoDB index changes on startup automatically. No manual migration scripts are needed.

**Breaking changes**, when they occur, will be listed in `CHANGELOG.md` with migration steps.

**After upgrading to 7.0, the dates of chrono entries are stored in one form, and the first start turns the stored ones for good.** `startsAt`,
`endsAt` and `recurrence.until` become a day (`2026-12-24`) or a time in UTC (`2026-12-24T09:00:00.000Z`)
([The dates of an entry](04c-chrono-api.md#the-dates-of-an-entry)):

- An entry keeps its version, its author and its times of writing. Only the text of a date changes, and a time that was stored with an offset can
  show another written day afterwards. The former texts are in a backup alone, so take one before the upgrade.
- A date without one clear meaning stays as it was written. `filter` with `unclearDates: true` finds these entries; correct them when it suits you.
- An [open version](04-brain-api.md#forks-list-them-and-keep-one-side) of an entry keeps its text, and gets the standard form when you keep it.
- Until a space's stored dates were read, after this start and after each later one, its sync doors answer `503 positions_building`, which a member
  reads as "wait". Its own reads and writes go on.
- **While a member still runs 6.x**, an entry whose date was put into the standard form can show an [open version](04-brain-api.md#forks-list-them-and-keep-one-side)
  with the text that member sent. Settle it like any other; nothing is lost. No new one comes once every member runs 7.0.
- A build before 7.0 reads the standard form like any other date, so a way back needs no step for the dates.

**After upgrading, an edge label can declare an inverse name, `symmetric` or `transitive`, and nothing changes until a
schema declares one.** Once `owns` declares `inverseOf: "ownedBy"`
([Edge Labels Read From Both Ends](06h-edge-label-readings.md)):

- A write of `Fluffy ownedBy Mia`, on every door, is stored as the one edge `Mia owns Fluffy`, under that edge's id; the
  answer carries `normalisedFrom` (an edge write, a relabel) or `normalised` (a record's inline `edges`, a bulk write).
  A symmetric label written backwards lands on the edge already stored. Nothing is refused for the inverse name.
- A traversal or a recall expansion asking `ownedBy` finds that edge from Fluffy, answered under `ownedBy` with
  `storedAs` naming the stored row; a symmetric label is read from either end.
- `graph_traverse` asking only transitive labels, with no `maxDepth`, walks to depth 10 (not 3) and answers
  `transitiveDepth: true`; `limit` still bounds it.
- A row stored under `ownedBy` before the declaration is kept as stored, found under both names, and judged as the
  declared edge by the dry run (`schema_validate`) and by what arrivals record; an edit that leaves its label alone is
  not refused for a break it already had.

| Change | An older peer receiving it | An older peer sending it |
|---|---|---|
| A schema carrying `inverseOf`, `symmetric` or `transitive` | Keeps the space and drops the three keys, so it reads every label as stored | Sends no declaration |
| A write under an inverse name | Receives the declared edge, as any edge | Its write of `Fluffy ownedBy Mia` arrives as sent and is kept: two rows for one relationship, found once by a walk and both listed by the dry run |
| A rollback to a build without the declarations | Keeps the space and drops the keys; a schema saved on it loses them | Not applicable |

A 7.0.0 network admits no older peer, so the two middle cells arise only on a single instance rolled back, or from a
backup restored.

**After upgrading, a space with RDF on gets the edge labels `sameAs` and `differentFrom`, its types can declare relations, and a `type` filter answers more; a space that stays off changes nothing.** What changes for a space
with RDF on ([Type Relations](06i-type-relations.md), [RDF names](06f-exports.md#rdf-names-metardf-and-iri)):

- Its `schemaFingerprint` changes once, because the two fixed edge definitions are part of what it runs; no record is
  rewritten, and a record keeps the fingerprint it was stamped with until its next write.
- A schema of its own that declares the edge label `sameAs` is refused at save (`422`): the space already has it.
- `filter`'s `type` (MCP and `POST /api/filter`) answers the type, its equivalents and every subtype, in a space that
  declares a relation: send `exactType: true` where a script needs the type alone. A raw `filter: { "type": … }` and `recall` stay exact.
- SPARQL answers widen: a query reads an edge label under its inverse name and a symmetric label from both ends, and `?x a :C` matches
  the sub-types and equivalents of `C` ([what the schema adds](04j-sparql-api.md#what-the-schema-adds-to-a-query)). The RDF export
  writes a `sameAs` or `differentFrom` edge as `owl:sameAs` or `owl:differentFrom` between the two records; an older build importing
  that file reads the `owl:sameAs` between two records as a source address and refuses it (`source-address-names-a-space-record`).
  Each space's triple index is
  rebuilt once, because those edges are written at those addresses now: until a space's index is rebuilt, its SPARQL queries read the
  records, so a query that the index answered and that reads more than `sparql.maxRecordsRead` records is refused
  `413 sparql_too_much_read` meanwhile. The spaces are rebuilt one after another in the background; a rollback rebuilds them again.
- `GET /api/spaces/:id/meta` and `space_meta` answer `typeHierarchy` (each type's direct parents, direct children, equivalents and
  `disjointWith`), `schemaSummary` and, where a network's offer was not applied, `rdfBaseConflict`; a client that rejects unknown keys of
  the meta answer must accept them.

| Change | An older peer receiving it | An older peer sending it |
|---|---|---|
| A type declaring `subTypeOf`, `equivalentTo` or `disjointWith` | Keeps the space and drops the three keys: its records are not held to an ancestor's properties or rules, and a `type` filter answers the type alone | Sends no relation; the records it writes are judged here by the relations of this schema |
| A space with RDF on, and its fixed `sameAs` and `differentFrom` | Keeps the space and drops `rdf` by name; it reads both labels as stored, and its `schemaFingerprint` for the same schema differs | A `sameAs` edge it stores arrives as any edge |
| A rollback to a build without type relations | Keeps the space and drops the keys; a schema saved on it loses them, and RDF can be switched off over stored `sameAs` edges | Not applicable |

A 7.0.0 network admits no older peer, so these cells arise only on a single instance rolled back, or from a backup restored.

**After upgrading, an edge label can declare `subLabelOf` and `equivalentLabel`, and nothing changes until a schema declares
one.** Once `owns` declares `subLabelOf: ["relatedTo"]` ([Sub-labels and equivalent labels](06h-edge-label-readings.md#sub-labels-and-equivalent-labels)),
a traversal, a recall expansion and a SPARQL pattern asking `relatedTo` read the `owns` edges too, each answered under its own stored
label; writes are unchanged, and a write of `relatedTo` beside a stored `owns` edge is a second edge. A schema diff names a change to
either field as structural.

| Change | An older peer receiving it | An older peer sending it |
|---|---|---|
| A label declaring `subLabelOf` or `equivalentLabel` | Keeps the space and drops the two keys, so it reads each label alone | Sends no hierarchy |
| A rollback to a build without the label hierarchy | Keeps the space and drops the keys; a schema saved on it loses them | Not applicable |

A 7.0.0 network admits no older peer, so these cells arise only on a single instance rolled back, or from a backup restored.

**After upgrading, a fact or a text in a schema can hold more emoji than an older build accepts.** The length limits count characters
(code points), so most emoji are one; an older build counts them as two. A purpose of 4,000 characters with one emoji is within the limit
here and over it there.

| Change | An older peer receiving it | An older peer sending it |
|---|---|---|
| A schema with a text that is over a limit only in the older count | Refuses that network's schema whole, names the field in its log, and keeps the schema it has | Sends one only when it holds it since before a rollback; it is taken here |
| A fact that is over the limit only in the older count | Does not store it, and names its id in its log | Sends one only when it holds it since before a rollback; it is taken here |
| A rollback to a build with the older count | Starts, and keeps the facts and the space's own schema as they are. A save that sends such a text is refused until the text is shorter, and so is a save that changes anything else in a type that holds one. From a schema that a network gave, it leaves out the type or the field that holds one, without a line in its log. It does not run a pattern of that kind: a `strict` space refuses the records it applies to until the pattern is shorter | Not applicable |

A 7.0.0 network admits no older peer, so these cells arise only on a single instance rolled back, or from a backup restored.

**After upgrading, a review act asks the write right of what it changes, and some review answers change.** Resolving a
contradiction and merging a duplicate need `knowledge: write`, resolving a file conflict (one or in bulk, every action)
`files: write`, in the record's space, beside `dataQuality: write`; dismissing or reopening a contradiction an unfinished
resolve claimed needs `knowledge: write` too. Without it the answer is `404`, as for a record the token cannot see, and
nothing changes ([Contradictions API](14-duplicates-and-webhooks.md#contradictions-api),
[Conflicts API](10-mfa-and-conflicts.md#resolve-a-conflict)). The duplicate and contradiction lists answer `403` for a named
`space` the token cannot read, as the conflict list did. A body these routes refuse names its field first
(`ids: ids must be a non-empty array`): a client matching the old sentence matches the part after the field name.

**After upgrading, an embedder that cannot be reached no longer ends embed jobs `failed`, so an alert on failed jobs does not see an outage.** A job whose embed call could not reach its HTTP endpoint (connection refused or reset, no route, the name not resolving, a timeout) now keeps its attempts and waits with back-off (`pending`, `transientFailures` rising, `lastError` beginning `Could not reach embedding endpoint`), and the worker pauses between jobs until the embedder answers. A wrong hostname waits the same way. Alert on `ythril_embed_jobs_handed_back_total` (or a `pending` count that does not drain while `transientFailures` climbs) as well as on `ythril_embed_jobs_failed_total` and `failed`. Jobs that failed in an earlier outage are re-queued once by the first start of this version, as they were. No action; nothing is stored differently, and a peer's version does not matter.

**After upgrading, a file whose analysis finds the embedder unavailable reads `processing` while it waits, where it read `failed`.** An integrator that polls a file's `embeddingStatus` and acts on `failed` sees no `failed` during an embedder outage: the file stays `processing` until the embedder answers and the file is analysed again, with no attempt spent. A run handed back again and again past a small limit takes the failure path and spends its attempts, so such a file can still end `failed` (see [When the embedder is unavailable](05b-media-embedding.md#when-the-embedder-is-unavailable)). An alert on failed media jobs or on `ythril_media_jobs_failed_total` stays quiet for it; alert on `ythril_media_embedder_probes_total{outcome="unavailable"}` as well. Each instance decides for its own files, so a peer's version does not matter; on an instance still below this release such a file still ends `failed`, and `retry_embed_media` brings it back.

**After upgrading, a space administrator manages only the tokens of the spaces it administers.** Read or write access the same token also holds, on all spaces (the top row of the rights editor) or on another space, no longer widens which tokens it may list, mint, edit, rotate or revoke; those requests answer `403` with `refusals`. A token holding the space-admin floor without instance admin still lists every token, but only an instance administrator edits, rotates or revokes a token that holds instance admin or may create spaces, is bound to a network peer, or has no rights matrix ([Tokens](07-tokens-api.md)). Grant `spaceAdmin` for each space a token must manage. **The 5.0 step that made a token with admin on all four data areas a space administrator now runs once:** the first start of this release runs it one last time and records that in `config.json` as `completedMigrations: ["space-admin-grant-5.0"]`. From then on a token minted with full data access and no space administration keeps that across restarts; a token an earlier restart already promoted keeps `spaceAdmin` until an administrator removes it. Removing the entry from `completedMigrations` runs the step again at the next start. Tokens are this instance's own, so a peer's version does not matter.

**After upgrading, a `config.json` that is there but cannot be read or parsed stops the start instead of opening first-run setup.** An empty
file, one holding only whitespace or `null`, one that is not valid JSON and one the server user may not read each stop the boot with a line naming
`config.json` and the fix; before, the instance came up as a new one, `GET /api/setup/status` said `configured: false` and the unauthenticated
`POST /api/setup/json` wrote a new identity over the file. If a supervisor restarts the container in a loop after the upgrade, read that last log
line: restore the file from a backup or repair its permissions ([Hosting](02-hosting.md#a-config-that-is-there-but-cannot-be-used)). A **missing**
`config.json` is unchanged: it is still a first run. `secrets.json`, `schema-library.json` and `schema-catalogs.json` that are there and cannot be
read stop the start in the same way, where an empty one was used before. A directory delete or move over a subdirectory the server cannot read now
answers `500` `file_system_fault` and changes nothing, where it used to act on the part of the tree it could list
([Files API](05-files-api.md#every-code-a-file-act-answers)).

**After upgrading, every space with RDF on gets a SPARQL triple index built in the background, and storage grows.** The first start after the
upgrade builds one index per RDF space, which takes extra work and extra storage in the database in proportion to each space's records. Nothing
needs to be done and nothing stops: until a space's index is built, its SPARQL queries read the records and answer the same, only more slowly.
`space_rdf_index` shows a space's state and `space_rdf_rebuild` builds one space now, with the knowledge `admin` right
([SPARQL API](04j-sparql-api.md#the-triple-index-and-when-a-query-reads-the-records)). The config key `sparql.maxIndexRowsRead` bounds what
one query may read from the indexes ([Setup API](11-setup-api.md)).

**After upgrading to 6.6.0, the first `docker compose up` of a Compose install waits for the vision and speech models to download, and the media sidecars run offline.** `ollama` and `whisper` now run as a non-root user on a read-only root, read their models from a volume mounted read-only, and sit only on the internal `ythril-models` network. Two one-shot services, `ollama-models` and `whisper-models`, fetch the models first on the outbound `ythril-media` network, so `docker compose up` takes as long as the download (moondream is 1.7 GB) and a sidecar no longer downloads a model on first use. `docker exec ythril-ollama ollama pull` now fails: to add a model, add its name to `OLLAMA_PULL_MODELS` or `WHISPER_PULL_MODELS` in `.env` (separated by spaces or commas; defaults `moondream` and `base`) and run `docker compose up ollama-models` (or `whisper-models`). A download that fails prints a `WARN:` line in `docker compose logs ollama-models`, and the sidecar starts with the models it has; Ythril's own error and pipeline status name the variable and the command when a bundled sidecar lacks a model. The vision models stay in the same volume, `ythril-ollama-models`. **The speech models are carried over:** `whisper-models` copies the models of the old `ythril-whisper-cache` volume into the new `ythril-whisper-models` volume, so a speech model other than `base` needs no download. Once that has run, remove the old volume with `docker volume rm <project>_ythril-whisper-cache`. `MODEL_PULL_TIMEOUT` (default `1800` seconds) bounds one download, and `OLLAMA_REPLICAS=0` / `WHISPER_REPLICAS=0` drop the sidecar and its fetch. See [Hosting](02-hosting.md) and [Dependencies](../dependencies.md#media--document-runtime-images-docker--kubernetes-sidecars).

**After upgrading to 6.6.0, the record of a file whose bytes this instance no longer has is removed, and that cannot be undone.** Before, such
a record stayed for good: counted, never listed, so no one could delete it. Once a day per space the instance now looks for records whose bytes
are missing from its disk and stamps them. A stamped record is removed one day after the stamp when it has a recorded hash, and 30 days after
when it has none, or when a restore or import brought the space's records back in the last 30 days. It is removed only once every peer this
instance pulls the space from has completed a sync since, and never while most of the space's files (or a whole top-level directory) are
missing at once: that looks like an unmounted volume, not lost files. The removal is this instance's only: no tombstone is written, so a peer
keeps its copy, and one that still holds the bytes sends the file back as an ordinary arrival. **Before upgrading, put back the bytes of every
file whose record you want to keep** (restore the files volume from a backup); `filesAwaitingBytes` on the space's stats counts the records
waiting for their bytes, and the audit log names what each pass removed (`file.absent_bytes.sweep`).

**After upgrading, a reindex over REST asks the second factor, as a reembed does.** On an instance with MFA on,
`POST /api/brain/spaces/:spaceId/reindex` with a personal token and no `X-TOTP-Code` header is answered `403 MFA_REQUIRED`; a script or an
integration that reindexes with a personal token sends the code. The web app asks for it. A peer-bound token is refused a reindex or a reembed of a
space that is held, on every route that asks the second factor. The MCP tools `space_reindex` and `space_reembed` refuse such a token with `403`, as MCP cannot present the code (use the REST route or the web app); `space_reindex` is open to a token with `knowledge: admin` on the space, not only to an instance admin
([Brain Ops API](04d-brain-ops-api.md#reindex-space)).

**After upgrading to the release that repairs stale embeddings, run `POST /api/spaces/:id/reembed` for each space, again until its answer says `truncated: false`.** It now also queues
every record whose stored text is not its current text (`stale` in its answer): a record whose text changed while its embedding job could
not be queued, which kept the vector and the lexical text of its previous content, and a record a peer sent that this instance
suppresses, which was stored without lexical text. The call reads every record of the space once. Nothing runs it for you.
**The first run after upgrading is a partial reindex.** It also re-embeds every record written under an older text format, every record with no
stored text at all, and every edge whose endpoint was renamed since it was embedded, which may be a large share of an older space, up to the
`limit` of the call (call again once the worker has drained what it queued).

**File rows stored before bundle-71 under another spelling of their path.** Until bundle-71 a file row's id was the caller's text as it came:
no Unicode normalisation, no collapse of `//`, `.` and `..`. A file a macOS peer delivered under a decomposed name, or one uploaded as `a//b`
or `./a`, was stored under that id. Since then the id is the path's canonical key, so such a row was invisible to every door and an
upgraded peer counted it in `filemeta.rejected` each time it was offered (a divergent leaf of the space hash meanwhile). **Nothing migrates at
boot.** The first door that WRITES the file's row (an edit, an upload, a delete, a move, a peer's metadata for it) puts it at its key,
and a networked space converges on its first sync cycle, which reads every top-level row; an un-networked space converges file by file as they
are written. A read (a download, an inspect) finds the row where it is and writes nothing, so a token that can only read never causes a write. The row keeps its version, author, creation time and metadata and takes a new landing position, which is how it reaches peers. When
a row already stands at the key the higher version wins (the one at the key on a tie), and a row a held delete shadows is removed here as an
arrival it shadows would be. The row's links follow it to its key (each under the instance that wrote it), or, when the row does not survive,
leave this instance's own link rows. **No tombstone is written, for the file or for a link, and nothing a peer holds is deleted.** A failure is logged once per window and the row
stays where it was until the next touch.

**After upgrading, a space one network member lacks no longer fails that member's whole sync, and such a network reads `partial`.** The member's other spaces sync, its failure count stays at 0, and the space is named with the reason in the sync history, on the member's row and in the sync answer.

- **An alert on `sync.cycle.completed` goes quiet for such a network** until the member's operator accepts or dismisses the space. `sync.cycle.partial` fires once per change of the declined and held spaces, and while a transfer continues next cycle, not every cycle; `ythril_space_exchange_declined` shows how many are open.
- **Each member is asked again at its next sync for the spaces it declined before the upgrade**, so that it says why. A pub/sub subscriber that left a space declines it once more, and is asked again only after a restart.
- **Upgrade both sides.** An older member still answers `403` for a space it does not carry, which fails its turn; an older sender reads the new answer as a space left and does not ask again until the member announces it.

**After upgrading with the shipped `docker-compose.yml`, the database asks for 64000 open files.** A Docker that runs without root and whose user limit is lower refuses to start the container: raise that limit on the host, or set `YTHRIL_MONGO_NOFILE_LIMIT` in `.env` to what the host allows. If you run the database from a Compose file of your own, set `ulimits.nofile` there too ([Open files](02-hosting.md)).

**After upgrading, moving a file changes the `_id` of the edges this instance wrote to it, and deleting a file, fact or chrono entry removes them.** Before, such an edge stayed as it was and named nothing. Nothing runs on upgrade.

- **Read an edge again after a move** where a client keeps edge ids: the old id answers `404`, and no webhook announces the new one. An edge that goes, with a delete or as a duplicate at the new path, is announced as `edge.deleted` ([Files](05-files-api.md#a-file-is-identified-by-its-path-and-that-is-the-one-record-type-where-it-is)).
- **An edge that an earlier move or delete left at an old path stays there** until you remove it.
- **Each instance does this for the edges it wrote.** A member on an older release leaves its own as they are when it moves or deletes a file.

**Before downgrading, settle a held rename.** An older version does not know that an interrupted rename is held, and goes on with it at its start, although another space has the new id or the old space left the config. When `config.json` holds `pendingSpaceOp` with `newIdTaken`, sort out which data belongs to which space and remove that rename's entry first; an entry under its `behind` is another operation and takes its place ([rename a space](06-spaces-api.md#rename-a-space)). That is for a rename whose spaces hold no links from before 5.0: while the last line of a start says to leave the entry, leave it and do not downgrade ([a rename or a deletion that could not be finished](06c-space-deletion-and-wipe-api.md#a-rename-or-a-deletion-that-could-not-be-finished)). An older version may not finish what stands under `behind`: let every rename and deletion end before you downgrade, so that `pendingSpaceOp` is gone.

**Upgrading to 6.6.0 retires the per-type schema files.** The files `schemas/<space>_<kind>_<type>.json` that earlier versions wrote into a space after every schema save are no longer written, and the housekeeping cycle removes the ones this instance wrote, locally and without a tombstone; a file you uploaded at such a path has a record and is kept. The schema versions a space uses are kept privately instead, in the space's `<space>_schema_snapshots` collection, named by their fingerprints. A version is kept while a record here carries it, while it is current or a network's layer, and while a kept version links it; once none holds, the housekeeping cycle removes it no sooner than a day after it first found it unused. An admin space export carries the versions its records use (`schemaSnapshots`); an importer below 6.6 skips that key, lands the records without their versions, and those versions are then fetched from members or stay unheld. A reader of the old files reads the schema from `GET /api/spaces/:id/meta` or MCP `space_meta`, whose `schemaFingerprint` names the version in force.

**Upgrading to 6.6.0 lets a schema change convert the records it affects, and a member below 6.6.0 converts nothing.** A schema save with `convertRecords`, and the Convert act, stamp the copies that already fit the new schema and rewrite the copies their steps change ([Converting Records](06e-converting-records.md)). **Nothing runs on upgrade**: a space that never converts is untouched, and no record is stamped or rewritten until someone asks. Before the first conversion know that **a rewrite is an edit**: the record moves to the top of every list sorted by change date, its `updatedAt` moves, it replicates to every peer and it is embedded again, and it cannot be undone; a stamp is none of that. **On a network, a member below 6.6.0 keeps the steps on the vote round, takes the schema as voted and converts nothing**: its records stay as they were written, under the old schema. After it upgrades, run the Convert act on the types the change reached (`POST /api/spaces/:id/schema-convert`, MCP `space_schema_convert`, which needs `knowledge: admin` and the space's admin right) to convert the copies it holds; the copies the other members already rewrote reach it at its sync like any edit. A member of this release that does not apply a round's steps (the proposer's signature over them did not verify, or its own definitions still declare a renamed property's old name) takes the schema, stamps the copies that conform and lists the rest ([Converting Records](06e-converting-records.md#on-a-network)).

**Upgrading to 6.6.0 gives every member of a club, closed or democratic network the network's schema for the spaces it holds.** A member that joined one before this release, or whose join could not fetch the schema, holds the space with no types and no validation mode. On its first sync cycle after the upgrade it asks the member that admitted it (the first member, for a join made before 5.6 and when the recorded admitter has left the network; a network stored before 5.2.0 has no `origin` and reads as joined) for the schema on `GET /api/sync/meta` and keeps it as the network's layer, once per space ([Sync Protocol → Schema phase](../sync-protocol.md#schema-phase-pubsub-and-braintree)). A member that holds only the changed fields of one passed schema vote, and no more, is healed the same way: its partial layer is replaced by the network's whole schema. The network's creator and a member that proposed the space never take a layer. **A network created on a build before 5.2.0 does not record that this instance created it**, and nothing else tells such a creator from a joiner: it reads as a member that has not healed, serves `networkSeeded: false`, and the members that joined through it take no schema from it. **From then on, that space runs on the network's types and validation mode**: with `validationMode: strict`, a write that does not fit the network's schema is refused there, where it was taken before. **Mixed versions**: the door is older than this release and serves a member of any network type, so an older member serves the schema to a newer one; it never asks for it itself. This release adds two keys to the answer (`network`, the network's own part, and `networkSeeded`); a newer member reads them where they are, and reads `meta` from an older one, whose answer for a non-creator then also holds that member's own definitions: it may store that, but only an answer that says `networkSeeded: true` settles the space, so it asks again each cycle until its admitter has upgraded and says so. An older member stays without the schema until it upgrades. A member whose peer token lacks `schema: read` (a hand-made per-area token) is refused, logs it once per cycle and syncs its records as before.

**Upgrading to 6.5.0 splits no passage you already have: a file converted earlier whose passages are larger than the embedder accepts must be converted again.** Every document passage is now split so that what the embedder is sent (heading, body and task prefix) is at most `embedding.maxInputBytes` bytes (6,000 by default; a table is cut at its row lines, a fence or a long line at the furthest character). Passages already stored are not changed, and one over the ceiling is not embedded as a cut text, with the built-in model as with an HTTP embedder (a passage that had a vector of its cut text loses it at its next reindex or reembed): its embed job ends `failed` at once with `lastError` beginning `This passage is larger than the embedder accepts`, and the file stays findable by its words only. Find them with `list_embed_jobs` (status `failed`) or `ythril_embed_jobs_failed_total{reason="over_ceiling"}`, or by a file reading *partial* when the embedder refused its passages during conversion (`ythril_conversion_chunks_unembedded_total`). Then run `retry_embed_file` (or `POST /api/files/:spaceId/retry_embedding?path=<file>`) on each affected file: it works on a file that completed, deletes the file's old passages and converts it again. A reindex or reembed does not do this, because it re-embeds the stored passages. A file whose passages already fit needs nothing.

**Upgrading to 6.0 turns every proxy space into personal views. It is breaking, and a 5.x build cannot read the result.**
A proxy was a space whose `proxyFor` listed other spaces, shared by everyone who could reach it. It is no longer a space:
the same idea is now a **personal view**, a named list of spaces that one token reads through
([Personal views](06d-personal-views.md)). What the upgrade does, at boot and again at every config reload:

- **Each proxy becomes a view for each live instance-admin token**, with the same members and the proxy's id as its name
  (`@team` for a proxy `team`). A name an admin already holds becomes `<name>-2`. Running the conversion again adds
  nothing for an owner that already holds the view made from that proxy. With **no live instance-admin token** the
  definition waits as an *unclaimed view*: `GET /api/admin/views/orphans` lists it, `POST /api/admin/views/claim { name }`
  (MCP `view_claim`) gives it to the calling admin, and nothing is lost meanwhile.
- **A token other than an admin's receives no view.** An integrator that read through a shared proxy must create its own
  view (`POST /api/views`, MCP `view_create`) or read the member spaces directly; a token manager may give a token a copy
  of a view it holds or manages (`POST /api/views/:id/copy`, MFA step-up like token management). An integrator that
  reported its proxies, such as a team or crafts proxy, recreates each as its own view.
- **The old id leaves `spaces`, every network that carried it, and every token's rights rows, and it is reserved.**
  Peers see this member as having **left** that network space, which is permanent and quiet. A reserved id answers `410 Gone` with `code: "space_retired"` and a sentence that it was a shared proxy
  and is now personal views, on **every** door and to every caller. Creating a space under it, renaming a space to it and
  joining a network space under it are `409` until an instance admin purges it.
- **Purging a retired id** (`POST /api/admin/views/retired/:id/purge`, MCP `view_purge_retired`) drops everything the id
  still holds (its collections, vector indexes, files and activity) and releases it. If it fails part way the id stays
  reserved and running it again resumes. While OIDC maps spaces from a claim, it is refused `409`
  `retired_purge_unconfirmed` naming `confirmOidcClaims`, because a user whose claim still names the id would reach a
  space created under it later; send `confirmOidcClaims: true` to go ahead. It is refused `409`
  `retired_purge_rename_stands` while an interrupted rename from or to the id is not over. `GET /api/admin/views/migration` (MCP
  `view_migration`) reports what the upgrade converted, the networks that lost an id, the unclaimed definitions and the
  ids still reserved; `GET /api/spaces` also lists `retiredSpaceIds`, to instance admins only.
- **A webhook subscription that named only retired ids is disabled, not emptied**, because an empty `spaces` list means
  every space.
- **`targetSpace` is refused by name on every write door**, both REST spellings (query and body) and MCP, with `space` as
  the replacement: name the member space. **`proxyFor` on `POST /api/spaces` and `save_space` is refused by name**,
  pointing at `POST /api/views` / `view_create`. A merge, a reindex or a reembed of a view id answers as a missing space.
- **A read through a view is judged per member, at call time, by what the caller can read there**; a member it cannot
  read drops out, and the answer's `viewMembers` says which were read. A proxy used to hand every caller the members
  they reached, and wrote through a member it named; a view never writes.

**Before the first conversion the upgrade writes `config.json.pre-6.0` beside `config.json`.** It holds the file exactly as
5.x left it. Views live in `config.json`, not in the database, so a Mongo backup does not carry them: back up the config
with the data. A config reload that finds a file without the views the process holds keeps them and logs a line. **The copy is written only when the upgrade converted proxies** (an instance with none gets no `config.json.pre-6.0`), so a rollback does not depend on one existing; see Rolling Back.

**Upgrade every instance of a network to 6.0 together: a 5.x peer and a 6.0 peer exchange nothing.** A 6.0 instance pages by the position a record landed at and answers `positions: 1`; a 5.x peer pages by version and sends `sinceSeq`, which a 6.0 instance refuses with `400`. A 6.0 instance ends its turn with a 5.x peer without writing a mark or counting a failure, and shows the member as *Version too old* (it recognises a 5.x answer by the missing `positions: 1`); a 5.x instance meets the `400` and reports it as it reports any refusal. There is no 5.6.x patch that bridges the two; the gap is accepted, and the fix is upgrading every member.

**Upgrading to 6.0 carries every space into position space, once, and a space answers `503 positions_building` while it waits.** Sync pages by a position this instance gives a record when it lands, not by the record's version (`seq`). Every row a 5.6 build stored has a version and no position, so the first 6.0 start gives it one, by identity (`pos = seq`, below every clock value), and gives every row of a record family its `writtenHere` mark. The first start also carries the marks: each `lastSeqReceived`, `lastSeqPushed` and `lastSeqServed` becomes `lastPosReceived`, `lastPosPushed` and `lastPosServed` with the same number, so the first 6.0 cycle offers exactly what 5.6's next cycle would have, and each scanner cursor is carried the same way. The 5.6 marks stay in `config.json`, frozen, for a rollback.

- **The work is done by an owed job, not at boot.** A counter document with neither marker field owes its first carry (`positionsOwed: "carry"`); the job (every 60 s) builds the `(pos, _id)` index first, then positions each collection 1,000 rows at a time, and records the space ready in one write. A crash or a failed index build leaves the space owing and the next tick finishes it. `GET /metrics` says how many spaces owe, by kind (`ythril_positions_building_spaces`), counting only the spaces this instance serves: the kept counter document of a space deleted before the upgrade owes its carry too, and is carried only if a space with that id is created again (inline, before the create answers). The carry rewrites every document once, so the vector search index re-reads every document of every collection once.
- **Until it ends the space is held, not failed.** Every sync door of a space that owes answers `503` with `code: "positions_building"`, which a sender reads as held: no mark moves and no member failure is counted. A space created, renamed or restored at runtime is ready before its act answers (a restore of a 5.6 backup carries it inline). A write to the space still lands, at a clock position.
- **The start is recorded once, in `config.json`**: `positionsSince` (an ISO instant) says this instance began its first carry, and no 5.6 build writes it or removes it. Before it, a counter document with neither marker field owes its first carry; after it, such a document is one a 5.6 build created or replaced and owes a repair.
- **Records 5.6 shadowed stay shadowed.** A record below an author-guarded 5.6 mark that the reader never saw is not offered again by the carry. The operator's re-read is the one recovery ([Networks API](08-networks-api.md#re-read-a-network-d-20)); it can bring back records peers deleted and forgot.
- **Pre-6.0 tombstones carry no `issuedHere`**: nothing stored before 6.0 proves who issued one, so a legacy tombstone is not pushed on a mesh as this instance's own. Peers get it by pull, which serves every stored tombstone.
- **Re-upgrading after a rollback repairs what 5.6 changed.** A 5.6 build keeps a row's old position when it edits the row, drops it when a pull replaces the row, and moves a file row's version without moving the counter. On every start the detector marks a space `repair` when its counter moved under a 5.6 allocation (`seq` differs from `seqSeenBy6`), when a member's `lastSyncAt` differs from `lastSyncAtBy6` (a 5.6 build synced with it), and when its counter document has neither marker field after the first carry. The repair gives every row with no position, or whose `posAtSeq` is not its `seq`, a fresh clock position (never the identity band: peers' marks for this instance are in the clock band after a rollback) and a recomputed `writtenHere`; rows 5.6 did not change are not touched. A healthy 6.0 state, an announce-only member, a renamed space and a restored space run no repair.

**Upgrading to 6.0 swaps each existing space's edge identity index, and a space waits for it before it stores a fork edge.** An edge's identity (`from`, `to`, `label`, `fromKind`, `toKind`) was held by one unique index. A fork edge, the other instance's version of the same relationship, shares those five fields with its subject, so the index is now partial: unique over the rows whose `forkOf` is null or absent. A space created by 6.0, or whose edges collection is empty, has it from the start. An existing space keeps the full index until the `Edge identity owed` job (every 60 s, started after the server listens) has built `{ from: 1 }` and the partial index beside it, confirmed both from `listIndexes`, and dropped the full one; the full index stands until then, so a space is never without a unique identity, and a failed build is said in the log (unit `edge identity`) and retried at the next tick. `ythril_edge_identity_building_spaces` says how many spaces are waiting.

- **While a space waits, only its edges family is held.** A push of a fork edge, or of an equal-seq copy that would fork, answers `503` with `code: "edge_identity_building"`; a pull holds the edges family. Both are held, not failed: nothing is dropped, the sender keeps the page, no failure is counted, the space's mark stops at the held position and the rest of the space is exchanged as usual. The wait is one tick in the normal case.

**Upgrading to 7.0 swaps each existing space's edge identity index once more, in the background, and an edge with a start waits for it.** The start of an edge's period (`validFrom`) joined its identity: two periods of one relationship are two edges, so the partial unique index is now over `(from, to, label, fromKind, toKind, validFrom)` (`edge_identity_period`). The `Edge identity owed` job (every minute) builds it beside the earlier one, confirms it from `listIndexes` and only then drops the earlier one; an edge with no start indexes it as absent and keeps the id it always had. Until a space is swapped, a write of an edge with a start, and a sync page or restore carrying one, answers `503` with `code: "edge_identity_building"`: held, not failed, so retry it (a sender offers the page again). A `functional` or `inverseFunctional` label counts only edges whose periods overlap from then on.

**Upgrading past 5.6.x changes what `MONGO_URI` does and the answers an integrator can branch on.**

- **Options in `MONGO_URI` win, and three defaults now apply.** `connectTimeoutMS`, `heartbeatFrequencyMS` and `serverSelectionTimeoutMS` default to figures that notice a database that stopped answering (see the `MONGO_URI` row in [Hosting](02-hosting.md)); a string that names one keeps its own. A `serverSelectionTimeoutMS` your string already carried was silently overridden before and is **honoured now**, so a very long one makes an outage last that long. A changed string takes a restart. The boot retry also covers more "not up yet" failures (a node that is not yet primary, a pool with no free connection) and still fails at once on bad credentials or a malformed string.
- **Integrators that branch on status:** a pool checkout that timed out, or a closed pool, answers `503` retryable (it answered `500`); a write concern the deployment can never meet answers `500` with `retryable: false`, `code` and `codeName` (it answered `503`); a store failure under renaming a space, creating one or adding a link answers `503` (it answered `404`, `409` or `422` in the driver's words); and a second delete of a file record already flagged as deleted, or a delete naming a derived record, answers `404` on REST and MCP; a move, a directory create, an upload or a `write_file` whose destination a regular file blocks (`a.txt/x`), or a directory moved into itself, answers `409` with `code: "path_blocked"` (REST answered `500`, MCP `400` with the server's own path in the text, and a source path through a file is `404`, not `409`); a **move onto a name that already holds a file, a folder or a file's record answers `409` with `code: "destination_exists"` and changes nothing (it answered `200` and replaced it: delete the destination first, which deletes it on every instance it is replicated to; an upload and a restore still replace, and so does the conflict resolution `keep-incoming`, which replaces your local file by design)**; a **conflict resolution that places the copy where you chose (`keep-both` with `rename`, `save-to-space`) onto a file, folder, link or file record answers `409` with `code: "destination_exists"` and changes nothing (it answered `200` and replaced it), `save-to-space` needs `files: write` on the target space and a concrete (non-proxy) target, a copy already gone answers `200` with `resolved: "nothing-to-place"`, and a bulk `failed[]` item is `{ id, error, code?, status?, path? }` with a sentence of the server's (it was `{ id, error }` carrying the file system's own text)**; a directory delete without `confirm: true` answers `422` with `code: "confirm_required"`, the space root `400` with `code: "space_root_refused"`, a `confirm` that is not a boolean `400`, and an unreadable path `500` with `code: "file_system_fault"` (it answered `404`), and **the MCP `delete_file` tool takes `confirm`, so a token with `files: write` can now delete a directory tree, as on REST**; a move whose bytes moved and whose records did not follow answers `503` with `Retry-After` and `code: "move_still_owed"`, and the server finishes it (a `404` on a retried move can mean it was finished); and a delete or move that cannot record its deletion answers `500` with `code: "act_not_recorded"` and does nothing (it used to go ahead without the record); a file act the server's own storage refuses answers `500` with `code: "file_system_fault"` on REST as on MCP (REST answered a bare `{ error }` with a route's own sentence). **A failure the server caught and did not recognise is answered by what it is, on every door (it answered `400` with the runtime's own sentence on `POST /api/<tool>`, MCP and the read routes, and a bare `500` on the other REST routes):** an error in the server's own code (`TypeError`, `ReferenceError`, `SyntaxError`, a thrown non-Error) answers `500` with `Internal server error`, `code: "internal"` and `retryable: false`; a file-system failure answers `500` with `code: "file_system_fault"` (a `write_file` or upload whose own write fails included, which answered `400` with the server's data path); a failure to reach another host answers `502`; and only a refusal our own code made in its own words stays a `400` with its sentence. A `RangeError` the runtime raised on the upload doors is a `500`, not a `400` (a sync sender reads `400` as refused about the bytes and stops offering them). Branch on the status and `code`, never on the sentence. A bulk conflict resolution's failed item for such a fault says `code: "internal"` where it said `file_system_fault`. A sync sender keeps retrying a `409`, where it stops re-sending bytes refused with `400` or `422`. See [Auth and limits](03-auth-and-limits.md#a-failure-of-the-store-is-a-503-and-says-so-in-a-field) and [Files](05-files-api.md).
- **Background jobs no longer stop at the first failing space.** A failing or hanging space is reported (see [Background jobs and the spaces they walk](11-setup-api.md#background-jobs-and-the-spaces-they-walk)) and the other spaces are processed; four new metrics count it. Nothing needs configuring: `YTHRIL_HOUSEKEEPING_OP_TIMEOUT_MS` is optional.

**File storage faults, rewrites and peer uploads (Unreleased).** A listing (`list_dir`, `GET /api/files/:spaceId` on a directory) or a read (`read_file`, the download) whose file-system call fails answers `500` with `code: "file_system_fault"` (it answered an empty listing, `404` or `File not found`); a path that names nothing keeps its answer. A content rewrite (`write_file`, `POST /api/write_file`, the upload) **merges** its `properties` over the stored ones (it replaced them): `properties: {}` now keeps the bag, and a key is removed with `update_file_meta` `deleteFields`. A peer-bound token's upload that carries `description`, `tags`, `properties` or `ttlDays` is now `400` (it was ignored), and its `write_file` call is `403`. See [Files](05-files-api.md).

<!-- file-act-codes -->
**The codes a file act answers** are `path_blocked`, `destination_exists`, `destination_held_after_move`, `confirm_required`, `space_root_refused`, `move_still_owed`, `act_not_recorded`, `file_system_fault` and `space_retired` (`410`, a retired space id); a client that meets one it does not know acts on the HTTP status. `destination_held_after_move` (`409`, with `heldBy`) is a move whose bytes moved while the records of another file hold an id its records need: delete that file and repeat the move. See [Files](05-files-api.md#every-code-a-file-act-answers).

**The first sweep cycles after upgrading remove rows that earlier releases left behind when a file was deleted or moved, and that is irreversible.** The retention sweep gains a step (`TTL sweep: repairing rows a deleted file left`) that scans each space in the background, a few pages per cycle, and removes (1) the derived rows (chunks, converted and extracted copies, caption and face rows) whose file has no record, has a deleted file's audit record, or is another file, and (2) the links from a path whose file **this instance** deleted, written by this instance, with no record, no bytes and no move in progress at that path, each with a tombstone so peers drop theirs. It removes nothing authored and nothing of a file that is there; a row it cannot explain, or one written while it scans, is kept. A second scan starts no sooner than a day after the first finished, and a restore or an import starts it over. Progress is kept in this instance's own configuration (`leakedRowScan` on the space's entry, never replicated), so **rolling back to an earlier build is harmless**: it ignores that key and removes nothing. What it did stays done. `ythril_leaked_rows_removed_total` and `ythril_leaked_rows_kept_total` say how much it removed and kept, and the gauge `ythril_leaked_rows_repair_pending_spaces` how many spaces still owe a scan ([Setup](11-setup-api.md#background-jobs-and-the-spaces-they-walk)).

**After upgrading, file records whose bytes are gone from the disk are removed from this instance after a wait, and that is irreversible.** The retention sweep gains a step (`TTL sweep: removing records whose bytes are gone`) that notes, per space, each live file record whose bytes are not on disk (`bytesAbsentSince`, local: never sent to a peer or shown in an answer) and removes it **on this instance only**, with no tombstone, no webhook and no live event, after **1 day** (a record with a `sha256`) or **30 days** (one without, and every record of a space restored or imported within the last 30 days), and only when every peer this instance pulls the space from has completed a file sync since the note that did not name the path. **30 days** after the note the requirement for peers ends. It never removes while a move is owed, a deletion is pending or published for the path, the space is not taking writes, an upload is open, or most of a space (or all of a top-level folder) is missing at once. From the same release the `files` count of a space leaves such a record out and `filesAwaitingBytes` counts it. A peer that still holds the file brings its bytes back, and the record with them. Progress is kept in this instance's own configuration (`absentBytesScan`, `filesRestoredAt`, never replicated), so **rolling back to an earlier build is harmless**: it ignores the keys and removes nothing. What was removed stays removed. `ythril_files_absent_bytes_removed_total` says how much it removed, `ythril_files_awaiting_bytes` and `ythril_files_absent_bytes_held` how many wait and why ([Setup](11-setup-api.md#background-jobs-and-the-spaces-they-walk)).

**Upgrading to the release with a type's history builds `{ label: 1 }` on every edges collection in the background**, after
the server listens; a space created after the upgrade has it from the start. Until a collection's build ends, the schema tab's
list of edge labels not defined in the space may take longer to appear. Nothing is owed by the operator.

**Upgrading past 5.6.x builds a new index on every record collection, in the background; until a collection's build ends
its sync reads stay tie-safe and are only slower.** Sync pages, the push and the two scanners now read in `(seq, _id)` order, so records
that share a `seq` are never skipped at a page boundary, and that order needs `{ seq: 1, _id: 1 }` on the facts, entities,
edges, chrono, links and files collections and on the tombstones. A collection that already exists gets it from a pass that
starts AFTER the server is listening (the boot does not wait for it), one collection at a time; the log says when the first
build starts and, per space, when it ends, and the `{ seq: 1 }` (tombstones: `{ type: 1, seq: 1 }`) each one replaces is
dropped only once its replacement is confirmed. On a large collection the build takes a while and costs the database
some write and read capacity meanwhile. Until a collection's build ends its sync reads behave as they did before — by seq
alone — which is correct for distinct seqs and not yet safe for a run of equal ones; a collection created by the new version
has the index from its first write. Two things an integrator can see:

- **The cursor a page returns is a pair now, still opaque.** A client that echoes it is unchanged, and a cursor from an
  older server (the bare seq) is still read. A build that predates this change reads a pair as follows: one with the sync
  read validation (`Q-388`) answers a pair with `400`, and one before it reads the seq alone. That only matters for a cursor
  in flight across a rollback, and nothing is lost by it — a cycle that meets the `400` stops and starts again from its
  watermark.
- **The tombstone route has a cursor mode** that pages through any number of tombstones at one seq ([Sync API](09-sync-api.md#tombstones)).

**Upgrading past 5.6.x adds one unique index to every edges collection, and a functional label then holds under concurrent
writers.** A space created after the upgrade gets the index when it is set up. An existing edges collection gets it from
the background index pass after start-up, as the keyset indexes do, because building it reads every edge and start-up
must not wait on that; until the pass reaches a space, a race there behaves as it did before. A space whose build fails
is said in the log (`index _functionalGuard_1 on edges` under the `Space indexes` or `query indexes` step, see
[Background jobs](11-setup-api.md#background-jobs-and-the-spaces-they-walk)) and works anyway, with the build tried
again by the next index pass. Every write guard added since has a unique index of its own, built and said the same way:
`index _symmetricGuard_1 on edges`, `index _inverseFunctionalGuard_1 on edges` and `index _bothEndsGuard_1 on edges`, the
last of which holds a label both symmetric and functional at both ends, so two concurrent writers at different ends of
it cannot both store an edge. Once it
exists, the second of two concurrent writers under a `functional` label in a `strict` space is refused like a sequential
one. Four things an integrator can see:

- **A second edge to the same `to` of another kind is now refused.** "Another edge" is one of a different identity
  (`to` and both kinds); the check used to count distinct `to` values. It needs one id held by two kinds of record, so it
  is rare, and a second edge already stored is not touched.
- **`POST /api/spaces/:id/validate-schema` answers a new key, `staleGuards`**, beside `violations`, which is unchanged.
- **A relabel onto an identity another edge holds answers `409 edge_identity_taken`** on the in-place path too, where it
  answered `500`.
- **A restore rebuilds every index of a space before its hold lifts**, the retention sweep's included, and
  `GET /api/admin/data/restore` reports each space's `edgeIndexes`: `{ "failed": [] }` means every unique index of the space
  (the edge identity and write guard, the link pair) stood. One that does not fails that space's restore act, naming the
  index, and the act is retried with the space held, instead of being reported beside a finished restore.
  A puller that predates it keeps its older mode, and still stops at a run of more than `limit` tombstones at one seq until it
  upgrades.

The duplicate and contradiction scanners keep their cursor as `(seq, _id)`: the first run after the upgrade scans the
records at the one `seq` its cursor named once more, and nothing below it.

**Upgrading past 5.6.x changes who may delete what below a publisher or a parent, and re-reads that upstream's deletions once.**
On a pub/sub network or a tree, an instance now applies its direct upstream's deletion of a record **that upstream
delivered to it, whoever wrote it**. Until now it applied a deletion only to a record the deleting instance wrote,
so a record the publisher relayed from a third instance, and any record a publisher's retention sweep removed
after relaying it, stayed on every subscriber for good. What stays out of an upstream's reach: records this
instance wrote itself, and records that reached it through any other peer. **The cost is the same trust the
network already extends: a publisher or parent that is compromised or misconfigured can delete, on every instance
below it, everything it relayed.** Clubs, closed and democratic networks are unchanged. The rule is in
[Sync Protocol → Tombstone deletion authorisation](../sync-protocol.md#tombstone-deletion-authorisation).

- **A one-time back-fill, then a one-time re-read, in each space's first sync cycle after the upgrade.** The
  instance records, per record, which peer delivered it; rows stored before the upgrade carry no such record,
  so each space is stamped once (a record is attributed to the upstream only when every network carrying the
  space has that one upstream and the record was written by someone else; every other row is attributed to
  nobody, and is deletable by its own author alone). Then, per space, the instance asks each upstream for its
  tombstones from the beginning and applies them, which delivers the deletions it declined while it ran the
  older rule. It does not touch your record watermark and moves no record. It is bounded per cycle, so a long
  set finishes over several cycles from where it stopped; if the upstream cannot answer it stays owed and is
  said once in the log.
- **Watch it.** The gauge `ythril_sync_tombstone_rereads_owed` is the number still owed and falls to `0`; each
  space says so in one info line when its re-read finishes (even when it deleted none), naming the upstream and how many records it deleted;
  `ythril_sync_tombstones_applied_total{ground="upstream"}` carries those deletions; and a deletion that is
  declined is counted in `ythril_sync_tombstones_declined_total{kind,reason}` and said once per peer, space and
  reason (see [Prometheus Metrics](11-setup-api.md#prometheus-metrics)). An instance that joined after the upgrade has nothing to re-read.
- **What it recovers, and what it cannot.** Only deletions the upstream still holds. An upstream pruned a
  tombstone once every member counted as past it, and a declined one counted, so a deletion that is old enough may
  be gone at the source: the record it would have removed stays until you delete it. A `merkle: true` network shows
  that as a divergence on the space. A re-read deletes a record only if its seq is not above the tombstone's, which
  fails toward keeping a record re-created after the deletion.
- **Upgrade root-first.** On 5.x, a middle node that re-read after its children had passed the seq a relayed tombstone
  carries left them holding the record, because a relayed tombstone kept its issuer's seq and was not offered again
  by that seq (the same limit that records had). Upgrading the root, then each level below it, avoids it. From 6.0 a
  relayed tombstone keeps its issuer's version and is served by the position it landed at, so a hop below it still receives it.

**Upgrading past 5.6.x changes what a file a peer delivers does on the instance that receives it, and what a conversion's sidecar is.** The receiver applies its own rules to every file it is given, and a file's arrival is recorded completely, by one function, whether the peer pushed it or this instance pulled it.

- **A peer's byte push no longer fires `file.created`, and a peer's pushed or pulled file no longer refreshes an open Files page.** A write no user made is announced to no one, as a synced record never was. A person's upload, delete or move, an MCP tool call and an ingest's transcript still fire. An integrator that listened to `file.created` to learn that a peer delivered a file must list the files instead.
- **A document a peer delivers is converted by this instance's own pipeline**, by push or by pull: the mode, the models and, where this instance has consented to it, an external assist model are this instance's. Until now a pulled `.html` or `.pdf` was stored and never converted, and a changed pulled version kept the previous passages. A backlog is worked off over sync cycles: a file already held whose row names other bytes than the disk's, or that never went through processing, is recorded and queued by a later cycle, at most a small fixed number per space per cycle (`ythril_sync_file_arrivals_total{outcome="repaired_…"}`), with no boot-time job. Expect conversion and, with consent, external-model traffic after the upgrade.
- **Conversion sidecars (`_converted/`, `_extracted/`) no longer travel**; each instance converts by its own settings, so a receiver with conversion off holds no derived text. Sidecars a peer delivered before are retired, bytes and row, by the retention sweep within a cycle (at most 200 per space per pass), with no tombstone and no webhook; the log says `Retired N conversion sidecar(s) a peer delivered into space '…'`.
- **A file's processing status no longer changes its `updatedAt`, and neither does a move of a file another instance wrote.** Rows that drifted before the upgrade converge on their author's `updatedAt` on a `merkle: true` network: the first `MERKLE_DIVERGENCE` arms a re-read of that peer's file rows (`ythril_sync_file_meta_rereads_owed`), with an info line when it finishes and a warning, once, if a small fixed number of re-reads (the warning names it) leave the roots differing. Without `merkle: true` a drifted row keeps its value until the file's next authored edit. Rolling back drops nothing: an older version ignores the `fileMetaRereadAt` mark in its config.
- **A removed description, source, property, tag or suppression mark now reaches peers**, and a soft-deleted file's row stays local, with the deletion carried by the file tombstone; see the table below.
- **A pull whose body is not the manifest's, or is longer or shorter, stores nothing**, a space over its quota is not fetched, and a pull or an upload that cannot record a NEW file removes the bytes it wrote, so nothing is listed or offered to a peer (a pull redoes the file next cycle; an upload answers `5xx` and is sent again). A file whose record still exists, or whose record failed because the database did not answer, keeps its bytes and is brought up to date by the next write or sync (`File pull record failed for space '…' …`, `File pull quota failed …`, `Unrecorded bytes cleanup failed …`).

**Mixed versions: what an older peer does with each change.**

| Change | An older peer receiving it | An older peer sending it |
|---|---|---|
| The upstream ground (needs no new field) | Applies only the issuer's own ground: a relayed record's deletion is declined without a trace, and the sender may prune it. The upgrade's re-read recovers it where the upstream still holds it | Applied here on the upstream ground |
| `POST /api/sync/tombstones` answers `declined` (omitted when zero) | Never sends it; read a missing one as zero | Ignores it |
| `GET /api/sync/tombstones` | Unchanged | Unchanged: this instance pulls as before |
| File tombstones gain `issuer` and `rowSeq`, are judged by the same rule, and keep a newer re-created file | Ignores both keys. It deletes the bytes for any tombstone it is sent, keeps the file's record, and passes the tombstone on without an `issuer`; this instance reads one with no `issuer` as issued by the peer that sent it | Applied here under the rule, with no version to compare: a re-created file is not protected until both ends upgrade |
| `GET /api/sync/file-tombstones` takes `cursor` and answers `nextCursor` | Ignores `cursor`, answers one page at its fixed ceiling with no `nextCursor`; this instance warns that the answer may be cut | Without `cursor` it answers exactly as before, so an older puller reads what it always did (and still cannot read past the ceiling) |
| `POST /api/sync/file-tombstones` is paged and answers `{ applied, refused?, declined? }` | Answers `{ applied }` only, and takes a large body the way it did | Sends one body for everything, which this instance takes up to the per-request cap; a set larger than that cannot succeed until it upgrades |
| Bytes a held file tombstone covers: `200 { tombstoned: true }`; `filemeta.tombstoned` in the batch answer | Stores them, as before, and omits the counter | Treats the `200` as stored and ignores the extra counter: no re-upload loop |
| A conversion's sidecar (`_converted/`, `_extracted/`) is instance-local: never listed in the manifest, pulled, pushed or hashed, and a peer's offer of one is ignored (a delete still removes the rows a sidecar left) | Lists, hashes and offers its own sidecars, and keeps the ones it received; on a `merkle: true` network the two roots differ until every member upgrades | Its push of a sidecar is answered `200 { "ignored": "instance-local" }`, so it records a base and stops; a sidecar it delivered earlier is retired here by the retention sweep |
| A file's removed description, source, properties, tags or suppression mark crosses the wire (`authoredKeys` on a push and on `GET /api/sync/filemeta`, `tags` optional) | Is not sent the new keys: a peer not known to run 5.7.0 or later gets `tags: []` and no list (an older receiver refuses a key it does not declare or a missing `tags`, and answers `200`), so a key removed here stays there until the file's next edit after it upgrades; a peer that refuses is offered the older shape once and treated as older | Sends no list, so a removal at it never reaches this instance |
| A soft-deleted file's row is local audit state: flagged rows are not pushed, served by `GET /api/sync/filemeta` or hashed; the deletion travels as the file tombstone, which each receiver applies by its own `softDeleteFileMeta` | Still pushes a flagged row stripped of its flag, which lands live here (and can retire the tombstone this instance held for the file) until it upgrades; hashes flagged rows | Applies the tombstone by its own setting; receives no flagged row |
| A file above the receiver's single-body limit is pushed through the chunked door (the `202` answer carries `maxBodyBytes`; `x-expected-sha256` binds the assembly) | A receiver that announces no limit is sent ranges under its default and a `413` halves a range; an older sender is unaffected (it ignores `maxBodyBytes`) | Its single body above this instance's `maxUploadBodyBytes` is still answered `413` every cycle until it upgrades |
| A file-metadata `_id` that is not the canonical key of its path (NFC, `/` separators, no empty or `.` segment, `..` collapsed) is refused, and counted in `filemeta.rejected`. This release keys every file row it writes itself by that key | Stores the id it is sent, as before: a row keyed by a spelling of a path, which nothing on that instance reads again | A row an older release stored under a non-canonical spelling (a decomposed accented name from a macOS client, `a//b`, `./a`) keeps that id here, and an upgraded peer refuses it every cycle: the receiver's log names the id, the sender's batch answer counts it in `filemeta.rejected`, and the file's description, tags and properties do not reach that peer. The file's bytes still do, through the manifest. A file written by this release is keyed canonically and replicates |
| A byte door that cannot tell whether the path was deleted (the path of a pending delete cannot be looked at) answers a retryable `503` and stores nothing | Stores the bytes, as before | Its push of that file fails and is tried again on a later cycle, which is the whole of the effect |
| A row created by arriving bytes before their metadata (seq `0`, authored only by the peer that delivered them) is authorless to the deletion authority | Judges its own rows by its own, older, rule; nothing on the wire changes | Its file's origin deleting the file is applied here, not declined; metadata at a seq above `0`, from anyone, makes the row authored and protects it as before |
| A link's space-hash leaf is its relationship and version only (its `author`, `createdAt` and `updatedAt` are left out, for every link), so one relationship held under two ids, or created on two instances, hashes alike | Hashes every link over its stored id and all its fields | **Every space that holds a link reports `MERKLE_DIVERGENCE` against the older peer, every cycle, on a `merkle: true` network, until both ends are upgraded.** Nothing is wrong with the data and nothing is lost: the two roots are computed by different rules. A network upgraded together never shows it |
| Two copies of one file's metadata at one version with other content converge on the lower hash (`arrivingWinsTie`, over `fileContentHash`): the instance whose copy lost swaps to the other and keeps its own as a metadata conflict; the one whose copy won keeps its row | An arriving copy at the version it holds is skipped, whichever it is, so it never swaps and keeps no conflict | **A pair whose losing (higher-hash) copy is on the older peer stays divergent until that peer upgrades:** the older peer skips the lower-hash copy this instance offers, so it never takes it, and the two space hashes differ. When the older peer holds the lower-hash copy, this instance swaps to it and the two agree. No metadata is lost on either side, and the older peer records no conflict, because it displaces nothing |

Every answer added in the table is additive, so an older instance reads it as the answer it always gave.
**A file tombstone this instance held before the upgrade names no version, so it shadows nothing**: the protection
against a peer returning a deleted file applies to deletions made after the upgrade.

**Upgrading to 5.6.0 or later deletes the read spills older versions wrote into spaces, and that cannot be
undone.** Before it, a `recall` or `similar` answer too large to return inline was saved as a file at the root
of the seed's space — `_tmp/graph-<id>.json` or `_tmp/results-<id>.json` — which replicated to every peer and
never expired there. They are one caller's search results, not content, and spills now live outside every
space. From the first boot, a sweep inside the retention pass (every few minutes) removes every such file and its record,
whether it was written here or pulled from a peer, with no tombstone and no webhook; each space it cleans gets one
log line and one audit entry, `file.legacy_spill.sweep`, naming the space. Only that exact root path is
touched: a `_tmp` folder of your own deeper in the tree, and any other file under the root `_tmp`, are left
alone. Copy the root `_tmp/` out of a space's file store first if you want to keep one.

**Upgrading to 5.6.2 or later: records an earlier version pulled from a peer have no vector, and a space export taken earlier has no links.** A record pulled by 5.6.1 or earlier was stored without an embed job, so it stays out of meaning-ranked search until `POST /api/spaces/:id/reembed` (**Backfill missing embeddings** on the space's **Danger Zone** tab) has queued it: run it for each synced space until its answer says `truncated: false`, waiting for the worker to drain what each call queued before the next ([the sync API](09-sync-api.md) says why). A space export taken by 5.6.1 or earlier restores without its links: take a fresh export after upgrading. The file descriptions and tags a pull stored in a stray collection since 4.0 are recovered by the note below.

**Upgrading to 5.6.3 or later recovers the file metadata a 4.0–5.6.1 pull left in `<space>_filemeta`, then drops that
collection, and the drop cannot be undone.** Those versions stored other instances' file descriptions and tags in a
collection nothing read. A pass inside the retention cycle (every few minutes, at most 10,000 records per space per
pass) fills each file row this instance made itself with the keys it lacks, gives a row another instance wrote the
usual newer-wins rule, and never creates a row. A record whose file has no row here waits up to 30 days for the
file's bytes, and is discarded sooner when a file tombstone says the file was deleted (a tombstone from before the upgrade, which names no version, by path alone). A record with a key of the
wrong type, or a chunk's `parentFileId`, is discarded and counted as refused; a key a record lacks is never required,
because only the keys it carries are filled. The log line counts what was discarded; it does not list the records. When a space's collection is empty it is dropped, with one log line and one
audit entry, `file.stray_filemeta.drain`, naming the space. To keep a copy first, `mongodump --collection
<space>_filemeta` before upgrading. 5.6.2 ran an earlier drain that counted most of these records as older than the
stored copy and dropped them; on an instance that already ran it, the collection is gone and this pass has nothing
to recover.

**Upgrading to 5.6.0 or later rebuilds every vector index once, with no gap in search.** Each index gains `_id` as a
filter field, which is what lets a filtered recall complete its answer. Where the database can change an index in
place (Atlas) it does; where it cannot (`mongodb-atlas-local`), the new definition is built under a second name,
searches move to it, the original is rebuilt, and searches move back. Until an index is done, a filtered recall that
needs completing returns what it found and says `filter_window` in `degraded`; every other search is unaffected. On
a large instance this takes as long as building every index twice, in the background.

**Upgrading past 5.6.0 drops the search indexes of every empty collection, once, at boot.** A collection's search
index now exists only while the collection holds a record: mongot keeps one change-stream cursor per index over the
oplog, so an index on an empty collection costs the database on every write anywhere and answers nothing. A populated
collection keeps the index it has, untouched. Expect the instance's index count to fall by the number of empty record
collections — about half, on a measured production instance. An index comes back by itself with its collection's
first record, and goes a minute after its last one is deleted (`SEARCH_INDEX_DROP_DELAY_MS`, default `60000`). A
rollback recreates every one of these indexes at boot; the edge identity index is the exception, and the rollback tool (`server/dist/tools/positions-rollback.js`) drops the 6.0 one and refuses while entity, edge or chrono forks are stored (`--discard-unresolved-forks` deletes them), or a 5.6 build cannot index the edges.

**Upgrading to the release with the file change feed changes what a deleted file leaves.** With
`softDeleteFileMeta` off a deleted, moved or re-keyed file now leaves a feed marker (path, deletion time, position; nothing a person wrote) for
`fileChangeFeedWindowDays` (default 30), and every deletion takes a local position. Files deleted before the upgrade keep the position they had: a
feed read with no cursor lists them as deleted, a cursor never does. The first boot gives every live file row without a position one (bytes that
arrived before, pre-4.0 rows), so the cursor-less listing is complete.

**Upgrading past 5.6.8 strips the records of files deleted under `softDeleteFileMeta` by an earlier build.** The flag
write removes everything the bytes made in the same operation now — the vector, its model, the matched text, the
excerpt, `sha256`, `embeddingStatus`, and a machine-made `description` with its `descriptionSource` — but that is
forward-only, so rows flagged before the upgrade still hold all of it. The retention sweep repairs them a bounded batch
per space per cycle, in the background, with no boot step to run and nothing to wait for. It is query-defined and keeps
no marker: a stripped row stops matching, so once the backlog is gone the repair costs one bounded read per space per
cycle. Every field it removes is LOCAL — never hashed, never offered to a peer — so nothing it does can make two
instances disagree, and a rollback needs nothing: the older build simply stops repairing. What it cannot do is bring
back what it removed, which is the point of the setting.

**And a kept record is now reaped, on its own clock.** A row flagged `deletedAt` is removed once the space's FILE
retention window has passed SINCE THE DELETION — not since the file's own `_expireAt`, which would remove the audit
record on the sweep after the one that made it. A space with no file window reaps none, ever. The purge is its own
sweep unit (`TTL sweep: files-flagged`), so its failures are reported under their own step and a re-upload that revives
the path between the sweep's read and its delete WINS: the row stays live and the loss is not reported as a failure.
After the row is gone, the file TOMBSTONE is what stops a stale copy of the deleted file arriving from a peer.

**Upgrading past 5.6.9 concludes every vote round that is past its deadline, within about a minute of starting, and revokes the credentials of a failed join.** Until now a round past its deadline stayed open in the list until a cast or a sync happened to touch it. The first tick of the new `Vote round expiry` job concludes all of them at once, on every network: a round with a veto ends as vetoed and the rest as expired, so none of them passes and none applies anything. Each is recorded on [Vote Outcomes](08-networks-api.md#vote-outcomes), audited as `network.round.expired`, and then pruned; a round that had already concluded before the upgrade is recorded as `ended`, with the reason not recorded. One consequence is not a no-op and is **irreversible**: a join whose round expired or was vetoed leaves the credentials provisioned for that joiner orphaned, and they are revoked (the peer's token here and the one this instance holds for it), unless another network, or another open round, still references that instance. A joiner that polls afterwards is told `403`. Nothing needs configuring.

**Mixed versions.** A peer on an older build still serves an expired round as open and still adopts one; the older build concludes it as a failure the first time anything touches it. A member on this version never adopts an expired round and refuses a cast on one, so the two ends agree on the result and differ only in how long the round shows as open on the older one.

**Upgrading past 5.6.9 changes how a networked deletion or wipe is answered, and what a peer sees while one is applied.**

- **Branch on `status`, not on `202`.** `DELETE /api/spaces/:id` and `POST /api/admin/spaces/:spaceId/wipe` answer `200` (was `202 vote_pending`) when this instance's own yes passes the round and the change ran; `202` with `status: "passed"` and `queued: true` while the change is still running; `202 vote_pending` only when no round passed. The tool door keeps its `200` envelope, with `data.status`.
- **A networked delete or wipe needs `{ "confirm": true }` (breaking).** Without it the answer is `400` and nothing is opened. The admin wipe needs it on an unnetworked space too.
- **Writes into a space being wiped, deleted, renamed or imported into answer `409`** (`space_being_wiped`, `space_being_deleted`, `space_being_renamed`, `space_being_imported`); retry once it completes.
- **After a networked wipe that resets the space's sequence counters, expect one re-read of the upstream's tombstones for that space per member**, once afterwards; re-reading is idempotent. New edits in the wiped space are still stamped above every version it handed out before, because the version mark in `config.json` ([`versionMarks`](02-hosting.md#versionmarks-in-configjson)) is not reset by the wipe; a version may therefore jump by up to 100,000.
- **A space-scoped user token or an unlisted peer reading a network's votes or members is refused `403`**, and a network this instance does not hold answers `403` (was `404`). Read them through `/api/networks/:id/votes` as an operator.
- **Pub/sub:** a publisher stops sending a space to a subscriber that left it, until the subscriber announces it again; after a restart the publisher asks once more. Such a space is listed as `declined` in the sync history, not as held.
- **An older member's cycle for a held space is refused with `423`** and reads as failed for up to `votingDeadlineHours`. Upgrade the members before a networked wipe.
- **A wipe round opened on an older release with a repeated type in `types` may not pass among mixed-version members**, because their signatures differ. Keep instance clocks in step (NTP).

**Upgrading past 5.6.x changes what a `strict` space refuses, how a schema is saved and what a schema refusal looks like.**
The contract is in the [schema guide](06a-schema-api.md); what an integrator or operator will see:

- **A property key the type does not declare is refused in a `strict` space when a write ADDS it** (flagged in `warn`,
  ignored in `off`), for a type that declares at least one property. Records already carrying such keys are not touched
  and stay editable: only an edit that adds another is refused. **Find them first:** `POST /api/spaces/:id/validate-schema`
  on the upgraded instance lists each (`field: "properties.<key>"`, with `declared`), or run the space in `warn` and read
  `warnings`; declare the keys you mean to keep. A client that sent a key a type never declared starts seeing `schema_violation`.
- **Rules are new** (`typeSchemas.<kind>.<type>.rules`, `meta.rules`). A space with none is unchanged; one that sets
  them needs `schema` `admin`, and a rule this instance could not apply is refused when saved.
- **A schema refusal's `truncated` is a number** (rows left out), was `true`; a refused merge answers the standard
  refusal body (`introduced`, `preExisting`, …), was `{ error, violations }`, still `400`; a bulk row carries `violation`.
- **A body that fails validation answers `{ "error", "issues" }`** and never reflects a received value; `error` is bounded
  prose, no longer a JSON document. Match on `issues[].code` and `path`, not on the old sentence.
- **`POST /api/spaces/:id/validate-schema` pages by `after` / `nextAfter`**: `skip`, `count`, `total`, `nextSkip` and `totalViolations`
  are gone, and `truncated` now says only that the byte budget cut the page (a call stops reading when its page holds `limit` violating records, so it no longer counts the ones it does not show;
  `progress.checked` is what that call read), `limit` and `after` are body parameters, one call reads at most 10,000 records, and a stored `value` is shown only to a
  caller who may read the space's knowledge. It also takes `sample` (one record) and is MCP `schema_validate`.
- **`validate-schema` / `schema_validate` with a `$ref` to a missing or wrong-kind library entry now answers `422`**, with the
  save's own sentence; it answered `200`.
- **MCP write tools answer `warnings`** where `save_edge` answered `violations` on success, `save_entity`, `save_fact` and
  `save_chrono` gain it, and `save_chrono` answers its entry as structured content. A refused write tool call is a row in
  the audit trail whatever refused it.
- **`PUT /api/spaces/:id/meta/typeSchemas/:kind/:type` needs `schema` `admin` when the type's rules differ from the stored
  ones**; `meta.stampSkew`, documented for some time and refused by the body, is now accepted (`schema` `write`).
- **A schema-library entry takes every field an inline type takes**, is checked against the collection it is filed under, a
  `PATCH` merges every key the body accepts (three were accepted and dropped), `deleteFields` takes any schema path, and
  an entry cannot change kind while a space references it as another.
- **On a space in networks**, a write is merged and priced against the space's own definitions and proposes only what it
  changed; a write reaching several networks answers `layers`; `GET /api/spaces/:id/schema-layers` answers `fields`
  (own against effective, `winner`, `hidden`), `unknownFields` and `refusedRounds`.

**Mixed versions: a network is upgraded together, because the schema a network sends is read whole by the release before
this one.** A member on 5.6.x refuses a layer or a round carrying `rules` or `stampSkew` whole — it knows no such key — once
per cycle, and nothing the writer sees says so. A write that sets one therefore answers success **plus a `warnings` row
naming the members whose recorded version is older or unknown** (labels only for a caller who holds `networks: read`).
Upgrade every instance of the network, then set rules. From this release a receiver is a tolerant reader: the next key a
release adds is named on `space_schema_layers` (`unknownFields`) instead of refusing the layer.

**Upgrading past 5.6.x answers an unknown top-level field on a brain write by a per-space setting, and an MCP write no longer refuses one by default.** The setting, `unknownWriteFields`, is `warn` unless a space is set to `refuse` (`PATCH /api/spaces/:id`, or `update_space`). Under `warn` the write is stored and each unknown field is named in `warnings`, where an MCP call used to be refused. Under `refuse` the write is refused, and so is a uniform option a route does not read (`checkDuplicates` on an update, `ttlDays` on a link) and a GET-then-PATCH that sends server-written keys back. The setting is per instance and is never replicated, so members of a network may answer differently. Read `warnings` on the writes an integration sends, and set `refuse` only where you want refusal.

**Upgrading past 5.6.x makes a restore and a migrate acts that run after their answer, and changes what they answer.**
See [Admin API](12a-data-management-api.md#post-apiadmindatarestore) for the whole contract.

- **`POST /api/admin/data/restore` answers `202`** `{ restoreId, backupId, spaces, emptied, leftOut }` (it answered `200` with
  the index results once the restore had run). Poll the new `GET /api/admin/data/restore` until `state` is not `running`; the
  per-space index results (`edgeIndexes`, `vectorIndexes`) are there now; `edgeIndexes: { "failed": [] }` says every unique
  index of the space stood (one that did not fails the act, retryably). A restore whose backup cannot be read is released with
  `POST /api/admin/data/restore/abandon`.
- **A restore makes every space equal to the backup.** A space created after the backup is emptied, a backup naming a space this
  instance no longer serves is refused (`400 backup_names_unserved_spaces`) unless `leaveOut` names it, and a broken backup is
  refused before anything is replaced: a backup that fails at its manifest (no readable manifest, a file it names missing, a
  secret that cannot open it) is `400 backup_not_whole` at the door, and one whose records are broken (a line that does not
  decrypt or parse, a count that is not the manifest's) is accepted with `202` and fails **every** space's act before any is
  replaced (each `owed` with `needsAbandon`; abandon it). The audit log, the queues and the files' bytes are not restored
  (each space's report lists the files that then no longer match their records), and records erased after the backup come back.
- **`POST /api/admin/data/migrate` copies the database online and answers `202`** `{ migrateId, spaces }` (it answered `200`
  and left the copy to a restart that never made it). It is refused with `409 INFRA_MANAGED` when a non-empty `MONGO_URI`
  supplies the URI, and with `409 target_not_empty` when the target holds anything. **An empty `MONGO_URI` now counts as unset**
  everywhere, so an instance started with `MONGO_URI=''` connects to the URI in `config.json` (it connected to the bundled
  default while `GET /api/admin/data/config` said `config`). The old database keeps every record after a migrate.
- **While a space's act stands, writes to it answer `409`** `space_being_restored` or `space_being_migrated`, until that space's
  own act completes; a backup answers `409` `backup_refused_during_restore`, and the instance is in maintenance, until the last
  space's act ends. **An instance-admin token now passes maintenance on every path**, where it was refused outside `/api/admin/*`;
  every other caller still gets the `503` on `/api` and `/mcp`, reads included, and **the web client itself now loads for anyone**
  during maintenance (a `GET` or `HEAD` outside `/api` and `/mcp`). `GET /api/admin/data/maintenance` answers `{ active, manual, heldBy }`.
- **The audit operation `data.restore` is now `data.restore.requested`, and `data.migrate` is `data.migrate.requested`**; the
  outcome is a row of its own when the set ends ([Audit log](13-audit-log-api.md)). Change saved audit queries.

**Upgrading past 6.0.1 writes an audit row for every refused or failed tool call, on MCP and on `POST /api/<tool>`.** A
call to an audited tool is one row at the status it was answered, as a REST request is. With `audit.logReads` on, a
refused or failed **read** (`recall`, `filter`, `similar`, `read_file`, `list_*`) is now a row, at `400`, `403`, `404` or
`500`; with it off, reads still write nothing. A write refused before its space resolved (a space that does not exist,
arguments that are not an object) is now a row, and so is a refused act. A write refused for the token's rights now names
its space. Expect more rows with a `4xx` or `5xx` status in the log, and none with a change list; nothing already stored
changes, and a rollback only stops writing them.

**Coming from 4.x to 7.0, start your data on the latest 6.5 release first, until its log says that every space is converted.** That start turns the
link lists of 4.x into link records; since 7.0 no start does. A space that still holds such a list would lose links on 7.0, so the server does not
start: it ends with exit code 1, no link is converted or removed, and the last line in the log names the space, the reason and what to do
([Links API → Data from before 5.0](04g-links-api.md#data-from-before-50)). A container that restarts by itself says the same again each time and changes nothing more.
Data of 4.x that was started on 7.0 directly can no longer be read by 4.x: do the step that the last line in the log names. To go back to 4.x, restore the backup you made before the upgrade.

### A backup or an export from before 5.0

A restore and an import refuse a backup or an export that holds facts or links the way a version before 5.0 stored them, and replace no
data. Load it on an instance of the version that wrote it, upgrade that instance to 6.5, start it once, and make a new backup or export there.
A restore finds links of that form only after it has started: every space then stays closed to writes until you abandon the restore.
A backup of an instance that held [facts in two collections](04g-links-api.md#facts-in-two-collections) is taken; it restores the facts that
instance served, and not the older collection.

If a 5.x or 6.x instance made the backup, start that instance once and make a new one: a start clears what is left of the old form.
If that instance is gone and it showed the connections of every space, restore the backup on 6.5.14 (later releases refuse it), start that server
once more, and make a new backup there. Do not do this with a backup whose connections could not be read: they would be lost.
The refusal was tested with backups in today's form that were changed to the old one, not with one that a 4.x server wrote.

## Rolling Back

**Nothing but `config.json.pre-6.0` brings the proxies back, and that copy exists only if the upgrade converted proxies.** A rollback to 5.6.x does not need it: the 6.0 `config.json` is read by 5.6, which keeps the keys it does not know (the next section). A 5.x build does not read
`views`, `unclaimedViews`, `retiredSpaceIds` or `viewsMigration` (the report `GET /api/admin/views/migration` answers from), and the 6.0 conversion already removed each proxy (a space entry carrying `proxyFor`) from `spaces`, every
network and every token's rights rows, so a 5.x started on the 6.0 `config.json` runs without them. To return: stop the
stack, put the `config.json.pre-6.0` copy back as `config.json`, then start the older image. Views made since the upgrade
exist only in the 6.0 file and are lost with the swap; keep the 6.0 `config.json` aside if they matter. The peers' view of
the network spaces this member left at the upgrade is permanent; the swap does not undo it.

**A rollback from 6.0 to 5.6.x runs the positions tool first, with 6.0 stopped and before 5.6 starts.** 5.6 runs on the 6.0 `config.json` and database (it reads its own frozen `lastSeq*` marks and keeps unknown keys), but the rows carry fields it does not know. Without the step, 5.6's merkle hashes `pos`, `posAtSeq`, `writtenHere` and `issuedHere` on every brain row, so every rolled-back space on a `merkle: true` network logs `MERKLE_DIVERGENCE` every cycle for data that is the same, its reads return the fields, and a 5.6 local edit is stamped below the row it replaces until its counter is raised. Stop the stack, then, while the compose file still names the 6.0 image:

```sh
docker compose run --rm --no-deps ythril node server/dist/tools/positions-rollback.js
```

then pin the image back to 5.6 and start. The tool takes its settings the way the server does (`MONGO_URI`, else `mongo.uri` in `config.json`; `CONFIG_PATH`), reads `config.json` itself and never rewrites it, and prints `<space>: <n> rows cleared, counter <old> -> <new>` per space and a total (never the database address). It does four things, each safe to run again: it removes `pos`, `posAtSeq`, `writtenHere` and `issuedHere` from every record collection and tombstone collection of every space (a tombstone's `storedVia` stays: 5.x has it), raises each space's counter to the highest version the space stores below the cap (never lower), marks every counter document `positionsOwed: "repair"` so a re-upgrade repairs every space, and leaves `seqSeenBy6` alone. It writes no audit entry (it runs with no instance up). What 5.6 then does is stated above under Upgrading: it re-reads and re-pushes everything since the upgrade, skipping held copies by version, and a record deleted during 6.0 whose tombstone was pruned can come back. An operator who skips the step gets the hash divergence until the re-upgrade repair.

**A rollback to 5.6.x ignores `unknownWriteFields`.** An older build neither reads nor enforces the setting: a space set to `refuse` warns again on REST, and an unknown argument on MCP is refused again by the tool's schema, whatever the space says. The setting stays in the space configuration and takes effect again on an upgrade.

**A rollback to 5.6.x does not enforce the rules this release stored, and drops a layer that carries them.** `rules` and
`stampSkew` stay in `config.json` (and `schema-library.json`), and the older build neither reads nor evaluates them: a `strict`
space accepts what its rules would have refused. A type written through the older build's `PATCH` or `PUT` replaces the
definition, and a type's rules go with it (that build refuses a body that carries `rules`, so the type is sent without them).
An older member refuses a network layer carrying `rules` whole each cycle, as the
mixed-version note above says, and keeps the layer it had. Records written with a property key their type does not
declare are intact: the older build never judged keys. The local fields this release added to a network or a round
(`schemaLayerUnread`, `refusedHere`) are read by nothing older and are never sent to a peer. A round's `metaBase` is the exception: it is not local, it travels with the round (what the changed fields held when the round was proposed), because every member judges the overwrite warning against the same base; nothing older reads it, and a round from a peer before this release carries none.

**A rollback to 5.6.x rebuilds `{ seq: 1 }` before it listens, and leaves the new indexes behind.** An older build creates
`{ seq: 1 }` (tombstones: `{ type: 1, seq: 1 }`) at every boot, before it accepts a request, on each collection that no
longer has it — which, once the background build above has finished and dropped it, is every record collection. On a large
instance that is a boot that takes as long as the build did. The `{ seq: 1, _id: 1 }` indexes stay: an older build neither
reads nor drops them, and they cost a second index on every write until the upgrade is done again. A scanner cursor that
the newer build wrote is read by the older one as its `seq` alone, and scans nothing twice.

**A rollback to 5.6.x carries the delivery stamp into builds that do not know it, and returns to the older deletion rule.**
Every record stored since the upgrade holds `deliveredBy`, a field an older build does not know is local: it hashes it,
so a `merkle: true` network with a rolled-back member logs `MERKLE_DIVERGENCE` for the spaces where it differs, and it
serves it in sync pages. An older peer drops it from record families, but its file schema is strict, so **it refuses
a file record that carries it, and file metadata does not reach an older peer from a rolled-back instance** until
the stamp is gone. Nothing is lost: the records are intact, and an upgrade done again finds the stamps in place
(the markers for the back-fill and the re-read stay in `config.json`; a copy of `config.json` taken before
the upgrade runs both again, harmlessly). The older build applies only a deletion its issuer's own peer delivered
for a record the issuer wrote, so deletions a publisher relayed stop reaching the instance, and file tombstones are
applied with no check of who sent them, as before.

**A rollback to 5.6.x carries the write guard into builds that do not know it, and leaves its index behind.** Every
edge a `strict` space stored under a functional label since the upgrade holds `_functionalGuard`, a field an older build
does not know is local: it hashes it, so a `merkle: true` network with a rolled-back member logs `MERKLE_DIVERGENCE`
for the spaces where it differs, and it serves it in sync pages (an older peer drops it from edge records). The unique
index on it stays, and the older build neither reads nor drops it. An older build that relabels an edge copies the
stored guard onto the new label, where it names a subject the edge is not under. Nothing is lost: the records are
intact, and an upgrade done again finds the guards in place, clears a drifted one the first time a write meets it, and
lists them under `staleGuards` in `validate-schema`. The same holds for each write guard a later release adds, carried
into a build that does not know it: `_symmetricGuard`, `_inverseFunctionalGuard` and `_bothEndsGuard` (an array of both
ends' keys on an edge under a label both symmetric and functional) are hashed, served and left with their indexes by
such a build, as `_functionalGuard` is by 5.6.x.

**Resolve or dismiss every metadata conflict before rolling back to a build that does not have them.** A metadata conflict (`kind: "metadata"` in `GET /api/conflicts`, kept when two instances held different metadata for one file at one version) is a record in the same `conflicts` collection as a file copy, and it names no copy of the file. An older build lists it as a conflict with no `conflictPath`, and any resolution it is asked for reads that missing path and fails (`keep-local` and `keep-incoming` alike), so the row stays until the build is upgraded again. Nothing is lost by that: the record is intact and the standing file row is whichever copy the tie chose. Resolving every one in Conflicts first (Keep mine writes the kept metadata back as an ordinary edit; Keep theirs closes it) leaves nothing for the older build to trip on.

**A rollback from 5.6.0 rebuilds the vector indexes once more**, to the previous version's filter fields. Search
keeps working meanwhile, except on `mongodb-atlas-local`, where the older build drops and recreates each index and
recall on it answers empty until it is ready. Nothing is lost; the records are untouched.

**A rollback past 5.6.9 keeps the vote-round keys the new build wrote, and does not undo a revocation.** Each network holds a `roundOutcomes` log and a concluded round holds `outcome` and `concludedAt`; an older build neither reads nor removes them, so the log simply stops being kept and the next upgrade finds it as it was. What a rollback cannot give back is a credential the first tick revoked for a failed join: restoring it needs the `config.json` **and** the `secrets.json` copied before the upgrade, because the peer's token lives in both. The rounds the job concluded are open again in a restored copy, and conclude again on the next upgrade.

**Rolling back to a build before this release loses these protections.** An older build:

- has no guard on a passed space addition, so a space deleted within a voting window is re-created, empty, by its addition;
- has no exchange hold, so a recent wipe of `files` is undone by the next file sync with a member that has not wiped yet;
- does not require `confirm` on a networked `DELETE` or the admin wipe, and on a club the relay path then acts one cycle later;
- ignores `pendingSpaceActs`: a deletion, wipe or rename registered and not completed is not finished, and the space takes writes;
- does not mask a round it owes an act on, so a newer peer may lift its hold early;
- serves a skipped or owed round as it stored it.

**Before rolling back:** no space deleted or wiped by a vote within `votingDeadlineHours` (`GET /api/networks/:id/vote-outcomes`, and the audit operations `network.round.space_act` and `network.round.addition_retired`); no act owed (`owedSpaceActs` on `GET /api/networks/:id`, as an instance administrator); and no `pendingSpaceActs` in `config.json` and no `owedSpaceActs` (`GET /api/networks`, as an instance administrator). A restore of a `config.json` copied with entries finishes those acts after the first listen: before starting from a restored `config.json`, remove `pendingSpaceActs` unless you want those deletions, wipes and renames finished.

**Let every restore and migrate end before rolling back to a 5.x build.** A 5.x build does not know the `restore` and `migrate`
kinds: an entry of either left in `pendingSpaceActs` is never finished there, and its space stays marked as owing an act for as
long as that build runs; the set's record (`spaceActSets`) is ignored. Roll back only when `GET /api/admin/data/restore` and `GET /api/admin/data/migrate` answer a `state`
other than `running` (or `null`) and the Danger Zone tab shows no act standing. Abandon a restore that cannot finish first.

**A build from before the version mark ignores `versionMarks` in `config.json` and keeps it.** Rolling back loses nothing and
needs no edit: the older build stamps versions as it always did, with no protection after a restore onto an empty database or a
wiped volume, and the key is still there when you upgrade again ([`versionMarks`](02-hosting.md#versionmarks-in-configjson)). A
`config.json` copied from before the upgrade has no marks, so the first writes after that start have nothing to continue from.

**The first boot on a new version rewrites `config.json`, and some of those rewrites drop a field an older
build reads.** So a rollback is not simply "run the previous image": that path exists, but it needs the copy of
`config.json` you took *before* upgrading.

The rewrites are one-time and idempotent, they are logged when they happen, and each one exists because a setting
moved. They are listed here so the consequence of going back is not a surprise:

| the boot migrates | dropping | so an older build |
|---|---|---|
| `mediaEmbedding.enabled` → per-class `levels` | `enabled` | defaults it back to **`true`**: an instance where media embedding was deliberately **off** starts sending uploads to the vision and speech models again |
| a space's `description` → `meta.purpose` | `description` | reads no space instructions, because the field it serves to MCP clients is gone |
| a network's schema layer or membership origin kept under a renamed space's OLD name → the space's current name (`migrateNetworkSpaceKeys`) | the entry under the old name (moved, not deleted; an entry with no space to move to is left where it is) | looks the network's layer up under the old name again and finds nothing, so the space's effective schema loses that network's layer until the network next sends it (the next meta pull on a pub/sub or tree; the next round on a voted network), and a token that joined the network can no longer be told apart as its establisher for the leave rule. **New in 5.6.0.** Nothing about the records changes |
| a provider API key in `mediaEmbedding.<vision\|stt\|nli\|rerank>.apiKey` → `secrets.json` | `apiKey` | sends no `Authorization` header to that provider, so an external vision / speech-to-text / NLI / rerank endpoint returns 401 and the feature stops. The key is NOT lost — it is in `secrets.json` (`0o600`) and can be pasted back into `config.json` for the older build. **New in 3.0**, and the reason is that `config.json` is the file operators copy, paste into issues, and mount as a ConfigMap. |
| `mediaEmbedding.ollamaUrl` / `visionModel` / `whisperUrl` / `whisperModel` → `vision.*` / `stt.*` | `ollamaUrl`, `visionModel`, `whisperUrl`, `whisperModel` | stops finding those four names and falls back to its BUILT-IN defaults — `http://ollama:11434` and `http://whisper:8000` — so it captions and transcribes against whatever answers there, with no error. The values are not lost: they are on `vision.*` / `stt.*`, which the older build also reads. **New in 3.0.** The env vars are a separate matter and 4.0 REMOVED the legacy spellings: `VISION_BASE_URL`, `STT_BASE_URL` and `STT_MODEL` are the names, and `OLLAMA_URL` / `WHISPER_URL` / `WHISPER_MODEL` now refuse the boot rather than resolving — see the rename note in the media-embedding guide for why refusing beats ignoring. **This matters for a rollback in one direction only:** the current names resolve in every 3.x build, so a manifest written for 4.0 runs on 3.x unchanged. A manifest still using the legacy names runs on 3.x and will not start on 4.0. |
| `mediaEmbedding.faceRecognition.enabled` → the image ladder | `faceRecognition.enabled` | applies its own default for face recognition rather than the choice that was recorded |
| an `rdfBaseConflicts` offer carrying `enabled` (an RDF switch a network asked and a pre-release build held back) is dropped | that offer; a base offer beside it stays | reads the space's RDF switch as this build applied it; the held-back ask is not restored |
| every token gains a `rights` matrix **in memory** | **nothing** | keeps working, and `config.json` is not touched at all — the matrix is derived on each start and never written, so there is nothing here for a rollback to undo |
| a legacy `syncSchedule` shorthand → the cron expression it always meant | **nothing** | keeps syncing at exactly the same rate. This is the one row here with no rollback cost, and it is listed so you can tell it from the others: `"every 5m"` becomes `"*/5 * * * *"`, and every 3.x build tried a real cron expression FIRST, so it runs the rewritten value identically. **New in 4.0**, where sending a shorthand is refused with a `400` naming its cron form. A shorthand outside cron's range — `"every 90m"` — is NOT rewritten: it never resolved on any build, so that network has been on manual sync all along, and it is named in the startup log rather than rounded to a schedule nobody chose. |

The first three are silent in the old build — the field is simply absent, which reads as "never configured"
rather than "removed".

**`tokens[].rights` is not a file change at all, and this paragraph used to say it was.** The upgrade derives a
per-space rights matrix for every token from its legacy `admin`/`readOnly`/`spaces` fields — **in memory, on
every start, and it is never written to `config.json`.** The legacy fields stay in the file, and the copy an
operator takes before upgrading is byte-identical afterwards as far as tokens are concerned.

**They are not what enforcement reads, and this paragraph used to say they were.** `spaces`, `admin` and
`readOnly` left the token record in 3.1; 4.0 removed the last fallback to them, so a token reaching the
instance with no rights matrix now reaches nothing at all. Nothing is lost by that here, because the matrix
is derived from those same three fields on every start — which is why this is still a row about a rollback
costing nothing rather than a row about a migration.

It is kept in this table because it is the row people ask about: a rollback needs no token work, and there is
no shape change to explain.

**Corrected 2026-09-05, and the correction is worth stating.** This section said the matrix was written down.
The code did attempt that write on every boot — and it could never succeed, because the mechanism it used does
not exist in this codebase, so the attempt failed and was logged as a warning every time. So the hazard this
paragraph described has never existed on any instance. Writing it deliberately is separate future work, and
this table gains a row on the day it happens.

### The procedure

```bash
# BEFORE upgrading — this file is the rollback, and it is 4 KB
docker compose cp ythril:/config/config.json ./config.json.pre-upgrade

# ... upgrade, and if it goes wrong:
docker compose down
docker compose cp ./config.json.pre-upgrade ythril:/config/config.json
# pin the previous tag in compose (or .env), then:
docker compose up -d
```

**Brain data in MongoDB needs no rollback of its own.** Documents only ever gain fields, and both the API and the
UI ignore ones they do not know, so an older build reads newer records — it simply does not show the newer fields.
The exception is anything created by a feature the old version lacks: a record whose `type` has no schema in the
old build is still stored and still returned, just unvalidated.

**Rolling back past 5.6.0 leaves the read-spill store behind, and it empties itself.** The `_read_spills` and
`_read_spill_pages` collections are unknown to an older build, which neither reads nor removes them; their
MongoDB TTL index keeps running, so every spill in them is gone within a day. Until then an older build's
backups include them, because it does not know to leave them out. The legacy spills the upgrade swept are not
restored, and an older build goes back to writing new spills into the space.

**Rolling back from 6.6 to 6.5 leaves the schema snapshots behind.** A 6.5 build does not know the `<space>_schema_snapshots`
collections: it leaves them unused, a space delete still drops them with the space, and its backups include them. It writes the
per-type files under `schemas/` again on the next schema save. The records keep their `schemaFingerprint`, and a 6.5 build
hashes it into the space's Merkle root where 6.6 leaves it out: on a network with `merkle: true`, a member below 6.6 (or one
rolled back to 6.5) reports divergence against the 6.6 members. Upgrade or roll back every member of such a network together.

**Rolling back to a build before conflict rows held every copy shows one copy per row, and leaves the older copies' files unnamed.**
The first start of this release folds each peer's conflict copies of one file into one row, newest first, and deletes the rows it folded
(earlier conflict ids are gone). An older build reads such a row as its newest copy alone: resolving it handles that copy, and the older
copies' files stay on disk with no row naming them until a newer build runs again, whose row still names them. The conflicts collection is
this instance's own state, so no peer is affected either way.

**A SPARQL Update is an ordinary write to the members, and its config key must go before a rollback to a build without it.** What an
Update ([SPARQL Update](04j-sparql-api.md#sparql-update)) lands replicates as the record writes and tombstones any write door makes, so a
member of any version takes it; a member below 6.6.0 has no Update door and answers its address `404`. A webhook consumer meets
`bulk.write` with `source: "sparql.update"` and a `deleted` count ([Webhooks](14-duplicates-and-webhooks.md)). A build that reads the
`sparql` block of `config.json` but does not know `sparql.maxRecordsChanged` refuses the file, naming the key: remove the key before you
start such a build. 6.5 does not read the `sparql` block at all.

**Vector indexes are rebuilt on boot**, so a rollback that changes the embedding model or its dimensions costs a
reindex, not data. Check `GET /ready` before sending traffic — see [Runtime Model Downloads](02-hosting.md#runtime-model-downloads)
if you also pinned a different model.

**Backup before upgrading:**

```bash
# Stop the stack to get a clean snapshot
docker compose stop

# Copy volumes
docker run --rm -v ythril-data:/src -v $(pwd)/backup:/dst alpine \
  sh -c "cp -a /src/. /dst/data/"
docker run --rm -v ythril-mongo-data:/src -v $(pwd)/backup:/dst alpine \
  sh -c "cp -a /src/. /dst/mongo/"

# Also back up config/ (bind mount — just copy)
# config.json, secrets.json, and schema-library.json (if present) are all required for a full restore.
cp -r config/ backup/config/

docker compose start
```

---
