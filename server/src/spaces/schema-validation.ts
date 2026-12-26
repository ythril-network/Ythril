/**
 * Schema validation engine for space meta definitions.
 *
 * Validates write operations against a space's `meta` block using the
 * per-type `typeSchemas` structure — each entity type / edge label /
 * fact type / chrono type owns its own property schemas, naming pattern,
 * required flags. It does NOT constrain tags: `TypeSchema` has no tag field, and the space-wide
 * suggestion list was retired in #365 — see the note further down.
 *
 * Validation is driven by `validationMode`:
 *   - "off"    → nothing judged is surfaced (default), but for a companion key that breaks the naming rule (refused in every mode, Q-993)
 *   - "warn"   → validation runs, violations returned as warnings (a companion row refused)
 *   - "strict" → validation runs, violations cause 400 rejection
 */

import type { SpaceMeta, PropertySchema, TypeSchema, KnowledgeType } from '../config/types.js';
import { getConfig, getSchemaLibrary } from '../config/loader.js';
import { effectiveLibraryEntries } from './library-terms.js';
import { hasReDoSRisk, MAX_PATTERN_LENGTH } from '../util/redos.js';
import { isRecordView, recordViewOf, type RecordView, type ViewKind } from '../brain/record-view.js';
import { NAME_QUOTED, peerText } from '../util/log.js';
import { evaluateRules, LONGEST_CHECKED_STRING } from './schema-rules.js';
import { boundedNames } from './meta-fields.js';
import { ownValue } from '../util/plain-object.js';
import { overCodePoints } from '../util/code-points.js';
import { libraryEntryNameOf } from './library-ref-name.js';
import { schemaViolation, refusedInEveryMode, neverRefuses, type SchemaViolation } from './schema-violation-codes.js';
import { companionOf, companionsOf, companionViolations, withRdfFixedDefinitions, isFixedDefinition, rdfIsOn, type CompanionViolation } from '@ythril-network/schema';
import { effectiveTypeSchemas, noteStoredForm, inheritedFromOf, alsoPatternsOf, typeClosure, declaredRelationFields, relationDeclarationsOf, endTypesAsDeclared, declaredLabelOf, withoutEntityPrefix, type TypeClosure } from '@ythril-network/schema/internal';
import { quantitiesInUsualUnit } from './quantities-in-usual-unit.js';
import { judgesKeys, validationRefuses } from './validation-mode.js';
import { SERVER_WRITTEN_EDGE_LABELS } from './reserved-edge-names.js';
import { labelReadingsOfEdgeTypes } from './schema-closure-memo.js';

/**
 * What {@link buildSchemaSummary} reads of a `TypeHierarchy` (`type-reading.ts`): each type's direct `parents`, per kind. Named structurally and
 * never imported, so this module stays out of a cycle with `type-reading.ts`, which imports it.
 */
export type SummaryHierarchy = { readonly [kind: string]: unknown };

// What the mode means is said once, in the leaf (Q-995); re-exported for the readers that have always named it from here.
export { judgesKeys, validationRefuses } from './validation-mode.js';

// ── Violation type ─────────────────────────────────────────────────────────

// A violation row, its code and params, and the one constructor live in the leaf `schema-violation-codes.ts` (Q-943); re-exported here
// for the readers that have always named them from this module.
export { SCHEMA_VIOLATION_CODES, schemaViolation, schemaViolationText, type SchemaViolation, type SchemaViolationCode } from './schema-violation-codes.js';

/**
 * The property keys the INSTANCE ITSELF writes onto records it makes, per kind — the one exemption from the undeclared-key rule (`Q-93`).
 *
 * A type that declares at least one property is a closed list, and a strict space refuses a write that adds a key outside it. The
 * conversation extractor writes keys of its own onto every record it produces (an entity's `aliases`, an edge's `since` and `until`, a
 * claim's `speaker`, `statedOn` and `attributed`). The shipped `conversation` types declare them, but a space owner may narrow or
 * replace those types, and an `ingest` into such a space must not start failing on request 340 of a conversation because the
 * extractor's own vocabulary became "undeclared" — which is also why the shipped declarations alone are not the answer: a library that
 * already holds the old entries is never given the new ones (seeding is additive by name).
 *
 * **Handed to the validator as a FUNCTION ARGUMENT (`instanceWrittenKeys`), by the extractor's writer alone, and never as anything a
 * request can carry**: an exemption a caller can ask for turns "refused in strict" into "refused unless you ask".
 * `no-rest-or-mcp-door-can-pass-the-instance-written-keys-exemption.test.js` holds that, and holds this table to the keys the extractor's
 * sources really write. The extractor writes no property on a chrono entry, so there is no row for it. The list lives here, beside
 * `SERVER_WRITTEN_EDGE_LABELS` (the other thing the validator exempts because the instance wrote it), and not in the extractor: a value
 * that decides what a schema permits should not be reachable only through the module that happens to write it.
 */
export const INSTANCE_WRITTEN_PROPERTY_KEYS = {
  entity: ['aliases'],
  edge: ['since', 'until'],
  fact: ['speaker', 'statedOn', 'attributed'],
} as const;

/** The exemption as a validator takes it for one kind, or for a batch: a list of property keys per kind. */
export type InstanceWrittenKeys = Partial<Record<'entity' | 'edge' | 'fact' | 'chrono', readonly string[]>>;

// ── Library ref resolution ─────────────────────────────────────────────────

/**
 * Resolve a single TypeSchema that may contain a `$ref` pointer to a library entry.
 * Returns the resolved inline schema, or `undefined` if the reference cannot be found.
 * Returns the schema unchanged when no `$ref` is present.
 */
export function resolveTypeSchema(schema: TypeSchema | undefined, named = true): TypeSchema | undefined {
  if (!schema) return schema;
  const ref = schema.$ref;
  if (!ref) return schema;

  // Resolve library reference
  const name = libraryEntryNameOf(ref);
  if (name !== undefined) {
    // `named`: the effective entry (Q-748), its group namespace's addresses part of the definition; else the entry as stored, for a space with
    // RDF off, which names nothing (review finding 5: RDF is inert when off).
    const entry = (named ? effectiveLibraryEntries() : getSchemaLibrary()).find(e => e.name === name);
    return entry ? entry.schema : undefined;
  }

  // Unknown ref format — treat as unresolved (return empty schema)
  return undefined;
}

/**
 * Return a copy of the SpaceMeta with all `$ref` TypeSchema entries resolved from
 * the instance schema library.  Unresolvable refs produce a TypeSchema with
 * `_unresolvedRef` set so that subsequent validate* calls can surface a violation
 * instead of silently passing with no constraints.
 *
 * This is the preferred integration point: call `resolveMetaRefs(meta)` once before
 * passing meta to the validate functions, so validation operates on fully-resolved schemas.
 */
export function resolveMetaRefs(meta: SpaceMeta): SpaceMeta {
  // Q-772: memoised on the meta object, checked against the library per `$ref` exactly as the stamp is (`refsUnchanged`): `getSpaceMeta` runs
  // per result row on some read paths, and the fold must not be paid per row.
  const held = EFFECTIVE_MEMO.get(meta);
  if (held && refsUnchanged(held.refs)) return held.effective;
  const refs = libraryRefsOf(meta);
  const effective = effectiveOf(meta);
  EFFECTIVE_MEMO.set(meta, { refs, effective });
  return effective;
}

