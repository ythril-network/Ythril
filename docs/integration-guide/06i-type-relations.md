# Type Relations

> Part of the [Ythril Integration Guide](../integration-guide.md). The rest of a space's schema is on [Space Schemas & Validation](06a-schema-api.md).

With RDF on (`meta.rdf.enabled`, [RDF names](06f-exports.md#rdf-names-metardf-and-iri)), an entity, fact or chrono type of a
[space schema](06a-schema-api.md) can place itself in a hierarchy with three fields of its type definition:

```typescript
interface TypeSchema {
  // ...the fields of Space Schemas & Validation, and:
  subTypeOf?: string[];     // ENTITY, FACT, CHRONO only, RDF on — the type keys this type is a subtype of (`rdfs:subClassOf`).
  equivalentTo?: string[];  // ENTITY, FACT, CHRONO only, RDF on — the type keys it is equivalent to (`owl:equivalentClass`), read both ways.
  disjointWith?: string[];  // ENTITY, FACT, CHRONO only, RDF on — the type keys no record may be at once with it (`owl:disjointWith`).
}
```

Each is a non-empty list of the space's own type keys of the same kind, each once, at most 32 (`TYPE_RELATION_TARGETS_MAX` in
`@ythril-network/schema`); an empty list or a repeated key is refused. A library type is named by the key the space files
it under ([Schema groups](06b-schema-library-api.md#schema-groups)). A type may have several parents.

```json
{ "typeSchemas": { "entity": { "Animal": {}, "Cat": { "subTypeOf": ["Animal"], "disjointWith": ["Dog"] }, "Dog": { "subTypeOf": ["Animal"] } } } }
```

## What a save refuses

Every schema save door (`PATCH /api/spaces/:id`, MCP `schema_update`, `PUT /api/spaces/:id/schema`, the single-type PUT, space creation,
the dry run, a library group apply) refuses `422`, naming both types, a relation that contradicts:

- a cycle of `subTypeOf`, one that runs through an `equivalentTo` too (each type on it is named; types that are each other's subtypes are one
  type, so declare `equivalentTo`);
- the type itself, a target the space lacks, or a target of another kind (removing a type that another type's relation names is refused the
  same way, by the type DELETE as by `schema_update` with `typeSchemasMode: "replace"`);
- `disjointWith` an equivalent, an ancestor or a descendant, or a type that shares a subtype with it;
- a property a subtype declares with another `type` or `carries` than an ancestor or equivalent, or with `enum` values the ancestor's
  lacks; any two parents that disagree on a property are refused the same way (every pair is compared), and so are enums that share
  no value across all of them. A `pattern` is never a conflict: a value must match the pattern of the type and of each ancestor.

It also refuses types that inherit more from each other than [one space may hold](#how-much-types-may-inherit).

The refusal is one body on every door, so a client words it in the reader's language from ids and codes and never from the sentence:

```json
{ "error": "entity \"Animal\" is on a subTypeOf cycle with \"Cat\": ... entity \"Cat\" is on a subTypeOf cycle with \"Animal\": ...", "code": "type_relation_refused",
  "causes": { "relations": [{ "kind": "entity", "type": "Animal", "field": "subTypeOf", "reason": "cycle", "other": "Cat" },
                            { "kind": "entity", "type": "Cat", "field": "subTypeOf", "reason": "cycle", "other": "Animal" }], "total": 2 } }
```

One mistake can contradict at every type below it, so a long refusal is cut and counted: `causes.labels` and `causes.relations` hold at most 1,000
rows together, labels first, and `causes.total` is always there and says how many there are in all. `error` says the first ten sentences and then
`…(+N more)`, and a sentence that lists names or values lists ten and counts the rest.

`causes.relations` names each contradiction the write leaves by a row of its own: the `kind` and `type` that declare it, the `field` (`subTypeOf`,
`equivalentTo`, `disjointWith`, or `propertySchemas.<property>` for a property the hierarchy gives two meanings), the `reason`, and `other`,
the type it names when it names one (a cycle names one type of the ring, each type on it its own row). The reasons are `edge-scoped`,
`rdf-off`, `self`, `missing`, `other-kind`, `cycle`, `disjoint-with-equivalent`, `disjoint-with-related`, `shared-subtype`,
`redefined-type`, `redefined-pattern`, `redefined-carries`, `enum-widens`, `enum-empty`, `parents-disagree` and `hierarchy-too-large` (one row for
each type that names a parent or an equivalent, without `other`). A contradiction the stored schema already held is not the write's, and is not named.

Edge-label declarations that contradict ([Edge label readings](06h-edge-label-readings.md)) are refused on the same doors with the code
`label_declaration_refused` and `causes.labels`: one row per declaration, `{ "label", "field", "reason", "other" }`, the `field` one of
`inverseOf`, `symmetric`, `transitive`, `functional`, `inverseFunctional`, `subLabelOf` and `equivalentLabel` (`functional` or
`inverseFunctional` on a functional label whose partner in a label hierarchy declares the link), `other` the name it names when it names one. A label that contradicts itself
(an inverse name beside `symmetric`) is refused the same way as labels that contradict each other, and a malformed shape (a wrong type for a
field, or more rules for one record than may apply once the rules the space already holds are counted) stays a `400` with the parse issues, which answers first when a body is both. A schema-library entry that contradicts itself is refused `422` with the same code on its `POST`,
`PUT` and `PATCH`, its causes naming the entry's `typeName` as the label. The schema-from-RDF import answers the same causes in its reason row
(`reasons[0].causes`) when its file's schema is refused for a label declaration or a type relation. The reasons are
`self`, `names-a-label`, `reserved`, `claimed-twice`, `inverse-and-symmetric`, `transitive-and-functional`, `unequal-endpoints`,
`transitive-and-inverse-functional`, `inverse-functional-and-symmetric`, `functional-on-inverse-name`, and for a label hierarchy
([Sub-labels and equivalent labels](06h-edge-label-readings.md#sub-labels-and-equivalent-labels)) `sub-label-self`, `sub-label-missing`,
`sub-label-cycle`, `functional-hierarchy`, `fixed-in-hierarchy`, `equivalent-reads-differently`, `endpoints-outside-parent` and `hierarchy-too-large`. A reason
this list does not name refuses its field the same way; the Ythril client shows it at the field in its own generic words, never the server's text. A save that is refused for labels
and relations together answers `label_declaration_refused` with `causes.relations` beside `causes.labels`; `type_relation_refused` is
relations alone:

```json
{ "error": "edge \"owns\" declares inverseOf \"ownedBy\", which is already an edge label of this schema: ...", "code": "label_declaration_refused",
  "causes": { "labels": [{ "label": "owns", "field": "inverseOf", "reason": "names-a-label", "other": "ownedBy" }], "total": 1 } }
```

A refusal that also holds a rule of an inheriting type, or an own definition of `sameAs` or `differentFrom` while RDF is on, has no `code`:
its `error` says all of it.

A relation list is a set: it is stored in code-unit order whatever order it was sent in, so a schema exported as RDF and imported reads back
as the one stored. A network layer's RDF switch applies at once, in both directions, in the recompute that applies it (a layer a pull takes, a passed round, a reorder of the networks' precedence, a space leaving a network): off keeps the
relations and edges as plain data, and on beside a member's own `sameAs` keeps that definition as the space's own. The member's log says
the switch once, with the dry run on a switch-on.

The three fields are refused on an edge type (an edge label's hierarchy is not declared this way) and while RDF is off. A rule of a type
with a parent or an equivalent may read a property it inherits, and the rules that apply to it count its ancestors' and equivalents'
rules against the limit of rules that apply to one record ([Rules](06a-schema-api.md#rules)).

## How much types may inherit

What the types of one kind inherit from each other may count at most 5,000,000, for each kind and for the edge labels
([sub-labels](06h-edge-label-readings.md#sub-labels-and-equivalent-labels)) by themselves. Each of these counts 1:

1. for each type, each type it inherits from: every ancestor and every equivalent;
2. for each type, each definition those declare: a property, each allowed value of its `enum`, a rule;
3. for each type, each relation those declare;
4. for each type where two or more lines of ancestors meet, each pair of declarations of one property and each value of the shorter `enum` of the two,
   unless all declarations say the same or one of the lines holds them all;
5. for each type with more than one parent, each parent and everything above it, equivalent types as one;
6. for each `endpoints` type of a sub-label that its parent label does not list, the types above it;
7. for each `disjointWith` entry, the one of the two types that has fewer types below it, together with those.

The order of the keys does not matter, so every member of a network counts the same. Where a schema contradicts itself, what a type inherits also counts when
the contradiction takes its relations away, and the types it was equivalent to count again without it. Types on a `subTypeOf` cycle inherit nothing, so they
count only by their equivalents and by `disjointWith`. Class trees of the size of published ontologies stay far below the limit: one of 38,000 classes in 17
levels counts less than a fifth of it. A single line in which each type is the parent of the next reaches it at about 2,240 types.

A save after which a space goes past the limit is refused with the reason `hierarchy-too-large`, also the save of a library entry that the space links
([Schema library](06b-schema-library-api.md)), and a save of own definitions that pass it only together with a network's layer. To come under the limit, put
fewer properties on types that many others lie below, shorten long lines of subtypes, or split the types over two spaces. A schema that arrives from a peer
is not refused ([From a peer](#from-a-peer)).

## What a record of a subtype is held to

A record is judged by its type's **effective** definition: its own, and every ancestor's and equivalent's, as a conjunction.

| Field | In the effective definition |
|---|---|
| `propertySchemas` | every property of every one of them; `required` if any requires it, `enum` the values all allow, the tighter `minimum` and `maximum`, every `pattern` (a value must match each); `type`, `default`, `mergeFn`, `iri`, `carries` from the nearest that declares them; never a property's `description` or `renamedFrom`. Its RDF addresses: [every type that names it](06f-exports.md#rdf-names-metardf-and-iri) |
| `rules` | its own, and each ancestor's or equivalent's under `<Type>.<rule>` (a row's `field` is `rules.Animal.has-legs`) |
| `namingPattern` | its own, else the nearest ancestor's |
| `retention`, `whenDuePasses`, `suppressEmbeddings`, `description`, `iri`, `renamedFrom` | its own only: how a type is kept and shown, not what its records must be |

So a `Cat` missing `Animal`'s required `legs` is refused in `strict` and reported in `warn`, its `required` row carrying
`"inheritedFrom": "Animal"`, and the refusal's sentence says it too (`... properties.legs. Required by Animal: legs.`), for a caller who
reads only the text; a `Cat` gets `Animal`'s defaults; a type that declares no property of its own is a closed list when an
ancestor declares one ([Property keys a type does not declare](06a-schema-api.md#property-keys-a-type-does-not-declare)). An ancestor is
never changed by its subtypes. An edge label's `endpoints` naming a type admit its subtypes and equivalents; a member naming another kind
(`edge:<label>`) is compared as written. Every write door holds this ([Write semantics](04f-write-semantics.md#a-record-of-a-subtype-is-held-to-its-ancestors));
nothing stored is rewritten, and the [dry run](06a-schema-api.md#validate-schema-dry-run) lists the stored records a declaration breaks.
A relation the space ignores (RDF off, a missing target) gives nothing.

## Asking for a type

`filter`'s `type` (MCP and `POST /api/filter`, [Structured query](04d-brain-ops-api.md#structured-query-read-only)) answers the type,
its equivalents and every subtype of either: `type: "Animal"` answers every `Animal`, `Cat` and `Dog`, as one indexed query. Through a
personal view each member reads the type by its own schema. `exactType: true` answers the type alone, and so does a raw
`filter: { "type": "Animal" }`. `recall` has no `type` argument: its `filter: { "type": "Animal" }` is exact, and `exactType` does
not apply to it. A SPARQL `?x a :Animal` matches the sub-types and equivalents the same way, and `<x> a ?c` answers the ancestors too
([SPARQL API](04j-sparql-api.md#what-the-schema-adds-to-a-query)); the RDF export writes each record's own type only.

[Get Space Meta](06-spaces-api.md#get-space-meta) and `space_meta` answer each type's place as `typeHierarchy`, keyed per kind, for a
space that declares a relation, or that ignores a field of an edge label (absent otherwise; per member on a view). It lists each type's **direct** parents,
**direct** children, equivalents and `disjointWith` (declared on either side) only, not the whole closure: walk `parents` or `children` to reach every ancestor
or descendant, and the disjointness each of them declares.

```json
{ "typeHierarchy": { "entity": { "Animal": { "parents": [], "children": ["Cat", "Dog"], "equivalents": [], "disjointWith": ["Plant"] },
                                 "Cat": { "parents": ["Animal"], "children": [], "equivalents": [], "disjointWith": [] } },
                     "ignored": ["edge:feeds.subLabelOf", "entity:Bird.subTypeOf"], "ignoredTotal": 2 } }
```

Each list is sorted; a type with no relation is not listed. What the space ignores is named as `<kind>:<name>.<field>`: relations of its types and fields of
its edge labels (kind `edge`) that contradict something, name what the schema lacks, or belong to a kind in `tooLarge`, those last.
`ignored` holds the first 1,000 of them and `ignoredTotal` says how many there are; both are absent when there is none. `tooLarge` lists the kinds that inherit
[more than the limit](#how-much-types-may-inherit), `edge` standing for the edge labels: of those the space reads no hierarchy, and each type or label stands
for itself alone. `typeHierarchy` is derived, so a meta sent back with it is not refused: it is stripped on the way in.

The same answers carry `schemaSummary`, a short text of the declarations for an agent: each type with its direct parents
(`Cat (subTypeOf Animal)`), each edge label with its inverse name and flags (`owns (inverse: ownedBy, functional)`), `sameAs` and
`differentFrom` marked `fixed` while RDF is on, and the marked properties. It is built from the effective schema, absent for a space that
declares nothing, and stripped on the way in. `actualSchema` answers the same per label as `labelReadings`, and `inheritedFrom` on each
property a type inherits names the type it comes from.

## Identity: sameAs and differentFrom

With RDF on, a space has the edge labels `sameAs` (two records describe one thing) and `differentFrom` (they do not), and an edge under
either is checked against the identity edges and the types already stored, on every door that writes an edge (`save_edge`, `update_edge`,
`save_bulk`, an inline edge, the batch import):

- `sameAs A B` is refused when a `differentFrom` edge joins a record that is the same as A to one that is the same as B
  (`identity_contradiction`: `label`, `other` the `differentFrom` edge's id, `via` the length of the chain), or when one of them and
  one of the other's are of types a `disjointWith` keeps apart, through subtypes and equivalents (`identity_disjoint_types`:
  `fromType`, `toType`, `disjointOf` the type that declares it). An untyped record is of no type and keeps nothing apart.
- `differentFrom A B` is refused when a chain of `sameAs` edges joins A and B (`identity_contradiction`, `other` the chain's first edge).

The check follows `sameAs` edges from both ends at once, at most 3 steps from each, so a chain of up to 6 edges between the two ends is
found, and reads at most 200 `sameAs` edges per identity edge written for the steps together (a load whose first read overflows reads each
edge's own steps at 200 apiece, up to 3 more times that) and at most 200 `differentFrom` edges for the evidence at the classes' members: at
most 5 times the bound in all, each read fetching one extra row to learn that it overflowed. Past either bound the write is stored with the warning
`identity_not_checked` (`label`, `bound` `depth` or `documents`, `limit`), which never refuses, in any mode, but only when what was read
before the bound holds nothing against the edge (a contradiction or disjoint types already seen refuse it as above): a `differentFrom` is only
not checked when neither record's chain ends within the bound (one that ends without meeting the other is certainly not joined to it),
a `sameAs` when either does not. A bulk's own earlier items count: `sameAs A B` then `differentFrom A B` in one call is refused at the
second. In `warn` a contradiction is stored and reported; in `off` nothing is said; with RDF off the labels are plain labels.

**Two cases the write cannot see.** The concurrent case is not closed: two writers racing `sameAs A B` and `differentFrom A B` each find
the other not stored yet, because the two edges carry no guard in common, and both can be stored. And a record re-typed after it was joined
by `sameAs` (`update_entity` of a Person held `sameAs` another Person, to a type the first is disjoint with) is stored, since an entity
write judges the entity, not the identity edges around it. The dry run (`validate-schema`) reports either result on the edges of one page,
`identity_contradiction` for the first and `identity_disjoint_types` for the second; delete or relabel one of the edges.

The dry run (`POST /api/spaces/:id/validate-schema`, `schema_validate`) reports both edges of a contradiction it finds within one page of
stored edges. An identity edge that arrives from a peer is recorded, never refused. `graph_merge` reports, in `endpointRuleWarnings`
with field `identity`, a contradiction the merge makes: merging two records says they are one, so a `differentFrom` it moves onto a record
already the same as the other end is named. Nothing is merged or inferred from a `sameAs`: the records stay two records.

## From a peer

A peer's layer is never refused whole for a relation. A contradiction the layer holds alone is dropped and named in the log; a target
the layer lacks, or RDF off, is kept, ignored and named until the target arrives (from another layer or the space's own definitions),
and then applies with no resend.

A layer whose types inherit [more than the limit](#how-much-types-may-inherit), or that goes past it together with the space's other layers, is kept as
it was sent. The space reads no hierarchy of that kind until a version under the limit arrives: a record is judged by its own type's definition, a
`type` filter answers that type alone, and `disjointWith` holds between the two types themselves. `typeHierarchy.tooLarge` names the kind, and the log
says it once for each change of the schema. Such a space can still be changed. The save that brings it under the limit is not refused for a contradiction that
only the hierarchy shows, since nobody could see it before: the relation is left out as one that arrives from a peer is, `typeHierarchy.ignored` in the space's
meta names it, and from the next save on a new contradiction is refused as ever. What the save adds and shows whatever the size is, such as a cycle or a
sub-label with no endpoints under a parent that declares them, is refused in that save too.

## Switching RDF off

Switching RDF off is accepted on every door while relations are declared or `sameAs`/`differentFrom` edges are stored
([RDF names](06f-exports.md#rdf-names-metardf-and-iri)). Nothing is deleted or rewritten: the declarations stay in the schema as written
and the edges stay as they are, read as plain data while RDF is off (no subtype, no inherited requirement, no identity check; in a space
with an edge allowlist a new `sameAs` breaks it as any undeclared label does). A new or changed relation is still refused
`type_relation_refused` while off, whether RDF was already off or the write switches it off; one the write keeps unchanged is not, and the
same names in another order are unchanged. A list that only loses entries is kept too, and so is a list that follows a rename made in the same
save (the removal or rename of a type reaches the lists that name it, and no control can undo that): neither adds a declaration.

The answer's `warnings` (200 and 202 alike, REST and MCP) carries one row:

- `rdf_switched_off`: `declarations` (`kind:Type.field`), `storedEdges` per label (only to a caller who may read records; that caller is sent the
  row whatever the store holds, and a caller who may not is told the effect in general words, never whether such edges exist), `counted`
  (`false` when the store did not answer: the switch still applies), `edgeAllowlist` where the space has one, and `message`. It is answered
  only when the space stops running RDF: a network layer's switch outranks the space's own, so a write that sends `enabled: false` to a space
  whose layer keeps RDF on answers no `rdf_switched_off`, and RDF stays on.
- `rdf_switched_on`, when the space declares a relation or stores such an edge: the same fields and `dryRun`, which names the stored-data
  check, `POST /api/spaces/:id/validate-schema` or MCP `schema_validate` with `against: "current"`. Records and edges written while RDF
  was off were not checked against its rules; the dry run lists any that break them. Switching on creates nothing: the stored edges are
  read in place.

The stamp check (`against: "stamp"`) judges a record by the switch its version was written under: a version written with RDF on holds
the fixed definitions in its text.
