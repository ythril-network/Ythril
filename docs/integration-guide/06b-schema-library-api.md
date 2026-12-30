# Schema Library

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Schema Library

### Schema Library

The Schema Library is an instance-level store of reusable `TypeSchema` definitions. Spaces can reference a library entry with `$ref` instead of duplicating the inline schema. Editing a library entry is reflected in every referencing space immediately — no space re-patch is needed.

Library entries are stored in `schema-library.json` (sibling to `config.json`). Max 500 entries per instance.

**A library entry's `propertySchemas` are validated by exactly the same grammar as an inline one** — the same
`type`/`enum`/`minimum`/`maximum`/`pattern`/`required`/`default`/`mergeFn` rules, the same `mergeFn`-versus-`type`
compatibility check, and the same refusal of an unknown key. Documented as a guarantee rather than a
coincidence: it used to be a second copy of the grammar in a second file, so a value one door accepted and the
other refused was possible and would have been invisible from both. It is now one object, shared, with a test
that parses the same values through both doors and requires the same verdict.

**One field differs, deliberately: `retention` is REFUSED on a library entry.** A delete window belongs to a
type in one space, not to a shape any number of spaces reference — and nothing resolves a `$ref` when a window
is read, so a window stored here would never fire. The refusal says so rather than accepting and ignoring it.