/** Each meta {@link resolveMetaRefs} made, by the meta it was made from, with the `$ref` resolutions it was made with. */
const EFFECTIVE_MEMO = new WeakMap<object, { readonly refs: HeldLibraryRefs; readonly effective: SpaceMeta }>();
/** Every meta {@link resolveMetaRefs} handed out: what a validator asks before it judges by a meta that declares a type relation. */
const EFFECTIVE = new WeakSet<object>();
let effectiveBuilds = 0;
/** How many effective metas this process has made: the proof that two reads of an unchanged space fold once. */
export function effectiveMetaBuildCount(): number { return effectiveBuilds; }

/** The effective meta of `meta`, made now; see {@link resolveMetaRefs}. Marked, and frozen whenever it is not `meta` itself. */
function effectiveOf(meta: SpaceMeta): SpaceMeta {
  effectiveBuilds++;
  // Q-769: the fixed definitions of a space with RDF on, merged AFTER the refs are resolved and after the early return below (a space with
  // RDF on and no `typeSchemas` at all has them too); any other meta is handed back as it was, byte for byte.
  const resolved = withRdfFixedDefinitions(withLibraryRefsResolved(meta));
  // Q-772: each type with ancestors or equivalents folded with them, over the RESOLVED map (a `$ref` ancestor contributes its definition).
  const typeSchemas = effectiveTypeSchemas(resolved.typeSchemas, rdfIsOn(resolved));
  if (resolved === meta && typeSchemas === meta.typeSchemas) {
    // The stored object IS its effective meta (no `$ref`, RDF not on, nothing folded): handed back as it is, never frozen, since a config
    // write still edits it.
    EFFECTIVE.add(meta);
    return meta;
  }
  // Frozen, the top and each kind map (copied first, so no object the stored meta holds is frozen): a caller that writes into the
  // effective meta throws, instead of corrupting the one every later read of this schema version is handed.
  const kinds = typeSchemas === undefined ? undefined
    : Object.freeze(Object.fromEntries(Object.entries(typeSchemas).map(([k, m]) => [k, m && Object.freeze({ ...m })]))) as SpaceMeta['typeSchemas'];
  // The copy stands for the same stored types as the fold it is made from: every closure is read from those, never from what a type was handed down (Q-1256).
  if (kinds !== undefined && resolved.typeSchemas !== undefined && typeSchemas !== resolved.typeSchemas) noteStoredForm(kinds, resolved.typeSchemas);
  const effective = Object.freeze({ ...resolved, ...(kinds === undefined ? {} : { typeSchemas: kinds }) });
  EFFECTIVE.add(effective);
  return effective;
}

/** The stored `$ref` types of a meta, each with what it resolves to now: what a memo of the meta is checked against ({@link refsUnchanged}). */
export type HeldLibraryRefs = ReadonlyArray<readonly [TypeSchema, TypeSchema | undefined]>;

/** The `$ref` types `stored` holds, each with the library definition it resolves to now. */
export function libraryRefsOf(stored: SpaceMeta): HeldLibraryRefs {
  const out: Array<readonly [TypeSchema, TypeSchema | undefined]> = [];
  for (const types of Object.values(stored.typeSchemas ?? {})) {
    for (const schema of Object.values(types ?? {}) as TypeSchema[]) if (schema?.$ref) out.push([schema, resolveTypeSchema(schema)]);
  }
  return out;
}

/**
 * Whether every `$ref` a memo was made with still resolves to the same library definition. The one check of a memo of a stored meta (the
 * stamp's, the effective meta's): a library edit of an entry a space links makes both again, and neither can forget to ask.
 */
export function refsUnchanged(held: HeldLibraryRefs): boolean {
  return held.every(([schema, resolved]) => resolveTypeSchema(schema) === resolved);
}

/** Whether `meta` declares a type relation (`subTypeOf`, `equivalentTo`, `disjointWith`) on any type: memoised on the object. */
const DECLARES_RELATION = new WeakMap<object, boolean>();
function declaresRelation(meta: SpaceMeta): boolean {
  const known = DECLARES_RELATION.get(meta);
  if (known !== undefined) return known;
  const declares = Object.values(meta.typeSchemas ?? {}).some(types => Object.values(types ?? {}).some(t => declaredRelationFields(t).length > 0));
  DECLARES_RELATION.set(meta, declares);
  return declares;
}

/**
 * `meta` read as a space with RDF on when its own switch is off and its types declare a relation (refs resolved): an extraction's proposal holds
 * no switch of its own and is NEW text, and a new relation is refused at save while RDF is off, so one it declares is read as RDF on: folded, its
 * endpoints admitting subtypes. A stored version is not read this way: it says its own switch (`versionMetaFor`, Q-1069). Any other meta is
 * handed back as it is.
 */
export function rdfOnWhereRelationsAreDeclared(meta: SpaceMeta): SpaceMeta {
  return !rdfIsOn(meta) && relationDeclarationsOf(meta.typeSchemas).length > 0 ? { ...meta, rdf: { enabled: true } } : meta;
}

/**
 * The guard behind every validator (Q-772): a meta that declares a type relation is judged only as {@link resolveMetaRefs} made it, with
 * each type folded with its ancestors. Handed the stored meta, a validator would hold a `Cat` to `Cat` alone, so it throws instead. A meta
 * with no relation (a plain object a gate or a proposal builds) passes as before.
 */
function assertEffective(meta: SpaceMeta, validator: string): void {
  if (EFFECTIVE.has(meta) || !declaresRelation(meta)) return;
  throw new TypeError(`${validator}: handed a meta that is not effective; take it from resolveMetaRefs`);
}

/** The type closure of an effective meta, memoised on it: what an endpoint admits, and what a type reads as (Q-771) per member. */
const CLOSURES = new WeakMap<object, TypeClosure>();
const NO_CLOSURE: TypeClosure = typeClosure(undefined, false);
/**
 * The type relations of `meta` (an effective meta, from {@link resolveMetaRefs}) as {@link typeClosure} reads them: ancestors, subtypes,
 * equivalents, `readingOf` and disjointness, made once per meta object. A meta that declares no relation answers the empty closure.
 */
export function typeClosureOf(meta: SpaceMeta): TypeClosure {
  if (!declaresRelation(meta)) return NO_CLOSURE;
  const held = CLOSURES.get(meta);
  if (held) return held;
  const made = typeClosure(meta.typeSchemas, rdfIsOn(meta));
  CLOSURES.set(meta, made);
  return made;
}

/**
 * The kinds of `meta` (an effective meta) whose types or labels inherit more than `HIERARCHY_SIZE_MAX` in all (Q-1256): a schema a member sent can, and is
 * kept as it was sent. What they say of one another is not read, so each stands for itself alone. The meta answer and the log both name them from here.
 */
export function kindsNotRead(meta: SpaceMeta): readonly string[] {
  const { tooLarge } = typeClosureOf(meta);
  return labelReadingsOfEdgeTypes(meta.typeSchemas?.edge, meta).tooLarge ? [...tooLarge, 'edge'] : tooLarge;
}

/** `meta` with each `$ref` type resolved from the library (see {@link resolveMetaRefs}). */
function withLibraryRefsResolved(meta: SpaceMeta): SpaceMeta {
  if (!meta.typeSchemas) return meta;

  let changed = false;
  const resolvedTypeSchemas: typeof meta.typeSchemas = {};

  for (const [kt, ktMap] of Object.entries(meta.typeSchemas) as [string, Record<string, TypeSchema>][]) {
    let ktChanged = false;
    const resolvedKtMap: Record<string, TypeSchema> = {};
    for (const [typeName, typeSchema] of Object.entries(ktMap)) {
      if (typeSchema.$ref) {
        const resolved = resolveTypeSchema(typeSchema);
        // Unresolvable ref → stamp _unresolvedRef so validate* functions can surface a violation
        resolvedKtMap[typeName] = resolved ?? { _unresolvedRef: typeSchema.$ref };
        ktChanged = true;
      } else {
        resolvedKtMap[typeName] = typeSchema;
      }
    }
    resolvedTypeSchemas[kt as KnowledgeType] = resolvedKtMap;
    if (ktChanged) changed = true;
  }

  if (!changed) return meta;
  return { ...meta, typeSchemas: resolvedTypeSchemas };
}

