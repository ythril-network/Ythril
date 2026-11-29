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
| a unit that is no UCUM code | the converter's sentence, with a suggestion: `"kilo" is not a UCUM unit. Did you mean kg, km or kL?` |
| a property declared under a companion's name (`label@de` beside a marked `label`) | `property "label@de" cannot be declared beside "label", which carries languages: its name would be read as a language of label.` (for a quantity: `which is a quantity: its name would be read as a companion of weight.`) |
| a changed usual unit, or a mark removed or changed on a property the save keeps | `code: "carries_fixed_until_conversion"`: `the usual unit of Product.weight cannot change yet: ...` or `the mark on Product.label cannot be removed or changed yet: ...` |

The last refusal holds until a release converts stored values when a mark changes: changing `kg` to `g` would otherwise read every
stored unit-less weight in grams. Marking a property for the first time, or removing the property itself, is accepted. An edit of a
schema-library entry (`PUT` or `PATCH /api/schema-library/:name`) is refused the same way, since every space that references the entry
holds values under its marks; `POST /api/schema-library/export-space` leaves such a type out and names it under `skipped`.

## In the RDF schema export

The OWL and SHACL schema export states the mark on the property term and on its shape: `ythril:carries` with `languages` or `quantity`,
and for a quantity `ythril:usualUnit` with its UCUM code. A schema import reads both back, so a space exported and imported elsewhere
keeps its marks. A quantity without its unit, or in a unit that is no UCUM code, is not read: the import names those statements as not
taken (`unreadable-value`) and the property comes back unmarked.

## Each quantity in its usual unit

Each instance keeps every quantity of a typed record converted to its type's usual unit, by its own UCUM table, in a local field
`_converted` (`{ "weight": 0.3 }` for `weight: 300` with `weight@unit: "g"` and usual unit `kg`). No unit means the value is in the usual
unit already; a value that is not a number, or a unit that does not convert, gets no entry. Every write that changes a record's properties
or type sets it in the same write, an arriving record gets this instance's own, and the instance restamps a space by itself when its marks
or the table change (at start, in each sync cycle, after a schema save, after a restore). The field is local: it is never sent to a peer,
never in a backup, never in the space hash, and no answer returns it; a filter that names it is refused. Two members whose usual units
differ hold different values and agree on everything they sync.

The stored-data schema check (MCP `schema_validate`, `POST /api/spaces/:id/validate-schema`) lists each quantity whose unit has no
value in its usual unit as a row `unit_not_convertible` (`weight@unit "m" does not convert to kg`, params `property`, `unit`,
`usualUnit`).

## Members on an older release

A member below 6.6.0 keeps a schema carrying `carries` without the mark and names it as a field it does not know. A schema write that
sets it names those members in `warnings` (`members_may_refuse_new_keys`, key `typeSchemas.<kind>.<type>.propertySchemas.<p>.carries`).
