# SPARQL API — querying the records as RDF

> Part of the [Ythril Integration Guide](../integration-guide.md).

A space with RDF switched on ([Exports](06f-exports.md)) answers SPARQL 1.1 queries over its records: the statements a
query sees are the ones the [RDF records export](06f-exports.md) writes, under the same addresses, and those the space's schema
adds for its edge labels and types ([what the schema adds](#what-the-schema-adds-to-a-query)). A
[stored index](#the-triple-index-and-when-a-query-reads-the-records) makes queries faster and changes no answer. The same capability on both doors:

| | REST | MCP | rights |
|---|---|---|---|
| ask a query | `GET /api/brain/spaces/:spaceId/sparql?query=...`, `POST /api/brain/spaces/:spaceId/sparql` | `sparql_query` | `knowledge: read` |
| change records ([SPARQL Update](#sparql-update)) | `POST /api/brain/spaces/:spaceId/sparql/update` | `sparql_update` | `knowledge: write` |

## The protocol

The REST door is the [SPARQL 1.1 Protocol](https://www.w3.org/TR/sparql11-protocol/#query-operation) query operation:

- `GET ...?query=<text>`: the query in the URL. A URL is bounded by the server's header size, and a reverse proxy may log it with the
  query in it: prefer POST.
- `POST` with `Content-Type: application/sparql-query`: the query is the body; the other parameters go in the URL.
- `POST` with `Content-Type: application/x-www-form-urlencoded`: every parameter in the body (`query=...`).
- `HEAD`: the `GET`'s status and headers; the query is parsed and checked, nothing is run.

Parameters, on both doors:

| Parameter | Meaning |
|---|---|
| `query` | The SPARQL 1.1 query: SELECT, ASK, CONSTRUCT or DESCRIBE. At most 64 KiB. |
| `limit` | The most rows (or statements) the answer may hold, at most `sparql.maxResults`. An answer over it is refused, never cut: to cut, write `LIMIT` in the query. |
| `default-graph-uri`, `named-graph-uri` | The protocol's dataset (repeatable), replacing the query's `FROM` and `FROM NAMED`. |
| `maxChars`, `maxBytes`, `maxTokens` | MCP only: size ceilings on the tool's answer, which admit whole rows only (below). |

`:spaceId` (MCP `space`) may be your own [personal view](06d-personal-views.md): the query then reads every member you read.

## What a query sees

- **The default graph is the union of the members**; each member space is also a named graph, its graph address being the space's RDF base
  (`GRAPH ?g { ... }` binds `?g` to it).
- **The records only.** The export's description graph (the report node) is not served.
- **Your rights.** A member you cannot read is not there at all. Without `files: read` on a member its file statements are left out; the
  answer says so (below).
- **FROM, FROM NAMED and `default-graph-uri`** naming a graph that is not one of your members hold nothing: the answer is empty, never a
  refusal, so no answer says which other graphs exist.
- **Edges in RDF 1.2 form:** an edge is `<from> <label> <to>`, and its details (weight, type, properties) are on its reifier,
  `?r rdf:reifies <<( <from> <label> <to> )>>`. The annotation syntax `<< <from> <label> <to> >> ythril:weight ?w` reads them.
- **Languages and quantities** ([how they are written](06g-languages-and-quantities.md#in-rdf-records-export-sparql-and-import)): a
  property in several languages is one tagged literal per language; tags compare without regard to case (`"Chair"@en-gb` finds
  `"Chair"@en-GB`) and `lang()` gives the language without its direction. A quantity is its decimal in the usual unit beside a `cdt:ucum`
  literal of the stored value: compare the decimal (`FILTER(?w >= 0.5)`); the `cdt:ucum` value is no number to SPARQL. A value stored
  without a unit is read in the unit it was written in, so a changed usual unit never shifts the decimal of a record the conversion run
  has not reached yet.
- **A record by the address it was imported under.** An imported record states `<record> owl:sameAs <source address>`, and a query may
  name the source address wherever it names a node: as a pattern's subject or object, in `VALUES`, in a bare `BIND(<X> AS ?v)` and as an
  operand of `=`, `!=`, `sameTerm`, `IN` and `NOT IN`. Before the query runs each such address a member's record holds is replaced by that
  record's address, so `<X> rdfs:label ?l` and `FILTER (?p != <X>)` answer as the source file would, and an answer names the record's own
  address. An address inside any other function stays as written (`STR(<X>)` is X's own text), the object of `?r owl:sameAs <X>` and of
  `?x rdf:type <X>` is never replaced (the first asks by the address, the second names a class), and a lookup that fails answers
  `503 sparql_store_unavailable` or `503 sparql_timeout` like any read of the query.
  An address two records hold stands for both (each is the same as it). A SPARQL Update meets the address the same way, and
  `INSERT DATA { <record> owl:sameAs <X> }` / `DELETE DATA` add and remove one (an address another record holds is refused,
  `source-address-held-by-another`, `source-address-held-twice` or `source-address-claimed-twice`; a `DELETE`/`INSERT` that moves it
  from its holder to another record is not); `INSERT DATA` naming an address nobody holds is still `subject-not-an-address-here`.
- **`owl:sameAs` between two records is an edge.** A space with RDF on writes its fixed labels `sameAs` and `differentFrom` at OWL's own
  `owl:sameAs` and `owl:differentFrom`, so `<a> owl:sameAs <b>` with `<b>` the address of a record of the space is the `sameAs` edge between
  them, never a source address: the replacement above leaves a record's own address as it is. `INSERT DATA { <a> owl:sameAs <b> }` writes
  that edge and `DELETE DATA` removes it; an `owl:sameAs` whose object is no record address of the space is a source address, as above.

### What the schema adds to a query

A query reads the records as the space's schema reads them, as [graph traversal and `filter`](06h-edge-label-readings.md) already do:

- **An edge pattern reads every spelling of its label.** `?x :ownedBy ?y` finds the edges stored as `owns`, turned round, where `owns`
  declares `inverseOf: ownedBy` ([Edge Labels Read From Both Ends](06h-edge-label-readings.md)). A symmetric label (`marriedTo`, and the
  fixed `sameAs` and `differentFrom`) is read from both ends: one stored edge answers `<a> :marriedTo <b>` and `<b> :marriedTo <a>`.
  A transitive label is not followed in a chain, and `owl:sameAs` is read symmetric and not transitive: write a property path
  (`:ancestorOf+`) for the chain.
- **An edge pattern reads its label's sub-labels and equivalents.** Where `owns` declares `subLabelOf: ["relatedTo"]` and `relatedTo`
  declares `equivalentLabel: ["linkedTo"]` ([Sub-labels and equivalent labels](06h-edge-label-readings.md#sub-labels-and-equivalent-labels)),
  `?x :relatedTo ?y` matches the `owns`, `linkedTo` and `relatedTo` statements, each once, and a stored `owns` edge also answers
  `<a> :relatedTo <b>`. A parent's inverse name reads its sub-labels turned, and a symmetric parent reads them from both ends.
- **A type pattern matches the type's sub-types.** `?x a :Pet` finds the records of `Pet`, of its sub-types and of its equivalent types
  ([Type Relations](06i-type-relations.md)), and `<x> a ?c` answers the record's type, its ancestors and their equivalents: at most one
  row per type in that closure.
- **Every pattern.** An unbound predicate too: `?s ?p ?o FILTER(?p = :ownedBy)` answers as `?s :ownedBy ?o` does, and `<x> ?p ?o` also
  answers the edges that end at `x` under their inverse names (one more read of the edges that end at it, naming only the labels read
  from their other end, so a plain sub-label's edges that end at `x` are not read twice), however many labels have one.
  A statement found through two spellings is answered once. Every record the readings read counts toward `sparql.maxRecordsRead`, as any
  record a query reads, and a query that stops early (`LIMIT`) reads no more than it takes.
  A pattern that reads more than 64 types or spellings once the sub-types, sub-labels, equivalents and inverse names are read
  (`ENTAILED_PATTERNS_MAX`) is refused `413 sparql_too_much_read` and nothing is answered. Only a type can reach it: a label's
  rows are read in one pattern per end however large its hierarchy, so the message names the type ("The pattern on the type
  `<x>` reads more than 64 types once the schema's sub-types and equivalents are read"): name a narrower type.
  The ancestors and equivalents a `<x> a ?c` answer adds are the type's own closure, so their number is bounded by the schema.
- **A query, not a store.** CONSTRUCT and DESCRIBE over a plain query return the statements the readings add, so their answer is no export.
  The [RDF export](06f-exports.md), the `/ld/` pages, a [SPARQL view](#a-sparql-view) (its query and its export) and an Update's `WHERE`
  read the stored form: an edge as it is stored, a record of its own type only.
- **Who sees the readings.** A caller with `knowledge: read` and no `schema: read` is answered the inverse names and super-types the schema
  declares: graph traversal and `filter` give the same readings to the same callers, so the query door shows nothing they could not ask there.

The readings follow the OWL 2 RL rules for inverse and symmetric properties, for sub- and equivalent properties and for sub- and equivalent
classes (`prp-inv1`, `prp-inv2`, `prp-symp`, `prp-spo1`, `prp-eqp1`, `prp-eqp2`, `cax-sco`, `cax-eqc`). No transitive closure and no `owl:sameAs` substitution is made, and no `sd:entailmentRegime` is
advertised.

### A SPARQL view

A personal view can carry a SPARQL CONSTRUCT ([Personal Views](06d-personal-views.md#a-view-defined-by-a-sparql-construct)). A query on
such a view (`GET /api/brain/spaces/{spaceId}/sparql` with the view's id, `sparql_query` with `space: "@<name>"`) reads the statements the CONSTRUCT makes, not
the members' own:

- The CONSTRUCT runs first, over the members as you read them now, with every rule above (your rights, `files: read`, the bounds). A member
  you cannot read contributes nothing.
- Its statements are the stored form: the [readings the schema adds](#what-the-schema-adds-to-a-query) are not made, for its CONSTRUCT
  or for your query over it.
- Its statements are one default graph: `GRAPH ?g { ... }` finds nothing, and FROM, FROM NAMED and the dataset parameters name no graph of it.
- It may make at most 50 000 statements. More is `413 view_construct_too_large`, and nothing of it is answered. Your query is then bound
  as any other (`sparql.maxResults`, `limit`).
- SPARQL Update refuses such a view as its target: `409 view_is_construct`.

## Answers

| Query form | Media types, by `Accept` | Default |
|---|---|---|
| SELECT, ASK | `application/sparql-results+json` (also for `application/json`), `text/csv`, `text/tab-separated-values` | JSON |
| CONSTRUCT, DESCRIBE | `text/turtle`, `application/n-quads`, `application/ld+json` | Turtle |

- An ASK in CSV or TSV is a header row `_askResult` and `true` or `false`.
- A graph answer holding a triple term is RDF 1.2: the document opens with `VERSION "1.2"` and its Content-Type says `; version=1.2`. One holding a literal with a text direction (`"kursi"@ar--rtl`) and no triple term is RDF 1.2 without triple terms: `VERSION "1.2-basic"` and `; version=1.2-basic`.
  JSON-LD has no triple term, so such an answer is refused in JSON-LD (`409 rdf_unwritable`).
- Every answer says `Vary: Accept` and `Cache-Control: no-store`.
- **What was left out is said beside the answer**, never inside the results body a SPARQL client parses:
  - `X-Ythril-Members-Left-Out: <members>`: view members with RDF off, a contested base or a term clash; they were not read.
  - `X-Ythril-File-Triples-Withheld: <members>`: members whose file statements need `files: read`.

  Member ids are percent-encoded and comma-separated. MCP says the same in the summary's `warnings`:
  `[{ "code": "members_left_out", "members": [...] }, { "code": "file_triples_withheld", "members": [...] }]`.

**MCP** answers the body in the first text block, once: SPARQL results JSON for a SELECT or ASK, the admitted statements as N-Quads (one per
line, `mediaType: application/n-quads`) for a CONSTRUCT or DESCRIBE. The summary (`form`, `rows`, `returned`, `truncated`, the budget used,
`warnings`, `remainder`) is in the second block and in `structuredContent`, which does not repeat the rows. `charsReturned` and `bytesReturned`
measure the text returned. The size ceilings admit whole rows (or statements) only; what they cut is kept for a day as a [read spill](04a-recall-api.md), read with `read_spill`
(`remainder.spillId`). Each spilled item is `{ "spaceId", "members", "row" }`; deleting any of those spaces deletes the spill.

## Bounds

A query is answered whole or refused: the answer is collected in full before its status line, so a refusal is always a clean status and
never a short `200`.

| Config key | Default | What it bounds |
|---|---|---|
| `sparql.timeoutMs` | 30 000 | How long a query may run. |
| `sparql.maxRecordsRead` | 200 000 | Records one query may read, every pattern together. |
| `sparql.maxResults` | 10 000 | Rows (or statements) one answer may hold. |
| `sparql.maxResultBytes` | 67 108 864 (64 MiB) | Bytes of values (every term of every row or statement) one answer may hold, from 1 MiB to 1 GiB. |
| `sparql.maxIndexRowsRead` | 4 000 000 | Statements one query may read from its spaces' triple indexes, every pattern together; by default 20 times `sparql.maxRecordsRead`, from 1 000 to 200 000 000. |
| `sparql.memoryPerSpaceBytes` | 805 306 368 (768 MiB) | The most memory `sparql.starPath` may use for one space; a space past it is answered as with `starPath` off. Read only while `sparql.starPath` is not `off`. From 1 MiB to 64 GiB. |
| `sparql.memoryTotalBytes` | 1 073 741 824 (1 GiB) | The most memory `sparql.starPath` may use for every space together; past it the least recently used space is answered as with `starPath` off until it is needed again. Read only while `sparql.starPath` is not `off`. From 1 MiB to 64 GiB. |
| `sparql.heldHoldersBytes` | 268 435 456 (256 MiB) | The most memory `sparql.starPath` may use, over all spaces, to remember which records hold the outside addresses a query names; past it the least recently used are looked up again on the next query. A changed value takes effect on reload. Read only while `sparql.starPath` is not `off`. From 1 MiB to 64 GiB. |
| `sparql.starPath` | `off` | Reserved; leave it `off`. One of `off`, `shadow`, `on`. |

An answer holds every write that was acknowledged before the query began. A write not yet acknowledged may be missing from it, and is then missing whole: a write request (one save, one bulk write, one import page) is in an answer entirely or not at all. The answer is not a point-in-time snapshot of the space beyond that, so a record written while a long query runs may be in it.

### The triple index, and when a query reads the records

Each space with RDF on keeps a triple index: a stored copy of the statements its records make, that makes queries faster and is brought up
to date after every write. A query reads a space from its index when the index is ready, current for the space's schema and holds every
write acknowledged before the query began, and from its records otherwise. The index follows the database's change stream, so the database must be a replica set (see [Hosting](02-hosting.md#mongodb-flexibility)). The answer is the same either way: the same statements, the same rights (without `files: read` no file statement is
read from either) and the same refusals. Nothing is lost when an index is missing or behind; the space is only read more slowly.

**Rebuilds.** Ythril builds the index itself, in the background, and needs no action: after an upgrade from a release that kept no index,
after a restore, for a new space, and after a change of the space's schema. It also compares the index with the records from time to
time and rebuilds it when they differ. While an RDF import, a restore, a wipe or a rename holds the space, the rebuild waits, the log says
so once, and it runs within a minute after. While the build runs, queries, reads and writes work as before and the space is read from its
records. The index is a derived copy: it is not part of a backup, and it takes extra storage in the instance's database in proportion to
the statements the space's records make. An admin rebuilds one space at once with `space_rdf_rebuild` (MCP, `POST /api/space_rdf_rebuild`
with `{"space": "<id>"}`, or `POST /api/brain/spaces/:spaceId/rdf-index/rebuild`; the knowledge `admin` right on the space; `409 rdf_off`
for a space with RDF off, `409 rebuild_busy` when another instance's rebuild of the space is running; audited as `space.rdf.rebuild`) and reads its state with `space_rdf_index`
(`POST /api/space_rdf_index`; knowledge `read`): `status` (`ready`: queries read the index; `catching-up`, `stale`, `unbuilt` (not built yet) or `absent`: they read the records), `buildId`, `appliedPos` and
`rebuilding`.

A read from the index counts statements against `sparql.maxIndexRowsRead`; a read from the records counts records against
`sparql.maxRecordsRead`; either bound passed is `413 sparql_too_much_read`. A SPARQL Update always evaluates its patterns over the
records.

The keys are read live. At most two queries run at once on an instance and one per token (`503 sparql_busy` with `Retry-After`).
`SERVICE` (federation), `LOAD` and SPARQL Update are refused: this endpoint reads this server's own records and never reaches the network.
An Update has its own address ([SPARQL Update](#sparql-update)).
`REGEX` and `REPLACE` take their pattern and flags as literals, and a pattern that can take exponential time is refused.

## Refusals

Every refusal is `{ "error", "code" }` ([Error Format](03-auth-and-limits.md)); a parse error adds `line` and `column`, never the query's
text, and a `503` adds `retryAfterSeconds` and `Retry-After`.

| Status | Code | When |
|---|---|---|
| 400 | `sparql_no_query` | No `query`, an empty one, or more than one. |
| 400 | `sparql_malformed` | The text does not parse as SPARQL 1.1 (`line`, `column`). |
| 400 | `sparql_update_not_here` | An update: `update=`, `application/sparql-update`, or an update operation in `query`. Send it to `POST .../sparql/update` ([SPARQL Update](#sparql-update)). |
| 400 | `sparql_federation_refused` | A `SERVICE` anywhere in the query. |
| 400 | `sparql_pattern_refused` | A `REGEX` or `REPLACE` pattern or flags that are no literal, too long, or with nested quantifiers. |
| 400 | `sparql_bad_limit` | `limit` is no whole number from 1 to `sparql.maxResults`. |
| 400 | `sparql_bad_dataset` | `default-graph-uri` or `named-graph-uri` is no text. |
| 406 | `sparql_not_acceptable` | `Accept` names no format a SELECT or ASK answers in. |
| 406 | `rdf_format_not_acceptable` | `Accept` names no format a CONSTRUCT or DESCRIBE answers in. |
| 409 | `rdf_not_enabled`, `rdf_base_conflict`, `rdf_base_shared`, `rdf_base_nested`, `rdf_term_clash` | A space read alone has RDF off or unsettled names (the export's own refusals; a view leaves such a member out and names it). |
| 409 | `rdf_unwritable` | The answer holds a term no document of the format can carry (an IRI with a character an IRI cannot hold, a triple term in JSON-LD). |
| 409 | `view_sparql_not_construct`, `view_sparql_invalid` | The query names a SPARQL view whose stored query is no CONSTRUCT or no longer parses (a hand-edited `config.json`; a save refuses both with `400`). |
| 413 | `sparql_query_too_large` | The text is over 64 KiB, or a form holds more parameters than a query takes. |
| 413 | `sparql_too_many_results` | The answer holds more than `sparql.maxResults` rows, or more than `limit`. |
| 413 | `sparql_answer_too_large` | The answer holds more than `sparql.maxResultBytes` bytes of values, however few rows: a record may be 10 MB. |
| 413 | `sparql_too_much_read` | The query reads more than `sparql.maxRecordsRead` records, or more than `sparql.maxIndexRowsRead` statements of its spaces' triple indexes. |
| 413 | `view_construct_too_large` | The query names a SPARQL view whose CONSTRUCT makes more than 50 000 statements. |
| 415 | `sparql_unsupported_media_type` | A POST that is neither `application/sparql-query` nor a form, or whose charset or `Content-Encoding` is not read. |
| 503 | `sparql_timeout` | The query ran past `sparql.timeoutMs`. |
| 503 | `sparql_store_unavailable` | The store did not answer a read. |
| 503 | `sparql_busy` | No query slot is free for you. |

## Audit

Every query is recorded as `brain.sparql_query` ([Audit Log API](13-audit-log-api.md)), whatever `logReads` says: its form, the text's
length, the members read, the records read, the rows and the outcome, never the text. A query refused after it ran is recorded by the same counts
(`rows` 0) with the refusal's code as the outcome; an answered one has the outcome `answered`. An engine error no code names is answered `500` and
logged by its class only, never its message, which may hold the query.

## SPARQL Update

A [SPARQL 1.1 Update](https://www.w3.org/TR/sparql11-update/) changes the records of one space through the same write rules every other
write door keeps (the schema, strict linkage, the functional rule, the delete guard), and lands whole or not at all.

| | REST | MCP | rights |
|---|---|---|---|
| change records | `POST /api/brain/spaces/:spaceId/sparql/update` | `sparql_update` (also `POST /api/sparql_update`) | `knowledge: write` |

- `POST` with `Content-Type: application/sparql-update`: the Update is the body; `using-graph-uri` and `using-named-graph-uri` go in the URL.
- `POST` with `Content-Type: application/x-www-form-urlencoded`: every parameter in the body (`update=...`).
- MCP and `POST /api/sparql_update` take `{ space, update, using-graph-uri, using-named-graph-uri }`.
- The text is at most 64 KiB. `:spaceId` is a space: a view id is answered as a space that does not exist. The `schema` rung is never asked
  and never implied.

**What it takes.** `INSERT DATA`, `DELETE DATA`, `DELETE/INSERT ... WHERE` and `DELETE WHERE`, several joined by `;`. Each part reads the
space as you read it plus what the parts before it changed. A record is named by its address under the space's RDF base, as the export and
the query write it. A new subject under an address of the space is inserted under an id the server makes; the address's own id is not used,
and the answer's `ids` give the new ids. An edge's details are statements about its reifier (see [What a query sees](#what-a-query-sees)).
A property a record states at the addresses of several of its types (an inherited one, see [RDF names](06f-exports.md#rdf-names-metardf-and-iri)) is one value: a statement of it at any of its addresses, removed or inserted, applies at every address, so `DELETE DATA { <e> <.../Person#name2> "a" }` removes the value the record also states at `.../Worker#name2`, and replacing it at one address replaces it at all. An Update that also retypes the record states a removed statement at every address of the old type and an inserted one at every address of the new type, the type the record ends with being the one an import would give it among the type statements it keeps and inserts (the schema's types first, then the first address in code-unit order): an inserted type that does not win (a record with another type statement left) is not read at its addresses. The counts in the answer are of the statements the Update states: what it implies at the other addresses of a property is not a statement of its own and is not counted. An Update that deletes every statement of a record deletes the record, behind its tombstone. The parts apply in order, so a statement a later part states after an earlier part removed it is in the final state: an edge whose record is emptied and whose relation (`<from> <label> <to>`) is stated again is kept, without the properties that were removed.

**What it refuses.** Graph management (`CLEAR`, `DROP`, `CREATE`, `ADD`, `MOVE`, `COPY`) and `LOAD`, and any `GRAPH`, `USING`, `WITH` or
`using-graph-uri` naming a graph other than the space's own, are `400 sparql_graph_management_refused`. `SERVICE` is
`400 sparql_federation_refused`. A query sent here is `400 sparql_not_an_update`.

**A removal of what the record does not hold** is a no-op, as SPARQL says: a template `DELETE { ?s :p "x" } WHERE { ... }` states a removal for
every match, held or not, and the ones no record holds change nothing. It is not a no-op when the record changed since the Update read it
(its version differs from the one read) or when the record was read and is gone: that is a lost race ([Isolation](#isolation)). An insert of a type the record already has by its
sub-type (an entailed type) is a no-op too, unless the same Update removes a type statement of that record. A statement of an edge finds the
stored edge under any spelling of its label (its inverse name, either end of a symmetric label), and a refusal of it (`edge-ends-change`)
names every stored edge of that relationship in the reason's `records`.
Removing an edge's asserted triple (`<from> <label> <to>`) is refused (`edge-ends-change`): an edge is deleted by deleting its record
(`DELETE WHERE { <edge address> ?p ?o }`).

**The answer** (`200`): `inserted`, `converged` and `deleted`, each counted by kind (`entity`, `fact`, `chrono`, `edge`); `recordsChanged`;
`attempts`; `ids`, the ids of the records it inserted, by kind; `statements`, the statements of the Update by what became of them: `taken`
(part of a write; `removed` and `inserted` count only these), `noops` (a removal no record holds, an insert a record already holds, an insert of a type a record already has by its sub-type) and
`notTaken` (left out: the space's mode recorded and dropped them, or the server owns them). `reasons` names each recorded statement by its
subject and predicate and its value by kind and length, with the rule (`code`, `message`, `kept`, `count`, `statements`, and `records`, the ids of the stored edges it names, which is both rows of a relationship stored under two spellings); `notTaken`
(the list) names each group of statements left out on purpose the same way. An Update whose every statement was dropped changes no record,
and says so here. MCP gives the same object in `structuredContent` and in the second text block.

### Whole or nothing, and its exceptions

Every statement becomes a planned record write first. If any statement is refused, nothing is written: `422 sparql_update_refused` names each
refused statement by its subject and predicate (its value only by kind and length) with the rule (`reasons`), and each refused record by
kind, id and address with the planner's reason (`refusals`). Then every write lands in one transaction, or none does.

Three answers say that something landed and not all that follows it did. Each body carries the counts of what landed:

| Status | Code | What landed |
|---|---|---|
| 409 | `endpoint_removed` | The Update landed, then rows it wrote were taken back because an entity they name was removed by another write meanwhile (`takenBack`). Read the graph again. |
| 500 | `sparql_update_cascade_incomplete` | The Update landed, and an effect owed after it did not complete (`failedEffects`, each `{ effect, count }`: `removal`, a deleted record's cascade; `embed`, the embed jobs of written records; `edge-take-back` or `link-take-back`, the check for rows naming a removed entity). The records are stored. |
| 503 | `write_group_outcome_unknown` | The commit's reply was lost and could not be read back: the Update may have landed, or not. |

A removal's embed jobs are retired on a best-effort basis: a failure there is logged and is no failed effect.

**Retry after an unknown outcome.** Read the records back before you send the Update again. Sent again, a statement about a stored record
converges and changes nothing more, and a `DELETE` finds nothing left to remove; but a new subject is inserted again under another new id.
Look the new record up (by its label, say) before you send an `INSERT DATA` of a new subject a second time.

### Isolation

The writes are atomic: one transaction, all or none. The reads are not a snapshot. The evaluation reads each record with its version; a
record it meets at two versions, or a record the Update changes that another write changed before the commit, is a lost race, and the
**whole Update runs again**, evaluation included, at most 3 times. The evaluation of every run is cut at `sparql.timeoutMs` counted from the
start of the first run (`503 sparql_timeout`); the planning and the commit are not cut by it, so an Update that is run again can take longer
than `sparql.timeoutMs` in all. A run starts only while the time left of that budget covers the last run (evaluation, planning and commit), and
never while the server shuts down (`503 shutting_down`). After the last run the answer is `409 sparql_update_conflict`, naming the record
that kept changing (`record`: `{ kind, id }`) and what the last run lost to (`lostAt`: `evaluation`, `plan`, `stale` or `duplicate_key`).
A record the `WHERE` only read, and the Update does not change, is not checked at the commit (not even to see that it still exists): two
Updates that each read what the other writes can both land, and an Update can land on a read that was true a moment before.

### Deletes

An Update that deletes an entity that something still names (an edge, a link, another record's reference) is refused
`409 sparql_update_referenced`, its blockers in `backlinks`; nothing is cascaded. Delete or relink them in the same Update. An Update that
deletes counts as a destructive call, at most 5 a minute per token (`429 sparql_update_rate_limited`, `Retry-After`).

### Bounds

| Config key | Default | What it bounds |
|---|---|---|
| `sparql.maxRecordsChanged` | 1 000 | Records one Update may change (insert, converge or delete), from 1 to 5 000 (a write group's ceiling). More is `413 sparql_too_many_changes`, naming the cap (`cap`); nothing lands. |

The query's `sparql.timeoutMs` and `sparql.maxRecordsRead` bound the evaluation too. A change set holds at most 50 000 statements and
32 MiB of values (`413 sparql_too_many_changes`); a write group holds at most 5 000 records, 50 000 writes and 32 MiB
(`413 write_group_too_large`). One Update runs at a time per token, two per instance (`503 sparql_busy`, `Retry-After`).

### Update refusals

Every refusal is `{ "error", "code" }` plus the fields named; none repeats the Update's text. The query's codes for the text apply as
well: `sparql_malformed` (`line`, `column`), `sparql_query_too_large`, `sparql_unsupported_media_type`, `sparql_federation_refused`,
`sparql_pattern_refused`, `sparql_too_much_read`, `sparql_timeout`, `sparql_store_unavailable`, `sparql_busy`.

| Status | Code | When |
|---|---|---|
| 400 | `sparql_no_update` | No `update`, an empty one, or a body that is no Update; `using-graph-uri` or `using-named-graph-uri` that is no text, or a list of more than 8 addresses. |
| 400 | `sparql_not_an_update` | A query (SELECT, ASK, CONSTRUCT, DESCRIBE) sent to the update address: ask it at the query endpoint. |
| 400 | `sparql_graph_management_refused` | CLEAR, DROP, CREATE, ADD, MOVE, COPY or LOAD, or a graph other than the space's own named anywhere. |
| 409 | `sparql_update_referenced` | It deletes an entity something still names (`backlinks`). |
| 409 | `sparql_update_conflict` | Another write changed a record it reads on each of its 3 runs (`record`). Send it again. |
| 409 | `record_version_at_ceiling` | A record it changes is at the highest version sync accepts. |
| 409 | `write_group_record_planned_twice` | The writes plan one record twice (`record`): nothing was written. |
| 409 | `endpoint_removed` | Landed, then rows were taken back (above). |
| 413 | `sparql_too_many_changes` | More records than `sparql.maxRecordsChanged`, or a change set past its statement or byte cap. |
| 413 | `write_group_too_large` | The writes pass a write group's ceiling, or a delete found more link rows to remove than were counted before it began (another write added some): nothing was written. |
| 422 | `sparql_update_refused` | A statement or a record the write rules refuse (`reasons`, `refusals`). |
| 429 | `sparql_update_rate_limited` | A sixth destructive call within a minute. |
| 500 | `sparql_update_cascade_incomplete` | Landed, and an effect after it failed (above). |
| 503 | `write_group_outcome_unknown` | Landed or not, unknown (above). |
| 503 | `shutting_down` | The server is shutting down; nothing was written. |

### Update audit, events and metrics

Every Update is recorded as `brain.sparql_update` ([Audit Log API](13-audit-log-api.md)) on every door, also when the caller went away: the
text's length, the records `inserted`, `converged` and `deleted`, `recordsChanged`, the `attempts` and the `outcome` (`landed`, or the code it
was answered with), never the text. A refused Update is recorded with 0 changed. An Update that landed anything sends one `bulk.write`
webhook with `source: "sparql.update"` ([Webhooks](14-duplicates-and-webhooks.md)), and each record it deleted its own `<kind>.deleted`.
The counter `ythril_sparql_update_total{outcome}` counts Updates by the same outcome ([Setup API](11-setup-api.md)).