/**
 * The same meta with every `$ref` this instance CAN resolve written inline, and the rest left as they were — the form
 * a meta takes when it leaves for a peer (`Q-60`).
 *
 * A schema-library entry is this instance's own and does not travel. So a `$ref` sent as-is reached a member whose
 * library had no such entry, which refused the whole schema (the meta pull) or stored a reference to nothing (a
 * passed round) — seen live: `library:cross-space-reference` reached ythril-home and resolved to nothing, and
 * creating a space with the same schema there was refused 422 until the entry was copied by hand. Differs from
 * `resolveMetaRefs` on purpose: that one is for VALIDATING here and stamps `_unresolvedRef`; this one is for SENDING,
 * and a stamp this instance invented must not become part of another instance's schema.
 */
export function inlineResolvableRefs<M extends Partial<SpaceMeta>>(meta: M, rdf: SpaceMeta['rdf'] = meta?.rdf): M {
  if (!meta?.typeSchemas) return meta;
  // A group namespace names the terms of a space with RDF ON only (review finding 5): for any other space nothing it gives is inlined for a
  // peer or fingerprinted, so a namespace changes neither what a member before 6.6 is sent nor the space's schema. `rdf` is the SPACE's
  // setting, handed in where the meta is a fragment that does not carry it (a round's `pendingMeta`).
  const named = rdf?.enabled === true && !!rdf.base;
  let changed = false;
  const out: Partial<Record<KnowledgeType, Record<string, TypeSchema>>> = {};
  for (const [kt, ktMap] of Object.entries(meta.typeSchemas) as [KnowledgeType, Record<string, TypeSchema> | undefined][]) {
    if (!ktMap) continue;
    out[kt] = {};
    for (const [typeName, schema] of Object.entries(ktMap)) {
      const resolved = schema?.$ref ? resolveTypeSchema(schema, named) : undefined;
      if (resolved) changed = true;
      out[kt]![typeName] = resolved ?? schema;
    }
  }
  return changed ? { ...meta, typeSchemas: out } : meta;
}

// ── Public API ─────────────────────────────────────────────────────────────

/**
 * The view of the record, whatever the caller handed in. The compiler holds every TYPED caller to a `RecordView` (`brain/record-view.ts`,
 * `a-validator-takes-only-a-record-view`); a caller the compiler cannot see — a script, a JavaScript fixture — can still pass a plain
 * object, and it is turned into a view by the same function and never read as it is, so "the title is the entity's name" holds for it too.
 */
const viewOf = (kind: ViewKind, record: RecordView): RecordView => (isRecordView(record) ? record : recordViewOf(kind, record));

/**
 * Does `kind` close its type set in `typeSchemas`: a kind with any declared type admits only those types (its allowlist); a kind with none
 * admits any. The one statement of the rule: each validator below refuses by it, the completeness check asks it, and the version diff
 * (`spaces/schema-diff.ts`) reports a kind whose answer changed between two versions.
 */
export function kindHasAllowlist(typeSchemas: Readonly<Record<string, unknown>> | undefined, kind: string): boolean {
  const declared = typeSchemas?.[kind];
  // Q-769: a fixed definition of an RDF space is no type of the space's OWN: counted, it would close the edge labels of a space that declared
  // none the moment RDF is switched on. It is admitted by construction, as the labels the server writes are.
  return typeof declared === 'object' && declared !== null
    && Object.entries(declared).some(([name, def]) => !isFixedDefinition(kind, name, def));
}

/**
 * Validate an entity write against the space meta schema.
 */
export function validateEntity(meta: SpaceMeta, record: RecordView, instanceWrittenKeys: readonly string[] = []): SchemaViolation[] {
  const entity = viewOf('entity', record);
  const violations: SchemaViolation[] = [];
  if (!meta) return violations;
  assertEffective(meta, 'validateEntity');

  const entitySchemas = meta.typeSchemas?.entity;

  // Entity type allowlist (if any types are defined, entity.type must be one of them)
  if (entity.type && entitySchemas && kindHasAllowlist(meta.typeSchemas, 'entity')) {
    if (!Object.prototype.hasOwnProperty.call(entitySchemas, entity.type)) {
      violations.push(schemaViolation('type_not_allowed', { allowlist: 'entityTypes', allowedValues: Object.keys(entitySchemas) }, { field: 'type', value: entity.type }));
    }
  }

  // Per-type schema (naming pattern + required + property schemas)
  const typeSchema = entity.type ? entitySchemas?.[entity.type] : undefined;

  // Broken $ref check — must come before any further typeSchema access
  violations.push(...checkUnresolvedRef(typeSchema));
  if (typeSchema?._unresolvedRef) return violations;

  /*
   * Naming pattern for the entity's type — THE SECOND PLACE A PATTERN IS RUN, and it has to answer the same
   * way as the first.
   *
   * `Q-7` was fixed in `validateValue` first, and this site would have kept reporting a declined pattern as
   * "does not match naming pattern" — one rule, two implementations, and the weaker one wins silently for
   * whichever collection happens to use it.
   */
  if (entity.title && entity.type && typeSchema?.namingPattern) {
    const outcome = testPattern(typeSchema.namingPattern, entity.title);
    const named = { type: entity.type, pattern: typeSchema.namingPattern };
    if (outcome === 'not-evaluated') {
      violations.push(schemaViolation('naming_pattern_not_evaluated', named, { field: 'name', value: entity.title }));
    } else if (outcome === 'no-match') {
      violations.push(schemaViolation('naming_pattern', named, { field: 'name', value: entity.title }));
    }
  }

  // Required properties + property schemas
  violations.push(...validatePropertiesAgainstSchema(meta, typeSchema, entity.properties, instanceWrittenKeys));

  // F-46: the type's rules and the space's for entities (nothing in `off`).
  violations.push(...evaluateRules(meta, 'entity', entity, typeSchema));

  return violations;
}

/**
 * Validate an edge write against the space meta schema.
 */
/**
 * Edge labels the SERVER itself writes, which an allowlist permits without naming them.
 *
 * Owner's ruling, 2026-08-29: an edge the server writes is subject to the allowlist like any other — but the
 * allowlist should be correct by construction rather than by an operator remembering. Since 2026-08-29
 * `upsertEdge` validates (no caller can reach the collection around it), so without this a space that declared
 * an edge allowlist and did not happen to name `supersedes` would have its contradiction machinery start
 * failing — punishing exactly the operators who took the schema seriously.
 *
 * **Permitted by construction rather than seeded into each space**, which was the other way to read the
 * ruling. Seeding writes the label into new spaces' schemas and leaves every EXISTING space wrong, needing a
 * backfill — the same gap `ensure-query-indexes.ts` already has, where an addition reaches only spaces created
 * afterwards. This form has no migration and no space left behind.
 *
 * It is not an exemption from validation: a server-written edge is still checked against its type schema's
 * `propertySchemas` like any other. Only the LABEL is taken as given, because the label is the server's, not
 * the caller's.
 *
 * Keep this list minimal and keep it here rather than importing from the writers: a value that decides what a
 * schema permits should not be reachable only through the module that happens to write it.
 */
export { SERVER_WRITTEN_EDGE_LABELS };
// The list itself is declared in `reserved-edge-names.ts` (a leaf below this module, so the label-readings memo this validator reads through
// does not import it back): `an-extraction-is-checked-before-anything-is-written` compares that declaration with the harness's copy.

