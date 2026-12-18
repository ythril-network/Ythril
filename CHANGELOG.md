# Changelog

All notable changes to Ythril are documented here. This file covers the **current major series**;
earlier majors are archived under [`changelog/`](changelog/) and linked at the bottom.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

| Changes on upgrade | Action |
|---|---|
| Records tied on a `sort` field of `POST /api/filter` or MCP `filter` come in landing order, no longer by id | None; page with `skip` as before |
| A pub/sub subscriber's schema edit answers `200` and stays in its own definitions, not `202 vote_pending`; `targetNetwork` on it is `400` | Change the schema on the publisher; upgrade it (an older one passes a subscriber's round) |
| An RDF import with `schema` set builds the space's schema from the file's classes and shapes and writes it only when the data passes; it needs `schema: write` | None; without `schema` an import is unchanged |
| A space import sent slower than 16 KiB/s or silent over a minute is refused `408`, then `429` with `Retry-After` for a minute | Send backups faster, without pauses |
| With `softDeleteFileMeta` off, a deleted, moved or re-keyed file leaves a feed marker for `fileChangeFeedWindowDays` (default 30) | None; the key sets the window, 0 purges at the next sweep |
| A file deleted before this release has an old position: it is listed as deleted only to a feed read with no cursor | None |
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
| Webhooks with empty `events` get sync, member and vote events: `network`, no `spaceId`; a create or update naming an unknown space or network id, or one twice, is refused `400` (spaces were stored) | Read `group` first; send known ids |

### Added

