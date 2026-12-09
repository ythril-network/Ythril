# Edge Labels Read From Both Ends

> Part of the [Ythril Integration Guide](../integration-guide.md). The rest of a space's schema is on [Space Schemas & Validation](06a-schema-api.md).

An edge label can say how it reads from its other end, so one relationship is stored once and found from both sides:

- **`inverseOf`** names the label read backwards: `owns` with `inverseOf: "ownedBy"` makes `Fluffy ownedBy Mia` the same
  relationship as `Mia owns Fluffy`. The inverse name is not a key of `typeSchemas.edge`; the edge label allowlist admits it.
- **`symmetric: true`** makes a label read the same both ways (`marriedTo`); its `endpoints.from` must equal `.to`.
- **`transitive: true`** says a chain of the label holds end to end (`partOf`); not with `functional`.
- **`inverseFunctional: true`** allows one edge per object (`owns`: a pet has one owner), refused or reported like
  `functional` and race-safe the same way ([Write Semantics](04f-write-semantics.md)); not with `transitive`, and not
  with `symmetric` (a symmetric label's inverse-functional is its functional: declare `functional`).

With RDF on, the fixed labels `sameAs` (symmetric and transitive) and `differentFrom` (symmetric) are read the same way, and an edge
under either is checked against the other and against disjoint types ([Identity](06i-type-relations.md#identity-sameas-and-differentfrom)).

A declaration that contradicts itself or another label (an inverse name that is a label, claimed by two labels, or a
reserved name; `inverseOf` with `symmetric`; `transitive` with `functional` or `inverseFunctional`; `inverseFunctional`
with `symmetric`) is refused when the schema is saved, and dropped and named when it arrives from a peer: the contradicting field
goes (`edge:knows.inverseOf`), and a passed network round can drop a whole label (`edge:known`) when the base the proposer read already
held the declaration that names it. The round still passes and the layer names what it left out. A
`functional` or `inverseFunctional` declared on a type named like an inverse name is refused naming the stored label:
under `keeps` with `inverseOf: "keptBy"`, a functional `keptBy` is an inverse-functional `keeps`, so declare
`inverseFunctional: true` on `keeps` and remove the type `keptBy`.

What the declarations change, on REST and MCP alike:

- **Writes.** An edge written under an inverse name, on any door, is stored as the declared edge (`Mia owns Fluffy`, under
  that edge's id, ends and end kinds swapped), and a symmetric label written backwards lands on the edge already stored.
  The answer says what you sent: `normalisedFrom: { label, from, to }` on an edge write (`save_edge`, `POST /edges`) and on
  a relabel onto an inverse name (`update_edge`, `PATCH /edges/:id`); `normalised: [{ edge, normalisedFrom }]` on a record
  write whose inline `edges` were normalised (entities, facts and chrono entries, create and update), by the edge's index
  in `edges`; and the `normalised` rows of a bulk write. Nothing is refused for the inverse name, in any mode: `endpoints`
  and `functional` judge the declared edge, so a functional `keeps` with `inverseOf: "keptBy"` counts `Rex keptBy Mia`
  against Mia ([Write Semantics](04f-write-semantics.md)).
- **Reads.** A traversal or a recall expansion asking `ownedBy` finds the stored `owns` edge from Fluffy, answered under
  the asked name with `storedAs` naming the row as stored; a symmetric label is read from either end
  ([Graph API](04b-graph-api.md)). `graph_traverse` asking only transitive labels and no `maxDepth` walks to depth 10
  instead of 3, still bounded by `limit`, and answers `transitiveDepth: true`. With RDF on, a SPARQL query reads both
  spellings and both ends too, and follows no transitive chain ([SPARQL API](04j-sparql-api.md#what-the-schema-adds-to-a-query)).
- **Rows stored before the declaration.** A row stored under the inverse name stays as stored, is found under both names,
  and is judged as the declared edge: the dry run ([Validate Schema](06a-schema-api.md#validate-schema-dry-run)) and what arrivals record
  read its ends from the other side and count `functional` at the declared subject. An edit that does not change its
  label is not refused for a break it already had.