/**
 * What the CALLER resolved about an edge's endpoints, so this function can stay pure and synchronous.
 *
 * Every field is optional and an absent one is NOT a violation. That is the load-bearing rule: this module is
 * imported from `dist` by two gates that call it with plain objects, and `classifyEdgeUpsertAgainst` is reached
 * from paths that legitimately have not looked anything up — the bulk importer may reference a record created
 * earlier in the same payload. Reporting on information the caller did not supply is how a validator becomes
 * something people switch off.
 *
 * STRINGS, never ids and never a database handle. Making this async would break both of those gates, and the
 * only async caller (`classifyEdgeUpsert`) already does a round trip it can widen.
 */
export interface ResolvedEdgeEnds {
  /**
   * The `type` of the entity at `from`.
   *
   * **`null` and `undefined` are different**, and collapsing them is a hole rather than a simplification.
   * `null` means RESOLVED and it has no type, which an `endpoints` list matches with `UNTYPED`; `undefined`
   * means the caller did not look, and is never a violation. Written as one value, every untyped entity slips
   * past every endpoint rule — silently, and worst in the spaces least finished with their typing.
   */
  fromType?: string | null;
  /** The same for `to`. */
  toType?: string | null;
  /**
   * How many OTHER edges already carry this label from this same subject.
   *
   * A count rather than a boolean so the reason can say how many, and named for what it counts: on an update
   * the edge being written is excluded by the caller, because an edge is not its own duplicate.
   */
  otherEdgesFromSubject?: number;
  /** Q-773: how many OTHER edges already carry this label into this same object, for `inverseFunctional`; excluded the same way. */
  otherEdgesToObject?: number;
  /**
   * Q-774: what the identity check found for a `sameAs` or `differentFrom` edge in a space with RDF on, as rows (`identityViolations`,
   * brain/write-plan/identity-checks.ts): the caller walked the identity edges, this only reports them. Absent: not looked.
   */
  identity?: readonly SchemaViolation[];
}

/** `UNTYPED` in an `endpoints` list means an entity with no `type`. */
const UNTYPED = 'UNTYPED';

/**
 * Does `type` satisfy one side of an `endpoints` declaration?
 *
 * `entity:person` and `person` are the same member — the prefix is reserved so the vocabulary can widen if
 * fact or chrono links ever become edges, and accepting it now makes that widening a no-op for anyone already
 * writing it.
 *
 * Q-772: a listed TYPE admits its subtypes and equivalents too (OWL domain and range: every `Cat` is an `Animal`), as `closure` reads them.
 * Only a type-name member is widened: a member of another kind (`edge:<label>`, D-80) is no entity type and is compared as written.
 */
export function endpointAllows(allowed: readonly string[], type: string | null, closure: () => TypeClosure): boolean {
  const wanted = type ?? UNTYPED;
  if (allowed.some(a => withoutEntityPrefix(a) === wanted)) return true;
  if (type === null) return false;
  // A member of another kind (`edge:owns`, D-80) keeps its prefix, so it is never the name of an entity type and never matches an ancestor.
  const c = closure();
  const wider = new Set([...c.ancestorsOf('entity', type), ...c.equivalentsOf('entity', type)]);
  return allowed.some(a => wider.has(withoutEntityPrefix(a)));
}

export function validateEdge(
  meta: SpaceMeta,
  record: RecordView,
  resolved: ResolvedEdgeEnds = {},
  instanceWrittenKeys: readonly string[] = [],
): SchemaViolation[] {
  const edge = viewOf('edge', record);
  const violations: SchemaViolation[] = [];
  if (!meta) return violations;
  assertEffective(meta, 'validateEdge');

  const edgeSchemas = meta.typeSchemas?.edge;

  // Q-765: a declared inverse name is a label of the schema too (the write is stored as the declared edge). Asked only when the label is
  // not a key, so a label the schema names costs no reading.
  const reading = edge.label && edgeSchemas && !SERVER_WRITTEN_EDGE_LABELS.has(edge.label) && !Object.prototype.hasOwnProperty.call(edgeSchemas, edge.label)
    ? labelReadingsOfEdgeTypes(edgeSchemas).of(edge.label) : undefined;
  // Edge label allowlist
  if (edge.label && edgeSchemas && kindHasAllowlist(meta.typeSchemas, 'edge')) {
    if (!SERVER_WRITTEN_EDGE_LABELS.has(edge.label) && !Object.prototype.hasOwnProperty.call(edgeSchemas, edge.label) && reading === undefined) {
      violations.push(schemaViolation('type_not_allowed', { allowlist: 'edgeLabels', allowedValues: Object.keys(edgeSchemas) }, { field: 'label', value: edge.label }));
    }
  }

  /*
   * Q-767: a row STORED under an inverse name (an older peer's, or written before the declaration) is kept as stored and judged as the
   * declared edge: under the stored label's rules, with its ends read from the other side. `resolved` describes the ends as the row stores
   * them (its `from`, its `to`), so the types swap here, once, for every caller; the functional count is the declared subject's
   * (`resolveEdgeEndsOfPage` and the dry run count it there). A write never reaches here under an inverse name: it is normalised first.
   */
  const declaredLabel = declaredLabelOf(reading, edge.label);
  const declaredEnds: ResolvedEdgeEnds = endTypesAsDeclared(resolved, reading?.flipped === true);

  /*
   * The endpoint types and the cardinality, both of which need what the CALLER resolved.
   *
   * Each check is skipped when the information is absent rather than treated as a failure — see
   * `ResolvedEdgeEnds`. The two are reported independently so an operator fixing one end does not have to
   * re-run to discover the other, which is the same reasoning the write path already uses for `from`/`to`
   * existence.
   */
  const labelSchema = declaredLabel ? edgeSchemas?.[declaredLabel] : undefined;
  if (labelSchema) {
    const ends = labelSchema.endpoints;
    const label = declaredLabel ?? '';
    // The declared form first (an inverse name already read as its stored label), then subtype admission by the effective meta's closure.
    const closure = (): TypeClosure => typeClosureOf(meta);
    if (ends?.from && declaredEnds.fromType !== undefined && !endpointAllows(ends.from, declaredEnds.fromType, closure)) {
      violations.push(schemaViolation('endpoint_type', { label, end: 'from', allowedValues: [...ends.from] }, { field: 'fromType', value: declaredEnds.fromType }));
    }
    if (ends?.to && declaredEnds.toType !== undefined && !endpointAllows(ends.to, declaredEnds.toType, closure)) {
      violations.push(schemaViolation('endpoint_type', { label, end: 'to', allowedValues: [...ends.to] }, { field: 'toType', value: declaredEnds.toType }));
    }
    const others = resolved.otherEdgesFromSubject ?? 0;
    if (labelSchema.functional && others > 0) {
      violations.push(schemaViolation('functional', { label, count: others }, { field: 'functional', value: resolved.otherEdgesFromSubject }));
    }
    const into = resolved.otherEdgesToObject ?? 0;
    if (labelSchema.inverseFunctional && into > 0) {
      violations.push(schemaViolation('inverse_functional', { label, count: into }, { field: 'inverseFunctional', value: resolved.otherEdgesToObject }));
    }
    violations.push(...(resolved.identity ?? []));
  }

  const typeSchema = labelSchema;
  violations.push(...checkUnresolvedRef(typeSchema));
  if (!typeSchema?._unresolvedRef) {
    violations.push(...validatePropertiesAgainstSchema(meta, typeSchema, edge.properties, instanceWrittenKeys));
    violations.push(...evaluateRules(meta, 'edge', edge, typeSchema));
  }

  return violations;
}

