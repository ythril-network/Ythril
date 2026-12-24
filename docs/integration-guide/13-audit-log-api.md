# Audit Log API

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Audit Log API

Base path: `/api/admin/audit-log` — **requires admin token** on all endpoints.

Ythril maintains an append-only, immutable audit log of every authenticated API operation. The log captures who performed what action, when, on which space, and the resulting HTTP status — providing a full access trail for compliance and security review.

**MCP tool calls are in it, under the same operation names as REST.** An agent calling `save_fact`
produces a `fact.create` entry, exactly as `POST /api/brain/spaces/:id/facts` does — so a query for
"who created this fact" does not have to know which transport was used. The transport is recorded
separately: `method` is `MCP` and `path` is `http:<tool>`. Entries written before 4.0 can also carry
`sse:<tool>` — the SSE transport was removed in that release, so `sse:` is a fact about when an entry was
written, not a transport a client can still use.

A tool that refuses the call is recorded with the status the refusal answers — **422** for a schema refusal of an
edit, **400** for a refused merge or a call refused for its arguments, **403** for a token that may not, **404**, **409**,
**429**, **503** as REST would answer. A tool that FAILS rather than refuses is recorded with the status its failure answers: **500**
for a fault of the server (a stored file that cannot be read, a file-system error, an unexpected exception) and **502** when an
upstream service did not answer. Entries written before this change record these as **400**, which read as "the caller sent something wrong". MCP answers 200 at the transport layer even when the tool errors, so a status
taken from the HTTP response would log every rejected write as a success.

