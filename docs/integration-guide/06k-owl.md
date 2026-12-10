# OWL Round Trip

> Part of the [Ythril Integration Guide](../integration-guide.md). The routes it uses are on [Exports](06f-exports.md); the
> declarations are on [Edge Labels Read From Both Ends](06h-edge-label-readings.md) and [Type Relations](06i-type-relations.md).

A space with RDF on writes its schema as an OWL ontology with SHACL shapes and its records as RDF, and reads both back. A space
exported this way and imported into an empty space comes back with the same type schemas, the same records under new ids, and the
same answers to a traversal. No route, tool or right is added for it: the round trip is the existing export and import doors.

## The terms

Each declaration of a type schema is written as OWL's own term, and the import reads that term back into the same declaration:

| Declaration | OWL or RDFS term | Read back |
|---|---|---|
| `functional` | `owl:FunctionalProperty` | as written |
| `inverseFunctional` | `owl:InverseFunctionalProperty` | as written |
| `inverseOf` | `owl:inverseOf`, the stored label its subject | one label holding the other as its inverse name ([the direction rule](06f-exports.md#rdf-schema-import)) |
| `symmetric` | `owl:SymmetricProperty` | as written |
| `transitive` | `owl:TransitiveProperty` | as written |
| `subLabelOf` | `rdfs:subPropertyOf`, to each parent label's property | as written, between edge labels the file or the space declares; any other target is named `no-field` |
| `equivalentLabel` | `owl:equivalentProperty`, to each equivalent label's property | as written, between edge labels the file or the space declares; any other target is named `no-field` |
| `subTypeOf` | `rdfs:subClassOf` | as written |
| `equivalentTo` | `owl:equivalentClass` | as written |
| `disjointWith` | `owl:disjointWith` | as written; an `owl:AllDisjointClasses` node is read as every pair of its classes |
| a `sameAs` edge | `<from> owl:sameAs <to>` between the two records | the edge, when the object is a record's address |
| a `differentFrom` edge | `<from> owl:differentFrom <to>` | the edge |

The fixed labels `sameAs` and `differentFrom` are OWL's built-in properties, so the schema export writes no term for them, and a
file that declares one is not read as a type. A term no type schema holds is named in the import's `notTaken` list, never guessed.

## By hand

```bash
# 1. The schema as OWL and SHACL, and the records as TriG (the whole export: no limit, no after).
curl -H "Authorization: Bearer $TOKEN" "https://ythril.example/api/spaces/research/schema-rdf?format=turtle" > schema.ttl
curl -H "Authorization: Bearer $TOKEN" "https://ythril.example/api/brain/spaces/research/export/rdf?format=trig" > records.trig

# 2. One document into an empty space with RDF on: the records, then the declarations (Turtle is TriG's default graph).
cat records.trig schema.ttl > space.trig
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/trig" --data-binary @space.trig \
  "https://ythril.example/api/brain/spaces/research-copy/import/rdf?format=trig&schema=generate&from=declared&from=shacl&sourceBase=https%3A%2F%2Fw3id.org%2Fexample%2Fresearch%2F"
```

`sourceBase` is the source space's base (`meta.rdf.base`): with it the source's addresses are read as the records and terms they
name, so an `owl:sameAs` between two of them is the edge and not a source address. `from` is repeated, not comma-separated. A long
import answers `202` with an `importId`: read `GET /api/brain/spaces/research-copy/import/rdf/<importId>` until its `status` is no
longer `running`. The target needs `knowledge: write` and `schema: write` (`schema: admin` when the shapes give a type rules).

## What comes back, and what does not

- **The type schemas**: every declaration in the table above, and the properties the shapes carry, a sub-type's narrowing included.
  A label written under its inverse name is stored turned round, as on every write, so the copy stores it as the source does.
- **The records**: every entity, fact, chrono entry, edge and link row, equal in what a round trip promises (names, texts, types,
  properties, tags, descriptions, chrono fields, an edge's details and its ends). Each has a new id, and its created and modified
  times, author and schema stamp are the target's own.
- **The answers**: a traversal from a record, and a SPARQL query, answer in the copy as in the source.
- **Not carried**: files (their bytes are not in RDF), the space's own settings (purpose, validation mode, rules of the space),
  and a value the export left out and named.

## The script

From a checkout, `scripts/owl-round-trip.mjs` runs the steps above against a running instance and compares the two spaces:

```bash
node scripts/owl-round-trip.mjs --instance https://ythril.example --token-file ~/.ythril-token --source research --target research-copy
```

It compares the type schemas (lists of names as sets), every record by its name or text (an edge by the names of its ends, never by
id), and the traversal answers from every entity: both ways two hops, and one hop under every label the source stores or declares,
its inverse names included. Its exit code says the outcome: `0` equal; `1` the round trip differs, each difference printed; `2` the
command line is wrong, its usage printed; `3` the run could not finish (a refusal, a timeout, a source with no record, a target
that is not empty), why printed. It reads the token from a file, sends it only to an `https` or loopback address, follows no
redirect, bounds every request, the wait for the import and the traversal comparison (`--timeout-ms`, default two minutes: one bound for the import's busy-door wait and end wait together and one for the traversal comparison, so those two can take up to twice that, plus the two traversal requests, one per space, that may be in flight when the second bound ends; the reads of the schema, the export and the record snapshots are bounded one request at a time by the fetch bound, not by `--timeout-ms`),
and prints no token. A traversal walk covers at most the first 200 entities by name and 50 labels, and a space with more says so in a note;
a read of a collection that ends short of its total ends the run with `3`.