/**
 * Validate a fact write against the space meta schema.
 *
 * ## The allowlist, and why it took a ruling rather than a bugfix
 *
 * Entities, edges and chrono entries each refuse a type outside the set their space declares. Facts did
 * not — while `types-knowledge.ts` stated the rule for both kinds it covers, and two integration-guide pages
 * said so outright. That reads like a documented-but-unimplemented feature, and it was nearly fixed as one.
 *
 * What stopped it: the absence was PINNED as deliberate, and the CHANGELOG carried a reason. The facts
 * tab's `type` control is free text with suggestions rather than a closed select **because** the server
 * accepted any string — a select would have been "stricter than the API", which is the mirror of the gap that
 * work was closing. Two shipped promises pointing opposite ways is a product decision, not a defect.
 *
 * **Owner ruled A on 2026-08-30:** the keys are the allowlist. The UI argument was a consequence of the gap
 * rather than a reason for it, and it inverts cleanly now the server constrains the type — so the control
 * becomes a select wherever a space declares fact types.
 *
 * ## What it can newly refuse, which is bounded
 *
 * The same condition the other three use: **only when the space declares at least one fact type schema.** A
 * space with no `typeSchemas.fact` is untouched, and a space with one had already been promised this.
 */
export function validateFact(meta: SpaceMeta, record: RecordView, instanceWrittenKeys: readonly string[] = []): SchemaViolation[] {
  const fact = viewOf('fact', record);
  if (!meta) return [];
  assertEffective(meta, 'validateFact');
  const violations: SchemaViolation[] = [];

  const factSchemas = meta.typeSchemas?.fact;

  // Fact type allowlist (if any types are defined, fact.type must be one of them)
  if (fact.type && factSchemas && kindHasAllowlist(meta.typeSchemas, 'fact')) {
    if (!Object.prototype.hasOwnProperty.call(factSchemas, fact.type)) {
      violations.push(schemaViolation('type_not_allowed', { allowlist: 'memoryTypes', allowedValues: Object.keys(factSchemas) }, { field: 'type', value: fact.type }));
    }
  }

  const typeSchema = fact.type ? factSchemas?.[fact.type] : undefined;
  const refViolations = checkUnresolvedRef(typeSchema);
  if (refViolations.length) return [...violations, ...refViolations];
  return [...violations, ...validatePropertiesAgainstSchema(meta, typeSchema, fact.properties, instanceWrittenKeys),
    ...evaluateRules(meta, 'fact', fact, typeSchema)];
}

/**
 * Return the set of allowed chrono type names for a space.
 * If the space defines custom `typeSchemas.chrono` keys, those are the
 * allowed types; otherwise falls back to the 5 built-in global types.
 */
export function getAllowedChronoTypes(meta: SpaceMeta | undefined): Set<string> {
  const customTypes = meta?.typeSchemas?.chrono;
  if (customTypes && Object.keys(customTypes).length > 0) {
    return new Set(Object.keys(customTypes));
  }
  return new Set(['event', 'deadline', 'plan', 'prediction', 'milestone']);
}

/**
 * Validate a chrono write against the space meta schema.
 */
export function validateChrono(meta: SpaceMeta, record: RecordView, instanceWrittenKeys: readonly string[] = []): SchemaViolation[] {
  const chrono = viewOf('chrono', record);
  if (!meta) return [];
  assertEffective(meta, 'validateChrono');
  const violations: SchemaViolation[] = [];

  const chronoSchemas = meta.typeSchemas?.chrono;

  // Chrono type allowlist (if custom types are defined, chrono.type must be one of them)
  if (chrono.type && chronoSchemas && kindHasAllowlist(meta.typeSchemas, 'chrono')) {
    if (!Object.prototype.hasOwnProperty.call(chronoSchemas, chrono.type)) {
      violations.push(schemaViolation('type_not_allowed', { allowlist: 'chronoTypes', allowedValues: Object.keys(chronoSchemas) }, { field: 'type', value: chrono.type }));
    }
  }

  const typeSchema = chrono.type ? chronoSchemas?.[chrono.type] : undefined;
  const refViolations = checkUnresolvedRef(typeSchema);
  if (refViolations.length) return [...violations, ...refViolations];
  return [...violations, ...validatePropertiesAgainstSchema(meta, typeSchema, chrono.properties, instanceWrittenKeys),
    ...evaluateRules(meta, 'chrono', chrono, typeSchema)];
}

/**
 * Ends a caller states it has NOT resolved, with the reason in code: what a site that cannot look anything up hands `violationsOfRecord`
 * or `validateEdge` in place of ends (`endsNotResolved`).
 */
export interface NotResolved extends ResolvedEdgeEnds {
  readonly notResolvedBecause: string;
}

/** What an edge's validation is handed: the ends its caller resolved, or the stated absence of them. */
export type EdgeEnds = ResolvedEdgeEnds | NotResolved;

/**
 * "This site has no ends, and this is why" — the only spelling of an absence the validator's callers are allowed.
 *
 * ## What it prevents
 *
 * `validateEdge` reads an absent end or count as "not looked", so a call that handed it `{}` was silent about `endpoints` and
 * `functional` and read as a clean answer; the arrival recorder was that for as long as it was written. A site that really cannot look
 * (a sample the caller wrote, a proposal between records not written yet) says so here, in a string a reviewer reads at the call, and
 * `every-edge-validation-is-handed-its-ends-or-says-why` holds every call to ends or to this. A blank reason throws: a reason nobody
 * wrote is the `{}` it replaces.
 */
export function endsNotResolved(reason: string): NotResolved {
  if (typeof reason !== 'string' || reason.trim() === '') throw new TypeError('endsNotResolved needs the reason this site has no ends');
  return { notResolvedBecause: reason };
}

/**
 * What `meta` says about `record`, a stored-shaped record of `kind` — the validator of its kind, reached by name, handed the view of the
 * WHOLE record (an edge with no exemption: a record judged as it is, by a reader and not by its writer).
 *
 * The one switch for a caller that holds a record and a kind: the sync arrival recorder and the live schema check each wrote it, and a
 * fifth kind added to one of the two would have been judged by nothing in the other.
 *
 * **An edge needs its ends**, so the fourth argument is required wherever `kind` can be `'edge'`: what the caller resolved (`resolveEdgeEndsOfPage`,
 * `plan-edge.ts`), or `endsNotResolved(reason)`. A kind that cannot be an edge takes none.
 */
export function violationsOfRecord(meta: SpaceMeta, kind: Exclude<ViewKind, 'edge'>, record: object): SchemaViolation[];
export function violationsOfRecord(meta: SpaceMeta, kind: ViewKind, record: object, ends: EdgeEnds): SchemaViolation[];
export function violationsOfRecord(meta: SpaceMeta, kind: ViewKind, record: object, ends?: EdgeEnds): SchemaViolation[] {
  const view = recordViewOf(kind, record);
  switch (kind) {
    case 'entity': return validateEntity(meta, view);
    case 'edge':
      // The overloads keep a typed caller from leaving it out; a caller that is not typed (a gate importing `dist`) gets the throw, not a silent `{}`.
      if (ends === undefined) throw new TypeError('violationsOfRecord: an edge is judged with its resolved ends, or endsNotResolved(reason)');
      return validateEdge(meta, view, ends);
    case 'fact': return validateFact(meta, view);
    case 'chrono': return validateChrono(meta, view);
  }
}

