# MFA & Conflicts APIs

> Part of the [Ythril Integration Guide](../integration-guide.md).

## MFA API

Base path: `/api/mfa` — requires admin token.

### Check MFA Status

```http
GET /api/mfa/status
```

**Response** `200`:

```json
{ "enabled": false, "asked": false }
```

`enabled` is whether the instance has a second factor enrolled. `asked` is whether the calling token will be asked for a code on an MFA-gated act: its own `mfa` setting (`inherit`, `exempt`, `required`) weighed against `enabled`, and never for an OIDC session. A screen that says "you will be asked for a code" goes by `asked`.

---

### Setup MFA

```http
POST /api/mfa/setup
```

**Response** `201`:

```json
{
  "secret": "JBSWY3DPEHPK3PXP",
  "otpauth": "otpauth://totp/Ythril:My%20Brain?secret=JBSWY3DPEHPK3PXP&issuer=Ythril"
}
```

Scan the `otpauth` URI as a QR code in any TOTP app. The issuer is always `Ythril`, and the account label is the instance label (`instanceLabel`, falling back to `brain`).

> When MFA is **already enabled**, `POST /api/mfa/setup` (rotating the secret) and `DELETE /api/mfa`
> (disabling) require a current TOTP code in the `X-TOTP-Code` header — a stolen admin PAT alone
> cannot replace or remove the second factor. First-time enrolment (MFA off) needs no code. If the
> authenticator is lost, remove `totpSecret` from `secrets.json` on the host to recover.
>
> **Codes are single-use.** A TOTP code is accepted once; replaying it — including within the ±1-step
> (up to 90 s) clock-skew window it would otherwise still match — is refused. `POST /api/mfa/verify`
> consumes the code too, so a code you tested there cannot immediately be reused for a gated call:
> wait for your authenticator to roll to the next one.

### Per-token MFA

The switch above is **instance-wide**, which makes it mutually exclusive with automation: once MFA is on,
every admin-gated call needs a TOTP code, and a scheduler cannot type one. Since the deployments most likely
to want MFA are exactly the ones that have automation, a token can override the instance setting.

Set `mfa` when creating the token (`POST /api/tokens`):

| `mfa` | Behaviour |
|---|---|
| absent / `"inherit"` | Follow the instance switch. **This is what every existing token does**, so nothing changes for a deployment that does not use the field. |
| `"exempt"` | Never demand a code, even while MFA is enabled instance-wide. The automation case. |
| `"required"` | Always demand a code, even while MFA is switched off instance-wide. For the two human admin tokens on an instance that does not force it on everything. |

```http
POST /api/tokens
X-TOTP-Code: 123456
{
  "name": "nightly-scan",
  "mfa": "exempt",
  "rights": { "instanceAdmin": true, "createSpaces": false, "floor": null, "perSpace": {} }
}
```

**An exemption is a deliberate hole in an instance-wide control, so it cannot widen itself.** `POST
/api/tokens` is gated by admin + MFA — which an admin token that is *itself exempt* satisfies with no code at
all. Without a second rule, one exemption could mint another until the switch protected nothing. So while MFA
is enabled, **creating an exempt token requires a current `X-TOTP-Code` on that request regardless of who is
asking**; the refusal is `403 { "error": "MFA_REQUIRED" }` with a message naming the reason. Someone holding
the automation token but not the authenticator cannot escalate.

Exempt tokens are badged in **Settings → Tokens** and their creation is audited. Grant one to the narrowest
token that needs it — an exempt token is one factor away from the instance's admin surface, and its
`rights` still apply to it.

---

### Verify OTP Code

```http
POST /api/mfa/verify
```

```json
{ "code": "123456" }
```

**Response** `200`:

```json
{ "valid": true }
```

A code that is not the current one answers `200 { "valid": false }`, and a code that was already used (a replay) or is a few minutes old (a cached one) answers
the same, so the answer never tells a guesser which of them it was. Only a wrong code is **counted** (below).

**Response** `429` when the token is locked, a correct code included:

