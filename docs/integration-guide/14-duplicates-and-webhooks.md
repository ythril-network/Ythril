# Duplicates & Webhooks

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Duplicate Scanner & Action Rules

A background scanner can sweep a space for **semantically duplicate** records and act on them according to per-space rules. It complements the interactive insert-time check ([Duplicate Detection on Insert](#duplicate-detection-on-insert)) but is independent of it: the scanner finds duplicates among **all** records — including those inserted with `checkDuplicates` off — and re-evaluates a pair whenever either record changes (a **dismissed** pair re-opens only when its content materially changes, not on a bare re-embed/re-sync — see below).

**Off by default.** Enable it in `config.json`:

```jsonc
{
  "dupeScanner": {
    "enabled": true,
    "schedule": "0 3 * * *",   // cron — nightly at 03:00 (default)
    "threshold": 0.92,          // cosine score at/above which a pair is a candidate
    "batchSize": 200,           // records fetched per DB batch
    "maxPerRun": 5000,          // max records scanned per space per run
    "types": ["fact", "entity", "chrono"]   // the default set
  }
}
```

> **`types` defaults to `["fact", "entity", "chrono"]`.** Chrono joined the default sweep because logging
> the same event twice is one of the commonest ways a knowledge base goes redundant, and nothing was looking
> for it. On an instance that already had the scanner enabled, the first run after upgrading starts chrono
> from cursor zero — that is a normal first pass, bounded by `maxPerRun` like any other. Set `types`
> explicitly to opt back out.

**How the sweep works.** Each run walks a space's records ordered by `seq` (the monotonic sequence number that advances on every create *and* update), resuming from a per-(space, type) cursor. For each record it runs a vector search using the record's **stored** embedding (no re-embedding) and, for every match at or above `threshold`, applies the space's rules. Because updates advance `seq`, an edited record is re-scanned automatically; because the cursor is `seq`-based (not time-based), a record inserted with insert-time checking disabled is still covered. `maxPerRun` bounds the work per run so the initial full pass spreads across nights rather than one heavy burst. Records relayed from several authors can share a `seq`, so the cursor is a position `(seq, _id)` within that order: a run that ends in the middle of records sharing a `seq` (a batch boundary, or `maxPerRun`) resumes at the next record rather than skipping the rest. A cursor written by an earlier build holds the `seq` alone, so the first run after an upgrade scans the records at that one `seq` once more — a pair already recorded is recorded again as itself, and nothing below it is read again. **A type whose vector index is not ready holds its position.** When a record's search answers `index_not_ready` (the index is being built or rebuilt over records it should serve), the run ends that type without moving its cursor, and the next run reads the same records once the index serves, so no record is marked scanned without its duplicates having been looked for. The hold is counted (`ythril_scan_holds_total{scanner="dupe"}`), the scan's answer names it (`indexHeld`, [below](#a-scan-that-held-a-type)), and a type that has been held for **20 hours** or more is warned in the server log, once per 20 hours per type: a hold of one run is the ordinary case of an index that is being built, and the warning goes by the hold's age and not by a count of runs, because a manual scan is a run too. The clock starts at the first hold and only a run that ends without a hold clears it; a rescan (`POST /api/duplicates/scan`) keeps it. A type whose index is unavailable (it refuses the search for another reason, `index_unavailable`) does not hold the scan: waiting would not help, so the scanner moves on, and recall names the index in the server log (once per collection per ten minutes).

**Real-time evaluation (optional).** Set `dupeRulesOnInsert: true` on a space (Settings → Spaces → Duplicates, or `PATCH /api/spaces/:id`) to also apply the rules the moment a record is inserted, not only on the scheduled scan. Evaluation is fire-and-forget (it never blocks or fails the write) and applies to **all** inserts, including bulk — leave it off for scan-time-only. Default off. Note that with an `automerge` rule, real-time evaluation can absorb a just-inserted entity moments after the write returns.

### Action rules

Rules live on the space (local, not synced/governed) and are edited under **Settings → Spaces → (a space) → Duplicates**, or via `PATCH /api/spaces/:id`:

```jsonc
{
  "dupeRules": [
    { "minScore": 0.98, "action": "automerge" },
    { "minScore": 0.90, "action": "notify", "types": ["entity", "fact"] }
  ],
  "dupeMergeSurvivor": "older"   // which record survives an automerge (default: older = lower seq)
}
```

Rules are evaluated **highest `minScore` first**; the first match decides the action. No matching rule ⇒ `flag`.

| Action | Effect |
|--------|--------|
| `flag` | Record a reviewable candidate (default; non-destructive). |
| `automerge` | **Entities only.** Merge losslessly using the existing entity merge (unions edges, tags, and non-conflicting properties). If the two records set the same property to *different* values, the merge is not lossless — it is **not** performed and the pair falls back to `flag`. The survivor is the older record by default (`dupeMergeSurvivor`). A merge every door refuses is refused here too and the pair stays open for review — a survivor a `strict` schema would refuse, or an absorbed entity with more edges, links and face labels than one merge relinks (`merge_too_large`, [04b](04b-graph-api.md#merge-two-entities)). The scan logs ONE warning per refused pair naming both records and the reason, and skips the pair until either record changes. |
| `notify` | Emit a `duplicate.detected` webhook with both full records + the score. By default this goes to your webhook **subscriptions** (subscribe your automation, e.g. an n8n workflow, to `duplicate.detected` for the space); set a rule-level `webhookUrl` to POST directly to a specific (SSRF-validated) endpoint instead. Your automation can then apply custom logic and call back the API (`graph_merge`, delete, etc.). |

An action runs once per pair; it re-runs only after one of the records changes. **A dismissed pair is content-gated:** it stays dismissed when a record is merely re-written with the *same* content — a re-embed, a peer re-sync, an index rebuild (all of which advance `seq`) — but it **re-opens automatically when the pair's content materially changes** (a real edit to the embedded text). This is why a routine re-embed no longer resurfaces every pair you already dismissed, while a genuine edit still comes back for review. You can also bring a dismissed pair back manually at any time by re-rating it (`POST /api/duplicates/:id/reopen`, or the **Re-rate** button in the UI). Mechanically, dismissal records a fingerprint of both records' embedded text; the scanner re-opens the pair only when that fingerprint no longer matches.

### Candidate review API

Base path: `/api/duplicates`.

Each route but the scan has an MCP tool that runs the same act, with the same parameters, rights and answers:
`list_duplicates`, `merge_duplicate`, `dismiss_duplicate` and `reopen_duplicate`; the contradiction routes below have
`list_contradictions`, `scan_contradictions`, `resolve_contradiction`, `dismiss_contradiction` and `reopen_contradiction`
([MCP](16-mcp.md#available-tools)). The duplicates scan has no tool yet: it can merge entities under a space's automerge rule,
and who may start such a merge is an open decision. A list that names a `space` the token may not read the queue of answers
`403`, as the conflict list does. `scan_contradictions` naming a space where the token lacks `dataQuality` write scans
nothing and answers `200` with `scannedSpaces: 0`.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/api/duplicates?status=open&space=<id>&limit=100&skip=0` | any token (space-scoped) | List candidates, one page. `status` = `open` (default), `dismissed`, or `all`. |
| `POST` | `/api/duplicates/:id/dismiss` | `dataQuality` write | Mark a pair reviewed / not-a-duplicate. A later re-embed/re-sync will not resurface it; a real content change will. |
| `POST` | `/api/duplicates/:id/reopen` | `dataQuality` write | Manually re-rate a **dismissed** pair back onto the open list. `404` if the pair is not currently dismissed. |
| `POST` | `/api/duplicates/:id/merge` | `dataQuality` write **and** `knowledge` write, in the pair's space | Merge an entity candidate losslessly. `409` with the merge plan if there is a value conflict; `422 merge_too_large` (with `relinks` and `bound`), `422 source-addresses-over-bound` (with `count` and `bound`) or `400` for a survivor a `strict` schema refuses (the standard refusal body, naming only what the merge introduced), before anything is written — the same answers as the entity merge route ([04b](04b-graph-api.md#merge-two-entities)). When the too-large refusal says merging the other way round fits, this route takes its direction from the space's `dupeMergeSurvivor`, so it is the setting that changes it; the entity merge route and `graph_merge` take the two ids in either order. A merge deletes the absorbed entity, so it needs the same `knowledge` write as the entity merge and `graph_merge`. A candidate in a space where the token lacks either answers `404`, so the refusal does not reveal that the candidate exists. |
| `POST` | `/api/duplicates/scan?space=<id>` | `dataQuality` write + MFA | Trigger an on-demand full re-scan. It only ever touches spaces where the token holds `dataQuality` write — naming one it does not answers `404`. Requires `X-TOTP-Code` when MFA is enabled. Answers `{ scannedSpaces, scanned, pairs, indexHeld, failedSpaces }` — see [a scan that could not scan a space](#a-scan-that-could-not-scan-a-space) and [a scan that held a type](#a-scan-that-held-a-type). |

These routes name no space: each one looks the candidate up only in the spaces where the token holds the rung in
the Auth column, so a candidate in any other space is `404`, never `403`.

**Paged, and it says so** (`Q-127`): `limit` (default 100, held to 500) and `skip`, and every answer carries `count` (rows in this page), `total` (every matching candidate across the spaces), `limit`, `skip`, `truncated` and `nextSkip` exactly when there are more — the fields every paged list answers with. It used to stop at 500 with nothing saying so. Across several spaces `skip + limit` is held to 5000 and refused past it; page one space for a deeper sweep. `maxChars` / `maxBytes` bound the body. `skip` goes to 10 000: a list that would go on past it answers its last reachable page with **`capped: true`** and no `nextSkip` (`truncated` stays true), so a reader that follows `nextSkip` ends there instead of on a `400`; narrow with `space` or `status` for the rest. A pair's `aSummary`, `bSummary` and `negationAsymmetry` are knowledge content: they are answered only to a token that may read knowledge in the pair's space. The web UI reads every page.

A candidate is `{ id, spaceId, type, aId, aSummary, bId, bSummary, score, status, resolution?, contradiction, negationAsymmetry?, detectedAt, updatedAt }`. The web UI (a space's **Brain → Review** tab) lists that space's candidates with dismiss / merge / re-rate actions, a **search box** (handy for a large dismissed pile), and a "Scan now" button.

#### Is the pair the same, or the opposite? (`contradiction`, `negationAsymmetry`)

A high similarity score means the two records are **about** the same thing. It does not say they **agree**.
*"Ship the rough version today"* and *"take the extra days and never ship a rough version"* score ~0.97 and
mean opposite things, and neither sets a conflicting property, so the structured contradiction check has
nothing to fire on. If an automated pass merges that pair, it destroys the fact that someone changed their
mind — so every candidate now carries what is known about the disagreement question.

**`contradiction` is a tri-state, never a bare absence**, because "checked, they do not disagree" and "nobody
has looked" license opposite actions:

| value | meaning | safe to merge automatically? |
|---|---|---|
| `{ "checked": true, "found": true, "basis": …, "confidence": …, "status": …, "id": … }` | this exact pair is a known contradiction — the same record you would get from `/api/contradictions` | **No** |
| `{ "checked": true, "found": false }` | the contradiction scanner has run over this space and did not flag this pair | Yes, as far as this signal goes |
| `{ "checked": false, "reason": "no-judge-configured" }` | no NLI judge is configured, so only the structured field check ever ran. Nothing here has looked at meaning | **Unknown — do not treat as clean** |
| `{ "checked": false, "reason": "never-scanned" }` | the contradiction scanner has never produced a row for this space | **Unknown — do not treat as clean** |

**`negationAsymmetry: true`** is a cheap **lexical** cue: one summary contains negation words ("not",
"never", "cannot", "without", …) that the other does not. It is present only when true.

> **It is a reason to read the pair, not a verdict on it.** It is not semantic: `"approved"` versus
> `"rejected"` contradict with no negation word at all and will not raise it, and two records that both say
> "do not ship on Friday" agree while both negating — which is why the cue requires the negation to be
> *asymmetric* rather than merely present. Use it to decide what a human or a model should look at; use
> `contradiction` to decide what not to merge.

#### A scan that could not scan a space

`POST /api/duplicates/scan` and `POST /api/contradictions/scan` answer alike when a space fails. A space whose scan fails does not
end the request: every other space is still scanned, the answer is `200`, and **`failedSpaces`** names the ones that failed.

```json
{ "scannedSpaces": 3, "scanned": 412, "pairs": 7,
  "indexHeld": [ { "spaceId": "work", "type": "fact" } ],
  "failedSpaces": [ { "spaceId": "notes", "reason": "A store-side failure stopped this operation. …" } ] }
```

- `failedSpaces` is **always present**, `[]` when every space was scanned, so read its length without a guard. Each entry is
  `{ spaceId, reason }`.
- `reason` is in Ythril's words and never the database driver's: the driver's text, which can name collections and values, is in
  the Server Log (`Dupe scan failed for space '<id>': … — retried next scan`, `Contradiction scan failed for space '<id>': …`), once
  per ten minutes per space.
- `scannedSpaces` counts the spaces that were **scanned**, so it is the number of spaces asked less `failedSpaces.length`.
  `scanned` and the rest of the counts are over those spaces only.
- A store that is **not answering** (a timeout, or no connection) still ends the request — the next space would wait the same
  time — and answers the retryable `503` with `Retry-After`, as every route does. A space left unscanned by it is not listed.
- There is no MCP tool for the duplicates scan (it waits on a decision: a scan can merge entities without `knowledge: write`;
  start it from the Brain's Review tab or this API), so `POST /api/duplicates/scan`'s answer has no MCP twin. `scan_contradictions`
  answers the same fields (`scannedSpaces`, `scanned`, `pairs`, `indexHeld`, `failedSpaces`).

#### A scan that held a type

A scan can also finish without having looked at every record: a type whose neighbour search ran over a vector index that was **not
ready** (being built, rebuilt or absent over records it should serve) keeps its position, and the next run reads the same records
again once the index serves. The `200` says so, in **`indexHeld`**, so a count over a held scan is never read as a finished one
("0 found" is "nothing disagrees" only over records that were compared).

- `indexHeld` is **always present**, `[]` when nothing held. Each entry is `{ spaceId, type }`, and on `POST /api/contradictions/scan`
  also **`pass`** (`structured` or `nli`): the contradiction scanner keeps one cursor per pass and type, and each holds on its own.
- It lists only spaces the scan covered, which are the spaces where the token holds `dataQuality` write: a token is never told that
  a space it cannot scan has an index that is not ready.
- Only an index that is **not ready** holds. An index that exists and refuses for another reason (`index_unavailable`: a dimension
  mismatch, a failed index) does not: waiting would stall the type until an operator repairs it, so the scan moves on and recall names
  the index in the server log. A judge that was unreachable is its own signal, `nliStalled`, and is not an index hold.
- The Review tab says so in its own message when `indexHeld` names a type, in every language, beside the judge's and a failed space's.

### Contradictions API

Base path: `/api/contradictions`. Mirrors the duplicates API — same space scoping, same content-gated
sticky dismissal — because the Review tab presents both under one vocabulary.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/api/contradictions?status=open&space=<id>&limit=100&skip=0` | any token (space-scoped) | List candidates, one page, paged exactly as duplicates are. `status` = `open` (default), `dismissed`, `resolved`, or `all`. The answer carries `nliConfigured` (boolean): whether the model-judged pass is among the ones that run here, so a client can tell an empty list from a judge that never ran (the structured pass needs no model). |
| `POST` | `/api/contradictions/:id/dismiss` | `dataQuality` write; **and** `knowledge` write for a finding an unfinished resolve claimed | Reviewed / not a real disagreement. Content-gated exactly like a duplicate dismissal. A **resolved** finding is refused `409` `{ code: "alreadyResolved", resolution }` and left as it is (its edge and mark stand); `404` when there is no such finding. Releases an unfinished resolve's claim and answers its `notes` (below). |
| `POST` | `/api/contradictions/:id/reopen` | as dismiss | Bring a **dismissed** pair back onto the open list. `404` if it is not currently dismissed. |
| `POST` | `/api/contradictions/:id/resolve` | `dataQuality` write **and** `knowledge` write, in the pair's space | Body `{ "resolution": "edited" \| "linked" \| "superseded" }`. Records HOW a human settled it. `superseded` also needs `"winner": "a" \| "b"` — see below. |
| `POST` | `/api/contradictions/scan?space=<id>` | `dataQuality` write + MFA | Run the sweep now, over the spaces where the token holds `dataQuality` write. Answers `{ scannedSpaces, scanned, found, judgedPairs, modelCalls, nliStalled, indexHeld, budgetExhausted, failedSpaces }`: `nliStalled: true` if it stopped because the judge was unavailable, `indexHeld` the types it kept for an index that was not ready ([below](#a-scan-that-held-a-type)), and `failedSpaces` as [below](#a-scan-that-could-not-scan-a-space). |

A candidate is `{ id, spaceId, type, aId, aSummary, bId, bSummary, basis, confidence, fields?, truncated?,
status, resolution?, supersededId?, resolvedBy?, notes?, resolving?, detectedAt, updatedAt }`. `resolving`
(`{ resolution, winner?, at }`) is a resolve's claim that has not closed — see below.

**`truncated: true` means the judge probably did not read the whole record.** Encoder NLI models cap at ~512
tokens; a record whose text runs to thousands of characters is judged on its opening paragraphs, and the
confidence comes back looking completely normal — so a confident verdict about the first page is otherwise
indistinguishable from a confident verdict about the record. Treat such a finding as a prompt to read both
records yourself rather than as a settled answer.

Two things it deliberately is not:

- **It is a proxy, not a measurement.** Ythril does not truncate anything; the model does, invisibly, and we
  cannot know the configured model's tokenizer. The flag fires on a conservative character length, so it
  under-reports rather than crying wolf.
- **Its absence is not a guarantee.** No flag means "not long enough to be worth warning about", not "the
  whole text was read". It never appears on a `structured-field` verdict, because that pass compares whole
  property values and no model window is involved.

**`basis` is the important field.** `structured-field` means the two records set the same single-valued
property to different values — deterministic, `confidence` is 1, and `fields` names the offending keys and
both values. `nli` means an entailment model judged the free text, and `confidence` is its score. A reviewer
must be able to tell *"these disagree on `port`"* from *"a model thinks these disagree"*, so do not flatten
the two into one number.

Within `fields`, **`aValue` belongs to `aId` and `bValue` to `bId`** — the sides are named by the record ids
on the candidate, never by the order the sweep happened to encounter them in. Earlier releases did not
re-attribute them when a pair was met the other way round, so roughly half of all `structured-field` findings
reported each value against the other record; the finding was real, only its evidence was inverted. If you
have stored or forwarded findings from before this fix, re-scan rather than trusting their `fields`.

**Contradictions are never merged.** Two records that disagree are both real, and which one is wrong is a
judgement call — so `resolve` records the outcome and leaves the records to the normal edit paths.

| `resolution` | Means |
|---|---|
| `edited` | Someone corrected a record. |
| `linked` | The reviewer drew a `contradicts`/`supersedes` edge by hand instead of changing either record. |
| `superseded` | **The reviewer picked a winner.** Requires `winner: "a"` or `"b"`. |

#### `superseded` — picking a winner

The commonest real decision about two disagreeing records is *"this one is right, that one is stale"*, and
neither of the other two says it. `superseded` records that judgement **and acts on it**:

```http
POST /api/contradictions/:id/resolve
{ "resolution": "superseded", "winner": "a" }

→ 200 {
    "status": "resolved", "resolution": "superseded",
    "supersededId": "<the b record>",         // the one judged out of date
    "resolvedBy": "ops-automation",           // the token's NAME, never the token
    "edge": { "id": "…", "from": "<a>", "to": "<b>", "label": "supersedes" },
    "markedRecord": true,
    "notes": []                               // what it could not do as asked, by code — see below
  }
```

- **Nothing is deleted or absorbed.** That is the line between this and a duplicate merge: a merge is lossless
  because the two records are the same thing, and a contradiction is not — the loser is a real record that was
  true, or was believed, and its history is the point. Both records still exist afterwards; one now carries a
  `supersedes` edge pointing at it, and the finding names it in `supersededId`.
- **`winner` is required and never guessed.** Omitting it is a `400`, and so is sending it with any other
  resolution. Guessing which record a reviewer meant to keep is the one mistake this endpoint must not make.
- **Repeating the SAME choice is safe, and converges.** An edge's identity is `(from, to, label)` (and the start of its period when set), so
  resolving the same pair twice lands on the same edge rather than accumulating duplicates, and a loser that
  already carries the mark is not written again (its `seq` and `updatedAt` do not move).
- **A DIFFERENT choice is refused: `409`, `code: "resolvedOtherwise"`.** The choice is recorded on the
  finding before anything else is written, so a second resolve that picks the other winner — a retry that
  changed its mind, or a second reviewer at the same moment — is refused having written nothing, and the
  space can never hold two `supersedes` edges pointing opposite ways. The body names the choice that stands
  (`resolution`, `winner`). The same applies to `edited`/`linked` on a finding resolved another way. Two
  resolves of the SAME choice at once both answer `200`.
- **A claim nobody finishes does not pin the choice.** While a claim stands the finding carries `resolving`
  (`{ resolution, winner?, at, wrote? }`) on `GET /api/contradictions`. The claim records what its resolve
  writes, just before each write: `wrote.edgeId` (the `supersedes` edge it draws) and `wrote.markedId` (the
  record it marks). The same choice finishes it; `dismiss` and `reopen` release it; and once it is older than
  ten minutes any other choice (`superseded`, `edited` or `linked`) may take it over. A release or takeover
  undoes **exactly what the claim recorded** — that edge deleted, that mark lifted — and says so in a note
  (`oppositeChoiceUndone`; on a takeover also in `written.undone`). Nothing a claim did not record is ever
  touched: a mark set by hand or by another pair, or an edge drawn by hand, stays — and so does a mark the claim
  recorded that another pair has since come to rely on (another `supersedes` edge points at the record, or
  another resolved finding names it as its loser): a `markKept` note says so (`written.undone.markKept`). A
  slow resolver whose claim was taken over stops at its next write, undoes what it wrote, and answers `409`
  with `written`; the takeover runs its undo once more just before it closes, so an effect the slow resolver
  landed late is cleared too.
- **A resolve of a finding already resolved the same way writes nothing.** It answers `200` from what the
  finding recorded.
- **A store failure part-way is a `503` that says what was written.** It is retryable (`Retry-After`) and
  carries `written: { edge, markedRecord, closed }`; retrying the same choice finishes the rest without a
  second edge. Earlier releases said nothing of what had landed.
- **Facts, entities, chrono entries and files all get the edge.** The walk follows an edge to a fact, chrono
  entry or file since 5.0. Branch on `edge` in the response if your automation depends on the link: when it
  is absent, `notes` says why.

#### `notes` — what the resolve could not do as asked

**The reviewer's judgement is kept even when the link cannot be drawn.** The loser is marked and the finding
closed, and `notes` lists, one entry per outcome, what did not happen. Each note is flat:
`{ code, detail, label?, rule? }` — branch on `code`; `detail` is the server's English sentence; `label` and
`rule` fill a client's own wording. The notes are kept on the finding, so `GET /api/contradictions?status=resolved`
shows them too. `note` (one string, the details joined) is still returned for an older client.

| `code` | Means | What still happened |
|---|---|---|
| `linkRefused` | The space's edge schema refused the `supersedes` edge — a `functional` label that already has a target, an `endpoints` rule the pair does not meet. `label` is the edge label, `rule` the rule(s) that refused it. | The loser is marked and the finding closed. Earlier releases answered this `500`, with the loser already marked and the finding still open. |
| `winnerGone` | The record kept no longer exists. | No edge; the loser is marked; the finding closed. |
| `loserGone` | The record judged stale no longer exists. | No edge, nothing marked (`markedRecord: false`); the finding closed. |
| `edgePairUnlinkable` | The pair are edges (a scanner configured to cover them), and an edge cannot be the endpoint of an edge. | The loser is marked and the finding closed. |
| `oppositeChoiceUndone` | An unfinished resolve of this pair — taken over as stale, or released by `dismiss` or `reopen` — had something it wrote taken back; `detail` names the edge deleted and the record whose mark was lifted. | Only what that claim recorded was undone; the resolve (or dismiss, reopen) then went on as asked. |
| `markKept` | That unfinished resolve had marked a record that another resolved pair now relies on (another `supersedes` edge points at it, or another resolved finding names it as its loser), so the mark was kept; `detail` names the record. | The mark stands; the rest went on as asked. Sent alone, or beside `oppositeChoiceUndone` when an edge was still deleted. |

A store failure is never reported as a note: a refusal is the space's rules speaking, and a failure is the
`503` above.

- **The LOSING RECORD is marked, which is the part that reaches retrieval.** Before 5.0 `supersededId` was
  written onto the review finding and nowhere else, so resolving a contradiction changed nothing about what
  the next `recall` returned: both claims came back ranked together with nothing to choose between them. The
  loser now carries `superseded: true` on the record itself, and `markedRecord` in the response says the
  mark landed:

  ```json
  { "status": "resolved", "resolution": "superseded", "supersededId": "…", "markedRecord": true,
    "edge": { "id": "…", "from": "<winner>", "to": "<loser>", "label": "supersedes" } }
  ```

  It keeps its vector and keeps ranking — see
  [Marking a record as no longer true](04f-write-semantics.md#marking-a-record-as-no-longer-true).

`supersededId`, `resolvedBy` and `notes` are also returned on the candidate by `GET /api/contradictions`, so a later
reviewer can see who settled it and which side they judged stale without reading the audit log.

**`nliStalled`** is surfaced rather than swallowed: a sweep that stopped because the NLI judge was
unreachable has *not* cleared the space, and that must be distinguishable from a genuinely clean result.

**Scheduling the sweep.** Off by default, and **its own switch** — enabling the duplicate scanner must not
silently start paying for model inference, since the NLI pass is a call per candidate pair and, with an
external endpoint, sends record text off the instance:

```jsonc
{
  "contradictionScanner": {
    "enabled": true,
    "schedule": "30 3 * * *",       // cron — 03:30 daily (default), half an hour after the dupe sweep
    "structuredThreshold": 0.92,    // similarity floor for the free deterministic pass (default)
    "nliThreshold": 0.92,           // floor for the model pass (default)
    "maxJudgedPairsPerRun": 0,      // judge CALLS per run. 0 = unlimited (local default); 2000 for a remote judge
    "batchSize": 200,
    "maxPerRun": 5000
  }
}
```

> **These thresholds are not raw cosine.** `$vectorSearch` normalises cosine similarity to `(1 + cos) / 2`,
> and that is the number compared here. So **0.92 ⇒ cosine 0.84**, **0.85 ⇒ cosine 0.70**, and a
> reasonable-looking **0.70 ⇒ cosine 0.40** — where a lot of barely-related text sits. Read these as cosine
> and you will set them roughly twice as loose as you intended.

**Should you lower it?** In principle 0.92 asks *"are these the same record?"* rather than *"do these
disagree?"*, so a lower floor should surface contradictions between records that are related but not
near-identical. In practice that was hard to reproduce: two deliberately-constructed contradicting pairs
still scored 0.9479 and 0.9259, because records sharing a subject embed close together even when their
descriptions diverge sharply. The default is therefore left at 0.92 — but if you see real contradictions
being missed in your data, this is the knob, and lowering it costs nothing on the structured pass.

**Why the model-pass defaults depend on where the judge runs.** The judge is an MNLI *encoder* — one
forward pass returning three labels, not a generative model — so it is not slow. What differs is that every
pair judged by a **remote** endpoint is record text leaving the instance, and that cost does not shrink with
a faster model or a bigger GPU. So a loopback sidecar gets the same wide floor as the free pass and no pair
cap, while a remote endpoint defaults to the strict floor plus a per-run budget. Override any of it.

> These defaults are **reasoned, not benchmarked** — no NLI sidecar ships with the stack, so there was
> nothing to time against. That is precisely why they are all configurable.

`POST /scan` reports **two** counts, because they answer different questions:

| Field | Means |
|-------|-------|
| `modelCalls` | Requests the NLI endpoint actually served. This is what a remote judge bills you for and what its own request log shows — and it is what `maxJudgedPairsPerRun` bounds. |
| `judgedPairs` | Unique pairs the judge answered *usefully* for. What the sweep **settled**. |

They legitimately differ: a below-threshold answer costs a call and settles nothing, and an unreachable judge
still received the record text. Compare your endpoint's counter against `modelCalls`, not `judgedPairs`.

> **If you measured a 2× gap against your judge's counter on an earlier release, it was real** — and it was
> not only a counting difference. Two mechanisms each doubled the calls. The deterministic pass tried to avoid
> spending the model by demanding an impossible confidence, but a confidence floor is applied to the
> *response*: the request went out, your text egressed, the endpoint billed it, and only then was the answer
> discarded. And a mutually-similar pair was judged from both sides as the sweep walked the space, with the
> second judgement only overwriting the first row. Both are fixed: the deterministic pass now reaches no
> endpoint at all, and a pair is judged once per sweep. Expect a sweep of the same space to cost
> substantially less than it used to.

Plus *distinct* incomplete endings, each its own signal: `nliStalled` means the judge was unreachable and **nothing**
was settled (the cursor is parked), `indexHeld` names a type whose neighbour search ran over an index that was not ready, so its
cursors (both passes, each on its own) stay at the seed before the one that was not searched and nothing is judged for it or
the seeds behind it, and `budgetExhausted` means the pairs it judged **are** settled and the next run continues from there.
None should be read as a clean result. A hold is counted (`ythril_scan_holds_total{scanner="contradiction"}`) and warned in the
server log once it has lasted **20 hours** or more, exactly as the duplicate scan's is; `nliStalled` is not counted there.

Until it is enabled, contradictions are found **only** when somebody runs `POST /api/contradictions/scan`
by hand — so the Review tab's Contradictions view stays empty on an instance nobody has scanned manually.
An invalid cron expression is refused at boot with a warning rather than silently ignored, and a scheduled
run that parks because the judge was unreachable logs that it did **not** clear the queue.

**Retention.** A background prune (every 6 hours, always on, no configuration) removes review findings that
can never resurface: those whose records have been deleted, and duplicate pairs resolved by **merge** — the
absorbed record is gone, so the pair cannot be detected again. Everything else is kept indefinitely, on
purpose: deleting a **dismissed** finding would forget the dismissal and let the next sweep re-flag the same
pair, and deleting a resolution whose records still exist invites the same. Findings are small; re-asking a
settled question is expensive.

**What the sweep covers.** Facts, entities and **chrono** entries. For a chrono pair the structured pass
compares the stored `status` as well as `properties` — the dates are deliberately not compared, for the
reason given under [Duplicate Detection on Insert](#what-counts-as-a-claim). Edges are excluded until edge
labels can declare which relations are single-valued (without that, `knows` / `mentions` / `related-to` all
read as conflicts), and file *records* are excluded permanently.

> **Cost note:** the initial full scan of a large existing space is O(N) vector searches — inherently the expensive part. It is bounded per run (`maxPerRun`) and runs off-hours; steady-state runs only touch new or edited records. Keep `notify` rules and automation idempotent, since an edited record re-fires its pair's action.

### Duplicate Detection on Insert

The `save_fact`, `save_entity` and `save_chrono` tools run a **semantic near-duplicate check** before storing, using the same embedding the new record is stored with — so it costs a vector search, not a re-embed. When a highly similar record already exists, the tool's response flags it (id, a short summary, and the cosine score) so an agent can update or merge the existing record instead of accumulating redundant ones:

```text
Stored fact (seq 1284, ID 7f3c…).
⚠️ Possible duplicate — 1 existing fact is highly similar: "The Vault service stores secrets and rotates auth tokens" (ID 9a1b…, 0.97). This fact was still stored; pass checkDuplicates:false to skip this check, or update the existing one instead.
```

#### It sees the batch you are writing

The check reads **two** places, and the second one matters if your agent writes several related records in
one turn. The vector index is eventually consistent — a record committed a second ago is not in it yet — so
a check that read only the index could never warn you about a sibling from the same batch. Every duplicate
warning named an older record, and none ever named the one you had just written, which is precisely when
duplicates get created.

So the check also scores the space's **most recently written records straight from the collection**. Two
bounds keep that off your latency budget, both settable if your write rate needs different ones:

| variable | default | what it bounds |
|---|---|---|
| `DUPE_FRESH_WINDOW_MS` | `180000` | how far back it reads. `0` disables this half — index only, the pre-2.5 behaviour |
| `DUPE_FRESH_SCAN_CAP` | `200` | the most records one check scores this way, whatever the window says |
| `RECALL_FRESH_EMBED_CAP` | `8` | recall only: the most records saved without waiting for their embedding that one recall embeds per space to score them; the rest are found once their embedding is stored |

The cost is proportional to how much the space is actually churning, not to how large it is: measured on
20,000 records at 768 dimensions, **~9 ms** when nothing was written recently and **~52 ms** when the window
is full. A space sustaining more writes than the cap covers logs a warning naming the cap, so a truncated
scan never quietly reads as a complete one.

#### Contradiction warning on insert

`checkContradictions` (default **off**) asks a different question of the same neighbours: not *"is this
redundant?"* but *"does this conflict with what we already believe?"*. When a near-neighbour sets the same
single-valued property to a different value, the response names the property and **both** values:

```text
Stored fact (seq 1290, ID 4c2e…).
⚠️ Contradiction — 1 existing fact disagrees with this one: "Vault runs in the eu-west cluster" (ID 9a1b…: region eu-west vs us-east). This fact was still stored. If you are correcting an outdated fact, update or supersede the record above instead of leaving both.
```

Three deliberate limits:

- **It is its own flag**, not a rider on `checkDuplicates` — a caller may well want the conflict check
  without the redundancy check. One neighbour search serves both when both are on.
- **Deterministic only.** The entailment (NLI) judge is a model call *per pair*; on the write path that
  would add latency to every insert and, with an external endpoint, send record text off the instance on
  every insert. The nightly scanner runs the NLI pass over the same pairs, so nothing is lost — this is a
  fast-path courtesy, not the safety net.
- **It never blocks the write.** An agent correcting an outdated fact *should* be able to contradict the
  record it supersedes; the point is to tell it, not to stop it.

Available on `save_fact`, `save_entity` and `save_chrono`. **Not** on edges or files: edge writes are the
bulk path (imports, peer sync, subgraph building) where a per-insert vector search would be felt most, and a
file record "disagreeing" with another is not a meaningful claim.

#### What counts as a claim

The check compares **single-valued claims**. For facts and entities those are the entries in
`properties`. A **chrono** entry additionally claims its **`status`** — one entry saying an event
`completed` and a near-identical one saying it was `cancelled` is a genuine conflict, and because status is
part of a chrono entry's embedded text, a pair similar enough to be flagged *while disagreeing about it* is
near-certainly the same event logged twice.

A chrono entry's **`startsAt`/`endsAt` are deliberately excluded.** The dates are not embedded, so two
hand-logged occurrences of a repeating event ("Team sync", every Monday) reach ~1.0 similarity with
different dates *every time*. Reporting those would fill the review queue with the one thing that is
certainly not a contradiction — and a pair that similar is already reported by the duplicate scanner, so it
would also be the same two records named twice under two different headings.

- **The write always succeeds** — the check is advisory, never blocking. It also never fails an insert: if vector search is unavailable or the space needs reindexing, the check is silently skipped.
- **Default on** for all three tools. Pass `checkDuplicates: false` to skip it, or `dupeThreshold` (0–1, default ~0.92) to tune sensitivity — lower flags looser matches.
- For `save_entity` the check fires only on a **new insert** (no `id`, or an `id` that does not yet exist), not on updates.
- Because `$vectorSearch` has indexing latency, a record inserted moments earlier may not yet be visible to the check — duplicates are detected against the already-indexed corpus.
- Not applied by `save_bulk` (it would add a search per item); use single-item `save_fact`/`save_entity` when you want duplicate feedback.

---

## Webhooks API

Base path: `/api/admin/webhooks` — **requires an admin token on all endpoints** (`requireAdminMfa`), including the read-only `GET`s (`/`, `/events`, `/stats`, `/:id`, `/:id/deliveries`). When MFA is enabled, every request must also carry an `X-TOTP-Code: <code>` header, or it returns `403 MFA_REQUIRED`; a wrong code is `403 MFA_INVALID`, and five wrong codes in 15 minutes lock the token (`429 MFA_LOCKED`, `retryable: false`: wait `retryAfterSeconds`, see [the lockout](03-auth-and-limits.md#wrong-second-factor-codes-lock-the-token)).

Webhooks allow external systems to receive real-time HTTP POST notifications when write events occur on Ythril spaces. This replaces the need to poll for changes.

Webhooks have no MCP tool: subscriptions are managed through this API and **Settings → Webhooks** only.

> **Delivery & SSRF:** target URLs must be `https://` and are SSRF-validated at creation. At delivery the target is re-resolved, the connection is **pinned to the validated IP** (so a DNS rebind cannot redirect it to an internal host), and redirects are followed manually with each hop re-validated. The redirect-follow cap defaults to 3 and is configurable via `webhookMaxRedirects` in `config.json` (or the `WEBHOOK_MAX_REDIRECTS` env var), clamped to `[0, 20]`.

### Event Types

Every event belongs to a **group** and has a **kind**, and every payload carries both, with the event's `displayName` and
`description` (see [Event Payload](#event-payload)). `GET /api/admin/webhooks/events` lists them all with their words; this table is
held to that list.

- Groups: `crud` (a record of a space was written), `data_quality` (a space's data needs a look), `networks` (sync, members, votes and
  what a network carries), `testing` (the test button and the probe).
- Kinds: `needs_attention` (someone should look) and `for_the_record` (nothing to do).

| Event | Group | Kind | Fired when |
|-------|-------|------|-----------|
| `fact.created` | `crud` | `for_the_record` | A new fact is stored |
| `fact.updated` | `crud` | `for_the_record` | An existing fact is updated |
| `fact.deleted` | `crud` | `for_the_record` | A fact is deleted |
| `entity.created` | `crud` | `for_the_record` | A new entity is created |
| `entity.updated` | `crud` | `for_the_record` | An existing entity is updated (including upsert of existing) |
| `entity.deleted` | `crud` | `for_the_record` | An entity is deleted |
| `entity.merged` | `crud` | `for_the_record` | Two entities are merged (the survivor keeps its id). Payload `entry` = `{ survivor: {record}, absorbedId }` |
| `edge.created` | `crud` | `for_the_record` | A new edge is created |
| `edge.updated` | `crud` | `for_the_record` | An existing edge is updated |
| `edge.deleted` | `crud` | `for_the_record` | An edge is deleted |
| `link_violation.created` | `data_quality` | `needs_attention` | A strict-linkage reference violation is recorded |
| `chrono.created` | `crud` | `for_the_record` | A new chrono entry is created |
| `chrono.updated` | `crud` | `for_the_record` | A chrono entry is updated |
| `chrono.deleted` | `crud` | `for_the_record` | A chrono entry is deleted |
| `file.created` | `crud` | `for_the_record` | A file is written (new or overwrite) by a person or a token on this instance. **A file a peer delivers — its bytes pushed to this instance's upload door, or pulled by the sync engine — fires nothing** (it used to fire for a push, with the peer's token as the actor) |
| `file.updated` | `crud` | `for_the_record` | A file is moved/renamed. A move whose records did not all follow its bytes is finished by a retry or by housekeeping (`TTL sweep: finishing interrupted file moves`), and the event fires when it is finished, once, with `previousPath` — from whichever of the two finishes it, to the token that asked for the move |
| `file.deleted` | `crud` | `for_the_record` | A file is deleted. **A directory delete fires one for each live file it removed**, with that file's path: never one for a conversion sidecar, a derived record (a chunk or a face) or a file an earlier delete had already flagged, and none when no user made the delete. Each file is announced at most once, and a large directory is a burst (see [Delivery Guarantees](#delivery-guarantees)) |
| `bulk.write` | `crud` | `for_the_record` | A bulk write completed (`POST /bulk` or MCP `save_bulk`). Per-item events are **not** fired for bulk; this one summary carries `entry` = `{ inserted, updated, connections, errorCount }` for a workflow to inspect. It fires whenever the call wrote anything — a batch that only converged on existing records (`updated`) or only attached connections counts. `errorCount` counts every row in `errors`, the unknown-field warning rows included (on a space set to `warn`, an item with an unknown field is stored and still counted there), so a warn batch that names unknown fields raises it. Other writers that land many records at once send the same event, told apart by `entry.source` (below). |
| `duplicate.detected` | `data_quality` | `needs_attention` | The duplicate scanner found a near-duplicate pair under a `notify` rule (see [Duplicate Scanner](#duplicate-scanner--action-rules)). Payload `entry` = `{ type, score, a: {record}, b: {record} }` |
| `change_note.received` | `networks` | `for_the_record` | A change note arrived from the instance above this one in a network (see [Sync API → A sync can carry a change note](09-sync-api.md#a-sync-can-carry-a-change-note)). Fired once per space the note concerns, or per space the network carries here for a note about the whole network. Payload `entry` = `{ id, networkId, networkLabel, from, author, generated, note, spaces }` |
| `sync.cycle.failed` | `networks` | `needs_attention` | A sync cycle of a network ended with no member synced (every member failed, or every one runs a version this one cannot sync with). Payload `entry` = `{ status, triggeredAt, completedAt, pulled, pushed, members: [{ instanceId, label, outcome, reason }], errorCount, held?, declined? }`; `status` is `failed` or `refused`, `pulled` and `pushed` are counted per collection, and each `reason` is one of Ythril's fixed sentences, never an error text |
| `sync.cycle.partial` | `networks` | `needs_attention` | A sync cycle of a network ended with some members not fully synced (a member failed or refused records, does not carry a space of the network or has not accepted it yet, something waits for [room](09-sync-api.md#no-room-for-what-arrives), or a transfer continues next cycle). Same `entry` as `sync.cycle.failed`, `status: "partial"`; each row of `declined` is `{ spaceId, members, reasons? }`, `reasons` keyed by instance id. **When declined spaces, alone or beside held ones, are all that is missing, the event fires when either set changes, not every cycle** (while a transfer also continues next cycle it does fire), and once more after a restart; `sync.cycle.completed` does not fire while a member still lacks a space. A cycle stopped by a shutdown raises no event |
| `sync.cycle.completed` | `networks` | `for_the_record` | A sync cycle of a network ended with every member synced, or with no member to sync. Same `entry`, `status: "success"` |
| `sync.file_conflict.created` | `networks` | `needs_attention` | A peer's copy of a file differed from this instance's: ours was kept and theirs saved as a conflict copy (resolve it under Conflicts). Carries `spaceId` and `spaceName`; payload `entry` = `{ path, conflictPath, peer: { instanceId, label }, networks: [{ id, label }], detectedAt }`, `networks` naming every network that carries the space with that peer |
| `network.member.joined` | `networks` | `for_the_record` | A member joined a network: admitted by an invite, a key, the operator, a passed vote or a club's introduction, or this instance joining one. A join a vote still holds is not announced, and neither is a route to a member already in the network. Payload `entry` = `{ member: { instanceId, label }, via, at }`; every label a peer chose (the network's, a member's, a peer's) is cut to 200 characters |
| `network.member.left` | `networks` | `for_the_record` | A member left a network of its own accord, or this instance left one. Same `entry` |
| `network.member.ejected` | `networks` | `needs_attention` | A member was removed from a network by the operator, a passed vote or a club's relayed removal, or this instance was ejected from one. Same `entry` |
| `vote.round.opened` | `networks` | `needs_attention` | A vote round opened on a network, here or by a peer. Payload `entry` = `{ roundId, type, subject: { instanceId?, label?, spaceId? }, openedAt, deadline, proposedHere }` |
| `vote.round.concluded` | `networks` | `for_the_record` | A vote round on a network concluded here, once per round. Same `entry` as `vote.round.opened`, plus `outcome` (`passed`, `vetoed`, `expired` or `ended`) and `concludedAt` |
| `test.ping` | `testing` | `for_the_record` | Synthetic test event sent via the test endpoint, and the probe of a failing subscription, whose `entry` carries `"probe": true` (see [Delivery Guarantees](#delivery-guarantees)). Sent to the one subscription whatever its `events` filter |

### Who sends `bulk.write`: `entry.source`

| `entry.source` | Sent by | `entry` |
|---|---|---|
| (absent) | `POST /api/brain/spaces/:spaceId/bulk`, MCP `save_bulk` | `{ inserted, updated, connections, errorCount }` |
| `rdf.import` | An [RDF import](06f-exports.md#rdf-import) that landed | `{ source, importId, inserted, updated, errorCount: 0 }`, `inserted` and `updated` counted by kind (`entity`, `fact`, `chrono`, `edge`) |
| `sparql.update` | A [SPARQL Update](04j-sparql-api.md#sparql-update) that landed | `{ source, inserted, updated, deleted, errorCount: 0 }`, each counted by kind (`entity`, `fact`, `chrono`, `edge`); `updated` counts the records it converged, `deleted` the records it removed |

Each is sent once per call that wrote anything. A SPARQL Update also sends one `<kind>.deleted` per record it deleted; no writer here sends
the per-record `created` or `updated` events. **An unknown `source` is a bulk summary from a writer this page does not list yet:** read the
counts you know, ignore the keys you do not, and never take it for an error. A key may be added to `entry` (as `deleted` was); a key is
never removed or changed in meaning.

> Events fire for **both** REST API and MCP (agent) writes — emission lives in the shared
> brain/file functions, so an agent creating a fact or entity delivers the same events a REST
> client would. Internal writes (sync replication, file bytes included, and space import) do not emit, and the
> same rule decides the live-view stream: a write no user made emits neither a webhook nor a stream event.
> **A burst reaches the live view as well as the webhooks.** A directory delete publishes one stream event per file it removed
> ([Brain API → live updates](04-brain-api.md#live-change-stream-server-sent-events)), so a reader that falls more than 256 KiB behind
> is disconnected and must reconnect and re-read, as for any other burst.

### Create Subscription

```http
POST /api/admin/webhooks
Authorization: Bearer <admin-token>
Content-Type: application/json
```

```json
{
  "url": "https://n8n.example.com/webhook/ythril-events",
  "secret": "whsec_your_shared_secret",
  "spaces": ["dev-lessons", "dev-infrastructure"],
  "events": ["fact.created", "entity.created"],
  "enabled": true
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `url` | ✅ | HTTPS endpoint to receive POST requests |
| `secret` | ✅ | Shared secret for HMAC-SHA256 signature (min 8 chars) |
| `spaces` | — | Space ID filter; omit or empty = all spaces. A personal view id is not a space and names none. A subscription that named only ids the 6.0 upgrade retired is disabled, never emptied ([Upgrading](02b-upgrading.md)). It governs only events about a space: a subscription that names spaces still receives every network event (`sync.cycle.*`, `network.member.*`, `vote.round.*`) unless `networks` narrows them |
| `networks` | — | Network ID filter; omit or empty = all networks. It governs only events about a network. An event about both (`change_note.received`, and `sync.file_conflict.created`, which matches if any of its networks is named) must pass both filters; an event about neither (`test.ping`) passes. The id of a network this instance has since left stays stored and reads back |
| `events` | — | Event type filter; omit or empty = all events, the network events and `sync.cycle.completed` included |
| `enabled` | — | Default `true`; set `false` to pause without deleting |

An id in `spaces` or `networks` that this instance does not know is refused `400` with the usual `{ error, issues }` body, each issue's
`path` naming the field and index (`["networks", "1"]`), on create and on update; nothing is stored. On update an id the subscription
already holds is accepted.

**Response** `201`:

```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "url": "https://n8n.example.com/webhook/ythril-events",
  "spaces": ["dev-lessons", "dev-infrastructure"],
  "networks": [],
  "events": ["fact.created", "entity.created"],
  "enabled": true,
  "status": "active",
  "consecutiveFailures": 0,
  "createdAt": "2026-04-11T14:30:00.000Z",
  "updatedAt": "2026-04-11T14:30:00.000Z"
}
```

> **Security:** The `secret` is stored server-side for HMAC signing but is **never returned** in any GET response after creation.

### List Subscriptions

```http
GET /api/admin/webhooks
Authorization: Bearer <admin-token>
```

**Response** `200`:

```json
{
  "webhooks": [
    {
      "id": "...",
      "url": "https://...",
      "spaces": [],
      "networks": [],
      "events": [],
      "enabled": true,
      "status": "active",
      "consecutiveFailures": 0,
      "createdAt": "...",
      "updatedAt": "..."
    },
    {
      "id": "...",
      "url": "https://...",
      "spaces": [],
      "networks": [],
      "events": [],
      "enabled": true,
      "status": "failing",
      "consecutiveFailures": 6,
      "nextProbeAt": "2026-04-11T15:12:40.000Z",
      "probeAttempts": 2,
      "createdAt": "...",
      "updatedAt": "..."
    }
  ]
}
```

A `failing` subscription also carries `nextProbeAt` (when it is next probed, UTC) and `probeAttempts` (probes so far); see
[Delivery Guarantees](#delivery-guarantees). A subscription marked failing before probing existed has neither and is
probed on the next tick.

### List Event Types

```http
GET /api/admin/webhooks/events
```

Answers `{ groups: [{ id, label }], events: [{ id, group, displayName, description, kind, scope }] }`: every event of the
[event table](#event-types), with the words a payload carries. `scope` says what the event is about: `space`, `network`, `both`
(a space as a network carries it) or `direct` (sent to one subscription by the test endpoint or a probe).

### Delivery Figures

```http
GET /api/admin/webhooks/stats
```

Answers `{ webhooks: [{ id, lastAt, lastStatus, lastSuccess, events: [{ event, sent, failed, lastAt, lastStatus, lastSuccess }] }] }`,
one entry per subscription. `events` lists every event the subscription has an attempt of in the 30-day delivery log, with
`sent` and `failed` counting only the last 24 hours (both `0` when the event has had none since), and the event's latest attempt,
however old, which says whether the event fails now: a failing subscription is sent nothing, so its last failure is older than a
day and still reads as failed. `lastAt`, `lastStatus` and `lastSuccess` beside them are the subscription's latest attempt, absent
when it has none.

### Get Subscription

```http
GET /api/admin/webhooks/:id
Authorization: Bearer <admin-token>
```

### Update Subscription

```http
PATCH /api/admin/webhooks/:id
Authorization: Bearer <admin-token>
Content-Type: application/json
```

```json
{
  "url": "https://new-endpoint.example.com/hook",
  "enabled": false
}
```

All fields are optional. Only provided fields are updated; `spaces` and `networks`, when given, replace the stored list. An id the subscription already holds is accepted even if this instance no longer knows it, and one the stored list repeats is stored once.

### Delete Subscription

```http
DELETE /api/admin/webhooks/:id
Authorization: Bearer <admin-token>
```

**Response** `204` — subscription and delivery logs removed.

### Test Delivery

```http
POST /api/admin/webhooks/:id/test
Authorization: Bearer <admin-token>
```

Sends a synthetic `test.ping` event to the subscription's URL. Useful for verifying connectivity. A test delivery your
endpoint answers with a `2xx` makes a failing subscription `active` again; a disabled one stays disabled. The route answers
`{ "ok": true, "message": "Test event queued for delivery" }` once the event is queued; the delivery itself is read from the delivery log below.

### Delivery Log

```http
GET /api/admin/webhooks/:id/deliveries
Authorization: Bearer <admin-token>
```

Returns the last 100 deliveries for the subscription:

```json
{
  "deliveries": [
    {
      "id": "...",
      "webhookId": "...",
      "event": "fact.created",
      "spaceId": "general",
      "timestamp": "2026-04-11T14:30:00.000Z",
      "responseStatus": 200,
      "latencyMs": 142,
      "success": true
    }
  ]
}
```

### Event Payload

When an event fires, Ythril sends an HTTP POST to the webhook URL:

```http
POST https://your-endpoint.example.com/hook
Content-Type: application/json
X-Ythril-Signature: sha256=<HMAC-SHA256 hex digest>
X-Ythril-Event: entity.created
X-Ythril-Delivery: <unique delivery UUID>
```

```json
{
  "event": "entity.created",
  "group": "crud",
  "displayName": "Entity created",
  "description": "A new entity was created.",
  "kind": "for_the_record",
  "timestamp": "2026-04-11T14:30:00.000Z",
  "spaceId": "dev-infrastructure",
  "spaceName": "Dev Infrastructure",
  "entry": {
    "_id": "...",
    "name": "cilium",
    "type": "infra-component"
  },
  "tokenId": "...",
  "tokenLabel": "mcp-bridge"
}
```

- `entry` contains the full document for created/updated events, just `{ _id }` for deleted events. It never carries a local-only field: what this instance keeps about a record for itself — its vector and the model that made it, the retention stamps, who delivered the record, an edge's write guard — is not part of the event ([the full list](../sync-protocol.md)).
- `tokenId` + `tokenLabel` identify which token performed the write.
- `group`, `displayName`, `description` and `kind` come from the [event table](#event-types) for every event.
- **Read `group` before `spaceId`.** A record event (`crud`, `data_quality`) carries `spaceId` and `spaceName`. A network event
  (`sync.cycle.*`, `network.member.*`, `vote.round.*`) carries `network: { id, label }` and **no `spaceId`**; `change_note.received`
  carries both, and `sync.file_conflict.created` carries the space and names its networks in `entry.networks`. In the delivery log
  (`GET /:id/deliveries`) a network event's row names its `networkId` and no `spaceId`.

```json
{
  "event": "network.member.ejected",
  "group": "networks",
  "displayName": "Member ejected",
  "description": "A member was removed from a network by an admin or a vote.",
  "kind": "needs_attention",
  "timestamp": "2026-12-04T09:12:00.000Z",
  "network": { "id": "...", "label": "Team club" },
  "entry": { "member": { "instanceId": "...", "label": "laptop" }, "via": "round", "at": "2026-12-04T09:12:00.000Z" }
}
```

### Signature Verification

Verify the `X-Ythril-Signature` header using your shared secret. **Compare in constant time** — a
`===` on an HMAC leaks the digest a byte at a time to anyone who can measure your response latency, and the
thing it leaks is derived from your secret:

```js
const crypto = require('crypto');

function verify(rawBody, headerValue, secret) {
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(headerValue ?? '', 'utf8');
  const b = Buffer.from(expected, 'utf8');
  // timingSafeEqual throws on a length mismatch, so check length first — and note that doing so leaks only
  // the LENGTH, which is fixed and public for a sha256 hex digest.
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
```

**Sign over the RAW body**, before any JSON parsing. A re-serialised body will not match — key order and
whitespace are not preserved by a parse/stringify round trip.

### Delivery Guarantees

- **At-least-once delivery.** On HTTP 2xx the delivery is marked successful. On timeout (10 s) or non-2xx, Ythril retries with exponential backoff: 10 s → 30 s → 1 m → 5 m → 30 m → 1 h.
- **So you WILL receive the same event more than once, and you must deduplicate on `X-Ythril-Delivery`.**
  That header is a unique id per delivery attempt-chain, and it is the same across every retry of one event —
  which is what makes it usable as an idempotency key. At-least-once without a dedupe key would mean duplicate
  records in your data on any transient failure of your own endpoint, including one you never noticed.
- **The signature covers the body only, not a timestamp**, so a delivery captured off the wire stays valid
  indefinitely. Deduplicating on the delivery id is what bounds that: a replay of an id you have already
  processed is a no-op. If you need a hard time bound as well, reject deliveries whose `X-Ythril-Delivery`
  you have not seen **and** whose payload timestamp is older than your own tolerance.
- **First deliveries are bounded per subscription.** A burst of events (a directory delete announces every file it removed)
  does not open a connection per event: each subscription has a small number of deliveries in flight and a short queue
  behind them, and a subscription that hangs holds only its own, never another subscription's. An event that does not fit
  is stored straight in the retry queue and delivered from there, so it reaches your endpoint later than
  the first deliveries did, and in no particular order relative to them. Events queued in memory when the server stops are
  stored in the retry queue as well, within the shutdown's drain budget. The deliveries that were being sent at that moment
  are not waited for. The server reports both paths as `ythril_webhook_first_deliveries_queued_total` and
  `ythril_webhook_first_deliveries_overflowed_total`. **When a write to the retry queue fails**, the server reads the rows
  back and counts by what the queue holds, not by the error: rows that landed are delivered as usual. A row it cannot find
  is counted in `ythril_webhook_first_deliveries_lost_total`, with a `reason`. `not_stored` means the store refused the
  write, so nothing will send that event. `not_known_stored` means the read could not account for the row: it may still
  land, it may already have been delivered, or the read failed. Three writes are counted this way: the overflow and shutdown
  rows, the requeue after a failed first delivery, and the requeue of a failed retry (see [Setup and API](11-setup-api.md)).
- **Queued retries drain at a stated rate.** Every 10 seconds the server takes up to 50 due retries and delivers 4 at a
  time, with at most 2 for any one subscription. The batch is shared across the subscriptions with retries due, so one
  subscription's backlog cannot hold back another's. While no more subscriptions have retries due than the batch holds,
  each gets at least an equal share of it per tick; beyond that, the subscriptions whose oldest due retry is oldest are
  served first and the rest wait for a later tick. A subscription's oldest due retry goes first. A tick stops starting
  deliveries 30 seconds after it began, and what it did not start waits for the next tick (counted in
  `ythril_webhook_retry_ticks_cut_total`). So a due retry starts within as many ticks as it takes the subscriptions due
  before it to be served, however long any one subscription's backlog is. That bound leaves out a DNS lookup of your endpoint, which has
  no timeout of its own. Choosing a tick's retries reads one index entry per due retry.
- **An event the server had not yet announced when it stopped is not announced later.** The announcement of a change is
  at-most-once: a stop between a write and its announcement loses the event, and a directory delete announces its files
  after their rows are removed. Deduplicate for repeats, and reconcile from the data (a listing) when a gap would matter.
- **A subscription is marked `failing` after six exhausted retry schedules in a row**, each the full set of attempts of one
  event; a delivered event resets the count to 0. A failing subscription receives no new events, and the retries already
  queued for it are dropped when they come due (counted in `ythril_webhook_retries_dropped_total`, by `reason`: `deleted`,
  `disabled`, `failing` or `filtered`, a subscription narrowed while the retry waited); a dropped retry stays dropped after the subscription recovers. A subscription whose `enabled`
  is not `true` takes no deliveries.
- **A failing subscription recovers by itself.** The retry poll probes it with a `test.ping` event whose `entry` carries
  `"probe": true`, signed like every delivery. The first probe goes out within a tick of the subscription being marked
  failing, and each unanswered one doubles the wait from 1 minute to at most 1 hour, with jitter (so 30 to 60 minutes at
  the cap), for as long as it stays failing. `nextProbeAt` and `probeAttempts` in the subscription's answer say when the
  next probe goes and how many went before. A probe answered with a `2xx` makes the subscription `active` again **on
  probation**: one more exhausted retry schedule marks it `failing` again, and a delivered event clears the probation.
  Probes are counted in `ythril_webhook_probes_total{outcome}` and show in the delivery log as `test.ping` deliveries.
  Retries still queued when it recovers are delivered on their own schedule, so they can arrive after newer events.
- **Recovering it now:** a [test delivery](#test-delivery) that your endpoint answers with a `2xx` makes a failing
  subscription `active` at once, with the failure count at 0. Re-enabling it (`PATCH` with `enabled: true`) does the same
  without a delivery. Any `PATCH` that names `enabled` clears the probe schedule.

---