**A call to an audited tool is one row at the status it was answered — success, refusal or failure — whichever way it
ends**, on MCP and on `POST /api/<tool>`, as the REST middleware records every response of a route: a schema or merge
refusal, a record the call names and cannot find, a conflict, a store failure, a fault of the server, a refused act, and
a call turned away before the handler ran (bad arguments, arguments that are not an object, a space that does not exist,
the token's rights, the rate limit). The only filter is `audit.logReads`, which drops **read** tools at every status,
exactly as it drops a REST read: a refused or failed `recall`, `filter` or `read_file` is a row when the log records
reads, and none when it does not. The row names the space the call named, when that space exists (a `write_file` refused `403` to a peer-bound token included); a name that does not
exist is not written to the log. A refusal carries **no change list** — a refused edit changed nothing, and its intended
values would claim that it had. An unknown tool is no operation and writes nothing. A REST route that runs a tool and has
its own audited path (`POST /api/brain/recall`, `/api/brain/similar`, `/api/brain/spaces/:spaceId/traverse`) leaves one row,
under its own path and naming the space its body named: it used to leave a second under `/api/<tool>`. A request such a
route answers without reaching the tool (the rate limit, for one) is the route's row, as before.

Read tools (`query`, `recall`, `traverse`, `list_*`, `read_file`, …) follow the same rule as REST reads —
recorded only when `audit.logReads` is on, whatever status they answered. Three tools record nothing at all and say why in
`server/src/mcp/audit-map.ts`: `help` (returns this instance's own documentation), and `network_peers`
(reads local config, with no REST counterpart that is audited either).

⚠️ **Before 2.2.1, no MCP tool call was audited.** If you are reconstructing a history that crosses that
boundary, the absence of agent writes from earlier entries is not evidence they did not happen.

**Second-factor changes are in it.** `mfa.enable` records enrolment *and* a rotation of the secret;
`mfa.disable` records the second factor being removed from every admin mutation. Checking a code
(`POST /api/mfa/verify`) changes nothing and is deliberately not logged — it is also what a health check
calls repeatedly — with one exception: a wrong code counts toward the second-factor lockout, and the one that
brings a token or an address to its limit writes an `mfa.locked` entry, the only trace of somebody guessing codes
(the route's own `429` carries no token). Both mutations were unaudited before 2.2.1; if you are reconstructing a history that
crosses that boundary, their absence from earlier entries is not evidence they did not happen.

### What changed (`changes`)

Some operations additionally record the field values they altered:

```json
"changes": [
  { "field": "label", "from": "General", "to": "Renamed Workspace" },
  { "field": "strictLinkage", "to": true }
]
```

**Only explicitly allowlisted fields are ever recorded, per operation.** This is deliberate and it is the
opposite of redaction: audit entries are readable by any admin and retained for `retentionDays`, and several
audited routes handle credentials (token create/regenerate, webhook targets and signing secrets, model API
keys). Diffing a request body and stripping known-secret names would mean that forgetting one name writes a
live key into long-lived storage. Listing what *may* be recorded means forgetting one simply omits it.

Consequences worth knowing when reading the log:

- An operation with no allowlist has **no `changes` field at all** — absence means "not recorded", never
  "nothing changed".
- Values are **scalars**. A field whose value is an object or array is skipped rather than serialised.
- `from` absent means the field did not previously exist; `from: null` means it existed and was null.
- A request that **failed** (status ≥ 400) records no changes, because it changed nothing.
- **Both doors record them.** An edit made through an MCP tool carries the same `changes` as the same edit
  through its REST route, and the same `entryId` (the record the call acted on), so filtering by record finds
  both (Q-50).

**A list an act builds itself goes through the same allowlist.** A route that hands over its own `changes` (an export's counts, an import's totals, a fork's resolution), a tool's explicit list and a server act's `changes` (`ttl.expire`, `duplicate.automerge`) are each cut to the fields their operation names, so a field the operation does not name is dropped whoever wrote the list, and an operation with no allowlist records none.

Allowlisted today: space and schema updates, network settings and space additions, token renames, rights, second factor, request quota and expiry,
media levels, backup settings, whether a file delete took a directory tree (`file.delete` records `kind: "directory"`; a
single file's delete records nothing), and the brain record edits (fact, entity, edge, chrono, file metadata, and the
name an entity merge makes unrecoverable). Token creation and webhook operations are excluded by design, since
the interesting value in those payloads is the secret itself.

### Configuration

Add an `audit` block to `config.json`:

```json
{
  "audit": {
    "logReads": false,
    "retentionDays": 90,
    "recordChangeRetentionDays": 14
  }
}
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `logReads` | `boolean` | `false` | When `true`, read operations (recall, query, list, traverse, stats) are also logged. By default only write operations and auth failures are recorded. |
| `retentionDays` | `number` | `90` | Number of days before audit entries are automatically purged by MongoDB's TTL daemon. |
| `recordChangeRetentionDays` | `number` | `14` | Days a **brain record edit's** `changes` payload survives before being redacted. See below. |

#### Why record changes expire sooner than the entries that carry them

An audit entry answers *who changed what, when, and through which route*. For admin and configuration
operations the `changes` payload is part of that answer — a label, a cron schedule, a `requireSignedVotes`
boolean — and it keeps the full `retentionDays`.

For **brain record edits** (`fact.update`, `entity.update`, `edge.update`, `chrono.update`,
`file.meta.update`, `entity.merge`) the payload is different in kind: it contains user content, the old text
of a fact or the previous description of an entity. That is a copy of your data in a second store with
different access rules — any admin can read the audit log, including for spaces their token could not
otherwise reach.

So the payload alone expires early. A background sweep unsets `changes` on those entries once they pass
`recordChangeRetentionDays` and marks them `changesRedacted: true`. **The entry itself is never shortened** —
who edited that fact and when remains answerable for the full retention period. Only "and here is what it
used to say" ages out.

`changesRedacted` exists so a reader can distinguish *"this operation records no changes"* from *"it did, and
they have expired"*. Without it an absent `changes` would quietly imply nothing was ever captured.

> **Upgrading from 2.6.0 or earlier: expect one large redaction, once.** The sweep was pointed at the wrong
> collection name from the release it was introduced in (2.0.0) until 2.6.1, so it matched nothing and this
> window was never enforced — record-edit `changes` kept their content for the full `retentionDays` instead.
> After upgrading, the first sweep redacts everything that had accumulated past the window in a single pass,
> and logs the count. A four-figure number there is the backlog, not a fault.
>
> The sweep now also logs its first pass of each process even when it redacts nothing, naming the collection
> and how many record-edit entries it can see. That line is what makes "working" distinguishable from
> "pointed at nothing" — the two were identical before, because an update against a collection that does not
> exist succeeds and reports zero.

#### What a record edit records

| Operation | Recorded fields |
|---|---|
| `fact.update` | `fact`, `description`, `type`, `tags`, `linkEntities` |
| `entity.update` | `name`, `type`, `description`, `tags` |
| `edge.update` | `label`, `from`, `to`, `weight`, `type`, `validFrom`, `validUntil` |
| `chrono.update` | `title`, `description`, `type`, `status`, `startsAt`, `endsAt`, `tags`, `linkEntities`, `linkFacts` |
| `file.meta.update` | `description`, `tags`, `linkEntities`, `linkFacts`, `linkChronos` |
| `entity.merge` | `absorbedName` (recorded as name → `null`) |

A merge is a deletion wearing an edit's clothes. The entry already carries the survivor's id, and the request
path carries the absorbed one — but an id means nothing once the record it pointed at is gone, so the
absorbed entity's **name** is recorded as it disappears.

**`properties` is never recorded, for any record type.** It is a free-form bag whose keys you choose, so it
is the one field on a record that could hold a pasted credential — and an allowlist cannot vet names it has
never seen.

List-valued fields (`tags`, and the `link*` sets) are recorded as what moved rather than as the whole
list, so re-tagging one fact does not copy forty tags into the log twice:

```json
{ "field": "tags", "added": ["urgent"], "removed": ["draft"] }
```

Reordering a list records nothing — these are compared as sets. A list containing anything other than a
string, number or boolean is dropped entirely rather than partially recorded.

Only **single-record** edits carry changes. `POST /api/brain/spaces/:id/bulk` is a separate operation with
no change allowlist, and records arriving via peer sync never pass through these routes at all — so bulk
paths do not fill the audit log with content.

### Tracked operations

Audit entries are recorded for all write operations and (when `logReads` is enabled) read operations across the API surface, each at the status answered — success, refusal or failure. A request is matched the way the server routes it: in any casing of its path and with or without a trailing slash (`POST /API/brain/spaces/s/facts` is `fact.create`), and whatever the space is called: a space named `files`, `facts`, `entities`, `edges`, `chrono` or `spaces` is recorded under the operation of the route it was asked on, its records export (`rdf.export`) included. The entry's `path` and `spaceId` keep what the caller sent. A `HEAD` is recorded as the `GET` it mirrors, with `method: "HEAD"`; a `HEAD` of an export (`space.export`, `audit.export`, `rdf.export`, `schema.rdf.export`) reads and sends nothing, so its entry counts no documents as written.

| Category | Operations |
|----------|-----------|
| Fact | `fact.create`, `fact.update`, `fact.delete`, `fact.list` |
| Fork | `fork.list` (Review's forks, a read), `fork.resolve` (keeping one side of a fork, any kind: the entry names the fork, and its `changes` record `kind`, `keep`, `parentId`, `forkId`, the `resolvedElsewhere` mark the fork carried, and both bodies, `kept` and `discarded`, as JSON text, so the discarded version survives in the log for as long as audit entries are kept; `POST /api/brain/spaces/:spaceId/forks/:forkId/resolve` and MCP `resolve_fork`) |
| Entity | `entity.create`, `entity.update`, `entity.delete`, `entity.list`, `entity.merge`, `entity.cascade_preview` (a read — it reports what a cascade WOULD remove and removes nothing) |
| Edge | `edge.create`, `edge.update`, `edge.delete`, `edge.list` |
| Link | `link.create`, `link.delete` |
| Chrono | `chrono.create`, `chrono.update`, `chrono.delete`, `chrono.list` |
| Schema conversion | `schema.convert.start` (`POST /api/spaces/:id/schema-convert` and MCP `space_schema_convert`: one entry for each start, its `changes` the `types` it named, as `kind:type` strings in `added`, and the number of `steps`, never the steps' text), `schema.convert.run` (the server's own entry for each run that finishes, no token, path `internal:schema-convert`; `changes` carry the counts `stamped`, `rewritten`, `unconverted`, `moved` and `edgesRestamped`, the `types` as a list and `sources`, the kinds of start the run had; never a record's content), `unconverted.list` (a read of the records a conversion could not convert, recorded only with `logReads`), `unconverted.dismiss` (the entry names the item, and `itemId` is its one change) and `unconverted.dismiss_shown` (the bulk dismissal: `changes` carry the `kind`, `type` and `reason` the caller gave, its `expect` and the number `dismissed`); what each start, run and dismissal does is on [Converting Records](06e-converting-records.md) |
| Bulk | `bulk.write` — one entry for the whole call, not one per record |
| Ingest | `brain.ingest` — one entry for the start of a run; `brain.ingest.status` (a read, recorded only with `logReads`) |
| File | `file.create`, `file.update`, `file.delete`, `file.read`, `file.list`, `file.changes` (a read of the [file change feed](05-files-api.md), REST or `file_changes`; recorded when `logReads` is on, like `file.list`), `file.mkdir`, `file.meta.update`, `file.retry_embedding`, `file.retry_embedding_all`, `file.legacy_spill.sweep` (the instance removing, from one space, the read spills versions before 5.6.0 wrote into it — one entry per space per run that removed any, with no token), `file.retired_schema_file.sweep` (the instance removing, from one space, the per-type schema files `schemas/<space>_<kind>_<type>.json` that 6.5 wrote and 6.6 no longer writes — only files with no record, so an uploaded file at such a path stays; one entry per space per run that removed any, with no token), `file.stray_filemeta.drain` (the instance dropping a space's stray `<space>_filemeta` collection, which a 4.0–5.6.1 pull filled, once it has recovered what it could into the space's files — one entry per space, with no token; the drop cannot be undone), `file.peer_sidecar.retire` (the instance removing from one space the converted and extracted files a peer delivered before they became each instance's own — one entry per space per run that removed any, with no token), `file.move.finish` (the instance finishing a file move whose bytes had moved and whose records had not, which no request retried — one entry per move finished, with no token), `file.leaked_rows.repair` (the instance removing from one space the rows a deleted file left behind — chunk, caption and face rows and links — one entry per space per pass that removed any, with no token), `file.absent_bytes.sweep` (the instance removing from one space the file records whose bytes were gone and whose wait was over, on this instance only, with no tombstone — one entry per space per pass that removed any, with no token; `changes` carries `retiredPaths` (the paths, at most 50), `removed` (how many were removed in all) and `pathsNotListed` (how many removed paths are not in `retiredPaths`, present only when the cap cut the list)) |
| Space | `space.create`, `space.update`, `space.delete`, `space.wipe`, `space.export` (`GET /api/admin/spaces/:spaceId/export`: a copy of a whole space leaving the instance, logged even when `logReads` is off; its `changes` count the records handed out per kind, the schema versions it carried (`schemaSnapshots`) and those it left out as too large for an importer (`schemaSnapshotsOmitted`), and an export the client went away from before its end is written too, once, with `complete: false` and the counts reached), `space.import` (`POST /api/admin/spaces/:spaceId/import`: a space restored from an export body; its `changes` are the totals `inserted`, `updated`, `refused`, `deletedOnRestore` and `due`, the records that landed already past their expiry, which the next sweep deletes; beside them `snapshotsLanded` and `snapshotsRefused`, the schema versions it kept and the elements of `schemaSnapshots` it skipped, and `unreadArraysTotal`, how many array keys of the body it did not read. Counts only: a key's name is in the import's answer and the log, never in the entry), `space.act_completed` (a deletion, wipe, rename or import with no vote, completed after its door answered or with no door at all, and each space's act of a restore; the space named, and the kind in the path `internal:space-act:<kind>:<space>:<act id>`; an import's row carries the same totals in `changes` as `space.import`; a migrate writes none), `space.reload_added` / `space.reload_removed` / `space.reload_kept` (a config reload, by the watcher or `POST /api/admin/reload-config`, that added a space, removed one the file listed in `removeSpaces`, or kept one the file no longer lists; `space.reload_added` is written once the space's initialisation has run and carries its real status, so a space whose init failed is audited with that failure and is initialised again by the next reload, which writes the entry again), `space.reload_duplicate_dropped` (the config file listed the space's id more than once and only the first entry is used, see [Admin API](12-admin-api.md#reload-config); the path ends in where it was met: `load`, `reload`, `save` or `merge`), `space.rename_held` (an interrupted rename that can be neither finished nor undone, see [Spaces API](06-spaces-api.md#rename-a-space); the path ends in the new id), `space.list`, `space.rename`, `space.reorder`, `space.reindex`, `space.rdf.rebuild` (a rebuild of the space's [SPARQL triple index](04j-sparql-api.md#the-triple-index-and-when-a-query-reads-the-records) started, REST `POST /api/brain/spaces/:spaceId/rdf-index/rebuild`, MCP `space_rdf_rebuild` and `POST /api/space_rdf_rebuild`; not `space.reindex`, which re-embeds the records), `space.indexes.rebuild`, `space.embeddings.reembed`, `space.activity.reset`, `space.schema.update`, `space.schema.delete`, `space.schema.validate`, `rdf.export` (the [RDF records export](06f-exports.md), REST and MCP: logged even when `logReads` is off, with the format, the members read, the records, the values left out and the page's cursors, never the data; written once with `complete: false` when the client goes away), `schema.rdf.export` (the RDF schema export, a read: logged when `logReads` is on), `schema.rdf.import` (the [schema from an RDF file](06f-exports.md#rdf-schema-import), REST and MCP: a build its type, property and rule names and counts, a dry run its counts only, a refusal no change), `rdf.import` (the [RDF import](06f-exports.md#rdf-import), REST and MCP: its format, `dryRun`, how it ended and its counts, never a value of the file), `rdf.import.status` (its report read back, a read), `ld.read` (a [Linked Data address](06f-exports.md#record-addresses) read, `GET /ld/...`: a read, logged when `logReads` is on; `spaceId` is the space whose base holds the address, `entryId` the record's id (an agent's, or the schema version's fingerprint), and `changes` hold the kind, the statements answered and whether the pointing half was cut; the entry's `path` is the request path as sent (`/ld/<segment>/<kind>/<id>`, the segment being the one the client used), and no field holds the absolute address) |
| Token | `token.create`, `token.update`, `token.regenerate`, `token.delete`, `token.creator_grant` (the instance giving a token admin of the space it just created — one entry per grant, the token and the space named; a create by a token that already administered the space writes none) |
| MFA | `mfa.enable`, `mfa.disable`, `mfa.locked` (a second-factor lockout that started: the wrong code that brought a token, or a source address, to five in 15 minutes; one entry per lock start, with the token id in `tokenId` and the address in `ip`, status `429`, path `internal:mfa-lock:token` or `internal:mfa-lock:address`; written on `POST /api/mfa/verify` and the exemption door too, which no route rule audits) |
| Webhook | `webhook.create`, `webhook.update`, `webhook.delete`, `webhook.test` |
| Brain | `brain.recall`, `brain.filter`, `brain.similar`, `brain.spill.read` (`GET /api/brain/spills/:id` and MCP `read_spill` — a read, so recorded only with `logReads`; the path names no space), `brain.traverse`, `brain.stats`, `brain.entity_type_stats` (one entity type's count, field fill and ends, `GET /api/spaces/:id/entity-types/:type/stats` and MCP `entity_type_stats`), `brain.retry_embedding`, `brain.events.ticket` (issuing a short-lived ticket for the live event stream), `brain.sparql_query` (a [SPARQL query](04j-sparql-api.md), REST `GET`, `POST` and MCP `sparql_query`: logged even when `logReads` is off, as the RDF export is, with the form, the text's length in bytes, the members read, the records read, the rows answered and the outcome, never the query's text; written once with `complete: false` when the client goes away. A GET carries the text in its URL, which a reverse proxy in front of the instance may log: send queries by POST), `brain.sparql_update` (a [SPARQL Update](04j-sparql-api.md#sparql-update), REST `POST .../sparql/update`, MCP `sparql_update` and `POST /api/sparql_update`: the text's length, the records inserted, converged and deleted, `recordsChanged`, the attempts and the outcome, 0 changed when refused, never the text; written also when the caller goes away) |
| Duplicates | `duplicate.scan`, `duplicate.merge`, `duplicate.dismiss`, `duplicate.reopen` |
| Contradictions | `contradiction.scan`, `contradiction.resolve`, `contradiction.dismiss`, `contradiction.reopen` |
| Conflicts | `conflict.seed`, `conflict.resolve`, `conflict.bulk_resolve`, `conflict.link_violation.delete` |
| Schema library | `schema_library.create`, `schema_library.update`, `schema_library.delete`, `schema_library.publish`, `schema_library.export`, `schema_library.group.apply`, `schema_library.group.namespace.set`, `schema_library.group.namespace.remove`, `schema_library.catalog.add`, `schema_library.catalog.remove` |
| Network | `network.create`, `network.update`, `network.delete`, `network.space.add` (the space list before and after), `network.space_alias.heal` (the instance itself restoring a network space's missing alias from its upstream's announcement — a member that joined before 5.6.0 held a renamed space with no alias for the network's id; one entry per alias, the space named, no token), `network.space.pending` (a space the network proposed, accepted or dismissed: the space list, the pending list and the dismissed list before and after), `space.precedence.update`, `network.join`, `network.join_remote`, `network.join_by_key` (this instance joining a pub/sub by its published key), `network.fork`, `network.vote`, `network.round.expired` (the instance itself concluding a vote round whose deadline passed — an internal `SYNC` entry, one per round, whose path names the network and the round (`internal:round-expiry:<network>:<round>`) and whose `spaceId` is the space the round was about; the record a flood of rounds cannot evict from the newest-50 outcome log on [Vote Outcomes](08-networks-api.md#vote-outcomes)), `network.round.addition_retired` (a held passed addition that a later deletion of the same space retired, so it was never applied; the space named), `network.round.member_admitted` (a passed join that admitted its member here on a gossip pass, a relay or the expiry tick, with no operator request), `network.round.space_act` (a passed deletion or wipe whose act completed here with nobody waiting for it), `space.rdf_rebase` (a passed `space_rebase` round landing here at its deadline: the space's RDF base moved; an internal `SYNC` entry, one per member that lands it, whose path names the network and the round and whose `spaceId` is the space), `space.rdf_rebase_superseded` (a passed `space_rebase` round concluded here without landing, because another round for the same epoch lands instead or the space already holds that epoch; the same shape), `space.rdf_rebase_failed` (a passed `space_rebase` round whose new setting this space's meta cannot hold, concluded here as failed with the base unmoved; the same shape), `network.invite`, `network.member.add`, `network.member.remove`, `network.introduction.accept` (the operator accepting a member a voted network's roster proposed), `network.member.adopt`, `network.member.signing_key`, `network.member.revert_parent`, `network.reparent_self`, **`network.invite.generate`** (an admin producing join material), **`network.member.join`** (the moment another instance becomes a member of a network on this one — the invite handshake's `finalize`), **`network.sync_trigger`** (a sync of every peer in a network), `network.reread` (the operator's full re-read of a network, `POST /api/networks/:id/reread` and MCP `network_reread`; instance-admin with the second factor on REST) and **`peer.sync_trigger`** (a sync of one named peer) |
| Data | `data.backup`, `data.restore.requested` (the request; its acts run after the `202`), `data.restore.report` (a read), `data.restore.abandon`, `data.restore.completed` / `data.restore.abandoned` (one row when the set ends, no token, path `internal:restore:<backupId>:<restoreId>`), `data.migrate.requested`, `data.migrate.report` (a read), `data.migrate.abandon`, `data.migrate.completed` (written into the NEW database's log, the one the instance continues with) / `data.migrate.failed` (written into the database kept; path `internal:migrate:<backupId>:<migrateId>`, never the URI), `data.maintenance.toggle`, `data.backup_config.update`, `data.config.test` |
| Config | `config.reload`, `config.media.update`, `config.media.verify`, `config.embed.update` |
| Personal views | `view.create`, `view.update`, `view.delete`, `view.copy`, `view.claim`, `space.retired_id.purge` — one entry per act, on REST and MCP alike, carrying the owner key and the member count in `view` and **never the view's name or its members**; the recorded `path` is the route pattern (`/api/views/:id`) or `http:<tool>`, never a path that names the view. A `view.copy` row names the owner of the SOURCE view. See [Personal views](06d-personal-views.md) |
| Local agent | `local_agent.bootstrap`, `local_agent.enable_networks` |
| About | `about.logs.ticket` (issuing a short-lived ticket for the live server log) |
| Audit | `audit.export` — taking a copy of the whole record. Logged even when `logReads` is off, and written once (with `complete: false`) when the client goes away before the end |
| Signing key | `signing.rotate` — `POST /api/admin/rotate-signing-key`, replacing the key every peer verifies this instance's signatures with; the entry records the new key's fingerprint and never a key |
| MCP OAuth | `mcp.oauth.consent` — `POST /mcp-oauth/consent`, a client's approval to act with a token's rights: the entry names the approving token (`tokenId`, `tokenLabel`), the client's address, the registered client as its `entryId` and the status the approval ended with (a refused approval is an entry too, with no token when the pasted one was not valid; a peer-bound or schema-library token pasted to approve is refused `403`, and its entry names that token, so the attempt is traceable) |
| Housekeeping | `ttl.expire` (the retention sweep deleting records past their expiry, one entry per space per cycle that deleted any, no token, path `internal:ttl-sweep`; one change per record kind whose `field` is the collection (`facts`, `entities`, `edges`, `chrono`, `files`) and whose `to` is how many it deleted; every such deletion is passed to peers as a tombstone), `duplicate.automerge` (the duplicate scanner absorbing an entity into another under a space's `automerge` rule, one entry per merge that landed, no token, path `internal:dupe-scanner`; the survivor is the entry's `entryId` and the absorbed entity's id is in its `changes` as `{ "field": "absorbed", "from": "<id>", "to": null }`) |
| File stamps | `file.stamps.reported` — one entry for each [`file_stamp_report`](06-spaces-api.md) report that ran, on every door (`POST /api/spaces/:id/file-stamp-report`, `POST /api/file_stamp_report`, the MCP tool), the space named. Like every REST route, the dedicated route also records a refused call under the same operation with its status (`400`, `403`, `404`, `409`, `429`); the tool doors record every run that started, whether it succeeded or failed, and not a call refused before it ran. Query with `status=200` to count reports. Written as an act and not as a read, so it is recorded even when `logReads` is off: the call spends this instance's credentials on every peer holding the space. It is the report's only write |
| Auth | `auth.failed` (invalid or expired tokens on any endpoint) — the one entry no route produces, because a rejected credential is refused before any handler |

**An MCP tool logs the same operation as the REST route it mirrors**, so a filter finds the capability
rather than the door. `similar` was the exception until 4.4: it logged `entity.list` while
`POST /api/brain/similar` logged `brain.find_similar`, so filtering for the latter showed
only REST calls and filtering the former mixed similarity searches into entity listings.

One pair still differs on purpose. `space_meta` logs `space.list`, because `GET /api/spaces/:id/meta`
has no operation of its own for it to agree with.

**A capability with two SUBJECTS is logged under the subject of the call, not under the capability.**
`network_sync` syncs every peer in a network or one named peer, and REST spells those as two routes
because a path has to name its subject. Send `peerId` and the entry is `peer.sync_trigger`, the same
name `POST /api/networks/peers/:peerId/sync` records; omit it and it is `network.sync_trigger`. The
tool used to log the network-wide name for both subjects, so an operator filtering for
`peer.sync_trigger` saw the browser's peer syncs and none of an agent's.

### Query audit log

```http
GET /api/admin/audit-log
Authorization: Bearer <admin-token>
```

All query params are optional:

| Parameter | Type | Description |
|-----------|------|-------------|
| `after` | `string` | ISO-8601 timestamp — entries from this time onward |
| `before` | `string` | ISO-8601 timestamp — entries up to this time |
| `requestId` | `string` | Exact `X-Request-Id` — the one row that request produced. Matched exactly, never as a prefix: a partial match would return somebody else's request while looking like a helpful search. Applies to the export below too |
| `tokenId` | `string` | Filter by token ID |
| `oidcSubject` | `string` | Filter by OIDC subject claim |
| `spaceId` | `string` | Filter by space ID. It matches the `spaceId` field only, so a read made through a personal view (which records `spaces`, not a `spaceId`) is not returned by it; find those by `operation`, `tokenId` or `after`/`before` and read `spaces` |
| `operation` | `string` | Comma-separated operation names (e.g. `fact.create,entity.delete`) |
| `status` | `number` | Filter by HTTP status code |
| `ip` | `string` | Filter by client IP address |
| `limit` | `number` | Results per page (1–1000, default 100) |
| `offset` | `number` | Pagination offset (default 0) |

#### `requestId` joins this row to the server log

Every log line a request's own work produces carries the same `X-Request-Id` the response returned — see
[Correlating a failure with its log line](11-setup-api.md). So an operator holding an id from a bug report can
ask for the audit row *and* grep the log with one value, instead of two searches that cannot be joined.

**An absent `requestId` means the entry was written before the field existed — never that there was no request.**
Every audit entry has a request behind it; that is what the audit log is. The admin UI says so explicitly rather
than rendering a blank, and an integration should do the same.

**An entry no request asked for** — a sweep, an alias heal, the stray file-metadata drop, a vote round concluded at its
deadline, a deletion or wipe a passed vote finished on its own (`network.round.space_act`), a reload by the config file watcher — carries its own `requestId`, `internal-<uuid>`, so it is never absent. An entry the server wrote for
its own work also has `ip: "internal"`, the kind of work in `method` (`SWEEP`, `SYNC`, `CREATE`), `internal:<what>` in `path`, and where it names a record or a change, `entryId` and `changes` like any other (`duplicate.automerge`, `ttl.expire`); a reload that an operator asked for carries that request's address, token label and status instead; one written inside a request (a creator grant) carries that request's id.
Before 5.6.3 these entries carried no `requestId` and read as older than the field.

**Response** `200`:

```json
{
  "entries": [
    {
      "_id": "a1b2c3d4-...",
      "timestamp": "2026-04-12T14:32:10.123Z",
      "requestId": "6f1c2d3e-...",
      "tokenId": "tok_abc123",
      "tokenLabel": "mcp-bridge",
      "authMethod": "pat",
      "oidcSubject": null,
      "ip": "192.168.1.10",
      "method": "POST",
      "path": "/api/brain/spaces/eng-kb/facts",
      "spaceId": "eng-kb",
      "operation": "fact.create",
      "status": 201,
      "entryId": "f7e6d5c4-...",
      "durationMs": 12
    }
  ],
  "total": 1847,
  "hasMore": true
}
```

### Export the whole record (NDJSON)

```http
GET /api/admin/audit-log/export
Authorization: Bearer <admin-token>
X-TOTP-Code: <code>   # required when MFA is enabled
```

The **same filters** as the query above, streamed as [NDJSON](https://ndjson.org) — one entry per line — with **no
row cap**. `limit` and `offset` are ignored. Entries come out **oldest first**, so the file reads like a log and
appending a later export to an earlier one stays in order; the paged endpoint is newest-first, because a screen wants
the recent thing at the top.

This is what answers "produce everything you hold about this subject's activity" in one request rather than a paging
script:

```bash
curl -fsS -H "Authorization: Bearer $TOKEN" -H "X-TOTP-Code: $CODE" \
  "https://ythril.example.com/api/admin/audit-log/export?oidcSubject=user@example.com" \
  -o subject-activity.ndjson

# One JSON object per line, so it can be processed a line at a time however large it is.
wc -l subject-activity.ndjson
```

**Requires the second factor**, not merely an admin token. Paging through the log on screen and taking a copy of the
entire who-did-what record are different acts, and the second is what someone covering their tracks does first — so it
sits behind the same gate as a database backup.

**And it is itself audited**, as `audit.export`. Every other read of this log is exempt, so that reading it does not
write to it on every page of every scroll. The export is the deliberate exception: otherwise the most sensitive read
of the audit log would be the one read it never recorded. It is logged **regardless of** `audit.logReads`.

**A failure mid-stream destroys the connection** instead of ending the response cleanly. The status and the first
bytes are already sent by then, so a graceful end would hand you a well-formed file silently missing entries — for an
audit record the worst possible failure, because it looks complete. Treat a truncated transfer as a failed export and
retry; `curl -f` plus a line count is enough to notice.

### Audit entry fields

| Field | Type | Description |
|-------|------|-------------|
| `_id` | `string` | UUID v4 — unique entry identifier |
| `timestamp` | `string` | ISO-8601 timestamp |
| `tokenId` | `string \| null` | Token ID. A call a guard refused (a missing rung, a space the token does not reach, a second factor) names the token it refused; null for a credential that did not resolve (auth failures) |
| `tokenLabel` | `string \| null` | Human-readable token label |
| `authMethod` | `"pat" \| "oidc" \| null` | Authentication method used |
| `oidcSubject` | `string \| null` | OIDC subject claim when auth method is OIDC |
| `ip` | `string` | Client IP address, or `internal` on an entry for work the server did on its own (see below) |
| `method` | `string` | HTTP method (GET, POST, PUT, PATCH, DELETE); on an `internal` entry, the kind of work: `SWEEP`, `SYNC` or `CREATE` |
| `path` | `string` | Request path; on an `internal` entry, `internal:<what>` (for example `internal:legacy-spill-sweep`) |
| `spaceId` | `string \| null` | Target space (null for non-space operations, and for a read through a personal view, which names `spaces` instead) |
| `spaces` | `string[]` (optional) | Only on a read through a personal view: the member spaces that call actually read. The row's `spaceId` is `null` and `path` carries `@view` in place of the view's id, so the view's name, its owner's own text, is never in the log. Written only when reads are logged (`audit.logReads`) |
| `view` | `{ ownerKey, memberCount }` (optional) | Only on a view lifecycle row (`view.create`, `view.update`, `view.delete`, `view.copy`, `view.claim`, `space.retired_id.purge`): who owns the view (`token:<id>`, `oauth:<clientId>` or `oidc:<issuer>#<sub>`) and how many members it lists |
| `operation` | `string` | Structured event name (see tracked operations) |
| `status` | `number` | HTTP status code of the response |
| `entryId` | `string \| null` | Entry ID when the operation targets a specific document |
| `durationMs` | `number` | Request duration in milliseconds |
| `changes` | `AuditChange[]` | What actually changed — see below. Present only on a successful mutating request that has a recording rule; absent otherwise |

### What `changes` records, and what it deliberately does not

`changes` answers the question the rest of the entry cannot: *"an admin patched the space at 14:02"* does
not say whether they renamed it or turned strict linkage off.

Each element is one of two shapes:

```jsonc
{ "field": "validationMode", "from": "warn", "to": "strict" }   // scalar
{ "field": "tags", "added": ["auth"], "removed": ["draft"] }    // set
```

**It is an allowlist, never a redaction denylist.** Several audited routes handle secrets directly —
token create/regenerate, webhook create/update (target URLs and signing secrets), the media-config
routes (vision / STT / NLI / assist API keys) — and audit entries are queryable by any admin and retained
for `retentionDays`. Diffing a whole body and stripping known-secret names fails in the worst direction:
forget one field and a live key sits in a queryable store until retention expires, with nothing to report
it. Naming the fields that *may* be recorded fails the other way — forget one and the entry simply lacks
it, which is visible and harmless. **An operation with no rule records nothing.** Token, webhook and
provider-config routes are deliberately absent, and a record's free-form `properties` bag is excluded
from every rule because its keys are user-chosen and could hold a pasted credential.

Recorded values are **scalars or primitive lists only**. An allowlisted object would silently ship every
child it later gained.

**Schema changes are summarised, as names.** `space.schema.update`, `space.update` and `schema_library.update` change
nested objects, so the scalars-only rule dropped them entirely and no amount of adding field names could
have recorded them. They are recorded as name-set deltas instead:

```jsonc
{ "field": "typeSchemas.entity", "added": ["adr"], "removed": ["runbook"] }
{ "field": "typeSchemas.entity.service.propertySchemas", "added": ["sla"], "removed": ["tier"] }
{ "field": "typeSchemas.entity.service.rules", "added": ["adult"], "removed": [] }
{ "field": "rules", "added": ["tagged"], "removed": [] }
```

Type names, property **keys** and **rule names** only — never a property's schema, default, enum or naming pattern, nor a
rule's expression or message (an expression names the properties it reads, and a message is whatever its author wrote),
any of which can be example data lifted from real records. **`space.update` says it on every door that edits a schema**
(`PATCH /api/spaces/:id`, `schema_update`, `update_space`), as the `PUT` routes always did; the *after* side is the merged
result, so a type the body did not mention is not recorded as removed. A scalar setting is recorded beside it:
`stampSkew.warnMinutes` (`0` switches the stamp check off) is one of the audited fields of `space.update`. A type that was added or removed outright is not
also itemised property-by-property, and the key list is capped at 25 per field. A schema replacement that
recorded nothing was the gap this closes: the schema decides what the space accepts from then on.

### Data retention

Entries expire automatically after `retentionDays` (default 90). MongoDB's TTL daemon handles the purge — no manual cleanup required.

### Admin UI

**Settings → Logs** provides a searchable, filterable view of the audit trail with:

- Date range, operation, space, status, and IP filters
- Paginated table with colour-coded status badges
- Click-to-detail modal for full entry JSON
- JSON and CSV export

---
