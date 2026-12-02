# Text in Several Languages and Quantities

> Part of the [Ythril Integration Guide](../integration-guide.md).

A property of a type schema ([Space Schemas & Validation](06a-schema-api.md)) can be marked with `carries`. Absent, the property is a
plain value and the schema (and its fingerprint) reads as before.

## The two marks

- **`{ "kind": "languages" }`**: text in several languages. Each language is a companion key `<property>@<language tag>` beside the
  property (`label@de`, `label@en-GB`, `label@ar--rtl`), the tag a BCP 47 language tag. Only on a `string` or untyped property.
- **`{ "kind": "quantity", "unit": "kg" }`**: a number in a usual [UCUM](https://ucum.org/) unit (case-sensitive code: `kg`, `km/h`,
  `Cel`). A value written without a unit is in the usual unit; one written in another unit names it in the companion key
  `<property>@unit`. Only on a `number` property; `minimum`, `maximum` and `default` are in the usual unit.

```json
{ "propertySchemas": {
    "label":  { "type": "string", "carries": { "kind": "languages" } },
    "weight": { "type": "number", "minimum": 0, "carries": { "kind": "quantity", "unit": "kg" } } } }
```

The mark is accepted wherever a schema is written or checked: `PATCH /api/spaces/:id`, `PUT /api/spaces/:id/schema`, the single-type
upsert, MCP `schema_update` and `update_space`, schema-library entries, network layers, and the dry runs (`POST
/api/spaces/:id/validate-schema`, MCP `schema_validate`).

## What a save refuses

A save is refused (`400`) for:

| Sent | Refusal |
| --- | --- |
| `languages` on a `number`, `boolean` or `date` property | `a property that carries languages must be of type string` |
| `quantity` on a property that is not `type: "number"` | `a quantity must be of type number` |
| a unit that is no UCUM code | the converter's sentence, with a suggestion: `"kilo" is not a UCUM unit. Did you mean kg?` |
| a property declared under a companion's name (`label@de` beside a marked `label`) | `property "label@de" cannot be declared beside "label", which carries languages: its name would be read as a language of label.` (for a quantity: `which is a quantity: its name would be read as a companion of weight.`) |
| a usual unit changed to one of another kind (`kg` to `m`) | `code: "usual_unit_not_comparable"`: `the usual unit of Product.weight cannot become m: ...` with the converter's sentence |
| a mark removed or changed, also by removing its property or its type | `code: "carries_fixed_until_conversion"`: `the mark on Product.label cannot be removed or changed yet: ...` |

### Changing a usual unit

