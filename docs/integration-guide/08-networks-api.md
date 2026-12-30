# Networks API

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Who may call what

Since F-34 a token below instance admin acts on a network through the **`networks`** rung it holds on the spaces the network carries — on **every** one of them ([Tokens API → the `networks` area](07-tokens-api.md#what-a-right-grants)).

| route | needs, on every space the network carries |
|---|---|
| `GET /api/networks` | `read` — the list holds only the networks you may see |
| `GET /api/networks/:id` | `read` — otherwise `404`, never `403` |
| `POST /api/networks` | `write` — the membership is recorded as yours |
| `PATCH /api/networks/:id` | `admin` — the settings are shared by every space |
| `DELETE /api/networks/:id` | `write` for a membership you established, `admin` for anyone's (or one with no recorded establisher) |
| `POST /api/networks/:id/spaces` | `admin` on every space it already carries, and `write` on the space being added — or administering each of them. On club, closed and democratic networks it opens a vote |
| `POST /api/networks/join-remote` | `write` on every existing local space the join maps to; a space it would create needs `createSpaces` and a floor of `write` too, and the joining token becomes the administrator of each space the join creates. A token that may join no network at all is refused (`403`) before the inviter is called; any other is checked after the handshake's apply and before finalize — refused, nothing is written and the handshake expires. A join that carries no space at all is refused (`403`) to every token below instance admin: a rung is held on spaces, and the network it would leave behind would have none |

**A network that carries no space is the instance admin's alone.** "The rung on every space it carries" is true of an empty list for nobody below instance admin, so a network emptied of its last space (taking a space out of a network leaves the network in the configuration) is not in `GET /api/networks` or `network_peers` for any other token, and every route above answers `404` for it, never `403`. The instance administrator still sees it, changes it, adds a space to it and leaves it, which is how an operator tidies one up; leaving it is theirs too, because granting it to every token with a rights matrix would restore the "empty means everyone" reading. A re-apply of an earlier join whose spaces were all filtered out by an older peer is not refused for that reason.

**A space admin needs no Networks column for its own spaces** (F-37). A token that administers every space an act touches may create a network carrying them, join one mapped onto them (onto a NEW space too, when it also holds `createSpaces`), see the network, and generate its invite (`POST /api/invite/generate`, `POST /api/networks/:id/invite`) — which is what makes a network it created joinable. A space it does not administer still needs the column, and the refusal names it.

Everything else on this router — members, signing keys, topology (including a reparent invite), votes, vote outcomes, sync, sync history and the re-read — acts on the network as a whole and stays **instance-admin**. Invites do too, except for the space admin above. MCP `network_peers` lists the peers of the networks you may see, through the same filter as `GET /api/networks`.

**On MCP** (F-36): `network_get`, `network_create`, `network_update`, `network_leave` and `network_add_space` are the same acts as `GET /api/networks/:id`, `POST /api/networks`, `PATCH /api/networks/:id`, `DELETE /api/networks/:id` and `POST /api/networks/:id/spaces` — same parameters (the network is `id`), the same rights, the same refusal sentences and the same body. `network_votes`, `network_vote`, `network_vote_outcomes` and `network_sync_history` are `GET /api/networks/:id/votes`, `POST /api/networks/:id/votes/:roundId`, `GET /api/networks/:id/vote-outcomes` and `GET /api/networks/:id/sync-history`, instance-admin on both doors. `network_invite` and `network_fork` are `POST /api/networks/:id/invite` (instance admin, or administering every space) and `POST /api/networks/:id/fork` (instance admin). `network_join_remote` is `POST /api/networks/join-remote` — the same handshake, the same Networks rung checked between apply and finalize, and an inviter's refusal relayed with its own sentence. `network_member_add` and `network_member_remove` are `POST /api/networks/:id/members` and `DELETE /api/networks/:id/members/:instanceId`, instance-admin on both doors, with the same vote-or-direct answer per network type. `network_introduction_accept` is `POST /api/networks/:id/introductions/:instanceId/accept`, instance-admin on both doors. `network_member_admit` is `POST /api/networks/:id/join` (the inviter's half of a join by invite key), `network_member_signing_key` is `PUT /api/networks/:id/members/:instanceId/signing-key`, and `network_reparent_self`, `network_member_adopt` and `network_member_revert_parent` are the three braintree topology routes — all instance-admin on both doors. Every network route now has its tool.

## Networks API

Base path: `/api/networks` — requires `admin` token.

### List Networks

```http
GET /api/networks
```

**Response** `200`:

```json
{
  "networks": [
    {
      "id": "net-uuid",
      "label": "Team Sync",
      "type": "closed",
      "spaces": ["general"],
      "members": [
        {
          "instanceId": "peer-uuid",
          "label": "Peer Brain",
          "url": "https://peer.example.com",
          "direction": "both"
        }
      ]
    }
  ]
}
```

---

### Get Network

```http
GET /api/networks/:id
```

Returns one network object (same shape as entries in `GET /api/networks`).

**Response** `200` on success, `404` when the network does not exist or you may not see it.

**A network body carries no vote round and no credential hash.** It carries `ownYesCarries`, true when this instance's own yes passes a round on this network without another member's vote. It carries `owedSpaceActs`, the space changes this instance has decided and not yet finished; it is shown to instance administrators only. — on `GET /api/networks`, `GET /api/networks/:id` and
`network_get` alike. Open rounds are read on [`GET /api/networks/:id/votes`](#list-open-vote-rounds) and how rounds ended
on [`GET /api/networks/:id/vote-outcomes`](#vote-outcomes); `pendingRounds` is no longer a field of the network, and nothing
on it, or on a member, ends in `Hash`.

**A member is shown by an allow list per audience, never by subtraction** (6.0). The network views (`GET /api/networks`, `GET /api/networks/:id`, `network_get`) show a member's identity and topology (`instanceId`, `label`, `url`, `direction`, `parentInstanceId`, `originalParentInstanceId`, `children`, `signingPublicKey`, `version`, `versionCheckedAt`, `admittedAt`, `introducedBy`), its status (`lastSyncAt`, `consecutiveFailures`, `consecutiveLocalFaults`, `declinedSpaces`, and `declineReasons`: per declined space that gave one, `{ reason, since, askedAt? }`) and the computed `belowFloor` and `minPeerVersion`. **They carry no per-space mark** (the positions this instance has read from the member, sent to it and served it, the frozen 5.6 `lastSeq*` marks, the file-deletion acknowledgements, the re-read cursors and state) and no `lastSyncAtBy6`: those are this instance's bookkeeping about a peer, and every one that earlier builds returned is gone from the answer. The member list a joiner receives, the roster `GET /api/sync/networks/:id/members` serves a peer and the candidate a join round carries are identity and topology only. A member key nobody listed is not shown. `consecutiveFailures` counts the cycles in a row in which the PEER did not answer (it resets on a cycle in which the peer answered with a sync, whatever this instance then failed to do; a peer too old to sync with neither raises nor resets it); `consecutiveLocalFaults` counts the cycles in a row in which THIS instance's own database failed while it landed what the peer sent. It is stored with the member in `config.json` (written soon after each cycle, so a crash can lose a count) and survives a restart; it resets on a cycle with no local fault, except that an interrupted turn does not reset it and a member skipped because the store is not answering is a local fault of the cycle without moving its own counter; absent or `0` is none.

**An instance administrator also reads two fields, always present:** `rereadOwed`, the full re-reads this instance still has to run ([Re-read a Network](#re-read-a-network-d-20)), one `{ instanceId, space, state }` per member and space with `state` `owed` or `catching` (an empty array when none), and `spaceRecordCounts`, `{ <spaceId>: n }` over the network's spaces, an estimate of the records each holds (read from the collections' metadata, not counted) from which a client estimates a re-read's duration. A token that may only read the network sees neither, as with `owedSpaceActs`.

**`myRole` says what THIS instance is in the network** (F-38.1), and which members that role acts on — each list
holds instance ids into `members`:

| type | `role` | `members` | also |
|---|---|---|---|
| `pubsub` | `publisher` | its subscribers | |
| `pubsub` | `subscriber` | empty | `publisher` |
| `club` | `organiser` (it created the network) or `member` | its peers | |
| `closed`, `democratic` | `member` | its peers | |
| `braintree` | `root`, `node` or `leaf` | everything below it | `pathToRoot` (parent first), `subtree` |

A club network stored before 5.2 has no record of which instance created it and reads as `member`. MCP
`network_get` returns the same field.

**On a club, and on a closed or democratic network, `introductions` lists members this instance has not paired with yet**
(`Q-135`): `{ instanceId, label, url, introducedBy, introducedAt, admittedAt?, lastAttemptAt?, lastError? }`. A
club is a mesh: every member learns the others from its peers' rosters each sync cycle and pairs with them
directly, so records keep flowing between members when the organiser is down. Absent when nothing is pending;
`lastError` says why the last attempt failed. A member admitted before 5.6.1 carries no `admittedAt`. MCP
`network_get` returns the same field.

**On a closed or democratic network the vote is the authority, not a roster** (`Q-154`): an admitted instance
votes, so one member's roster must not admit one. A **passed join round** introduces its subject on every member
that concludes it, and the **member that admitted this instance** (`admittedVia`, recorded at join) introduces
without an OK — that is how a newcomer learns the members voted in before it. Any other roster entry carries
`needsApproval: true` and pairs with nothing until this instance's operator accepts it:

```http
POST /api/networks/:id/introductions/:instanceId/accept
```

`200 { "status": "accepted", "instanceId" }`, or `404` when nothing of that id is waiting. Instance-admin; MCP
`network_introduction_accept`. This is how a voted network whose members were admitted before 5.6.1 — its join
rounds long pruned — connects every member. A voted network does not apply a roster's removals: a passed remove
round already removes on every member.

---

### Create a Network

```http
POST /api/networks
```

```json
{
  "label": "Team Sync",
  "type": "closed",
  "spaces": ["general"],
  "votingDeadlineHours": 24,
  "syncSchedule": "*/5 * * * *",
  "requireSignedVotes": false
}
```

**Network types**: `closed` (unanimous vote), `democratic` (majority), `club` (proposer only), `braintree` (tree hierarchy), `pubsub` (auto-join publisher/subscriber, push-only; only the publisher's cast decides a round, and a subscriber's schema edit stays on the subscriber and opens no round). A club or pub/sub network admits and removes members directly and never opens a join or removal round (a pub/sub network adds spaces directly, so it opens no space-addition round either); one a peer serves is refused (`Q-968`).

**`votingDeadlineHours`** (optional, 1–72, default 24): how long a vote round on this network stays open. A round is open until its deadline and never after it: it is not listed as open, a cast on it is refused naming the deadline, and the round is concluded as expired (kept, with how it ended, on [Vote Outcomes](#vote-outcomes)).

**`merkle`** (optional, boolean): when `true` the members compare a space's hash (its Merkle root) to see whether they hold the same records. **`myParentInstanceId`** (optional, `braintree` only): this instance's parent in the tree; omit it and this instance is the root. On MCP both are `network_create` arguments.

**`requireSignedVotes`** (optional, default `false`): when `true`, governance vote casts must carry a valid Ed25519 signature from the voting member (strict mode). Leave it off until every member has synced at least once so their signing keys are published; then enable it (also settable via `PATCH`) to reject any unsigned or forged vote. Since 5.6.0 every cast also signs the round's type and target (`bsig`), so a member relaying a space deletion or wipe cannot re-aim it at another space; see [Sync Protocol → Signed vote casts](../sync-protocol.md#signed-vote-casts) for the transition while older members remain.

**`syncSchedule`** (optional): how often this network syncs automatically. Give a standard **cron expression** (e.g. `"*/5 * * * *"` = every 5 minutes, `"0 * * * *"` = hourly) — the same node-cron engine the backup scheduler uses. Omit it (or set it empty) for manual-sync only.

**A value the scheduler cannot run is now REFUSED with a `400`** on both the create and the update, and the message names the format. It used to be accepted and then ignored with a startup warning, which meant a caller got a `2xx` for a network that would never sync again — and the only evidence was in a server log.

> **The two legacy shorthands were REMOVED in 4.0.** `"*/N minutes"` / `"every Nm"` (1–59) and `"*/N hours"` / `"every Nh"` (1–23) were translated to cron for the whole of 2.x and 3.x. Sending one now returns a `400` **naming the cron expression it used to mean**, so the fix is a copy and paste: `"every 5m"` → `"*/5 * * * *"`, `"every 2h"` → `"0 */2 * * *"`.
>
> A shorthand already stored in `config.json` is rewritten to that same expression at boot, so an existing network keeps syncing at the rate it was given — nothing to do on upgrade.
>
> **One case has no translation and is worth checking for.** A shorthand outside cron's range — `"every 90m"`, `"every 40h"` — never resolved to anything, so any network holding one has been on manual sync since the day it was set. Those are left exactly as stored and named individually in the startup log, because rounding one to the nearest cron expression would be the server deciding when to sync.

**Response** `201`: the created network object.

---

### Delete a Network

```http
DELETE /api/networks/:id
```

Broadcasts `member_departed` to all peers. **Response** `204` on success, or `200` with `{ ok: true, warnings: [...] }` if some peer notifications failed.

---

### Update a Network

```http
PATCH /api/networks/:id
```

```json
{ "syncSchedule": "*/10 * * * *", "label": "Renamed", "requireSignedVotes": true }
```

---

### Pending Spaces

A space the network proposed and this instance did not add on its own: announced by an upstream, or carried by a
passed `space_addition` round this instance did not propose. **A space whose id already exists here always waits**,
whoever joined. `GET /api/networks/:id` lists them as `pendingSpaces`, each `{ networkId, localId, why, from, at }`,
and the ones the operator dismissed as `dismissedSpaces`.

**Why a space waits.** The token that joined or created the network here decides what the network may add later, by the rule
the join itself ran: an existing local space needs `networks: write` on it or administering it, a new one needs
`createSpaces` (and a `write` floor on `networks`, unless the token is a space administrator). A space waits when:

- the joining token could not have joined it;
- a local space already has its id: joining it would start syncing a space that only shares a name;
- the network has no recorded joining token (it was joined or created before 5.4), or that token no longer exists
  or has expired.

```http
POST /api/networks/:id/pending-spaces
```

```json
{ "spaceId": "research", "action": "accept", "mapTo": "team-research" }
```

`action` is `accept` or `dismiss`. `mapTo`, accept only, carries the network's space under a different local id; an
existing local space named there is joined to the network. Accepting is priced like a join, over YOUR token:
`networks: write` on an existing space (or administering it), `createSpaces` for a new one. Dismissing records the
answer in `dismissedSpaces`, so neither an announcement nor a passed round proposes that space again, and needs
`networks: admin` on every space the network carries. A dismissed space can still be accepted by its id. Answers `200` with the network. MCP:
`network_pending_space` with `{ "id", "spaceId", "action", "mapTo"? }`.

**Accepting onto a space the network already carries is a repair, not a second join.** When `mapTo` names a local
space this network carries and that space has no network id recorded yet, the accept records `spaceId` as its
network id in `spaceMap` and drops the pending entry — no space is created and nothing is re-synced. It is how a
club, closed or democratic network fixes a space it holds twice (Q-133): there is no upstream to heal it. The
accept is priced like any other, and it clears a dismissal of `spaceId`.

| status | when |
|---|---|
| `400` | a malformed body, or a `mapTo` that is not a space id |
| `403` | the token is short on the right the action needs; the refusal names what |
| `404` | no such network, or nothing pending under `spaceId` |
| `409` | the network already carries the local id, and it already has a network id of its own; or no space can be created under the local id, being kept back or holding [links from before 5.0](04g-links-api.md#data-from-before-50): the refusal says why and the pending entry is kept |
| `500` | the space could not be added; the pending entry is kept, so the accept can be retried |

### Add a Space to a Network

```http
POST /api/networks/:id/spaces
```

```json
{ "spaceId": "research" }
```

Adds one of this instance's spaces to a network. Answers `200` with the network as `GET /api/networks/:id` shows it when the space is carried at once (a closed or democratic network where this instance is the only member concludes at open), or `202` with `{ "status": "vote_pending", "round", "rounds" }` when the network has to agree first. `round` is the round as [`GET /api/networks/:id/votes`](#list-open-vote-rounds) shows it, with its `summary` and no proposal body (`pendingMeta` and `metaBase` no longer ride on it; the space's schema is read on the space); `rounds` is the one-entry list every opening door answers, `[{ "networkId", "networkLabel", "roundId", "round" }]`. MCP: `network_add_space` with `{ "id", "spaceId" }`.

**Who decides, per type:**

| type | who may add | what happens |
|---|---|---|
| `pubsub` | the publisher | added at once |
| `braintree` | the root | added at once |
| `club` | the organiser (the instance that created it) | a `space_addition` round its own yes carries, so added at once |
| `closed` | any member | a `space_addition` round; added when every member votes yes |
| `democratic` | any member | a `space_addition` round; added on a majority with no veto |

**What follows, without another call:**

- The tokens this instance issued to the network's members reach the new space as soon as it is carried, so their sync of it is not refused.
- On `pubsub` and `braintree` the member exchange names the space, and an instance considers it only from its **upstream** (a subscriber from its publisher, a tree node from its parent), never from anyone else. **The announcement is a proposal, not a grant**: the space is added only if the token that joined the network here could have joined it (see [Pending Spaces](#pending-spaces)); otherwise it waits for the operator.
- On `club`, `closed` and `democratic` every member applies the passed round itself, re-deciding it from the casts under its own rule. The proposer keeps serving the passed round on `GET /api/sync/networks/:id/votes`, so a member that never saw it open still learns it. A passed deletion or wipe is served until it is pruned, and only once its act here is complete. A member that joins a network after a wipe or deletion round opened still applies it.
- The receiving side only adds. A space it lacks is created with the network's id. **On the three voted types, a member that already has a local space of that name keeps it out of the network unless it voted yes**: those networks sync both ways, so joining it would send its records to every member. The skip is logged. On `pubsub` and `braintree` a same-named local space is never joined by an announcement: it waits as pending until the operator maps it or accepts it under another id.

| status | when |
|---|---|
| `400` | `spaceId` missing |
| `403` | the token is short on a right above; the refusal names what |
| `404` | no network with this id that the token may see, or no such space on this instance (`Space '<id>' not found`, as on every door; `400` before 6.0) |
| `409` | the network already carries the space, a vote to add it is already open, or this instance is not the publisher, root or organiser the type requires |
| `409` with `code: "space_name_in_use"` | the network still calls ANOTHER space by this name — the old name of a space renamed here. A second space under it would be announced twice and every peer request for it sent to the renamed one, so it would never reach anybody. Choose another name. **New in 5.6.0**; `PATCH /api/spaces/:id/rename` refuses renaming a networked space onto such a name the same way |

---

### Add a Member (Manual)

```http
POST /api/networks/:id/members
```

```json
{
  "instanceId": "peer-instance-uuid",
  "label": "Remote Brain",
  "url": "https://remote.example.com",
  "token": "ythril_peerToken...",
  "direction": "both"
}
```

`skipTlsVerify` (optional, boolean, default `false`) accepts this peer's TLS certificate without verifying it; it is stored with the member and never returned. The same field is on `POST /api/networks/:id/join` and on MCP `network_member_add` and `network_member_admit`; turn it on only for a peer you reach over a network you trust.

In `closed`/`democratic` networks this opens a voting round: `202` `{ "status": "vote_pending", "roundId": "...", "round": { ... } }`, `round` being the round as [List Open Vote Rounds](#list-open-vote-rounds) shows it (no candidate record, no invite-key hash). Where this instance's own yes passes the round (the proposer's yes always counts, and a closed or democratic network where the two are its only members passes at open), the answer is `201` with the member added.
In `club` networks the member is added immediately (`201`).
In `braintree` networks all ancestors up to the root must approve.
In `pubsub` networks the subscriber is added immediately with `direction` forced to `push` (publisher pushes to subscriber) regardless of the request body value.

---

### Join via Invite Key

```http
POST /api/networks/:id/join
```

**The inviter's half, called on the inviting instance by the joining peer** (MCP `network_member_admit`): an
instance-admin route of the peer protocol, not a way for a stranger to join. To join a pub/sub from its published key
with nothing but that key, use [Join a Pub/Sub by Its Published Key](#join-a-pubsub-by-its-published-key) on your own instance.

```json
{
  "inviteKey": "the-shared-key",
  "instanceId": "my-uuid",
  "label": "My Brain",
  "url": "https://me.example.com",
  "token": "ythril_myToken..."
}
```

**Response** — depends on the network's governance:

- `club` / `pubsub`: `200` `{ "status": "joined", "members": [...], "networkId": "..." }` — direct join, no vote.
- `closed` / `democratic` / `braintree`: `202` `{ "status": "vote_pending", "roundId": "...", "round": { ... } }` — `roundId` is what the joining
  instance polls with (it re-presents its key and is answered `{ "status": "vote_pending", "roundId": "..." }`, no `round`); `round` is the round as
  [List Open Vote Rounds](#list-open-vote-rounds) shows it, for the operator reading the answer — the member
  is **held in the vote round** (no sync possible) until the required voters approve (closed: all members;
  democratic: majority; braintree: every ancestor from the inviting node to the root). Exception: a join on a
  braintree **root** concludes immediately (the root is the only required voter) and returns `200 joined`.
- In a braintree the joiner always becomes a **child of the instance it joins through**; `parentInstanceId`
  and `direction` from the request body are ignored for braintree joins.

The invite key is consumed when the round opens (pubsub keys stay reusable). **Re-presenting the same key
with the same `instanceId` polls the outcome**: `202` while the vote is open, `200 joined` with the member
list once admitted, `403` if the round was vetoed or expired. A round is expired from the moment after its deadline,
whether or not anything has concluded it yet, and the poll keeps answering `403` (`denied or expired`) after the round is
pruned, so a joiner is never told there is no invite key to present because the vote ended.

---

### Cast a Vote

```http
POST /api/networks/:id/votes/:roundId
```

```json
{ "vote": "yes" }
```

Accepted values: `yes`, `veto`.

**A cast on a round that is no longer open is refused, never taken.** A round is open until its deadline — at the
deadline instant itself it still is — and a round past it takes no cast, whether or not anything has concluded it yet.

| status | when | body |
|---|---|---|
| `404` | the round does not exist on this network, or has concluded | `{ "error": "Round not found or already concluded" }` |
| `409` | the round is past its deadline; or, on a pub/sub network this instance publishes on, a subscriber opened it (an older release's): the publisher decides only rounds it opened, so it takes no cast and ends at its deadline | `{ "error": "Voting on this round closed at <ISO deadline>", "code": "round_expired", "deadline": "<ISO>" }`, or `{ "error": "A pub/sub publisher decides only a round it opened, …", "code": "round_not_opened_here" }` |
| `409` | a `yes` on a `meta_change` round whose schema this instance cannot read | `{ "error": "This instance cannot read the schema this round proposes, so it casts no yes on it: <what failed>" }` — a veto is always this instance's to cast. Nothing of the round is applied here (a round is applied whole or not at all), and `GET /api/spaces/:id/schema-layers` lists it under `refusedRounds` with the reason |

A cast that is taken answers `200` `{ "concluded": false, "round": { … } }`; `concluded` is `true` when this cast ended the
round, and `round.outcome` then says how (`passed` or `vetoed`).

The sentence of the `404` is the same on the peer-facing vote relay, and `network_vote` answers both with the same text.
`deadline` is in the body so a client can show it in the viewer's own date format.

A concluded `space_deletion` or `space_wipe` round acts on a member only when it **passed** with no veto — a round
that expired is concluded but not passed, and deletes nothing — and only on the space it names as mapped to that
member and carried by the round's own network. Each member applies it once; gossip re-delivering the round does not
re-apply it.

**A space round names its space twice** since 5.6.0: `spaceId`, the proposer's own name for it (as before — a 5.0 or
5.1 member applies that field as it is), and `networkSpaceId`, what the network calls it. A member resolves
`networkSpaceId` when it is present, so a round reaches the right space on a member that calls it something else.

**A passed `space_deletion` never deletes a member's space.** It takes the space out of the network on every member,
which keeps its copy and data as a local space; only the proposer deletes its own copy, once no other network carries
it. `DELETE /api/spaces/:id` on a networked space answers `200` when this instance's own yes passes the round, and otherwise `202` (`vote_pending`, or `passed` while its change runs) with the rounds it opened; the `confirm` rule and the `500`, `503` and `204` answers are in [Space Deletion and Wipe](06c-space-deletion-and-wipe-api.md), each as `{ "networkId", "networkLabel", "roundId", "round" }` with `round` the round as [List Open Vote Rounds](#list-open-vote-rounds) shows it.

The instance that opens a round other than a join or a removal is one of its voters: its signed `yes` is in `votes`
from the moment the round opens, and the round's `subjectInstanceId` is informational on those types. A peer cannot
make another member the proposer by naming it there.

### The rebase vote (`space_rebase`)

Changing a shared space's RDF base ([RDF names](06f-exports.md#rdf-names-metardf-and-iri)) is a vote of its own: `meta.rdf.rebase: true` with a new `base` opens one `space_rebase` round on every network carrying the space and answers `202 vote_pending`; a repeat answers the round in progress. **One rebase at a time**: while any `space_rebase` round for the space is held (open, or passed and not yet landed, whoever proposed it), a rebase to another base answers `409 rdf_rebase_pending`, naming the held round's base and deadline. Two members that propose at the same moment can still both open one: of the passed rounds for one space and one epoch, exactly one lands, the same on every member (the earlier deadline, then the lower round id), and every other is concluded as superseded with a `space.rdf_rebase_superseded` audit entry; so is a passed round for an epoch the space already holds. **A space in several networks** moves only once every network carrying it on that member has passed a round to the same names and come due, as a deletion removes a space's copy only once no network carries it: while another network's round is still open nothing lands, and a veto or an expiry there holds the base (the round is concluded as superseded). Proposing needs the schema `admin` rung; voting needs what every vote needs. **It is counted as a deletion is**: the same pass rule per network type, one veto stops it, and on pub/sub it passes on the publisher only when the publisher opened it. **It carries the new names**: `rebase: { base, vocab, epoch }` with `spaceId` the network's id for the space, all three bound by every cast's `bsig`. **It lands at the round's deadline, never at the pass**: on every member still in the network the first expiry pass after the deadline sets base, vocab and epoch and writes one `space.rdf_rebase` audit entry; the round is kept until it has landed, so a restart loses nothing. **A member that leaves before the deadline keeps its base**: leaving removes the network and its rounds there. Nothing else moves the base (a settings vote, a layer, a precedence swap). Members on an earlier release neither vote on nor apply it: on closed and braintree networks the round cannot pass until they upgrade, and on democratic ones their missing yes counts against the majority. Every member is woken when it opens (`space_rebase_pending`, as a deletion's `space_deletion_pending`). A member that was away for the whole voting period never adopts the round. It is told, never moved: on pub/sub and braintree its upstream's schema layer carries the higher `baseEpoch`; on closed, club and democratic networks every member serves each shared space's `{ base, vocab, baseEpoch }` beside its vote list (`rdfBases`); the vocab travels with the base, and another vocab at the same base and epoch is a conflict too. Offers are kept per member, and **a conflict clears when no offer stands**: each member's offer is withdrawn when that member serves this member's names again or a lower epoch, or leaves the network; a landed rebase or an accepted offer clears them all. Only an offer a current member still makes can be accepted, and an epoch above half the highest epoch a base may reach is refused as invalid, whether a peer offers it, sends it as the first enable of a shared space (the base is then not adopted) or proposes it in a `space_rebase` round (the round is malformed), so a peer can never push a space to where it cannot be rebased again. A member holding a lower epoch, or another base at the same epoch (two members that switched RDF on apart, each with its own instance's default base, or a settings vote carrying another member's), keeps its base and records a base conflict beside that network; its admin accepts the offered base by sending it with `rebase: true` (it lands on that member alone, at the offered epoch and with the offered vocab, with no vote), or a rebase vote settles it. A lower epoch a peer offers changes nothing, and a member before 6.6.0 serves no `rdfBases`.

---

### List Open Vote Rounds

```http
GET /api/networks/:id/votes
```

**Response** `200`:

```json
{
  "rounds": [
    {
      "roundId": "round-uuid",
      "type": "space_deletion",
      "subjectInstanceId": "peer-uuid",
      "subjectLabel": "Peer Brain",
      "subjectUrl": "https://peer.example.com",
      "spaceId": "notes",
      "networkSpaceId": "notes",
      "localSpaceId": "my-notes",
      "openedAt": "2026-04-11T12:00:00.000Z",
      "deadline": "2026-04-12T12:00:00.000Z",
      "votes": [{ "instanceId": "peer-uuid", "vote": "yes", "castAt": "2026-04-11T12:00:00.000Z" }]
    }
  ]
}
```

**Only a round that can still be voted on is listed.** A round is open until its deadline — at the deadline instant itself it
still is — so a round past its deadline is never listed, whether or not anything has concluded it yet, and a cast on it is
refused naming the deadline ([Cast a Vote](#cast-a-vote)). A concluded round is read on
[Vote Outcomes](#vote-outcomes).

A round carries the fields it travels with — `roundId`, `type`, the subject (`subjectInstanceId`, `subjectLabel`,
`subjectUrl`), `openedAt`, `deadline`, `votes`, and by type `spaceId`, `networkSpaceId`, `wipeTypes`,
`metaChangedFields`, `changedTypes`, `keptTypes`, `proposesLayer`, `requiredVoters`, `convertRecords` — and never a proposal's body
(`pendingMeta`), the values its changed fields held when it was proposed (`metaBase`), a joining member
(`pendingMember`) or an invite-key hash. A round about a space carries `localSpaceId`
(since 5.6.0): what THIS instance calls the space, which after a rename is neither the network's id nor the proposer's name.
It is absent for a space not carried here yet (a `space_addition` round), and on this route only — the peer-facing votes
route serves rounds as they travel.

An `outcome` this client does not know means the round did not pass: keep the round, and do not treat it as passed. The expiry job evaluates every undecided round, not only those past their deadline.

**`summary`** (a `meta_change` round) is one plain sentence per change saying what the proposal would do to the space,
named as this instance calls it and worded as a proposal rather than a done thing. It is English text and is text only: a
client shows it as such. MCP: `network_votes`.

**A schema round may carry conversion steps.** When its proposer chose `convertRecords` (the steps that rename or split what the records
hold), the row carries them as `convertRecords: { "steps": [ … ] }`, exactly as the round holds them, on this route and on MCP `network_votes`,
so they are read before the cast. **A yes on such a round is a yes to the schema and to rewriting the stored records of the types the steps
name on every member that applies them.** A round whose proposer chose none has no `convertRecords` key. A member applies the steps only when
the proposer's signature over them verifies and they match the round's own change; otherwise it takes the schema and converts nothing
([Converting Records](06e-converting-records.md#on-a-network)).

**Every door that opens a round answers it this way**: the round that opened, as this list shows it, with the same `summary`. The doors are the
add-space, schema and meta writes, space delete and wipe (their `rounds`, one entry per network, each `{ "networkId", "networkLabel", "roundId", "round" }`),
and the member add, remove and invite-key join doors (`round` beside `roundId`). The signatures in `votes[]` are public: a cast is broadcast to every
member, and a peer that is a member of the network reads them on `GET /api/sync/networks/:id/votes`.

**A `meta_change` round proposes only what the write changed**, and a member applies it whole or not at all; what a
passed round did to the space, which network's layer outranks an edit, and which rounds a member could not read are on
[`GET /api/spaces/:id/schema-layers`](06a-schema-api.md#network-schema-layers), and a write that reaches several
networks answers one `layers` outcome per network ([06a](06a-schema-api.md#what-a-schema-write-answers-on-a-space-in-more-than-one-network)).

---

### Vote Outcomes

```http
GET /api/networks/:id/vote-outcomes?limit=20
```

How the rounds of this network ended, newest first. A round leaves the open list when it concludes and is pruned
afterwards; this is where the answer to *"what happened to that vote?"* stays. `limit` is 1–50, default 20, the same on
`network_vote_outcomes`; anything else is a `400` that names the bounds. `404` for an unknown network.

**Response** `200`:

```json
{
  "outcomes": [
    {
      "roundId": "round-uuid",
      "type": "space_deletion",
      "space": "my-notes",
      "subjectLabel": "Peer Brain",
      "openedAt": "2026-04-11T12:00:00.000Z",
      "deadline": "2026-04-12T12:00:00.000Z",
      "concludedAt": "2026-04-12T12:01:00.000Z",
      "outcome": "expired",
      "yes": 1,
      "veto": 0,
      "eligible": 3
    }
  ],
  "total": 1
}
```

| field | meaning |
|---|---|
| `type` | the round's type (`join`, `remove`, `space_deletion`, `space_wipe`, `meta_change`, `space_addition`, `space_rebase`) |
| `space` | the space as THIS instance calls it; absent for a round that is not about a space |
| `subjectLabel` | the member or space the vote was about, as the round named it |
| `outcome` | `passed`, `vetoed`, `expired` (the deadline came with no veto and not enough yes), or `ended` (a round that concluded before this log existed: the reason was not recorded, and there is no `concludedAt`) |
| `yes`, `veto`, `eligible` | the tally this instance counted, and how many members could vote |
| `summary` | the proposed change of a `meta_change` round, as on [the open list](#list-open-vote-rounds) |

**The outcome is this instance's own reading, and it stays on this instance.** It is never sent to a peer and never taken
from one, so two members can hold different entries for one round; nothing decides by it, and a value a client does not know
means the round did **not** pass. `total` is the whole log, so a short page is distinguishable from a short log. The newest
50 per network are kept; older entries are dropped, and the log goes with the network when it is deleted or this
instance is removed from it. An expiry the job concludes is also recorded as `network.round.expired` in the
[audit log](13-audit-log-api.md), which a flood of rounds cannot evict. No entry carries a credential, a cast or a proposal
body. MCP: `network_vote_outcomes` with `{ "id", "limit"? }`.

---

### Join a Pub/Sub by Its Published Key

```http
POST /api/networks/join-by-key
```

```json
{ "publisherUrl": "https://publisher.example.com", "inviteKey": "ythril_invite_...", "myUrl": "https://me.example.com" }
```

Called on the JOINING instance. Joins a pub/sub network with nothing but its publisher's URL and its published invite
key: this instance redeems the key at the publisher (below), then runs the same handshake as
[Join Remote](#join-remote-rsa-handshake), so the answer, the optional `spaceMap` and `syncSchedule`, and the rights are the same. `networks: write` (or
administering the space) on every existing local space the join maps to, and `createSpaces` for any it creates; the
joining token is also what later decides which announced spaces the network may add ([Pending Spaces](#pending-spaces)).
MCP: `network_join_by_key` with the same fields.

| status | when |
|---|---|
| `400` | a malformed body, answered `{ "error", "issues": [{ "code", "path" }] }` naming each failing field and never a received value ([Error Format](03-auth-and-limits.md#error-format)), or a URL that is not a safe peer URL |
| `403` | the publisher does not recognise the key, or the token is short on a right the join needs |
| `429` | too many joins by key are open for that network on the publisher |
| `502` | the publisher could not be reached, or answered without a usable handshake |

### Redeem an Invite Key (publisher side)

```http
POST /api/invite/redeem
```

```json
{ "inviteKey": "ythril_invite_..." }
```

**Not authenticated: the key is the credential.** Answers `201` with a handshake bundle, the same shape
`POST /api/invite/generate` returns, for a pub/sub network this instance PUBLISHES whose current key it is. Any other
key, including a club, closed or braintree network's, answers `403` with one message whatever the reason, so a caller
cannot learn which networks exist. Bounded because it is anonymous and each call generates a key pair: the
authentication rate limit per caller, at most 25 redeemed handshakes open per network and 3 per caller address
(`429`), and a redeemed handshake expires after 10 minutes rather than the hour an admin's invite lives.
**Regenerating the key revokes it for new joins and closes every handshake it already opened**; members who already
joined stay until removed.

### Generate an Invite Key

```http
POST /api/networks/:id/invite
```

**Response** `200`:

```json
{
  "inviteKey": "ythril_invite_...",
  "networkId": "net-uuid",
  "reusable": false,
  "note": "Store this key securely — it is single-use and will not be shown again"
}
```

For `pubsub` networks, `reusable` is `true` and the note explains the key can be shared publicly.

To rotate/revoke the current key, call this endpoint again — the newly generated key replaces the previous hash.

---

### Join Remote (RSA Handshake)

```http
POST /api/networks/join-remote
```

```json
{
  "handshakeId": "uuid",
  "inviteUrl": "https://remote.example.com/api/invite/apply",
  "rsaPublicKeyPem": "-----BEGIN PUBLIC KEY-----\n...",
  "networkId": "net-uuid",
  "myUrl": "https://me.example.com",
  "spaceMap": {
    "remote-space-id": "local-space-id"
  }
}
```

Executes the full 3-step RSA handshake server-side. No plaintext tokens cross the wire. The body may also carry **`inviteCode`** (optional, informational only): the code from the invite bundle, which the handshake does not read. MCP `network_join_remote` takes the same fields.

**`spaceMap`** (optional) — a `Record<string, string>` from a space of the network to the local space id it goes into. Use this when a space name collides with an existing local space and you want it under a different local name instead of merging. **Key it by the name the invite shows for the space** (`spaces` in the bundle); the network's id for it (`networkSpaces`) is accepted too. A space not named keeps the name the invite shows. The recorded aliases are persisted on the `NetworkConfig`, and the sync engine translates through them in both directions.

**A space the inviter renamed.** A rename keeps the space's old id as the **network's** id for it, so every peer keeps reaching it. The invite answers therefore carry two index-aligned lists: `spaces`, the inviter's current names (what the join dialog shows, and what an older joiner reads), and `networkSpaces`, what the network calls each one. The join creates the space under its current name and records the alias from the network's id, so everything the network sends later — records, schema layers, proposals, votes — reaches that one space. An answer without `networkSpaces` (an inviter older than 5.6.0) is read as before: the shown name is taken as the network's id.

**Refused before anything is written**, with `400` and a `code` beside the sentence, on this route and `network_join_remote` / `network_join_by_key` alike:

| `code` | when |
|---|---|
| `join_mapping_collision` | two of the network's spaces would land on one local space, or a `spaceMap` key is one space's shown name and another space's network id, so it could mean either |
| `network_id_aliased` | joining a network this instance already carries would move one of its spaces: a network id already reaching a different local space, or a local space already syncing under another of the network's ids |
| `invalid_answer` | the inviter named a space with an id no space can have |

**A space that cannot be created** because its id cannot be used here, being kept back or holding [links from before 5.0](04g-links-api.md#data-from-before-50), ends the join with `409` and the reason, and no network is recorded. Spaces that the join created before it stay, as after every later failure of a join. Join again once the id is free, or map the space to another id with `spaceMap`. Accepting a [pending space](#pending-spaces) under such an id is refused the same way, and the space goes on waiting: accept it again once the id is free, or under another id with `mapTo`.

The answer's `spaceMap` lists every alias the join recorded — the ones you asked for and the ones a renamed space needed. **Changed in 5.6.0**: it used to list only the ones you asked for. **A joined space arrives with the network's schema** (club, closed and democratic). Before the join answers, the joiner asks the member it joined through for each joined space's schema on `GET /api/sync/meta` ([Sync API](09-sync-api.md#gossip-endpoints)), with the token that member just gave it, and keeps it as that network's layer: types, validation mode and every other field the network governs, library references written inline. Nothing new crosses the handshake, so an inviter of any version answers as before. The asks run only when the join creates the network on this instance (a join into a network it already carries keeps the layers it holds), four at a time and within one deadline of 15 seconds for all of them. A refusal (an inviter whose token for the joiner lacks `schema: read`, a door that does not answer), or what the deadline cuts off, is logged, the join still succeeds, and the joiner's sync cycle asks the same member again until it is served, with a growing wait after a refusal. On pub/sub and braintree the first cycle pulls it from the upstream, as before. **Changed in 6.6.0**: a joiner of a voted network held the space with no types and no validation mode until a later schema change, and then received only the changed fields.

**`syncSchedule`** (optional) — the cron schedule this instance syncs the joined network on; `""` means manual sync
only. Left out, the join adopts the inviter's own schedule, which its apply answer carries as `syncSchedule` (absent
when the inviter syncs manually), and falls back to every 15 minutes (`*/15 * * * *`) when the inviter offers none
it could run. A value the scheduler cannot run is refused `400` before the handshake, in the sentence
`POST /api/networks` gives. Only a network the join creates is scheduled; one this instance already carries keeps its
own. **Changed in 5.6.0**: a joined network used to get no schedule, which is manual-only, so a joiner never pulled
on its own. Change it later on the network card or with `PATCH /api/networks/:id`. A network joined before that
default existed gets it when the instance next starts, and the log names each one; `""` sent to the join or to
`PATCH` is kept as manual sync chosen, and is never replaced by the default. **Changed**: `PATCH` with `""` used to
store no schedule at all, which reads the same as one never stated.

### Join Troubleshooting: private or local URLs rejected

If join fails with a validation error like:

```json
[
  {
    "code": "custom",
    "path": ["instanceUrl"],
    "message": "Peer URL must use http(s) and must not target private IPs, loopback, ULA/link-local IPv6, cloud metadata endpoints, or include embedded credentials"
  }
]
```

the peer URL failed SSRF-safe validation.

Blocked examples:

- `http://localhost:3200`
- `http://127.0.0.1:3200`
- `http://192.168.1.50:3200`
- `http://10.0.0.20:3200`
- `http://[fd00::1]:3200`
- URLs with embedded credentials like `https://user:pass@host.example.com`

Allowed examples:

- `https://brain-a.example.com`
- `https://sync.mycompany.tld`

What to do:

1. Use a publicly reachable URL for the joining brain (`myUrl` / `instanceUrl`) and inviter `inviteUrl`.
2. Ensure both brains can reach each other over that URL.
3. Retry the join flow with updated URLs.

Notes:

- This validation is enforced for `Join via Invite Key`, `Join Remote`, and invite `apply` payloads.
- There is no runtime toggle to allow private or loopback peer URLs in these endpoints. `SYNC_ALLOW_PRIVATE_PEERS` (and the `allowPrivatePeers` config key) relaxes only the sync-time/gossip URL check used when connecting to and storing already-known peers; the join / member-add URL validation shown here always uses the strict SSRF check regardless of that setting.

---

### Sync History

The change notes a sync carried, and `GET /api/networks/:id/change-notes`, are on
[Sync API → A sync can carry a change note](09-sync-api.md#a-sync-can-carry-a-change-note).

```http
GET /api/networks/:id/sync-history?limit=20
```

`limit` is 1–100, default 20, the same on `network_sync_history`. Anything else is a `400` — REST used to clamp 500 to 100
without saying so and pass a negative through (`Q-109`).

**Response** `200`:

```json
{
  "history": [
    {
      "_id": "...",
      "networkId": "...",
      "triggeredAt": "2026-03-26T12:00:00.000Z",
      "completedAt": "2026-03-26T12:00:02.500Z",
      "status": "success",
      "pulled": { "facts": 5, "entities": 2, "edges": 1, "chrono": 0, "links": 0, "filemeta": 0, "files": 0 },
      "pushed": { "facts": 3, "entities": 0, "edges": 0, "chrono": 0, "links": 0, "filemeta": 1, "files": 1 },
      "schemaViolations": [
        { "spaceId": "research", "records": 4, "top": [ { "name": "properties.statuz", "count": 4 } ] }
      ]
    }
  ]
}
```

**`schemaViolations` says what the cycle's pulls stored that the receiving space's schema does not accept**, per
space: `records` is how many documents were stored carrying something the copy they replaced lacked (an undeclared
property key, a value of the wrong type — in a space whose `validationMode` is `warn` or `strict` only), and `top` the
field names most of them carried with how many each. **Names and counts only — never a value, never a document id.**
The records are stored as the peer sent them, never refused ([What arrivals record](06a-schema-api.md#what-arrivals-record)).
It is absent on a cycle that recorded nothing, so a clean row is the row it always was; a push is not in it, because a
pushing peer is answered per document. MCP `network_sync_history` answers the same field.

**`pulled` and `pushed` count every replicated family**, one key each (`facts`, `entities`, `edges`, `chrono`, `links`,
`filemeta`: records moved) and `files`, the number of FILES moved (not bytes). A row written before a family was
counted lacks its key, so read each count as `0` when absent; a key this client does not know is a count to show
under its name (the server may add a family).

**`status` is the cycle's one verdict, the same word a waited sync answers as `outcome`** ([the sync answer](09-sync-api.md#trigger-sync)).
`success` means each member synced and every transfer finished; `partial` means some members did not (or one is
still catching up); `failed` means none synced; `refused` means the only members met were too old to sync with
(nothing was exchanged and nothing failed; an older version of this server wrote `failed` for such a cycle, and
reads `refused` as an unknown word after a rollback). A client treats a status word it does not know as
not-success. A member counts as not completed when any of its transfers was refused or cut short (a `403`, a
failed batch, no peer token) or when this instance's own database failed while it landed the peer's page (the
peer is not counted as failing then), and `errors` names the member, the space, the direction and the transfers
that stopped. A cycle stopped by shutdown is written `partial` with the error "stopped for shutdown". A space listed as `held` (its `reason` says why: a wipe or deletion of it is being applied, or [a storage limit has no room](09-sync-api.md#no-room-for-what-arrives) for what arrives) or `declined` is reported as such and is not a failure. `errors` is present
only when something failed.

**`declined` names the spaces members do not exchange**, `[{ "spaceId", "members", "reasons" }]`: `members` are instance
ids, and `reasons` maps an instance id to why, `not-carried` (it does not have the space), `waiting` (its operator has
not accepted the space yet) or `unknown`. A member without a reason left the space (pub/sub), which leaves the cycle
`success`; a decline with a reason makes it `partial`, because the space never reaches that member. The list is absent
when nothing was declined, and rows written before this release carry no `reasons`.

`limit` defaults to 20, max 100. Ordered most-recent-first. The last 100 records per network are retained; older entries are pruned automatically.

---

### Re-read a Network (D-20)

```http
POST /api/networks/:id/reread
{ "confirm": true, "spaces": ["notes"] }
```

Marks the network's spaces as owed a full re-read from every member. `spaces` (local ids the network carries; one it does not carry is `400`) defaults to every space of the network; `confirm: true` is required (`400` without it). It starts nothing and moves nothing itself: the sync engine then forgets **this network's** receive and push marks for **one space per member per cycle** and reads that space again from the start, skipping every copy it already holds by version, and sends it again too. Asking again while a re-read is owed changes nothing. It is the one recovery for a record that 5.6 shadowed below a mark (a record below an author-guarded mark the reader never saw), which the first 6.0 carry deliberately keeps.

**The cost, stated:** records that peers deleted and have since forgotten (their tombstones pruned) can come back. A pull reads at most 10,000 records of each record kind per cycle and a member reads one space per cycle, so a space takes about one cycle per 10,000 records of its largest kind (at least one), and a re-read of several spaces takes the sum of that over the spaces. A cycle that read up to its cap is `partial`, never a member failure: the member does not show as unreachable while the re-read runs.

**Answer** `200 { status: "owed", networkId, spaces, started, cost, rereadOwed }`: `started` is how many member-space pairs became owed now. `rereadOwed` is the list `GET /api/networks/:id` carries.

**Who may:** an instance administrator, **with the second factor** where the instance asks one (`403 MFA_REQUIRED` without it, `403 MFA_INVALID` for a wrong code, and `429 MFA_LOCKED` once five wrong codes in 15 minutes have locked the token: [the lockout](03-auth-and-limits.md#wrong-second-factor-codes-lock-the-token); `requireAdminMfa`, as the restore and the wipe). MCP `network_reread` takes the same `{ id, confirm, spaces? }` and answers the same body; **it refuses where a second factor is required, with "needs MFA step-up, which this door cannot present; use the web UI"**, because MCP has no channel for a code (the same refusal a personal-view copy gives). Audited on both doors as `network.reread`; the route has a not-area-scoped rights row (it is an instance operation, not a view of a space).

---

### Fork a Network

```http
POST /api/networks/:id/fork
```

```json
{
  "label": "My fork",
  "type": "closed",
  "votingDeadlineHours": 24,
  "spaces": ["space-id-1"]
}
```

Creates a new independent network from your local copy of the data.

| Field | Required | Description |
|---|---|---|
| `label` | Yes | Name for the new network |
| `type` | No | `closed` (default) or `club` |
| `votingDeadlineHours` | No | 1–72 hours a vote stays open; defaults to source value, or 24 |
| `spaces` | Conditional | Required if ejected; optional if still a member |

**Scenarios:**

- **Still a member** — spaces and deadline inherited from source; can be overridden.
- **Ejected** — source config is deleted on `member_removed`; `spaces` must be supplied explicitly.
- **Unknown ID** — `404`.

The fork gets a fresh UUID, no members, no pending rounds. You become the root. The `201` answer is the new network in the same shape as `GET /api/networks/:id`: no credential, no rounds, and `myRole`.

---

### Remove a Member

```http
DELETE /api/networks/:id/members/:instanceId
```

In `closed`/`democratic` networks this opens a removal voting round (**202**), unless this instance's own yes passes it at open (the proposer's yes always counts, and where the two are its only members, or the yes is the quorum, the member is removed at once, **204**). In `club` networks the member is removed immediately (**204**), and the removal reaches every other member on their next sync cycle (`Q-135`). In `braintree` networks the ancestor path must vote; if the subject is a direct child, the round auto-concludes.

**Response** `204` (immediate removal) or `202`:

```json
{ "status": "vote_pending", "roundId": "round-uuid", "round": { ... } }
```

`round` is the round as [List Open Vote Rounds](#list-open-vote-rounds) shows it.

---

### Rotate the Instance Signing Key

```http
POST /api/admin/rotate-signing-key
```

Generates a new Ed25519 governance vote-signing keypair and a continuity proof signed by the old key. Peers that pinned the old key adopt the new one automatically on the next sync; the new public key is returned. Requires an **unrestricted** admin token (a space-restricted admin gets `403`), plus a TOTP code when MFA is enabled.

**Response** `200`: `{ "ok": true, "signingPublicKey": "-----BEGIN PUBLIC KEY-----…" }`

The rotation is audited as `signing.rotate` ([Audit Log](13-audit-log-api.md)): the entry names the token that asked and records the new key's fingerprint (the SHA-256 of its PEM, as hex) in `changes`, never a key.

### Force-Pin a Member's Signing Key (break-glass)

```http
PUT /api/networks/:id/members/:instanceId/signing-key
```

```json
{ "signingPublicKey": "-----BEGIN PUBLIC KEY-----…" }
```

Force-sets a member's pinned signing key **without** a rotation proof — recovery for when a peer lost its old private key and cannot produce one. Admin only. **Response** `200`: `{ "ok": true, "instanceId": "…" }`.

---

### Reparent Self (Braintree)

Called by a braintree child node on itself after completing an RSA handshake with a grandparent. Records a temporary reparent so the node syncs through the grandparent while its original parent is offline.

```http
POST /api/networks/:id/reparent-self
```

```json
{
  "newParentInstanceId": "grandparent-uuid",
  "newParentLabel": "Grandparent Brain",
  "newParentUrl": "https://grandparent.example.com",
  "tokenForNewParent": "ythril_peerToken...",
  "originalParentInstanceId": "original-parent-uuid"
}
```

**Response** `200`:

```json
{
  "status": "reparented",
  "newParentInstanceId": "grandparent-uuid",
  "originalParentInstanceId": "original-parent-uuid"
}
```

Only valid for `braintree` networks. Returns `400` for other types.

---

### Adopt Member (Braintree)

Called on the grandparent to make a temporary reparent permanent. The member's parent is officially changed.

```http
POST /api/networks/:id/members/:instanceId/adopt
```

No request body.

**Response** `200`:

```json
{
  "status": "adopted",
  "instanceId": "child-uuid",
  "parentInstanceId": "grandparent-uuid"
}
```

Returns `409` if the member is not in a temporary reparent state.

---

### Revert Parent (Braintree)

Called on the grandparent when the original parent comes back online. Restores the member to its original parent and removes the direct grandparent link.

```http
POST /api/networks/:id/members/:instanceId/revert-parent
```

No request body.

**Response** `200`:

```json
{
  "status": "reverted",
  "instanceId": "child-uuid",
  "parentInstanceId": "original-parent-uuid"
}
```

Returns `409` if the member is not in a temporary reparent state.