**An entry's `schema` is read out of the inline type body, so it takes every other field an inline type takes** —
`description`, `whenDuePasses`, `suppressEmbeddings`, `endpoints`, `functional`, `inverseOf`, `symmetric`, `transitive`, `subLabelOf`, `equivalentLabel` (the last six edge-only; see
[Edge Labels Read From Both Ends](06h-edge-label-readings.md)), `propertySchemas`, `namingPattern`
and [`rules`](06a-schema-api.md#rules) — and meets every refusal an inline type meets: the ReDoS and length checks on a
pattern, the limits and the save-time check on a rule. **It is checked against the collection it is filed under**
(`knowledgeType`): `endpoints` on an `entity` entry is refused, because every space referencing it would run a
constraint that could never apply, and a rule is judged as a rule of that collection's records. A rule in a library
entry reads only the properties the entry declares, and is part of the type a space links: a linked type shows its
library rules read-only, and a space that unlinks the type takes them inline.

**A `$ref` of the wrong kind is refused (`422`) at every door that saves one** — `POST /api/spaces`, `PATCH`, the two
`PUT` routes — naming the entry, the type and what each is. **An entry cannot change kind while a space references it
as a type of its own kind**: `PUT` or `PATCH` with another `knowledgeType` answers `409` naming the spaces; move the
references first.

`schema-library.json` has **no watcher**: it is read when the instance starts, so an entry edited by hand takes a
restart, and a rule in it that no longer compiles is skipped and reported (`invalidRules`) until it is fixed.

**Entry structure:**

```json
{
  "name": "service-v1",
  "knowledgeType": "entity",
  "typeName": "service",
  "description": "Standard service entity schema",
  "schema": {
    "namingPattern": "^[a-z][a-z0-9-]{1,60}$",
    "propertySchemas": {
      "owner": { "type": "string", "required": true },
      "status": { "type": "string", "enum": ["active", "deprecated"] }
    }
  },
  "createdAt": "2026-04-22T10:00:00.000Z",
  "updatedAt": "2026-04-22T10:00:00.000Z"
}
```

**Name format:** `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$` — alphanumeric (upper and lower), dots, dashes, and underscores. May not start with a dash, dot, or underscore. Max 200 characters.

#### List all entries

```http
GET /api/schema-library
Authorization: Bearer <token>
```

**Response** `200`:

```json
{ "entries": [ { "name": "person", ... } ], "usageCounts": { "person": 3 }, "shipped": ["conversation.event", "conversation.person"] }
```

`usageCounts` says, per entry name, how many space type definitions reference it — the length of the
`…/usages` list below, counted by the same rule, for every entry at once. It sits beside `entries` rather than
on each one because an entry is also what a write takes back. Use it to show counts; use `…/usages` when you
need to know which spaces.

`shipped` lists, sorted, the names of the entries this release of Ythril ships (the `conversation` group) that the library
holds, edited or not. The web client shows those under a translated name; every other entry, and every lookup, `$ref`,
`library:<name>` reference, import and MCP tool, uses the stored `name` unchanged. Like `usageCounts`, it sits beside
`entries` and never on one.

#### Get a single entry

```http
GET /api/schema-library/:name
Authorization: Bearer <token>
```

**Response** `200 { "entry": { ... } }` or `404`.

#### Get usages of an entry

Returns every space type definition that references this library entry via `$ref`.

```http
GET /api/schema-library/:name/usages
Authorization: Bearer <token>
```

**Response** `200`:

```json
{
  "usages": [
    {
      "spaceId": "my-space",
      "spaceLabel": "My Space",
      "knowledgeType": "entity",
      "typeName": "service"
    }
  ]
}
```

Returns an empty `usages` array if no space references the entry (including for names that do not exist in the library). Use this endpoint before deleting an entry to identify which spaces would lose their schema reference.

> **Library mutations require an admin token** — `POST`, `PUT`, and `DELETE` below are all admin-gated and MFA-protected (`requireAdminMfa`): send `Authorization: Bearer <admin-token>` and, when MFA is enabled, an `X-TOTP-Code: <code>` header, or the call returns `403`. The read endpoints (list, get, `…/usages`) accept any valid token.

#### Create an entry

```http
POST /api/schema-library
Authorization: Bearer <admin-token>
Content-Type: application/json

{
  "name": "service-v1",
  "knowledgeType": "entity",
  "typeName": "service",
  "schema": { "propertySchemas": { "owner": { "type": "string", "required": true } } },
  "description": "optional"
}
```

**Response** `201 { "entry": { ... } }`. Returns `409` if the name already exists (use `PUT` to update). Returns `400` for invalid payloads, and `422` `label_declaration_refused` for a label that contradicts itself ([Type relations](06i-type-relations.md#what-a-save-refuses)); a body that is both is a `400`.

#### Create or replace an entry

```http
PUT /api/schema-library/:name
Authorization: Bearer <admin-token>
Content-Type: application/json

{
  "knowledgeType": "entity",
  "typeName": "service",
  "schema": { ... },
  "description": "optional"
}
```

**Response** `201` (created) or `200` (replaced). Returns `400` for invalid name format or payload, and `422` `label_declaration_refused` for a label that contradicts itself (a body that is both is a `400`).

**`PUT` replaces the `schema` wholesale**, and requires `knowledgeType`, `typeName` and `schema` every time.
That is the right verb when you are holding the whole entry — and the wrong one for changing a single
property, because it means resending every pre-existing property, which is how one gets dropped by accident.
Use `PATCH` for that.

#### Change part of an entry (merge)

```http
PATCH /api/schema-library/:name
Authorization: Bearer <admin-token>
Content-Type: application/json

{
  "schema": { "propertySchemas": { "region": { "type": "string" } } }
}
```

Every field is optional and **`schema.propertySchemas` merges by key**: the properties you name are added or
replaced, and the ones you do not name survive untouched. So the request above adds `region` without
restating `tier`, `owner`, the `namingPattern`, the description or the type name.

| field | behaviour |
|---|---|
| `schema.propertySchemas` | **merged per key.** A named property is REPLACED as a whole definition — naming it is how you change it, and deep-merging into it would make removing a constraint impossible |
| `schema.namingPattern` | replaced when present, preserved when absent. One value and one whole list; merging a list would leave no way to remove a single tag |
| every other `schema` key (`description`, `suppressEmbeddings`, `whenDuePasses`, `endpoints`, `functional`, `inverseOf`, `symmetric`, `transitive`, `subLabelOf`, `equivalentLabel` (edge only, [06h](06h-edge-label-readings.md)), `rules`) | replaced as a whole when present, preserved when absent. The merge reads the keys the body accepts, so a key the body takes is never accepted and then dropped (`suppressEmbeddings`, `endpoints` and `functional` were) |
| `knowledgeType`, `typeName`, `published` | replaced when present |
| `description`, `schemaGroup`, `sourceUrl`, `sourceCatalog` | `null` clears, a value sets, absent preserves — the same three-way contract `PUT` honours |
| `deleteFields` | dot paths to remove, any path inside the entry's `schema`: `propertySchemas.<key>`, `propertySchemas`, `namingPattern`, `rules.<name>`, `rules`, `endpoints.from`, `functional`, … Applied **after** the merge, so one request can replace one property and drop another |

**Response** `200 { "entry": { ... } }`.

- `404` if the entry does not exist — **`PATCH` does not create**; use `PUT` for that. (Before this endpoint
  existed, a `PATCH` here returned a `404` from the router itself, which read as "not supported" because it
  was.)
- `400` if the body names no field at all, so a no-op cannot be mistaken for an applied change.
- `400` for an unrecognised `deleteFields` path, rather than ignoring it, **naming it and the keys a schema has** — a
  silently dropped typo would leave you believing a property was removed while it is still validating records.
- `400` when the result — what the entry becomes — breaks a rule an inline type would break. A patch that changes
  neither the schema nor the kind is not answerable for what the entry already holds (one stored before a rule
  existed).
- `422` `label_declaration_refused` when the result is an edge label that contradicts itself (an inverse name beside `symmetric`; a sub-label or an equivalent of itself is judged where the entry is
  referenced under its key, and the rest of a label hierarchy where a group is applied beside the labels it names); a patch that is
  also malformed is the `400` above.
- `409` when the patch changes `knowledgeType` while a space references the entry as a type of its own kind.

Editing a library entry changes what **every space that `$ref`s it** validates against; use
`GET /api/schema-library/:name/usages` first if you need to know who that is.

#### Delete an entry

```http
DELETE /api/schema-library/:name
Authorization: Bearer <admin-token>
```

**Response** `204`. Returns `404` if not found.

> **Safe deletion:** Before deleting an entry, call `GET /api/schema-library/:name/usages` to find all spaces that reference it. For each usage, `PUT /api/spaces/:spaceId/meta/typeSchemas/:kt/:typeName` with the inline schema (copied from the library entry) to replace the `$ref` with a standalone definition. Once all references are replaced, the `DELETE` can proceed without breaking any space's validation.
>
> The admin UI performs this sequence automatically — it shows a warning with the affected spaces and an **Unlink & Delete** button that handles the replacement before deleting.

#### Schema groups

Library entries can carry a `schemaGroup` tag, letting a related set of type schemas be exported from and applied to spaces as a unit.

```http
GET /api/schema-library/groups
Authorization: Bearer <token>
```

**Response** `200 { "groups": [ { "name", "count", "namespace"? } ] }` — every distinct `schemaGroup` with the number of entries in it, sorted by name, and its RDF namespace when it has one ([below](#a-groups-rdf-namespace)).

```http
POST /api/schema-library/export-space
Authorization: Bearer <admin-token>
Content-Type: application/json

{ "spaceId": "research", "groupName": "research-schemas", "namePrefix": "research" }
```

Creates or updates one library entry per **inline** type schema in the space's `meta.typeSchemas`, tagging them all with `groupName` (`$ref` entries are skipped — they are already library-backed). Entry names are derived as `<namePrefix|groupName>-<knowledgeType>-<typeName>`. **Response** `200 { "created", "updated", "entries": [ ... ] }`, plus — only when there is something to say — `skipped: [{ type, reason }]` and `retentionDropped: ["entity:person", …]` with a `retentionNote`. **An export never launders a schema into the library**: a type this space holds that the library would refuse (a pattern, a rule or an `endpoints` the library's checks reject, kept from before the check existed, a peer or an import) is **left out and named in `skipped` with the reason**, and a `retention` window is **taken off** the entries it was exported with — a window belongs to a type in one space — and named in `retentionDropped`. Requires an admin token (and MFA when enabled).

```http
POST /api/schema-library/groups/:group/apply
Authorization: Bearer <admin-token>
Content-Type: application/json

{ "spaceId": "research-2" }
```

Injects a `$ref` into the target space's `typeSchemas` for every library entry in `:group`, wiring the space to the shared definitions. **Response** `200` with the applied entries; `404` if the group has no entries or the space does not exist; `507` if a [storage limit](17-quotas-pagination-oidc.md#storage-quotas) has no room for what it adds to the schema, `413` if the schema's stored text would pass 10 MiB (nothing is applied). Requires an admin token (and MFA when enabled).

An apply that changes a type's usual unit is asked what `PUT /api/spaces/:id/schema` asks ([changing a usual unit](06g-languages-and-quantities.md#changing-a-usual-unit)): a unit of another kind is a `400` `usual_unit_not_comparable`, the rewrite is priced as the Convert act is (`429` past the allowance), and the answer carries `convert.unitStamps`.

An entry's type relations (`subTypeOf`, `equivalentTo`, `disjointWith`, [Type Relations](06i-type-relations.md))
name types the way a space names them, so one group's `Cat` may be a subtype of another group's `Animal`. An entry is saved without
judging its targets; the apply judges them on the space. Applying `pets` (`Cat subTypeOf Animal`) to a space with no `Animal` answers
`422` naming `Cat`, `Animal` and the group that supplies it: `library group "zoo" supplies "Animal"; apply it first`. A single `$ref` PUT
of `Cat` says the same.

On a space in a network the apply is a vote, as every schema write there is: it answers `202 { "status": "vote_pending", "rounds" }` and the references land when the round passes (Q-52).

#### A group's RDF namespace

A group can name its entries' RDF terms under a namespace of its own, so every space that links them gives them the same addresses
([RDF names](06f-exports.md#rdf-names-metardf-and-iri)).

```http
PUT /api/schema-library/groups/:group/namespace
Authorization: Bearer <admin-token>
Content-Type: application/json

{ "prefix": "acme", "iri": "https://acme.example/ns/", "rebase": true }
```

```http
DELETE /api/schema-library/groups/:group/namespace?rebase=true
Authorization: Bearer <admin-token>
```

The namespace is stored in `config.json` (`schemaLibraryNamespaces`) and `GET /groups` shows it as `namespace: { prefix, iri }`. Every entry
of the group then carries `iri = <iri><typeName>` and each property `<iri><typeName>#<property>`, each name percent-encoded only where IRI
syntax needs it, unless the entry sets its own `iri`; the kind is no part of it, so an entity and an edge type of one name clash. That is part of the definition a linking space with RDF on runs on, so the
schema fingerprint of every such space changes with the namespace, and each keeps the new schema version. A linking space with RDF off
names nothing: the namespace changes neither its fingerprint nor what it sends its peers.

| answer | when |
|---|---|
| `200 { group, namespace }` / `200 { group, removed: true }` | stored / removed |
| `400` | a prefix that is reserved (`rdf`, `schema`, `ythril`, `vocab`, a URI scheme, …) or malformed, or an IRI that is not a namespace (absolute, ending in `/`, holding no `#`: a type is a document under it and its property a fragment) |
| `404 group_not_found` / `404 namespace_not_found` | the group has no entries / no namespace to remove |
| `409 namespace_prefix_taken` | another group holds the prefix |
| `409 rdf_term_rename` | an RDF-enabled space links the group and the change renames its terms; send `rebase: true` (or `?rebase=true`) to make it on purpose |
| `409 rdf_term_clash` | the change would give two terms of a linking RDF-enabled space one address, both named |

The same two guards hold every library write that changes an entry linked by an RDF-enabled space: a `PUT` or `PATCH` of an entry that
renames a term (its `typeName`, `knowledgeType`, `schemaGroup` or `iri`) answers `409 rdf_term_rename` unless the body carries
`rebase: true`, and a write that would make two terms of such a space share an address answers `409 rdf_term_clash`. So do `export-space`
(nothing of a refused export is kept), a `DELETE` of a linked entry (`?rebase=true` to make it on purpose), a new entry that resolves a
linked `$ref` which named nothing before (by `PUT` with `rebase: true`; a `POST` carries no `rebase`), and a group apply that replaces a
type of an RDF-enabled space (`rebase: true` in its body). A write that changes entries also answers `422 type_relation_refused` when it
would give a space that links the entry and has RDF off a type relation (`subTypeOf`, `equivalentTo`, `disjointWith`) which that space's own
save would refuse: the body is the schema refusal's, with `space` naming the space and its `error` beginning `in space <id>:`, and nothing is
stored; a relation the space already held through the entry is no change ([Type relations](06i-type-relations.md#switching-rdf-off)). It answers the
same way (`422 type_relation_refused` or `label_declaration_refused`) when a linking space with RDF on would then inherit
[more than the limit](06i-type-relations.md#how-much-types-may-inherit). A namespace in
`config.json` that no door would accept (a hand edit) names nothing and is said once in the log. Requires an admin token (and MFA when
enabled).

#### Using `$ref` in space typeSchemas

A space type definition can reference a library entry instead of embedding the schema inline:

```json
{
  "meta": {
    "validationMode": "strict",
    "typeSchemas": {
      "entity": {
        "service": { "$ref": "library:service-v1" }
      }
    }
  }
}
```

`resolveMetaRefs()` resolves all `$ref` pointers from the library before validation runs.

**How a linked type reads, and how it writes back (`Q-168`).** `GET /api/spaces/:id/meta` and MCP `space_meta` return
a linked type as its reference AND the entry's definition side by side —
`{ "$ref": "library:service-v1", "description": …, "propertySchemas": { … } }` — unless asked `resolve=false`, which
returns the stored `{ "$ref" }` alone. Every route that accepts `typeSchemas` takes that shape back: the definition
beside a `$ref` is the server's, dropped when it matches the entry and the reference stored, so reading the meta and
writing it back keeps the link. A definition beside a `$ref` that DIFFERS from the entry is a `400` naming the field —
edit the entry here, or drop the `$ref` to give the type its own inline definition.

**You cannot store an unresolvable ref.** Every route that accepts `typeSchemas` — `POST /api/spaces`,
`PATCH /api/spaces/:id`, `PUT /api/spaces/:id/schema`, and the single-type
`PUT /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName` — answers **422** naming the missing library
entry, before anything is written. Creation used to be the one exception, which meant the identical mistake
was loud on every path except the one where a space and its schema arrive together.

If a ref does become unresolvable later — the library entry is deleted out from under a space that referenced
it — resolution degrades to an empty schema: no constraints are applied, identical to the behaviour for an
undefined type. That is a deliberate degrade rather than a hard failure, because a deleted library entry must
not make an existing space unwritable. In a `strict` space it does mean that type accepts anything, so treat
deleting a referenced library entry as a change to every space that points at it.

`$ref` and inline fields are mutually exclusive: a `TypeSchema` that contains `$ref` must not also contain `namingPattern`, `propertySchemas`, etc.

#### Publish an entry (make publicly accessible)

An entry can be published so that unauthenticated callers on the open internet can fetch it and import it into their own instance.

```http
PATCH /api/schema-library/:name/publish
Authorization: Bearer <admin-token>
Content-Type: application/json

{ "published": true }
```

To unpublish, send `{ "published": false }`.

**Response** `200 { "entry": { ... } }` (full updated entry). Returns `404` if the entry does not exist. Requires an **admin token**; returns `403` otherwise.

> **Security note:** Publishing only exposes the schema definition (field types, constraints, naming patterns, tag suggestions). It never exposes space data, facts, or any other tenant information.

#### Public listing

Returns all published entries. Rate-limited at 60 requests/minute per IP.

```http
GET /api/schema-library/public
```

No `Authorization` header is required for open instances. When the remote instance is behind an auth proxy (e.g. Cloudflare Access), pass a **library access token** as a Bearer credential:

```http
Authorization: Bearer <schemaLibrary-token>
```

An invalid or wrong-scope token returns `401`/`403`. A missing token on an open instance is accepted.

**Response** `200`:

```json
{
  "entries": [
    {
      "name": "service-v1",
      "knowledgeType": "entity",
      "typeName": "service",
      "description": "Standard service entity schema",
      "updatedAt": "2026-04-22T10:00:00.000Z"
    }
  ]
}
```

The listing exposes only metadata — the `schema` object is omitted. Fetch the individual entry to obtain the full schema.

#### Public single entry (unauthenticated)

```http
GET /api/schema-library/public/:name
```

**Response** `200 { "entry": { ... } }` — full entry including `schema`. Returns `404` if the entry does not exist or is not published.

---

#### Foreign catalogs

A **foreign catalog** is a link to another Ythril instance's public schema library. Linking a catalog lets you browse its published entries and import them into your own library. Imports are copied locally — they do not create live dependencies.

Catalog links are stored in `schema-catalogs.json` (sibling to `config.json`). Max 50 catalog links per instance.

##### List catalogs

```http
GET /api/schema-library/catalogs
Authorization: Bearer <token>
```

**Response** `200 { "catalogs": [ { "name", "url", "description", "createdAt", "hasAccessToken" } ] }`.

`hasAccessToken` is `true` when a library access token is stored for this catalog (used to authenticate against the remote). The plaintext token is never returned.

##### Add a catalog link

```http
POST /api/schema-library/catalogs
Authorization: Bearer <admin-token>
Content-Type: application/json

{
  "name": "acme-schemas",
  "url": "https://brain.acme.example/api/schema-library",
  "description": "ACME Corp shared schema catalog",
  "accessToken": "ythril_xK9mPq..."
}
```

**Fields:**

| Field | Required | Notes |
|---|---|---|
| `name` | ✓ | Unique catalog ID: `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$` |
| `url` | ✓ | Base URL of the remote schema library. Must be HTTPS; private/loopback addresses are rejected (SSRF protection). |
| `description` | — | Free text, up to 500 characters. |
| `accessToken` | — | A library access token issued by the remote instance. Required only when the remote's `/public` endpoint is behind an auth proxy (e.g. Cloudflare Access). Write-only: it is never returned in list or get responses — only `hasAccessToken: true/false` is exposed. It is held in the instance config directory, which is created with owner-only (`0600`) permissions. |

**Responses:** `201 { "catalog": { ..., "hasAccessToken": true } }`, `400` (invalid URL/name), `409` (name already exists), `400` (SSRF-blocked URL).

> **SSRF protection:** Private-range IPs (`10.x`, `172.16–31.x`, `192.168.x`), CGNAT (`100.64–127.x`), loopback (`127.x`, `::1`), link-local/IMDS (`169.254.x`, `169.254.169.254`), IPv6 ULA (`fc00::/7`), and GCP metadata are rejected — in every host encoding, including decimal/hex/octal/short-form IPv4 (e.g. `2130706433`, `0x7f000001`, `127.1`) and IPv4-mapped IPv6 (`[::ffff:127.0.0.1]`). The target hostname is also resolved via DNS and every resolved address is validated, so a public name that points at an internal host is rejected too. Only the HTTPS scheme is accepted.

##### Remove a catalog link

```http
DELETE /api/schema-library/catalogs/:name
Authorization: Bearer <admin-token>
```

**Response** `204`. Returns `404` if not found. Removing a catalog link does not delete any entries that were already imported from it.

##### Browse a foreign catalog

Proxies a request to the remote catalog's public listing endpoint. Requires authentication on the local instance (the remote endpoint is public).

```http
GET /api/schema-library/catalogs/:name/entries
Authorization: Bearer <token>
```

**Response** `200 { "catalog": "acme-schemas", "entries": [ { name, knowledgeType, typeName, description, updatedAt } ] }`.

Returns `404` if the catalog link is unknown. Returns `502` if the remote endpoint returns a non-200 response (with the reason it gave), sends an answer that breaks off or carries no `entries`, **or the request times out** (8 s). (A `504` is only produced when the remote itself responds with `504`.)

##### Fetch a single entry from a foreign catalog

```http
GET /api/schema-library/catalogs/:name/entries/:entryName
Authorization: Bearer <token>
```

**Response** `200 { "catalog": "acme-schemas", "entry": { ... } }` — full entry including `schema`. Returns `404` or `502` as above, the latter also for an answer that carries no `entry`.

Use this endpoint to obtain the full schema before importing. To import, call `PUT /api/schema-library/:name` on your local instance with the fetched schema. Pass `sourceCatalog` in the body to record the origin:

```json
{
  "knowledgeType": "entity",
  "typeName": "service",
  "schema": { "..." },
  "description": "Imported from acme-schemas",
  "sourceCatalog": "acme-schemas"
}
```

---

```http
DELETE /api/spaces/:id
Content-Type: application/json

{ "confirm": true }
```

**Response** `204` for a space in no network. A networked space is deleted by a governance vote and answers `200` or `202`, with `confirm: true` required.

If cleanup partially fails (e.g. a collection drop or file deletion errors), the server returns `500` with error details. The space is **not** removed from config so the deletion can be retried. Check the response body for specifics:

```json
{ "error": "Space 'research' cleanup incomplete (2 error(s)). Deletion will be resumed on retry or next restart. Errors: ..." }
```

---