A usual unit may change to one of the same kind (`kg` to `g`). The values stored without a unit keep what they say: the save adds the
conversion step `stampUnit` itself, which writes the old unit onto each of them (`300` becomes `300` with `weight@unit: "kg"`, which is
300000 g), and starts the conversion run ([converting records](06e-converting-records.md)). The answer names each step and counts the
records it keeps on this instance, `convert.unitStamps: [{ kind, type, property, from, to, records, counted }]` (`counted` is `unknown`, with no
`records`, when the count could not be taken within its bound or the store did not answer; `schema_update` then says `Could not count`
the records, never "at least 0"); a type split into several types is one entry for its source type, counted once, with no
`outOfBounds` (a split's conditions are not a filter the count can apply). `schema_update` says `412 Product records keep what they say: their weight is written as kg before
the usual unit becomes g.` The rewrite pays the price of `space_schema_convert` (the knowledge `admin` rung and the space's admin right,
one heavy call), on `PATCH`, `schema_update`, `PUT .../schema`, the per-type `PUT` and `POST /api/schema-library/groups/:group/apply`; a caller
without it is refused `403` naming the types, and one the allowance refuses (`429`) is told the types too: neither is told how many records
(a count costs the store a read on every refused retry). While the run a first unit change started is still running, a second change of a usual unit of
a kind is refused `409` `schema_convert_running` on every one of those doors, and made again when the run has ended: a run holds one unit change
per kind, so a record written between the two is never read in the unit of the second. A change that arrives without a save of yours (a network's layer,
a round, leaving a network, a hand edit of the config file) starts the same run, never refused; a run that could not be started (the store was not
answering) is started again at the next tick or boot. A record written to before the run reaches it gets its unit in that write, read from the
schema its stamp names; a value the write sets itself is in the new unit. On a network every member converts its own copies; a member on
an earlier release keeps the step on the round and runs nothing, and the writer is warned of it (`skew`, `convertRecords.steps.stampUnit`).

A bound in the new unit that stored values already break is reported, not refused: each stamp counts them as
`outOfBounds: { records, counted }` (`300` kg against `maximum: 1000` in g), and `warnings` carries a `unit_stamp_leaves_bounds` row naming
the type, the property and the count. Such a value is a violation the record already had, so it never refuses an unrelated edit of the record,
and the run still writes its unit. Until the run reaches a record, every reader takes its unit-less values in the unit they were written in:
a bound, a rule, a merge (`2` kg and `2000` g agree, and a value the absorbed side brings keeps its unit), and the RDF form below. When the run
refuses a record's other steps (a rename whose value breaks the new schema), it writes the unit alone and lists the rest as unconverted.

The refusals and the stamps are asked of the schema the space runs (a type that is a `$ref` to a library entry carries the entry's marks, and a network's layer outranks the space's own definitions), so a unit changed through a `$ref` or a layer converts from the unit the space ran (an own unit under a layer that fixes it changes nothing and stamps nothing), and a marked property or its type cannot be removed (`DELETE /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName` included) and marked again in another unit; a conversion step of the same save that renames or splits the type, or renames the property, moves its values and is not a removal. Marking a property for the first time is accepted. A refused write answers `400` on the space routes and in MCP's text (`Error (400): ...`), and on `POST /api/schema_update` the door answers `422`, as it answers every refusal a tool returns as a result, with the `code` in `data`. An edit of a
schema-library entry (`PUT` or `PATCH /api/schema-library/:name`) is refused the same way, since every space that references the entry
holds values under its marks, and so is a changed usual unit there (`the usual unit of Product.weight cannot change in a library entry: ...`:
copy the type into the space and change it there); `POST /api/schema-library/export-space` leaves such a type out and names it under `skipped`.

## In the RDF schema export

The OWL and SHACL schema export states the mark on the property term and on its shape: `ythril:carries` with `languages` or `quantity`,
and for a quantity `ythril:usualUnit` with its UCUM code. A schema import reads both back, so a space exported and imported elsewhere
keeps its marks. A quantity without its unit, or in a unit that is no UCUM code, is not read: the import names those statements as not
taken (`unreadable-value`) and the property comes back unmarked.

## In RDF records: export, SPARQL and import

The [records export](06f-exports.md) and SPARQL write a marked property on its own predicate, never a companion key as a predicate of its own:

- **Text in several languages**: the plain value, and one language-tagged literal per language: `"Chair"`, `"Stuhl"@de`, `"kursi"@ar--rtl`. The tag keeps its canonical case; SPARQL compares tags without regard to case (`"Chair"@en-gb` finds `"Chair"@en-GB`), and `lang()` gives the language without its direction. A space with such a property exports Turtle, TriG and N-Quads under `VERSION "1.2-basic"` (`; version=1.2-basic` on the Content-Type) with `edgeDetails=reification`, since a direction is RDF 1.2 syntax, and under `VERSION "1.2"` in the default form, which already covers it; JSON-LD writes `@language` and `@direction`. A JSON-LD 1.1 processor that converts to RDF without its direction option set may drop the direction.
- **A quantity**: its value in the usual unit as a plain decimal, and, when a unit is stored, the stored value with its unit as a `cdt:ucum` literal (`"600 g"^^<https://w3id.org/cdt/ucum>`, prefix `cdt:`). Compare the decimal: `FILTER(?w >= 0.5)` finds 600 g against a usual unit of kg. A value whose unit does not convert is written as its `cdt:ucum` literal alone and named as left out (`unit-not-convertible`). A value stored without a unit is written in the unit it was written in: after `kg` became `g`, a record's `2` written under kg is `2000` and `"2 kg"^^cdt:ucum` until the conversion run writes its unit, in the export, SPARQL and the triple index alike.
- A record that breaks the naming rule keeps what the rule keeps; the rest is left out and named: `language-repeated`, `companion-refused`.

The schema export's shape of such a property accepts this form: text in several languages is `sh:or` of `xsd:string`, `rdf:langString` and `rdf:dirLangString` with `sh:uniqueLang true` and at most one plain value (`sh:qualifiedValueShape`); a quantity is a number or a `cdt:ucum` value, at most two values. The property's `enum` and `pattern` sit on the plain string member (text in several languages) or on the number members (a quantity), never on a tagged or `cdt:ucum` value. Its OWL range is `rdfs:Literal` and it is not `owl:FunctionalProperty`.

The [RDF import](06f-exports.md#rdf-import) reads both forms back into companion keys, so an export imported into an empty space (with `schema: generate` from the data) gives the same records:

- A tag lands as `label@<tag>` in canonical case; two values of one language (`"a"@de` and `"b"@DE`, or `@ar` and `@ar--rtl`) are `several-values`.
- A `cdt:ucum` value lands as the number and its `@unit`. The plain number beside it must be that value in the usual unit; otherwise `quantity-echo-disagrees` refuses in every mode. A number alone is in the usual unit; converging it onto a record that stores another unit states `@unit` as the usual unit.
- A file of an earlier release, with `label@de` and `weight@unit` as predicates of their own and the stored number, still imports to the same record.
- On a property with no mark a tag is `property-not-marked-for-languages` and a unit `property-not-marked-as-quantity`: refused in strict; in warn and off the value is kept under the key the naming rule gives (`label@de`, `weight` and `weight@unit`) and the reason recorded. A tag no BCP 47 grammar reads is `language-tag-invalid`.
- Inferring a schema from the data marks a column of tagged text as `languages` and a column of `cdt:ucum` values as a `quantity` in the unit the file's numbers beside them are in (an export states each value in its stored unit and its number in the usual unit, so a file of grams and kilograms is a quantity in kilograms); with no number beside the values, in the first unit code the converter reads. A unit code the converter does not read marks nothing.
- A converge lays what the file states over the stored record: a stored `label@ar` is replaced by a stated `"y"@ar--rtl` (one language), never kept beside it.
- A value the import takes is stored or named: an unmarked property stated as a `cdt:ucum` value and a text keeps the `cdt:ucum` value and answers the text `several-values`.

## Each quantity in its usual unit

Each instance keeps every quantity of a typed record converted to its type's usual unit, by its own UCUM table, in a local field
`_converted` (`{ "weight": 0.3 }` for `weight: 300` with `weight@unit: "g"` and usual unit `kg`). No unit means the value is in the usual
unit already; a value that is not a number, or a unit that does not convert, gets no entry. Every write that changes a record's properties
or type sets it in the same write, an arriving record gets this instance's own, and the instance restamps a space by itself when its marks
or the table change (at start, in each sync cycle, after a schema save, after a restore). The field is local: it is never sent to a peer,
never in a backup, never in the space hash, and no answer returns it; a filter that names it is refused. Two members whose usual units
differ hold different values and agree on everything they sync.

## Writing companion keys

Every write door (REST create, update and bulk, the MCP `save_*`, `update_*` and `save_bulk` tools, merges, the conversation extraction)
judges the companions of a marked property alike, **in every validation mode**, `off` included:

| code | params | refused when |
|---|---|---|
| `language_tag_invalid` | `key`, `tag` | `label@english`: the tag is not RFC 5646 (`"english" is not a language tag. Use a code such as en or en-GB.`) |
| `companion_kind_mismatch` | `key`, `property`, `carries` | `weight@g` on a quantity, `label@unit` on text in several languages |
| `language_repeated` | `property`, `language`, `keys` | one write names a language twice (`label@de` and `label@DE`) |
| `unit_unknown` | `unit`, `reason`, `suggestions` | `weight@unit` is no UCUM code (`"kilo" is not a UCUM unit. Did you mean kg?`) |
| `unit_not_convertible` | `property`, `unit`, `usualUnit` | `weight@unit` is of another kind (`m is a length and cannot be compared with kg. ...`) |

The sentence is the schema package's, so the drawer and the server say the same. A valid companion is part of its property, never an
undeclared key: a strict space accepts `label@de` and `weight@unit`. A stored row does not freeze a record: an edit that leaves the key
alone is accepted, an edit of that key is refused. A peer's push is stored and the row recorded, never refused.

A tag is stored in canonical case (`label@zh-hant` becomes `label@zh-Hant`), and a write of `label@de` replaces a stored `label@DE`;
`deleteFields: ["properties.label@de"]` removes every spelling of that language, `properties.weight@unit` the unit alone; a bare
`deleteFields: ["label@de"]` names a record field, not a property, and is refused (`400`/`422`, naming the `properties.` form). A quantity's
`minimum`, `maximum` and a CEL rule read its value in the usual unit, and its `default` (in the usual unit) fills only a record that gives
neither the value nor a unit. A merge reads the type the space runs (a library type included), compares a quantity in its usual unit (`300 g` and `0.3 kg` agree),
takes a side's value with its unit (a unit with no number of its own is dropped when the number comes from the other side), computes `fn:`
in the usual unit, and refuses a resolution that names `weight@unit` (resolve `weight`). A language is one conflict by its canonical key,
whatever the spelling: `label@DE` against `label@de` is none when the values are equal, else one, resolved as `label@de`. In `warn` and
`off`, a refusal's `introduced`, `preExisting` and `violations` name only the rows that refuse.

The stored-data schema check (MCP `schema_validate`, `POST /api/spaces/:id/validate-schema`) lists the same rows for stored records.

## Filtering and sorting by a quantity

A numeric comparison on a marked quantity compares the value in its type's usual unit, on `filter` and `recall`, REST and MCP alike:
`{"properties.weight": {"$gte": 0.5}}` over a type whose usual unit is `kg` finds a parcel stored as `weight: 600`, `weight@unit: "g"`, and
not one of 400 g. Say which unit the number is in with `$unit` beside it (`{"$gte": 500, "$unit": "g"}`; in the operator form
`{"gte": 500, "unit": "g"}`); without it the number is in the usual unit. A record of a type that does not mark the property compares its
stored number, and is left out when the comparison names a unit. Refused, with the reason: a unit-less number where two types of the call
mark the property with different usual units, a unit of another kind (`m` against `kg`) or no UCUM code (with suggestions), a `$unit`
anywhere but beside a number on a property key, a `$unit` on a property no space of the call marks, and a quantity inside `$expr`. A filtered
recall that names a quantity takes the exhaustive path (`filterPath: "exhaustive"`).

A `null` test beside a number (`$in: [0.5, null]`, `$nin: [0.5, null]`, `$ne: null`) keeps its meaning on the stored property: a record whose
unit does not convert holds a value, so `$ne: null` and `$nin` include it and `$in` with a `null` does not.

`filter` sorts by a quantity some space of the call marks: `sort: "properties.weight"`, in the usual unit, records without the value last
in both directions. Every ascending sort now puts the records without the sorted field last, on one space as across a view's members. Where
the marking types of the call differ in their usual unit the sort is refused, unless the filter names the type (`type`, `$eq`, `$in`, alone
or inside `$and`) and the types it names agree. A member of a view that does not mark the quantity holds no value in a usual unit: its
records sort as missing, after every record of a member that marks it, whatever number they store.

While a space's converted values are being rebuilt after a schema change, a filter or sort naming a quantity waits up to two seconds for the
rebuild when one is running, and answers `503` with `code: "converted_values_building"` and `retryable: true` at once when none is, or it
does not finish in time; every such `503` carries `Retry-After: 3` on REST. A failed rebuild is retried by the server (30 seconds, then
doubling to 15 minutes); a read never starts it. A read naming no quantity is not held.

## Reading one language

`filter`, `recall`, `similar` and `graph_traverse` take `lang`, one BCP 47 tag. Each property marked `carries: { kind: "languages" }` is then
answered under its plain key in one language: the stored language RFC 4647 lookup picks (`de-AT` falls back to `de`; `de` does not pick
`de-CH`), else the plain value, else the first stored language in canonical order. Its other language keys are left out, and each record
carries `languages`, the tag each marked property answered in (`{"label": "de"}`, with a direction as stored, `ar--rtl`), or `null` for the
plain value; `{}` on a record of no marked property. A projection applies after the choice. Without `lang` every key is answered as stored.
`lang: "*"` or a tag that does not parse is refused. `languages` is never stored: a write carrying it is refused by name.

A recall finds a record by the text of any of its languages: every language key is part of the text a record is searched by.

## Members on an older release

A member below 6.6.0 keeps a schema carrying `carries` without the mark and names it as a field it does not know. A schema write that
sets it names those members in `warnings` (`members_may_refuse_new_keys`, key `typeSchemas.<kind>.<type>.propertySchemas.<p>.carries`).
Such a member serves and proposes the schema without the mark, so a layer or a vote that reaches a member of 6.6.0 or later with a property stated
without its mark does not unmark it: the mark the member already runs on stays, until a release converts stored values when a mark changes.