/**
 * The compact summary of a space's declarations an agent reads (`schemaSummary` on `space_meta` and the meta route, Q-775), over the
 * EFFECTIVE meta: each type with its direct parents (`Cat (subTypeOf Animal)`), each edge label with its inverse name and flags, the fixed
 * labels while RDF is on, and the marked properties.
 *
 * `hierarchy` is the one the meta answers as `typeHierarchy` (`hierarchyOf`, `type-reading.ts`), handed in rather than walked here: a second
 * walk of the relations could name parents the answer beside it does not. Required, so a caller cannot leave the parents out unseen.
 *
 * `meta` is read as it is handed in: an effective meta (`getSpaceMeta`, `resolveMetaRefs`). It is never folded again here: the memo is keyed by the
 * STORED meta, so folding an effective one missed it and made every schema version a second time on every meta read (Q-775 review F4).
 */
export function buildSchemaSummary(meta: SpaceMeta, hierarchy: SummaryHierarchy | undefined): string {
  const parts: string[] = [];
  const ts = meta.typeSchemas;
  const typesOf = (kind: 'entity' | 'fact' | 'chrono'): string => Object.keys(ts?.[kind] ?? {}).map(type => {
    const places = hierarchy?.[kind] as Readonly<Record<string, { readonly parents?: readonly string[] }>> | undefined;
    const parents = places?.[type]?.parents ?? [];
    return parents.length > 0 ? `${type} (subTypeOf ${parents.join(', ')})` : type;
  }).join(', ');
  if (ts?.entity && Object.keys(ts.entity).length > 0) {
    parts.push(`Entity types: ${typesOf('entity')}`);
  }
  if (ts?.edge && Object.keys(ts.edge).length > 0) {
    // U5 (Q-765): an inverse name is a label an agent may write and ask for, so it is named beside the label it reads backwards.
    // The server-written labels only: this module is below the link reader (`reserved-edge-names.ts` adds its labels), and a link label
    // named as an inverse never reaches a stored schema through a save door or an arrival.
    const readings = labelReadingsOfEdgeTypes(ts.edge);
    const rdfOn = rdfIsOn(meta);
    const labels = Object.entries(ts.edge).map(([label, def]) => {
      const inverse = readings.inverseNameOf(label);
      const reading = readings.of(label);
      const flags = [rdfOn && isFixedDefinition('edge', label, def) ? 'fixed' : '', inverse !== undefined ? `inverse: ${inverse}` : '',
        reading?.symmetric ? 'symmetric' : '', reading?.transitive ? 'transitive' : '', def?.functional === true ? 'functional' : '',
        reading?.inverseFunctional ? 'inverse-functional' : ''].filter(Boolean);
      return flags.length > 0 ? `${label} (${flags.join(', ')})` : label;
    });
    parts.push(`Edge labels: ${labels.join(', ')}`);
  }
  if (ts?.fact && Object.keys(ts.fact).length > 0) {
    parts.push(`Fact types: ${typesOf('fact')}`);
  }
  if (ts?.chrono && Object.keys(ts.chrono).length > 0) {
    parts.push(`Chrono types: ${typesOf('chrono')}`);
  }
  // Q-991: a marked property, as `Product.label (string, several languages)` or `Product.weight (number, quantity in kg)`, so an agent
  // writes `label@de` and `weight@unit` knowing what they mean. Absent when nothing is marked: an unmarked schema reads as before.
  const marked: string[] = [];
  for (const types of Object.values(ts ?? {})) {
    for (const [type, def] of Object.entries(types ?? {})) {
      for (const [property, ps] of Object.entries(def?.propertySchemas ?? {})) {
        const mark = ps?.carries;
        if (!mark) continue;
        const what = mark.kind === 'quantity' ? `quantity in ${mark.unit}` : 'several languages';
        marked.push(`${type}.${property} (${ps.type ? `${ps.type}, ` : ''}${what})`);
      }
    }
  }
  if (marked.length > 0) {
    parts.push(`Marked properties: ${marked.join(', ')}; write a language as <property>@<language tag>, a unit as <property>@unit.`);
  }
  // `meta.tagSuggestions` used to be summarised here. Retired in #365 — one editable list applying to
  // every type in the space, so it steered what agents tagged with while being easy to set once and
  // forget — and REMOVED from every surface in 3.0.
  //
  // A value already in config.json is still left untouched rather than deleted. The meta merge reads
  // an absent field as "not stated", so nothing rewrites it away; it is simply inert, and no request
  // can put a new one there.
  // No closing line sending the reader to `space_meta`: the summary is part of that answer (Q-775 review S2).
  return parts.join('\n');
}

// ── Internal helpers ───────────────────────────────────────────────────────

/**
 * Emit a violation when the resolved TypeSchema carries an `_unresolvedRef` marker,
 * meaning the `$ref` pointed to a library entry that no longer exists.
 * Returns an empty array when the schema is fine.
 */
function checkUnresolvedRef(typeSchema: TypeSchema | undefined): SchemaViolation[] {
  if (!typeSchema?._unresolvedRef) return [];
  const entry = libraryEntryNameOf(typeSchema._unresolvedRef) ?? typeSchema._unresolvedRef;
  // A type below an ancestor that does not resolve is held to the same violation, naming the ancestor.
  const by = inheritedFromOf(typeSchema)?.['_unresolvedRef'];
  return [schemaViolation('ref_unresolved', { entry }, { field: '$ref', value: typeSchema._unresolvedRef, ...(by ? { inheritedFrom: by } : {}) })];
}

/**
 * Validate required properties and property value schemas against a TypeSchema.
 * Returns an empty array when typeSchema is undefined (no constraints).
 */
/**
 * Fill in properties the caller omitted, from the type schema's declared defaults.
 *
 * ## Why this exists at all
 *
 * `PropertySchema.default` was declared in the interface, documented in the integration guide, and editable in
 * the settings UI — and **read by nothing in the entire server**. An operator could set it, save it, and it did
 * nothing, for ever, with no hint that it had not taken. Owner, 2026-08-29: *"thats not a decicion, thats a
 * bugfix"* — the product already promised the behaviour, so the only question was where to put it.
 *
 * ## Applied on INSERT, not on update, and that is deliberate
 *
 * "On write when the property is absent" reads either way, and one reading is dangerous: on an update, a
 * property the caller has just removed with `deleteFields` is *absent*, so filling it from the default would
 * resurrect what somebody deliberately deleted. Silently undoing a deletion is worse than a default that does
 * not apply, so a default seeds a record when it is created and never fights an edit afterwards.
 *
 * ## It runs BEFORE validation, which is the whole point
 *
 * A property that is `required` and has a `default` must not be a violation — the default is what satisfies the
 * requirement. Running this after validation would refuse writes the schema was designed to accept.
 */
export function applyPropertyDefaults(
  typeSchema: TypeSchema | undefined,
  properties: Record<string, string | number | boolean> | undefined,
): Record<string, string | number | boolean> | undefined {
  const declared = typeSchema?.propertySchemas;
  if (!declared) return properties;

  const withDefaults = { ...(properties ?? {}) };
  let filled = false;
  for (const [key, schema] of Object.entries(declared)) {
    if (schema.default === undefined) continue;
    if (withDefaults[key] !== undefined) continue;   // the caller said something; never override it
    // A quantity's default is in its usual unit (Q-994): never filled beside a unit the caller wrote, where it would read as that unit.
    if (schema.carries?.kind === 'quantity' && withDefaults[`${key}@unit`] !== undefined) continue;
    withDefaults[key] = schema.default;
    filled = true;
  }
  // Returning the original when nothing was filled keeps `undefined` meaning "no properties at all", which
  // several write paths distinguish from an empty object.
  return filled ? withDefaults : properties;
}