```json
{ "error": "MFA_LOCKED", "code": "MFA_LOCKED", "key": "token", "retryAfterSeconds": 540, "retryable": false, "message": "..." }
```

`Retry-After` carries the same number of seconds. Wait it; a locked attempt is not verified and spends no code.

### The lockout: wrong codes are counted

Every door that asks for a code counts the wrong ones, together and per token: the `X-TOTP-Code` header of any MFA-gated route, `POST /api/mfa/verify`, and the live code
that granting `mfa: "exempt"` costs. **5 wrong codes inside 15 minutes lock the token** — and the source address, where the address can be told apart: behind a
configured `TRUST_PROXY`, or when the socket's own address is a public one. Behind the default Docker gateway only the token is counted, so one token's guesses never lock
every administrator. From the sixth attempt on, the answer is `429 MFA_LOCKED` (`key` is `token` or `address`; the token is named when both are locked), `retryable: false`.
Each wrong code leaves the count 15 minutes after it was made, so a lock lifts one code at a time and `retryAfterSeconds` is the wait until the oldest leaves, never
below 1. A locked token is answered `429` even when it sends no code, so a client is not asked to prompt for one that cannot succeed.

Only a guess is counted. A request with no code, a replayed code, a stale (cached) code and a code sent while MFA is off are refused like a wrong code and counted for
nothing, so an administrator whose client resends a cached code is never locked out by it. The lock is kept in the server's memory (a restart clears it); each lock that
starts writes an `mfa.locked` [audit row](13-audit-log-api.md) and counts `ythril_mfa_lockouts_total` (see [metrics](11-setup-api.md)): **alert on a rise, and revoke the token**.
There is no way to lift a lock from the API; waiting is the recovery. Confirming a new enrolment counts too: five mistyped confirmation codes lock the token for that long, and
that includes the call that disables MFA.

---

### Disable MFA

```http
DELETE /api/mfa
```

**Response** `204`.

