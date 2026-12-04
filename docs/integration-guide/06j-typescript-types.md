# TypeScript Types for a Space

> Part of the [Ythril Integration Guide](../integration-guide.md). The rest of a space's schema is on [Space Schemas & Validation](06a-schema-api.md).

`typesOfSpaceMeta(meta, { library })` from `@ythril-network/schema` writes a space's type schemas as a TypeScript source, for an app
that reads and writes the space's records with types.

```ts
import { typesOfSpaceMeta } from '@ythril-network/schema';

const { source, untranslated } = typesOfSpaceMeta(metaAnswer, { library: entriesMyRefsName });
```

- **What it writes**: per type `<Kind><Name>Properties`, the properties a create carries (a required property without a
  default is required, no undeclared key), and `<Kind><Name>StoredProperties`, what a stored record may hold (every member
  `unknown`, any other key allowed, among them keys the instance writes). `SpaceTypes[kind][typeName]` gives both as
  `{ properties, stored }`. A patch is `Partial<...>` of the create type. An entity's untyped property is
  `string | number | boolean`; a fact's, an edge's or a chrono entry's is `unknown`.
- **Required members hold under `strict` only.** The types state the `strict` contract; under `warn` or `off` the server
  accepts writes the types refuse, and a stored record may lack a required key.
- **Type relations**: a subtype's created type (`<Kind><Name>Properties`) omits the properties its ancestors and equivalents declare,
  as it reads only the type's own definition ([Type Relations](06i-type-relations.md)); the server still holds a record of the
  subtype to them. `subTypeOf`, `equivalentTo` and `disjointWith` are reported as `untranslated`, not translated.
- **A snapshot**: regenerate the source after a schema change or a `validationMode` change.
- **Which package**: convert with the package of the server the meta was read from, or a newer one. A field a newer server added is stripped and reported, not translated.
- **What it takes**: the `GET /api/spaces/:id/meta` answer or the MCP `space_meta` answer as it is (`spaceId`, `stats` and
  the server-owned fields are ignored; a library type is read from the definition beside its `$ref`), or a meta the app
  holds. `library` resolves a bare `$ref` and confirms an expanded one's kind.
- **What it reports**: it never refuses as a whole. A type the parse refuses is skipped, and everything the source does not
  carry (CEL rules, naming patterns, retention, endpoints, unresolved or wrong-kind `$ref`s, renamed identifiers, an enum
  longer than the package's bound, written as its base type) is an `untranslated` entry `{ reason, kind?, type?, field?, detail? }`. The reasons are a fixed list the package exports; its README names it and the bound.
- **Reading it back**: `spaceMetaFromTypeScript(source)` from `@ythril-network/schema/from-typescript` reads a space's type schemas back out of the source `typesOfSpaceMeta` writes: `{ ok: true, meta, notRead }`, or a refusal of up to ten named reasons for any member it cannot say exactly. It compiles with the app's own `typescript` (an optional peer, `>=5.4` with no ceiling, so an app on a newer one still installs the package; without a usable one it rejects naming `npm install typescript@6` and the `typescript` option) and reads nothing but the source and the compiler's lib. `notRead` names, by path, what the source cannot carry (a date's kind, a pattern, a bound, a default, a description): a write replaces each type whole, so merge the result over the stored meta first. The package's README has the export table and every reason ([Read a space meta from TypeScript](https://github.com/ythril-network/Ythril/blob/main/schema/README.md#read-a-space-meta-from-typescript)).