- **Webhooks:** sync cycles, file conflicts, members joining, leaving or ejected, and vote rounds send webhooks; payloads carry `group`, `displayName`, `description` and `kind`; `GET /api/admin/webhooks/events` lists every event.
- **Webhooks:** a subscription can filter by `networks` (1 000 ids); Settings → Webhooks shows each event's last delivery from `GET /api/admin/webhooks/stats`; `ythril_webhook_network_emits_dropped_total` counts network events dropped.
- **Tokens:** a token's expiry can be changed after minting, in the token editor (a date or Never expires) and as `expiresAt` on `PATCH /api/tokens/:id`, without rotating its secret; a past date is refused (revoke ends a token now). A peer token keeps the expiry its network sets.
- **Tokens:** the token table shows the address a token was last used from, under the last-use date; `GET /api/tokens` and MCP `list_tokens` return it as `lastUsedIp`; other callers see only their own token's. Only the last address is kept.
- **Models:** the Decision model card has Test connection and Verify (`"target": "decision"` on both routes). Test connection sends no key until the host is acknowledged and then says the key was not checked; Verify asks the decision slot alone and sends nothing before the host is acknowledged.
- **Help:** Settings → Preferences → Help explanations decides whether the explanations behind the question-mark buttons start open. An embedding page can open them with `?help=shown` or the `ythril:help` message for readers on Default; the reader's own choice wins.
- **Operations:** `ythril_embed_jobs{lane,status}` and `ythril_embed_job_claim_age_seconds{lane}` show whether writes wait behind a reindex.
- **Operations:** every answer carries `Server-Timing` per phase, one refused before routing (a body that is not JSON, one over the size limit) too; MCP tool results carry it in `_meta` under `ythril/server-timing`.
- **Operations:** metrics `ythril_cache_lookups_total{cache,result}` and `ythril_cache_entries{cache}` count lookups and entries of the recall, planning and schema caches; `ythril_write_group_aborts_total{reason}` counts Update write groups that landed nothing (`referenced`: delete still named).
- **Operations:** config key `sparql.starPath` is reserved (default `off`); `ythril_sparql_star_ahead_waits_total{outcome}` and `ythril_sparql_star_ahead_wait_seconds` stay at 0 while it is.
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
- **Brain:** Data model switches (Types, Memories, Chrono, Files) hide a kind; search marks matching boxes (/, Ctrl+F, arrows, Enter; regex refuses slow patterns); Reset view shows all, clears it. A pick on a 120-type model routes its lines 20 to 50 % faster, in 3 to 15 s.
- **Brain:** `lang` on read tools gives multilingual text in one language (`_graph` too); writing `languages` is refused; numbers embed with unit.
- **Brain:** a record's detail drawer lists the relations that start and end at it, ten at a time; a name opens the other record, a label the relation, and an edge's drawer opens its two ends.
- **Import/export:** an admin space export carries `schemaSnapshots`, `{ fp, text, links }` for each schema version its records use and each one those link; one too large for an importer is left out, counted `schemaSnapshotsOmitted`.
- **Import/export:** an import keeps each verified schema version, after its records, and skips one that is not, answering `schemaSnapshots: { landed, held, refused }`; its audit row counts them.
- **Records:** a record carries `schemaFingerprint`, the schema it conformed to on write or arrival; a non-conforming update, redaction, relink or edge-end type change removes it; recall hits omit it.
- **Records:** `schemaVersion` on `POST /api/filter` and MCP `filter` finds records by version: `current`, a fingerprint, `unversioned`, or `older` with `schemaChanged`; `schemaVersion.members` counts matches it cannot classify.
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
- **RDF:** `import_rdf` with `schema` and `from: data` infers types, datatypes and edge labels from records, pruned by `inferMinSupport` and `inferMinConfidence`; declared terms win ([Exports](docs/integration-guide/06f-exports.md#rdf-import)).
- **RDF:** a whole export streams uncompressed, whatever `Accept-Encoding`; a slow or idle cut and a refused export slot each log one line (space and rule, no record).
- **RDF:** the user guide describes the "RDF namespaces of schema groups" card of the Schema Library page; the Ythril vocabulary is published under `docs/rdf/`, with decision record 23: a property holds one plain value; structure is an edge or a link.
- **RDF:** SPARQL 1.1 over a space or your own view: `GET`/`POST /api/brain/spaces/:spaceId/sparql` and MCP `sparql_query`, read with your rights at query time; whole or refused ([SPARQL API](docs/integration-guide/04j-sparql-api.md)).
- **RDF:** config keys `sparql.timeoutMs`, `sparql.maxRecordsRead`, `sparql.maxResults` and `sparql.maxResultBytes`, read live; two queries at once per instance, one per token (`503 sparql_busy`, before any other refusal, a `400` too).
- **RDF:** audit event `brain.sparql_query`, written whatever `logReads` says, with a query's counts and outcome, never its text; the SPARQL engine `@comunica/query-sparql-rdfjs` (MIT) ships, listed in `NOTICE`, and reaches no network.
- **RDF:** addresses in a space's base under `<public url>/ld/` resolve to their statements for a token with read rights on the space; a browser gets `303` to the Brain ([Exports](docs/integration-guide/06f-exports.md#record-addresses)).
- **RDF:** under `/ld/` the base itself, the ontology, each SHACL shape and a type records use but the schema does not declare resolve too; audit event `ld.read`, a read: the space and the record's id, and the request path as sent; no field holds the absolute address.
- **RDF:** a base that starts another space's base, or is started by it, is refused at the save with `409 rdf_base_nested`, as an equal one is with `rdf_base_shared`.
- **Metrics:** `ythril_rdf_index_reads_total{source}` (index or records read) and `ythril_rdf_index_rebuilds_total{reason,outcome}`.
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

- **RDF:** a SPARQL or Linked Data answer holds every write acknowledged before the query began, and a write request (one save, one bulk write, one import page) is in it whole or not at all, never in part; `ythril_rdf_index_catch_up_waits_total{outcome}` counts the queries that waited to catch up (`index`: the index then answered, `records`: the records did). The database must be a replica set with an oplog window ([Hosting](docs/integration-guide/02-hosting.md)).
- **Metrics:** `ythril_rdf_index_markers_total{outcome="abandoned"}` counts writes of a space that never ended and were given up on, each of which held back that space's index until then (and the log says so once), and `ythril_rdf_index_stream_restarts_total` counts the times the process opened its change feed again.
- **Graph:** "View in graph" from a table opens that record picked at depth 2. Escape, the panel's close or Whole cloud clears a pick, as a click on empty space does; below 700 px the record is a bottom sheet and the controls fold behind View controls.
- **Runtime:** the server runs on Node 26, not 22: the image is `node:26-slim`, CI builds and tests on 26, and `@ythril-network/schema` needs Node 26 or later. A read costs less event-loop time under concurrent writes.
- **Tokens:** in Settings → Tokens a click on a token's row, or Enter or Space on it, opens the token editor, where its label, rights, rate limit and second factor are edited; the row's rename and rights pencils are gone.
- **Encryption at rest:** with `YTHRIL_MASTER_PASSPHRASE` set, saving the config and the other state files no longer stalls the server for a key derivation each time; the key is derived once per process, and files written this way open with every earlier release.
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
- **Schema:** type rows in the schema tab show only the name: the property, rules, pattern, library and retention pills are gone; retention and the library link stay in the type's pane.
- **Schema:** `older` is faster on a space with many stamped records, and for peer-bound tokens it and `sameAs` see only versions they may have; a pass past its deadline answers `503 schema_versions_busy`.
- **Schema:** a record whose type field holds an array is matched by no type in `schemaVersion` filters and the History dialog; it is counted as unclassified.

- **Schema:** the per-type files `schemas/<space>_<kind>_<type>.json` are no longer written; housekeeping removes those this instance wrote, locally and without a tombstone.
- **Schema:** after the upgrade, what schema-version reads need is prepared in the background; until a space has it, such a read answers `503 schema_index_building`.
- **Schema:** `schema_update` and `PATCH` say a named type is replaced whole: send the complete type as `space_meta` returned it. The MCP door has no `If-Match`; read `space_meta` after the write.
- **Schema:** the bulk dismissal (`POST /api/spaces/:id/schema-convert/items/dismiss`, MCP `dismiss_unconverted_shown`) answers `400 unconverted_bad_status` to a `status` other than `open`: it dismisses open items only.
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
- **Build:** the build stops with one line naming the package and `run npm ci` when the install differs from package-lock.json or lacks a package the build needs, instead of failing with misleading type errors.
- **Repository:** the contributor licence agreement, its signing workflow and the pull-request template are removed, and a standalone test fails if a guide, agreement or template for outside code returns.
- **Media:** `ffmpeg` uses at most the container's CPUs (16 threads) and decodes audio once; a file it cannot decode fails its attempt, not completing as one guessed segment.
- **Image:** the image no longer carries `onnxruntime-web`, the browser build of the ONNX runtime the server never loaded: `docker image inspect` reports 959.6 MB before and 939.1 MB after, and `/app/node_modules` falls from 658 MiB to 567 MiB. Embedding and media are unchanged.

### Fixed

- **Graph:** a large cloud loads a third faster; its 3D layout takes a quarter less time, same positions.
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
- **Tokens:** a peer token whose handshake expired unfinished is revoked at start and at the peer's next handshake, as 5.6.1 said.
- **Recall:** finds a record you just saved at once, without `waitForEmbedding`; a failed or empty recall stops its text search, which ends at `maxTimeMS`.
- **Audit:** a request to a brain route of a space called `files`, `facts`, `entities`, `edges` or `chrono` was recorded under another route's operation.
- **Brain:** a `$ref:` key in a bulk item's link field is refused saying a key is resolved only at an edge's `from` or `to`: save the record first and pass its id, or connect by an edge. The guides now agree.
- **Brain:** a loaded tab opens at once, with no 200 ms spinner.
- **RDF:** `PUT /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName` and `PUT /api/spaces/:id/schema` refuse a type that would give two terms of the space one RDF address (`422 rdf_term_clash`), as `PATCH /api/spaces/:id` and `schema_update` do.
- **RDF:** the RDF import lands typed entities and chrono entries without `rdfs:label`, named by their address's local name; a refused record names its cause (`missing-required-field`, `end-refused`, `stored-link-dangling`, `address-gives-no-name`).
- **RDF:** a peer can no longer push a space's base epoch to the maximum: an epoch above half of it is refused as an offer, as a shared space's first enable (no base adopted) and as a `space_rebase` round's epoch.
- **RDF:** an RDF import no longer logs a query index rebuild each minute; the index rebuilds once it ends.
- **Schema library:** a group named like a built-in object member (for example `constructor` or `__proto__`) behaves as any other, and a group's namespace goes with its last entry, not staying hidden and holding its prefix.
- **Web:** the Brain Overview's pencil on a type opens the space's settings on that type for a token with the schema right; it was never drawn, and neither was the Usage panel's "Reset usage", which shows to the same tokens now.
- **Web:** a property is "Eigenschaft" in German and "właściwość" in Polish in the schema tab, not "Eigentum" and "nieruchomość"; Polish words written without accents are corrected.
- **Web:** a document-processing setting an environment variable pins is shown locked on the Media processing page, and a save no longer sends it; one pinned setting used to fail every save silently.
- **Web:** a screen reader reads the token hint on the login page, and the password hint and mismatch message on the setup page, with their fields.
- **Records:** `entityName`, `fromName` and `toName` on `POST /api/filter` and MCP `filter` narrow the caller's `filter`, not replace its `_id`, `$or`, `from` or `to`; the web fact list by ids and a name answers their intersection.
- **Records:** an edge written inline with a record, or nested in a bulk item, takes `suppressEmbeddings` (a non-boolean is now a `400`); any other key on it is warned about or, in a `refuse` space, refused; a retired name is refused by name; REST and MCP alike.
- **Records:** an edge update that changes its label no longer deletes a write that landed after the edge was read: it answers `412`, as a moved version does elsewhere. Before, the newer write was lost with a `200`.
- **Spaces:** a search-index readiness check stops within a second when its database connection closes, not asking the closed connection for up to a minute.
- **Spaces:** MCP `space_stats` answers `embedQueue` (`pending`, `processing`, `failed`: records not searchable yet) as REST stats does; the doors that count a space's records read one function and answer one number.
- **Spaces:** `update_space` refused for a face width the space's stored descriptors rule out answers 409 and `Error: <sentence>` on MCP and `POST /api/update_space`, as `PATCH /api/spaces/:id` does.
- **Spaces:** a refused rename leaves the space whole; of a create and a rename to one id, the second gets `409`.
- **Spaces:** the spaces list no longer answers 200 over a failed store once its usage cache is stale; it walks the files alone.
- **Spaces:** with storage limits set, `GET /api/spaces` (each overview load) no longer reads every file twice; the storage total and the per-space figures come from one reading, kept 30 s.
- **Data quality:** the link-violation list pages across spaces without dropping or repeating a row, and a contradiction dismissed in a space where its id is resolved reaches the space where it is open.
- **Housekeeping:** a space set aside after a slow answer is checked again after its pause, even while it builds its positions; before, nothing did until a restart.
- **Media:** a file whose run met an unavailable embedder waits without spending an attempt, and no file starts until a probe finds it back; counted by `ythril_media_jobs_handed_back_total` and `ythril_media_embedder_probes_total`.
- **Media:** a file whose analysis becomes due at the moment the queue is looking is picked up at once. Before, a replaced or retried file and an embedding job could wait up to 30 seconds for the queue's next full look.
- **Media:** an image's caption written as a file's description is findable by meaning without a reindex.
- **Embeddings:** an embed job whose call could not reach its HTTP endpoint keeps its attempts and waits with back-off, and the worker pauses until the embedder answers; `ythril_embed_jobs_handed_back_total` counts each hand-back.
- **Embeddings:** an embed job's fate is decided by the failure's class and its HTTP status, not by words in an embedder's error body; statuses 408, 429, 502 to 504, 520 to 524, 529 and 530 wait.
- **Embeddings:** a reindex whose embed fails keeps a record's stored vector while its job is tried again and the text is unchanged, and drops it on the last try, a 413 or a changed text.
- **Embeddings:** a reindex under a wrong key or model name no longer empties a space's search by meaning: a vector made under the embedding settings in force (model, width, prefix scheme) is kept through its job's last try. Vectors stored before this release are dropped there, as before.
- **Startup:** a `config.json` that is there but empty, null, not JSON or unreadable stops the start, naming the file, not opening first-run setup; the status door reports the boot's answer.
- **Startup:** an unreadable `secrets.json`, `schema-library.json` or `schema-catalogs.json` stops the start by name, not loading empty; the at-rest migration refuses an unreadable state file.
- **Config:** a hand edit to `config.json` that meets a server write is merged into it and reloaded, no longer lost; a value both changed keeps the server's, with a warning. A half-saved file is kept as `config.json.unmerged-<time>`.
- **Backups:** backups, offsite copy, restore and `backup.json` no longer read an unreadable path as absent: the offsite copy no longer skips users' files and a restore no longer rejects a backup as holding no file.
- **Files:** the Files listing (`GET /api/files/:spaceId`) adds `metadataIncomplete` (`store-unavailable`, `store-fault` or `unknown`) when a space's file records could not be read, and the Files tab says so, not listing the files bare.
- **Files:** the restore check no longer reports a file record as having no bytes when its list of unreadable paths was cut at its limit; such a record is left out of the report.
- **Files:** a folder delete or move over an unreadable subtree answers `500 file_system_fault` and changes nothing.
- **Files:** a resumed import whose spool cannot be read is retried, not failed and deleted; the at-rest file pass names an unreadable folder and goes on.
- **Files:** a delete, move or space wipe that waits for a media job's write waits half a second longer than that write may take; before, it could fail with a store timeout while the write was finishing.
- **Database:** a transaction the write bound ends after it retried a write conflict always keeps it as the timeout's cause.
- **Database:** a transaction the database ends at the write bound's deadline, or a moment before Ythril's clock reads it (a write or a single-document read), answers the bound's timeout, not the database's raw time-limit error.
- **Workstation:** `npm run local-connector:dev` builds the schema package it imports first and starts the local connector from a fresh clone, as the guide says.
- **Sync:** a member that joins a club, closed or democratic network holds each joined space with the network's types and validation mode as its layer; one without them, or with only a vote's changed fields, takes them from its admitter next cycle.
- **Sync:** an unreadable file or folder is named in the sync manifest (`unreadable`), not looking absent to peers, the hash cache and the restore check; a push over it answers `409 path_unreadable`, and the sender offers it again an hour later.
- **Sync:** a sync run queued behind a running one for a network that is deleted before it starts ends with one info line. A peer's upload over a file that changed here lands beside it as a conflict copy, not over it.
- **Import/export:** a client still sending an upload the server refused early reads the refusal, not a cut after five seconds.
- **Schema:** a passed round keeps a later edge-label declaration; a local RDF switch is not logged as the networks', and `rdf_switched_off` is answered only when RDF stops; a conversion write conflict is retried, not listed `functional_taken`; a resumed conversion counts every record.
- **Install:** the stack starts on a 2-core host: `OLLAMA_CPUS`, `WHISPER_CPUS` and `UNSTRUCTURED_CPUS` default to 2.0, not 8.0 and 4.0, which Docker refused; raise one in `.env` to your core count at most.
- **SPARQL:** a `sparql_update` (and `POST .../sparql/update`) that states a relation into a record that exists answered `500`. It is now planned and judged: one Update can swap `sameAs` and `differentFrom` between two records, and a contradiction is refused `identity_contradiction`.
- **Testing:** a re-run of failed CI jobs downloads the test image `prepare` built first, not failing with `Artifact not found`; standalone test units whose only failures are time-outs run once more, alone, all such reruns of a stage within 15 minutes.

### Security

- **Compose:** ollama and whisper run as a non-root user on a read-only root, read their models read-only, and sit on the internal `ythril-models` network with no internet; `docker compose up` builds the whisper image `ythril-whisper:0.1.0`. unstructured states its non-root user.
- **Compose:** a model missing from the bundled ollama or whisper names `OLLAMA_PULL_MODELS`/`WHISPER_PULL_MODELS` and the `docker compose up` that fetches it, in the error and the pipeline status.
- **Checks:** the container check reads `00` and `0:0` as root and a compose `user:` over a Dockerfile `USER`; the image pin check resolves every Dockerfile base image.
- **Sync:** a peer token reaches only the sync doors; every other route and MCP answer `403 peer_door`. The file door also needs a network carrying the space and, to upload, push rights here.
- **Sync:** each sync read asks the area of its rows, `knowledge` or `files` (`merkle` both): `403 <area>_rung`.
- **Tokens:** only an instance admin binds (`peerInstanceId`), rotates or edits a peer token; the audit row names the peer.
- **Tokens:** a space administrator manages only its own spaces' tokens; data access on other spaces no longer widens that. One that could also read every space could rotate an instance-admin token and get its secret.
- **Tokens:** only an instance admin manages a token that holds instance admin or may create spaces, is bound to a peer, or has no rights matrix; a space administrator cannot grant space administration beyond its own spaces.
- **Tokens:** deleting a space removes it from every token's rights and space administration, and the first start after upgrade removes earlier ones; a token that names a space which does not exist is refused (`400`) on create and edit. A token left with no space reaches none.
- **Tokens:** a token given full access to a space's data, and no space administration, stays that way across restarts; the 5.0 upgrade step that turned such tokens into space administrators now runs once.
- **Embedding:** reindex asks what reembed asks: MFA on REST, `knowledge: admin` on MCP (was instance admin), where a PAT asked for MFA is refused.
- **Networks:** on a pub/sub network only the publisher's cast decides a round: a subscriber's yes or veto counts nothing, and the publisher adopts and passes only rounds it opened. Every 6.5.x let one subscriber change the network's schema for every member.
- **Networks:** a pub/sub subscriber's schema edit lands in its own definitions, opens no round and never reaches the publisher; the publisher's schema outranks it.
- **Networks:** a join or removal round on a club or pub/sub network, and a space addition on a pub/sub one, is never adopted and never passes. A club round passes on its proposer's yes: any member's yes passes that member's own round.
- **Networks:** a pub/sub publisher takes no cast on a round it did not open (`409 round_not_opened_here`); a round a subscriber opened on an older release ends at its deadline.
- **Networks:** rounds that passed before this release stand. On a publisher, a `passed` outcome on `vote-outcomes` with `yes: 1`, `eligible` above 1 and another member as `subjectLabel` is one; an edit on the publisher puts its schema back.
- **Security:** a not-found answer (a record id, an entry id, a file path, a backup or library name) quotes what the caller sent cut at 256 characters with the count cut, on REST and MCP.
- **Data quality:** resolving a contradiction needs `knowledge: write`, and resolving a file conflict, one or in bulk, `files: write`, in the record's space; a dismiss or reopen that undoes a resolve's edge and mark needs `knowledge: write` too. Without it: `404`.
- **Views:** saving a view whose SPARQL does not parse answers in time linear in its text. A few hundred bytes of repeated `PREFIX` could hold the server for minutes before.

## [6.5.6] — 2026-11-20

**A security patch: a `HEAD` request is now checked and audited as the `GET` of its route, and the audit log records a request however its path is spelled.**

| Changes on upgrade | Action |
|---|---|
| A request that no rights rule decides is refused `403` with `code: "route_unclassified"`; no route of this release meets it | None; report one if you see it |
| A `HEAD` of a stored file, an event stream, a space's completeness or an export answers its headers only, and is recorded in the audit log | None |

### Changed

- **Docs:** changed: the tokens API and audit log API pages.

### Security

- **Rights:** since 2.6.0 a `HEAD` skipped a space's area rung on path-scoped reads: a token reaching the space read an area's statuses and headers (file size, name, type), unaudited. `HEAD` is now checked and audited as `GET`; a request no rights row decides is refused `403 route_unclassified`.
- **Audit:** a request is now audited whatever the casing of its path or a trailing slash (a write under `/API` left no entry); a `HEAD` of an export reads nothing and counts no documents as sent.

## [6.5.5] — 2026-11-08

**A patch release: in a bulk write, an edge now follows what its records finally did when one of them lost a race with another request, and an edge with two new ends is stored only when both were written.**

| Changes on upgrade | Action |
|---|---|
| A bulk edge whose record or other end in the same call was not written is no longer stored; its row and the `bulk.write` webhook's counts say so | Resend the failed record with its edges |

### Changed

- **Docs:** changed: the brain API, bulk write and write semantics pages, and the `save_bulk` tool description.

### Fixed

- **Brain:** a bulk edge follows its records' final outcome: stored when a record lands on its re-try after a lost race, not stored when the record or either `$ref` end fails.
- **Brain:** a bulk item whose record another request deleted mid-call is written as a new record; `refs` and its edges name the new id.

## [6.5.4] — 2026-11-07

**A patch release: rewriting a file keeps the properties you did not send, a peer's token can no longer store a file as this instance's own, and a failing storage answers as a fault instead of as an empty folder.**

| Changes on upgrade | Action |
|---|---|
| A file rewrite (`write_file`, `POST /api/write_file`, the upload) merges its `properties` over the stored ones; `properties: {}` keeps the bag | Remove a key with `update_file_meta` `deleteFields` |
| A peer-bound token's upload that carries `description`, `tags`, `properties` or `ttlDays` is now `400` (it was ignored) | Send a peer's bytes alone; metadata arrives by metadata sync |
| Listing or reading a file whose storage fails now answers `500` `file_system_fault` (it answered an empty listing, `404` or `File not found`) | Treat that `500` as a server fault to report |

### Changed

- **Files:** a rewrite of a file merges the `properties` it sends over the stored ones, as `update_file_meta` does; `description` and `tags` still replace.
- **Files:** a peer-bound token's upload that carries file metadata is refused `400` before anything is stored; it was ignored.
- **Files:** `list_dir`, `read_file` and the REST listing and download answer `500` `file_system_fault` when the storage fails, not an empty listing or "not found".
- **Docs:** changed: the files guide, write semantics, MCP, personal views, tokens, sync and the sync protocol, auth and limits, setup, audit log, upgrading and user guide pages, and the contribution guide.

### Security

- **Tokens:** a peer-bound token can no longer store a file as this instance's own upload through `write_file` (`403`, and the tool is not listed for it).

## [6.5.3] — 2026-11-07

**A security patch: the bundled database stops writing its root password to a log file on its volume; delete the file an earlier 6.4 or 6.5 left there.**

| Changes on upgrade | Action |
|---|---|
| The bundled database no longer writes `runner.log`; one left on `ythril-mongo-logs` by 6.4 to 6.5 holds the database password | Delete it: `docker exec ythril-mongo rm -f /var/log/mongodb/runner.log` |

### Changed

- **Docs:** changed: the hosting guide (where a refused mongot heap setting is logged; its log command works under any compose project name) and the dependencies guide (volume names start with the project name).

### Security

- **Database:** the bundled database no longer writes its root password in clear text to `runner.log` on its log volume.

## [6.5.2] — 2026-11-07

**A patch release: a dialog you have typed into asks before Escape, the X or Cancel throws your draft away, and the release gate checks that a release is dated the day it is tagged.**

### Changed

- **Docs:** changed: the UI primitives guide (a dialog's own dismiss is guarded too) and the contribution guide's release steps (how a release is dated).
- **Releases:** the release gate refuses a tag whose CHANGELOG section is not dated the day the tag is cut (Europe/Berlin calendar), and warns before the tag when the date is not today.

### Fixed

- **Client:** pressing Escape, clicking the X or Cancel on a dialog you had typed into no longer throws the draft away silently; it asks first, and keeping the draft leaves the dialog open.

## [6.5.1] — 2026-11-07

**A patch release: Ythril stops using the MongoDB driver's client-side timeout, whose timeouts could hand one call another's answer, and moves to driver 7.8.0, with every database call still ended at its bound.**

| Changes on upgrade | Action |
|---|---|
| A `timeoutMS` in `MONGO_URI` has no effect; the server says so once at start | Remove it; `YTHRIL_WRITE_TIMEOUT_MS` is the bound |
| A `mongodb+srv` connection string's hosts are checked against its domain | None, unless your SRV record points outside it |

### Security

- **Database:** no database call uses the MongoDB driver's client-side timeout any more, whose timeouts could leave one call's answer for another (CVE-2026-119179); calls are ended by the server's deadline and Ythril's own backstop.
- **Database:** the MongoDB driver is 7.8.0, which also checks that the hosts a `mongodb+srv` record names belong to its domain.

### Changed

- **Docs:** changed: the hosting guide (`MONGO_URI`, `YTHRIL_WRITE_TIMEOUT_MS`), the storage page of the user guide, and the contribution guide's npm publishing steps.

## [6.5.0] — 2026-11-07

**A minor release: security fixes for space rights, AI connector approval and database answers reaching the wrong call, bounded model and sidecar answers, recall and scans that say when an index missed or is not ready, passages split to the embedder's size, and clearer Brain and Settings pages.**

| Changes on upgrade | Action |
|---|---|
| The `doc-render` and `doc-office` images are `0.2.0`; an existing `0.1.0` image is not rebuilt by `docker compose up` alone | Run `docker compose up --build` (or `pull`) once |
| The `route` label of `ythril_http_*` metrics is the full route pattern (`/api/tokens/:id`), not the router's own part (`/:id`); an unmatched path is `unmatched`; a request refused before any route carries its mount path | Update dashboards and alerts keyed on the old labels |
| A network with no spaces left is seen, left, updated and deleted by the instance admin only; a non-admin token gets `404` | None; ask the instance admin |
| A sync that times out (`504`) or fails (`500`, `503`) answers the members it had finished, `refused` and `membersTotal` | Read them; `ok: false` and the status are unchanged |
| A page over `RENDER_MAX_PIXELS` (40 megapixels) renders at a lower DPI (`dpiUsed`), and below 72 DPI is skipped; a render answer past `RENDER_MAX_RESPONSE_BYTES` (128 MiB) ends with `truncated: true` | For larger pages at full DPI, raise both with `DOC_RENDER_MEM_LIMIT` |
| Calls that were refused (`401`, `403`, `429`) or named a space this instance does not have are no longer counted as space activity | None |
| A document passage stored earlier that is over `embedding.maxInputBytes` (6000 bytes) is not embedded as a cut text; its embed job ends `failed` at once | Run `retry_embed_file` on each file `list_embed_jobs` names; it converts the file again |
| AI connectors approved earlier by a peer-bound token keep working | Find them in the `mcp.oauth.consent` audit rows (resolve the approving token with `GET /api/tokens`), treat one whose approving token is gone as suspect, and revoke them |

### Added

- **Tokens:** a connector's record says which token approved it (`approvedByTokenId`), and the token list marks peer-bound tokens and the approver of each connector.
- **Rendering:** `RENDER_MAX_PIXELS` and `RENDER_MAX_RESPONSE_BYTES` for both render sidecars, shown in their health answer.
- **Embedding:** `embedding.maxInputBytes` (default 6000, 512 to 65536) sets the most bytes one embedder request may carry; document passages are split to it.
- **Metrics:** `ythril_embed_jobs_failed_total`, `ythril_embed_input_cut_total`, `ythril_conversion_chunks_unembedded_total` and `ythril_recall_undecided_total` (filtered recalls that could not tell whether the index missed a match).
- **Metrics:** `ythril_scan_holds_total` counts the types a background scan held over a vector index that was not ready, by scanner.
- **Schema:** the schema package is published to npm as `@ythril-network/schema` from 6.5.0, by the release workflow through npm trusted publishing with provenance (no npm token is stored); the first version is published by hand once, and the steps are in the contribution guide.
- **Schema:** `spaceMetaFromTypeScript` in `@ythril-network/schema/from-typescript` reads a space's schemas back from TypeScript with the app's own `typescript` (an optional peer); what it cannot read is refused by name, what the source cannot carry is in `notRead`.

### Changed

- **Networks:** a network whose spaces were all removed is the instance admin's alone, as one with spaces is; a join that would carry no space is refused for a non-admin.
- **Sync:** a waited sync that times out or fails says which members it had finished; the all-networks MCP sync records every network's answer instead of stopping at the first failure.
- **Embedding:** an embedder's HTTP 413 ends the embed job at once (a 400 keeps its attempts); an input over the ceiling reaches an HTTP embedder as its beginning; a whole-document vector is made from the beginning of the text.
- **MCP:** `retry_embed_file` converts a file that completed again, to split its passages.
- **MCP:** each budgeted tool's `maxChars` says how its first item is treated (returned whole above the ceiling, or split at it for `read_file`) and names its continuation field.
- **Media:** the Validate step shows as working, or warns with the vision steps when no vision model is set; a dimmed step says it will not run.
- **Media:** a replaced file's old caption, faces and passages stop matching when its new analysis starts, or at once when the new bytes are not analysed.
- **Files:** a file written with other bytes drops, in the same write, the description, excerpt and search text its old bytes made; a description a person wrote stays.
- **Settings:** a refused sync is a translated message; the tokens page shows its summary after the list; the server log colours a line by its own level only.
- **Spaces:** turning embedding suppression on asks before Save, and says Save removes the stored text vectors and Backfill restores them.
- **Tooling:** the changelog check covers `sidecars/` and `scripts/`; `npm run test:up` first clears a test stack left by a run without a project name.
- **CI:** a pull request whose exact tree already passed a Full run reads that run's results instead of running every suite again; the `ci:full` label forces the whole graph.
- **Schema:** the package is named `@ythril-network/schema`: a packed tarball is `ythril-network-schema-<version>.tgz`, and the header of the TypeScript it writes and the refusal of its from-typescript entry carry the new name.
- **Releases:** the release gate refuses a tag that differs from the version of the manifests, and a prerelease tag is no longer marked Latest on GitHub.
- **Docs:** changed integration guides: hosting, upgrading, auth and limits, recall, brain operations, choosing a search, files, conversion pipeline, media embedding and face recognition.
- **Docs:** changed integration guides: spaces, schema, tokens, networks, sync, MFA and conflicts, setup, audit log, duplicates and webhooks, and MCP.
- **Docs:** changed user guide pages: getting started, Brain, files and schemas, settings, media and embedding, storage, and connecting an AI assistant; and the workstation mode guide.
- **Docs:** changed: the contribution, testing and UI primitives guides, the dependencies note, the decisions index with records 10, 19 and 20, and the `@ythril-network/schema` README.

### Fixed

- **Rate limits:** three busy tokens behind one address no longer trip the per-address flood backstop; it counts only requests no token's own limit meters, and its `429` says so.
- **Recall:** a filtered recall the vector index answered with nothing said nothing over an absent, dropped or lagging index; it now says `index_not_ready` or `filter_window` when an older record satisfies the filter, and stays a plain empty answer when none does.
- **Contradictions and duplicates:** a contradiction scan passed over records searched on an unready index and showed a clean queue; it now keeps its place until the index serves. A hold 20 hours old is warned, scan answers name held types (`indexHeld`), and a deleted space loses its scan cursors.
- **Embedding:** a table, fence or long line larger than an HTTP embedder accepts was sent whole and refused, leaving its passage with no vector; it is split at row or line breaks.
- **Media:** a file written again with other bytes while its job ran was analysed under the old run's claim, and its old caption and faces stayed; its job is now a whole new run, a few seconds after the last write, and the old run writes nothing more.
- **Media:** a retry kept what a deferral had carried over, such as the stored caption; a retry is a clean run, and never takes a job a worker has just claimed.
- **Media:** a file whose new analysis could not be queued read `pending`; it reads `failed` with the cause.
- **Faces:** a face the gallery could not answer for (index unavailable, deferrals spent) lost the label it had; it keeps it, matched by box overlap and only from the same bytes. A face the gallery answered no one for stores no label.
- **Metrics:** `ythril_faces_stored_unmatched_total` counts faces the gallery could not match, a kept label included; `ythril_media_jobs_retried_total` includes superseded runs.
- **Unsaved changes:** leaving a page lost an unsaved edit everywhere but Spaces. Every page now asks first (sidebar, Back, reload, the Brain's tab and space switches), including a space's retention and embeddings settings.
- **Graph:** Retry was not clickable after a graph had been drawn; the stale graph, its counts and its controls are hidden while the error shows.
- **Rendering:** a render window the sidecar ended early skipped the pages in between.
- **Translations:** the retention line and nine other summaries kept the language of their first render; German and Polish said "Ausweis"/"dowód" for an ID; nine model fields had no input type.
- **Accessibility:** the local-store badge, the suppression notices and the read-only rights matrix are announced to a screen reader.
- **Docs:** `PUT /schema` on a networked space is a vote whose passed result is applied as a merge; the guides said it applied directly.

### Security

- **Database:** a timed call the MongoDB driver gave up on after sending no longer leaves its answer for the next call on that connection, which could read another caller's documents (CVE-2026-119179).
- **Second factor:** five wrong codes in 15 minutes now lock the token (and a trusted address) with `429 MFA_LOCKED`, a correct code included; an `mfa.locked` audit row and two `ythril_mfa_lockout*` metrics report it. Replayed or stale codes are not counted.
- **Rights:** a request path in a different letter case (`/Api/Brain/...`) skipped a space's area rung: a token without that rung could read the area. The rung is now asked of the registered route.
- **MCP connectors:** a peer-bound or schema-library token could approve an AI connector that then outlived the peer's revocation; both are refused (`403`) at consent and at token creation.
- **Logs:** a URL's password stayed in a log line when the scheme followed a digit or one of `+ . -`, or after an `@` inside the password; both are redacted.
- **Models:** a model server's error message is cut at 200 characters in errors and stored job failures, and an embedding endpoint's password is redacted from its address.
- **Activity:** unauthenticated calls naming invented space ids grew the activity counters without bound; only configured spaces are counted.
- **Metrics:** paths no route matched each minted a `route` label; they share one label now.
- **Workstation:** the networks setup script writes `.env` and the local connector token owner-only (`0600`) and never passes the token as a command-line argument.

## [6.4.0] — 2026-11-03

**A minor release: recall and similar answer with what they can find and say so while a search index builds or cannot serve, the search process's heap and logs are the operator's to set and read, a token's default rate limit is 1200 a minute, and `@ythril/schema` types a space's schemas.**

| Changes on upgrade | Action |
|---|---|
| The first start recreates the database container and every search index rebuilds; recall and `similar` answer `degraded: ["index_not_ready"]` with fewer old records until each index serves | Expect it; ask again once serving |
| A recall or `similar` over an index that is re-initialising or rebuilding answers `200` with `degraded`; it answered `503` | Read `degraded`; keep handling `503` for a dead search process |
| `degraded` gains `index_not_ready` and `index_unavailable` on recall, `similar` and the ingest run | Treat an unknown reason as degraded |
| A token with no limit of its own gets 1200 requests a minute; it got 300 | None; set a token's own limit to change it |
| New setting `YTHRIL_MONGOT_HEAP_PERCENT` (default 25, sensible range 1-90); changing it recreates the database container | None; raise `YTHRIL_MONGO_MEM_LIMIT` as spaces grow |
| New volume `ythril-mongo-logs`; `docker logs` still shows nothing for the database container (its logging driver is `none`); its search process and runner write `mongot.log` and `runner.log` to the volume, and neither file rotates | Read them there; truncate them when large |
| `index_not_ready` that lasts for hours means a lost index, which the server does not recreate | Run the space's **Rebuild search indexes** |

### Added

- **Schema:** `typesOfSpaceMeta` in `@ythril/schema` turns a space's type schemas into TypeScript types for its properties, and reports what the types cannot carry (rules, naming patterns, unresolved `$ref`s).
- **Hosting:** the search process's heap is a setting, `YTHRIL_MONGOT_HEAP_PERCENT` (default 25, the JVM's own default made visible), as a share of `YTHRIL_MONGO_MEM_LIMIT`. Changing it recreates the database container.
- **Hosting:** the bundled database keeps `mongot.log` and `runner.log` on a new volume, `ythril-mongo-logs`. Neither file rotates; the hosting guide gives the sizes and the truncate command.
- **Metrics:** `ythril_faces_stored_unmatched_total{reason}` counts faces stored unlabelled while the face gallery could not answer (`index_unavailable`, `deferral_spent`).

### Changed

- **Limits:** the default rate limit is 1200 requests a minute per token, up from 300. A token's own limit and `YTHRIL_RATE_LIMIT_PER_MINUTE` still win; a request with no credential stays at 300.
- **Faces:** an image whose face gallery cannot answer yet, in a space with a labelled face, is deferred: it runs again a minute later without spending a retry, and reuses its stored caption. Deferral stops after 30 minutes; the face is then stored unlabelled.
- **Faces:** a face index that refuses every search (for example one of another width) stores the face unlabelled at once, and the image job completes.
- **Recall:** a recall over records whose vector index is absent or still being built now carries `degraded: ["index_not_ready"]` and keeps what recent writes, keyword search and other collections found. A new or empty collection answers with no reason.
- **Recall:** an index that refuses for another reason (a dimension mismatch, a failed index) is left out with `degraded: ["index_unavailable"]`, instead of a 503 for every space. A dead search process is still a retryable 503.
- **Recall:** only the states the search process reports while it builds an index, and an absent index, are read as "not ready yet". A failed or stale index, and any message that merely mentions a search index, no longer read as an empty collection.
- **Similar:** `similar` (MCP, and REST `/api/brain/similar`) returns `degraded` when its matches may be incomplete, and one broken index no longer fails a cross-space `similar`. It does not count toward `ythril_recall_degraded_total`.
- **Metrics:** `ythril_recall_degraded_total` counts each reason once per recall, not once per collection that gave it.
- **Duplicates:** the duplicate scanner scans again, once the index serves, the records it read while the index was not ready; on `index_unavailable` it moves on.
- **Ingest:** an ingest run whose entity matching read an incomplete index completes and lists the reasons in a new `degraded` field on the run, instead of failing on one refusing index.
- **Hosting:** on the first start after the upgrade the database container is recreated (new settings and volume), and every search index is rebuilt; recall answers with fewer records and says so until each one serves.
- **Docs:** the hosting guide gains the search process's heap, the `ythril-mongo-logs` volume, reading a database stop and truncating the logs; the dependencies note and the workstation mode guide name the volume and the setting.
- **Docs:** the recall, choosing-a-search, authentication and limits, MCP, ingest, setup (metrics) and spaces guides carry the new reasons, the `200` in place of a `503`, the new metric and the new default rate limit.
- **Docs:** the brain operations, media embedding and duplicates guides and the `@ythril/schema` README say what an index that is not ready or refuses does, and the README lists the reasons `typesOfSpaceMeta` reports.
- **Docs:** the space schemas guide documents `typesOfSpaceMeta`; the face recognition guide and the user guide's Brain, Settings, Media Processing and Storage pages say what an unready index shows and how to repair it.

### Fixed

- **Faces:** a photo uploaded while the face index was rebuilding, or while it did not exist, was recorded as a stranger for good in a space whose gallery had labelled faces: the gallery now waits for the index instead, as the face recognition guide promised.

## [6.3.2] — 2026-11-02

**A patch release: the space-schema vocabulary and its validator are the `@ythril/schema` package, and the schema dry run refuses a `$ref` to a missing or wrong-kind library entry as the save does.**

| Changes on upgrade | Action |
|---|---|
| The schema dry run (`POST /api/spaces/:id/validate-schema`) answers `422` with the save's sentence for a `$ref` to a missing library entry or one of another kind; it answered `200` | Handle `422` |
| `ToolRefusal` statuses on MCP `schema_validate` gain `422` (they were 400, 403, 404, 409, 410, 429) | Handle the status |

### Added

- **Schema:** `@ythril/schema` (in `schema/`) carries the space-schema types, limits and validator: `validateSpaceMeta` checks a space meta offline with the server's own refusals. The server imports it.
- **Schema:** `@ythril/schema` is licensed Apache-2.0, with its own `LICENSE` and `NOTICE`.
- **Schema:** `libraryRefRefusal` answers the `$ref` refusal alone. A direct parse outside `withSchemaLibrary` throws "no schema library installed" instead of reading an empty library.

### Fixed

- **Schema:** the schema dry run (`POST /api/spaces/:id/validate-schema`, MCP `schema_validate`) refuses a `$ref` to a missing library entry, or to one of another kind, with `422` and the save's own sentence, as the save does.
- **Embeddings:** a document whose text finishes embedding quickly is no longer left showing pending: the file row is marked before its job can be picked up.

## [6.3.1] — 2026-11-02

**A patch release: every door answers a waited sync with the same verdict, a local database failure is no longer counted against the peer, file metadata is counted, and shutdown waits for a running sync cycle's page.**

| Changes on upgrade | Action |
|---|---|
| REST `ok` of a waited sync is true only when `outcome` is `success` (it was true whenever the cycle ran) | Read `outcome` and `members` |
| A waited sync in which no member synced answers `502` `sync_failed` (`503` `sync_store_failed` when this instance's database failed) on every door, the generic `POST /api/network_sync` included (it answered `422`) | Handle the status |
| Sync history and `ythril_sync_cycles_total` write `refused` for a cycle that met only too-old peers (history wrote `failed`); a version from before this one reads `refused` in history as an unknown word after a rollback | None |
| The metric `ythril_sync_items_pulled_total` / `_pushed_total` gains `type="filemeta"`, and `type="files"` counts files moved on every series (a held or refused file metadata row was counted under `files`) | Update dashboards that read `files` |
| A member's failure counter resets on a turn in which the peer answered with a sync (a peer too old to sync with neither raises nor resets it), and no longer moves for this instance's own database failure | None |
| A push request may carry `incomplete`; sync triggers answer `503` `shutting_down` while the server shuts down | An older receiver ignores the field; retry a trigger after the restart |

### Added

- **Sync:** a waited sync names each member's outcome (`members`) and the cycle's one verdict (`outcome`, the word history and the metric carry), on every door.
- **Sync:** the network view shows a member's `consecutiveLocalFaults`, with a **Local store failing (N)** badge and a degraded chip at 3.
- **Metrics:** `ythril_sync_member_outcomes_total{outcome}` counts each member's outcome on both sync doors.

### Changed

- **Sync history:** a row shows the translated status word, every family's count (chrono, links and file metadata included) and the number of files moved as a plural; the failing badge's title says the peer did not answer.

### Fixed

- **Sync:** a database failure on this instance while it lands a pulled page or a pulled tombstone page is no longer counted against the peer, on the scheduled cycle or a triggered one, and the cycle is not reported as success.
- **Sync:** a manual sync reports a transfer that stopped early, as the scheduled cycle does.
- **Sync:** file-metadata transfers are counted in the history and the metrics.
- **Sync:** a push no longer lets an up-to-date receiver record an edge or a link as missing its target when the target's family stopped early in the same cycle (the push names the families still to come in `incomplete`).
- **Sync:** pre-6.0 peers are no longer counted as failing every cycle.
- **Shutdown:** a running sync cycle stops at its next page, and is waited for (5 s at most) before the database closes.
- **Docs:** every sentence that states the order the replicated families travel in is marked and held to the family list by a test.

## [6.3.0] — 2026-11-01

**A minor release: a space export of any size restores, as an act on its space that catches up with its network on the next sync, and exports, imports, key rotations and the server's own deletions are audited.**

| Changes on upgrade | Action |
|---|---|
| Records an earlier import stored with an expiry that is not a date are repaired by the sweep; those whose repaired expiry is past are deleted over the first cycles, on every instance of a network | Check the retention windows of restored spaces before upgrading |
| A space import may answer `202` (queued) instead of `200`; its result is then in the audit log | A client that imports reads `202` as accepted |
| A space import whose body is not `application/json` answers `415` | Send the export as `application/json` |
| A space import from another instance's or another space's export no longer keeps file sync agreements: a file that differs from a peer becomes a conflict copy at the next sync | None |

### Changed

- **Import:** the export names the instance that wrote it (`instanceId`); an import answers `deletedOnRestore` and `due` per family, `202` when it is still running, `415` for a body that is not JSON, and refuses writes to its space with `space_being_imported` while it runs.
- **Audit:** an entry the server writes for its own work can carry an `entryId`, a token label, an address, a status and `changes`; every list of changes an act hands over is cut to the fields its operation allows, on REST and MCP.

### Fixed

- **Import:** a space export of any size restores, compressed with gzip, deflate or br or not, bounded by `importBodyMaxBytes` and `importMaxDocuments`; a malformed body is refused whole before anything is written, and an import resumes after a crash.
- **Import:** an import whose saved body can no longer be read after a restart (corrupted, or the master secret changed or removed) fails with `422` and frees its space; it was retried for ever.
- **Import:** of two imports sent at once, the second is answered `409` (`space_being_imported`); both were taken.
- **Import:** a body of large records lands about 32 MiB at a time, not 500 records at once whatever their size.
- **Import:** a restore leaves out what this instance deleted after the export was taken, and the next sync brings the network's newer versions and deletions back.
- **Import:** an export from another instance or another space no longer brings its file sync agreements or its owed fork decisions.
- **Export:** a space export leaves out file chunks, face records and legacy read spills, which the import never restored.
- **Export:** a space export whose database fails before the first record answers `503`; the client got a closed connection and no status.
- **Audit:** exporting a space (`space.export`), importing one (`space.import`), rotating the signing key (`signing.rotate`) and approving a client in the MCP OAuth consent (`mcp.oauth.consent`) each write an audit entry; none was written before.
- **Audit:** an export the client cuts off is audited once, with `complete: false`, whichever way `audit.logReads` is set; the export of the audit log too.
- **Audit:** an entity the duplicate scanner merges on its own is audited (`duplicate.automerge`), and each TTL sweep cycle audits what it deleted per space and kind (`ttl.expire`); the sweep's log line names each space and its count.
- **Audit:** a config reload is audited with its measured duration, the requester's address and the status it ended with.
- **Retention:** an import keeps an expiry only when it is a real instant with an explicit zone (`Z` or `±hh:mm`); a number, an object, or a zone-less or impossible date such as `2020-02-30` is dropped and the record gets this instance's window.
- **Retention:** the TTL sweep repairs expiries an earlier import stored as anything but a date, including a chrono entry's content expiry; a repaired expiry already past is deleted by the next cycle and the deletion goes to peers.
- **Docs:** the settings guide says a plain edit never re-slides an expiry, how to apply a shortened window to existing records, and what an import and a peer's record are stamped with.

## [6.2.0] — 2026-10-31

**A minor release: a token's request quota can be changed after it is created, two instances holding different copies of one record converge, and `reembed` repairs records whose vector no longer matches their text.**

| Changes on upgrade | Action |
|---|---|
| Records whose embed job was lost, and records stored with an empty vector, are not found until `reembed` has run | After upgrading, run `POST /api/spaces/:id/reembed` once per space |
| The space hash takes a link over its relationship; spaces with links disagree with a peer on an older version | Upgrade every instance of a network |

### Added

- **Tokens:** an existing token's **Requests per minute** can be changed in Settings > Tokens, or emptied to inherit the instance value again; `PATCH /api/tokens/:id` takes `rateLimitPerMinute: null` to clear it. A value over the instance ceiling is refused with the same message as on create.

### Changed

- **Brain:** no user-facing effect: the edge-list read moved from `brain/edges.ts` to `brain/list-edges.ts`, with its behaviour unchanged.
- **Docs:** no user-facing effect: source comments and contributor docs state each project rule they lean on, or name where it is kept, instead of pointing at an untracked local file; the contribution guide says where the maintainers' working rules live.

### Fixed

- **Tokens:** `PATCH /api/tokens/:id` accepts `rateLimitPerMinute` on its own; it answered 400 unless `name`, `rights` or `mfa` came with it. The audit entry records the quota before and after.
- **Tokens:** a `PATCH /api/tokens/:id` whose `rateLimitPerMinute` is refused changes nothing: it used to apply the new name, rights or second-factor exemption first, and spend the second-factor code. The audit entry of a token edit records the second factor and the quota.
- **Sync:** two instances holding different copies of one record at the same version (fact, entity, edge, chrono entry) now both keep the lower-hash copy as the record and the other as a fork, and their space hashes agree. Nothing is deleted; an older pair converges at the next delivery.
- **Sync:** two instances with different metadata for one file at the same version now agree on the lower-hash copy, and the one that lost keeps its copy in **Conflicts** (Keep mine or Keep theirs; `GET /api/conflicts` says `kind: "metadata"`).
- **Sync:** **Keep mine** on a metadata conflict puts back every field its table shows, including the description's source and whether embeddings are suppressed, and answers `400` naming a field it cannot put back.
- **Sync:** a pair of file copies that differs only in when the file was created or who wrote it settles with no row in Conflicts.
- **Sync:** a link a peer sends under an id other than the one its endpoints derive is refused, on push and on pull, and counted in `links.rejected`. A receiver also counts it, and a file row it keeps at an equal version, on `ythril_sync_arrivals_set_aside_total` by family and verdict.
- **Sync:** the space hash takes a link over its relationship: one relationship held under two ids, or created on two instances, no longer reports a divergence. Against a peer on an older version, spaces with links disagree until it upgrades.
- **Sync:** after an upgrade, a dangling end an older version already recorded as a link violation is not recorded or announced a second time, and keeps its original `detectedAt`.
- **Sync:** the cache of Merkle leaves is bounded by the leaves it holds, not only by the number of spaces.
- **Sync:** a record a peer sent that this instance keeps out of semantic search is stored with this instance's own lexical text of it, and text search finds it.
- **Conflicts:** the bulk bar offers only the actions every selected row accepts and asks the file-replacement confirm only for file copies.
- **Config:** on Windows, saving `config.json`, the secrets file or the schema library no longer fails while another program has the file open for a moment.
- **Brain:** a deleted fact, chrono entry, entity or link is removed together with its tombstone, by the delete doors, the TTL sweep and the link reconcile. A tombstone the store refuses now fails the delete and keeps the record.
- **Brain:** merging entity A no longer moves the edges of a fact or chrono entry that holds A's id, and resolving a fork of a fact or chrono entry no longer moves an entity's edges: an edge end is matched by kind as well as id.
- **Brain:** in a `strictLinkage` space an edge or link written while its entity is deleted or merged no longer survives naming it: a delete takes back what this instance wrote meanwhile, a merge moves it, and a save whose edge was taken back is refused `409` `endpoint_removed`.
- **Brain:** a link created on its own to such an entity is refused `409` `link_target_removed`; a link written inside a record (fact, entry, file, inline) is dropped and `warnings` says which.
- **Brain:** an edge whose endpoint kind this version does not know no longer fails a traverse, an endpoint-name read or the linkage check; the linkage check reports that end as missing.
- **Brain:** merging two entities stores the survivor's searchable text with its new vector; when the embedding model cannot be reached the survivor keeps its previous pair and is queued, and a suppressed survivor loses its vector.
- **Embeddings:** `POST /api/spaces/:id/reembed` and `space_reembed` also queue records whose stored text is not their current text (`stale` in the answer), such as an update whose embed job was never queued. The call now reads every record of the space once.
- **Embeddings:** rewriting an existing fact, entity, chrono entry or edge by its id with new text now re-embeds it; the old vector was kept. Until the job has run, the record keeps its previous lexical text.
- **Embeddings:** the warning for a failed enqueue says the repair covers updated records too, and a failed enqueue of a single local write, a file's metadata among them, now warns.
- **Embeddings:** after upgrading, run `POST /api/spaces/:id/reembed` once per space: it queues records already stale and suppressed records a peer sent that have no lexical text.
- **Embeddings:** the first `reembed` after upgrading is a partial reindex: it also re-embeds records written under an older text format, records with no stored text, and edges whose endpoint was renamed.
- **Embeddings:** `reembed` counts each record once, in exactly one of `enqueued`, `remaining` and `skippedSuppressed`. After a drained queue it owes nothing, except a record whose text cannot be built, queued each time.
- **Embeddings:** `reembed` queues records stored with `embedding: null` or `[]`, and suppressed or orphaned records still holding a vector; it no longer re-queues a chunk of a suppressed file on every call.
- **Embeddings:** a record with a wrong-typed field (`tags: "x"`) no longer fails a whole `reembed` call or an arriving page; a warning names it. An edge with an unknown endpoint kind is embedded with the raw id.
- **Embeddings:** a suppressed file whose text is filled in no longer keeps a vector beside it.
- **Embeddings:** a reindex no longer queues a chunk of a suppressed file that holds no vector.
- **Settings:** the Danger tab's **Backfill missing embeddings** says how many queued records had searchable text older than their content, stays usable while embeddings are suppressed (it then writes searchable text only), and its result is read out by screen readers.
- **Docs:** a token's own request quota is set by an instance admin, or by a space admin for a token in their scope.
- **Development:** `npm run test:up` builds the test image from the checkout; the unregistered-files check accepts a file a `.gitignore` rule names above a catch-all such as `*.txt`.

## [6.1.0] — 2026-10-29

**A minor release: MCP `network_sync` and `read_file` take the parameters their REST doors already had, and file sync now carries moved, re-uploaded and decomposed-name files that 6.0 left behind.**

| Changes on upgrade | Action |
|---|---|
| `POST /api/admin/data/restore` answers `202` before reading the records; a broken record now fails every space's act, which then needs an abandon, instead of answering `400` | Read the restore's report on the Data page, not only the answer |
| MCP `network_sync` waits at most 30 seconds per network by default | Pass `timeoutMs` for a longer wait |

### Changed

- **MCP:** `network_sync` takes `wait` and `timeoutMs`, as `POST /api/networks/:id/sync` does, and waits at most `timeoutMs` per network (default 30 seconds) instead of without limit. It still waits by default; REST still does not. Every answer says the `wait` it used.
- **MCP:** `read_file` takes `limit`, `skip`, `imagesLimit` and `imagesSkip` like `GET …/files/extract`, and adds the file's chunk and image listing to its answer when you send any of them.
- **Files:** the extract's chunk page is held to the answer budget in whole chunks, saying `chunksTruncated` and `chunksNextSkip` when cut.
- **Data:** `POST /api/admin/data/restore` answers `202` after checking the manifest and each file's first line, not every record. A broken record fails every space's act, nothing replaced (abandon it); a missing or truncated file or no secret is `400`; a file-system error is retried.

### Fixed

- **Data:** the Data page's "accepted" line for a restore or migrate is replaced by the end sentence when the act ended before its first poll, and once by "cannot finish, abandon it" when every unfinished space needs an abandon.
- **Files:** a bad `imagesLimit` or `imagesSkip` on `GET …/files/extract` is refused naming the parameter you sent, not `imageslimit`.
- **Files:** a file moved back to its old path, or onto a path whose earlier file was deleted, now reaches peers; a file uploaded again at a path that held another instance's deleted file reaches peers too.
- **Files:** deleting a file costs commands per level of what it left, not per chunk; a directory delete reads its roots in pages; a file-tombstone prune pass removes at most 20 pages and resumes on the next.
- **Files:** deleting, moving or renaming a file by the decomposed (NFD) name a listing reports acts on the bytes held under that spelling, on REST and MCP alike, and a folder held under such a name is listed by its NFC name. A delete used to leave the bytes behind, and a move answered "not found".
- **MCP:** `read_file` on a missing file answers `404` through `POST /api/read_file`, as the extract does, not `400`.
- **Sync:** `ythril_positions_building_spaces` counts only the spaces this instance serves and reaches 0 after the 6.0 carry; it counted spaces deleted before the upgrade.
- **Sync:** a space created with the id of a space deleted before the 6.0 upgrade is ready when its create answers, instead of answering `503 positions_building` until the next minute.
- **Sync:** an edge that arrives (push, pull, import) and breaks its label's `endpoints` or `functional` rule is counted in `schemaViolations`; it is still stored, never refused.
- **Sync:** a file delete whose version could not be read is published even after an earlier delete of the same path, and a leftover from before the upgrade is not published twice.
- **Sync:** one file path whose disk cannot be looked at no longer fails a whole page of file metadata or stops a pull at it; the settle says it once per window.
- **Sync:** a file-metadata document whose `_id` or `path` is over 4096 characters (the file tombstone's bound) is refused alone.
- **Sync:** a peer's manifest entries that leave the space are said once per window with their count, not once per entry on every cycle.
- **Sync:** a file row an older release stored under a non-canonical id (a decomposed name, `a//b`, `./a`) is put at its key on first use and on a networked space's first sync cycle, keeping its version and author. No tombstone is written, for the file or its links.
- **Sync:** a file stored under a decomposed (NFD) name is advertised by its NFC key and can be fetched by it; the space hash is the same for either spelling. `GET /api/files/:space?path=` and MCP `read_file` find a file held under another Unicode form of the path.
- **Sync:** a file tombstone stamped from the wall clock alone after its clock seed could not be read is now said once per window for every failure, and counted in `ythril_file_tombstone_seed_fallback_total`; a store-side failure said nothing before.
- **Spaces:** renaming a space on Windows no longer fails, or leaves its upload folder behind, while a file under it is still open; the move waits for it for about five seconds, and reports the rename as incomplete if the file is still held.
- **Spaces:** a rename into an id whose upload folder is empty or holds only an old upload's leftovers is no longer stopped by it (it blocked every other space operation for a day); a non-empty files folder still stops it, and the answer no longer names the server's data path.
- **Spaces:** deleting a space no longer waits without limit on the search service: each collection's search indexes are given 15 seconds, and the face gallery index goes with the space.
- **Spaces:** a delete that could not drop a collection's search indexes in time now says so in the log; a create or rename under that id meanwhile answers `503` `space_still_being_removed` with `Retry-After`; send it again in a few seconds.
- **Audit:** a tool call that is refused or fails now leaves one audit row at the status it was answered, on MCP and on `POST /api/<tool>`: a refused or failed read (when the log records reads), a write refused before its space resolved, and a refused act.
- **Audit:** `POST /api/brain/recall`, `/api/brain/similar` and `…/traverse` leave one audit row per call, not two.

## [6.0.1] — 2026-10-28

**A patch for defects present in 6.0.0, two of them security (a space administrator could mint a token that writes to every space, or take over a token that may create spaces); take it before or instead of 6.0.0.**

| Changes on upgrade | Action |
|---|---|
| `config.json` gains `versionMarks`, written by the server; a space's version numbers (`seq`) can jump by up to 100,000 after a start or a restore | Nothing; keep `config.json` with your backups, and never copy `versionMarks` to another instance |
| A space administrator minting a token must name its own spaces in `rights`; a request without `rights` is refused (`403`) unless an instance administrator sends it | Send `rights` from space-administrator integrations |

### Added

- **Config:** `config.json` carries a new key, `versionMarks`, written by the server: per space, the highest version its counter may already have reached. Do not edit it and do not copy it to another instance. A version can jump by up to 100,000 after a server start or a restore.

### Changed

- **Webhooks:** The webhook admin routes are listed as instance-admin in the rights table. No user-facing effect: managing webhooks still needs instance admin with MFA.
- **Client:** the networks page's sync history panel and the advanced query's request builder are their own modules. No user-facing effect.
- **Server:** the space act runner's request, context and knob types are their own module, and the runner re-exports them. No user-facing effect.

### Fixed

- **Config:** a change saved to `config.json` (a token, a space, a network, a peer's sync position) is no longer undone when it lands while a background save of sync bookkeeping is finishing.
- **Restore and wipe:** edits after a restore onto an empty database, a `docker compose down -v` that kept `config.json`, or an import onto an emptied space are no longer lost on peers. Losing `config.json` with the database, or a crash just before, can still lose them.
- **Migrate:** a migrate whose copy is retried keeps one backup, the one its report names, instead of one full dump per attempt, and a backup that fails part-way no longer leaves its directory behind. Offsite copies of earlier attempts stay until the offsite retention prunes them.
- **Migrate:** a completion write that fails (a full disk) no longer leaves every space refusing writes after you abandon the migrate; writes close only once the new URI is saved.
- **Data page:** the migrate block and the maintenance pill now show how a migrate ended, or that the instance stopped to switch database, instead of keeping "Migration accepted: N spaces are being copied" and the last copy count.

### Security

- **Tokens:** a space administrator can no longer mint a token that writes to every space by leaving `rights` out of `POST /api/tokens`, and can no longer rename, regenerate or revoke a token that holds `createSpaces` or `instanceAdmin`.

## [6.0.0] — 2026-10-27

**6.0 turns proxy spaces into personal views, pages sync by landing position (5.x and 6.0 peers do not sync; upgrade every instance of a network together) and keeps both edits of every record kind; a failing store answers a retryable `503`.**

| Changes on upgrade | Action |
|---|---|
| **Breaking:** a proxy space is now a personal view of one token, id `@<name>`; the upgrade makes one for each live instance-admin token, or keeps an unclaimed definition when none is live | Claim unclaimed views; recreate each integrator proxy as its own view |
| **Breaking:** sync pages by landing position (`afterPos` or `cursor` in, `positions: 1` in answers); `sinceSeq` and 5.x cursors answer `400`; a 5.x peer is refused ("Version too old") | Upgrade every instance of a network together |
| Fixed here only, no 5.6 patch: a server failure showed the runtime's text or data path, an unreadable folder read as a refusal, a restore or migrate was one act over every space, a search missed a moved file under its new name | Upgrade from 5.6.x |
| Fixed here only, no 5.6 patch: German and Polish named record kinds inconsistently, counts ignored plural forms, refusals read in English; a webhook subscription that went `failing` stayed so | Upgrade; on 5.6 re-enable a failing subscription by hand |
| The old proxy id leaves `spaces`, every network (peers see this member leave) and every token's rights, and answers `410` `space_retired` on every door; creating, renaming or joining under it is `409` | An instance admin purges it (`POST /api/admin/views/retired/:id/purge`) |
| The upgrade writes `config.json.pre-6.0` only when it converts proxies; 5.x does not read views, and views live in `config.json`, not in database backups | Restore the copy to undo a conversion; back up `config.json` |
| A webhook subscription that named only retired ids is disabled, not emptied | Subscribe to the member spaces |
| `targetSpace` is refused by name on every write door (both REST spellings, MCP), as is `proxyFor` on `POST /api/spaces` and `save_space` | Send `space`; make a view with `POST /api/views` or `view_create` |
| New REST and MCP doors: `/api/views` (list, read, create, rename, delete, copy) and `view_list`, `view_get`, `view_create`, `view_update`, `view_delete`, `view_copy` | A view id in a URL is percent-encoded (`%40team`) |
| New admin doors `/api/admin/views/{orphans,claim,retired/:id/purge,migration}` and their `view_*` tools; `GET /api/spaces` lists `retiredSpaceIds` to admins | Read the migration report after upgrading |
| A read door takes your view as `space`, reads each member you can read at that moment and names them in `viewMembers`; a view never writes; 50 views per owner, 1 000 members | Name a member space to write |
| A write or config door given a view id, and any door given a missing space in its body, answers `404 Space '<id>' not found`; network create, fork, add-space were `400`; `graph_merge`, merge, `reindex`, `reembed` refuse before any work | Name a member space; branch on `404` |
| Revoking a token deletes its owner's views at once; a connector rotation keeps them; a sweep ends the views of an owner with no live token for 30 days (OIDC owners' views are kept) | Copy a view first (`view_copy`) to keep it |
| A read through a view is one audit row with `spaceId: null` and `spaces`; `view.*` and `space.retired_id.purge` rows carry the owner key and member count, never a name | Query by `operation`, not `spaceId` |
| New metrics `ythril_views_total`, `ythril_views_deleted_total{reason}` and `ythril_retired_space_ids` | Alert on `ythril_retired_space_ids > 0` until each id is purged |
| A store failure (a timeout, a full or closed pool, a paused store; REST, sync, MCP) answers `503` with `Retry-After` and `retryable: true`, was `500`/`400`/`404`/`409`/`422` | Branch on `retryable`; retry on `503` |
| An unmeetable write concern answers `500` with `retryable: false`, was `503`; other non-store failures answer `{"error":"Internal server error"}` | Do not retry on `retryable: false`; update body matchers |
| Options in `MONGO_URI` win; `connectTimeoutMS` and `serverSelectionTimeoutMS` default to 10 s, `heartbeatFrequencyMS` to 5 s | Check the options your string carries |
| `DELETE /api/files/:spaceId`, `POST /api/delete_file` and `delete_file` answer `404` to a repeated delete of a flagged file or derived record (chunk, face), writing nothing; a store failure: `503` | A retry's `404` may mean the first delete completed |
| A path with neither bytes nor metadata, a move with a missing source and a path through a regular file (`a.txt/x`) answer `404` on REST and MCP (were MCP `400`, REST `500`) | Handle `404` on both doors |
| A path a regular file blocks (move, `mkdir`, upload, `write_file`; a directory into itself) is `409` `path_blocked`, was REST `500`, MCP `400` | Branch on `code` |
| A move onto a file, folder or file record is `409` `destination_exists` and changes nothing, was a `200` replace (upload, restore and `keep-incoming` still replace) | Delete the destination first (deleted on every replica) |
| `keep-both` (`rename`) and `save-to-space` onto a file, folder or record are `409` `destination_exists`, were a `200` replace; `save-to-space` needs `files: write` there | Choose another name or space |
| A directory delete needs `confirm: true` (`422` `confirm_required`; space root `400`), on MCP too; a `files: write` token can delete a tree; one `file.deleted` per file removed (was none) | Send `confirm`; review `files: write` tokens |
| A file act whose file-system call fails is `500` `file_system_fault` with `retryable: false` on every door, `write_file`, upload and chunked upload included (was `400` with the data path on `write_file`, a bare `500` on upload) | Update body matchers |
| A name that fits a path component but whose temporary name does not is `file_system_fault`, never `path_blocked` about your path | Shorten the name if it recurs |
| A delete the storage refuses is `500` `file_system_fault` (an unreadable path was `404`); REST's other delete failure is `500` `Failed to delete`, was `… file` / `… directory` | Update body matchers |
| An error in the server's code (`TypeError`, a thrown non-Error) is `500` `Internal server error`, `code: "internal"`, `retryable: false` on `POST /api/<tool>`, MCP and the read routes (was `400`); a socket failure is `502` | Branch on status and `code` |
| A `RangeError` the runtime raises on the upload, delete, move, `mkdir` and conflict-resolve routes is `500`, was `400`; our own path, encoding and chunk refusals stay `400` | A sync sender no longer drops a file for a server fault |
| An unreadable stored file is `500` in our words on REST as on the tool doors; a synchronous sync trigger's and the join's failure bodies no longer carry the exception's text | Update body matchers |
| A bulk conflict resolution's failed item for an error in our code is `code: "internal"`, was `file_system_fault` | Update body matchers |
| A bulk write (`save_bulk`, `POST /api/brain/spaces/:id/bulk`) with an item that is not an object (`null`, a number, a string, an array) is `400` naming the item, writing nothing; was a `500` or a silent `200` | Send objects; fix the named item |
| `GET /api/admin/data/browse-dirs` answers `404` for a gone directory, `403` for one the server may not read, `500` otherwise, in our words (was `400` with the runtime's sentence) | Update body matchers |
| New counter `ythril_tool_failures_total{door,tool,class}`: tool calls answered by the caught-failure classifier, `class` from a fixed set | Alert on a rising `internal` or `file_system` |
| A partly finished move is `503` `move_still_owed` with `Retry-After`; an act whose deletion cannot be recorded is `500` `act_not_recorded` | Retry (a `404` can mean it finished); repeat a move an older version stranded |
| A move another file's records hold back is `409` `destination_held_after_move` (`path`, `heldBy`); one whose sidecar target was taken finishes without it (was `503`) | Delete `heldBy`, repeat; reprocess the file |
| The sweep removes what earlier releases left behind deleted files, irreversibly | Watch `ythril_leaked_rows_removed_total` |
| `POST /api/admin/reload-config` answers `500` naming spaces that failed to initialise, or `503` with `Retry-After` when the database was down, was success | The next reload retries them |
| `npm run links:convert` exits non-zero when a space could not be converted; the rest still convert | Check the exit code in upgrade scripts |
| A background job's failure is logged as `<job> failed for space '<id>' (<part>): <reason> — retried <when>` or `<job> stopped: the store is not answering …` | Update log matchers |
| One entity merge relinks at most 2500 records: a larger one answers `422` `code: "merge_too_large"` and writes nothing; a merge a `strict` space refuses answers `400`, was `500` | Split the merge or delete records first |
| A bulk fact or chrono item carrying the `id` of an existing record counts in `updated`, not `inserted` (new records only); `bulk.write` fires for a batch that only converged | Read `updated` as well as `inserted` |
| A pushed fact over 50 000 characters is refused on the sync door, and `batch-upsert` allows a fact at most 10 forks | Older peers pushing these are refused; upgrade both ends |
| A pulled page is validated and decided as a push is, and a sender pushes targets first (facts, entities, chrono, file metadata, edges, links) | Upgrade both ends: an older sender may trigger link violations an older receiver does not record |
| A record arriving by push, pull or import without an expiry gets this space's retention window, counted from its creation; an older one is due at once and the sweep deletes it | Check the retention windows before syncing old data |
| The Merkle root no longer hashes `spaceId`, instance-local files (conversion sidecars too) or soft-deleted file rows; equal data now matches | Mixed-version `merkle: true` networks log `MERKLE_DIVERGENCE` until all upgrade |
| A file a peer pushes or this instance pulls fires no `file.created` webhook and no live-view event (a push did, with the peer's token) | List files instead of waiting for `file.created` |
| Converted and extracted files (`_converted/`, `_extracted/`) no longer travel; each instance converts by its own settings, an offer answers `200 {"ignored":"instance-local"}` | Peers' sidecars are retired on upgrade |
| A document or media file a peer pushes or this instance pulls is converted by this instance's pipeline, external assist included where consented | Expect conversion load and consented external-model traffic |
| A removed description, source, property, tag or suppression mark reaches a peer only when both run this release; one made while a peer ran older reaches it on the file's next edit | Upgrade both ends; edit the file to resend |
| A soft-deleted file's row stays local (never pushed, served or hashed) and the deletion travels as the file tombstone, applied by the receiver's own `softDeleteFileMeta`; an older sender still pushes the row, stripped of its flag | Upgrade senders |
| A file's processing status, or a move of another instance's file, no longer changes its `updatedAt`; one that drifted converges after a `MERKLE_DIVERGENCE` re-reads that peer's files | Without `merkle: true` it clears at its next edit |
| A soft-deleted file's record answers `404` on the by-path read, the extract and `PATCH`, `update_file_meta` refuses it as a missing path, and leaves stats, search, graph and link targets; `filter` still returns it | Filter on `deletedAt` to find deleted files |
| A file row whose `updatedAt` is not an ISO instant under 40 characters is refused on the sync doors (`400` on push) | Send ISO timestamps |
| `ythril_reindex_in_progress` is the number of spaces with a run going, was 0 or 1; a second reindex of a space with a run going answers `409` | Change an alert `== 1` to `> 0` |
| `POST /api/brain/similar` answers in the `similar` tool's shape: hits `{score, spaceId, type, record}`, `source` `{type, id, summary}`; `topK` above 100 is `400` | Read `hit.record.<field>` and `source.id` |
| `recall` or `similar` without `space` (or `similar` with `crossSpace: true`) search only spaces where the token holds the tool's area; a `files: read` token no longer ranks records | Grant the area on the spaces to search |
| `POST /api/brain/spaces/:spaceId/traverse` answers `400` for what it clamped (`maxDepth` outside 1-10, `limit` outside 1-1000, a bad `direction`, `edgeLabels` or blank `startId`); a bulk array over 500 items is `400` (was `207`) | Send values in range |
| `400` past: `tags`, `deleteFields`, `edgeLabels`, `folders` 100; `linkEntities`/`linkFacts`/`linkChronos`, id lists (`spaces`, view `members`, `ids`) 1 000; inline `edges` 500; bulk-resolve `ids` 2 000; notify `data` 8 KiB; `types`/`kinds`/`events` beyond their set | Stay within them |
| An `ingest` conversation over 1 000 sessions or 20 000 turns, an upload whose JSON `tags` is not an array, `network_sync_history` `limit` outside 1-100 and an embed-queue `limit` over 200 answer `400` | Send values in range |
| A fifth concurrent `ingest` run answers `429`; each live-event stream kind admits 200 connections (then `503` with `Retry-After`) and drops a reader 256 KiB behind | Retry later; read events promptly |
| `POST /api/<tool>` carries the answer once: `data` holds it and `text` is one fixed sentence (still the answer when a tool has no structured result) | Parse `data`, not `text` |
| MCP `content` and `structuredContent` are each held to half the stated budget; `read_file` is budgeted and paged by `markdownSkip` with `truncated` and `markdownNextSkip` | Follow `nextSkip` / `markdownNextSkip` |
| Every list that stopped at a number says so and pages whole rows to the end on both doors (`count`, `total`, `limit`, `skip`, `truncated`, `nextSkip`); a non-numeric `limit` or `skip` is refused | Page until `truncated` is absent |
| A type-schema write sending a changed definition beside a `$ref` answers `400` naming the field, was stored inline | Change the library entry or drop `$ref` |
| The admin import refuses a document whose `seq` is not a non-negative integer below the ingest ceiling and lists each in `refused` | Check `refused` after an import |
| `POST /api/duplicates/scan` and `POST /api/contradictions/scan` answer `200` with `scannedSpaces` beside `failedSpaces` (`[{ spaceId, reason }]`); a dead store is `503` | Read `scannedSpaces` |
| On a pub/sub network or a tree, a deletion from your direct publisher or parent now deletes the records it delivered to you, whoever wrote them (its retention sweep's too), never records you wrote | A compromised publisher can delete what it relayed |
| In its first sync each space stamps each record once with its delivering peer, then re-reads every upstream's tombstones; a deletion the upstream already pruned is not recovered | Upgrade root-first; watch `ythril_sync_tombstone_rereads_owed` reach `0` |
| File tombstones carry `issuer` and `rowSeq`, apply only under the deletion rule and only to the version they name; `POST /api/sync/file-tombstones` takes pages and answers `{ applied, refused?, declined? }` | Send pages; read `declined` |
| `GET /api/sync/file-tombstones` takes `cursor` and answers `nextCursor`; without `cursor` it answers as before, cut at its fixed ceiling | Page with `cursor` to read past the ceiling |
| `POST /api/sync/tombstones` answers `declined`; a peer's upload of a file this instance deleted answers `200 { tombstoned: true }`; batch `filemeta` gains `tombstoned` | Read a missing counter as zero |
| A rollback leaves `deliveredBy` on stored records: an older build hashes and serves it; a `merkle: true` network logs divergences and an older peer refuses those file records | Expect the warnings until the upgrade is redone |
| A refused inline `edges` entry stores nothing (a bulk item with one is refused whole), answering `schema_violation`: REST `400` on create, `422` on update (was `500`); MCP a structured `422` (was `400`); `strictLinkage` refuses a missing far end of any kind | Branch on `schema_violation` |
| `POST .../edges`, `save_edge` and a bulk top-level edge refuse a missing end as `schema_violation` (REST `400`, MCP structured `422`; was `{ "error" }` / plain `400`) | Match on `schema_violation` |
| A write that stored its record and failed on its connections answers the cause's status with `retryable: false`, no `Retry-After` and `written: { kind, id, edges }` (was a retryable `503`); a bulk row carries `written` | Send the missing edges to `written.id` |
| Each edges collection gains a unique index (background pass; a restore rebuilds it) | Races refused once the pass has run |
| A second edge to the same `to` of another kind under a `functional` label is refused; `validate-schema` adds `staleGuards`; a relabel onto a held identity answers `409 edge_identity_taken`, was `500` | Read `staleGuards`; handle `409` |
| A webhook or live-view `entry` no longer carries instance-local fields (`_expireAt`, `_contentExpireAt`, `syncBase`, `deliveredBy`, `matchedText`) | Fetch the record if you read them |
| A cast on a round past its deadline answers `409` `round_expired` naming it (it was taken) and the round is never listed as open | Handle `409`; read rounds on `/votes` |
| The first minute after upgrade concludes every round already past its deadline, and a failed join's orphaned peer credentials are revoked, which cannot be undone | Read the upgrade notes before upgrading a network with old rounds |
| A `strict` space refuses a write that adds a property key its type does not declare (a type with any property is a closed list); `warn` returns it, `off` ignores it; stored keys are never refused | Find them with `validate-schema` |
| A schema refusal's `truncated` is a count (was `true`); a refused merge answers the standard refusal body, still `400`; an invalid body answers `{ "error", "issues" }` without received values | Match `issues[].code` |
| `validate-schema` pages by `nextAfter` and stops at a full page (`skip`, `count`, `total`, `nextSkip`, `totalViolations` gone; `truncated` = size budget cut); a value needs `knowledge: read`; MCP `save_edge` answers `warnings` | Page by `nextAfter` |
| `meta.rules` and a type's rules need `schema: admin` (single-type `PUT`, and a `validate-schema` proposing rules: `403`); `meta.stampSkew` is accepted (was `400`); a library entry cannot change kind while used (`409`) | Grant admin to tokens that edit rules |
| A member on 5.6.x refuses a schema carrying `rules` or `stampSkew` whole; a write setting one warns, naming them | Upgrade every instance of a network first |
| **MCP:** a top-level argument a brain write does not take is stored with a warning, not refused; Refuse refuses it, and an unread option or a server-written key sent back (`400`) | Read `warnings`; send only what you change |
| New per-space, per-instance setting `unknownWriteFields` (`warn` or `refuse`; `PATCH /api/spaces/:id`, `update_space`, Schema tab "This instance"); never shared with a network; read back as `refuse` only | Set `refuse` only on the instances that want it |
| A refused brain write names its unknown fields in `warnings`, without values; so does a stored record whose connections failed; `bulk.write` `errorCount` counts them | Read `warnings`; do not alarm on `errorCount` alone |
| Chrono `PATCH {superseded: true}` is accepted (was `400`); an empty PATCH names the accepted fields; a link field a record cannot hold (`linkFiles` anywhere) is an unknown field: Warn stores without it (a bulk item's was refused) | Read `warnings` |
| Sync votes, members and change-notes answer `403` to a user token, an unlisted or other-network peer, or for a network not held (was `404`) | Read votes at `/api/networks/:id/votes` |
| Add-space's `202` carries `round` as the vote list shows it (no `pendingMeta`); other opening doors gain `round` | Read proposals on the space |
| `DELETE /api/spaces/:id` and the admin wipe answer `200` (was `202`) when this instance's own yes passes the round and the change ran | Branch on `status`, not `202` |
| `202` `status: "passed"`, `queued: true` while the change runs; `500` `space_act_failed` (`503` for a store outage) if it failed in the call; a networked delete and any admin wipe need `{ "confirm": true }`, else `400` | Send `confirm`; do not retry a passed `500` or `503` |
| A write into a space being deleted, wiped, renamed, restored or migrated is `409` `space_being_<that>`; after a networked wipe each member re-reads the space once | Read an unknown `space_being_*` as busy |
| A restore answers `202` and restores each space after it; `GET /api/admin/data/restore` reports it and its index results, `POST …/restore/abandon` releases it | Poll until `state` is not `running` |
| A restore empties spaces the backup lacks; refuses a backup not whole or naming an unserved space (unless in `leaveOut`); audit log, queues, file bytes stay | Name gone spaces in `leaveOut` |
| A migrate copies online, answers `202` (`GET …/migrate` reports), refuses writes once done, then exits; `…/abandon` ends a stuck one; `409` `INFRA_MANAGED`, `target_not_empty` | Drop the old database once checked |
| While either stands the instance is in maintenance (an instance admin passes on every path; the web client loads for anyone; `{ active, manual, heldBy }`) and a backup is `409` | Read `heldBy` |
| Audit `data.restore` and `data.migrate` are now `….requested`; a set's end is a row of its own | Update audit queries |
| A 5.x build never finishes a `restore` or `migrate` act | Let them end before rolling back |
| A contradiction resolve against the standing choice is `409` `resolvedOtherwise` (was `200`, overwriting); answers carry `notes`; dismissing a resolved one is `409` `alreadyResolved` | Branch on `code`; re-read it |
| An unclosed resolve shows as `resolving`; after 10 minutes another choice takes it over, undoing what it recorded | Finish with the same choice, or dismiss |
| A `filter` or `recall` predicate on a withheld field (`embedding`, `deliveredBy`, the write guard) other than `$exists` is `400` | Use `$exists` only |
| A projection of withheld fields only (`{embedding: 1}`) answers `{_id}`, was every field | Project the fields you read |
| The first 6.0 start carries each space into position space once, in the background (every document is rewritten, the vector index re-reads it); its sync doors answer `503` `positions_building` meanwhile, held, no failure counted | Expect the cost; watch `ythril_positions_building_spaces` |
| A rollback to 5.6 runs `node server/dist/tools/positions-rollback.js` first, with 6.0 stopped (`docker compose run --rm --no-deps ythril …`); a re-upgrade repairs what 5.6 changed | Run it before 5.6 starts, or `merkle: true` networks log divergence |
| Entities, edges and chrono fork as facts do; a fork's id derives from its parent, the version it forked at (`forkAt`) and its body; text-derived fact fork ids still count | Upgrade every member together |
| Each space's edge identity index is rebuilt over non-fork rows in the background; a page carrying a fork edge answers `503` `edge_identity_building` meanwhile, the edges family held | Watch `ythril_edge_identity_building_spaces` |
| `resolve_fork` and `POST …/forks/:forkId/resolve` require `kind`, `forkId`, `keep`, `ifMatchSeq` and `ifMatchParentSeq` (`0` only for a fork whose parent is gone) | Send all five from the list row |
| Deleting a record deletes its forks; an update, relabel, save by id or merge naming a fork is `409` `fork_row_read_only`; the space hash omits a derived field's name at the top level only | Resolve or delete the fork |
| A rollback to 5.6 refuses while entity, edge or chrono forks are stored, and `--discard-unresolved-forks` deletes them | Resolve them in Review first |
| Records 5.6 shadowed stay missing; `POST /api/networks/:id/reread` and `network_reread` (admin, MFA on REST) re-read a network from every member, one space per cycle; records peers deleted and forgot can return | Run it where records are missing |

### Added

- **Sync:** `file_stamp_report` (admin; REST and MCP) lists files a 4.0–5.5 version likely stamped with its own author, from each peer's file feed. It repairs nothing: [Spaces API](docs/integration-guide/06-spaces-api.md).
- **Sync:** Arrivals (push, pull, import) the local schema does not accept are stored, never refused, and counted by name (`schemaViolations`).
- **Sync:** Pages carry `through` and `head`; a pull stopped at the cycle cap is `partial` (`refused` is a new `ythril_sync_cycles_total` status); the admin network view adds `rereadOwed` and `spaceRecordCounts`; new `ythril_position_clock_unusable`.
- **Networks:** New `GET /api/networks/:id/vote-outcomes` and MCP `network_vote_outcomes` list how rounds ended (passed, vetoed, expired), the newest 50 kept locally; a vote shows when it opened and what it changes.
- **Schemas:** `rules` on a type and the space: CEL with a message, saved only if this instance runs them, refused in `strict`, returned in `warn` ([Schema API](docs/integration-guide/06a-schema-api.md#rules)); `invalidRules` names any that stopped compiling.
- **Schemas:** `schema_validate` (MCP) and `validate-schema` check a sample record or the stored data; `space_schema_layers` answers `fields` (`own`, `effective`, `winner`, `hidden`), `unknownFields`, `refusedRounds`.
- **Schemas:** A write reaching several networks answers `layers`; unknown meta keys in a layer or round are named, not refused; a round carries only its changes, applied whole.
- **Server:** New `ythril_schema_refusals_total`, `ythril_schema_rules_invalid`, `ythril_schema_rule_engine_available`, `ythril_schema_violations_recorded_total`, `ythril_webhook_retry_ticks_cut_total`: labels in the Setup API.
- **UI:** The Schema tab gains a Rules editor and **Validate**; record forms mark undeclared keys.
- **MCP:** `save_entity`, `save_chrono` and `save_edge` take `waitForEmbedding`, as REST does.
- **Writes:** `seq` is a record's version: an edit stores a higher one only if its read version is current; over the ceiling `409` `record_version_at_ceiling`, clock before 2005 `503` `positions_clock_unusable`. Every list defaults to landing order.
- **Brain:** Review lists and settles forks: `GET /api/brain/spaces/:id/forks`, `POST …/forks/:forkId/resolve`, MCP `list_forks`, `resolve_fork`, every kind. Keeping a side writes its body onto the parent above both versions, deletes this instance's copy and repoints its edges and links.
- **Brain:** A fork another instance resolved, whose removal this instance's deletion rules decline, stays in Review marked `resolvedElsewhere` for this instance to decide.
- **Brain:** Keeping a version in Review is refused `422` in the schema's own words when a `strict` space's schema refuses its body, and nothing is written; a fork row in the Facts, Entities, Edges and Chrono lists carries a "Fork in Review" marker that opens Review > Forks.
- **Brain:** An entity merge points what named an absorbed entity's fork at its new id, counted in the merge bound; `ythril_unresolved_forks` counts unresolved versions by kind, and the `MERKLE_DIVERGENCE` line says how many await a decision.

### Changed

- **Errors:** The store-failure `503` carries the store's `code`, `codeName` and one retry sentence on REST (writes included), `POST /api/<tool>` and MCP; recall, similar and traverse send `Retry-After` too.
- **Errors:** An unmeetable write concern (`w` above `1` on a standalone) carries `code` and `codeName` and may have applied its write: read before repeating; a sync receiver stops the page. Pool checkouts time out only where `MONGO_URI` has `waitQueueTimeoutMS`.
- **Database:** New `YTHRIL_WRITE_TIMEOUT_MS` (default 30 s per write) and `YTHRIL_HOLD_DEADLINE_MS` (45 s per hold); both refuse `0`. A `MONGO_URI` `timeoutMS` does not apply to them; boot warns once on a `socketTimeoutMS` below the write bound.
- **Database:** Boot logs one INFO line, `MongoDB client options: …`, a changed string takes a restart. An operation in flight when the database stops answering ends with a retryable `503` (`0`: no bound; `loadBalanced`: selection only). The compose healthcheck waits out the first boot.
- **Database:** The first connection retries more kinds of "not up yet"; bad credentials fail at once. A late `mongot` is picked up by a retry; a waiting space stays `building` (`indexWaiting`, `indexWaitingSince` on `GET /api/spaces`).
- **Database:** `indexStatus: "failed"` now means only a build that failed or timed out; an alert on it stops firing on a late service. `INDEX_READY_TIMEOUT_MS` starts when indexes are confirmed. `GET /ready` shares one probe.
- **Database:** A collection's vector index exists only while it holds a record: dropped `SEARCH_INDEX_DROP_DELAY_MS` (`60000`) after its last goes, and at boot for empty ones; search answers empty (`empty: true` in `pipeline-status`).
- **Server:** `space.reload_added` is written after initialisation with its real status. A refused manual reload moves `ythril_config_reload_failed_total` and holds `ythril_config_reload_pending`; a successful reload clears the gauge.
- **Server:** A `links:convert` failure prints `<id>: FAILED (<reason>) | not converted, not marked | file seqs NOT stamped`; the boot summary *"Link conversion FAILED for N space(s)…"* names hung, not-reached and skipped spaces.
- **Server:** A failure is said once per step, space and part in a window; the old per-step lines (*"Candidate prune"*, *"Tombstone prune"*, …) are gone.
- **Server:** New `ythril_housekeeping_space_failures_total`, `ythril_housekeeping_records_failed_total`, `ythril_interval_tick_skipped_total`, `ythril_unknown_write_fields_total` and gauge `ythril_housekeeping_quarantined_spaces` (labels: [Setup API](docs/integration-guide/11-setup-api.md)).
- **Housekeeping:** A repeating job still running skips its next tick; an error escaping a tick logs `<job> failed:`. The retention sweep removes up to 500 records per collection per 5 minutes and keeps this instance's expiry over a peer's update.
- **Records:** Automerge leaves a `merge_too_large` pair open. A conflict plan is `422` on `POST /api/graph_merge`, `409` on the REST merge route.
- **Records:** A merge relinks a hub in one transaction of few bulk writes. An entity delete with `cascadeToken` removes edges 500 per transaction with their tombstones, one `edge.deleted` webhook per edge after its chunk commits.
- **Records:** A bulk write reads a batch once and writes one block per kind; items still see earlier items. An item on an unwritten one names that refusal; a `$ref` key used twice refuses the batch.
- **Records:** A converge that loses a race is decided again against the current record; losing twice is `409` on a create door and an item error in a batch. `save_bulk` declares the `id` of fact and chrono items.
- **Sync:** (breaking) `sinceSeq` answers `400`; riders, the grouped tombstone answer and the import's `counterBehind` are gone; `ythril_seq_horizon_oldest_hold_seconds` is now `ythril_record_position_oldest_hold_seconds`. A mesh push sends only tombstones issued here.
- **Sync:** A fork's id derives from the parent's id, the version it forked at and its whole body. Documents past the 500-per-family cap and records the store refuses count in `rejected`; an older receiver accepts an eleventh fork.
- **Sync:** A link under another id for linked endpoints is `skipped`. A space's Merkle root is not re-read when nothing changed: `GET /api/sync/merkle` and `merkle: true` cycles are far cheaper; root date: `computedAt`.
- **Sync:** Each space gets a `(pos, _id)` index per record collection, built in the background on first start (paging stays tie-safe, slower). Each record stores its delivering peer (`deliveredBy`: local, never sent or shown).
- **Sync:** New `ythril_sync_tombstones_applied_total`, `ythril_sync_tombstones_declined_total` and gauge `ythril_sync_tombstone_rereads_owed`. New `ythril_sync_file_arrivals_total{door,outcome}` counts file arrivals.
- **Sync:** A subscriber that left a pub/sub space gets `423` `space_declined` once; the publisher stops sending it; sync history lists it `declined`, not held. A tombstone of a type the receiver does not know still answers `400`; the sender resends once upgraded.
- **Embedding:** The bundled model runs in a supervised child process: embedding cannot block the server, nor a native fault take it down; it exits after 10 idle minutes.
- **Embedding:** `mem_limit` or a pod memory limit counts both processes. The child holds no secrets. A lost process is replaced after a growing delay; a record killing it three times is `failed`, the crash in its `lastError`.
- **Embedding:** New `ythril_embed_wait_seconds`, `ythril_embed_process_restarts_total`, `ythril_embed_process_state`; `GET /api/admin/pipeline-status` gains `inference` and `state: "down"` on a sticky load failure.
- **Embedding:** A recall query is embedded ahead of queued documents; `embedConcurrency` keeps its defaults (2 bundled, 8 external). A model that cannot load stays failed until it, an offline flag or the process restarts.
- **Embedding:** `POST /api/brain/spaces/:id/reindex` and `space_reindex` record a run and return; it survives a restart. `GET .../reindex-status` and `space_meta` carry `reindexRun: { running, remaining, failed }`: poll until `running` is `false`; recall refuses until every record is rebuilt.
- **Search:** `filter`'s `limit` stays uncapped: a single-space read stops at twice the answer budget and answers `truncated` with `nextSkip`. `recall` and `similar` with `traverse > 0` walk up to 16 result rows together.
- **Search:** Fused results carry `vectorRank` and `lexicalRank` beside `fusedScore`. An answer the size budget cuts carries `budgetBoundBy`.
- **MCP:** `recall`, `similar`, `filter` and `read_spill` take their size parameters from one schema: MCP accepts any `maxBytes` and raises a `maxChars` under 1000 to it. `list_embed_jobs` takes `skip` and returns `transientFailures`.
- **MCP:** Tool calls cache one validator per token reach (64 kept), counted in `ythril_tool_validator_cache_total{result="hit|miss|evict"}`. Delete tools and `move_file` say which peers a deletion reaches.
- **Schemas:** A schema-library type reads as `{ "$ref": "library:<name>", ...definition }` on `GET /api/spaces/:id/meta` and `space_meta`; `resolve=false` returns the stored `{ $ref }` alone.
- **Spaces:** `GET /api/spaces/:id/meta` and `space_meta` keep `stats` and `actualSchema` per space until its records next change. The admin wipe of a space in no network answers `status: "wiped"` beside `deleted`.
- **Spaces:** Deleting or wiping a space shows its outcome and owed retry in the Danger tab, owed changes show on Networks and the Spaces list, and the confirmation says whether it acts at once or opens a vote.
- **Networks:** A closed or democratic network connects every member to a newcomer; entries others propose wait for **Accept** (REST, or MCP `network_introduction_accept`), listed as `introductions`.
- **Networks:** A club is a mesh: members pair directly via `POST /api/sync/networks/:id/pair` and `/pair/confirm`. A deletion or wipe a vote passes is applied as a completed act: retried on failure, the space write-closed and its peer exchange held until done.
- **Networks:** A deletion or wipe the proposer's own yes passes (a club or pub/sub network, or a sole member) is applied at once, answering `200`.
- **Files:** A file's extract returns its converted Markdown whole or in whole paragraphs paging to the end (was cut at 256K characters); its image list says when cut. `GET …/files/extract` takes `read_file`'s budget parameters.
- **Files:** A chunked upload's `202` carries `maxBodyBytes`; a chunk may send `x-expected-sha256` (`422` on a mismatch). A push above a peer's single-body limit goes chunked (was `413`).
- **Files:** A delete tombstones the links this instance wrote from the file and its derived ids, not others'. `read_file` and the extract hold only their window. An unknown extension is `skipped`; a twin with a job in progress is left alone.
<!-- file-act-codes -->
- **Files:** Every refused or failed file act carries one `code`: `path_blocked`, `destination_exists`, `destination_held_after_move`, `confirm_required`, `space_root_refused`, `move_still_owed`, `act_not_recorded`, `file_system_fault`, `space_retired`.
- **Import/Export:** The admin export omits this instance's own state; the import never keeps the replaced copy's stamps or sync base.
- **Import/Export:** The import drops file chunks, face records, byte-describing file keys and a restored file's old `embedding`, and names records restored over a local deletion in `restoredOverTombstone`.
- **UI:** **Settings → Preferences** has a **Date and time** card (**Automatic**, **ISO 8601** or **Day.month.year, 24-hour**; **local time** or **UTC**), kept in this browser.
- **UI:** The Files page says why a rename, delete or new folder was refused; a remedy stays until dismissed and a server fault shows its request id. Sentences name each record kind by its tab (Räume → Spaces, Akta → Pliki).
- **UI:** Settings → Spaces shows a space waiting for search as "Waiting for search service". The Graph view reads every page of `graph_traverse` and says when the walk stopped at its `limit`.
- **Docs:** The hosting guide names `YTHRIL_MONGO_MEM_LIMIT` (default `4g`). Help gains a testing guide. The integration guide's tool tables come from code; an edge's `type` is free text.
- **Backup:** A restore reports, per space, files no longer matching their records (the page, `GET /api/admin/data/restore`, the log), and repairs nothing ([guide](docs/integration-guide/12a-data-management-api.md)).
- **Webhooks:** `ythril_webhook_first_deliveries_lost_total` gains `reason` (`not_stored`, `not_known_stored`), counting every retry-row write; alert on `not_stored`. New `ythril_webhook_probes_total{outcome}`, `ythril_webhooks_failing`; answers carry `nextProbeAt`, `probeAttempts`.

### Fixed

- **Errors:** A write the store could not finish answers `503 retryable`; a timed-out transaction leaves no document locked.
- **Contradictions:** The structured scan found no fact or entity property conflict: the seed had no claims (since July 2026).
- **Sync:** A relay forwards what it pulled; a tombstone-only cycle moves the marks; a relayed tombstone reaches every hop before it is pruned.
- **Sync:** A chrono `type` outside the space's vocabulary is still stored on pull (a push answers `unknownType`). A pull that finds one version under different text forks as a push does.
- **Sync:** Strict-linkage violations are recorded for every landed edge and link, on every door, once per dangling end after a pull or push is whole. A push no longer waits for it; a part-way pull checks what landed.
- **Sync:** A file deletion reaches every peer once: its tombstone is sent once per path once the file is gone, never pruned unsent, and survives a wipe or a peer that sent the bytes first.
- **Sync:** A stalled write cannot stop replication (the write bound ends it): gauge `ythril_record_position_oldest_hold_seconds`, warning `record position held …`.
- **Sync:** A pull counts a file under a decomposed (NFD) name once, touching its bytes in place.
- **Sync:** A driver argument error drops only its own document (`rejected`; a single route `400`). a tombstone `instanceId` blank or over 256 characters is refused.
- **Sync:** A file deleted on one peer is removed on the others at the version it names; one re-created since is kept. An admin restore removes a file description, source, property, tag or mark its backup lacks (`keysRemoved`).
- **Files:** A peer's file, pushed or pulled, is processed by this instance's rules (converted, chunked, media); a new version replaces old passages; a failed record write leaves no new file unless the database was down.
- **Files:** Changed media over a `complete` file is analysed again. A re-upload with metadata takes one seq; a no-op write none. A soft-deleted file keeps no description, vector, chunk or face; its record goes one file retention window after deletion, or stays with no window.
- **Files:** A record ends wholly at one path, a case-only rename moves it, a retried move completes only one it began, a move carries queued jobs.
- **Files:** A deleted file no longer returns from a peer unless re-created; a delete (audited `kind: "directory"` for a tree) takes its derived records and embed jobs, even a running media job's, on every door. A file's id is its canonical path (NFC, no `.` or empty segments); peers reject others.
- **Files:** A media or conversion job writes nothing for a file deleted, moved or wiped mid-run; the TTL sweep removes rows a previous version leaked. A moved file is re-embedded and keeps its cached hash; a deleted one is no longer a near-duplicate, contradiction or fresh recall hit.
- **Files:** New `ythril_file_act_answers_total{code}`, `ythril_file_move_rows_replaced_total{space}`, `ythril_file_move_link_fallback_total`; without hard links a move renames, defeatable by a foreign write.
- **Records:** A small entity merges into a hub of any size; a too-large refusal says *more than* the bound. Two writers can no longer both store an edge under a `functional` label in a `strict` space.
- **Records:** A cascade-removed edge always leaves its tombstone. `graph_traverse` and its REST twin answer whole nodes in hop order with `skip`/`nextSkip`, `remainderDump`, `limitReached`.
- **Schemas:** `GET /api/schema-library` answers `usageCounts`; the dry-run reports checked-of-total per collection.
- **Schemas:** `PATCH` and `schema_update` store `meta.stampSkew` and `whenDuePasses` (one refused, one dropped); a library `PATCH` no longer drops `suppressEmbeddings`, `endpoints` and `functional`.
- **Networks:** Every door opening a vote round answers it as the vote list shows; a joiner past its deadline loses its credential next sweep. A round ends at its deadline unattended; a peer's round past it, past 72 hours or concluded here is never adopted.
- **Housekeeping:** A failing or hung space no longer stops a background job for others. New `YTHRIL_HOUSEKEEPING_OP_TIMEOUT_MS` (default 240 s) ends each database operation. An unresumed reindex retries every few seconds; a dead sweeper's run is taken over at lease expiry.
- **Housekeeping:** A pass ends early when the store does not answer or 3 spaces in a row time out; a timed-out space is skipped 60 s, doubling to 300 s. Duplicate and contradiction scans report a failed lookup, skip a record that keeps failing and page past 500.
- **Server:** Background jobs no longer log under the arming request's id. An unknown tool answers `404`. Own `config.json` writes never reload the instance; no schedule arms once shutdown begins.
- **Database:** Pushed, pulled and store-side bulks write in chunks of at most 99 999 operations and 16 MiB; a duplicate key then a timeout answers `503`, not `400`. The `MONGO_URI` user must be able to list and end its own operations.
- **Database:** A write answered `503` "timed out, retry" can no longer land after the answer (the server's deadline ends it, 500 ms backstop). `POST /api/admin/data/config/test` answers an unreachable host `200` `{ "ok": false, "error": … }`.
- **Backup:** A scheduled backup's failure line reads `Scheduled backup failed: …` (was `… error: …`).
- **Backup:** A restore holds each space until it equals the backup with every index (a failed unique one retries), never lowers its counter, resumes after a crash; peers resend what followed. A migration no longer comes back empty.
- **Media:** A job holds its file by path and is complete only after its file is; ffmpeg stops after 10 minutes, audio at 5, video at 1000 keyframes; a killed job leaves no plaintext; `reprocessSyncedImages` off skips faces on pushed images too.
- **Webhooks:** One subscription's retry backlog no longer delays another's. A failing subscription is probed until it recovers.

### Security

- **Errors:** Every door, the two `sync?wait=true` routes included, answers a store failure with one fixed `503` message; those routes echoed the driver's text (hosts, ports, the store's address).
- **Errors:** An unrecognised driver error answers `500` ("An internal database fault stopped this operation"), not `400` carrying its message; the database's own refusals stay `400`. Logged as `Store-side failure answered 503`.
- **Server:** Values quoted back in answers and stored error text (an embed job's `lastError`, a reindex run's, media job's and webhook delivery's `error`) are bounded and escaped; a refusal names its first five references, ten keys.
- **Spaces:** A write, delete or retry through a proxy space could reach members the token may not write (5.6.x too); personal views replace proxies.
- **Sync:** A planted tombstone blocks no create beyond its own id nor names this instance as issuer; a peer cannot lift a record's version to the ceiling or mark its rows as written here.
- **Sync:** One deletion rule decides every record and file tombstone: the issuer's own, or the direct upstream's on a pub/sub network or a tree, for what it delivered.
- **Sync:** A peer's file tombstone needs its issuer's or the upstream's authority (any admitted peer could); a relayed one keeps its issuer. A held one refuses a later copy only as a record tombstone would; a peer cannot block a path.
- **Sync:** A pull no longer fetches a file past the space quota, stores nothing from a body that is not as declared, and takes back bytes no row names.
- **Search:** No read answers `deliveredBy` or a write guard (`filter` did; `{embedding: 1}` returned every field), and a filter naming one by key or `"$field"` path is refused.
- **UI:** Import conflicts show a type's name as text; a blocked entity delete names what to edit first.

## Earlier releases

- [5.x](changelog/CHANGELOG-5.x.md) — 31 releases
- [4.x](changelog/CHANGELOG-4.x.md) — 6 releases
- [3.x](changelog/CHANGELOG-3.x.md) — 6 releases
- [2.x](changelog/CHANGELOG-2.x.md) — 17 releases
- [1.x](changelog/CHANGELOG-1.x.md) — 10 releases
- [0.x](changelog/CHANGELOG-0.x.md) — 18 releases