| Refusal | Meaning |
| --- | --- |
| `409` | MFA is not enabled |
| `409` | every administrator token that counts asks for a second factor (`mfa: "required"`), so none would be left without one; the second factor stays set up. Let one not ask for it first ([which tokens count](07-tokens-api.md#revoke-a-token)) |

---

## Conflicts API

Base path: `/api/conflicts`

Every route here has an MCP tool that runs the same act, with the same parameters, rights and answers: `list_conflicts`
(`spaceId` is its `space`), `get_conflict`, `resolve_conflict`, `bulk_resolve_conflicts`, `list_link_violations`,
`delete_link_violation` and `clear_link_violations` ([MCP](16-mcp.md#available-tools)). The seed route has none.

### List Conflicts

```http
GET /api/conflicts?spaceId=general&limit=50
```

Returns `{ conflicts: [...], returned: <n>, truncated: <bool>, total: <n> }`. The list is bounded — capped per space
and to a total across all accessible spaces — so a token spanning many spaces cannot force an unbounded
response. When `truncated` is `true` the caller has **not** seen every conflict (resolve some and re-list to
see the rest); `returned` is how many were included. The `link-violations` list is bounded the same way.

`total` is how many unresolved conflicts the caller can read (in `spaceId` when it is given), counted past the
page, so it stays right when the list is truncated. `limit` sizes the page, from `0` to `2000` (the default);
`limit=0` answers `total` with no rows, which is how to show a count without fetching the list. Any other value is
`400`.

**Every conflict has a `kind`.** `"copy"` is the one the list always held: a peer's copy of a file kept beside yours, with `conflictPath`. `"metadata"` (new) is a file's **metadata** that lost an equal-version tie to the copy a peer delivered ([sync protocol](../sync-protocol.md#files-at-an-equal-seq-q-426)): there is no copy of the file, so it has no `conflictPath`. It carries `losing`, the authored metadata this instance had and the peer's copy displaced (`description`, `descriptionSource`, `tags`, `properties`, `suppressEmbeddings`, `author`, `createdAt`, `updatedAt`, each only if it had one); `seq`, the version both copies shared; and `current`, the `description`, `descriptionSource`, `tags`, `properties` and `suppressEmbeddings` that stand on the file now (absent when the file is gone). A client written before `kind` existed reads a metadata conflict as a copy with no `conflictPath`: read `kind` first. Both kinds are one capability on this one route, under the same token rights.

**A `copy` row stands for every copy one peer sent of one file.** However many times a peer sends new bytes for a file you changed, the queue holds one row for that file and peer: `conflictPath` is the newest copy, `detectedAt` when it arrived or, for a copy of a version the peer went back to, when that was seen, and `copies` how many copies the row stands for (1 when there is only the one). `total` counts rows. A row keeps at most 50 copies besides its newest; past that the oldest leaves the row, and its bytes are deleted only when a copy the row keeps holds the same bytes. Otherwise the copy stays as an ordinary file in the space, listed on the Files page, where it can be removed, and the server logs a warning naming the copy, its file and the peer.

**Every row names the network the copy came through**, as `networkId` and `networkLabel`, when the token may see that network (`networks: read` on every space it carries, or the instance admin). Otherwise both are `null`, as they are when the server could not tell which network it was: a push that named no network, or one that does not carry the space with that peer, records the single network that does, and none when several do. A `metadata` conflict names the network that first delivered it.

---

### Get Conflict

```http
GET /api/conflicts/:id
```

Answers the row as the list does. A `copy` conflict also has:

| Field | Description |
|-------|-------------|
| `olderCopies` | The copies the newest replaced, newest first: `{ path, detectedAt }`, with `size` and `sha256` where known and the token may read the space's files |
| `original` | Your file: `{ exists, size, sha256, modifiedAt }`. A file that is gone is `exists: false`, never left out |
| `incoming` | The newest copy, in the same shape |

`original` and `incoming` are file content (a size and a hash), so they are answered only to a token holding `files: read` in the conflict's space; without it neither key is present. `size` and `sha256` are `null` when the server does not know them.

---

### Resolve a Conflict

```http
POST /api/conflicts/:id/resolve
```

```json
{
  "action": "keep-local",
  "rename": "report-v2.pdf",
  "targetSpaceId": "archive"
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `action` | yes | One of: `keep-local`, `keep-incoming`, `keep-both`, `save-to-space` |
| `rename` | no | New path for the conflict copy under `keep-both`, or the destination path in the target space for `save-to-space`. A string; an empty one is no rename |
| `targetSpaceId` | when `save-to-space` | Space the incoming file is **moved** into. A string naming a concrete space; a personal view id names none and is refused as a target the token has no access to (`403`) |

| Action | Result |
|--------|--------|
| `keep-local` | Deletes every copy of the row, keeps your file |
| `keep-incoming` | Replaces your file with the newest copy, and deletes the older ones. The one action that replaces a file: your local one. When the newest copy is gone, the newest older copy that is there takes its place, on the first resolution of the row only (a retry after a partial answer only deletes what is left) |
| `keep-both` | Keeps your file and every copy; with `rename`, moves the newest copy to that path (the older ones stay where they are) |
| `save-to-space` | **Moves** every copy to another space (they leave this one): the newest to `rename` or its own path, each older one to its own path; removes the conflict |

A `rename` applies to the newest copy only. A copy that arrives while a resolution runs is never closed by it: the row stays open with that copy, and the copies the resolution handled leave the row.

**A resolution leaves every file with its record.** A copy that is kept, here or in the target space, is recorded like a file you upload:
with this instance as its author, analysed and found by search. Under a new name it syncs like any file; under its conflict-copy name its
content is sent to no other instance. A copy that takes your file's place is recorded as a version that arrived from the peer: the record
names the new content, which is analysed anew, and the file's description, tags and properties stay.

**A resolution that an upload of the same file overtakes is `409` with `code: "write_race_lost"`.** When a file is uploaded while
`keep-incoming` puts the copy in its place, the one that was recorded last stands. An upload that is recorded before the copy is in place
leaves the copy and the conflict, and you choose again. One that is recorded after that replaces the chosen version, as any later upload
does, and the conflict is closed. While a space is wiped, deleted, renamed, restored or imported, a resolution that writes there is `409`
with that act's code (such as `space_being_wiped`), and the conflict stays open for the same choice later.

**A `metadata` conflict takes two of the four.** `keep-local` applies the displaced metadata (`losing`) again as an ordinary local edit of the file's metadata on THIS instance, so it takes a new version here, which other instances then receive as they receive any edit (nothing reaches into another instance's copy). It puts back every field the conflict's table shows: `description`, `descriptionSource`, `tags`, `properties` and `suppressEmbeddings`; a key the displaced metadata lacks is removed from the row, and the conflict closes only once the edit is made. When the file no longer has a metadata record it is `400` and the conflict stays (use `keep-incoming` to dismiss it); so is a row holding a property whose name contains a dot that the displaced metadata lacks, which cannot be removed (the answer names it), and a field that cannot be applied is never a silent `200`. A pair whose displaced and standing rows differ only in `author`, `createdAt` or `updatedAt` records no conflict at all, because its table would be empty. `keep-incoming` accepts the row that stands: the conflict closes and no row is touched. `keep-both` and `save-to-space` are `400` with `code: "not_a_file_copy"`, on the single route and as a bulk item's `code`, because there is no copy of the file to place. On the single route the answer depends on the conflict's kind and not on the target named: a `save-to-space` of a metadata conflict is `400 not_a_file_copy` before any check of the target space's rights.

`keep-both` with a `rename` and `save-to-space` put the copy where **you** chose, and they never replace what stands there:
a file, a directory, a symbolic link or a file record with no bytes yet (a peer's file whose content has not arrived) at
the destination is `409` with `code: "destination_exists"` and the destination's `path`. Nothing moves, and the conflict
stays open, so you can choose another name or space and resolve it again. A `rename` that goes through a file
(`a.txt/inside.txt`) is `409` with `code: "path_blocked"`. A `rename` that leaves the space, or goes through a link that does, is
`400`, and so is a `rename` into a path this instance keeps for itself (the conversion trees `_converted/` and `_extracted/`, a
retired per-type schema file `schemas/<space>_<kind>_<type>.json`, a conflict copy's own name). Every path of the conflict, the copy's and the original's, is resolved the same
checked way, so a conflict path that goes through a link out of the space is `400` for every action. `rename` and
`targetSpaceId` that are not strings are `400`, before any `403`.

**Every resolution changes files, so it needs `files:write` in the conflict's space** as well as `dataQuality:write`, for
every action and both kinds (`keep-both` without a `rename` and a metadata `keep-incoming` included). A conflict in a space
where the token lacks either answers `404` "Conflict not found", as for one it cannot see, and nothing changes. The MCP
tools `resolve_conflict` and `bulk_resolve_conflicts` ask the same.

`save-to-space` is a write of a file in the target space, so it needs `files:write` **there** too. Without it the answer is `403`, the same whether or not anything stands at the
destination, so a token that may not write in a space cannot learn what the space holds.

A placement is one hard link and the removal of the copy's old name, and a crash between the two leaves the copy under
both names. Resolving the same conflict again finishes it (the old name is removed) and does not refuse the file as an
occupant of its own destination. A foreign process writing at the destination in the very instant of the placement is
the one window left, on a file system that cannot make a hard link; it is the same limit as a move's (`05-files-api`).

**Response** `200`:

```json
{ "status": "resolved" }
```

When there is nothing to place, the answer says so and still closes the record:

```json
{ "status": "resolved", "resolved": "nothing-to-place" }
```

That is: no copy of the row is there any more (an earlier resolution placed it and failed to close the record), `save-to-space`
into the conflict's own space at the same path, or a `keep-both` `rename` equal to the conflict path. Nothing was placed or
replaced, and a client must not report that something was. `resolved` is a word this answer may gain values for, so a client
must **treat any other `resolved` value as resolved**: the record is closed whatever the word says, and a word it does not
know is shown as it is or ignored, never read as a failure.

When an older copy could not be handled (its deletion or move failed), the answer is still `200`, with a status of its own:

```json
{ "status": "partial", "olderFailed": [{ "path": "docs/file.conflict-peer-2026-12-01.md", "error": "...", "status": 500 }] }
```

The newest copy and every other older copy were handled; the row stays open with only the copies named in `olderFailed`.
Each entry has the shape of a bulk `failed[]` element without the `id`, and `error` is a sentence of the server's. A copy whose
deletion failed is only ever deleted by the next resolution of the row, whatever its action, so a retry with `keep-incoming` never
places a copy you chose to drop. A client must treat `partial` as "not closed": keep the row and show each path.

A stored conflict record whose path leads out of the space (an original or conflict path that goes through a link pointing
elsewhere) is `400` for every action, `keep-local` included, and no route clears such a record. That is cosmetic: nothing
outside the space was or is touched.

---

### Bulk Resolve Conflicts

```http
POST /api/conflicts/bulk-resolve
```

```json
{
  "ids": ["conflict-id-1", "conflict-id-2"],
  "action": "keep-local"
}
```

Accepts the same `action`, `rename`, and `targetSpaceId` fields as single resolve, under the same rules. Applies the action to all listed conflicts.
A `rename` shared by several ids is one destination, so the first conflict is placed there and the others are refused as occupied.
A malformed body, a `save-to-space` target the token may not write files in, and a personal view id as the target are one `400` or `403` for the whole request;
a refusal about one conflict is that conflict's failure, and the rest are resolved. A conflict in a space where the token
lacks `dataQuality:write` or `files:write` is that conflict's `{ id, error, status: 404 }`.

`ids` holds at most **2 000** — the most the conflict list returns — and every entry must be a non-empty string.
More, or anything else, is a `400` naming `ids`: each id is looked up across every space where the token holds both
`dataQuality: write` and `files: write`, one at a time, so the count is the cost. The rows named may hold at most **2 000**
copies in all (a row's `copies`); more is a `400` naming `copies` with `code: "too_many_copies"`, answered after the lookups and before any file is touched.

An older copy that could not be handled is a `failed[]` element of its own, with the row's `id` and the copy's `path`, and that
row is not counted in `resolved`: it stays open with the copies that failed, as the single route's `partial` answer leaves it.

**Response** `200`:

```json
{
  "resolved": 1,
  "failed": [
    { "id": "conflict-id-2", "error": "'taken.txt' already exists where the copy would be placed, ...", "code": "destination_exists", "status": 409, "path": "taken.txt" }
  ]
}
```

A `failed[]` element is `{ id, error, code?, status?, path? }`. `error` is a sentence of the server's, never the file system's own
words (which name the server's data directory). A refusal of a file act carries its `code` (the same codes
[Files](05-files-api.md) lists, such as `destination_exists`, `write_race_lost` and `storage_exceeded`), its HTTP `status` and, when it names one, the `path`; a conflict that does not exist is `{ id, error, status: 404 }`;
a path outside the space is `status: 400`. `code` is present when the answer has one, as a file act's refusal and a refused write do. A choice that stores a file in a space that is
being wiped, deleted, renamed, restored or imported into is refused with `status: 409` and that act's code (such as `space_being_wiped`),
as the single resolve is; the conflict stays open for the same choice later. An error in the server's own code is `{ error: "Internal server error", code: "internal", status: 500 }` (it used to be reported as a file-system fault, which now means only a failure of the file system), and a failure to reach another host is `status: 502`. A copy that was already gone counts in `resolved`
(it closed the record), not in `failed`.

---

### List Link Violations

```http
GET /api/conflicts/link-violations
```

Returns sync-ingested documents that violate strict linkage rules.

<!-- replicated-family-order -->
**A reference is checked once its transfer is whole, and a dangling end is ONE record.** A pull checks the edges
and links it received after every record family of the space's transfer has landed — and still checks what landed
when a later family's fetch fails mid-cycle. A sender pushes one family per request, **targets first**: facts,
entities, chrono, file metadata, then edges, then links. So when an edge or a link is pushed, every record it may
point at that the same cycle carries is already here, and the push door checks after each request with the
families still to come in that order left unjudged. Either way, an edge to a chrono entry or a link to a file that
arrives in the same transfer is never recorded missing. A family whose transfer stopped early (a page cap, a failed
write, a failed fetch) leaves its targets unchecked that cycle: on a pull the later families wait for it, and on a
push the sender still sends the edges and links (the push mark is one number per space, so leaving them out would
let it pass them) but names the target families that stopped in the request's `incomplete` field, so a receiver
that reads it counts them among the families still to come and records nothing missing for them in that request.
A receiver from before this field judges those references as it did, and may record one whose target is still
coming; the next cycle delivers the target, and the record is not added a second time (below). A violation's `_id` is derived from the document,
the field and the target, so receiving the same edge again adds no second record, and `link_violation.created` fires
once, for the new one.

**From a sender older than this release**, which pushes in the old order (edges before chrono entries, links
before file metadata), an edge to a chrono entry or a link to a file created in the same interval can still be
recorded missing; dismiss it once the target is here. The check runs after the push is answered, so a slow store
never holds the push past the sender's timeout.

`docType` is `entity`, `edge`, `fact`, `chrono` or **`file`**. A file's links are checked like any other
record's, so `docType: "file"` is a value a caller must expect — and for that one `docId` is the file's
**path** rather than a UUID, because that is what identifies a file in a space.

**Response** `200`:

```json
{
  "violations": [
    {
      "_id": "uuid",
      "spaceId": "general",
      "docId": "uuid",
      "docType": "edge",
      "field": "from",
      "reason": "from must be UUID v4 when strictLinkage is enabled",
      "peerInstanceId": "peer-uuid",
      "detectedAt": "2026-04-12T12:00:00.000Z"
    },
    {
      "_id": "uuid",
      "spaceId": "general",
      "docId": "handbook/onboarding.md",
      "docType": "file",
      "field": "file.entity",
      "reason": "file.entity references non-existent entity '…'",
      "peerInstanceId": "peer-uuid",
      "detectedAt": "2026-04-12T12:00:00.000Z"
    }
  ]
}
```

---

### Dismiss a Link Violation

```http
DELETE /api/conflicts/link-violations/:id
```

**Response** `204` when dismissed, `404` when not found. The MCP tool `delete_link_violation` answers the `204` as
`{ "dismissed": 1 }`, since a tool's answer always carries a body.

---

### Dismiss All Link Violations

```http
DELETE /api/conflicts/link-violations
```

**Response** `200`:

```json
{ "dismissed": 12 }
```

---

### Seed a Conflict (Testing Utility)

```http
POST /api/conflicts/seed
Authorization: Bearer <admin-token>
```

Records a synthetic conflict copy for test scenarios, through the same writer a peer's copy goes through: a second seed of the same
`originalPath` and peer is a second copy in the same row. **Admin only** (`requireAdmin`) — a non-admin token, even one with access to the space, gets `403 "Admin token required"`.

```json
{
  "spaceId": "general",
  "originalPath": "docs/file.md",
  "conflictPath": "docs/file.conflict.md",
  "peerInstanceId": "peer-uuid",
  "peerInstanceLabel": "Peer Brain"
}
```

`spaceId`, `originalPath` and `conflictPath` are required strings. An `_id` or `detectedAt` in the body is ignored: the row's id
is derived from the space, the path and the peer, and the copy is stamped when it is recorded.

**Response** `201`, naming the row the copy is in:

```json
{ "id": "1f0c9a52-6d1e-4b7a-9c3e-2a8d5e4f6b71" }
```

If the authenticated token has no access to `spaceId`, response is `403`.

---
