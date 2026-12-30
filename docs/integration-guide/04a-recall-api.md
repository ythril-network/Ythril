# Recall & Similarity

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Recall & Similarity

### Semantic Search (Recall)

Available as both — REST `POST /api/brain/recall`, MCP tool `recall`:

```json
{
  "query": "how does OAuth PKCE work?",
  "topK": 10,
  "types": ["fact", "entity"],
  "minScore": 0.65
}
```

| Field | Required | Default | Description |
|-------|----------|---------|-------------|
| `space` | — | every space you can read | Which space to search. **One name**, **a LIST of names**, or omitted. A list searches exactly those spaces; omitting it runs across every space this token holds `knowledge: read` in, ranked together. The two are not the same, and the difference is paid in the byte budget: a list of three does not spend it on the other nine. **A space you NAMED and cannot read refuses the whole call** — filtering would answer with fewer results, and a caller cannot tell a filtered answer from a small one. A space you did not name and cannot read is simply not searched. An empty list `[]` is refused rather than read as "all". |
| `query` | ✅ | — | Natural-language search text (non-empty string) |
| `topK` | — | `10` | Max returned results, minimum 1 and **no ceiling** — the same on both doors. What comes back is bounded by the byte budget instead: every record whole, `truncated` on every response, `nextSkip` when it bit. The WORK is bounded too: a recall considers at most 2000 records of each knowledge type, and a `topK` past that on a type that fills it answers `degraded: ["candidate_cap"]` |
| `types` | — | all types | Restrict result knowledge types |
| `minScore` | — | none | Filter out low-similarity matches |
| `filter` | — | none | Hard filter, in raw MongoDB or the operator-object grammar (see [Filtered Recall](#filtered-recall-filter-parameter)). `topK` is filled from every record that satisfies it, whatever its vector rank. A predicate that names a field no read returns (`embedding`, `deliveredBy`, `_functionalGuard`, `_inverseFunctionalGuard`, `_symmetricGuard`, `_bothEndsGuard`) directly — as a field key, or as a `"$field"` path inside `$expr` — is a `400` naming the field, in either grammar and on both doors; only an existence test (`$exists` / `exists`) is accepted on it |
| `tags` | — | none | Array of strings — restrict to records carrying these tags |
| `minPerType` | — | none | Object mapping knowledge type → minimum hits, e.g. `{ "entity": 2 }`. Guarantees at least that many results of the type; each value is clamped to `topK` and to the 2000-per-type bound |
| `maxPerType` | — | none | Object mapping knowledge type → **maximum** hits, e.g. `{ "file": 2 }` — the ceiling to `minPerType`'s floor. A slot the cap frees goes to another type. Each value must be at least `1` and is clamped to `topK`; a value below `minPerType` for the same type is a `400` (see below) |
| `maxTimeMS` | — | the instance budget | Deadline for this recall, in ms. **Can only lower the instance's `RECALL_BUDGET_MS`, never raise it** — a larger value is clamped to it, and a very small one is clamped up to a 250 ms floor. On expiry you get a **partial** answer with a `degraded` field, not an error and not a hang. `degraded` names one or more of `search_timeout`, `rerank_skipped_budget`, `rerank_unavailable`, `filter_window`, `candidate_cap`, `index_not_ready` and `index_unavailable` — see the reason table below |
| `traverse` | — | `0` | Graph expansion: an integer depth `0`–`5`, **or an object `{depth, edgeLabels, direction}`** — a `traverse` call without its start node, because the matches *are* the start nodes. `0` = classic recall. See [Graph-Augmented Recall](04h-graph-augmented-recall.md#graph-augmented-recall-traverse-parameter) |
| `rerank` | — | `true` | Whether the configured cross-encoder re-orders the answer. `false` skips it — no over-fetch for it and no rerank pass, on a single space and across spaces alike — and returns the fused order at once; nothing is reported in `degraded`, because it is a skip you chose. For a caller waiting on the answer as a user types; the reranked answer stays the default. No effect on an instance without a reranker |
| `includeFileContent` | — | `true` | Whether file-chunk results carry `content` — the passage body. `false` returns locations and metadata only (path, heading, chunk index, tags, properties). **File chunks ONLY** — it does nothing on a search returning entities, facts, edges or chrono entries; use `projection` to trim those. A non-boolean is a `400`, never coerced |
| `includeRecordMeta` | — | `false` | Add back the fields that describe where a record SITS rather than what it says: `createdAt` and `updatedAt` (link ids are link records since 5.0 — reach them with `traverse`). Measured on a real corpus only **30%** of a recall answer was content and most of the rest was this, which at a tight `maxChars` is evidence you paid for and did not get. `createdAt` is the one to be careful of — it is when the RECORD was written, not when the remembered thing happened, which lives in the record's own properties. **Applies recursively**, so a `traverse` answer's `_graph` follows it at every depth. MCP takes the same parameter with the same default. A non-boolean is a `400`, never coerced |
| `includeDiagnostics` | — | `false` | Add back the three fields a result carries for the SYSTEM rather than for you: `matchedText` (the exact pre-embedding source string — for a file chunk, the passage a SECOND time), `embeddingModel` and `seq`. **Applies recursively**, so a `traverse` answer's `_graph` nodes and edges follow it at every depth. Off by default on both doors. **It does NOT gate the per-stage scores.** `lexicalScore`, `fusedScore` (with `vectorRank` and `lexicalRank`, the two ranks it came from) and `rerankScore` are returned unconditionally on both doors, because the one that decided a result's position must not be the one you cannot read — and a handful of numbers is not a cost worth a flag. The embedding VECTOR is not among them and is never returned by anything. A non-boolean is a `400`, never coerced |
| `projection` | — | none | Fields to include (1) or exclude (0), the same grammar `POST /api/filter` takes, applied to each hit's `record`. Dotted paths work: `{"name": 1, "properties.status": 1}`. **Applies recursively** — a `traverse` answer's `_graph` nodes and edges are projected at every depth, which is where a large answer's size actually comes from. Inclusion and exclusion cannot be mixed (the non-`_id` fields decide which you meant, and `_id` decides only when it is the only key, so `{"_id": 1}` makes each `record` exactly `{_id}`); `_id` survives an inclusion projection unless you send `_id: 0`; and a field no read returns (the vector `embedding`, `deliveredBy`, an edge's write guards `_functionalGuard`, `_inverseFunctionalGuard`, `_symmetricGuard`, `_bothEndsGuard`) can never be projected back in — naming it is dropped rather than honoured, and an inclusion left with nothing answers `_id` alone. `score`, `spaceId`, `type` and `_graph` sit on the hit beside `record`, so a projection cannot lose the score you searched for |
| `maxChars` | — | `50000` REST / `25000` MCP | Ceiling on the serialised response body, in **characters**, and the ceiling that carries the defaults. **The default differs by DOOR: 50000 over REST, 25000 over MCP.** Both doors accept this parameter identically — same floor, same ceiling, same refusal — and only the number applied when you send nothing differs, because an MCP tool result meets a hard per-result ceiling inside the client that the caller cannot raise while a REST body lands in a buffer its caller allocated. Raise it if yours can take more. Characters equal bytes only for ASCII; for a byte ceiling use `maxBytes`. **The answer is a PREFIX of the ranked results and every record in it is WHOLE** — full body, full properties, complete `_graph`, byte-identical to that record from an unbudgeted call. Truncation is atomic at the match: the first match whose subtree would not fit is omitted and so is everything after it, so no answer has a gap and none carries a record with half its graph. **That is what the guarantee costs** — the budgeted unit is a match TOGETHER WITH its subtree, so a deeper or wider `traverse` means fewer matches fit, and the ones that do not are absent rather than shortened. `returned`, `count`, `truncated`, `budgetChars`, `budgetBytes`, `charsReturned` and `bytesReturned` are on EVERY response, so absence never has to be interpreted; a truncated one adds `nextSkip`, which you send back as `skip` |
| `maxBytes` | — | **none** | Ceiling on the serialised response body, in **real UTF-8 bytes**. `Grüße aus Köln — ąćę` counts 31 characters against 39 bytes; three emoji count 17 against 23. A transport or client limit IS in bytes. **Before 3.7 this bounded characters** — to keep that behaviour, send the same number as `maxChars`. **It has no default**, deliberately: bytes are always ≥ characters, so a byte default equal to the character one would silently become the binding constraint on every non-ASCII answer. **When you set both, both apply** — the answer stops at whichever ceiling it reaches first |
| `maxTokens` | — | none | A convenience onto **`maxChars`**, converted at a fixed 3.5 characters per token. The ratio is not configurable (`charsPerToken` was removed in 5.0); a caller who needs the ceiling exact should state `maxChars`. If both are sent the **smaller** resulting character figure applies. It is an approximation — the server does not know your tokeniser |
| `lang` | — | none | One BCP 47 tag: each property marked as text in several languages answers in that language under its plain key, on every match and on every node and edge of its `_graph`, and each record says which in `languages` ([Reading one language](06g-languages-and-quantities.md#reading-one-language)). A tag the reader cannot use (a list, `*`) is a `400` with `code: "bad_lang"` |
| `skip` | — | `0` | How many of the ranked matches to skip before filling the byte budget. **This is how you read a truncated answer**: a response with `truncated: true` carries `nextSkip`, and sending it back gets you the next prefix — no match repeated, none missed. The ranking is recomputed per call, so it is a continuation over one ordered answer rather than a cursor over a snapshot |
| `remainderDump` | — | `false` | Also KEEP the matches that did not fit as a read spill and report it as `remainder`, with a `spillId` you read through [`GET /api/brain/spills/:id` or MCP `read_spill`](#reading-a-spill-get-apibrainspillsid-and-mcp-read_spill). Only meaningful when the answer truncates. A spill is readable by your token alone, for up to one day, and is never written into any space. Off by default because most callers want the next page, not a download — page with `skip` to reach the same records without one. A spill that cannot be kept is named in `spillRefused` |

**A hit is `{score, spaceId, type, record}` on both doors.** The record's own fields are under `hit.record`;
`score`, `spaceId`, `type`, `_graph` and the per-stage scores sit on the hit itself. A REST client written
before 5.0 must read `hit.record.<field>` where it read `hit.<field>`. `POST /api/brain/similar` returns the same
nested hits since `Q-89`; it returned flat ones until then.

**Response** `200`:

```json
{
  "results": [
    { "score": 0.91, "spaceId": "work", "type": "fact",
      "record": { "_id": "...", "fact": "..." } }
  ],
  "count": 1
}
```

### Bounding a recall in time: `maxTimeMS` and `degraded`

A recall runs its hops in series — embed the query, search each collection, fuse the lexical channel, rerank —
and a slow one can outlast the client waiting for it. Across several spaces the query is embedded once and
the spaces' candidates are merged and reranked in ONE pass, so the rerank scores in one answer come from one
call and are directly comparable. `maxTimeMS` puts the bound where the work is instead of
in each caller's HTTP timeout, which is the difference between a rule and a convention.

**What happens on expiry is the useful part: you get what finished.** Collections that answered are returned;
one that ran out of time contributes nothing and the response gains a `degraded` array. The same array says when a
collection's vector index could not answer (`index_not_ready`, `index_unavailable`; a filtered search the index answered with
nothing says `index_not_ready` as well) and when a filtered answer could not be completed (`filter_window`), deadline or
not — and `similar` carries it too:

```json
{
  "results": [ { "score": 0.83, "spaceId": "work", "type": "fact", "record": { "_id": "..." } } ],
  "count": 1,
  "degraded": ["search_timeout"]
}
```

| reason | meaning |
|---|---|
| `search_timeout` | at least one collection's vector search hit the deadline, so the answer is **partial** — fewer results than the corpus holds, not fewer results because the corpus is empty |
| `rerank_skipped_budget` | the cross-encoder was configured but not run: too little budget was left. The order is the hybrid-fusion order, which is a slightly worse ranking, delivered |
| `rerank_unavailable` | the cross-encoder was configured and did not answer (unreachable, non-2xx, unreadable body) — or it is **cooling down** after one of those, a timeout of its own, or a pass slower than half its time limit: it is then skipped at once for 30 s, doubling to 5 min, and a background probe reopens it (`Q-157`). A recall in a cool-down answers without waiting on the reranker at all |
| `filter_window` | a filtered answer could not be completed, so it **may be missing records that satisfy the filter**: the vector index was still being updated to a definition that can complete it, the index did not yet hold matching records the collection has had for longer than the fresh-write window (on a filter the index applies itself, a search that found nothing while the index serves other records and an older record satisfies the filter says this too), or more than 500 000 records matched a filter the index cannot apply. What was found is returned. When the check that tells the two apart cannot finish (a read that times out), the empty answer stands with no reason and the server counts it as `ythril_recall_undecided_total` |
| `candidate_cap` | `topK` asked for more of one knowledge type than a recall considers — at most 2000 per type, however large `topK` is — and that type filled the bound, so it **may hold matches the recall never looked at**. Narrow the query or add a `filter` rather than raising `topK` |
| `index_not_ready` | a collection's vector index is absent or still being built (or rebuilt — after an upgrade, a definition change or a database container recreate) over records it should serve: records written longer ago than the fresh-write window (`DUPE_FRESH_WINDOW_MS`, 3 min). The answer holds what the fresh-write scan, the lexical channel and the other collections found, and **may be missing older records**; ask again once the index serves. When it lasts (an index lost outside a build, which the server does not recreate by itself), rebuild the space's indexes with [`POST /api/spaces/:spaceId/rebuild-indexes`](04d-brain-ops-api.md). Never on a new or empty collection with the default fresh-write window (with `DUPE_FRESH_WINDOW_MS=0` a first record already counts as older, and an unbuilt index is flagged): its records are all inside the fresh-write window and the scan finds them, so a search straight after a space's first write is complete and reasonless. Where `filter_window` says a filtered answer could not be completed, this says the index answered nothing at all, on a filtered recall as on an unfiltered one: a filtered search that found nothing says it when the index serves no record and an older record satisfies the filter. A filter no older record satisfies is an empty answer with no reason |
| `index_unavailable` | a collection's vector index exists and refused the search for another reason (a dimension mismatch, a path not indexed as vector, a failed index) over records it should serve: **that collection's records are missing** until an operator repairs or rebuilds the index, and the server logs the index's name once per ten minutes. The other collections and spaces still answer — before 6.4 this refusal failed the whole recall, across every space, with a `503` |

The set grows between releases: **treat an unknown reason as "degraded"**, never as an error.

**`degraded` is absent when nothing degraded** — it is not an empty array on every healthy response, because a
field that is almost always empty is one readers stop looking at. Treat its presence as "this answer is
thinner than it could have been", and note that the status is still `200`: partial results beat an error, and
both beat hanging.

**The clamps are deliberate.** `maxTimeMS` can only lower the instance's budget: letting a request body
extend it would hand any caller a denial-of-service lever, and how long the server may spend is the operator's
decision. A value below 250 ms is clamped up, because `maxTimeMS: 1` would otherwise be a guaranteed empty
answer, which reads as a broken parameter rather than an honoured one.

The same `degraded` field appears on `traverse > 0` responses, since seeds that were partial produce a partial
expansion and a longer list would otherwise hide it.

**A contradictory floor/ceiling pair is refused, not resolved.** `minPerType.entity: 5` with
`maxPerType.entity: 2` answers `400`, naming both values:

```json
{ "error": "minPerType.entity (5) is greater than maxPerType.entity (2) — the two contradict, so neither can be applied" }
```

Floor-wins and ceiling-wins are both defensible, which is exactly why the request has to say which it meant.
A `maxPerType` value of `0` is refused for the same kind of reason — it would be a second, less obvious way to
spell `types` without that type.

Searches **all knowledge types** (facts, entities, edges, chrono entries, and files) and includes a
`type` discriminator field on every result. No configuration needed — the defaults below are what a
fresh instance does.

#### How a result is ranked

Recall runs up to three stages. Each is independent, each degrades to the previous one if it is
unavailable, and **none of them can fail a search** — a stage that cannot answer simply has no opinion.

1. **Vector search** (always). The query is embedded with the same model and the same task prefix used at
   index time, and MongoDB `$vectorSearch` returns the nearest records per type. This produces `score`.

2. **Lexical search + rank fusion** (automatic). In parallel, a MongoDB `$text` (BM25-family) query ranks
   the same records lexically, producing `lexicalScore`; the two rankings are combined by **Reciprocal
   Rank Fusion** into `fusedScore`.

   **The formula:** `fusedScore = 1/(60 + rank by meaning) + 1/(60 + lexical rank)`, ranks from 1, and a record
   the text search did not find contributes only the first term. The **lexical rank is the record's rank among
   records of its own type** (`Q-159`): each type's text index scores against its own collection's field
   lengths, so raw text scores of two types are not comparable and are never compared. So `fusedScore` is a
   RANK score, not a similarity: about `0.016` (first in one ranking only) to `0.033` (first in both), and only
   its order means anything. **Every fused result carries the two ranks it came from** (`Q-159`): `vectorRank`,
   its place by meaning among the answer candidates, and `lexicalRank`, its place by text among its own type —
   absent when the text search did not find it. So `fusedScore` can be checked rather than taken on trust.

   This exists because vector search compares *meaning*, which is the wrong tool for the tokens a corpus
   is most precise about — article numbers, form ids, part codes, clause names, proper nouns. An opaque
   identifier has no useful semantic neighbourhood, so the right record could rank below plausible prose
   and fall outside `topK`. Nothing errored; the answer was just built from the wrong passages.

   Fusion uses **rank, never raw score**: `textScore` is unbounded and grows with term rarity, cosine is
   bounded, and any normalisation between them would need a calibration that drifts as a space grows. A
   record ranked well by *both* channels outranks one that wins a single channel — agreement between an
   exact-token match and a semantic match is the strongest signal either gives.

   The channel both **reorders** the candidate set and can **introduce** a record the vector search did
   not return at all — which matters most for exactly the queries it exists for, since an opaque
   identifier's embedding is nearly arbitrary and its record is therefore the most likely to sit outside
   the vector candidate pool.

   An introduced record is not given an invented score. Its embedding is read and compared against the
   query vector directly, so its `score` is measured on the same scale as every other result and
   `minScore` filters it exactly as it filters the rest. The mapping from raw similarity to the reported
   `score` is *verified on every query* rather than assumed: any record that appears in both channels
   already carries an engine-reported score, and its locally recomputed value must match. If they
   disagree — or if no record overlaps, leaving nothing to check against — **no record is introduced**
   and the channel falls back to reordering alone.

   **A word most records contain does not rank** (`Q-105`). On a collection of 1 000 records or more, a query
   word found in 1 000 records or more is left out of the text search: it says almost nothing about which record
   is meant, and matching it would make the search read every record that holds it, so a recall on a large space
   took seconds. The rare words rank as before (`NMK-1234 widget` ranks by `1234`; `nmk` and `widget` are in every
   part record). A query whose every word is that common gets no lexical ranking, and the order by meaning stands.
   The text search reads a query as words, so quotes (`"..."`) and a leading `-` have no special meaning in it. A word
   ends at a space or punctuation, as in the text index, so `order_id_42` and a word with combining marks stay one word.
   On such a collection only the first 16 distinct words of a query are searched: a rare identifier written after
   them has no lexical ranking, so put it early in a long query.

   Set `YTHRIL_HYBRID_SEARCH=off` to disable the whole channel.

3. **Cross-encoder reranking** (only when configured). If `mediaEmbedding.rerank` names an endpoint and a
   model, a cross-encoder reads the query and each candidate passage *together* and scores the actual
   match, producing `rerankScore`. A bi-encoder can only compare two independently-computed summaries of
   meaning; a cross-encoder reads the pair. That is what lifts precision in the top few results.

   It has no index, so it can only re-order what stages 1–2 found — hence `candidateMultiplier`, which
   widens the pool it gets to choose from. Unreachable or unconfigured means no opinion, and the fused
   order stands. See the `mediaEmbedding.rerank.*` rows in [Configuration](05b-media-embedding.md#configuration).

   **It scores at most 100 candidates, and a result it scored always ranks above one it did not.** The pool
   is `topK x candidateMultiplier` per record type searched, plus lexical and not-yet-indexed hits, so an
   unfiltered recall at `topK: 5` already gathers around 100 and a larger `topK` more. The 100 scored are the `minPerType` floor results first, then the pool's
   best by its fused order (by vector similarity across several spaces). The rest stay in the answer, below
   every scored result, in their fused or vector order — a cross-encoder's relevance and a cosine similarity
   are unrelated scales, so comparing them directly would let the unscored tail take the whole answer. That
   is not a degradation and sets no `degraded` reason: the cap is a cost ceiling, and nothing was skipped.

   **Budget for it: the cost tracks TEXT, not candidate count, and running out is silent.** The cross-encoder
   scores every candidate passage, so the budget must cover the total text of `topK x candidateMultiplier`
   candidates — on records of several kilobytes, **seconds per result**. Measured live, same query and space,
   only `topK` stepped, at the default multiplier of 4 and the default 20-second budget: 4 candidates took
   5.09 s, 12 took 15.70 s, 16 took 17.79 s, and 20 did not finish. **The third step is the informative one**
   — 2.09 s for 198 more bytes, where earlier steps added around 1 617 each — so count is only a proxy, and
   it holds while candidates are similar in size. A control instance on the same server and model reranked a
   comparable set (5 097 B against 5 133 B) in **2.83 s**.

   **When the budget expires the request still SUCCEEDS**: the stage logs `keeping the vector order` and a
   reasonable-looking answer comes back without the precision this stage exists to add. Raise
   `modelSlots.rerank.timeoutMs`, but not past whatever proxy sits in front of the API — a gateway timeout
   below it cuts the request off first. Read `rerankScore` to tell
   the cases apart: no field on ANY result means the stage had no opinion; no field on the tail of a long
   answer means those results were past the 100 the stage scores.

   **Both keys are documented in [05b — media embedding](05b-media-embedding.md)**, the model-slot table for
   `modelSlots.<slot>.timeoutMs` and the reranker rows for the rest. The table writes the key generically;
   `modelSlots.rerank.timeoutMs` is its row with `rerank` as the slot.

   **A permanently degraded reranker is not always the budget.** A server that refuses a large request
   body answers in milliseconds rather than at the deadline, and reaches you as the same
   `rerank_unavailable`. `mediaEmbedding.rerank.maxPassagesPerRequest` is the control for that one; the
   `ythril_recall_degraded_total{reason}` counter is how you notice either has been true for a week.

**Ordering precedence is `rerankScore` → `fusedScore` → `score`** — the order of how much each signal
actually knows — **and a result carrying a `rerankScore` ranks above every result without one**, whatever
the numbers, because the three are on unrelated scales.

**Across spaces, the merged answer is fused once.** A recall over several spaces — a list of spaces, one of your personal views
(`@team`, the members it reads for you), or no `space` at all — gathers each space's candidates and then fuses the MERGED pool: one ranking by meaning over
every candidate (the cosine scores are comparable across spaces: one query, one model), and each space's text
ranking per record type as a ranking of its own. So every merged result carries a `fusedScore` from the same
fusion, `vectorRank` is its place by meaning among all the merged candidates, and a space whose text search found
nothing is interleaved with one whose text search found something rather than ranked as a block above it. With a
reranker, its candidates are chosen by that fused order. When no space's text search matched anything, nothing is
fused and the answer is in vector order. A recall over ONE space is ranked by that space's own fusion, over its
whole candidate pool. Merging two answers yourself will not reproduce the server's order — ask for both spaces in
one recall instead.

#### The per-stage scores are the ORDERING

`lexicalScore`, `fusedScore` and `rerankScore` are on **every** recall and find-similar result, on **both**
doors, each present only when that stage actually ran. **No parameter removes them**, and
`includeDiagnostics` does not govern them — that flag covers `matchedText`, `embeddingModel` and `seq`.

**Read the highest one present to know why a result placed where it did.** Precedence is
`rerankScore > fusedScore > score`, and every result with a `rerankScore` comes before every result without
one. Two answers from separate recalls carry fused scores from separate fusions, so they cannot be merged by
these numbers — recall the spaces together (above) to get one order. On an instance
with a cross-encoder configured, `score` — plain vector
similarity — is *not* the number that ordered the answer — and `minScore` (below) filters on `score` alone, so a
threshold and the ordering can be different numbers.

`includeDiagnostics` exists to remove COST, and three floats per result are not a cost — `matchedText` is,
which is why it is behind the flag and these are not.

An absent score means that stage did not score the result: no reranker configured, no lexical channel for
that query — or, for `rerankScore`, a result past the 100 candidates the cross-encoder scores.

#### `minScore` always filters on `score`

This is deliberate and worth being explicit about: `minScore` is a **vector-similarity** floor and stays
one. The three scores are on unrelated scales, so reinterpreting a caller's fixed threshold against a
fused rank or a cross-encoder logit would change what that threshold returns without anyone touching it.
Ordering may use the better signal; filtering does not.

The extra scores are returned when they were produced, so a caller can see why a result placed where it
did:

```json
{
  "results": [
    {
      "score": 0.71,
      "lexicalScore": 4.83,
      "fusedScore": 0.0325,
      "vectorRank": 1, "lexicalRank": 2,
      "rerankScore": 0.94,
      "spaceId": "work", "type": "file",
      "record": { "_id": "...", "path": "specs/NMK-240C.md" }
    }
  ],
  "count": 1
}
```

`lexicalScore` and `lexicalRank` are absent when the record did not match lexically; `fusedScore` and `vectorRank` when hybrid is off;
`rerankScore` when no reranker is configured, it did not answer, or the result was past the 100 it scores.

**Both doors return the per-stage scores.** The MCP tool spreads the same ranking fields on both its
branches, so an agent sees `lexicalScore`, `fusedScore`, `vectorRank`, `lexicalRank` and `rerankScore` exactly as a REST caller does.

#### A request using every capability

Nothing here is required — this is one call exercising all eight parameters at once, to show how they
compose.

```json
POST /api/brain/recall
{
  "query": "PKCE failures on form NMK-SI-11 during the auth rewrite",
  "topK": 20,
  "types": ["fact", "entity", "chrono", "file"],
  "tags": ["auth", "postmortem"],
  "minPerType": { "entity": 2, "chrono": 1 },
  "minScore": 0.55,
  "traverse": 1,
  "filter": {
    "properties.severity": { "in": ["high", "critical"] },
    "properties.reviewCount": { "gte": 2 },
    "properties.supersededBy": { "exists": false },
    "status": { "ne": "cancelled" }
  }
}
```

Read in the order the server applies them:

| Parameter | What it does here |
|---|---|
| `query` | Ranked semantically **and** lexically. `NMK-SI-11` is the reason the lexical channel matters — its embedding carries almost no meaning. |
| `types` | Restricts which collections are searched at all. Edges are excluded. |
| `tags` | Hard filter, **AND** semantics — a record must carry *both* `auth` and `postmortem`. |
| `filter` | Hard filter, in raw MongoDB or the operator-object grammar (`eq`, `ne`, `in`, `exists`, `gt`, `gte`, `lt`, `lte`). Any key but a field no read returns (`embedding`, `deliveredBy`, `_functionalGuard`, `_inverseFunctionalGuard`, `_symmetricGuard`, `_bothEndsGuard`), which is a `400` naming it unless the condition is `exists`. All conditions must match, and with `tags` both apply. |
| `minPerType` | Guarantees a floor per type *if that many exist*, so a flood of file passages cannot crowd out every entity. Each value is clamped to `topK`. |
| `maxPerType` | The ceiling to that floor, and the other half of the same problem: one long file passage that scores well can take slots several one-line records would have answered more cheaply. A candidate whose type is already at its cap is **skipped and the walk continues**, so the freed slot goes to another type rather than shortening the list. |
| `minScore` | Applied **last**, on the vector score, and it can drop a `minPerType`-guaranteed result — a floor is a request for coverage, not a licence to return matches you called too weak. |
| `topK` | The final cut. |
| `traverse` | After the cut, follows knowledge-graph edges outward from every match — every label in both directions by default, or narrowed by `edgeLabels`/`direction` — and nests the connected entities **under the match that reached them**. |

**`traverse > 0` adds `_graph` to each match** — this is the one thing worth knowing before using it. The
results stay the matches, in rank order, exactly as `traverse: 0` returns them; what the graph reached hangs
off the match that reached it:

```json
{
  "results": [
    {
      "score": 0.71, "lexicalScore": 4.83, "fusedScore": 0.0325, "rerankScore": 0.94,
      "spaceId": "work", "type": "file",
      "record": {
        "_id": "…", "path": "runbooks/NMK-SI-11.md",
        "matchedText": "Form NMK-SI-11 must be filed within 6 hours…"
      },
      "_graph": [
        {
          "edge": {
            "_id": "…", "from": "runbooks/NMK-SI-11.md", "to": "security-team", "label": "owned-by",
            "description": "the team that signs the form off", "tags": ["ownership"],
            "createdAt": "2026-07-02T09:14:00.000Z"
          },
          "node": { "_id": "…", "type": "entity", "name": "security-team" },
          "paths": [["<match id>", "<security-team id>"]]
        }
      ]
    }
  ],
  "count": 1,
  "traverseDepth": 1,
  "traverseAsOf": "2026-12-11T09:30:00.000Z",
  "graphNodes": 1
}
```

| field | meaning |
|---|---|
| `count` | the number of **matches** — what `topK` bounds |
| `traverseAsOf` | the instant the expansion read: the one you sent, or, when you sent none, **now** (the moment of the call), so the page you ask for next (`skip`) can send it back as `traverse.asOf` and read the same edges. A `validBetween` you sent is answered as `traverseValidBetween` in its stored form instead, and `validity: "any"` reads no moment. See [graph-augmented recall](04h-graph-augmented-recall.md) |
| `graphNodes` | how many traversed nodes the trees hold in total |
| `edges` | **every** edge joining this node to the one it is nested under, as whole documents including `description` and `tags` — but **without `from`/`to`**, which the entry already states. Each carries `direction`: `outbound`, `inbound` or `self`. One for an ordinary hop; more when two records are joined by more than one relationship, and on a node that loops back to itself |
| `node` | the reached record |
| `paths` | **every** route from a match to this node, record ids, match first. `paths[0]` is the route it is nested under, so `paths[0].length - 1` is the hop count |
| `_graph` | on a nested node too — depth is a tree, so a two-hop node hangs off the one-hop node that reached it |

A traversed node carries **no score**. It was reached structurally, not matched: it has no similarity to the
query, and it is not in the ranked list at all — so there is no `null` competing with a real score, and
nothing for `minScore` or `topK` to act on that nobody measured.

An ordered array of ids **is** the direction — match first, this node last — and each node carries its own `edges`, so walking the tree
yields the chain of labels in order. **`edges` is plural because one pair of records can be joined more than once and `paths` cannot say
so** (two edges produce the identical chain of ids), and a **self-loop** reaches no new node, so it sits on that record's own entry and the
record is its own neighbour. Every edge in an entry therefore joins the same pair, which is why none repeats `from`/`to`: each says only
`direction` — `outbound` (parent to this node), `inbound`, or `self`, with the far end at `paths[0][paths[0].length - 2]`.

The MCP `recall` tool takes the same parameters, plus `space` — one name, a list of them, or omitted to search every accessible space:

```json
{
  "space": "dev-apps",
  "query": "PKCE failures on form NMK-SI-11 during the auth rewrite",
  "topK": 20,
  "types": ["fact", "entity", "chrono", "file"],
  "tags": ["auth", "postmortem"],
  "minPerType": { "entity": 2, "chrono": 1 },
  "minScore": 0.55,
  "traverse": 1,
  "filter": {
    "properties.severity": { "in": ["high", "critical"] },
    "properties.reviewCount": { "gte": 2 },
    "properties.supersededBy": { "exists": false },
    "status": { "ne": "cancelled" }
  }
}
```

**Performance note.** Every filter returns every matching record it has room for. `tags`, `type`, `name`,
`status`, `label` — and, on spaces whose schema declares them, `properties.<key>` — are applied by the vector
index itself. Any other filter costs a pass over the matching records, so prefer declared fields on large
spaces. `traverse` above 2 on a dense graph is slow; narrow the seed set with `tags`/`filter` first.

#### A large answer comes back as a prefix, and you page through the rest

The response is bounded by **`maxChars`** (default **50 000 over REST, 25 000 over MCP** — see the note on the parameter; `maxTokens` is the same control expressed
in tokens, and if you send both the smaller wins). What fits comes back as the **longest prefix of the ranked
matches**, every record whole, and `nextSkip` says where to continue from. A match is counted together with
its whole `_graph` subtree, so a deeper or wider traversal means fewer matches fit — they are absent, not
shortened:

```json
{
  "results": [ /* 22 matches, each complete, each with its own `_graph` */ ],
  "returned": 22,
  "count": 100,
  "truncated": true,
  "budgetBytes": 100000,
  "bytesReturned": 99612,
  "graphNodes": 240,
  "nextSkip": 22
}
```

- **The seven accounting fields are on EVERY response**, whether the budget bit or not: `returned`,
  `count`, `truncated`, `budgetChars`, `budgetBytes`, `charsReturned`, `bytesReturned` — with
  `budgetBytes` `null` unless you asked for a byte ceiling. A field that appeared only when it bit would
  be one whose absence has to be interpreted, and the caller who most needs it is the one who does not
  know to look. The default ceiling is expressed in the CHARACTER figures.
- **`count` is the real total**, never what was sent, and it stays the total on every page rather than shrinking
  as you advance. `returned` is what was sent, and it is `results.length` — read `returned` and you never have
  to count.
- **`budgetBoundBy` names the parameter to raise** when the size budget is what cut the answer: `maxChars`,
  `maxTokens` or `maxBytes` — the one whose ceiling the next match would have passed, or two of them when it
  would have passed both (raising one alone would not bring it in). The character ceiling is named `maxTokens`
  when your token figure was the lower, and `maxChars` otherwise, including when you sent neither: the default is
  raised by stating `maxChars`. It is absent on an answer that was not cut, and on one that stopped for another
  reason (`truncatedBy` `walk_budget` or `deadline`), where a bigger ceiling would not help. Only the server can
  say this: working it out from `budgetChars` and `budgetBytes` fails whenever both are set and the byte ceiling
  is the larger.
- **`nextSkip` appears exactly when `truncated` is true.** Send it back as `skip` and you get the next prefix.
  It is stated rather than left as arithmetic on purpose: `skip + returned` is a sum a caller can get wrong,
  especially the second time round when `skip` was already non-zero.
- **Truncation is atomic at the match, and the answer is always a prefix.** The first match whose complete
  `_graph` subtree would not fit is omitted and so is every match after it, even a later smaller one. No
  answer has a hole in the middle and no record arrives with half its graph. **That is what makes `skip`
  correct** — a budget that packed the gaps with smaller matches would produce pages no offset can continue.
- **A single match larger than the whole budget is still returned, alone.** A budget must not become a wall.

##### Paging with `skip`

```json
{ "query": "vault credential rotation", "topK": 100, "maxBytes": 40000, "skip": 22 }
```

Loop while `truncated`, feeding `nextSkip` back as `skip`; the page that comes back with `truncated: false`
carries no `nextSkip` and is the last one. Skipping past the end returns zero results with `truncated: false`.

**This is a continuation over one ranked answer, not a cursor over a snapshot.** Each call re-runs the search,
so a write landing between two pages can shift what falls where — the same caveat `/query`'s `skip` carries. For
a set that must be internally consistent, ask for the remainder as a spill instead: it is kept as it stood when
the search ran.

**The ranking itself is deterministic, though**, which is what makes paging usable in the ordinary case: results
on the same score are ordered by `_id` ascending, so an unchanged corpus always produces the same order.

##### `remainderDump`: the whole remainder as one spill (opt-in)

Send **`remainderDump: true`** and the matches that did not fit are also kept as a **read spill** — for your
token, outside every space — and reported as `remainder`:

```json
{
  "remainder": {
    "matches": 78,
    "records": 264,
    "spillId": "9f1c…",
    "path": "_tmp/results-9f1c….json",
    "download": "/api/brain/spills/9f1c…",
    "expiresAt": "2026-08-14T20:11:00.000Z"
  }
}
```

- **It defaults to off.** The common caller wants the next page, not a download, and says so by omission.
- **A search never writes into a space**, with or without this flag. The spill is not a file, is not in the
  space's storage or usage figures, never syncs to a peer, and no backup carries it.
- **`remainder` holds ONLY what did not fit.** It is a continuation, not a copy: the records already in
  `results` are not repeated in it.
- **`remainder.matches` and `remainder.records` describe the SPILL** — matches in it, and matches plus their
  traversed nodes. Both are counted from what was actually kept, so neither can disagree with what you read.
- **`nextSkip` is still there when you ask for the spill**, so wanting it never costs you the ability to page.
- **When the spill cannot be kept, the answer says why and loses nothing else.** `remainder` is absent, a
  top-level `spillRefused` names the reason (see [Reading a spill](#reading-a-spill-get-apibrainspillsid-and-mcp-read_spill)),
  and `truncated` and `nextSkip` are exactly what they would have been — paging still reaches every record.
- **No embedding vectors are kept**, at any depth.
- `path` is **deprecated** — see [Reading a spill](#reading-a-spill-get-apibrainspillsid-and-mcp-read_spill).
  Read the spill by `spillId`.

#### Reading a spill: `GET /api/brain/spills/:id` and MCP `read_spill`

An answer hands you a spill as `remainder` above, only when you sent `remainderDump: true`. Before 5.6.0 a
traversal past its inline node cap also spilled its whole graph behind `graphComplete`; no answer does that now
([a match comes with its whole graph or not at all](04h-graph-augmented-recall.md)), and a `graphComplete.spillId`
you still hold is read the same way until it expires. Either is read on either door, with the same parameters:

```http
GET /api/brain/spills/:id?skip=0&maxChars=50000
```

```json
{ "tool": "read_spill", "arguments": { "id": "9f1c…", "skip": 0 } }
```

| Parameter | Default | Description |
|---|---|---|
| `id` | — | The `spillId` the answer named (a path segment on REST) |
| `skip` | `0` | Items to skip — send the previous page's `nextSkip` |
| `maxChars` | `50000` REST / `25000` MCP | Ceiling on the window in characters — the same budget, and the same sanctioned difference between the doors, as on `recall` |
| `maxBytes` | none | Ceiling on the window in UTF-8 bytes |
| `maxTokens` | none | Converted to characters at 3.5 per token; the smaller figure applies |

**Response** `200`: `kind` (`results` or `graph`), `request` (what the search asked for, so the spill describes
itself), `total` (items in the whole spill), `expiresAt`, `ceilingHit` (graph spills only, when present),
`items` (a window of whole items), `returned`, `skip`, `truncated`, `nextSkip` (present exactly when
`truncated` is), `charsReturned`, `bytesReturned`, `budgetChars`, `budgetBytes`, and `budgetBoundBy` when the
window's size ceiling is what ended it (the parameter to raise, as on `recall`). Loop while `truncated`,
feeding `nextSkip` back as `skip`, exactly as you page a recall. An item is never split between two windows, and
the first item of a window is returned even when it alone passes the budget.

- **A results spill's items are the matches**, each whole, with its complete `_graph`. A match that could not be
  read whole is not in it; the spill's `request` names it in `incompleteRows` and counts it in `incompleteCount`.
- **An older graph spill** (`graphComplete.spillId`, from an answer made before 5.6.0) is still read the same way
  until it expires; its items are the traversed nodes, flat.

**Who can read it.** Only the token that ran the search, and only while that token still holds knowledge read on
**every** space whose records are in the spill — checked when you read, not when the spill was made. On MCP every
one of those spaces must also be inside the connection's accessible spaces. The route needs no other right and
takes no `space`: the spill knows which spaces it holds.

**How long it lives.** Up to one day, and it may be evicted earlier: each token has a share of spills, by count
and by size, and past it the token's **own** oldest spills make room for its newer ones. Another caller's spills
never evict yours. A spill belongs to the token id, so an OAuth connector that re-consents gets a new token and
loses the spills its old one made.

**It is a snapshot.** A spill holds the records as they were when the search ran, so a record deleted or redacted
afterwards stays readable **in that token's spill** until the spill expires — at most a day later — and nowhere
else. Deleting or wiping a space drops every spill holding its records at once, and renaming a space carries them
to the new id.

| Status | Meaning |
|---|---|
| `404` | Unknown id, expired, or not issued to this token — **one answer for all three**, on both doors, so no token can learn that another's spill exists |
| `410` | Evicted by this token's own newer spills. Only the owner ever sees it. Repeat the search to make a new one |
| `400` | A malformed `skip` or budget, with the same wording `recall` uses |

**`spillRefused`.** A search that could not keep its spill still answers in full, as if it had not asked for
one, and adds a top-level `spillRefused` with one of these codes:

| Code | Why |
|---|---|
| `over-share` | The spill alone is larger than one token's share (`READ_SPILL_TOKEN_MAX_MB`) |
| `instance-ceiling` | The instance already holds its maximum of spills (`READ_SPILL_INSTANCE_MAX_MB`). The ceiling refuses; it never evicts another caller's spill |
| `no-token` | The call carried no token id, so there is nobody to keep the spill for |
| `unattributed` | A record names no space, so who may read the spill cannot be decided |
| `empty` | There was nothing to keep |
| `failed` | The store failed; the instance log says why |

The caps are operator settings — see [Environment Variables](02-hosting.md#environment-variables).

**`path` is deprecated.** `remainder.path` is still sent, as `_tmp/results-<spillId>.json` (and an older
`graphComplete.path` was `_tmp/graph-<spillId>.json`), because before 5.6.0 a spill was a file in the
space and an MCP agent's only road to it was `read_file`. No such file exists now: `read_file` and
[`GET /api/files/:spaceId?path=…`](05-files-api.md) resolve that exact path against the spill store, under the
same rule as above (the issuing token only, the same `404` and `410`), and return the spill's first window under
that door's default budget — `truncated` and `nextSkip` say when that was not all of it, and `read_spill` (or the
spill route) continues from `nextSkip`.
Both the field and that resolution are removed at the next major. Read by `spillId`.

Reading a spill is audited as `brain.spill.read` — a read, so it is recorded only when the instance logs reads.

#### Recall without passage bodies (`includeFileContent`)

A file result's `content` is the passage body, and it is by far the largest field a result carries — paid for
`topK` times, in tokens. `includeFileContent: false` omits it and returns everything needed to decide *which*
passage you want: path, heading, chunk index, tags, properties.

```json
{ "query": "retention policy", "types": ["file"], "includeFileContent": false }
```

That turns one expensive call into a cheap two-phase flow — recall to find **where** something is, then read
only the chunk you chose (`GET /api/files/:spaceId/…`). MCP `recall` and `similar` take the same
flag with the same meaning.

It drops `content` and nothing else, on file results and nothing else — the flag is about the passage body,
not about thinning a result. The default is `true`.

#### Searching for something you just wrote (no parameter — it is automatic)

`$vectorSearch` reads an index, and that index lags behind the collection: the vector is on the document the
moment it is written, but recall does not see it until mongot has ingested it, and that lag has been
measured past 150 seconds. So every recall **also scans the newest
records straight from each collection** — write a fact and search for it in the next breath and you find it.

- **`includeFreshWrites` was removed in 5.0; if you send it, delete it** — unknown field, `400`.
- **Its cost:** 159–167 ms against 91–101 ms without the scan on a space with 220 records inside the
  window, and nothing at all on a quiet one.
- **A fresh hit is indistinguishable from an indexed one** — same shape, same `score`, same fields — and it
  honours `filter` and `tags` like the rest of the search.
- **Bounded, which is why it can be unconditional**: the newest 200 records of the last 180 seconds, per
  knowledge type, so cost tracks recent writes rather than the size of the space.
- **It does not help a record still QUEUED for embedding.** The scan compares vectors, so one whose job has
  not run has nothing to compare. What it closes is the gap between *embedded* and *indexed*.
- **`exact: true` is not an alternative**: it scans the index exhaustively rather than the collection, and
  reports the same lag (ANN 1088 ms, ENN 1083 ms on the same insert). `ythril_recall_fresh_writes_found_total`
  counts what the scan found — zero means the index is keeping up on this instance.

#### Filtered Recall (`filter` parameter)

Use `filter` to restrict results to records where specific properties match a condition.

**The promise: `topK` is filled from every record that satisfies the filter, whatever its vector rank.** A
filtered recall cannot silently miss a matching record. If an answer could not be completed, `degraded` says
`filter_window` and what was found is returned.

**The cost is what differs.** A filter on `tags`, `type`, `name`, `status`, `label` or a schema-declared
`properties.<key>`, written as a flat conjunction in either grammar, is applied by the vector index itself and
costs what an unfiltered recall costs. Any other filter — an undeclared property, `exists`, `ne`, `$or`,
`$regex` — costs a pass over the space's matching records. Declare a heavily filtered property in the space
schema to keep it fast. `filterPath` in the response says which this answer took: `prefilter` (the index
applied it) or `exhaustive` (the index could not; the answer is still complete). A filtered recall over **files**
always says `exhaustive`: file records also carry this instance's exclusion of deleted files, which the index cannot
apply. An unfiltered recall reports no `filterPath` at all.

**Two grammars are accepted.** The operator-object form below takes one operator object per key, AND-ed across
keys. **Raw MongoDB is also accepted** — the same operators `query` takes (`$or`, `$and`, `$not`, `$nor`, `$in`, `$regex`,
`$elemMatch`, the comparisons), nested to depth 8, validated by the same parser with the same refusals.

The operator-object form cannot express an OR at any length; the raw grammar gives meaning-ranking *and* a real
predicate in one call:

```json
{
  "query": "authentication architecture decisions",
  "types": ["entity"],
  "filter": {
    "type": "message",
    "$or": [
      { "properties.status": "open" },
      { "properties.kind": { "$in": ["ask", "request"] } }
    ]
  }
}
```

**Both doors accept and refuse the same filters**, including the refusals: a MIXED filter and an operator the
parser refuses fail identically on REST and on the MCP `recall` tool.

These rules apply to both grammars:

- **A date of a chrono entry may be written in any clear form**, and an unclear one is a `400`, as in `filter`
  ([Dates in a filter](04c-chrono-api.md#dates-in-a-filter)).
- **A filter that MIXES them is a `400`** naming the offending keys, rather than one half quietly winning.
- **Any key is accepted.** A key decides only whether the index can apply the filter, never whether it is allowed.
- **`tags` and a filter naming `tags` both apply.** A record must carry the `tags` AND satisfy the filter; the
  filter narrows the parameter, never replaces it.

```json
{
  "query": "authentication architecture decisions",
  "types": ["entity"],
  "filter": {
    "properties.status": { "eq": "accepted" },
    "properties.domain": { "eq": "security" }
  }
}
```

**Supported operators:**

| Operator | Meaning | Example |
|----------|---------|---------|
| `eq` | Exact equality | `{ "eq": "accepted" }` |
| `ne` | Not equal | `{ "ne": "draft" }` |
| `in` | Value is in array (any-of) | `{ "in": ["security", "auth"] }` |
| `exists` | Property is/isn't present | `{ "exists": true }` |
| `gt` | Greater than (numeric) | `{ "gt": 10 }` |
| `gte` | Greater than or equal | `{ "gte": 5 }` |
| `lt` | Less than (numeric) | `{ "lt": 100 }` |
| `lte` | Less than or equal | `{ "lte": 99 }` |

Multiple operators on the same key are AND-ed (range queries):

```json
{ "properties.score": { "gte": 50, "lt": 100 } }
```

**Examples:**

```json
// Only accepted ADRs
{ "filter": { "properties.status": { "eq": "accepted" } } }

// Records tagged with "security" OR "auth" (any-of)
{ "filter": { "tags": { "in": ["security", "auth"] } } }

// Entities of type "service" with a count property > 0
{ "filter": { "type": { "eq": "service" }, "properties.count": { "gt": 0 } } }

// Records where properties.domain exists
{ "filter": { "properties.domain": { "exists": true } } }
```

> **Performance note:** A filter that references only declared index fields — `tags`, `type`, `name`, `status`, `label`, and any schema-declared `properties.<key>` — using the operators `eq`, `in`, `gt`, `gte`, `lt`, or `lte` is applied by the vector index, so its cost is proportional to the number of matching records rather than the whole collection. Any other filter is answered from the nearest records first and, when those cannot prove they hold the answer, completed by reading the matching records' ids from the collection and scoring them — complete either way, and slower on a large space with many matches. To keep a heavily filtered property on the fast path, declare it in the space schema rather than adding a standalone MongoDB index.

**What is vector-indexed:**

| Data type | Embedded? | Fields included in embedding text | Returned by `recall`? |
|-----------|:---------:|-----------------------------------|:---------------------:|
| `fact` | ✅ | `tags` + entity names + `fact` + `description` + `properties` | ✅ |
| `entity` | ✅ | `name` + `type` + `tags` + `description` + `properties` | ✅ |
| `edge` | ✅ | `tags` + `from` + `label` + `to` + `type` + `description` + `properties` | ✅ |
| `chrono` | ✅ | `type` + `status` + `title` + `tags` + `description` + `properties` | ✅ |
| `file` | ✅ | `path` + `tags` + `description` | ✅ |

> **Note — `properties` in the embedding text.** `properties` are embedded as `key value`
> pairs (both the key *and* the value), so a phrase living only in `properties.outcome` is
> findable via `recall`. An `edge` or `chrono` record embedded by 1.4.4 or earlier lacks its
> `properties` until re-embedded — reindex the space: `POST /api/brain/spaces/:spaceId/reindex`.

---

### Find Similar (Vector Similarity by Entry ID)

```http
POST /api/brain/similar
```

Given an existing entry's `_id`, find other entries with high vector similarity. Unlike `recall` (which re-embeds a text query), `similar` uses the entry's **stored embedding vector** directly — no re-embedding step. Ideal for deduplication, "more like this", and merge detection.

> **Also available as MCP tool:** `similar`, and this endpoint answers THROUGH it (`Q-89`), exactly as `POST /api/brain/recall` answers through `recall`: the same parameters, the same refusals in the same words, the same JSON. `space` is optional on both and says where the SOURCE entry lives; omit it to find the entry in any space you can read. `crossSpace: true` searches every space you can read even when `space` is given — naming the source's space and searching all the others is a request omitting `space` cannot express.
>
> **Breaking, since `Q-89`:** hits used to come back FLAT here (`{_id, name, …, score}`) and `source` as the whole record with `score: 1.0`, while MCP answered in the shape below. A REST client reads `hit.record.<field>` where it read `hit.<field>`, and `source.id` where it read `source._id`.

**Request body:**

```json
{
  "entryId": "<UUID of the source entry>",
  "entryType": "fact",
  "targetTypes": ["fact", "entity"],
  "topK": 10,
  "minScore": 0.7,
  "traverse": 0,
  "includeFileContent": true,
  "crossSpace": false
}
```

| Field | Required | Default | Description |
|-------|----------|---------|-------------|
| `entryId` | ✅ | — | UUID of the entry to use as the query vector |
| `entryType` | ✅ | — | Knowledge type of the source entry (`fact`, `entity`, `edge`, `chrono`, `file`) |
| `targetTypes` | — | all types | Which knowledge types to search in |
| `topK` | — | `10` | Maximum results, 1–100 on both doors; outside that is a `400`. **Changed** (`Q-89`): REST used to clamp it |
| `minScore` | — | `0.0` | Minimum cosine similarity threshold |
| `traverse` | — | `0` | Graph-expansion depth (0–5). With `traverse > 0` each match is expanded along edges and the connected entities come back alongside it — see the response shape below |
| `includeFileContent` | — | `true` | Whether file-chunk results carry their passage `content`. `false` returns locations and metadata only, exactly as on `recall` |
| `includeRecordMeta` | — | `false` | Add back the fields that describe where a record SITS rather than what it says: `createdAt` and `updatedAt` (link ids are link records since 5.0 — reach them with `traverse`). Measured on a real corpus only **30%** of a recall answer was content and most of the rest was this, which at a tight `maxChars` is evidence you paid for and did not get. `createdAt` is the one to be careful of — it is when the RECORD was written, not when the remembered thing happened, which lives in the record's own properties. **Applies recursively**, so a `traverse` answer's `_graph` follows it at every depth. MCP takes the same parameter with the same default. A non-boolean is a `400`, never coerced |
| `includeDiagnostics` | — | `false` | Add back the three fields a result carries for the SYSTEM rather than for you: `matchedText` (the exact pre-embedding source string — for a file chunk, the passage a SECOND time), `embeddingModel` and `seq`. **Applies recursively**, so a `traverse` answer's `_graph` nodes and edges follow it at every depth. Off by default on both doors. **It does NOT gate the per-stage scores.** `lexicalScore`, `fusedScore` (with `vectorRank` and `lexicalRank`, the two ranks it came from) and `rerankScore` are returned unconditionally on both doors, because the one that decided a result's position must not be the one you cannot read — and a handful of numbers is not a cost worth a flag. The embedding VECTOR is not among them and is never returned by anything. A non-boolean is a `400`, never coerced |
| `projection` | — | none | Fields to include (1) or exclude (0), the same grammar `POST /api/filter` takes, applied to each hit's `record`. Dotted paths work: `{"name": 1, "properties.status": 1}`. **Applies recursively** — a `traverse` answer's `_graph` nodes and edges are projected at every depth, which is where a large answer's size actually comes from. Inclusion and exclusion cannot be mixed (the non-`_id` fields decide which you meant, and `_id` decides only when it is the only key, so `{"_id": 1}` makes each `record` exactly `{_id}`); `_id` survives an inclusion projection unless you send `_id: 0`; and a field no read returns (the vector `embedding`, `deliveredBy`, an edge's write guards `_functionalGuard`, `_inverseFunctionalGuard`, `_symmetricGuard`, `_bothEndsGuard`) can never be projected back in — naming it is dropped rather than honoured, and an inclusion left with nothing answers `_id` alone. `score`, `spaceId`, `type` and `_graph` sit on the hit beside `record`, so a projection cannot lose the score you searched for |
| `maxChars` | — | `50000` REST / `25000` MCP | Ceiling on the serialised response body, in **characters**, and the ceiling that carries the defaults. **The default differs by DOOR: 50000 over REST, 25000 over MCP.** Both doors accept this parameter identically — same floor, same ceiling, same refusal — and only the number applied when you send nothing differs, because an MCP tool result meets a hard per-result ceiling inside the client that the caller cannot raise while a REST body lands in a buffer its caller allocated. Raise it if yours can take more. Characters equal bytes only for ASCII; for a byte ceiling use `maxBytes`. **The answer is a PREFIX of the ranked results and every record in it is WHOLE** — full body, full properties, complete `_graph`, byte-identical to that record from an unbudgeted call. Truncation is atomic at the match: the first match whose subtree would not fit is omitted and so is everything after it, so no answer has a gap and none carries a record with half its graph. **That is what the guarantee costs** — the budgeted unit is a match TOGETHER WITH its subtree, so a deeper or wider `traverse` means fewer matches fit, and the ones that do not are absent rather than shortened. `returned`, `count`, `truncated`, `budgetChars`, `budgetBytes`, `charsReturned` and `bytesReturned` are on EVERY response, so absence never has to be interpreted; a truncated one adds `nextSkip`, which you send back as `skip` |
| `maxBytes` | — | **none** | Ceiling on the serialised response body, in **real UTF-8 bytes**. `Grüße aus Köln — ąćę` counts 31 characters against 39 bytes; three emoji count 17 against 23. A transport or client limit IS in bytes. **Before 3.7 this bounded characters** — to keep that behaviour, send the same number as `maxChars`. **It has no default**, deliberately: bytes are always ≥ characters, so a byte default equal to the character one would silently become the binding constraint on every non-ASCII answer. **When you set both, both apply** — the answer stops at whichever ceiling it reaches first |
| `maxTokens` | — | none | A convenience onto **`maxChars`**, converted at a fixed 3.5 characters per token. The ratio is not configurable (`charsPerToken` was removed in 5.0); a caller who needs the ceiling exact should state `maxChars`. If both are sent the **smaller** resulting character figure applies. It is an approximation — the server does not know your tokeniser |
| `lang` | — | none | One BCP 47 tag: each property marked as text in several languages answers in that language under its plain key, on every match and on every node and edge of its `_graph`, and each record says which in `languages` ([Reading one language](06g-languages-and-quantities.md#reading-one-language)). A tag the reader cannot use (a list, `*`) is a `400` with `code: "bad_lang"` |
| `skip` | — | `0` | How many of the ranked matches to skip before filling the byte budget. **This is how you read a truncated answer**: a response with `truncated: true` carries `nextSkip`, and sending it back gets you the next prefix — no match repeated, none missed. The ranking is recomputed per call, so it is a continuation over one ordered answer rather than a cursor over a snapshot |
| `remainderDump` | — | `false` | Also keep the matches that did not fit as a read spill and report it as `remainder`, exactly as on `recall` — see [Reading a spill](#reading-a-spill-get-apibrainspillsid-and-mcp-read_spill). Never written into any space. Off by default — page with `skip` to reach the same records without one |
| `crossSpace` | — | `false` | If `true`, search across all spaces the token can access |

**Response** `200`:

```json
{
  "source": { "type": "entity", "id": "...", "summary": "auth-service (service)" },
  "results": [
    { "score": 0.91, "spaceId": "dev-apps", "type": "entity", "record": { "_id": "...", "name": "auth-gateway" } },
    { "score": 0.84, "spaceId": "dev-apps", "type": "fact", "record": { "_id": "...", "fact": "Auth service uses PKCE..." } }
  ],
  "count": 2,
  "traverseDepth": 0
}
```

- `source` names the entry you asked about as `{type, id, summary}` — it is never among `results`
- Results sorted by `score` descending; `spaceId` is on every hit
- The size answer (`returned`, `truncated`, `budgetChars`, `charsReturned`, …) is on every response, as on `recall`
- `degraded` (since 6.4) — present only when the matches may be incomplete, with the same reasons as `recall`'s
  [reason table](#bounding-a-recall-in-time-maxtimems-and-degraded): `index_not_ready` while a collection's vector index
  is being built over records it should serve, `index_unavailable` when one refused for another reason. Every space and
  type is searched together, so one broken index no longer fails a cross-space `similar`; the others answer. Treat a
  reason you do not know as "degraded". A `similar` is not a recall, so it does not move `ythril_recall_degraded_total`

**With `traverse > 0`** the response carries the same graph-augmented shape `recall` uses: each match gains a `_graph`
array of `{edges, node, paths}`, nested nodes carry their own `_graph`, and the envelope adds `traverseDepth`, `traverseAsOf`
(the instant the walk read, as on `recall`) and `graphNodes`. `count` stays the number of matches. The traversed nodes are capped at
`min(topK × (traverse + 1) × 4, 5000)` minus the matches — the formula shapes a normal answer, and the
absolute figure is what keeps an uncapped `topK` from turning a walk into an unbounded query. It is the same builder behind both endpoints and both doors — see
[Graph-Augmented Recall](04h-graph-augmented-recall.md#graph-augmented-recall-traverse-parameter) for the field-by-field table.

```json
{
  "source": { "type": "entity", "id": "...", "summary": "auth-service (service)" },
  "results": [
    {
      "score": 0.91, "spaceId": "dev-apps", "type": "entity", "record": { "_id": "...", "name": "auth-gateway" },
      "_graph": [
        {
          "edge": { "_id": "...", "from": "...", "to": "...", "label": "depends_on", "description": "gateway calls it on every login", "tags": [] },
          "node": { "_id": "...", "type": "entity", "name": "token-service" },
          "paths": [["<match id>", "<token-service id>"]]
        }
      ]
    }
  ],
  "count": 1,
  "traverseDepth": 1,
  "traverseAsOf": "2026-12-11T09:30:00.000Z",
  "graphNodes": 1
}
```

**Common use cases:**

| Use case | Parameters |
|----------|-----------|
| Dedup scan | `entryType: "entity"`, `targetTypes: ["entity"]`, `minScore: 0.90` |
| "More like this" | `topK: 5`, all target types |
| Cross-space merge detection | `crossSpace: true`, `minScore: 0.85`, `targetTypes: ["entity"]` |
| Fact consolidation | `entryType: "fact"`, `targetTypes: ["fact"]`, `minScore: 0.88` |
