# Changelog: the next release

The changes that are in no release yet. Add a line under the heading of its kind, and a row to the table when an upgrade needs
an action or changes what a caller sees. A release takes these lines over word for word: `node scripts/cut-changelog.mjs <version> <date>`
moves them into [CHANGELOG.md](../CHANGELOG.md), where the releases are.

## [Unreleased]

| Changes on upgrade | Action |
|---|---|
| A network where a member lacks a space reads `partial`, not `failed`, and sends no `sync.cycle.completed`; `sync.cycle.partial` fires when the missing or held spaces change | Accept or dismiss the space on that member; also alert on `ythril_space_exchange_declined` |
| A space's usage figures rise: searches, MCP and Review count now, and SPARQL queries move from `recall` to reads | None; do not compare them with the figures from before |
| Records tied on a `sort` field of `POST /api/filter` or MCP `filter` come in landing order, no longer by id | None; page with `skip` as before |
| An RDF import with `schema` set builds the space's schema from the file's classes and shapes and writes it only when the data passes; it needs `schema: write` | None; without `schema` an import is unchanged |
| A space import sent slower than 16 KiB/s or silent over a minute is refused `408`, then `429` with `Retry-After` for a minute | Send backups faster, without pauses |
| With `softDeleteFileMeta` off, a deleted, moved or re-keyed file leaves a feed marker for `fileChangeFeedWindowDays` (default 30) | None; the key sets the window, 0 purges at the next sweep |
| A file deleted before this release has an old position: it is listed as deleted only to a feed read with no cursor | None |
| Moving a file gives the edges this instance wrote to it a new `_id`, unless another record holds it; deleting a file, fact or chrono entry removes them | Read an edge again after a move |
| An empty, non-JSON or unreadable `config.json` stops the start, naming the file, not opening first-run setup | Repair or restore it; delete it only to set up anew |
| Irreversible: records of files whose bytes this instance lost are removed here only, with no tombstone, once their window has passed and every peer we pull from synced | Put lost bytes back before upgrading |
| `filter`'s `type` answers a type's subtypes and equivalents too, in a space that declares type relations | Send `exactType: true` where only the type itself is wanted |
| A joined club, closed or democratic member takes the network's schema per space at the join or next cycle; under `validationMode: strict` it then refuses what that schema refuses | None |
| `GET /api/sync/meta` asks `schema: read` (`knowledge: write` implies it); a peer token without it gets `403 schema_rung` | Give peer tokens `schema: read` where a member reads the schema |
| The per-type files `schemas/<space>_<kind>_<type>.json` are no longer written; housekeeping removes those this instance wrote (an upload there stays) | Read it from `GET /api/spaces/:id/meta` or MCP `space_meta` |
| Members below 6.6.0 drop `schemaFingerprint` on arrival and forward records without it | None; a record is stamped again on its next write on a newer member |
| A `merkle: true` network reports divergence while a member runs below 6.6.0 or was rolled back to 6.5: 6.5 hashes a stored `schemaFingerprint` | Upgrade or roll back every member together |
| Records written before this release carry no `schemaFingerprint`; nothing backfills it | None; a record is stamped on its next write that conforms |
| An embedder that cannot be reached no longer ends embed jobs `failed`: they wait (`pending`, `transientFailures` rising) | None; also alert on `ythril_embed_jobs_handed_back_total` |
| A file whose run finds the embedder unavailable reads `processing`, not `failed`; a failed-media-jobs alert stays quiet in an outage | None; also alert on `ythril_media_embedder_probes_total{outcome="unavailable"}` |
| An importer below 6.6.0 skips a 6.6 export's `schemaSnapshots`: records land without their schema versions | Import a 6.6 export into 6.6.0 or later |
| A member below 6.6.0 keeps a schema vote's conversion steps, takes the schema and converts nothing | After it upgrades, run `POST /api/spaces/:id/schema-convert` on the changed types |
| No 200-type limit per kind: a schema that grows at the storage hard limit is refused `507`, one over 10 MiB `413`; a single-type write over the rule limits `400` | Keep a schema within the limits |
| A space's `maxGiB` is enforced: a save that would pass it is refused `507`. It counts files, records with their vectors and unfinished uploads; until now it was only shown | Raise or remove a limit that is near what the space holds; the log names that at each start |
| A space's `usageGiB` in `GET /api/spaces` and `list_spaces` is all it holds, no longer its files alone | Read `usageFilesGiB` for the files |
| MCP `write_file` names its storage warning `storageWarningText`, no longer `warning` | Read that field |
| The instance's hard storage limits hold for every save, no longer only for facts, batches, uploads and schemas | Look at the storage figures in `GET /api/spaces` before the upgrade, and raise a limit that is near |
| Sync is held to the storage limits: while something has no room, on either side, the cycle reads `partial`, the member `held-for-room`, and `sync.cycle.completed` stays out | Raise the limit or delete something; what waited then arrives by itself |
| A stored schema over a new limit for its rules goes on working, but a save that carries all its types, as the settings page sends it, is refused. A member that gets such a schema keeps the one it has | Shorten the counts in the patterns that the refusal names, or hold fewer rules |
| The audit row of a call a guard refused names the token it refused; it was empty | None; read `tokenId` on `403` and `429` rows |
| An edit other writes outran three times answers `409 write_race_lost`, not `404`; so does an upload (it was `500`), the file unchanged | Retry it |
| `POST /api/brain/spaces/:spaceId/reindex` with a PAT and MFA on asks `X-TOTP-Code` (`403 MFA_REQUIRED`); MCP `space_reindex` and `space_reembed` refuse that PAT `403` | Send the code from scripts; MCP cannot send it |
| A peer token gets `403 peer_door` but on `/api/sync/*`, `GET`/`POST /api/files/:spaceId`, `POST /api/notify` | Use an operator token |
| `peerInstanceId` on `POST /api/tokens` needs an instance admin | Mint as one, or join |
| A contradiction resolve or a duplicate merge without `knowledge: write`, a conflict resolve without `files: write`, in the record's space, answers `404` | Grant that write where the token reviews |
| A peer's conflict copies of one file are one row under a new id; the first start merges existing rows and their old ids are gone | Re-list conflicts after the upgrade; treat `status: "partial"` as not closed |
| A space administrator's token list, mint, edit, rotate and revoke cover only the spaces it administers; other data access no longer widens them (`403`) | Grant `spaceAdmin` for each space it must manage |
| A token holding the space-admin floor without instance admin can no longer edit, rotate or revoke instance-admin, space-creating or peer tokens; it still lists them | Use an instance-admin token for those |
| A token with four admin data rungs and no space administration, minted since 5.0, stays without it after a restart; one already promoted keeps what it has | Remove `spaceAdmin` from a token that should not have it |
| A sync read needs `knowledge` or `files` read (`merkle` both) | Grant them to hand-made sync tokens |
| Compose: ollama and whisper start after one-shot `ollama-models`/`whisper-models` fetched their models; the first `up` waits for the download | List other models in `OLLAMA_PULL_MODELS`/`WHISPER_PULL_MODELS`, then `docker compose up ollama-models` |
| Compose: whisper uses the `ythril-whisper-models` volume; its first start copies the models of `ythril-whisper-cache` | None; remove `ythril-whisper-cache` after the upgrade if you like |
| Compose: the database asks for 64000 open files; a rootless Docker whose user limit is lower refuses to start it | Raise the user's limit on the host, or set `YTHRIL_MONGO_NOFILE_LIMIT` to what it allows |
| Compose: `docker compose up` builds `ythril-unstructured:0.1.0` from `unstructured-api` 0.1.16: about 10.8 GB to download, 20 to 32 GB on disk | Have the room free, or [leave it out](docs/dependencies.md#leave-a-sidecar-out) (replicas `0` still builds it). Remove the 0.1.2 image afterwards |
| An IPv6 range with a prefix below 96 in `TRUST_PROXY` or `trustProxy`, such as `::ffff:10.0.0.0/8` or `::/0`, matches no IPv4 address any more; it trusted every client | Write the range in IPv4 form (`10.0.0.0/8`) before the upgrade, or your proxy is not trusted |
| Kubernetes: the document converter runs the maker's `unstructured-api` 0.1.16, where seven critical holes stay open; Compose closes them | [Run our image or limit who reaches the converter](docs/dependencies.md#media--document-runtime-images-docker--kubernetes-sidecars) |
| Kubernetes: the speech server runs the same pinned build as in Compose, with its demo page off, and fetches no newer one by itself any more | None; to keep the page, set `ENABLE_UI` to `true` in `whisper-deploy.yaml` |
| `/mcp` refuses more than 100 messages sent as one batch with `400`; there was no limit | Send larger batches in parts |
| A request body with `Content-Encoding: zstd` is read where the server's Node.js can; it got `415` | None |
| Webhooks with empty `events` get sync, member and vote events: `network`, no `spaceId`; a create or update naming an unknown space or network id, or one twice, is refused `400` (spaces were stored) | Read `group` first; send known ids |
| No start converts links from before 5.0. While a space still holds some, the server does not start; the last line in its log names it | From 4.x, start the data on the latest 6.5 release first, until its log says every space is converted; from 5.x or 6.x none, unless the log named a space |
| A backup or an export from before 5.0 is refused; a restore that finds old links only after its start has to be abandoned | Load it on the version that wrote it, upgrade that instance to 6.5, start it once and make a new one there. Tested with new backups changed to the old form |
| A token answer no longer carries `spaces`, `admin` or `readOnly`, and `PATCH /api/tokens/:id` refuses them `400` | Read and send `rights`: `perSpace`, `floor`, `instanceAdmin`, `spaceAdmin` |
| Beside an unfinished rename of a space, 6.5.11 restored the other spaces; this version restores nothing and answers `409` `restore_rename_stands` | Restart, or repeat it. Else an admin removes its entry from `pendingSpaceOp` in `config.json`, unless the last line of a start says to leave it |
| A file delete or move answers `503` and changes nothing while the database cannot say where the space's deletions stand; the metric on the file tombstone seed fallback is gone | Repeat the call; take the metric out of dashboards and alerts |
| With an external face service, a picture with more than five channels (rare, mostly TIFF from print or measuring) is stored but not searched for faces any more | Save it with three or four channels and upload it again |
| A member that refuses the file list or the file deletions reads `failed`, not `success`, and its failure counter rises; the refusal itself is not new | Correct its token or its server; the history entry names the space |
| The dates of chrono entries are stored in one form: a day `2026-12-24`, a time in UTC `2026-12-24T09:00:00.000Z`. The first start turns the stored ones for good; a time loses its offset, and its written day can change | Take a backup before the upgrade |
| An unclear date is refused `400` in a write and in a filter on a date, and in `errors` of a bulk write: `2026-12-24T10:00` lacks its zone, `03/04/2026` has two readings | Send the time with its zone, `2026-12-24T10:00+01:00`, or the day alone, `2026-12-24` |
| An unclear date that is stored already stays as it was written, and its entry never reads `overdue` for it | Find them with `filter` and `unclearDates: true`, and correct them |
| After each start a space answers members `503 positions_building` until its stored dates were read; members read that as "wait" | None |
| While a member still runs 6.x, an entry whose date was put into the standard form can show an open version; nothing is lost | Settle it like any other, and upgrade every member |
| Chunks of an upload that leave a gap or overlap answer `409 upload_parts_do_not_fit`, not `400`, and are dropped | Send the file again from its first chunk |
| No files are exchanged with a member in a cycle in which it answers the file deletions with `429` or with a `5xx` that can pass, or not at all; it reads `failed` for that cycle, but not for `503 positions_building` | None when it passes; else look at that member's server |
| `keep-incoming` on a file conflict answers `409` `write_race_lost` when the file is written at the same moment; the copy and the conflict stay | Make the same choice again |
| `keep-both` without `rename` gives each kept copy a record under its conflict-copy name: search finds it, and it counts among the files | None; delete copies nobody needs |

### Added

- **Webhooks:** sync cycles, file conflicts, members joining, leaving or ejected, and vote rounds send webhooks; payloads carry `group`, `displayName`, `description` and `kind`; `GET /api/admin/webhooks/events` lists every event.
- **Webhooks:** a subscription can filter by `networks` (1 000 ids); Settings → Webhooks shows each event's last delivery from `GET /api/admin/webhooks/stats`; `ythril_webhook_network_emits_dropped_total` counts network events dropped.
- **Tokens:** a token's expiry can be changed after minting, in the token editor (a date or Never expires) and as `expiresAt` on `PATCH /api/tokens/:id`, without rotating its secret; a past date is refused (revoke ends a token now). A peer token keeps the expiry its network sets.
- **Tokens:** the token table shows the address a token was last used from, under the last-use date; `GET /api/tokens` and MCP `list_tokens` return it as `lastUsedIp`; other callers see only their own token's. Only the last address is kept.
- **Models:** the Decision model card has Test connection and Verify (`"target": "decision"` on both routes). Test connection sends no key until the host is acknowledged and then says the key was not checked; Verify asks the decision slot alone and sends nothing before the host is acknowledged.
- **Help:** Settings → Preferences → Help explanations decides whether the explanations behind the question-mark buttons start open. An embedding page can open them with `?help=shown` or the `ythril:help` message for readers on Default; the reader's own choice wins.
- **Operations:** `ythril_embed_jobs{lane,status}` and `ythril_embed_job_claim_age_seconds{lane}` show whether writes wait behind a reindex.
- **Operations:** every answer carries `Server-Timing` per phase, one refused before routing (a body that is not JSON, one over the size limit) too; MCP tool results carry it in `_meta` under `ythril/server-timing`.
- **Operations:** new metrics `ythril_cache_lookups_total{cache,result}` and `ythril_cache_entries{cache}` count the lookups and entries of the recall, SPARQL planning-count and RDF schema caches.
- **Operations:** `ythril_write_group_aborts_total{reason}` counts SPARQL Update write groups that landed nothing; a delete still referenced is refused whole (`referenced`).
- **Performance:** a recall repeated by the same token within ten minutes no longer calls the embedding model again; the saved query vector is private to that token, and no token can tell from its timing what another searched.
- **Schema:** every schema violation row carries a stable `code` and its `params` beside its `reason` on every door, and the web app words it in your language; a bulk warning row gains `warning`; an older unconverted item has none.
- **Schema:** `schemaFingerprint` on `GET /api/spaces/:id/meta` and MCP `space_meta`: the SHA-256 of the schema's canonical text, alike on every instance holding it; derived, stripped when the meta is sent back.
- **Schema:** a space's schema versions are kept by fingerprint, with what each was built from, and backed up; one stays while a record, the schema, a layer or a kept version needs it; then housekeeping removes it no sooner than a day after it first found it unused.
- **Schema:** `GET /api/spaces/:id/schema-versions` and MCP `space_schema_versions` list a space's schema versions with record counts, read one (`fp`), or say what changed per type between two (`fp`, `against`).
- **Schema:** `against: stamp` on `POST /api/spaces/:id/validate-schema` and MCP `schema_validate` judges each record by its own version, counting the rest in `skipped` (`unversioned`, `notHeld`, `unread`); every answer echoes `against`.
- **Schema:** a type's history on the schema versions door and tool (`kind`, `type`, `fps`), `sameAs:<fp>` on the filter, the History dialog, a clock mark on types with records on an older definition, and the Brain's chips and column.
- **Schema:** the Schema Library and the schema tab's library picker show built-in entries by a readable name in your language ("Event", not `conversation.event`), listed in `shipped` on `GET /api/schema-library`; stored names and your own entries are unchanged.
- **Schema:** `convertRecords` on `PATCH /api/spaces/:id` and MCP `schema_update` converts stored records: rename a property, map an enum, rename or split a type, checked against both schemas; a bad step refuses the save (`bad_conversion_step`).
- **Schema:** after such a save each instance stamps the copies that fit the new schema in place (nothing replicated) and rewrites in the background the ones a step changes; a rewrite tops lists by change date and replicates.
- **Schema:** `POST` and `GET /api/spaces/:id/schema-convert` and MCP `space_schema_convert` and `space_schema_conversion` start a conversion toward the current schema (`knowledge: admin` and the space's admin right) and read how it went.
- **Schema:** `GET /api/spaces/:id/schema-convert/items`, its dismissals, and MCP `list_unconverted`, `dismiss_unconverted` and `dismiss_unconverted_shown` list and dismiss the records a conversion could not convert, naming fields, never values.
- **Schema:** `reason` on the unconverted list and its bulk dismissal takes one reason or a list of them (REST `reason=a,b` or repeated; MCP a string or an array); `expect` counts over all of them.
- **Schema:** the unconverted list takes `status=all` (open and dismissed together, newest first, each row saying its `status`) and answers `counts.openBy`: the open items of the space by kind, type and reason, on REST and MCP.
- **Schema:** metrics `ythril_schema_convert_records_total` and `ythril_schema_convert_runs_in_progress`; audit events `schema.convert.start`, `schema.convert.run`, `unconverted.list`, `unconverted.dismiss` and `unconverted.dismiss_shown`.
- **Schema:** a save that renames a type, edge label or property keeps the old names in the schema (`renamedFrom`, answered as `renamed`); version comparisons list `renames`; the Convert act takes them as steps after yours (`stepsFromVersion`).
- **Schema:** `carries` marks a property multilingual or a UCUM quantity; a bad companion key is refused in any mode, tags keep canonical case, quantities merge in the usual unit, `deleteFields` takes `properties.label@de`.
- **Schema:** the schema package exports the check of a record's language and unit keys, the sentence for a unit that is none and a unit's description; the web app uses them before Save.
- **Schema:** a quantity's usual unit can change: values stored without a unit keep their old unit (step `stampUnit`), the answer counts them, a unit of another kind is refused, and a second change waits (`409 schema_convert_running`) for the first one's conversion.
- **Schema:** a quantity filter compares in the usual unit (`$unit` names it); `filter` sorts by one (`properties.<q>`), missing last, if its types share a unit; owed restamps answer `503` + `Retry-After`.
- **Schema:** RDF export and SPARQL write a literal per language and a quantity's usual-unit decimal plus `cdt:ucum`; import reads both back. Older servers refuse or keep them as text; a strict import's tag on an unmarked property is now `property-not-marked-for-languages`.
- **Schema:** with RDF on, a space has `sameAs` and `differentFrom` edges without declaring them; its own `sameAs` is refused. Switching RDF off keeps type relations and such edges as plain data, with a warning; switching on warns and points to the dry run. A space that stays off is unchanged.
- **Schema:** with RDF on, an entity, fact or chrono type can declare `subTypeOf`, `equivalentTo` and `disjointWith`; a cycle or contradiction is refused at save naming both types, and a library group applied without the group supplying its parent names that group.
- **Schema:** a refused type relation answers `422 type_relation_refused` with `causes.relations` (`kind`, `type`, `field`, `reason`, `other`) on every save door, worded in your language in the settings dialog. An inherited requirement's refusal says "Required by" the ancestor.
- **Schema:** a record of a subtype is held to its ancestors' and equivalents' properties, defaults, rules and naming pattern on every write door; a `required` row it inherits names the ancestor (`inheritedFrom`). An `endpoints` type admits its subtypes. Nothing stored is rewritten.
- **Schema:** `filter`'s `type` answers the type's subtypes and equivalents too, each space by its own schema (`exactType: true` for the type alone); `space_meta` answers `typeHierarchy`. A `deriveStatus` read through a view reads each member's due-date rule.
- **Schema:** `GET /api/spaces/:id/meta` and `space_meta` answer `rdfBaseConflict`: the RDF base a network offers that this space did not take, for callers who may read the network.
- **Schema:** an edge label can declare `inverseOf`, `symmetric`, `transitive`, `subLabelOf` and `equivalentLabel`, read by walks, recall, SPARQL; a contradiction is refused at save and dropped on sync; members below 7.0.0 drop the last two.
- **Schema:** `inverseFunctional: true` allows one edge per object, refused `inverse_functional` in strict and race-safe like `functional`, each counting only edges whose periods overlap; a symmetric functional label holds one edge per end, also when two writers race at its two ends.
- **Schema:** with RDF on, a `sameAs` across disjoint types or against a `differentFrom` (and the reverse) is refused `identity_disjoint_types` or `identity_contradiction`; past the check's bound it is stored with the warning `identity_not_checked`, unless what was read refuses it.
- **Schema:** the Schema tab edits edge readings, label hierarchy and type relations; a refused one is `422 label_declaration_refused`; `space_meta` has `schemaSummary`, `typeHierarchy` lists `disjointWith`, `actualSchema` names `inheritedFrom` and `labelReadings`.
- **Schema:** the types of a kind, or the edge labels, can inherit at most 5,000,000 things from each other: a save past it is refused `hierarchy-too-large`, a network's schema past it is kept and its hierarchy not read (`typeHierarchy.tooLarge`).
- **Schema:** a refusal of type relations or edge labels names at most 1,000 causes and counts all in `causes.total`; an arriving schema that contradicts itself is settled from its top types down; with RDF off no type relation is read; `typeHierarchy.ignored` names fields of edge labels too.
- **Graph:** a traversal or recall asking an inverse name or a symmetric label finds the one stored edge from either end, answered under the asked name with `storedAs`; `graph_traverse` over transitive labels alone walks 10 hops unless `maxDepth` is set, saying `transitiveDepth`.
- **Graph:** the tab is a 3D cloud of a space or view (`GET /api/brain/spaces/:spaceId/graph-cloud`); a pick opens its record panel, whose Relations tab lists its relations by label, each opening its record, and its relations to facts, chrono, files and records outside the graph.
- **Graph:** search by name lights and lists the matching records, most connected first, and Enter opens the first; the Types and Edges menus hide records and relations, the counts read shown of total, and Reset view and Zoom to fit join the bar.
- **Graph:** with nothing picked, a side panel lists the most connected records and the types, each with Only; "/" goes to search, up to 200 listed records are reachable by Tab, a screen reader hears what is in view, and search, filters, lists and the record panel work without WebGL2.
- **Graph:** memories, chrono entries and files join entities as dots, a pill per kind; Direction and Labels walk a pick's relations, a click on a line opens it, and a cut cloud says what it shows, with Load all (`kinds=all`, `all=1`). Reset view and Zoom to fit are icons.
- **Graph:** an edge holds for a period, `validFrom`/`validUntil`, each its own edge, start in its id (index swap on upgrade). Walks and recall read as of now, `asOf` or `validBetween` (`validity: "any"`: all), answering the instant read; `filter` if asked. 7.0.0 refuses 6.x members.
- **Edges:** an edge written under an inverse name, or a symmetric one written backwards, is stored as the one declared edge on every door, and the answer's `normalisedFrom` (`normalised` for inline edges) says what was sent; rows stored earlier are judged as the declared edge.
- **Brain:** a **Data model** tab of its own draws the space's types in 3D: glass boxes that face you, placed near the types they join, one line per pair of types with its count, and Memories, Chrono and Files as dashed boxes; the Overview no longer holds the data model.
- **Brain:** on the Data model tab, drag turns the view, right- or Shift-drag pans, the wheel flies, Ctrl+wheel and the + and - keys zoom, keys turn and tilt, Home goes back; Reset view and Zoom to fit sit at the bar's right.
- **Brain:** a click on a box or line brings it and its neighbours forward; Escape leaves it. The keyboard reaches the boxes through the list after the scene, which rings the focused box and selects it on Enter; selections are announced. Loading and failures (Retry) show; personal views lack it.
- **Brain:** the Data model scene needs WebGL2. Without it, or when the browser takes the graphics context away, the tab says so and offers Retry, the list and panels still working. The Graph tab's message for a browser without WebGL2 offers Retry too.
- **Brain:** Data model side panels fold to rails: one shows busiest, empty and undeclared types, dangling relationships, or a selection's counts, fill and newest record; the other its schema, rules and records link.
- **Brain:** below 600 px the Data model tab shows a type picker and the picked type with its neighbours drawn flat in one column; tap a box to pick; side panels fold to bars. A pick's lines show as its boxes land and improve once the view is still; in 3D they pulse until the first route is drawn.
- **Brain:** Data model switches (Types, Facts, Chrono, Files) hide a kind; search marks matching boxes (/, Ctrl+F, arrows, Enter; regex refuses slow patterns); Reset view shows all, clears it. A pick on a 120-type model routes its lines 20 to 50 % faster, in 3 to 15 s.
- **Brain:** `lang` on read tools gives multilingual text in one language (`_graph` too); writing `languages` is refused; numbers embed with unit.
- **Brain:** the start and the end of a chrono entry can each be a whole day, in the create form and in the record drawer.
- **Brain:** the chrono list and the drawer show a date with no clear meaning as it was written, with a note; a filter in the list finds these entries.
- **Brain:** a record's detail drawer lists the relations that start and end at it, ten at a time; a name opens the other record, a label the relation, and an edge's drawer opens its two ends.
- **Import/export:** an admin space export carries `schemaSnapshots`, `{ fp, text, links }` for each schema version its records use and each one those link; one too large for an importer is left out, counted `schemaSnapshotsOmitted`.
- **Import/export:** an import keeps each verified schema version, after its records, and skips one that is not, answering `schemaSnapshots: { landed, held, refused }`; its audit row counts them.
- **Records:** a record carries `schemaFingerprint`, the schema it conformed to on write or arrival; a non-conforming update, redaction, relink or edge-end type change removes it; recall hits omit it.
- **Records:** `schemaVersion` on `POST /api/filter` and MCP `filter` finds records by version: `current`, a fingerprint, `unversioned`, or `older` with `schemaChanged`; `schemaVersion.members` counts matches it cannot classify.
- **Records:** every write of a chrono entry takes a date in any clear form, such as `24.12.2026` or `24 grudnia 2026`, and stores it as `2026-12-24`; the answer holds the stored date, and a bulk write says in `normalised` what was sent.
- **Records:** `filter` and `recall` read a date compared with a chrono entry's `startsAt`, `endsAt` or `recurrence.until` in any clear form, as the day or moment it names; an unclear one is refused `400`, naming the field and what to send.
- **Records:** `unclearDates: true` on `POST /api/filter` and MCP `filter` finds the chrono entries that hold a date with no clear meaning, and each row names those dates in `unclearDates`.
- **Sync:** a record's `schemaFingerprint` travels with it on push, pull and import as its writer sent it; a value that is not a 64-character lowercase hex fingerprint is read as absent (stored without a stamp, never refused).
- **Sync:** `GET /api/sync/schema-snapshot` fetches a schema version a stamped record names from its sender (`409 not_shared` outside its network); metric `ythril_schema_snapshot_total` counts `removed`, `imported`, `import_refused`; audit `file.retired_schema_file.sweep`.
- **Sync:** a schema version every member that may hold it answered `unknown_fingerprint` for six rounds in a row is no longer asked for, said once in a warn line, until a record carrying it arrives from another member.
- **Sync:** a schema vote carries its conversion steps, signed by the proposer, and shows them on the vote list before the cast; a member applies them only when the signature and the round agree, else it takes the schema and converts nothing.
- **Sync:** a conversion a save or a vote started asks each peer it pulls from for one sync first; a copy another member already converted arrives converted and is not rewritten again.
- **Files:** the file change feed, `GET /api/files/:spaceId/changes` and the MCP tool `file_changes`: the changes to a space's files after a cursor, in order; with no cursor it lists every file. An expired cursor answers `410 cursor_expired`.
- **Files:** `filesAwaitingBytes` on REST stats and MCP `space_stats`: records whose bytes are missing here, which file counts leave out. The change feed gains reason `bytes_lost` and the audit log `file.absent_bytes.sweep`.
- **Files:** the Brain page's Files tab, a view's Overview and the Danger zone show "+N awaiting bytes" beside the file count when some records wait for their bytes.
- **Files:** metrics `ythril_files_absent_bytes_removed_total`, `ythril_files_awaiting_bytes` and `ythril_files_absent_bytes_held`.
- **Files:** a cut text window of `read_file` and of `converted` on `GET /api/brain/spaces/:spaceId/files/extract` carries `budgetBoundBy`, naming `maxChars`, `maxTokens` or `maxBytes` to raise.
- **Spaces:** `GET /api/spaces?counts=true` and MCP `list_spaces` name a space whose count failed in `countsIncomplete` beside `spaces` and give it no `counts`; MCP answers no zeros for it; the key is absent when all counts succeeded.
- **Web:** the Schema tab converts records. A pencil renames a property (the row shows the old name); Save asks whether to convert a changed type's records now or save only, and shows the steps, counts and run.
- **Web:** each type has a "Convert records" button, locked without the space's admin right, and notes records waiting on an older schema version; in a networked space Save submits the conversion with the vote.
- **Web:** Review has an "Unconverted" section: the records a conversion left, by reason, with Open the record, Dismiss, "Dismiss all N shown" and Convert again, and the open count on the Review tab.
- **Web:** a vote that comes with a conversion shows its steps in words and this instance's record counts before a member votes.
- **Web:** Settings → About has a "Third-party software" card, and Settings → Help shows the third-party notices inside the instance.
- **Web:** the Schema Library namespace field says an address ends in `/`, no `#`; a SPARQL CONSTRUCT view says, in your language, only RDF doors read it.
- **Web:** the record editor shows each language of a multilingual property on its own line (tag, text, an `rtl` mark) and a quantity with its unit and what it compares as; a bad tag or unit is marked in the server's words before you save.
- **Web:** a property's details offer "what a value carries" (just the value, several languages, a quantity with its usual UCUM unit, described as you type); the row shows the mark; a saved mark stays fixed.
- **RDF:** SPARQL queries of an RDF space, joins above all, are faster, with the same answers from the index as from the records; the speed-up is derived data, left out of backups and rebuilt after a restore or upgrade (queries read the records meanwhile).
- **RDF:** that data is rebuilt in the background without slowing writes, a failing rebuild retried hourly at most; `space_rdf_rebuild` (knowledge `admin`, audited) rebuilds one space now, `space_rdf_index` reads its state (`unbuilt` until built).
- **RDF:** config key `sparql.maxIndexRowsRead` (default 20 times `sparql.maxRecordsRead`) bounds the index statements one query reads (`413 sparql_too_much_read`).
- **RDF:** a personal view can be a SPARQL CONSTRUCT (`sparql: { query }`): the export, SPARQL and `/ld/@<name>/` read its statements over what you read (at most 50 000); other doors answer `409 view_is_construct`.
- **RDF:** the statements a SPARQL Update removes and inserts become record writes by the import's rules, or are refused with a named reason (`server-owned-removed`, `edge-ends-change`, `not-writable-here`, …).
- **RDF:** an import and a SPARQL Update store a clear date of a chrono entry in one form; of an unclear one an import keeps the text and names it, an Update is refused (`date-not-clear`). A removal finds a date in any spelling.
- **RDF:** SPARQL 1.1 Update on one space: `POST /api/brain/spaces/:spaceId/sparql/update` and MCP `sparql_update` (`knowledge: write`), by every door's write rules, whole or not at all ([SPARQL Update](docs/integration-guide/04j-sparql-api.md#sparql-update)).
- **RDF:** an Update names a refused statement (`422 sparql_update_refused`), refuses to delete an entity still named (`409 sparql_update_referenced`), and retries a lost race up to 3 times (`409 sparql_update_conflict`).
- **RDF:** in an Update a removal no record holds is a no-op, and the answer's `statements` count what was taken, a no-op or not taken (`reasons` and `notTaken` name them).
- **RDF:** config key `sparql.maxRecordsChanged` (default 1 000, at most 5 000), read live; more is `413 sparql_too_many_changes`. One Update at a time per token; one that deletes is a destructive call.
- **RDF:** audit event `brain.sparql_update` with an Update's counts and outcome, never its text, and metric `ythril_sparql_update_total{outcome}`.
- **RDF:** the `bulk.write` webhook gains `source: "sparql.update"` and an additive `deleted` count; read an unknown `source` as a bulk summary ([Webhooks](docs/integration-guide/14-duplicates-and-webhooks.md)).
- **RDF:** `meta.rdf` (`enabled`, `base`, `vocab`) gives a space's records and terms web addresses, at the schema admin rung; the base moves only by `rdf.rebase`, on a shared space by a vote counted like a deletion.
- **RDF:** a type or property may name an outside term (`iri`); two terms with one address are refused (`rdf_term_clash`); a library group can declare a namespace for its entries.
- **RDF:** `GET /api/brain/spaces/:spaceId/export/rdf` and MCP `export_rdf` export a space, or a personal view, as Turtle, TriG, N-Quads or JSON-LD, page by page ([Exports](docs/integration-guide/06f-exports.md)).
- **RDF:** an export names the values it left out and the shapes of each graph, and gives file statements only with `files: read`; a base two spaces of one instance hold is refused (`rdf_base_shared`) at the save and by the exports.
- **RDF:** `GET /api/spaces/:id/schema-rdf` and MCP `space_schema_rdf` export a space's schema as OWL and SHACL in Turtle or JSON-LD, every description included.
- **RDF:** a base a network of a voted kind offers at a higher epoch is recorded beside that network and refused by the exports (`rdf_base_conflict`); the record follows its space when it leaves the network or is renamed.
- **RDF:** the web app has RDF names (Settings), Export RDF (Schema tab) and an RDF export (space and view Overview).
- **RDF:** a rebase proposal on a networked space answers a `members_may_not_read_round` warning naming the members below 6.6.0 (or unheard), who neither vote on nor apply it; a rebase round's vote row shows its base, vocabulary and epoch.
- **RDF:** the RDF import reads Turtle, TriG, N-Quads, JSON-LD, plain or gzipped, fetches nothing (a remote `@context` is refused), refuses a malformed or oversized file with line and column.
- **RDF:** `POST /api/brain/spaces/:spaceId/import/rdf` and MCP `import_rdf` import RDF all or nothing; a strict space refuses a statement it cannot hold. `dryRun` writes nothing. `knowledge: write`; peer tokens get `403` ([Exports](docs/integration-guide/06f-exports.md#rdf-import)).
- **RDF:** an import keeps a new record's source address (`owl:sameAs`): a re-import converges; SPARQL and `GET /ld/<space>/?sourceAddress=<iri>` find it. Each space's index rebuilds once; upgrade every member, as 7.0.0 refuses 6.x peers.
- **RDF:** a `sameAs` or `differentFrom` edge round-trips as `owl:sameAs` or `owl:differentFrom`; an `owl:sameAs` to a non-record stays a source address; a repeated edge past 8 addresses is refused. Each SPARQL index rebuilds once more; meanwhile queries read the records, a large one `413`.
- **RDF:** SPARQL reads an edge label by every spelling (its inverse name, both ends of a symmetric label) and `?x a :C` with the sub-types and equivalents of `C`; a type pattern reading over 64 types is `413`. Views, exports, Linked Data and Update read what is stored.
- **RDF:** a schema file's `owl:inverseOf` pair becomes one label, `owl:AllDisjointClasses` pairwise disjoint types, other OWL terms named not taken; OWL exports import back as the same schema, records and traversals (OWL Round Trip), a sub-type's record meeting every ancestor's shape.
- **RDF:** while an import lands, its space takes no other write or sync (`409 space_being_rdf_imported`); it resumes after a restart. MCP `import_rdf_status` and `GET .../import/rdf/:importId` answer its report.
- **RDF:** an import's records are bounded by memory, not a count: a file past it is `413 rdf_bound_exceeded` (`bound: RDF_IMPORT_MAX_MEMORY`, `limit`, `need`) ([Exports](docs/integration-guide/06f-exports.md#rdf-import)).
- **RDF:** `POST /api/spaces/:id/schema-rdf` and MCP `import_schema_rdf` build type schemas from an OWL, RDFS or SHACL file, without data; only types the file adds or changes are written, and a networked space is `409 schema_rdf_networked`.
- **RDF:** a schema file that takes more reading than one file may is `413 rdf_bound_exceeded` (`bound: schemaRdfMaxReads`, `limit`), and nothing is built: split it by type ([Exports](docs/integration-guide/06f-exports.md#rdf-schema-import)).
- **RDF:** an entry of a schema import's answer (`taken`, `changes`) leaves out a value of more than 2 000 characters and names its field in `leftOut`; the file holds it whole ([Exports](docs/integration-guide/06f-exports.md#rdf-schema-import)).
- **RDF:** `import_rdf` with `schema` and `from: data` infers types, datatypes and edge labels from records, pruned by `inferMinSupport` and `inferMinConfidence`; declared terms win ([Exports](docs/integration-guide/06f-exports.md#rdf-import)).
- **RDF:** a whole export streams uncompressed, whatever `Accept-Encoding`; a slow or idle cut and a refused export slot each log one line (space and rule, no record).
- **RDF:** the user guide describes the "RDF namespaces of schema groups" card of the Schema Library page; the Ythril vocabulary is published under `docs/rdf/`, with decision record 23: a property holds one plain value; structure is an edge or a link.
- **RDF:** SPARQL 1.1 over a space or your own view: `GET`/`POST /api/brain/spaces/:spaceId/sparql` and MCP `sparql_query`, read with your rights at query time; whole or refused ([SPARQL API](docs/integration-guide/04j-sparql-api.md)).
- **RDF:** config keys `sparql.timeoutMs`, `sparql.maxRecordsRead`, `sparql.maxResults` and `sparql.maxResultBytes`, read live; two queries at once per instance, one per token (`503 sparql_busy`).
- **RDF:** audit event `brain.sparql_query`, written whatever `logReads` says, with a query's counts and outcome, never its text; the SPARQL engine `@comunica/query-sparql-rdfjs` (MIT) ships, listed in `NOTICE`, and reaches no network.
- **RDF:** addresses in a space's base under `<public url>/ld/` resolve to their statements for a token with read rights on the space; a browser gets `303` to the Brain ([Exports](docs/integration-guide/06f-exports.md#record-addresses)).
- **RDF:** under `/ld/` the base itself, the ontology, each SHACL shape and a type records use but the schema does not declare resolve too; audit event `ld.read`, a read: the space and the record's id, and the request path as sent; no field holds the absolute address.
- **RDF:** a base that starts another space's base, or is started by it, is refused at the save with `409 rdf_base_nested`, as an equal one is with `rdf_base_shared`.
- **Metrics:** `ythril_rdf_index_reads_total{source}` (index or records read) and `ythril_rdf_index_rebuilds_total{reason,outcome}`.
- **Metrics:** `ythril_sync_file_arrivals_total` has the new door `resolution`: a member's version that a person chose in a conflict.
- **MCP:** a tool may declare an `outputSchema` in `tools/list`; `export_rdf`, `space_schema_rdf` and `sparql_query` do.
- **MCP:** the conflict queue is on MCP: `list_conflicts`, `get_conflict`, `resolve_conflict`, `bulk_resolve_conflicts`, `list_link_violations`, `delete_link_violation` and `clear_link_violations`, answering as their routes do.
- **MCP:** the duplicate queue is on MCP: `list_duplicates`, `merge_duplicate`, `dismiss_duplicate` and `reopen_duplicate`, answering as their routes do; the scan stays on REST for now.
- **MCP:** the contradiction queue is on MCP: `list_contradictions`, `scan_contradictions`, `resolve_contradiction`, `dismiss_contradiction` and `reopen_contradiction`, answering as their routes do.
- **MCP:** `list_conflicts`, `list_link_violations` and the failures of `bulk_resolve_conflicts` hold to the 25 000-character answer budget: whole rows, `truncated`; a bulk answer says `failedTotal` and `failedTruncated`.
- **Server:** a path under `/ld/` that is no address answers `404` with a problem body naming the export, not the web app.
- **Testing:** `node scripts/test-failure-rates.mjs` prints each test's failures over the runs that ran it from the recorded runs, and exits 1 naming each test that failed on a commit that also passed; 2 when the records hold no result per test.
- **Testing:** `node scripts/test-failure-rates.mjs --list never-failed,together` also prints the slowest tenth of the test files with no recorded failure and the tests that only ever failed together; 2 when the per-file times cannot be read.
- **Data model:** `GET /api/spaces/:id/entity-types/:type/stats` and MCP `entity_type_stats` count one entity type's entities, each field's fill and its newest and last changed entity, naming any bound that bit in `truncated`; a knowledge read.

### Changed

- **Graph:** "View in graph" from a table opens that record picked at depth 2. Escape, the panel's close or Whole cloud clears a pick, as a click on empty space does; below 700 px the record is a bottom sheet and the controls fold behind View controls.
- **Tokens:** in Settings → Tokens a click on a token's row, or Enter or Space on it, opens the token editor, where its label, rights, rate limit and second factor are edited; the row's rename and rights pencils are gone.
- **Encryption at rest:** with `YTHRIL_MASTER_PASSPHRASE` set, saving the config and the other state files no longer stalls the server for a key derivation each time; the key is derived once per process, and files written this way open with every earlier release.
- **Storage limits:** a save there is no room for is refused before anything of it is stored, on REST and MCP alike: `507` `storage_exceeded` with `limit` (`space`, `total`, `files` or `brain`), `usedGiB` and `limitGiB`. A delete, and a save or merge that makes nothing bigger, always pass.
- **Storage limits:** saves that run at the same moment no longer pass a hard limit together, and a save right after a delete is judged by what is stored then.
- **Storage limits:** an upload in parts is refused at its first part when the whole file has no room. Parts of an upload that nobody went on with for an hour are removed when a save in the space needs their room.
- **Storage limits:** an ingest that has no room for its text is refused before a model is called, and an RDF import before its first record is written.
- **Storage limits:** a document whose passages, converted text and images have no room is kept as a file and not processed: its status is `failed`, and its job names the limit. Process it again once there is room.
- **Storage limits:** what a network member sends is held to them too. What has no room waits and is offered again every cycle: nothing is lost, deletions still arrive and no member counts as failing. The space is listed as `held` with the side that is full.
- **Storage limits:** a save that makes something bigger says when a limit is 90 % used or a soft one is passed: `storageWarning` and `storageWarningText`, on REST and MCP alike. Only new facts, chrono entries and files said it, and only for a soft limit.
- **Storage limits:** the list of spaces shows all that a space holds, and how much of it is files, records, unfinished uploads and vectors still to be computed. The app shows it beneath the storage bar, and says when new data is refused and when a part could not be measured.
- **Storage limits:** the log says at each start what every space with a limit holds, then when a limit is 90 % used, when it refuses and when there is room again. New metrics: `ythril_space_storage_used_ratio{space}` and `ythril_storage_refused_total{limit}`.
- **Data quality:** the duplicate and contradiction lists answer `403` for a named `space` the token cannot read; their summaries, a contradiction's `fields` and a metadata conflict's `current` and `losing` show only with read on knowledge or files.
- **Data quality:** a body the review routes refuse names its field first (`ids: ids must be a non-empty array`); an id over 1024 characters is `400`, was `404`, and a `rename` over the peer path length is refused.
- **Data quality:** the duplicate and contradiction lists refuse a `skip` above 10000 with `400`; a list that goes on past it ends at a page saying `capped: true`, with no `nextSkip`. Over MCP a `limit` above 500 is refused, not lowered.
- **Conflicts:** `GET /api/conflicts` answers `total`, every unresolved conflict the caller reads, and takes `limit` from 0 to 2000; the conflicts badge shows that total, also past 2 000.
- **Conflicts:** every copy one peer sent of one file is one row, with `copies`; `GET /api/conflicts/:id` and `get_conflict` name its `olderCopies`. A resolution handles them all, the action and a `rename` on the newest.
- **Conflicts:** a copy that arrives during a resolution stays open; one that cannot be handled answers `200` `status: "partial"` with `olderFailed`, and bulk lists it in `failed` with its `path`.
- **Conflicts:** a bulk resolution handles at most 2 000 copies per call (`400` above, `code: "too_many_copies"`, which the Conflicts page words in the reader's language); `POST /api/conflicts/seed` adds a copy to its file's row and answers the row's id.
- **Conflicts:** a row names the network its copy came through, `networkId` and `networkLabel`, to a token that may see that network (else `null`); `get` answers `original` and `incoming` (`exists`, `size`, `sha256`, `modifiedAt`) to a token with `files: read` in the space.
- **Conflicts:** the Conflicts page is a queue beside a pane: a Network column, a copies badge, the pane saying when each copy was detected, a line diff for two text files, size, content hash and last change for the rest, and Keep local asks before it removes several copies and says how many.
- **Spaces:** the spaces list, a space's stats and a folder listing answer faster on large spaces; the list's file usage may be up to 30 s old.
- **Import:** an upload to the space import, RDF import or schema-from-RDF door silent for a minute, or under 16 KiB/s over one, is refused `408`; its caller then gets `429` with `Retry-After` for a minute.
- **Brain:** `sort` pages and type, label and exact-tag filters on `POST /api/filter` and MCP `filter` answer fast on large spaces; records tied on the sorted field come in landing order (newest first for `desc`), not by id.
- **Brain:** a record over 10 MiB as JSON is refused `400` at the single-record doors (none checked its size before); `POST .../bulk` and `save_bulk` answer `507` `storage_exceeded` at the brain's hard storage limit, as the fact doors do.
- **Brain:** no user-facing effect: the Data model scene's hidden test hook reports a name's height from the plane the name is drawn on, which the bench reads.
- **Brain:** on the Data model tab no two boxes cover each other once you zoom in until the smallest name is 7 px high; the boxes stand further apart and the tab opens a little further out. The lines of a hovered box are drawn at full strength.
- **Licence:** releases from the next one on are under the Ythril License: passing on the source, changed versions or images is no longer licensed, and the free small-business tier is under 50 people. Releases already published keep their terms.
- **Schema:** rules have three more limits: at most 10,000 in the types of one schema, at most 10,000 parts in the patterns of one rule when their counts are written out, and at most 2,000,000 parts in those of all types saved together.
- **Schema:** type rows in the schema tab show only the name: the property, rules, pattern, library and retention pills are gone; retention and the library link stay in the type's pane.
- **Schema:** `older` is faster on a space with many stamped records, and for peer-bound tokens it and `sameAs` see only versions they may have; a pass past its deadline answers `503 schema_versions_busy`.
- **Schema:** a record whose type field holds an array is matched by no type in `schemaVersion` filters and the History dialog; it is counted as unclassified.

- **Schema:** the per-type files `schemas/<space>_<kind>_<type>.json` are no longer written; housekeeping removes those this instance wrote, locally and without a tombstone.
- **Schema:** after the upgrade, what schema-version reads need is prepared in the background; until a space has it, such a read answers `503 schema_index_building`.
- **Schema:** `schema_update` and `PATCH` say a named type is replaced whole: send the complete type as `space_meta` returned it. The MCP door has no `If-Match`; read `space_meta` after the write.
- **Schema:** the bulk dismissal (`POST /api/spaces/:id/schema-convert/items/dismiss`, MCP `dismiss_unconverted_shown`) answers `400 unconverted_bad_status` to a `status` other than `open`: it dismisses open items only.
- **Schema:** `PUT /api/spaces/:id/schema` with the schema the space has already no longer writes a backup file of it.
- **Records:** a `schemaFingerprint` sent in a write body is ignored (not named as an unknown field, never stored); `deleteFields` refuses it by name.
- **Sync:** the space hash (Merkle root) leaves out `schemaFingerprint`; copies that differ only in it count as equal (ADR 22); `GET /api/sync/meta` asks `schema: read` on the space.
- **Import/export:** an admin space import names the array keys of its body it does not read (`unknownKeys`, the first 10, `unknownKeysTotal`, one warn line), not skipping them unnamed.
- **Files:** bytes that arrive from a peer move the file row's position, never its version: a reader paging by position hears of them, and the publisher's next edit still wins. Identical bytes again write nothing.
- **Files:** a file deletion (own, folder, TTL, a peer's, a sidecar's) takes a position in the same write that flags or marks the row.
- **Files:** a record whose bytes this instance lost is removed here only, without a tombstone: checked daily per space, after 1 day (30 without a recorded hash or after a restore or import), once every peer synced; mass losses are held.
- **Files:** the media worker no longer removes a record whose source file is gone; it drops the job.
- **Embeddings:** the embed sweep and the suppression sweep read the three suppression tiers through one classification; no answer changes.
- **Recall:** on a collection of 1 000 records or more, a query word held by 1 000 or more of them no longer ranks the text search; a recall there answers in milliseconds, not seconds; a query of only such words ranks by meaning alone, and only its first 16 distinct words count.
- **Recall:** the collection, projection and parent-file steps of a recall result live in their own module; no answer changes.
- **API:** a store failure on `POST /api/<tool>` and on MCP reads `Error: ` before its sentence, as every other tool error does; the structured body's `error` and other routes' sentences are unchanged.
- **API:** in the request bodies for facts, schemas, spaces, tokens, networks, models, reviews, conflicts and invites, length limits count characters (code points): most emoji are one, where they were two. A webhook secret needs 8 characters in the same count; stored secrets stay valid.
- **Ingest:** `ingest` (REST and MCP) limits each `extraction` list (sessions 1000, entities 5000, existing entities 5000, dated events 5000, claims 20000, edges 20000); past one is a 400 naming the list and limit, writing nothing.
- **Metrics:** the sync tombstone metrics are declared in a module of their own; their names, labels and help texts are unchanged.
- **Metrics:** the help text of `ythril_embedding_queue_depth` says it counts embedding calls in flight, not a backlog of jobs; its name and value are unchanged.
- **Web:** the conflict badge in the top bar no longer asks for its count while the tab is hidden; it asks again at the next minute once it is shown.
- **Web:** the graph page reads what a tap selects and hides edge labels through its helper modules, and the Files page's processing poll lives in a module of its own; nothing on either page changes.
- **Deployment:** the app and database containers drop all capabilities, forbid new privileges, run a read-only root and a process ceiling (`YTHRIL_PIDS_LIMIT`, `YTHRIL_MONGO_PIDS_LIMIT`). A model not bundled needs `MODEL_CACHE_DIR` under `/data`.
- **Deployment:** the database's index files move to the volume `ythril-mongot-data`, rebuilt at the first start.
- **Testing:** the size check fails a tracked file past its limit unless its allow file names the file, its decomposing ticket and a review date.
- **Testing:** the tests that read metric declarations find every module that declares a metric; a test fails a scanner that reads only the registry.
- **Testing:** the local preflight runs its source gates, the builds, then the test suites, and stops at the first failing stage, naming the rest.
- **Testing:** `npm run preflight:static -- --keep-going` runs every static stage after a failed one too, and ends with a list of every failed stage and its first failure line; it never counts as a push pass.
- **Testing:** the local preflight exits only once its whole output is written; a slow reader, such as a container's log, gets the verdict too.
- **Testing:** within each of those, the preflight runs the cheapest-to-find stage first, from the recorded stage times (`test-results/stage-costs.json`), never before a stage it reads; with no snapshot it keeps the listed order.
- **Testing:** the local preflight runs several standalone batches at once, never over 8 test files together, parses test files in parallel and ends a batch that never exits at a time bound.
- **Testing:** the static preflight and the release gate refuse a changelog entry that names a source path, an internal storage name, an algorithm term or an identifier no caller can meet.
- **Testing:** the preflight diffs a release-line branch with its line, not main; `PREFLIGHT_CHANGELOG_BASE` sets it; a client gate fails a refusal sentence no caller can show, and a page that stores a failed load without wording it in the reader's language.
- **Testing:** a standalone gate refuses a public or protected member of a client component, service or directive that no template or non-spec source reads; the dead ones were removed.
- **Testing:** the schema-layers panel no longer throws NG0950 when an effects pass runs before its `spaceId` is bound, which failed the client suite at random under load.
- **Testing:** the local preflight starts the pure test files that took 15 s or more in recent CI runs first, each alone (times in `test-results/file-times.json`), and runs every pure test that reads the repository's files beside those a change reaches.
- **Testing:** every local preflight run records a `Preflight-Run` with each stage's time and outcome; `node scripts/test-times.mjs --preflight-trend` prints the stage times over runs.
- **Testing:** the CI-run recorder lists main's runs without GitHub's `status=completed` filter and keeps the completed ones itself; a run that filter still lacked is found.
- **Testing:** the local preflight runs only the test files a branch's changes reach (pure, client and, against a database of its own, at most 10 recorded minutes of database files), and every file when a change touches the dependencies, the test harness or a file it cannot place.
- **Testing:** on a processor without AVX2 the local database test runs leave out, and name, the files whose queries make the database run JavaScript, which ends it there; CI runs them all. A deleted test file no longer makes the preflight run every test.
- **Testing:** when a branch changes the server, the local preflight also runs the client tests that compare the client with the server's source text; until now only CI found a difference there.
- **Testing:** `--preflight-costs` also writes `test-results/file-times-all.json`, the per-file times of every CI test job on main (a rerun counts once), only when every job has times.
- **Testing:** CI runs the pure standalone files as three jobs (`test:standalone:pure -- --shard=<k>/3`) and database files as six.
- **Testing:** `--record-ci` records every attempt of a run and reads a run's artifact listing to its end; a record cut for size keeps every failed test's name and every file name, and says what it left out.
- **Testing:** `--record-ci` also records pull request runs of this repository's branches and Full runs, each record saying its kind (`runKind`); a fork's pull request is refused. Recorded times count only green full runs of pushes to main.
- **Testing:** a local preflight records the tests it ran, every failed test by name, as `Test-Run` records of kind `preflight` (only results that run wrote), kept and sent like its stage times; a recording problem never changes its verdict.
- **Testing:** every `node --test` the standalone runner starts is time-bounded: a test or hook pending past 15 minutes fails, and a batch that never exits is ended and named.
- **Testing:** the standalone harness no longer changes `setTimeout` after a close; it worked around the search-index check fixed below.
- **Testing:** a test that waits on the media worker and times out says what the worker logged during the wait, and whether the queue was still checking the job's space or had set it aside.
- **Testing:** the database-backed test files can run sharded from inside a container, on shard databases its host started. A run that cannot reach Docker and has no shard count stops and says so, not running every file on one database.
- **Testing:** tests that could only restate a constant's value are removed or rewritten to drive the behaviour the value controls, and a gate refuses new ones.
- **Testing:** a preflight writes, clears and reads its timing results only in the checkout it runs in, and the CI recorder leaves a stray `preflight-*` result out of a run's record, saying so, not failing it.
- **Testing:** the local preflight runs the standalone tests that read only tracked text before it builds anything, found from each test's imports; CI runs them first in its pure job, before the install, and each file still runs once.
- **Testing:** the deleter audit gate builds its call-graph edges once (91 s down to 2 s), and the entry-module load gate runs as shard files and ends a module that never settles.
- **Testing:** CI pulls the BuildKit image, the test database image and the test image's build, and every `npm ci`, through `scripts/retry-on-registry-failure.mjs`: a call the registry did not answer is run again, at most twice.
- **Testing:** the stalled-read fixture reads again, up to four times, when a busy database answers its deadline-bound read with an interrupt or only after the stall.
- **Testing:** the export round trip covers fork marks on facts, entities, edges and chrono entries and a file row's expiry and sync base, and a gate fails when a record interface leaves out a field the store keeps.
- **Testing:** two flow-check probes (`tools/flow-checks`) answer whether an operator can export their data and whether each documented error message still exists in the source, not "cannot answer".
- **Testing:** 17 more flow-check probes decide the docs, security, deployment, interface, architecture and licence lens checks from the code, not "cannot answer".
- **Testing:** a flow-check probe can run against its own booked scratch stack (`tools/flow-checks/_stack.mjs`, never the owner's instance); the readiness check is the first, and nine deep checks decide from the code.
- **Testing:** a standalone test fails a tracked .js, .mjs or .ts file with two blank lines in a row outside a template literal; `node scripts/collapse-blank-lines.mjs` removes them.
- **Testing:** `npm run test:down` leaves a test-stack container another session holds (hold files in `YTHRIL_TEST_STACK_HOLDS_DIR`), `test:up` refuses to start beside one, `test:down:all` ignores holds; `test:down:clean` drops `--rmi local`.
- **Testing:** `node testing/_init/db-shard-stack.mjs own-up <label>` starts one test database of your own and prints its name and port; `own-list` lists them and `own-down <name>` removes one; a start refuses when 8 exist.
- **Tooling:** `machine:free -Wipe` asks every refusal of the wipe (data guard, pending record, free space, registries) before it removes the test stack or prunes; the workstation guide names what the guard cannot see.
- **Docs:** fixed: the integration guide names every parameter and answer field the probes found missing, among them `skipTlsVerify`, `merkle`, `superseded`, `mediaCeilings` and `temporary`.
- **Docs:** changed: the contribution guide is replaced by a short dev guide; the README says Ythril takes no outside code and welcomes issues; Settings → Help lists the dev guide.
- **Docs:** changed: the upgrading guide names the removal of records whose file bytes are gone, its timings and holds, and putting lost bytes back before upgrading.
- **Docs:** added: the integration guide's Converting Records page and the upgrading note for members below 6.6.0; fixed: its examples of the storage-limit and incomplete space-delete errors quote the messages the server sends.
- **Docs:** fixed: the guides name the space dialog's Danger Zone tab and its Do not embed records in this space switch as the app does, and the upgrading guide gains the 5.6.2 note.
- **Docs:** fixed: the sync guide says the backfill after upgrading may take several calls, which seq the tombstone door refuses, what a refused document counts in, and which record kinds carry the suppression mark.
- **Docs:** fixed: a sidecar switched to `0`, such as `UNSTRUCTURED_REPLICAS=0`, does not run, but Compose still downloads or builds its image; [Leave a sidecar out](docs/dependencies.md#leave-a-sidecar-out) says how to save that.
- **Docs:** fixed: the guides name the address that has all four model files for face recognition; the old one lacks the face detector.
- **Docs:** changed: the changes of the next release are listed in `changelog/UNRELEASED.md`; `CHANGELOG.md` holds the releases.
- **Build:** the build stops with one line naming the package and `run npm ci` when the install differs from package-lock.json or lacks a package the build needs, instead of failing with misleading type errors.
- **Repository:** the contributor licence agreement, its signing workflow and the pull-request template are removed, and a standalone test fails if a guide, agreement or template for outside code returns.
- **Media:** `ffmpeg` uses at most the container's CPUs (16 threads) and decodes audio once; a file it cannot decode fails its attempt, not completing as one guessed segment.
- **Media:** a large picture is made smaller before the bundled recogniser searches it for faces, to at most 3840 pixels on its longer side; single weak faces can differ. An AVIF over 38 megapixels (26 above 8 bits), or another picture over the guide's limit, is not searched; its record says so.
- **Image:** the image no longer carries `onnxruntime-web`, the browser build of the ONNX runtime the server never loaded: `docker image inspect` reports 959.6 MB before and 939.1 MB after, and `/app/node_modules` falls from 658 MiB to 567 MiB. Embedding and media are unchanged.

### Removed

- **Links:** no start converts the link lists of 4.x any more. While a space still holds links in them, the server does not start; the last line in its log names the space and the way out. A space that holds none is marked as converted.
- **Tokens:** a token answer no longer carries `spaces`, `admin` and `readOnly`; `rights` says all of it, on every door. A body with one of them is refused `400` on the edit as on the create, naming the field of `rights` to use.

### Fixed

- **Tokens page:** a token that reaches no space says "No spaces". It said "All spaces".
- **Links:** `npm run links:convert` leaves a space alone while a restore, an import or another act holds it, and names it; run it again afterwards.
- **Upgrade from before 5.0:** facts that were copied from `<space>_memories` into a converted space keep their links. The start ends and names the space with the way out; it cleared the links. The links page of the integration guide has the steps for such a copy.
- **Upgrade from before 5.0:** a link in a list to a fact that is only in `<space>_memories` is kept: the start ends and names the space, and `npm run links:convert` leaves the space as it is and names it. A start removed such a link from a converted space.
- **Entities page:** deleting an entity says why when the server cannot list what hangs on it. The entity stayed, with no message.
- **Space overview:** the list of tokens that reach a space shows "all spaces" for an administrator of every space, and no longer for a token whose rights for all spaces are empty.
- **Usage figures:** searches count again. Since 5.0 a space showed 0 recalls however often it was searched, and a call through MCP or `POST /api/<tool>` never counted. Figures from before the upgrade stay as they are.
- **Usage figures:** resolving, merging, dismissing or reopening in Review counts as a write in the item's space. A SPARQL query counts as a read, no longer as a search.
- **Entity search:** the A-Z mode lists an entity for any part of its name, in any case: the name typed whole first, then names that start with the words. It found only a whole, exactly typed name.
- **Entity search:** switching between Semantic and A-Z searches again, the list opens for the next words typed after a pick, a search without a match says so, and the list never shows rows found for other words.
- **Search:** in the web client a file that matches by its name or description says so under its name, and is not counted as a passage. It was drawn as a block of raw JSON, and so was every passage without its text; that one now shows its heading or number.
- **Search:** an edge or an unresolved version that a merge or a resolved conflict changed matches its new text; edges that kept their id, and versions, still matched the old one.
- **Record drawer:** taking the last linked fact off a chrono entry is stored, and a saved edge still shows the names of its two ends.
- **Record drawer:** a record opened again while its own save is still under way shows what was saved once that save is answered, and keeps what was typed since; it kept showing the old text.
- **Record drawer:** a second save no longer removes a property that a tool, another tab or a synced instance stored while the record was open. This lost the property with no message since 6.0.0; the upgrade does not bring it back.
- **Record drawer:** a field you empty is removed: an edge's type and weight, a chrono entry's end and confidence. The save said that it worked, and the old value stayed.
- **Record drawer:** taking all tags off an entity or an edge removes them, and taking a single one off holds the save back with a message naming it. The save said that it worked, and the tags stayed.
- **Record drawer:** a number or date that is only half typed holds the save back, and so does an empty start of a chrono entry; a message names the field.
- **Record drawer:** a save of a chrono entry sends its start and end only when you changed them. Every save cut their seconds off, and made a whole day a time.
- **Record drawer:** a property marked "not declared" keeps its value when it is renamed to a property the type declares. That property's start value, such as 0 or "false", was saved in its place; the upgrade does not restore the value.
- **Record drawer:** a text typed in one record is no longer taken for typed in the next record that is opened, where it could be stored as a number.
- **Record drawer:** a value typed by hand is stored as the number, date or yes/no that the record's type declares, also when that type is chosen last. It was sent as text, which a strict space refused.
- **Record drawer:** a property's value typed before its name, or before the record gets another type, is no longer lost, and a number stored as text stays text.
- **Record drawer, Files:** a save changes only the links you added or took off. Links that somebody else or a job added or detached while the form was open stay as they are; the save put the form's older list in their place.
- **Record drawer, Files:** a save that fails after the record or file was left says so in a message naming it; it failed silently.
- **Graph:** in the JSON editor, a field, property or tag taken out of the text is removed by the save, or named when it cannot be. The save said that it worked, and the value stayed.
- **Graph:** a save in the JSON editor stores only the fields and properties you changed. It sent every property again, and so wrote older values over what somebody else had stored meanwhile.
- **Graph:** the JSON editor does not save text that is not valid JSON, and keeps it on screen; it saved the last valid text instead. After a save the relation's panel shows what was stored.
- **Graph:** a large cloud loads a third faster; its 3D layout takes a quarter less time, same positions.
- **Merging entities:** a merge no longer fails with `409 edge_identity_taken` when an edge that kept its id holds the one another edge needs. The unresolved versions of an edge that went as a duplicate go to the edge that holds the relationship; one that says the same can be kept there.
- **Edges:** an edge that names a file follows the file's move, and one this instance wrote goes with a deleted file, fact or chrono entry; both were left naming nothing, or the next file at that path. An entity with thousands of edges is deleted in less than half the time.
- **Edges:** an edge's `type` is stored trimmed of surrounding whitespace on every door; `save_edge`, inline edges and `save_bulk` kept the spaces.
- **Translations:** German says "Bezeichnung" (a space or token), "Label" (an edge), "Tags" and "Speicher", no longer "Etikett", "Schlagworte" or "Lagerung"; Polish says "tag" and "Pamięć", no longer "etykietka", "Składowanie" or "Magazyn", and its Refresh buttons say "Odśwież".
- **About:** the Components card checks the contradiction judge (NLI) by asking its endpoint for its models, cached 10 s and bounded at 3 s, not showing a configured judge as unknown, and amber, for ever; a judge with a URL but no model reads as not configured.
- **Writes:** when the database fails part-way through a large write that the server sends in parts, the failure it records says which parts had already landed, instead of reading as if nothing had; the answer a caller gets is unchanged.
- **Shutdown and webhooks:** a stop waits up to 3 s (inside its drain budget) for work begun behind an answer and logs each job left; `ythril_background_work_in_flight` counts it by kind. A delivery, peer, OIDC or model request whose DNS lookup hangs fails at its 10 s timeout and is retried.
- **Schema conversion:** a running conversion's status (REST and MCP) adds up at every read: done plus `left` is the type's record count, `left` being the records after the run's cursor. It includes a record already on the target fingerprint until the run passes it.
- **Accessibility:** every icon-only button has a name a screen reader says, a list button names its item ("Remove tag urgent"), the chip removers work from the keyboard and pass the focus on, and the entity search and tag input results are options the arrow keys and Enter take.
- **Embedding:** `?embedded=1` on a link that first lands on the sign-in page is kept through the sign-in, as the integration guide said; it was read only after the redirect had dropped it.
- **Start-up:** the web app starts when the browser blocks site storage; reading the saved language threw before the first page.
- **Data model:** type counts on the Data model and Overview no longer count fork rows. An edge to a fact, chrono entry or file that exists no longer counts as dangling; `danglingByKind` splits the count by the kind of record gone, and the panel names it.
- **Tokens:** a reload of `config.json` gives a token from before 3.1 the rights that a start gives it. Until the next start such a token reached nothing.
- **Tokens:** a peer token whose handshake expired unfinished is revoked at start and at the peer's next handshake, as 5.6.1 said.
- **Tokens:** a token that holds more than you could grant can be renamed, in the token editor and with `PATCH /api/tokens/:id`: an unchanged `rights`, `mfa` or `rateLimitPerMinute` is no edit. It answered `403`. A name of spaces only is refused `400`.
- **Recall:** finds a record you just saved at once, without `waitForEmbedding`; a failed or empty recall stops its text search, which ends at `maxTimeMS`.
- **Audit:** a request to a brain route of a space called `files`, `facts`, `entities`, `edges` or `chrono` was recorded under another route's operation.
- **Brain:** the Data model tab of a space of many types no longer freezes the page while it opens: the tab shows how far the drawing is, and the list, the panels, the switches and the search work meanwhile.
- **Brain:** right after a change of space the forms no longer offer the types and fields of the space you left, and a schema you save in the space's settings reaches the forms at once.
- **Brain:** a `$ref:` key in a bulk item's link field is refused saying a key is resolved only at an edge's `from` or `to`: save the record first and pass its id, or connect by an edge. The guides now agree.
- **Brain:** a loaded tab opens at once, with no 200 ms spinner.
- **Brain:** the chrono list and the Graph tab show a whole day as that day, without a clock time. West of Greenwich it was shown as the day before.
- **RDF:** `PUT /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName` and `PUT /api/spaces/:id/schema` refuse a type that would give two terms of the space one RDF address (`422 rdf_term_clash`), as `PATCH /api/spaces/:id` and `schema_update` do.
- **RDF:** the RDF import lands typed entities and chrono entries without `rdfs:label`, named by their address's local name; a refused record names its cause (`missing-required-field`, `end-refused`, `stored-link-dangling`, `address-gives-no-name`).
- **RDF:** a peer can no longer push a space's base epoch to the maximum: an epoch above half of it is refused as an offer, as a shared space's first enable (no base adopted) and as a `space_rebase` round's epoch.
- **RDF:** an RDF import no longer logs a query index rebuild each minute; the index rebuilds once it ends.
- **RDF:** a schema built from an RDF file that has no room answers `507` `storage_exceeded` with the figures, on REST and MCP; it answered `422` `schema_rdf_refused` before.
- **RDF:** when the database stops answering, a save, merge or file move waits only a limited time (`YTHRIL_HOLD_DEADLINE_MS`) for the space's index, and a wipe or deletion of the space goes on; queries read the records until the index has caught up. A space of very large records gets its index too.
- **Schema library:** a group named like a built-in object member (for example `constructor` or `__proto__`) behaves as any other, and a group's namespace goes with its last entry, not staying hidden and holding its prefix.
- **Schema library:** the list of a foreign catalog whose address was entered with `/public/` at its end loads; it was asked for at a wrong address.
- **Web:** the Brain Overview's pencil on a type opens the space's settings on that type for a token with the schema right; it was never drawn, and neither was the Usage panel's "Reset usage", which shows to the same tokens now.
- **Web:** a property is "Eigenschaft" in German and "właściwość" in Polish in the schema tab, not "Eigentum" and "nieruchomość"; Polish words written without accents are corrected.
- **Web:** the Data model, the Graph tab and their help call a fact a fact, as its tab does; they still said "memory", its name before version 5, in English, German and Polish.
- **Web:** the network page names the sync history in German and Polish as a history, not as a command to sync.
- **Web:** a document-processing setting an environment variable pins is shown locked on the Media processing page, and a save no longer sends it; one pinned setting used to fail every save silently.
- **Web:** a screen reader reads the token hint on the login page, and the password hint and mismatch message on the setup page, with their fields.
- **Records:** `entityName`, `fromName` and `toName` on `POST /api/filter` and MCP `filter` narrow the caller's `filter`, not replace its `_id`, `$or`, `from` or `to`; the web fact list by ids and a name answers their intersection.
- **Records:** an edge written inline with a record, or nested in a bulk item, takes `suppressEmbeddings` (a non-boolean is now a `400`); any other key on it is warned about or, in a `refuse` space, refused; a retired name is refused by name; REST and MCP alike.
- **Records:** the answer to an update, and its webhook, is the record as stored. An entity's and an edge's left out what the update set in fields such as `superseded`; a chrono entry's kept a field removed with `deleteFields`.
- **Records:** an update that writes a text under one spelling of a language tag and removes another (`label@DE` to `label@de`) keeps the text; it removed both.
- **Records:** an edge update that changes its label no longer deletes a write that landed after the edge was read: it answers `412`, as a moved version does elsewhere. Before, the newer write was lost with a `200`.
- **Records:** keeping one side of a version no longer writes over a record that a sync replaces meanwhile: the answer is `409`, list again.
- **Records:** a chrono entry whose due date nobody can read is never `overdue`, and no longer makes a `filter` for `overdue`, `upcoming` or `active` with `deriveStatus` fail for all entries. A date with two readings was taken for one of them.
- **Records:** `filter` with `deriveStatus` shows an entry's status the same whatever its `projection` leaves out, and finds the `overdue` entries of a type set to `overdue` in a space whose `whenDuePasses` is `nothing`; their rows said `overdue`, the filter missed them.
- **Spaces:** what a space holds (`actualSchema` of its meta, the data model in the app) is listed up to 5,000 types and 5,000 relationships, those with the most records, beside every declared type. `notListed` numbers the rest. A name over 200 characters reads `(name over 200 characters)`.
- **Spaces:** a search-index readiness check stops within a second when its database connection closes, not asking the closed connection for up to a minute.
- **Spaces:** MCP `space_stats` answers `embedQueue` (`pending`, `processing`, `failed`: records not searchable yet) as REST stats does; the doors that count a space's records read one function and answer one number.
- **Spaces:** `update_space` refused for a face width the space's stored descriptors rule out answers 409 and `Error: <sentence>` on MCP and `POST /api/update_space`, as `PATCH /api/spaces/:id` does.
- **Spaces:** a refused rename leaves the space whole; of a create and a rename to one id, the second gets `409`.
- **Spaces:** a new space, and a rename to an id, is refused with `409` when the database still holds collections of that id with links from before 5.0, and nothing is changed. The space took them over, and the links were lost.
- **Spaces:** a reorder that names an id twice is refused `400` `space_id_repeated`; it listed the space twice before.
- **Spaces:** the spaces list no longer answers 200 over a failed store once its usage cache is stale; it walks the files alone.
- **Spaces:** with storage limits set, `GET /api/spaces` (each overview load) no longer reads every file twice; the storage total and the per-space figures come from one reading, kept 30 s.
- **Spaces:** a space id listed twice in `config.json` no longer makes every MCP tool call fail: one entry is used (the first, but a space before a pre-6.0 proxy), the other is kept in `config.json.duplicate-spaces-<hash>`, and the audit log gets `space.reload_duplicate_dropped`.
- **Spaces:** a rename that failed part-way says what is left under the new name; repeating it finishes it and keeps unfinished uploads. Until it is over, a wipe of the space answers `409` and a restore `409` `restore_rename_stands`. One whose new id was given away is held at once.
- **Spaces:** until a rename is over, background jobs leave the space alone; they dropped embed jobs and review findings of records that had moved. Abandoning a restore no longer names a space renamed meanwhile as half restored (`halfRestored`).
- **Spaces:** an interrupted rename whose new id was given to another space no longer lists that id twice. It ends if nothing had moved; else neither syncs, and both refuse a rename, delete, wipe or purge (`409`) until an admin settles them, and the audit log gets `space.rename_held`.
- **Spaces:** renaming a space no longer logs a warning about damaged records that it had just moved itself.
- **Networks:** a space that one member does not carry, or has not accepted yet, no longer fails that member's whole sync: its other spaces sync, its failure count stays at 0, and the cycle is `partial`. The sync history, the sync answers, `network_peers` and the network page name the space and why.
- **Networks:** files of a space that a subscriber left in one network arrive again through another network that carries it, once that subscriber runs this version.
- **Networks:** a join under a space id that cannot be used answers `409` and says what is wrong with the id. It answered `500` and named the server log.
- **Networks:** accepting a pending space under an id that cannot be used answers `409` and says what is wrong with it, on REST and MCP, and the space goes on waiting. It answered `500`.
- **Networks:** a network that is created with a sync schedule runs on it at once. Before, the schedule began with the next start of the server, or when it was set again.
- **Data quality:** the link-violation list pages across spaces without dropping or repeating a row, and a contradiction dismissed in a space where its id is resolved reaches the space where it is open.
- **Housekeeping:** a space set aside after a slow answer is checked again after its pause, even while it builds its positions; before, nothing did until a restart.
- **Housekeeping:** a space whose position clock is not read in time is passed over for that round, not set aside for minutes; its log line says so.
- **Housekeeping:** the hourly removal of unfinished uploads no longer waits for ever on a folder that does not answer, as on a hung network mount: it says which space, and goes on with the next.
- **Media:** a file whose run met an unavailable embedder waits without spending an attempt, and no file starts until a probe finds it back; counted by `ythril_media_jobs_handed_back_total` and `ythril_media_embedder_probes_total`.
- **Media:** a file whose analysis becomes due at the moment the queue is looking is picked up at once. Before, a replaced or retried file and an embedding job could wait up to 30 seconds for the queue's next full look.
- **Media:** an image's caption written as a file's description is findable by meaning without a reindex.
- **Media:** a file replaced by one stored as plain text loses the passages, captions and faces made of the old content; search found the new file by them. The same bytes sent again keep theirs, also without their type, or after documents were switched off for the space.
- **Media:** a replaced file whose upload ended before its analysis was queued is analysed when it is sent again. Before, its record went on saying `complete`, which was said of the old content, and the new content was never analysed.
- **Embeddings:** an embed job whose call could not reach its HTTP endpoint keeps its attempts and waits with back-off, and the worker pauses until the embedder answers; `ythril_embed_jobs_handed_back_total` counts each hand-back.
- **Embeddings:** an embed job's fate is decided by the failure's class and its HTTP status, not by words in an embedder's error body; statuses 408, 429, 502 to 504, 520 to 524, 529 and 530 wait.
- **Embeddings:** a reindex whose embed fails keeps a record's stored vector while its job is tried again and the text is unchanged, and drops it on the last try, a 413 or a changed text.
- **Embeddings:** a reindex under a wrong key or model name no longer empties a space's search by meaning: a vector made under the embedding settings in force (model, width, prefix scheme) is kept through its job's last try. Vectors stored before this release are dropped there, as before.
- **Startup:** first setup is refused with `409` over a database whose space `general` holds links from before 5.0, and with `503` when the database does not answer; nothing is written. It answered `201` and left the instance without that space.
- **Startup:** a `config.json` that is there but empty, null, not JSON or unreadable stops the start, naming the file, not opening first-run setup; the status door reports the boot's answer.
- **Startup:** an unreadable `secrets.json`, `schema-library.json` or `schema-catalogs.json` stops the start by name, not loading empty; the at-rest migration refuses an unreadable state file.
- **Config:** a hand edit to `config.json` that meets a server write or a reload is merged and reloaded, no longer lost; a value both changed keeps the server's, with a warning. A half-saved file is kept as `config.json.unmerged-<time>`.
- **Config:** a space added to `config.json` while the server runs takes no writes and answers no walk along its links (`409`, `space_being_checked`) until a reload found no links from before 5.0 in it; a hand edit that another write of the server took in is reloaded too.
- **Backups:** backups, offsite copy, restore and `backup.json` no longer read an unreadable path as absent: the offsite copy no longer skips users' files and a restore no longer rejects a backup as holding no file.
- **Files:** the Files listing (`GET /api/files/:spaceId`) adds `metadataIncomplete` (`store-unavailable`, `store-fault` or `unknown`) when a space's file records could not be read, and the Files tab says so, not listing the files bare.
- **Files:** the restore check no longer reports a file record as having no bytes when its list of unreadable paths was cut at its limit; such a record is left out of the report.
- **Files:** a folder delete or move over an unreadable subtree answers `500 file_system_fault` and changes nothing.
- **Files:** a resumed import whose spool cannot be read is retried, not failed and deleted; the at-rest file pass names an unreadable folder and goes on.
- **Files:** a delete, move or space wipe that waits for a media job's write waits half a second longer than that write may take; before, it could fail with a store timeout while the write was finishing.
- **Files:** a move that is called again while it runs waits for the first call, and a move that a failure stopped is finished by the next call, also when one call writes a slash at the start or the end of a path and the other does not.
- **Files:** what is typed into a file's details stays while files are being processed; the page's refresh replaced it every few seconds. A description generated meanwhile is kept unless you edited it.
- **Files:** a folder that is slow to list no longer puts its rows under the name of the folder or space opened since; renaming or deleting such a row could reach another file of the same name.
- **Files:** arrow keys, Escape and a second press on the File meta tab no longer drop what is typed into a file's details, and arrow keys no longer open another folder's file while a folder loads.
- **Files:** another file, the preview, Extract and the close button ask first when a file's details hold unsaved text; the text was dropped with no question.
- **Files:** the message of a failed rename, move, delete or Retry begins with the name of the file or folder, a folder is called a folder, and a failed Retry no longer shows in the details of another file.
- **Files:** the folder tree says that it loads, a folder opened while the tree is read again no longer loads for ever, and a late answer no longer puts one space's folders into another's tree.
- **Files:** Extract no longer shows the passages or images of the file that was open before when their answer comes late.
- **Files:** details of a file renamed while it is open are saved under its new name, and the rename's Save button is no longer covered while a file is open.
- **Files:** an upload over 10 MB in the web client shows as done only when the server has stored the file. Where it could not, the file is sent once more, and then the row says that it was not stored and offers Retry.
- **Files:** deleting a file `a` no longer removes the links of passages of a file named `a#b.txt`.
- **Files:** when the database stores a file's generated description or excerpt but its answer is lost, search finds the file by that text all the same; a file record moved off an old spelling of its path keeps its links then.
- **Files:** a document that is processed again keeps its passages, converted text and images until the new ones are stored. A run while the reading service was away left it without them, and one while the embedder was away without their vectors.
- **Files:** no part of an upload is stored while another request puts the file together: it waits up to 60 seconds, eight at the most, and is then answered `409` `write_race_lost`, to be sent again. Two senders of one path and length still share their parts.
- **Files:** a version chosen with `keep-incoming` is recorded as it takes the place of the file: size, hash and sender are its own, and its content is analysed.
- **Files:** a bulk resolution of conflicts answers a refused write with the status and the code of the single one.
- **Files:** two first uploads of one path at the same moment are both saved. Before, one of them answered `500`.
- **Dialogs:** a double click no longer answers the dialog that its first click opened; the second click closed it unseen, or pressed the button under the pointer.
- **Database:** a transaction the write bound ends after it retried a write conflict always keeps it as the timeout's cause.
- **Database:** a transaction the database ends at the write bound's deadline, or a moment before Ythril's clock reads it (a write or a single-document read), answers the bound's timeout, not the database's raw time-limit error.
- **Database:** the bundled database no longer stops with "Too many open files" on a host whose Docker gives containers a limit of 1024; `docker-compose.yml` sets the limit to 64000 (`YTHRIL_MONGO_NOFILE_LIMIT`). A database run from your own Compose file needs `ulimits.nofile` too.
- **Workstation:** `npm run local-connector:dev` builds the schema package it imports first and starts the local connector from a fresh clone, as the guide says.
- **Sync:** a member that joins a club, closed or democratic network holds each joined space with the network's types and validation mode as its layer; one without them, or with only a vote's changed fields, takes them from its admitter next cycle.
- **Sync:** an unreadable file or folder is named in the sync manifest (`unreadable`), not looking absent to peers, the hash cache and the restore check; a push over it answers `409 path_unreadable`, and the sender offers it again an hour later.
- **Sync:** a sync run queued behind a running one for a network that is deleted before it starts ends with one info line.
- **Sync:** a peer's upload over a file that changed here lands beside it as a conflict copy, not over it.
- **Sync:** a file deletion is no longer placed by the server's own clock when the database cannot be read, which could keep a peer from ever getting it; the delete or move is refused `503` before anything is removed.
- **Sync:** a slow database no longer holds a file delete, or a space wipe behind it, without limit after a start.
- **Sync:** a file deletion stored by a release before 6.0.0 is no longer removed before every peer was sent it, which a slow database at the start could cause; the peer kept the file.
- **Sync:** a file deletion made while the server's clock is behind a time it had shown before stays until every member was sent it.
- **Sync:** members are told of every file that a folder delete or a move takes away, also when the act runs for longer than ten minutes. Before, a file could come back from a member.
- **Sync:** an instance that passes deletions on refuses the bytes of a deleted file also when the database failed during the deletion; another peer could bring the file back.
- **Sync:** on an instance that passes deletions on, a new file uploaded at a deleted path stays when a peer sends that deletion again; before, it could be erased.
- **Sync:** a file that was deleted on a release before 6.0.0 and created again no longer disappears at peers that receive the old deletion late. With `softDeleteFileMeta` on, or when an older file was moved to that path, it still can; saving the file with a change brings it back.
- **Sync:** a file that a member puts back at a path is here with its content, whether another member's deletion of that path arrives before it or after it. Before, its record could stand without the content until the file was changed.
- **Sync:** a new file that is uploaded or moved to a path another member had deleted also stays at the members that take their files from this instance. Before, the old deletion could remove it there.
- **Sync:** while its deletion is kept, an entry that is deleted before its file has arrived stays deleted. Before, the file could still arrive and stand there without a record.
- **Sync:** when a member lacks a space and announces one this network does not know, its marks for the space are forgotten. A space made anew there receives the older records too.
- **Sync:** a space a member declined stays named in the cycle's history when this instance's own database fails during the cycle.
- **Sync:** an answer that nobody can read stops only the space it was for. The member's other spaces are still exchanged.
- **Sync:** a member that refuses the file list or the file deletions is shown as failed, no longer as synced.
- **Sync:** a file deletion is offered to a member again until the member's own answer confirms it.
- **Sync:** an uploaded file counts as delivered only when the member's answer says so, and as refused only when that answer carries an `error`. A newer file here could be replaced by the member's older one; the log line `FILE_REPLACED` names the path and the member.
- **Sync:** when a space holds more than 100,000 file deletions, a member is sent all of them over several cycles.
- **Sync:** after a restore, a rename of a space or a reload of `config.json`, a member is sent every new record and file deletion. Before, some were passed over.
- **Sync:** a member's version of a file is stored once. Before, every sync and every upload of a version kept as a conflict copy added one more copy, and a file that arrived by a member's upload and by this server's download at once was kept as a conflict with itself.
- **Sync:** a member is offered a file again when it lost it, holds another version of it by now, or, on this release, refused it over chunks of an earlier try that were cut to another size. Before, its earlier answer held until the file changed here or the server restarted.
- **Sync:** the files of a space wait while a passing failure stops the exchange of its file deletions with a member. Before, a deleted file could reach a member that had the deletion already, and stay there.
- **Sync:** a deleted file that this server cannot remove no longer keeps the member's other deletions from being applied. Only that file stays out of the exchange until it can be removed.
- **Sync:** while its deletion is kept, a file deleted here no longer comes back in an earlier version from a member that did not carry the deletion out, nor from one that was not sent it yet: a deletion stored by a release before 6.0.0 goes out with the first exchange after a start or a restore.
- **Sync:** when a member stored a file but its answer was lost, the next edit of that file reaches it. Before, the edit counted as a conflict, and a member that is only sent files kept the older version.
- **Sync:** a conflict copy of a file with a very long name is stored under a shortened one.
- **Sync:** while its deletion is kept, a deleted file that had no record stays deleted although a member still offers the same content. A file with that content that a member makes later arrives.
- **Import/export:** importing an older backup no longer brings back a file whose deletion here took longer than ten minutes. It still does for such a deletion made before the upgrade.
- **Import/export:** a client still sending an upload the server refused early reads the refusal, not a cut after five seconds.
- **Schema:** a passed round keeps a later edge-label declaration; a local RDF switch is not logged as the networks', and `rdf_switched_off` is answered only when RDF stops; a conversion write conflict is retried, not listed `functional_taken`; a resumed conversion counts every record.
- **Install:** the stack starts on a 2-core host: `OLLAMA_CPUS`, `WHISPER_CPUS` and `UNSTRUCTURED_CPUS` default to 2.0, not 8.0 and 4.0, which Docker refused; raise one in `.env` to your core count at most.
- **SPARQL:** a `sparql_update` (and `POST .../sparql/update`) that states a relation into a record that exists answered `500`. It is now planned and judged: one Update can swap `sameAs` and `differentFrom` between two records, and a contradiction is refused `identity_contradiction`.
- **Testing:** a re-run of failed CI jobs downloads the test image `prepare` built first, not failing with `Artifact not found`; standalone test units whose only failures are time-outs run once more, alone, all such reruns of a stage within 15 minutes.
- **Testing:** the web client's speed tests give the same answer on a slow and on a fast machine: each limit is held in the milliseconds of GitHub's machines, scaled by a fixed piece of work timed beside it. No limit changed.

### Security

- **Compose:** ollama and whisper run as a non-root user on a read-only root, read their models read-only, and sit on the internal `ythril-models` network with no internet; `docker compose up` builds the whisper image `ythril-whisper:0.1.0`. unstructured states its non-root user.
- **Compose:** a model missing from the bundled ollama or whisper names `OLLAMA_PULL_MODELS`/`WHISPER_PULL_MODELS` and the `docker compose up` that fetches it, in the error and the pipeline status.
- **Document conversion:** the conversion image closes the critical security holes of its old version. Compose builds it with raised packages; Kubernetes runs the maker's 0.1.16, where seven stay open: `docs/dependencies.md` names them and says how to run ours.
- **Document rendering:** `doc-render` and `doc-office` 0.2.1 carry Pillow and python-multipart without known critical holes; `docker compose up` builds the new tag.
- **Images:** the app, `doc-render`, `doc-office` and `doc-nlp` stand on newer base images without the critical holes of the old ones; `docker compose up` builds `ythril-doc-nlp:0.1.1`.
- **Trusted proxies:** a `TRUST_PROXY` range written as an IPv4 address in IPv6 form no longer trusts every client (proxy-addr 2.0.8, GHSA-jqcg-44mw-7w3h).
- **Face recognition:** pictures, uploaded or from a peer, are read by sharp 0.35.6, without known holes (GHSA-f88m-g3jw-g9cj, GHSA-rgj7-g3m4-5g8c, GHSA-wq5f-xc86-pv6w). It concerns servers with an image level of `recognition` or `auto`.
- **Requests:** two faults are closed: one let a request without a login stop the server (body-parser 2.4.0, GHSA-27r3-jxmh-p828), one left memory behind on it (compression 1.8.2, GHSA-vc2v-76pw-4v95).
- **Requests:** bodies are checked by zod 4.6.7, without its known hole (GHSA-mrhx-c7xc-m3w5). `@ythril-network/schema` needs zod 4.6.6 or later.
- **Packages:** those for MCP, outgoing requests, rate limits and Markdown are raised to versions without their known holes rated high.
- **Checks:** a weekly job searches every pinned image, the packages each sidecar's `requirements.txt` names, and the npm packages of server and client for critical security holes that have a fix. Those rated high are a warning.
- **Checks:** the container check reads `00` and `0:0` as root and a compose `user:` over a Dockerfile `USER`; the image pin check resolves every Dockerfile base image.
- **Sync:** a peer token reaches only the sync doors; every other route and MCP answer `403 peer_door`. The file door also needs a network carrying the space and, to upload, push rights here.
- **Sync:** each sync read asks the area of its rows, `knowledge` or `files` (`merkle` both): `403 <area>_rung`.
- **Tokens:** only an instance admin binds (`peerInstanceId`), rotates or edits a peer token; the audit row names the peer.
- **Tokens:** a space administrator manages only its own spaces' tokens; data access on other spaces no longer widens that. One that could also read every space could rotate an instance-admin token and get its secret.
- **Tokens:** only an instance admin manages a token that holds instance admin or may create spaces, is bound to a peer, or has no rights matrix; a space administrator cannot grant space administration beyond its own spaces.
- **Tokens:** deleting a space removes it from every token's rights and space administration, and the first start after upgrade removes earlier ones; a token that names a space which does not exist is refused (`400`) on create and edit. A token left with no space reaches none.
- **Tokens:** `DELETE` and `PATCH /api/tokens/:id` and `DELETE /api/mfa` answer `409` when no unexpired admin token would be left that is no library, peer or connector token and, while no second factor is set up, has no `mfa: "required"`.
- **Tokens:** a library access token is given no admin or space access, a `spaceAdmin` grant included: create and `PATCH /api/tokens/:id` refuse it `400`.
- **Tokens:** a token given full access to a space's data, and no space administration, stays that way across restarts; the 5.0 upgrade step that turned such tokens into space administrators now runs once.
- **Embedding:** reindex asks what reembed asks: MFA on REST, `knowledge: admin` on MCP (was instance admin), where a PAT asked for MFA is refused.
- **Security:** a not-found answer (a record id, an entry id, a file path, a backup or library name) quotes what the caller sent cut at 256 characters with the count cut, on REST and MCP.
- **Data quality:** resolving a contradiction needs `knowledge: write`, and resolving a file conflict, one or in bulk, `files: write`, in the record's space; a dismiss or reopen that undoes a resolve's edge and mark needs `knowledge: write` too. Without it: `404`.
- **Views:** saving a view whose SPARQL does not parse answers in time linear in its text. A few hundred bytes of repeated `PREFIX` could hold the server for minutes before.
- **Requests to other servers:** the size limit for an answer (`YTHRIL_MAX_UPSTREAM_RESPONSE_BYTES`) holds while the answer arrives. An answer that breaks off is an error, never an empty one or a member too old to sync with. A foreign schema catalog that sends no list answers `502`, not empty.
- **Networks:** joining a remote network, on REST and MCP, is refused (`403`) before anything is sent when the token may join no network at all. A token with no right on networks can no longer repeat the join of a network this instance already carries.

### Internal
