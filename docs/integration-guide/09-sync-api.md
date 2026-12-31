# Notify & Sync APIs

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Notify API

Base path: `/api/notify`

### Send Event (peer-to-peer)

```http
POST /api/notify
```

```json
{
  "networkId": "net-uuid",
  "instanceId": "sender-uuid",
  "event": "sync_available"
}
```

Events: `vote_pending`, `member_departed`, `member_removed`, `space_deletion_pending`, `space_wipe_pending`, `space_rebase_pending`, `meta_change_pending`, `sync_available`, `ping`.

| Event | What a receiver does |
|---|---|
| `sync_available`, `space_deletion_pending`, `space_wipe_pending`, `space_rebase_pending` | Triggers a sync with the sender at once, rather than at its next scheduled cycle. A pending deletion, wipe or RDF rebase is picked up on that pull. |
| `meta_change_pending`, `member_departed`, `member_removed`, `vote_pending`, `ping` | Recorded only; no sync is triggered. A schema change or membership change reaches the receiver at its next scheduled cycle. |

A `change_note` webhook fires once per space the note concerns, and only for a space this instance still carries. A note that names spaces none of which this instance carries fires no webhook. A note about the whole network fires once for each space the network carries here.

`data` is optional and at most **8 KiB** serialised — more is a `400` naming `data`. The receiver keeps the recent
events in memory for `GET /api/notify`, and that store is bounded by bytes as well as by count (500 events, 1 MiB),
oldest out first.

> **`meta_change_pending` was refused until 5.x (`Q-108`).** A space's schema-change round sent it to every member
> and no receiver listed it, so each answered `400` and the sender, which does not read the answer, never knew.

**Response** `204`.

---

### List Events

```http
GET /api/notify?networkId=net-uuid&limit=50&skip=0
```

Newest first. `limit` defaults to 50 and is held to 200; `skip` pages on. The answer says where it stands: `events`,
`count` (rows in this page), `total` (events matching), `limit` (the one that applied), `skip`, `truncated`, and
`nextSkip` exactly when there are more — the same fields every paged list answers with. `maxChars` / `maxBytes` bound
the body as on the search routes. A non-numeric `limit` or `skip` is a `400`, never a default.

---

### Trigger Sync

Two doors, one for each subject. Both need an **instance administrator**.

```http
POST /api/networks/:id/sync            one network
POST /api/networks/peers/:peerId/sync  one peer, across every network it belongs to
Authorization: Bearer <instance-admin token>
```

Both answer the same shape: `{ "ok": true, "status": "triggered", ... }` when fire-and-forget (the request was
accepted; no cycle has ended, so there is no `outcome` and no `members` yet), and with `?wait=true` either
`completed`, `504 timeout` (still running: `ok: false`) or `500 error`. A `504` and a `500` both say what the cycle
had done when the answer was built, and carry no `outcome`, because a cycle that did not finish has none: `members`
(the members whose turn had ended, each with its own `outcome`, the same rows a completed answer lists), `refused` (how
many of those the peer's age ended) and `membersTotal` (how many members the network has, so `1` of `2` reads
differently from `1` of `1`). A cycle that fails on the store is answered as every door answers a store failure —
`503`, `Retry-After` when the store gave a wait, `{ "error": …, "retryable": true, "code": … }` in our words, and the
same `members`, `refused` and `membersTotal` — and never with the database driver's message (it names internal hosts and
ports).

**A completed answer says what the cycle was, once.** `outcome` is the cycle's one verdict, computed from its
members' outcomes by one function and the same word the sync history and `ythril_sync_cycles_total` carry,
whichever door asked: `success` (every member synced), `partial` (some did not), `refused` (only members that are
too old to sync with — nothing was exchanged and nothing failed), `failed` (no member synced) or `interrupted`
(this instance was shutting down; the answer is the `503 shutting_down` below). `ok` is `true` only when
`outcome` is `success`: a cycle that ran and left a member out is `ok: false`, never "ok with errors". A client
treats an `outcome` word it does not know as not-success. `members` lists each member's own part, one entry per
member and network, `{ "networkId", "instanceId", "label", "outcome", "reason" }`:

| member `outcome` | the member's turn | its `reason`, word for word |
|---|---|---|
| `success` | every transfer finished | "every transfer with the peer completed" |
| `catching-up` | a transfer stopped at its page bound; the mark advanced and the next cycle goes on | "the peer answered; a transfer reached the cycle's page bound and continues next cycle" |
| `held-for-room` | a storage limit is reached here or at the peer: what does not fit waits and is offered again every cycle, and `held` names the space and the side that is full ([no room](#no-room-for-what-arrives)) | "the peer answered; some data waits for room, because a storage limit is reached here or at the peer" |
| `records-refused` | the peer answered; it refused some records (counted, never a reason to stop) | "the peer answered and refused some records by its own rules" |
| `not-carried` | the peer declined a space it does not carry or has not accepted yet; its other spaces synced, and `declined` names the space | "the peer answered; it does not carry every space of the network, or has not accepted one yet" |
| `peer-too-old` | the peer answers in the pre-6.0 shape or is below this instance's version floor: nothing was exchanged and no failure was counted against it | "the peer runs a version this one cannot sync with" |
| `local-fault` | THIS instance's own database failed while it landed what the peer sent (or before the peer was asked), or no token is stored for the peer; the peer is not at fault | "this instance's database failed while exchanging with the peer"; "this instance's database is not answering" (the store is down: the members not yet tried are `local-fault` too); "no token is stored for this peer on this instance" |
| `interrupted` | shutdown began; the turn stopped at its next page | "stopped for shutdown" |
| `failed` | the peer did not answer, answered something unusable, or a transfer stopped for a reason on its side | "the peer did not answer, or answered an error" |

`reason` is one of the closed list of sentences of ours in the table's last column, word for word (at most 200
characters each). The database driver's or the peer's own text stays in the log; it names internal hosts and ports
and is never in an answer.

The spaces that were not exchanged stand beside `members`, each list absent when it is empty: `held`,
`[{ "spaceId", "members", "reason" }]`, and `declined`, `[{ "spaceId", "members", "reasons" }]`. `members` holds
instance ids; `reasons` maps an instance id to `not-carried`, `waiting` or `unknown`, and a member without one
left the space ([Held and declined spaces](#held-spaces)).

The HTTP status is the same on both doors, the dedicated route and the generic `POST /api/network_sync`, which
takes it from the tool's result: `200` for `success`, `partial` and `refused` (the cycle ran, and the body says
what happened); `502 sync_failed` when no member synced (the servers behind this one failed); `503
sync_store_failed` when the members that were not too old all failed on this instance's own database (the same
`503` rule as a store failure above, never `502`); `503 shutting_down` (with `members`) once shutdown has begun,
and a trigger that arrives after it is refused the same way before any cycle starts. The MCP tool answers the
same outcome, `members` and `ok`, with `isError` true whenever `ok` is false. A network with no member is
`success`.

`?timeoutMs` (default `30000`, clamped `1000`–`120000`) bounds the WAIT on the network door only. A peer
cycle is already bounded by that peer's own request timeouts, so racing it would report a timeout for
something that cannot hang. A completed peer cycle reports `networksSynced` rather than `synced`, because
one peer can belong to several networks. Every answer names the `wait` it used (`"wait": false` or `true`), and a
waited network answer the `timeoutMs` that bounded it.

The MCP tool `network_sync` takes the same two parameters, `wait` and `timeoutMs`, with the same clamp (a value
outside `1000`–`120000` is held to it, never refused) and the same peer rule (`timeoutMs` is ignored for `peerId`).
**One default differs, on purpose:** `wait` defaults to **`true` on MCP** and **`false` on REST**, because an agent
calling the tool wants what the cycle did and a script or the UI's button wants the answer at once; send `wait`
explicitly and the two doors behave alike. The same tool reached through the generic REST door
(`POST /api/network_sync`) answers as REST does, with the same status for the same cycle. A full MCP cycle (no
`networkId`, no `peerId`) applies `timeoutMs` to each network in turn, so the whole call can take up to `timeoutMs` per
network, and a network still running past it is reported as `timeout`, not stopped; every network is waited for and
reported with its own `members` (one that timed out or failed does not hide the others, and the members it had finished
are kept), and the answer's `outcome` is the verdict over all of them. When a network's cycle failed, the answer says
`status: "error"` with a `failedNetworks` count and, like a timeout, no `outcome`. The same tool on one network answers a
timeout or a failed cycle with `members`, `refused` and `membersTotal`, as the REST doors do, and `isError` is true.

`errors` (REST and the MCP `network_sync` result alike) counts the members whose outcome is `failed` or
`local-fault`; `refused` counts the members whose turn was ended because the peer is too old (it answered in the 5.x shape, or is below the version floor): nothing was exchanged with it and no failure was counted against it (it is shown as too old, `peer-too-old` in `members`). Every waited answer carries it, on every door (the dedicated network door, the peer door, the generic door and MCP, for a network, a peer or all networks), `0` when no member was too old.

The peer id must be an exact `instanceId` of a configured member, as `GET /api/networks` returns — never a
URL and never a label. An id belonging to no network is refused `404`, because an unvalidated value would
become the address this instance connects to.

A peer lives on the networks COLLECTION rather than under one network's id on purpose: a peer can be a
member of several, and the cycle walks all of them.

#### A sync can carry a change note

The network door takes an optional JSON body, so the members BELOW this instance are told what changed:

```json
{ "note": "The Task type gained a `due` date; set it on open tasks.", "spaces": ["projects"] }
```

`note` is markdown, at most 10000 characters; `spaces` names the network's spaces it concerns, by this
instance's ids (omit it for a note about the whole network). A note goes only DOWN — a pub/sub publisher to
its subscribers, a braintree node to its children — so on any other network type, or on an instance with
nobody below it (a subscriber, a leaf), it is refused with **`409`** and the sync does not run. A malformed
body, an undeclared key, or `spaces` without `note` is **`400`**. The answer names the queued note as
`noteId`, whatever became of the cycle.

The note is queued per member and delivered in each member's next exchange, so a member that is offline gets it
when it is back. The network itself drafts a note (`generated: true`) for a schema update it carries and for a
space added to it. MCP: `network_sync` with `networkId`, `note` and `spaces`.

```http
GET /api/networks/:id/change-notes?direction=in&limit=50
```

Instance-admin, like the sync door. Answers `{ networkId, direction, notes }`, newest first. `direction` `in` (default)
is what arrived here, each with `from` (the sending instance), `receivedAt` and the local `spaces`; `out` is what was
written here, with `pendingFor` naming the members it has not reached yet. `limit` 1–200, default 50. A bad value is
`400`; an unknown network is `404`. MCP: `network_change_notes`. Each arrival fires
the `change_note.received` webhook, once per space it concerns (per space the network carries here, for a note
about the whole network) — see [Webhooks](14-duplicates-and-webhooks.md).

> **The `/api/notify/trigger` route is GONE in 5.0.** It took `networkId` or `peerId` in the body and
> delegated to the same code as the two routes above. Move to whichever of them names your subject: the
> body goes into the path, and `?wait=true` and `?timeoutMs` behave exactly as they did. A sync trigger on
> the peer NOTIFICATION channel is what let that route accept any authenticated token until 4.4, because
> the router-wide guard exemption had been written for the notification endpoint beside it.
>
> **One behaviour differs.** The old route answered `200 {status: "triggered"}` for a network that does not
> exist — it fired and forgot before anything looked. Both routes above check their subject first and
> answer `404`, so a stale or mistyped id is a refusal rather than a success you cannot act on.

---

## Sync API

### The peer version floor

Every `/api/sync/*` endpoint refuses a caller whose member record carries a version below
`minPeerVersion`, with **`426 Upgrade Required`** and a body naming both numbers:

```json
{
  "error": "Peer runs 4.4.0, below the minimum of 5.0.0 this network requires. Upgrade the peer to 5.0.0 or later.",
  "minPeerVersion": "5.0.0",
  "peerVersion": "4.4.0"
}
```

**`minPeerVersion` is THIS INSTANCE'S OWN MAJOR at `.0.0`, derived rather than configured.** A 5.x
instance requires 5.0.0; a 6.x instance requires 6.0.0. There is no setting, and the value moves with
the release.

Two reasons, and the first is the one that decided it:

- **Compatibility is not transitive, but a network is.** With a floor a few minors back, a 4.1 instance
  admits 3.2, which admits 2.5 — and records travel the length of that chain even though the ends were
  never compatible. Every hop is inside its own floor and the path is outside all of them. A floor at
  the running major cannot chain, because every member is inside the same breaking boundary.
- **It means what a major already means.** A major is where removals happen, so nothing a major deletes
  can still be needed by a peer, and there is no second number to keep in step with the changelog.

**The cost, stated plainly:** a network cannot be rolled across a major one instance at a time. The
moment one member reaches 4.0, every 3.x member stops syncing data until it is upgraded too. Plan a
major upgrade as one window. Minor and patch upgrades are unaffected and can be rolled in any order.

**A null `version` means one of TWO things, and `belowFloor` is what tells them apart.**

| Stored state | Verdict | Why |
|---|---|---|
| `version` below the floor | refused | it said so |
| `version` present but uncomparable | refused | a claim we cannot compare is not evidence of being current, and it only exists because the peer sent it |
| `version` null, `versionCheckedAt` **set** | refused | it answered and named none, so it predates version reporting |
| `version` null, `versionCheckedAt` **unset** | **not refused** | no exchange has completed, so there is no evidence either way |

The last row is load-bearing rather than a courtesy. A member can be legitimately versionless for ever:
a manually-provisioned peer, or a single-side-configured network, may never complete the gossip exchange
that reports a version. Refusing those stops the data plane permanently. Unreachability is already
counted and surfaced by `consecutiveFailures` (a peer below the floor is not counted there: it is `peer-too-old`), and the floor does not answer a question it has no
evidence for.

So do not infer a verdict from `version` — read `belowFloor`, which is the refusal sentence or `null`.

**A version — and the exchange stamp — are only ever learned from gossip**, so
`POST /api/sync/networks/:networkId/members` is the one endpoint the floor does not guard. The stamp is
written on BOTH directions: when this instance calls a peer and reads its piggybacked self-record, and
when a peer announces itself here. Either alone would leave a push-only or pull-only peer permanently
unjudgeable. That is the floor's input rather than a hole in it: refused
there too, a peer could never report that it had been upgraded. That route lets a below-floor peer
describe ITSELF — `instanceId`, `label`, `url`, `version` — and already refuses any attempt to write
another member's record. No brain document moves through it.

**Only a peer token is checked.** An admin or local token carries no `peerInstanceId`, is not another
instance, and has no version to report — running it through the floor would refuse an operator's own
tooling for being versionless.

**Both directions.** The floor is also applied outbound: a member below it is skipped for the data
plane and the cycle records the reason, so it appears in sync history rather than as a silent
exclusion. Governance is deliberately not gated — a vote round ends at its deadline on its own, and refusing an
ejection vote about a stale peer because the peer is stale is how a network loses the ability to remove
it.

**Reading it from either door — the same three fields, per member, spelled the same way.**
`GET /api/networks`, `GET /api/networks/:id` and the MCP tool `network_peers` all carry `version` (what the
peer last reported, `null` if never), `belowFloor` (the refusal sentence, or `null`) and
`minPeerVersion` (this instance's floor, identical on every row) on each member.

`minPeerVersion` is per-member rather than on an envelope because `network_peers` returns a bare JSON
array by contract, and wrapping it would break every caller that indexes the result. Repeating a
constant per row is that tool's existing idiom — `network`, `networkId` and `networkType` already are —
and it keeps one spelling of the fact across both doors.

Base path: `/api/sync` — used by the sync engine between peers. All endpoints require auth + sync rate limit.

### Route Overview

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/sync/facts` | GET | Page fact changes (`items`, `nextCursor`) |
| `/api/sync/facts/:id` | GET | Fetch one full fact doc |
| `/api/sync/facts` | POST | Upsert one remote fact |
| `/api/sync/entities` | GET | Page entity changes |
| `/api/sync/entities/:id` | GET | Fetch one full entity doc |
| `/api/sync/entities` | POST | Upsert one remote entity |
| `/api/sync/edges` | GET | Page edge changes |
| `/api/sync/edges/:id` | GET | Fetch one full edge doc |
| `/api/sync/edges` | POST | Upsert one remote edge |
| `/api/sync/chrono` | GET | Page chrono changes |
| `/api/sync/chrono/:id` | GET | Fetch one full chrono doc |
| `/api/sync/chrono` | POST | Upsert one remote chrono doc |
| `/api/sync/links` | GET | Page link-record changes |
| `/api/sync/links/:id` | GET | Fetch one full link doc |
| `/api/sync/filemeta` | GET | Page a file's METADATA changes — parents only, never chunks |
| `/api/sync/filemeta/:id` | GET | Fetch one full file metadata doc |
| `/api/sync/batch-upsert` | POST | Bulk upsert facts/entities/chrono/filemeta/edges/links (the order a sender pushes them in) <!-- replicated-family-order --> |
| `/api/sync/tombstones` | GET | Page tombstones, the same stream and answer as the record routes |
| `/api/sync/tombstones` | POST | Apply remote tombstones |
| `/api/sync/manifest` | GET | File manifest diff |
| `/api/sync/file-tombstones` | GET | List file deletion tombstones |
| `/api/sync/file-tombstones` | POST | Apply file deletion tombstones |
| `/api/sync/merkle` | GET | Compute Merkle root |
| `/api/sync/meta` | GET | A space's governed meta (schemas, purpose, notes) for a downstream peer to merge — `?spaceId=&networkId=`; needs `schema: read` on the space |
| `/api/sync/schema-snapshot` | GET | One schema version this instance keeps, by its fingerprint, for a member that holds a record stamped with it — `?spaceId=&networkId=&fp=`; needs `schema: read` on the space |
| `/api/sync/networks/:networkId/members` | GET | Pull gossip member view |
| `/api/sync/networks/:networkId/members` | POST | Push gossip member updates |
| `/api/sync/networks/:networkId/pair` | POST | Club only: open a direct pairing with a member a peer introduced (no credential) |
| `/api/sync/networks/:networkId/pair/confirm` | POST | Club only: the newcomer's call back that completes a pairing |
| `/api/sync/networks/:networkId/votes` | GET | Pull open governance rounds |
| `/api/sync/networks/:networkId/votes/:roundId` | POST | Relay a yes/veto vote |
| `/api/sync/warm` | POST | Pre-sync warm-up (auth/embedding/DB) |

**Link records have no single-record `POST`, and that is deliberate.** They reach a peer through
`batch-upsert`, which is what a sync cycle uses for every family anyway; the per-family `POST` routes are
the older single-record path. A link is a small record of its own — `from`, `to` and the two kinds — so
nothing about it needs a bespoke ingest.

### A file's metadata replicates on its own page

The file metadata routes (`/api/sync/filemeta`), the seq stamp and how a metadata arrival ties with the receiver's row
are on [File Metadata Replication](09a-sync-file-metadata.md); the bytes and their tombstones stay here, under
[File Sync Artifacts](#file-sync-artifacts).

### Held spaces

A space that is still **building its positions** (it carries rows without one, or is being repaired: the one-time work of upgrading to 6.0), or whose stored chrono dates were not read since its start ([upgrading](02b-upgrading.md)), answers every sync route that reads or writes its records with `503`, `Retry-After` and `code: "positions_building"`, which a sync sender treats as held and not as a failure, exactly as it treats `space_held`; the wording a caller reads is the one this section gives and never the store's. A peer's exchange of a space is **held** while a wipe or deletion of that space is being applied on one side. Every data and file route answers `423` with `code: "space_held"` for that space, and a sync sender treats it as held, not as a failure, and retries on its next cycle. `GET /api/sync/meta` and `GET /api/sync/schema-snapshot` are not held: a subscriber still reads a space's schema from its upstream while the space is held. The same `423` reaches a peer's token on the other doors: a body-scoped search (`/api/brain/recall`, `/api/brain/similar`), `POST /api/<tool>` and an MCP tool call that names a held space. A search that names no space leaves the held spaces out of its results instead.

On a pub/sub network, a subscriber that has left a space receives `423` with `code: "space_declined"` once for it. The publisher then stops sending that space to the subscriber until the subscriber announces it again (after a restart it asks once more), and such a space is listed as `declined` in the sync history, not as held.

On every network type, a member that does not carry a space of the network answers the same `423` with a `reason`: `not-carried` (the member does not have the space), or `waiting` (it was announced there and the member's operator has not accepted it yet). Only that space is left out; the member's other spaces sync, the cycle is `partial`, and the space is asked for again once a day. Treat a `reason` you do not know as declined. The rules are in the [sync protocol](../sync-protocol.md#a-declined-space).

### No room for what arrives

What a peer sends is held to the receiver's [storage limits](17-quotas-pagination-oidc.md#storage-quotas), the space's own `maxGiB` and the
instance's. A push route or a peer's upload that has no room answers `507` with `code: "storage_exceeded"` and `limit`, and has stored nothing of the
page or file. A peer's token is not told how much is stored or allowed, so `usedGiB` and `limitGiB` are left out.

- **It waits; it is no failure.** Keep your watermark and send the page again on your next cycle. No member failure is counted, and the member's turn
  reads `held-for-room`. `held` lists the space with the side that is full: "no room here: the space or this instance is at its storage limit" or
  "the member has no room: it is at its storage limit", and `families` names what waits (`files` for the bytes of files).
- **Deletions still arrive**, so a deletion on one side makes room on the other. Other spaces and other families of the space go on.
- **What makes nothing bigger is taken**, also by a full space: a page of records it holds already, a shorter text, a smaller file.
- **Files:** a pull asks before it fetches a body, on the size the manifest declares. After a refused push, only files of at most half that size are
  offered to the peer in the same cycle, so one large file keeps no small ones back.
- **Raising the limit, or deleting something, is all it takes.** What waited arrives by itself in one of the next cycles: after a deletion usually in the
  second, because an arriving page is judged by the last measurement and never waits for a new one.

### Common Query Parameters

| Parameter | Description |
|---|---|
| `spaceId` | Required on space-scoped sync routes. With `networkId`, give the NETWORK's id for the space: an instance that mapped it under another name at join translates it (Q-51) |
| `networkId` | Optional on many pulls, used for policy checks and directional sync |
| `afterPos` | Where a pull starts: a whole number from 0 to 9007199254740991, the position (**not** a seq) after which to read. Anything else answers `400` |
| `cursor` | Continuation cursor for paged pulls: **opaque — echo the `nextCursor` a page returned, unchanged, and never build, decode, compare or edit one.** One that does not decode answers `400`, and so does every older form (the bare-seq first cursor of 5.x included); when present it wins over `afterPos` |
| `sinceSeq` | **Refused with `400`**, whatever else the request carries: this release pages by position, and a seq read as one would start the read in another space of numbers. A client that keeps a constant `sinceSeq` beside the cursor it echoes (a 5.x client does) is refused by the first request |
| `limit` | Page size, from 1 up to the route's maximum (500 on the record routes; on tombstones 5000, the page's total). A value below 1 reads as 1, a value above the maximum as the maximum, and one that is not a number as the route's default |
| `full=true` | Return full docs instead of `_id`/`seq` stubs on list routes |

### Incremental Collection Pull Example

```http
GET /api/sync/facts?spaceId=general&afterPos=0&limit=200&full=true
```

Returns `{ items, nextCursor, through, head, positions: 1 }`. Use `nextCursor` as `cursor` on the next request until `nextCursor` is `null`. `positions: 1` is the mark of this release's answer: a puller that reads an answer without it is talking to a 5.x peer and ends that member's turn. `through` is the position through which the page is **complete** and `head` the settled end of the stream; both are positions of the serving instance, never ids or seqs, and a record carries none on the wire.

**Why the cursor is a position and not a seq.** A record's `seq` is its version (two copies are compared by it, so an edit beats what it replaces), and several records can share one. Where a record **landed on this instance** is its position, a number of this instance's own clock that never repeats for a write made here; the positions of the legacy band (every carried 5.x record keeps its old seq as one) can repeat, because an instance relays records of several authors. The cursor names the last record served in `(position, _id)` order, so the next page continues a run of equal positions; a client that built its own cursor from the last number it saw would skip the rest of one, silently. Treat the order within one position as arbitrary but stable. A listing (`full=false`) is ids and seqs only and carries no tombstone stubs: a deletion is an item of the tombstone route, read under the same mark.

### Single-Document Pull Example

```http
GET /api/sync/entities/:id?spaceId=general
```

Returns `404` when missing. A document read by id carries the same fields as the same document in a page, and a
document no page serves (a file's chunk) is `404` here too.

### Bulk Push Example

```http
POST /api/sync/batch-upsert?spaceId=general&networkId=net-uuid
```

```json
{
  "facts": [ ... ],
  "entities": [ ... ],
  "edges": [ ... ],
  "chrono": [ ... ],
  "links": [ ... ],
  "filemeta": [ ... ],
  "incomplete": [ "entities" ]
}
```

Each array is capped at 500 items; documents past the cap are counted in `rejected` rather than dropped unsaid.

**`incomplete` (optional, best effort) names the target families whose push stopped early earlier in the same cycle.** A sender pushes targets first, and a target family can stop early (a page bound, a `503` from this receiver); the edges and links of that cycle are still pushed, because the push mark is one number per space and leaving them out would let it pass them. The field tells the receiver which targets are still to come, so a reference to one of them is not recorded as a violation for this request: the receiver judges it with the families still to come (`familiesAfter`) joined by these, as the pull does with its own. Only the target families count (`facts`, `entities`, `chrono`, `filemeta`; nothing points at an edge or a link); the array is deduplicated, and the target keys in it are kept even when other entries are not valid: an entry that is not a target family's key (an unknown key, a non-string, an edge or a link) is dropped, and a value that is not an array is dropped whole; either, or a list longer than there are target families, logs one warning in the receiver's log (nothing is counted), and the request is never refused. It suppresses recording for that request only, and the next cycle re-sends what stopped. Only `batch-upsert` carries it; the single-document routes are not used by the engine and do not read it. A receiver that does not know the field ignores it and judges as before (a reference whose target is still coming may then be recorded missing, as it was), so the field is safe in a network of mixed versions.

Response includes per-family counters for all six families:

```json
{ "status": "ok",
  "facts":    { "inserted": 3, "updated": 1, "forked": 0, "skipped": 12, "forkDepthRefused": 0, "invalidFork": 0, "tombstoned": 0, "schemaViolations": 0, "rejected": 0 },
  "entities": { "upserted": 5, "forked": 0, "skipped": 2, "forkDepthRefused": 0, "invalidFork": 0, "tombstoned": 0, "schemaViolations": 0, "rejected": 0 },
  "edges":    { "upserted": 0, "forked": 0, "skipped": 0, "forkDepthRefused": 0, "invalidFork": 0, "tombstoned": 0, "schemaViolations": 0, "duplicateTriplets": 0, "rejected": 0 },
  "chrono":   { "upserted": 0, "forked": 0, "skipped": 0, "forkDepthRefused": 0, "invalidFork": 0, "tombstoned": 0, "schemaViolations": 0, "unknownType": 0, "rejected": 0 },
  "links":    { "upserted": 0, "skipped": 0, "tombstoned": 0, "rejected": 0 },
  "filemeta": { "upserted": 0, "skipped": 0, "rejected": 0 } }
```

Every family that forks (facts, entities, edges and chrono entries) carries `forked`, `forkDepthRefused` and `invalidFork`: an equal-`seq` copy that says something different is kept beside the stored one as a fork row of its own family (`forked`): the copy with the lower body hash is the record and the other is the fork, so `forked` means either that the arriving copy became the fork or that it replaced the record and the stored copy became the fork (the same on both instances, so two peers holding one copy each converge); one past the cap is dropped (`forkDepthRefused`), and a fork row whose `_id` does not derive from its `forkOf`, its `seq` and its body is refused and never stored (`invalidFork`; the single routes answer `400` with `code: "invalid_fork"` and the id). `unverifiable` is **absent when zero** on those four: a fork admitted although its `_id` could not be derived (a legacy fact fork of 5.6.0 or 5.6.1 under its stored parent, or a chrono fork whose content a retention window already redacted). **`links.rejected` also counts a link whose `_id` is not the one its endpoints derive.** A link's id is derived from `from`, `fromKind`, `to` and `toKind` (the same for every instance), and a link under any other id is refused, never stored, and named in the receiver's log; a pull counts it as refused. Send the derived id, or do not send the link: it is not accepted as a second name for a relationship the receiver holds. `filemeta.tombstoned` and `filemeta.converged` are the two counters that are **absent when they are zero**: read a missing one as zero. `tombstoned` counts arrivals a held file tombstone covered; `converged` counts file rows that took their author's `updatedAt` at an equal seq (below), which store nothing and so are neither `upserted` nor `skipped`.

**A file's key is one string, whoever spelled the path.** The canonical key of a path is its Unicode NFC form with `/` separators, no leading slash, no empty or `.` segment, and a `..` that stays inside the space collapsed (`a/x/../b` is `a/b`); this instance keys every file row it writes itself by it, and keys what a peer sends (a manifest entry, a tombstone's path, an upload's `?path=`) by the path as it resolves in the space. A file-metadata document whose `_id` is not that key (`a/../b`, `./b`, `a//b`, a decomposed accented name, or a path that leaves the space) counts in `filemeta.rejected` and is not stored, and the receiver's log names the id: send the path's canonical spelling, which is the key every other door uses. A row an older release stored under another spelling keeps that id and is refused the same way by an upgraded peer; see [Upgrading](02b-upgrading.md).

**The counters count the items you sent, as processing them in order would.** A page carrying one `_id` twice is decided copy by copy (an entity at seq 5 then 6 is `upserted: 2`; a fact at seq 9 then 3 is `inserted: 1, skipped: 1`), and only the highest seq is stored. The single-record routes are the same code with one document, so they decide exactly as the batch does. **A document the receiver refuses is in `rejected` and in no outcome counter**: it is not `skipped`, and the documents sent past a request's cap are in `rejected` too. Two counters are also counted in `rejected` (`forkDepthRefused`, and `unknownType` on chrono); an id a link's endpoints do not derive is in `rejected` alone, and `invalidFork` is not in it.

**A `503` from any push route means the receiver's store could not take the page in time, or the space is building its positions (`code: "positions_building"`), or the space is rebuilding its edge identity index and the page carries or plans a fork edge (`code: "edge_identity_building"`, see below)** — every sync POST (the record and tombstone pages, file tombstones, members, votes, change notes, pairing) answers it alike — a write the bound ended (a lock held elsewhere, a stalled socket), a step-down, a dropped connection. The body carries `retryable: true` and words of the receiver's own, and the response a `Retry-After`; hold your watermark and send the page again. **`503` with `code: "edge_identity_building"` holds the edges family and nothing else.** A space built before 6.0 keeps its full unique edge identity index until the `Edge identity owed` job has built the partial one beside it, confirmed it and dropped the full one (a new or empty space has the partial one from the start). A fork edge shares its subject's five identity fields, so until then the receiver cannot store one: the page that carries it, or whose equal-seq copy would fork, is refused whole, before any of its documents is written, and the facts, entities, chrono entries, links and files of the same space are served as usual. It is held, not failed: the sender keeps the page and offers it again from its mark, and no member failure is counted. A pull from a receiver in that state stops the edges family the same way. **A `500` means a fault that was not one document's and not the store's**, or a seq counter the receiver could not move past what you sent. Re-sending the page is safe and is what the engine does: records that landed come back `skipped`, and a fork that landed comes back as the same fork, because a fork's id is derived from the parent id, the seq and the text. A document the store refuses for what it is (a schema validator, a value it cannot store) is counted in `rejected` and named in the receiver's log, and never fails the page.

**An edge's period travels in its stored form only.** `validFrom` and `validUntil` ([the period an edge holds for](04f-write-semantics.md#the-period-an-edge-holds-for))
are replicated and hashed like the edge's other fields, so two members holding one edge with one period agree in the space hash. On the wire each is
the fixed-width UTC instant `YYYY-MM-DDTHH:mm:ss.sssZ` every writer stores; an edge carrying another spelling (`"2021"`, an offset, no milliseconds),
or a `validFrom` at or after its `validUntil`, is declined, never normalised: it is counted in `edges.rejected`, the reason names the field in the
receiver's log, and the single route answers `400`. Normalising it would store a body the sender's hash does not describe. 7.0.0 is the first
release with these fields, and a 7.0.0 member refuses 6.x peers, so no member of a network it syncs with drops them on arrival: upgrade every
member of a network together.

**`skipped` is benign and `forkDepthRefused` is not — read the second one.** They were one counter until now,
which is the whole reason this paragraph exists.

| counter | what happened | did the record land? |
|---|---|---|
| `skipped` | the receiver already holds that record at the same `seq` or newer | **nothing was lost** — this is ordinary conflict resolution and is by far the common case |
| `forkDepthRefused` | every family that forks (facts, entities, edges, chrono): content diverged at an identical `seq` and the record's fork chain, or its fan-out (10 forks of one parent, those this request creates counted), is already at its cap, so the incoming version was **discarded** | **no — the record is gone** |
| `invalidFork` | every family that forks: a fork row whose `_id` does not derive from its subject, its `seq` and its body (or that is its own fork, or an edge that changed whether it is one), so it was **refused**; it is not counted in `rejected` and a malformed row is never offered again | **no** — subtract it from what you count as delivered |
| `rejected` | every family: the records of this request the receiver refused for any reason (schema, past the 500 cap, a non-string `_id`, an implausible `seq`, a store refusal, fork cap, undeclared chrono type) | **no** — subtract it from what you count as delivered |

**A `200` therefore does not mean every record was applied — read `rejected`.** Every family carries it since
5.5: the records of that family in your request that the receiver neither stored nor already held. That is a
document its `Incoming*` schema refused, one past the 500 cap, an implausible `seq`, a document the receiver's store refused, a fact whose fork chain or fan-out is at its cap
(`forkDepthRefused`, which `rejected` includes), and a chrono entry of a type the space does not declare
(`unknownType`, likewise included). Our own sync engine subtracts it from what it reports as pushed and records
the cycle as `partial`, naming the family and the count — so a push the receiver refused is never shown as
`success`. The peer answered, so this does not count as a failed sync with it and never raises its failure count. It does **not** offer those records again: it advances its watermark regardless, because the receiver
would refuse the identical record on every future cycle and holding the watermark back would stall the space
instead. Both ends log it; the receiver's log names the record ids.

A peer on an older build sends no `rejected`; read `forkDepthRefused` then, and treat a missing field as zero
rather than as an error.

### A duplicate relationship is reported, not an error

An edge's identity is its `(from, to, label, fromKind, toKind)` and its `validFrom` when set — that combination is uniquely indexed — while an
older edge's `_id` may be random. So when two instances create the same relationship independently there is **one relationship under
two ids**, and the receiver cannot store the second without breaking that index.

It answers `200` and says so, rather than failing:

```json
// single-record POST /api/sync/edges
{ "status": "duplicate" }
```

```json
// batch-upsert
{ "edges": { "upserted": 12, "skipped": 3, "tombstoned": 0, "duplicateTriplets": 1 } }
```

**The local copy stands and the incoming one is not applied** — the same rule the pull side uses, so both
directions resolve it identically, and it holds for an UPDATE that would move an edge onto a triplet another id
holds as much as for an insert. The receiver logs the ids. A **link** arriving under another id for endpoints
already linked is that same link: it counts as `skipped`.

**Why this is a 200 and not a 409.** A push that gets a non-2xx stops that collection's transfer and does not
advance its watermark, so the next cycle re-sends the identical batch and hits the identical duplicate. An
error here would not retry — it would stop that channel making progress for as long as the duplicate exists.
Reporting inside a `200` is what lets the rest of the batch land and the cursor move on.

Treat a missing `duplicateTriplets` as zero: a peer on an older build omits it.

### A vector never crosses the wire, and the receiver decides whether to make one (3.7)

Owner's ruling, 2026-09-01. Three things follow from it, and a client that pushes documents needs all three.

**Send no embedding.** No ingest schema declares `embedding` or `embeddingModel`, so if you send them they
are dropped. A vector is derived from the text by one particular model; two instances running different
models — or different versions of one — hold legitimately different vectors for identical content, and
ranking one against the other produces plausible-looking nonsense rather than an error. Facts were the
last type that carried theirs; now none do.

**The same holds when this instance PULLS from you.** A pulled page is accepted by the same rules as a push: every
document is validated against the schema above for its type (a document that fails is refused on its own and the
rest of the page lands), a tombstone this instance holds refuses it, and an equal-seq copy with a different body forks within
the caps, for every kind that forks (facts, entities, edges and chrono entries). A fork is a replicated row that no ordinary
write edits: deleting or expiring the record it forked from deletes it too, and an arriving tombstone for that record removes
the forks held here. The one difference is stated in [Sync Protocol → How a pulled page is stored](../sync-protocol.md#how-a-pulled-page-is-stored):
a chrono `type` outside the vocabulary is stored on pull. Until 4.0 a pull kept the sender's vector — and, more
expensively, the sender's `_expireAt`, which the receiving instance's retention sweep then acted on — and until this
release it validated nothing. Both directions drop the same local-only fields, and the serving side leaves them out
of the page altogether, so a sync page is materially smaller than it was. **And the receiver keeps its own:** a
peer's update of a record no longer erases the receiver's vector (`embedding`), its model (`embeddingModel`), the configuration that made it (`embeddingConfiguration`), `matchedText`, its retention stamps (`_expireAt`, `_contentExpireAt`),
its file sync bases (`syncBase`) or an edge's write guards (`_functionalGuard`, kept only while the edge's `from` and `label` are the stored ones, and `_inverseFunctionalGuard`, kept only while its `to` and `label` are, and `_symmetricGuard`, kept only while its ends, end kinds and `label` are, and `_bothEndsGuard`, kept only while its `from`, `to` and `label` are) — they are carried across the replace, so an update whose embedded text did not change is not
re-embedded and the record stays searchable meanwhile. **Unless the receiver suppresses it:** an arriving record its
own mark, this instance's type schema or this space keeps out of semantic search carries the retention stamps,
`syncBase` and the write guard only, and holds no vector or model afterwards — they described content the receiver no
longer embeds, and the stored `matchedText` would keep removed text findable by lexical search. It is stored with the receiver's own `matchedText` of the content
that arrived instead, built the way a local suppressed write's is, so it stays findable by its words. A file's derived passages lose
their vectors with it. Every arrival is also stamped with the peer that delivered it (`deliveredBy`, local to the receiver and never sent on), which is what the [deletion rule](#tombstones) reads.

**The receiver embeds what it accepts, on its own terms.** Every accepted document is queued for embedding
against the receiving instance's own model, at the moment it is written — by push (batch or single route, a new
entity included) and by pull alike. Nothing has to ask for this and there is no flag for it.

**Upgrading: records pulled by an earlier version were never queued.** A record this instance PULLED from a peer before this
release was stored without an embed job and has no vector here. [`POST /api/spaces/:id/reembed`](06-spaces-api.md#re-embed-backfill)
queues every record of a space that has none, and every record whose text changed while its job could not be queued (an updated record keeps the vector
and the lexical text of its previous content, which "has none" cannot see); run it for each synced space after upgrading. **One call queues only as many records as its `limit`, kind by kind and by `_id` within a kind**, and a space with more answers `truncated: true`: call again until `truncated` is `false`, and wait for the worker to drain what the last call queued (`list_embed_jobs`) before the next, because a call made sooner finds the same first records still without a vector and reports them as queued again, without reaching the rest.

**The receiver's retention applies to what arrives.** A record that carries no retention stamp of this instance
is stamped by this instance's policy (type schema over space), counted from the record's own `createdAt` — so a
record older than the window is due at once and the sweep deletes it through the normal path, which tombstones
it to peers. A stamp this instance already holds is carried, never recomputed. See
[Sync Protocol → Receiver retention](../sync-protocol.md#receiver-retention-applies-to-arrivals).

**Send the suppression mark, and it will be honoured.** `suppressEmbeddings` replicates, on every family whose `Incoming*` schema declares it:
facts, entities, edges, chrono entries and file metadata (a link has no such mark). Its pre-3.1 spelling `excludeFromVectorSearch` replicated too until 4.0 removed it; an ingest
schema no longer declares it, so it is stripped on push like any other unknown field. Suppression resolves `record > schema > space`:
the schema and space tiers are the receiver's own configuration, and the record tier is the mark on the
document. Strip it and the ruling inverts on that record: an entry its author kept out of meaning-ranked
search would enter one on every peer. Absent means "not stated" and falls through to the tiers below, so
omitting the field is correct and `false` is not the same as omitting it.

A suppressed record is not queued at all on arrival, rather than queued and discarded when the job runs. Both
end with no vector; only one of them leaves a queue full of work whose purpose is to be thrown away.

**Three more fields began replicating in the same release**, and each was being silently deleted on push
because zod strips what a schema does not declare:

| Field | On | Why losing it mattered |
|---|---|---|
| `type` | fact | it selects the fact's type schema, so an arriving fact was validated against nothing and missed every type filter |
| `contentRedacted` | chrono | it is what lets a reader tell *"this entry never had a description"* from *"it had one and its retention window lapsed"* |
| `contentRedactedAt` | chrono | when that happened |

None of these was reported by anybody. They were found by deriving one rule from two mechanisms that were
already in the code: **a field the divergence check hashes must replicate.** If it does not, the sender's copy
has the key, the receiver's does not, and the two Merkle roots differ for ever — so a network with
`merkle: true` logs a `MERKLE_DIVERGENCE` warning every cycle for a space where nothing is wrong. A permanent
false alarm teaches an operator to ignore the one signal that means data really is missing.

**The two retention stamps went the other way, and that is now settled.** `_expireAt` and `_contentExpireAt`
are excluded from the hash rather than replicated. They cannot travel — each instance computes its own from its
own policy, and shipping the sender's would let one peer decide when another deletes its data — so before this
release, a network with `merkle: true` logged a `MERKLE_DIVERGENCE` warning every cycle for every space with a
retention policy, when nothing was wrong with any of them.

The marks a lapsed content window leaves behind, `contentRedacted` and `contentRedactedAt`, are the opposite
case and DO replicate and DO get hashed: they say what the record is, not when the instance will act. Excluded,
a redacted entry would hash identically to one that still has its detail — real divergence going unreported.

**`schemaFingerprint` is a third class: it replicates, and it is not hashed.** A record carries the fingerprint of the
schema its writer held it to (6.6.0 and later: facts, entities, edges and chrono entries; a link and a file carry none).
Send it as it is and it is kept, on `batch-upsert`, on a pull and on an admin import alike; the receiver stores the
sender's value and never replaces it with its own, because it is the writer's claim and the receiver does not check it
(checking needs the writer's schema, which the receiver may not hold yet). **A value that is not a fingerprint (64
lowercase hexadecimal characters) is read as absent on every door: the record is stored without a stamp and is never
refused for it.** The stamp is version metadata, not body: two copies of one version that differ only in it are the same
copy, so nothing forks and nothing is replaced over it. A member below 6.6.0 drops the stamp on arrival and forwards the
record without it, so a stamp reaches only members from 6.6.0 on. It is left out of the hash for exactly that reason: an
older member holds the record without it, and an equal-seq copy is never stored over the held one, so a hashed stamp
would keep two roots apart for ever, where nothing is wrong with the record.

### Schema mismatches are reported, never refused

Two instances in one network may declare **different schemas for the same space**. A record the sender
validated against its own rules can therefore break the receiver's — and discarding it is not the receiver's
call, because the sender believes it delivered.

So an ingest **stores the record and hands back what broke the rules.** Both doors report, in the shape each
already uses:

```json
// batch-upsert — a per-type counter, beside inserted/updated/skipped
{ "status": "ok",
  "entities": { "upserted": 5, "skipped": 2, "tombstoned": 0, "schemaViolations": 2 } }
```

```json
// any single-record route — the violations themselves, beside the status
{ "status": "inserted",
  "schemaViolations": [
    { "field": "properties.severity", "value": "catastrophic", "reason": "must be one of: low, medium, high",
      "code": "enum", "params": { "allowedValues": ["low", "medium", "high"] } }
  ] }
```

**`schemaViolations` is absent when there are none**, so a clean ingest returns exactly what it always did and
a present field always means something to look at. A peer on an older build omits it entirely; treat missing
as none.

**What counts is what the arrival *added*.** Recording is done at one site, for the documents that were actually
stored (a forked copy included), and a document is recorded only for what the copy it replaced did not already
carry: a property key already stored is not reported again, a changed bad value is. A space whose `validationMode`
is `off` records only a companion key that breaks the naming rule (what every mode refuses at a write door), and an undeclared property key is a violation in `warn` and `strict` spaces. A single route
answers the document's own rows (at most 20, values kept — they answer the sender about its own document); the batch
answers the count of documents recorded, per family; a document that was stored and then skipped answers none.

**A pull records what a push answers.** The pull has no one to answer, so the cycle's row on
[`GET /api/networks/:id/sync-history`](08-networks-api.md#sync-history) (and MCP `network_sync_history`) carries
`schemaViolations: [{ spaceId, records, top: [{ name, count }] }]` — names and counts only. The log says one line per
space and peer per window, and `ythril_schema_violations_recorded_total{source}` counts the documents
([Prometheus metrics](11-setup-api.md#prometheus-metrics)). **A recorder that fails never stops the write**: the
arrival is stored all the same, the failure is logged once and counted in `ythril_schema_recorder_failures_total`.

**The record landed either way.** This is a report, not a refusal — reconcile the two schemas, or accept the
divergence deliberately.

| the check | what happens |
|---|---|
| a property, tag or type that breaks the space's declared schema | **stored**, and counted or listed |
| a chrono `type` outside both the product's vocabulary and anything the space declares | **`400`, refused** |

The second row is the one exception, and it is not about disagreement: such a record is meaningless to every
reader rather than merely non-conforming, and nothing else in the pipeline would catch it.

### Tombstones

- `GET /api/sync/tombstones?spaceId=general&afterPos=0&limit=1000` is a **page of the same stream as the records**: `{ items, nextCursor, through, head, positions: 1 }`, the answer every record route gives ([above](#incremental-collection-pull-example)). Each item is one tombstone and carries its `type` (`fact`, `entity`, `edge`, `chrono`, `link`: read the types you know and ignore the rest, so a new record kind needs no protocol change). **A deletion is an ordinary transfer, not a rider and not a ceiling.** A tombstone takes a position on the instance that stores it (a deletion issued here, or one a relay received), so a puller that is complete through a position has every deletion at or below it, and a cycle that moved only deletions moves your mark (a cycle used to re-send and re-pull the same tombstones for ever).
  - **One read of every type**: `limit` rows (default 1000, max 5000, **the page's total**) in `(position, _id)` order after the start, below the settled end of the stream. Echo `nextCursor` as `cursor` until it is `null`; the cursor is opaque ([above](#common-query-parameters)). It pages through any number of tombstones at one position: the legacy band of positions (every carried 5.x seq) has ties, because an instance relays tombstones issued by several others, and any member's token may name any seq for what it issues.
  - **`sinceSeq` is refused with `400`**, and so is every older cursor form: the grouped per-type answer, its `sinceSeq` mode and the bare-seq first cursor of 5.x are gone. A 5.x puller is stopped there, by an answer it cannot misread.
  - **A relayed tombstone keeps its issuer's `seq` as its version and is served by this instance's position.** A hop that was already served past the issuer's seq still receives it, and the prune (below) cannot take it before that hop has been served.
- `POST /api/sync/tombstones` accepts `{ tombstones: [...] }`, at most 5000 per request (`400` above), and answers `200 { applied, refused, declined, positions: 1 }`.
  - Each element is checked on its own: one that is malformed (no `type`, a missing field, **an empty or blank `instanceId`**) or whose `seq` is not a non-negative integer (a negative or a fractional one) or is too close to the protocol ceiling for the counter to carry is refused alone, counted in `refused`, and the rest applies. `refused` and `declined` are additive — an older receiver answers `{ applied }` only, and a receiver omits `declined` when it is zero, so read a missing one as zero. A refusal is by shape, so re-sending it changes nothing; advance past it.
  - **`declined` counts the elements the receiver judged it may not apply** (see the authority below). It is a part of `applied`, not an addition to it: `applied` is what passed the shape and `seq` checks. A declined element is not stored and would be declined again, so advance past it as past a refusal; a sender that does read it logs a non-zero count, because on a directional network it means the deletion did not reach a record you expected it to.
  - **A tombstone is stored by a version-guarded write.** One for an id the receiver holds no tombstone for is inserted, with a position of its own. One at a **higher** seq than the held tombstone (a later deletion of the same id) replaces it: the seq, `deletedAt` and a fresh position change, **the stored issuer does not** (a peer's text never changes who issued a deletion, unless the deliverer is itself the issuer). One at the **same or a lower** seq writes nothing, and is counted `ythril_sync_tombstones_applied_total{outcome="already_newer"}`; a duplicate key from a concurrent write of the same id through another door is read the same way, and never fails the page.
  - An element of a `type` the receiver does not know answers `400 { error: 'Invalid tombstone format' }` and nothing of the page is applied: hold your mark and re-send after the receiver upgrades.
  - A tombstone is applied to the space your request names (after the network alias), never to the `spaceId` in its body. **Who may delete what** is one rule with two grounds, and a tombstone needs either. **Your own**: your peer identity delivered it, issued it, and the record is one you authored (or one with no author, which legacy data lacks). **Your upstream's**, on a pub/sub or tree network only: when the receiver's direct upstream — the publisher it subscribes to, or its parent — delivers a tombstone, it deletes the record that this receiver stored as delivered by that upstream, **whoever wrote it**; the receiver stores who delivered each record, and that is what it reads. A receiver's own records are never deletable by its upstream, nor are records that reached it through another peer. A tombstone that meets neither ground is declined and **not stored**, so a forged tombstone cannot block the real author's record either. Symmetrically, a record you push as its author with your own peer token is not refused by a tombstone another instance issued for its id; a record whose author you only claim still is. A tombstone for a record the receiver does not hold is stored and deletes nothing. The full rule, with its cost, is in [Sync Protocol → Tombstone deletion authorisation](../sync-protocol.md#tombstone-deletion-authorisation).
  - **A deletion your peer's retention sweep issues is a deletion:** it applies on the upstream ground to what an upstream relayed, and on the issuer ground to what the sweeping instance wrote.
  - **Which tombstones a mesh peer is sent.** On a closed, democratic or club network a push offers only the tombstones this instance **issued** (a local mark no peer's text can set), never the ones it relayed: the instance that issued a relayed deletion sends it, and a peer that missed it pulls it, because a pull serves every stored tombstone. Braintree and pub/sub push everything, as they push every record, because they relay.
  - A store that could not take the page in time answers a retryable `503`, as every push route does. A space that is still building its positions answers `503 positions_building` ([held spaces](#held-spaces)).

**Mixed versions.** The upstream ground needs no new field on the wire: it is decided from who delivered the page and what the receiver stored. A receiver that predates it applies only the issuer's own ground, so below a publisher or parent on an older build, a deletion of a record the publisher relayed from another author is declined without a trace (it counts as served, and the sender may prune it). An instance that upgrades **re-reads its upstream's tombstones once**, from the beginning and per space, so it picks up what it declined meanwhile, as far as the upstream still holds them ([Upgrading](02b-upgrading.md)); upgrade the root of a tree before the nodes below it. `declined` is read as zero when absent. **A 5.x peer on either side of this route is refused**: its pull answers `400` (`sinceSeq`), and a 6.0 sender that reads a push answer without `positions: 1` ends that member's turn.

**The position you ask from is recorded.** (With `cursor`, the position **before** the cursor's is: everything below it was delivered, and part of the run at it may not have been.) The serving instance stores it as `lastPosServed` for your peer identity, **cut at its own settled end of the stream**, so a puller that sends `afterPos` near 2^53 cannot drive the serving instance's clock toward its ceiling. It prunes tombstones whose position every member has been served past — that is the only retention bound on the collection, because an age-based one would let a long-absent peer resurrect a deleted record. Two consequences for an integrator:

- **Send your real mark, and never a value higher than what you have applied.** Claiming a position you have not reached lets the other side drop tombstones you still need.
  - **And a mark shared across several transfers may only reach where ALL of them are complete.** A cycle that fetches tombstones plus six record routes under one mark must limit its next `afterPos` to the **lowest** `through` among the transfers (the tombstones are one of them). Taking the maximum claims a position a stopped transfer never reached, and a record that landed on the peer between two of your reads then sits behind your mark permanently while every later cycle looks successful.
- **A peer that never pulls tombstones blocks pruning for its spaces** — deliberately, since "has not pulled" and "has caught up" must not look alike.

**A page never gets ahead of a write that has not finished.** Every position-paged route (the six record routes and `tombstones`) serves only positions below the lowest position this instance has taken for a write that has not committed, and `through` and `head` say where that end is. A write takes its position a moment before it stores the record, so without that cap a page could hand you a later position while an earlier one was still being written, and a mark moved to the later position would never come back for the earlier record. A page that seems shorter than expected during heavy writes is the cap holding the rest back for a cycle, not a gap. The push side applies the same cap to what it sends.

**When to move your mark.** Move it to the page's `through`, and to nothing else: a page's `through` is where it is **complete** (the position before the last item's when more follows, because a run of equal positions may continue on the next page; the settled end less one when nothing follows). Never derive a position from an item: a record carries none on the wire. A cycle that stops (an error, the cycle's page cap, a peer that went away) keeps the `through` of the last page it finished. A mark **above the `head` of the page you got back** means the peer's positions went backwards (a restore with the clock set back): forget the mark and read the peer again from 0, skipping what you hold by version; the engine counts it `ythril_sync_position_behind_total{network}`.

**A write that stalls holds the cap for a bounded time, never for good.** Every database operation issued
while a write holds its position is bounded (`YTHRIL_WRITE_TIMEOUT_MS` per operation, `YTHRIL_HOLD_DEADLINE_MS` for the
whole hold — see [Hosting](02-hosting.md)), and the bound ends the write on the server FIRST (its own deadline, with a client backstop 500 ms after it that kills the server operation and sees it gone before answering), so the hold is
released only once the server operation is gone (its own deadline has passed, or the backstop has ended it), and the page serves what committed below it. What you see while one stalls: pages
from that space stop short of the stalled position for at most the hold deadline, then continue. The promise above
still holds throughout, because a hold is released only once its write can no longer land — a transaction whose commit
answer is lost is read back while the hold is still held. On the serving instance the stall shows as the gauge
`ythril_record_position_oldest_hold_seconds` and a `record position held …` line in its log.

### File Sync Artifacts

- `GET /api/sync/manifest?spaceId=general` returns file digest metadata for delta detection. The answer also names `spaceId`, the local id the responder resolved the request to, which a peer uses for the file transfers that follow.
  It also carries **`unreadable`**, the paths the responder could **not look at**, and **`unreadableTruncated`**
  (`{ manifest, unreadable, unreadableTruncated, spaceId }`; both additive, an older responder sends neither). A file
  that the responder could not read is left out of `manifest`, and without this field it would look **absent** there
  to a peer, which would then push its own copy over it. A name is the file's key (NFC, as in `manifest`); a directory
  whose listing failed is named once as its key and a trailing `/` (`d/`) and covers everything under it, a path that only
  shares the text (`dd/`) is not covered. Only failures to **look** are named (a `stat` or a read refused or failed with
  anything but "it cannot exist"): a path that is gone is not, and neither is a file whose bytes were read but cannot be
  decoded (a foreign key, altered bytes), whose peer copy still arrives as a conflict copy. A path the responder keeps to
  itself (a conflict copy, a conversion's sidecar, a retired per-type schema file, a legacy spill) is not named, as it is never
  offered. The list holds at most 1000 paths, sorted; past that it is cut and `unreadableTruncated` is `true`, which
  says a path that is not named may still be one the responder could not look at. `since` narrows `manifest` and never
  `unreadable`. A space whose files root itself cannot be looked at is not an empty manifest: the answer is `500` with
  `code: "file_system_fault"`. **What a peer does with it:** a sender does not push to a path the responder names (nor
  under a named directory), and while the list is cut it pushes nothing for a path the manifest does not carry; its
  own list is used the same way on its side, so a file the peer offers at a path it could not look at is neither
  written nor saved beside the file it holds. A field of the wrong shape, an entry past the longest path a peer may
  name, or a path that leaves the space is ignored.
- `GET /api/sync/file-tombstones?spaceId=general&cursor=<cursor>&since=<ISO>` returns file delete tombstones, each
  `{ _id, spaceId, path, deletedAt, issuer?, rowSeq? }`: `issuer` is the instance whose act deleted the file and
  `rowSeq` the seq of the file record that act deleted, the version it erased (neither carries content, and an older
  server sends neither). **With `cursor` it pages**: one page in order of this server's own position for each
  tombstone, and `{ tombstones, nextCursor }` where `nextCursor` is opaque, echoed back as `cursor`, and `null` on
  the last page. A tombstone that the file here is past is left out, in both modes: one without `rowSeq` whose file was
  created again, one that does not refuse the file whose record stands here with its bytes, and another instance's one
  below the version of a file that was uploaded or moved here
  ([Version](../sync-protocol.md#file-tombstones-who-may-delete-which-version-and-what-is-removed)). So a page can hold
  few tombstones or none while more follow: only `nextCursor: null` is the end. A `cursor` it cannot read answers `400` (`cursor must be a cursor a previous page of this route
  returned`), and an empty one reads as none. A client does not build a cursor beyond the opening one its first
  request carries: the sync engine opens with the start of time, `1970-01-01T00:00:00.000Z`, in the encoded form
  `MTk3MC0wMS0wMVQwMDowMDowMC4wMDBa`, which a server with the paged mode reads as "from the beginning" (an empty
  `cursor` is NOT that, it reads as none and answers the legacy way). After that a client only echoes `nextCursor` ([why it is a position](../sync-protocol.md#lastfiletombstoneackedat--the-same-bound-for-file-tombstones-from-acknowledgement)).
  **Without `cursor` it answers as it always did**, in one answer cut at a fixed ceiling, with no `nextCursor`;
  a client that never sends one cannot read past that ceiling, and a client that gets a full answer with no
  `nextCursor` from an older server should treat it as possibly cut. In both modes a read from the beginning answers `503 positions_building`
  ([Held spaces](#held-spaces)) while a deletion stored by a release before 6.0 has no position yet: ask again a minute later. **The sync engine deliberately omits `since`**: a file tombstone
  carries its original `deletedAt` and can be relayed onward long afterwards, so filtering by it would skip an older
  deletion arriving late and the file would stay. Use it only if you can tolerate that.
- `POST /api/sync/file-tombstones` applies file delete tombstones (`{ spaceId, tombstones: [...] }`), at most as many
  per request as `POST /api/sync/tombstones` takes (`400` above); send them in pages. It answers
  `200 { applied, refused?, declined? }`: `applied` is the elements that passed the shape check, `refused` those
  thrown away for their shape (a path that is not a safe relative path, an id or `deletedAt` that is not valid),
  `declined` those the receiver judged it may not apply under the [deletion authority](../sync-protocol.md#tombstone-deletion-authorisation)
  (part of `applied`). `refused` and `declined` are omitted when zero, so an older receiver's `{ applied }` reads
  alike. **A tombstone is applied only when its authority holds** (the same two grounds as a record's, with the
  file's record as the target) **and only to the version it names**: a file row whose seq is above `rowSeq` is a
  re-creation made after the deletion and is kept. A tombstone without `rowSeq` spares a file its issuer created after `deletedAt`,
  and takes any other file at the path. **A row that arriving bytes created has no author for this purpose**:
  when a peer delivers a file's bytes before its metadata, the receiver's row is a placeholder (seq 0, authored only by
  the peer that delivered the bytes), and the file's origin deleting it is applied, not declined. A row anybody authored
  (metadata at a seq above 0) is protected from another peer's tombstone as before. An element without `issuer` (an older
  peer's) is read as issued by the peer that sent it. An id the receiver already holds is not applied again.
  **A file tombstone does not remove links or edges.** The links a deleted file held and the edges that name it are removed by the
  instance that wrote them, in its own delete, and reach a peer as **link and edge tombstones** through `POST /api/sync/tombstones`
  (types `link` and `edge`), applied under the same
  [deletion authority](../sync-protocol.md#tombstone-deletion-authorisation) as any other. What another instance wrote stays
  with it, so a receiver can hold links and edges that name a file it has deleted until their authors remove them.
  **Your `200` is an acknowledgement, and no more than that.** The sender records the newest position in the pages
  you answered `200` to and eventually drops its own copies below the minimum across all members — so answer `200` only
  once the tombstones are handled, applied or judged: a declined one (a file row somebody authored, never the placeholder
  that arriving bytes created) will be declined again, so the sender may stop sending it, and `{ applied: 0 }` is a valid acknowledgement for a page whose every element was already held. A
  non-2xx or a timeout means the sender keeps its copies, which is the safe direction. (It used to read
  *"durably recorded"*; a receiver that applies a deletion but keeps no copy, because it has no one to pass it on
  to, is correct.)
- **Peer arrivals against a held file tombstone.** An instance that holds a file tombstone for a path does not take
  the erased file back from a peer: metadata whose `seq` is at or below the tombstone's `rowSeq` is counted in
  `filemeta.tombstoned` (a higher `seq` is a newer version and is stored), and **bytes a peer uploads** to
  `POST /api/files/:spaceId` for that path, whose hash is the erased content's, are answered `200 { tombstoned: true }`
  and not stored. Another member's deletion that lets the record of a file in lets its content in too: where the metadata
  stands here and no held tombstone refuses it, the bytes are stored when the peer that delivered the record, or its author,
  uploads them. While its tombstone is held, a file that was deleted on this instance stays deleted, an entry whose bytes had
  not arrived yet included. When its author sends the record again, the entry stands here without its content, and the log
  names such files once. **A delete counts from the moment its bytes are gone, not from its publication**: a delete writes its
  tombstone first and publishes it once the file is removed, and in between it shadows exactly as a published one does —
  by version for metadata, by content hash for bytes, at the metadata writer, the manifest download (re-asked right
  before the bytes are written) and both byte doors. A delete whose file is still there shadows nothing; one whose path
  cannot be looked at is neither: a peer's push there is refused before its body is read (`409 path_unreadable`, which the
  sender remembers per hash and does not resend until the file changes or an hour has passed; a look that fails only after
  that first one is a retryable `503` the sender does not remember) and the manifest download leaves the path for the next cycle. A chunked upload is decided before its target is written, and a peer that promises the whole file's hash (`x-expected-sha256`, below) is asked at its FIRST range, by path and promised hash, so a shadowed file is turned away (`200 { "tombstoned": true }`) before any range is staged; the last range's check of the staged bytes stays the authoritative one. A path a
  peer supplies is resolved before it is looked up (`x/../file` is `file`). A user's own upload is never refused, and a
  tombstone held from before the upgrade carries no `rowSeq` and shadows no metadata. See
  [Files API](05-files-api.md#delete-a-file).
- **A peer's bytes are recorded by one function, whichever door they came through.** The upload door (`POST /api/files/:spaceId`
  with a peer token, single or chunked) and the manifest pull both record an arrival the same way: the row (size and hash,
  the peer as author of a row new here, no seq of its own; the row takes a new local position, never a version, so a relaying
  peer pulling by position is offered the row again and skips it at its equal seq, and bytes identical to what the row records
  write nothing), then the file is processed by THIS instance's own rules (a
  document is queued for conversion, an image, audio or video file for its media pipeline, anything it does not analyse
  is marked `skipped`), and **nothing is announced**: no `file.created` webhook and no live-view event, as for a synced
  record. A changed version replaces the previous version's passages. A peer's metadata in the upload body (`description`, `tags`, `properties`, or `ttlDays` in the query) is refused `400` before anything is staged: it arrives by metadata sync.
  A pull asks for [room](#no-room-for-what-arrives) **before** it fetches a body (on the size the manifest declares), and a pull whose record
  write fails removes the bytes it wrote where no file stood before (it keeps them when the database did not answer) and
  redoes the file next cycle. A file already held whose row names other bytes than the disk's, or that never went through
  processing, is brought up to date, a few per space per cycle. **A file held with no row stays**: when a peer lists the same
  content, the pull asks it for that one row (`GET /api/sync/filemeta/:id`), takes the row over by the rules every arriving
  record meets, and records the bytes where they lie. A peer without a row (`404`) leaves the file as it is.
  `ythril_sync_file_arrivals_total{door,outcome}` counts them ([metrics](11-setup-api.md)).
- **Pushing a file above the receiver's single-body limit goes through the chunked door.** The non-final `202` answer of
  `POST /api/files/:spaceId` with `Content-Range` carries `maxBodyBytes` besides `path` and `received`: the single-body
  limit this door enforces (`maxUploadBodyBytes`), so a sender sizes its ranges under it. A sender may send
  **`x-expected-sha256`**, the SHA-256 (64 hex digits) of the whole file, on any range: the door binds it to the assembly
  and refuses a different one before the rename with `422`, storing nothing and dropping the staged ranges (a malformed
  value is `400`, never read as absent). The sync engine sends it on every range, and remembers a refusal of the bytes
  (`400`/`422` with an `error`) per peer, path and hash, so the same bytes are not sent whole every cycle; they are offered
  again once the peer lists another version of the file, or none any more. A `422` before the
  last range is about ranges of an earlier upload and is not remembered, and neither is a `409` with
  `code: "upload_parts_do_not_fit"`: the ranges the receiver held left a gap or overlapped, it dropped them, and the next sync sends the file anew. **A path that runs through a
  regular file on the receiver answers `409` (`code: "path_blocked"`), not `400`:** that refusal is about the receiver's
  tree, which can change, not about the bytes, so the sender is meant to keep sending them each cycle and not to remember
  a refusal ([Files](05-files-api.md#move--rename)).
- **A pull streams.** The sync engine reads a body through one hash tap into a staged temp file, stopped at the size the
  manifest declared and verified in the stream's last step; the staged file is renamed into place only after the deletion
  re-check and, under the path lock, a re-check that the disk still holds what the pull decided on (otherwise the bytes
  land as a conflict copy). A body that is too long, too short or not the declared hash stores nothing.

### Merkle Consistency Check

```http
GET /api/sync/merkle?spaceId=general&networkId=net-uuid
```

**Response** `200`:

```json
{
  "spaceId": "general",
  "root": "sha256-hex-string",
  "leafCount": 123,
  "computedAt": "2026-04-15T10:00:00.000Z",
  "networkId": "net-uuid"
}
```

Each brain-document leaf hashes the document's **content** (canonical JSON, keys sorted), not just its
`_id`/`seq` — so a mismatch detects tampered content, not only missing or version-skewed documents.

**A root may come from leaves kept since an earlier call.** The instance keeps each collection's leaves while
nothing has written to it, and re-reads only a collection that was written; the file manifest is walked on
every call (unchanged bytes are not re-hashed). A call with no write and no file change in between returns the
stored root as it was, so `computedAt` is when THIS root was computed — not necessarily now. A kept root is the
root a full recompute gives, by construction.

**`heldForRoom: true` says that something a peer sent waits here for [room](#no-room-for-what-arrives)**; the key is absent otherwise. The two roots then
differ although nothing is lost, so a difference is not reported as `MERKLE_DIVERGENCE` while either side has something waiting.

What is excluded follows one rule, worth knowing if you are comparing roots yourself: **a field that is hashed
must replicate, as it is.** The local-only fields are out: `embedding`, `embeddingModel`, `embeddingConfiguration` and `matchedText` are
derived by the local model, so peers running different models legitimately differ, and the retention stamps
(`_expireAt`, `_contentExpireAt`), the sync base (`syncBase`), `deliveredBy` (which peer delivered the record, read by the deletion rule), an edge's write guards (`_functionalGuard`, this instance's lock on a functional label's subject, and `_symmetricGuard`, its lock on a symmetric label's pair of ends, and `_inverseFunctionalGuard`, its lock on an inverse-functional label's object, and `_bothEndsGuard`, its lock on both ends of a label both symmetric and functional) and a file record's `bytesAbsentSince` (the day this instance's disk was first found without the file's bytes, which the absent-bytes sweep reads; a peer's value would count a file it holds as waiting for bytes, and no answer shows it) and a retired file record's `retiredBy` (why this instance retired it when no person deleted it, `bytes-lost`, which its change feed says as `reason`; a live record never carries it) are each instance's own — a peer's value is never adopted,
in either direction, because the sweep that acts on it would then be following another operator's policy.
Also out, and local to this instance: the landing position `pos` and `posAtSeq`, and `writtenHere` (this instance wrote the record's current version; a restore keeps it, an arrival never does). A tombstone's own local fields are `storedVia`, `issuedHere`, `pos` and `posAtSeq`; `pos` is also the one order-only field — a read may order by it and no answer returns it. And `_resolvedElsewhere`, on a fork row only: the decision this instance still owes after another instance resolved its own copy of the fork behind a tombstone this instance declined. It is carried across an ordinary arrival, kept by a restore, dropped from a peer's copy, and never hashed.
And `_converted`, on a typed record whose type marks a property as a quantity: each quantity in the type's usual unit by this instance's UCUM table and its own schema ([languages and quantities](06g-languages-and-quantities.md)). Every write that changes a record's properties or type sets it in the same write, an arrival computes its own from what arrived (a peer's is dropped and the stored copy's is not carried), a backup never carries it, and a local sweep restamps a space when its marks or the table change. It is order-only, like `pos`: no answer returns it and a filter on it is refused. Two members whose usual units differ hold different values and still agree on the space hash.
`spaceId` is out too: it crosses the wire and the receiver rewrites it to its own id for the space, which under a
`spaceMap` alias is not the sender's. And `schemaFingerprint`, the one field that replicates and is not hashed: a record's
stamp is the writer's claim about the schema it held the record to, an older member drops it, and an equal-seq copy never
replaces the held one, so a hashed stamp would never let two members agree (a record stamped differently, or not at all, gives
the same leaf; a changed record still gives another). Everything else is hashed, and everything else crosses the wire — a field
in neither category means two peers can never agree about identical content. File leaves hash the file's
SHA-256, and a file that never leaves an instance — a conflict copy, a retired per-type schema file, a legacy read spill, a
conversion's sidecar — is not hashed at all, record or bytes; nor is a soft-deleted file's row (`deletedAt`, local
audit state). A file's processing status never touches its hashed `updatedAt`. The check is advisory: a root
mismatch is reported as `MERKLE_DIVERGENCE`, it does not block sync. For a file row an old receiver stamped with
its own author, [`file_stamp_report`](06-spaces-api.md) lists the likely ones with the evidence; it repairs nothing.

**Mixed versions:** a root from a version before these rules (which hashed `spaceId`, the instance-local files, a
conversion's sidecar and a soft-deleted row) never equals one from a version after it, so a `merkle: true` network
whose members run both reports `MERKLE_DIVERGENCE` for every space until all of them have upgraded. A file
whose processing stamped `updatedAt` before this release keeps a differing `updatedAt` at an equal seq, and so a
divergence, until its next authored edit. A divergence that persists on `files` after every member has upgraded can be
a row a 4.0–5.5 receiver stamped with its own author: [`file_stamp_report`](06-spaces-api.md) is the command for it.

### Gossip Endpoints

- `GET /api/sync/networks/:networkId/members` returns current member view (sensitive fields stripped). It is answered to an instance administrator, a member peer of the network, the instance above this one in it (a braintree node's declared parent, which the node does not list among its members), and a peer a join round of that network names while the round is open; any other caller — a space-scoped user token, a peer listed in no network or only in others, a joiner voted down — and an unknown network get `403 { "error": "Forbidden" }` (an unknown network was `404`). On a **club** it also answers `removed: [{ instanceId, removedAt }]`, and each member carries `admittedAt`: a club is a mesh (`Q-135`), so every member learns the others from this roster during the gossip it already runs each cycle. A member it does not know becomes an **introduction** here (see `introductions` on [Get Network](08-networks-api.md#get-network)); a removal newer than a member's `admittedAt` removes that member here too and travels on. The later of an admission and a removal wins, wherever it arrives from. Pub/sub and braintree do not mesh by design. Closed and democratic networks mesh on their own votes: a passed join round introduces, the member that admitted this instance introduces, and any other roster entry waits for the operator's OK (`needsApproval`); `removed` is not answered on them, because a passed remove round already removes everywhere (`Q-154`).
- `POST /api/sync/networks/:networkId/pair` `{ instanceId, label, token }` — **no credential**: the caller has none here yet. Sent by the member with the LOWER instance id to one its peers introduced, handing over a token it minted for it. Answered only for an instance this instance's own peers introduced (`403` otherwise, `409` when it is already a member, `404` when the network is not a club here), and the caller is proven by a call back to the address that introduction vouched for — never one the request names. `200 { status: "paired" }` once both sides hold a token for each other; `502` when the call back failed, with why. Rate-limited like the invite handshake.
- `POST /api/sync/networks/:networkId/pair/confirm` `{ instanceId, token }` — that call back, authenticated with the token the opener handed over. Only the exact token minted for that pairing is accepted (`403` otherwise). A failed pairing is retried by the opener after half a minute, the wait doubling on each failure up to five minutes — members learn of a passed join at about the same moment, so a first call refused as not yet introduced is usually a race — and its reason is kept on the introduction.
- `POST /api/sync/networks/:networkId/members` accepts member updates for gossip propagation. The `self` record carries the sender's `signingPublicKey`, which the receiver pins trust-on-first-use for verifying that member's signed votes, and `spaces`, the network's spaces named by their NETWORK ids, plus `spaceNames` (network id → the sender's local name, where they differ; sent only downstream). The receiver uses `spaceNames` from its upstream to record an alias for a space it already holds under the sender's old local name, audited as `network.space_alias.heal`, never for a space it dismissed. It considers `spaces` only from its upstream (publisher, tree parent) and adopts only when the token that joined the network there could have joined each one; the rest wait as pending for its operator, and a same-id local space always waits — see [Networks API → Pending Spaces](08-networks-api.md#pending-spaces) and [Sync Protocol → Gossip phase](../sync-protocol.md#gossip-phase).
- `GET /api/sync/meta?spaceId=&networkId=` returns `{ meta }` — what the network governs of the space, never the server's own counters — under the reach check that admits the space's records **and `schema: read` on the space** (`403 { "code": "schema_rung" }` for a token without it; the token of a peer minted by an invite or a join holds it, a hand-made per-area token a member uses for sync must grant it), but never held (a subscriber reads a held space's schema from its upstream). A peer that names a network and asks for a space this instance declines gets `423 space_declined`, with its `reason` ([Held and declined spaces](#held-spaces)). For a space in several networks it is this instance's own definitions plus the named network's layer only, never another network's (F-39.2). A downstream instance merges it additively each cycle. On a club, closed or democratic network the answer also carries `network`, the network's own part of it (the creator's own definitions and layer; any other member's layer of that network and nothing of its own), and `networkSeeded`, whether the member holds the network's whole schema for the space (6.6.0); an asker marks the space seeded only on `true`, and reads an answer without the key (an older build) as not seeded. A member of such a network asks it of the member it joins through when it joins, and of that member again on a cycle while the space's schema is not seeded there (6.6.0); see [Sync Protocol → Schema phase](../sync-protocol.md#schema-phase-pubsub-and-braintree). **The receiver is a tolerant reader** (5.7.0): it keeps every meta key and type field it knows and names the ones it has never heard of (bounded) on `space_schema_layers` as `unknownFields`, instead of refusing the layer — so the next key a release adds is not this problem again. A known field with a wrong value still refuses the whole meta, as before, and a release before this one refuses a meta carrying `rules` or `stampSkew` whole ([Upgrading](02b-upgrading.md)).
- `GET /api/sync/schema-snapshot?spaceId=&networkId=&fp=` returns `{ fp, text, links, layerOf? }`: the schema version this instance keeps privately under that fingerprint (the canonical text its SHA-256 is; `links` say what a variation of this instance was built from, `layerOf` names the network of a layer's own row), for a member that holds a record stamped with a fingerprint it has no snapshot of. It asks the reach check and `schema: read` through the one check `GET /api/sync/meta` asks, and is never held. Every refusal is coded: `400 bad_fingerprint` (`fp` is not 64 lowercase hex), `423 space_declined` with its `reason` (a peer asks for a space this instance declines, as on `GET /api/sync/meta`), `403` (the token does not reach the space: asked before the space is looked up, so a caller that may not reach a space cannot tell whether it exists), `403 schema_rung` (no `schema: read`), the answer `GET /api/sync/meta` gives for a space this instance does not have (`404` with the sentence `Space '<id>' not found` and no code, or `410 space_retired` for a retired id), `404 unknown_fingerprint` (no such version here: the only `404` that carries a code, because a `404` **without** one reads as "this instance has no such route"), `409 not_shared` (the version was built from a layer of a network the asking member is not in: it is never served, the links of one that is served are cut to the networks the two share, and a version whose provenance this instance does not know is never served on). A caller that is no peer (an admin or local token) shares by reach and is served the row whole. The empty schema's fingerprint is answered from its constant. A receiver verifies the text (it is at most the snapshot cap in bytes, hashes to `fp` and is the canonical text of the schema it parses to) and keeps nothing else; see [Sync Protocol → A snapshot is fetched from the member that sent the record](../sync-protocol.md#a-snapshot-is-fetched-from-the-member-that-sent-the-record). A stamp a record arrives with is its writer's claim and is not checked when it lands.
- `GET /api/sync/networks/:networkId/votes` is answered on the same terms as `…/members` above (administrator, member peer, the instance above this one, open joiner; everyone else `403 { "error": "Forbidden" }`, an unknown network included). It returns the rounds that can still be voted on — open until their deadline — and, for a late joiner, the passed `space_addition` and `meta_change` rounds, which stay served after they concluded; a passed deletion or wipe is served until it is pruned, and only once its act on this instance is complete. A round that expired or was vetoed is not served. A member adopts a served round only while it is still open, with a deadline no later than 72 hours after it opened, and never one whose id it has already concluded (see [Sync Protocol → Gossip phase](../sync-protocol.md#gossip-phase)).
- `POST /api/sync/networks/:networkId/votes/:roundId` relays `{ vote: "yes" | "veto", instanceId, sig?, bsig?, castAt? }`. It is answered to an instance administrator, a member peer of the network or the instance above this one in it; any other caller, an unknown network included, gets `403 { "error": "Forbidden" }` before the round is looked up (a member's unknown round stays `404`). A cast bearing a valid signature is accepted from any relaying peer: `bsig` (Ed25519 over `ythril-vote:v2|network|round|subject|voter|vote|type|spaceId|networkSpaceId|wipeTypes`, checked against THIS instance's copy of the round) when present, otherwise `sig` (over `ythril-vote:v1|network|round|subject|voter|vote`) — and a cast without `bsig` from a voter known to run 5.6.0 or later is refused (see [Signed vote casts](../sync-protocol.md#signed-vote-casts)); an unsigned cast is accepted only directly from its own voter. Returns `403` if the cast is rejected, `404` `Round not found or already concluded` for a round that is not here or has concluded, and `409` `round_expired` naming the deadline for one past it — the sentences of `POST /api/networks/:id/votes/:roundId` ([Cast a Vote](08-networks-api.md#cast-a-vote)), not a `403`. See [Sync Protocol → Signed vote casts](../sync-protocol.md).

If this instance has been ejected from a network, `/api/sync/networks/:networkId/*` returns `401` with `{ "error": "ejected" }`.

### Warm-Up Endpoint

```http
POST /api/sync/warm
```

```json
{ "networkId": "net-uuid", "spaces": ["general"] }
```

Preloads embedding model and collection handles before a full sync cycle. `spaces` names spaces by the
NETWORK's ids, like every sync route; each is resolved to this instance's space, and one the network does not
carry here is ignored. A peer token that is not a member of `networkId` gets the same `404` as a network that
does not exist.

**Response** `200`:

```json
{ "status": "ready" }
```

---