/** A package companion row as a violation row, per code so each code's params are checked against this table's. */
function violationOfCompanionRow(r: CompanionViolation, value: unknown): SchemaViolation {
  const at = { field: r.field, value };
  switch (r.code) {
    case 'language_tag_invalid': return schemaViolation(r.code, r.params, at);
    case 'companion_kind_mismatch': return schemaViolation(r.code, r.params, at);
    case 'language_repeated': return schemaViolation(r.code, r.params, at);
    case 'unit_unknown': return schemaViolation(r.code, r.params, at);
    case 'unit_not_convertible': return schemaViolation(r.code, r.params, at);
  }
}

/**
 * The companion rows of a record under its type (Q-993): every key that breaks the naming rule (a bad tag, a companion of the wrong kind,
 * two keys of one language), every unit companion of a marked quantity that is no UCUM code (`unit_unknown`) or not of the usual unit's
 * kind (`unit_not_convertible`), and a language companion's value judged by the plain property's `type` (its `enum` and `pattern` stay on
 * the plain value).
 *
 * The order is the answer's and never changes: the naming rule's issues first (by key), then each marked property in the record's order,
 * its language values or its unit (`companion-violations-truth-table.test.js` holds it unsorted). Which row goes on which key is the
 * package's (`companionViolations`, Q-1004; the record drawer reads the same rows before Save); each row is built again here by the one
 * constructor, so its sentence is this table's and the value the row points at is the record's own.
 *
 * Every row here is of a code the table marks `refusedInEveryMode`, except a companion value's `type` row, which is mode-dependent exactly
 * as the plain value's is. Each sentence is the schema package's own (the renderers the naming module and the converter call), so the row a
 * door answers and the sentence the drawer shows cannot differ.
 *
 * Only the rows: a quantity's value in its usual unit (`minimum`/`maximum`) is `quantitiesInUsualUnit`'s, asked where a bound needs it. A UCUM
 * table that cannot load is the instance's fault and propagates from a unit's own row (`readUcum`): a write is refused, never stored unjudged.
 */
function companionRows(typeSchema: TypeSchema, props: Readonly<Record<string, unknown>>): SchemaViolation[] {
  const unitCodes: readonly string[] = ['unit_unknown', 'unit_not_convertible'];
  const all = companionViolations(props, typeSchema);
  const rows: SchemaViolation[] = all.filter(r => !unitCodes.includes(r.code)).map(r => violationOfCompanionRow(r, ownValue(props, r.key)));
  for (const [property, found] of companionsOf(props, typeSchema).byProperty) {
    const schema = typeSchema.propertySchemas?.[property];
    if (schema?.carries?.kind === 'quantity' && found.unit) {
      // The unit's own row, in the place its property holds.
      const key = found.unit.key;
      rows.push(...all.filter(r => unitCodes.includes(r.code) && r.key === key).map(r => violationOfCompanionRow(r, ownValue(props, r.key))));
      continue;
    }
    // A language companion's value, judged by the plain property's `type` (its `enum` and `pattern` stay on the plain value): the value rule's.
    if (schema?.carries?.kind !== 'languages' || !schema.type) continue;
    for (const { key, value } of found.languages.values()) {
      if (value === undefined || value === null) continue;
      rows.push(...validateValue(`properties.${key}`, value, { type: schema.type }));
    }
  }
  return rows;
}

function validatePropertiesAgainstSchema(
  meta: SpaceMeta | undefined,
  typeSchema: TypeSchema | undefined,
  properties: Readonly<Record<string, unknown>> | undefined,
  instanceWrittenKeys: readonly string[],
): SchemaViolation[] {
  if (!typeSchema?.propertySchemas) return [];
  const violations: SchemaViolation[] = [];
  const props = properties ?? {};
  const marked = Object.values(typeSchema.propertySchemas).some(ps => ps?.carries !== undefined);
  const companions = marked ? companionRows(typeSchema, props) : undefined;
  // The quantities in their usual unit, read once and only when a bound compares one.
  let usual: Map<string, number> | undefined;
  const usualUnitOf = (): Map<string, number> => (usual ??= new Map(Object.entries(quantitiesInUsualUnit(typeSchema, props).converted)));
  const inherited = inheritedFromOf(typeSchema);

  for (const [key, schema] of Object.entries(typeSchema.propertySchemas)) {
    // An own property's value (`ownValue`): a key named like something on `Object.prototype` is not on a record because the prototype has it.
    const val = ownValue(props, key);

    // Required check (inline flag on PropertySchema)
    if (schema.required) {
      if (val === undefined || val === null || val === '') {
        // Q-772: a requirement the type inherits names the ancestor that makes it, so a `Cat` refused for `legs` reads "required by Animal".
        // Per constraint: the type that makes the requirement, never the first declarer of the property.
        const by = inherited?.[`${key}.required`];
        violations.push(schemaViolation('required', { missingProperty: key }, { field: `properties.${key}`, value: val ?? null, ...(by ? { inheritedFrom: by } : {}) }));
        continue; // skip further checks for missing required field
      }
    }

    if (val === undefined || val === null) continue; // not present, no further checks

    if (schema.carries?.kind === 'quantity' && companions && (schema.minimum !== undefined || schema.maximum !== undefined)) {
      // A quantity's bounds are in its usual unit (Q-993): compared with the value in that unit, the row keeping the stored number. No value
      // in the usual unit (a unit that does not convert) is no comparison: that unit's own row is already there.
      const { minimum, maximum, ...rest } = schema;
      violations.push(...validateValue(`properties.${key}`, val, rest));
      const inUsual = usualUnitOf().get(key);
      if (inUsual !== undefined && typeof val === 'number') {
        if (minimum !== undefined && inUsual < minimum) violations.push(schemaViolation('minimum', { comparison: '>=', limit: minimum }, { field: `properties.${key}`, value: val }));
        if (maximum !== undefined && inUsual > maximum) violations.push(schemaViolation('maximum', { comparison: '<=', limit: maximum }, { field: `properties.${key}`, value: val }));
      }
      continue;
    }
    violations.push(...validateValue(`properties.${key}`, val, schema));
    // A pattern is a conjunction over the type and its ancestors (the fold keeps each beyond the nearest's): every one must match.
    for (const pattern of alsoPatternsOf(schema)) violations.push(...validateValue(`properties.${key}`, val, { pattern }));
  }
  if (companions) violations.push(...companions);

  /*
   * A key the type does not declare (`Q-93`). A type that declares AT LEAST ONE property is a closed list: until this rule the loop
   * above judged the DECLARED keys' values and nothing else, so a strict space refused a wrong value for `status` and stored
   * `statuz: 'x'` beside it without a word — while the schema editor promised the opposite. A type that declares none (absent
   * `propertySchemas`, or `{}`) is OPEN, on both doors: an empty list is not a closed one, or every type created from the editor
   * would refuse every property.
   *
   * **Own keys, both ways.** The declared list is `Object.keys` and a record's keys are its own: a key named `constructor` is
   * undeclared on a type that does not own that property, however the prototype answers. A null or absent value is an absent key.
   * One row per key, whatever its value holds — a nested value is the key's, not a row per leaf. Whether the write ADDED the key is not
   * decided here: the classifier asks (P-6), and a key already stored is never the write's fault.
   */
  const declared = Object.keys(typeSchema.propertySchemas);
  if (judgesKeys(meta) && declared.length > 0) {
    const declaredSet = new Set(declared);
    const exempt = new Set(instanceWrittenKeys);
    let shown: string[] | undefined;
    for (const key of Object.keys(props)) {
      if (declaredSet.has(key) || exempt.has(key)) continue;
      // A companion of a marked property is the naming rule's (Q-993): a valid one is part of its property, a broken one has its own row
      // above. Never two rows for one key; an unmarked `label@de` is an ordinary key and stays judged here.
      if (marked && companionOf(key, typeSchema).kind !== 'value') continue;
      const value = props[key];
      if (value === undefined || value === null) continue;
      // A key the caller chose is quoted through the one bounded renderer, as every other name a refusal says (R6-11).
      const named = peerText(key, { max: NAME_QUOTED });
      // A type can declare hundreds, and every undeclared key of a record repeats the list: bounded, with the rest COUNTED.
      shown ??= boundedNames(declared.slice().sort());
      violations.push(schemaViolation('additional_properties', { additionalProperty: named }, { field: `properties.${named}`, value, declared: shown }));
    }
  }

  return violations;
}

/**
 * Validate a single value against a PropertySchema.
 */
function validateValue(field: string, value: unknown, schema: PropertySchema): SchemaViolation[] {
  const violations: SchemaViolation[] = [];

  // Type check — 'date' is stored as ISO string, so validate as string
  if (schema.type) {
    const expectedJsType = schema.type === 'date' ? 'string' : schema.type;
    if (typeof value !== expectedJsType) {
      violations.push(schemaViolation('type', { type: schema.type, got: typeof value }, { field, value }));
      return violations; // no point checking further if type is wrong
    }
  }

  // Enum check
  if (schema.enum && schema.enum.length > 0) {
    if (!schema.enum.includes(value as string | number | boolean)) {
      // Each value as the sentence says it (`join` writes a value as `String` does), so the list and the sentence say the same.
      violations.push(schemaViolation('enum', { allowedValues: schema.enum.map(v => String(v)) }, { field, value }));
    }
  }

  // Numeric range
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      violations.push(schemaViolation('minimum', { comparison: '>=', limit: schema.minimum }, { field, value }));
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      violations.push(schemaViolation('maximum', { comparison: '<=', limit: schema.maximum }, { field, value }));
    }
  }

  // String pattern (also applies to 'date' values stored as strings)
  if (typeof value === 'string' && schema.pattern) {
    /*
     * THREE outcomes, not two, and collapsing the first two into "does not match" was `Q-7`.
     *
     * A pattern the instance declines to run — too long, or a backtracking risk — used to report exactly what
     * a genuinely non-matching value reports. Every record of that type was then rejected, permanently, with
     * an error naming the operator's DATA while the cause was a schema that had never been applied.
     *
     * Saving such a pattern is now refused (`SchemaPatternZ` in `spaces/body-schemas.ts`), so this path is
     * for schemas stored before that existed. It stays honest about them rather than assuming they cannot
     * occur.
     */
    const outcome = testPattern(schema.pattern, value);
    if (outcome === 'not-evaluated') {
      violations.push(schemaViolation('pattern_not_evaluated', { pattern: schema.pattern }, { field, value }));
    } else if (outcome === 'no-match') {
      violations.push(schemaViolation('pattern', { pattern: schema.pattern }, { field, value }));
    }
  }

  return violations;
}

/**
 * Test a pattern against a value, distinguishing "did not match" from "was never run".
 *
 * The protections are unchanged and deliberately kept — a length cap on both sides, and a structural check
 * for the backtracking shapes (`hasReDoSRisk`, shared via `util/redos.ts`) — because a stored schema must not
 * be able to hang the server on a hostile value.
 *
 * **What changed is the ANSWER, and that was the whole of `Q-7`.** Returning `false` for a pattern that was
 * declined said the same thing as returning `false` for a value that failed it, so a schema which could never
 * be applied looked exactly like data that was wrong. Three outcomes make the two separable by the caller,
 * and by the operator reading the violation.
 */
type PatternOutcome = 'match' | 'no-match' | 'not-evaluated';

function testPattern(pattern: string, value: string): PatternOutcome {
  // The pattern counted as the body that saved it counts (`SchemaPatternZ`): one the save took is never declined here for its length.
  if (overCodePoints(pattern, MAX_PATTERN_LENGTH) || value.length > LONGEST_CHECKED_STRING) return 'not-evaluated';
  if (hasReDoSRisk(pattern)) return 'not-evaluated';
  try {
    return new RegExp(pattern).test(value) ? 'match' : 'no-match';
  } catch {
    // An invalid regex is a broken schema, not a failing value, and it is reported the same way.
    return 'not-evaluated';
  }
}

/**
 * Look up the meta block for a space from config, with library refs resolved. Returns undefined if none.
 *
 * Lived in `api/brain/_shared.ts` until the upsert-validation fix, which needed it from `brain/bulk.ts`.
 * `brain/` does not import `api/` — a layering worth keeping — and this function is not an HTTP concern:
 * it reads config and resolves schema refs, both of which live here. `_shared.ts` re-exports it, so no
 * route changed.
 */
export function getSpaceMeta(spaceId: string): SpaceMeta | undefined {
  const cfg = getConfig();
  const meta = cfg.spaces.find(s => s.id === spaceId)?.meta;
  if (!meta) return undefined;
  return resolveMetaRefs(meta);
}

/**
 * Apply schema validation to a write operation: the one verdict.
 *
 * - `strict`: blocked when any row is there but one that never refuses (`neverRefuses`: a check that was not made); every row is a warning.
 * - `warn`: blocked only by a row of the every-mode class; every row is a warning.
 * - `off` (or no mode, or no meta): blocked only by a row of the every-mode class; only those rows are warnings.
 *
 * The every-mode class (`refusedInEveryMode`, Q-993) is a companion key of a marked property that breaks the naming rule: a bad tag, a
 * companion of the wrong kind, two keys of one language, a unit that is no code or does not convert. Such a key is refused on every door
 * whatever the mode, or an `off` space would store at its doors what the drawer refuses and what a strict space refuses as nonsense; the
 * arrival recorder reads only `warnings`, so an arrival is recorded and never refused.
 *
 * One definition, because the alternative is each write path deciding for itself what a mode means.
 */
export function applyValidation(
  meta: SpaceMeta | undefined,
  violations: SchemaViolation[],
): { blocked: boolean; warnings: SchemaViolation[] } {
  if (violations.length === 0) return { blocked: false, warnings: [] };
  // A row that says a check was NOT made (`neverRefuses`, Q-774) is a warning in strict too, never a refusal: strict blocks on the others.
  if (validationRefuses(meta)) return { blocked: violations.some(v => !neverRefuses(v.code)), warnings: violations };
  const everyMode = violations.filter(v => refusedInEveryMode(v.code));
  if (judgesKeys(meta)) return { blocked: everyMode.length > 0, warnings: violations };
  return { blocked: everyMode.length > 0, warnings: everyMode };
}

/** Whether any type of any kind of `meta` marks a property (`carries`). Memoised on the meta object. */
const MARKS = new WeakMap<object, boolean>();
function marksAnyProperty(meta: SpaceMeta): boolean {
  const known = MARKS.get(meta);
  if (known !== undefined) return known;
  const marks = Object.values(meta.typeSchemas ?? {}).some(types => Object.values(types ?? {})
    .some(t => Object.values((t as TypeSchema | undefined)?.propertySchemas ?? {}).some(ps => ps?.carries !== undefined)));
  MARKS.set(meta, marks);
  return marks;
}

/**
 * Whether an arrival into a space of `meta` can have anything to record (Q-993, D3): a space that judges keys (`warn`, `strict`), or one
 * that marks a property, where a companion row is recorded in every mode as its doors refuse it in every mode. The arrival recorder's
 * guard: an `off` space without marks reads nothing, as before.
 */
export function surfacesOnArrival(meta: SpaceMeta | undefined): boolean {
  if (!meta) return false;
  return judgesKeys(meta) || marksAnyProperty(meta);
}
