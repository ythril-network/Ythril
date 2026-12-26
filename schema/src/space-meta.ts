/**
 * The space meta body and the type-schema bodies it holds, and the parses that read them — the one validator of a space schema.
 *
 * ## Why they are in this package
 *
 * They were `server/src/spaces/body-schemas.ts`, which still holds the request bodies of the space ROUTES (create, update, rename,
 * delete, the dupe rules) and re-exports everything here, so every server module that imported them still does. What moved is what an
 * app that WRITES a schema needs: the vocabulary, the bodies, and `parseSpaceMeta` / `parseTypeSchema`, which mint the only value a
 * store accepts. With them in a package, an app runs Ythril's own validator in its CI instead of a hand-made mirror of it, and the
 * server and the app cannot disagree about what a schema is.
 *
 * Nothing in here reads an instance: the schema library a `$ref` names is handed in (`library.ts`), and the CEL rule checks need only
 * the engine (`rules.ts`).
 *
 * ## What is deliberate in here
 *
 * **Every body here is `.strict()`, and that took an owner ruling.** An unlisted key is REJECTED, not ignored: a typo such as
 * `validationMdoe` must never be answered with a 200 that silently dropped it. A field added to a body without being listed is a 400
 * for the field the type now declares, which is the right failure; the server's `space-bodies-are-strict.test.js` derives the list of
 * bodies from the server's re-export and from this file, so a body added later without `.strict()` fails the build.
 */
import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { MERGE_FNS, KNOWLEDGE_TYPES, DATE_PASSED_VALUES, type KnowledgeType, type SpaceMeta, type TypeSchema } from './vocabulary.js';
import { takeBackLibraryDefinition, currentSchemaLibrary, type SchemaLibraryEntryLike } from './library.js';
import { SPACE_PURPOSE_MAX, SCHEMA_DESCRIPTION_MAX, PROPERTY_DESCRIPTION_MAX } from './limits.js';
import { hasReDoSRisk, REDOS_REFUSAL } from './redos.js';
import { isObjectInternalKey } from './object-internal-keys.js';
import {
  labelDeclarationIssues, declarationPlace, placesToDrop, introducedHierarchyFields, HIERARCHY_SETTLED_REASONS, NOT_A_LAYERS_LABEL_REASONS, LABEL_HIERARCHY_FIELDS,
  type LabelDeclarationIssue,
} from './schema-closure.js';
import { typeRelationIssues, withoutContradictoryRelations, entityAncestorsIn, RELATION_KINDS } from './type-closure.js';
import { RDF_TYPE_RELATION_FIELDS } from './rdf-fixed-definitions.js';
import { NAME_QUOTED, peerText, refusalOfParse, type ParseIssueLike, type ParseRefusal } from './text.js';
import { META_FIELD_KINDS, MAX_UNKNOWN_NAMES, PER_TYPE_META_FIELD, boundedNames } from './meta-fields.js';
import { isPlainObject, setOwn } from './plain-object.js';
import { libraryEntryNameOf } from './library-ref-name.js';
import { SCHEMA_FINGERPRINT_FIELD } from './schema-fingerprint.js';
import { IriZ, BaseIriZ, NamespaceIriZ, RDF_BASE_EPOCH_MAX } from './iri.js';
import { declaredCompanionClashes } from './companion-keys.js';
import { readUcum, UCUM_CODE_MAX } from './ucum.js';
// The shipped UCUM table is the default `readUcum` reads a mark's unit in, whichever entry loaded this module.
import './ucum-default.js';
import {
  TypeRuleZ, SpaceRuleZ, MAX_RULES_PER_TYPE, MAX_RULES_PER_SPACE, ruleMapIssues, typeRuleIssues, spaceRuleIssues, applicableRuleIssues,
  readingStoredRules, type RuleIssue,
} from './rules.js';

// ── Zod schema for PropertySchema ──────────────────────────────────────────
/**
 * One property's constraints, as a space's type schema declares them.
 *
 * `mergeFn` is refined against `type` rather than accepted freely: an `avg` on a string is not a merge strategy,
 * it is a silent no-op at merge time.
 */
/**
 * A regex a schema may store — refused here if the instance would decline to RUN it.
 *
 * `Q-7`. `safeRegexTest` will not evaluate a pattern with a quantified group containing a quantifier, and it
 * signals that by returning `false` — indistinguishable from "the value does not match". Accepted at save
 * time, such a pattern rejects EVERY record of its type for ever, with an error naming the value. So the
 * refusal belongs here, where the author is standing and can fix it.
 *
 * ONE definition, used by `propertySchemas.*.pattern` and by `namingPattern`. Written twice, the second copy
 * is the one that gets forgotten — and a schema is only as safe as the weaker of its two pattern fields.
 */
const SchemaPatternZ = z.string().max(500).refine(p => !hasReDoSRisk(p), { message: REDOS_REFUSAL });

/** The longest type name a schema may declare: the per-type maps' key bound, read by every door that takes a type name (Q-744). */
export const TYPE_NAME_MAX = 200;
/** A type name by its length: 1 to {@link TYPE_NAME_MAX} characters (code points: most emoji are one). Every check of that length asks this, so no two count differently. */
export const TypeNameZ = z.string().min(1).max(TYPE_NAME_MAX);

/** The most earlier names one type or property keeps in `renamedFrom` (Q-1009): a further rename keeps the newest and drops the oldest. */
export const RENAMED_FROM_MAX = 20;
/**
 * Q-1009: the earlier names of a type or a property, newest first. The server writes it from a schema write's rename steps (`renamed-from.ts`),
 * so a version text says a name was renamed and a diff of two versions names the rename instead of a removal and an addition. Each name is
 * bounded as a type name is (`TypeNameZ`, declared above so it is set when this runs).
 */
const RenamedFromZ = z.array(TypeNameZ).max(RENAMED_FROM_MAX);

export const PropertySchemaZ = z.object({
  /*
   * `F-24` step one. Free text, never parsed, bounded so a note cannot become a payload: 2000 for a
   * property and 4000 for a type below, matching the space `purpose` it is the smaller sibling of.
   * `.strict()` here means an unlisted key is REJECTED, so without this line a caller sending one
   * would get a 400 for a field the type declares.
   */
  description: z.string().max(PROPERTY_DESCRIPTION_MAX).optional(),
  type: z.enum(['string', 'number', 'boolean', 'date']).optional(),
  enum: z.array(z.union([z.string(), z.number(), z.boolean()])).optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  pattern: SchemaPatternZ.optional(),
  mergeFn: z.enum(MERGE_FNS).optional(),
  required: z.boolean().optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  // Q-748: the property's address in an RDF export; absent, the space's vocab names it.
  iri: IriZ.optional(),
  // Q-1009: the property's earlier names, newest first (RenamedFromZ).
  renamedFrom: RenamedFromZ.optional(),
  // Q-991: text in several languages, or a quantity in a usual UCUM unit; held to `type` and to the converter below, beside `mergeFn`.
  carries: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('languages') }).strict(),
    z.object({ kind: z.literal('quantity'), unit: z.string().min(1).max(UCUM_CODE_MAX) }).strict(),
  ]).optional(),
}).strict().superRefine((data, ctx) => {
  const mark = data.carries;
  if (mark === undefined) return;
  if (mark.kind === 'languages') {
    if (data.type !== undefined && data.type !== 'string') {
      ctx.addIssue({ code: 'custom', path: ['carries'], message: 'a property that carries languages must be of type string' });
    }
    return;
  }
  if (data.type !== 'number') ctx.addIssue({ code: 'custom', path: ['carries'], message: 'a quantity must be of type number' });
  // The converter's own reading and sentence (with its suggestion), never a second list of units here.
  const unit = readUcum(mark.unit);
  if ('refused' in unit) ctx.addIssue({ code: 'custom', path: ['carries', 'unit'], message: unit.sentence });
}).refine(data => {
  if (!data.mergeFn) return true;
  const numericFns = new Set(['avg', 'min', 'max', 'sum']);
  const booleanFns = new Set(['and', 'or', 'xor']);
  if (data.type === 'number') return numericFns.has(data.mergeFn);
  if (data.type === 'boolean') return booleanFns.has(data.mergeFn);
  // mergeFn requires a compatible type declaration
  if (data.type === 'string' || data.type === 'date') return false;
  // No type declared but mergeFn given — allow if the fn could be valid for some type
  return numericFns.has(data.mergeFn) || booleanFns.has(data.mergeFn);
}, {
  message: 'mergeFn is incompatible with the declared type (numeric fns require type "number", boolean fns require type "boolean")',
});

/**
 * One member of an `endpoints` list: an entity type name, or the explicit `UNTYPED` bucket.
 *
 * The `entity:` prefix is accepted and means the same as a bare name. It exists so the vocabulary can widen if
 * fact or chrono links ever become edges — and any OTHER knowledge-type prefix is refused with a message that
 * says why, rather than being read as a type name that happens to contain a colon.
 *
 * Refusing rather than stripping matters here: the object is `.strict()`, so a caller who writes
 * `fact:note` today gets told the grammar is reserved instead of silently declaring an entity type called
 * "fact:note" that nothing will ever match.
 */
/** How many types one relation field may name. */
export const TYPE_RELATION_TARGETS_MAX = 32;

/**
 * Q-770: one relation field (`subTypeOf`, `equivalentTo`, `disjointWith`): type keys of the same kind, each once, none naming an object's
 * internals (the closure walks them as map keys).
 */
const TypeRelationListZ = z.array(
  TypeNameZ.refine(n => !isObjectInternalKey(n), { message: 'a type relation may not name an object\'s internals' }),
).min(1).max(TYPE_RELATION_TARGETS_MAX).refine(list => new Set(list).size === list.length, { message: 'a type relation names each type once' })
  // A set of types, so its ORDER says nothing and is not kept: stored in code-unit order, the order the RDF export writes
  // and the import reads, so the schema a member exports reads back as the one it holds, and two members that declare one set hold one text.
  .transform(list => [...list].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));

export const EndpointMemberZ = z.string().min(1).max(200).refine(
  (v) => {
    const colon = v.indexOf(':');
    if (colon < 0) return true;
    return v.slice(0, colon) === 'entity';
  },
  {
    message: 'an endpoints member is an entity type name, optionally written "entity:<type>". Other knowledge-type '
      + 'prefixes (fact:, chrono:, edge:) are reserved for when those records can be edge endpoints, and are '
      + 'refused now so they cannot be read as type names later. Use "UNTYPED" for entities with no type.',
  },
);

/**
 * A map the caller names by key — the types under a knowledge type, the properties under a type, the rules under a space — refused when
 * a key names an object's INTERNALS (`z.preprocess(refuseInternalKeys, z.record(...))`).
 *
 * `out[key] = value` with such a key does not add a key: it replaces the prototype of the object being built, so a type
 * called by one of those names was accepted by the body and then silently NOT STORED, and a library `$ref` comparison and the merges
 * below it all read an object whose shape the caller chose. The body is the one place every door's schema passes, so the refusal is
 * here (`object-internal-keys.ts` answers the question).
 *
 * It runs on the INPUT, before the record is read, and that is the point: zod's record parser skips the prototype key without handing it
 * to the key schema, so a refinement on the key would never see the one name that matters most.
 */
const refuseInternalKeys = (value: unknown, ctx: { addIssue(issue: { code: 'custom'; message: string; input?: unknown }): void }): unknown => {
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).some(isObjectInternalKey)) {
    ctx.addIssue({
      code: 'custom',
      input: value,
      message: 'a type, a property or a rule cannot be named after an object\'s internals (the prototype, the constructor): it would reach the object instead of holding a definition',
    });
    return z.NEVER;
  }
  return value;
};

/**
 * A `rules` map (F-46) — a type's own (`TypeRuleZ`) or the space's (`SpaceRuleZ`), at most `max` of them — whose SHAPE is judged here:
 * the count, each name and each entry, by `ruleMapIssues` in `spaces/schema-rules.ts`, the module that also holds the limits. Whether
 * each rule is one the instance can APPLY is judged where its kind is known (`TypeSchemasZ` and `SpaceMetaBody` below).
 *
 * The entries are refused as refinement issues rather than by an inner object schema, and that is deliberate: a type body is a union
 * (a `$ref` or an inline definition), and an inner failure inside the inline branch is reported as "no branch matched" with the `$ref`
 * branch's "unrecognized keys" beside it — a refusal of a rule that names every field of the type but the rule. A rule NAMED like an
 * object's internals is refused on the input, as a type or a property is.
 */
function rulesMapOf<R extends z.ZodType>(ruleZ: R, max: number) {
  // Typed as the map it admits: every entry it lets through is one `ruleZ` accepted.
  return z.preprocess(refuseInternalKeys, z.record(z.string(), z.unknown()).superRefine((map, ctx) => {
    for (const issue of ruleMapIssues(map, ruleZ, max)) ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
  })) as unknown as z.ZodType<Record<string, z.output<R>>>;
}

const quoteName = (name: string): string => peerText(name, { max: NAME_QUOTED });

/**
 * A type's properties, refused where one is declared under a name that reads as a companion of a marked property (`label@de` beside a
 * `label` in several languages, `weight@unit` beside a quantity `weight`, Q-991): the schema would then say two things about one key.
 * Which names those are is the naming module's one rule (`declaredCompanionClashes`), so the editor and every door say it alike and no
 * second spelling of the cut at `@` lives here.
 */
function refuseDeclaredCompanions(props: Record<string, z.output<typeof PropertySchemaZ>>, ctx: z.RefinementCtx): void {
  for (const { declared, marked } of declaredCompanionClashes({ propertySchemas: props })) {
    const of = quoteName(marked);
    const reason = props[marked]?.carries?.kind === 'quantity'
      ? `which is a quantity: its name would be read as a companion of ${of}.`
      : `which carries languages: its name would be read as a language of ${of}.`;
    ctx.addIssue({ code: 'custom', path: [declared], message: `property "${quoteName(declared)}" cannot be declared beside "${of}", ${reason}` });
  }
}

/*
 * EVERY write of a type schema parses through here — the space meta PATCH and `schema_update`, `PUT .../schema`, the
 * single-type PUT, space creation, the dry-run, a peer's replicated meta, a passed round, the library (`parseSpaceMeta`,
 * `parseTypeSchema` below mint the only value a store accepts) — so the preprocess below is the one place a
 * library type's round trip is handled (`Q-168`). The meta returns a library type as `{ $ref, ...definition }`; the
 * preprocess takes that back to `{ $ref }` when the definition is the entry's, and refuses it, naming the fields,
 * when it was edited. It runs BEFORE the strict union because the strict union is what refused the round trip. See
 * `library-ref-expansion.ts`.
 */
export const TypeSchemaZ = z.preprocess(takeBackLibraryDefinition, z.union([
  // Reference to a schema library entry
  z.object({
    $ref: z.string().regex(/^library:[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/, '$ref must be in format "library:<name>"'),
  }).strict(),
  // Inline schema definition
  z.object({
    description: z.string().max(SCHEMA_DESCRIPTION_MAX).optional(),
    namingPattern: SchemaPatternZ.optional(),
    propertySchemas: z.preprocess(refuseInternalKeys, z.record(z.string().min(1).max(200), PropertySchemaZ).superRefine(refuseDeclaredCompanions)).optional(),
    // The schema tier of record > schema > space. `.strict()` above means an unlisted key is REJECTED, so
    // without this the field would be stripped from every PATCH and the feature would silently not exist.
    retention: z.object({
      days: z.number().int().positive().max(36500).optional(),
      contentDays: z.number().int().positive().max(36500).optional(),
    }).strict().refine(v => v.days !== undefined || v.contentDays !== undefined, {
      message: 'retention needs days, contentDays, or both',
    }).optional(),
    // Same reasoning as `retention` above, and the same tier. Absent means NOT STATED and falls through to the
    // space setting — which is why this is a plain optional boolean and not defaulted to `false` here. A default
    // would turn "said nothing" into "said no" at the edge, and the tier resolver would never see the space.
    suppressEmbeddings: z.boolean().optional(),
    /*
     * `F-26`: what a passed due moment MEANS for this type. The schema tier of schema > space, and the same
     * reason as the two above for it having to be listed at all — `.strict()` rejects an unlisted key, so
     * without this line every PATCH carrying it is a 400 and the field silently does not exist.
     *
     * Chrono only, and refused elsewhere rather than ignored, the way `retention.contentDays` is: a Zod
     * schema for one type object cannot see which collection it was filed under, so that check lives in
     * `schema-validation.ts` where the collection is known.
     *
     * The enum is `DATE_PASSED_VALUES`, not a second copy of the two strings — a vocabulary written twice is
     * the defect this repository produces most.
     */
    whenDuePasses: z.enum(DATE_PASSED_VALUES).optional(),
    /*
     * Edge-collection only, and refused elsewhere rather than ignored — the same treatment
     * `retention.contentDays` gets off chrono. Enforced in `schema-validation.ts`, which is where the
     * collection is known; a Zod schema for one type object cannot see which collection it was filed under.
     *
     * `.strict()` above is why this line has to exist at all: without it every PATCH carrying `endpoints` is a
     * 400 and the field silently does not exist.
     */
    endpoints: z.object({
      from: z.array(EndpointMemberZ).min(1).max(50).optional(),
      to: z.array(EndpointMemberZ).min(1).max(50).optional(),
    }).strict().refine(v => v.from !== undefined || v.to !== undefined, {
      message: 'endpoints needs from, to, or both — an empty object constrains nothing and is more likely a typo',
    }).optional(),
    /*
     * Ships with `endpoints` deliberately: two attributes of one capability, and shipping them apart pays the
     * five-places tax twice on the same object. Reported or refused follows the space `validationMode`, like
     * every other rule here, rather than inventing a second control.
     */
    functional: z.boolean().optional(),
    /* Q-773: one edge per object, the inverse of `functional`. Edge-only (COLLECTION_SCOPED_FIELDS). */
    inverseFunctional: z.boolean().optional(),
    /*
     * Q-765: an edge label's inverse name, symmetry and transitivity. Edge-only (COLLECTION_SCOPED_FIELDS); what contradicts within one type
     * is refused in TypeSchemasZ, across labels at the save doors (`typeSchemasRefusal`), never here: a stored meta is parsed by this body.
     */
    inverseOf: TypeNameZ.refine(n => !isObjectInternalKey(n), { message: 'inverseOf may not name an object\'s internals' }).optional(),
    symmetric: z.boolean().optional(),
    transitive: z.boolean().optional(),
    /*
     * Q-778: an edge label's hierarchy (`rdfs:subPropertyOf`, `owl:equivalentProperty`), a label key each, as bounded as a type relation.
     * Edge-only (COLLECTION_SCOPED_FIELDS); a label naming itself is refused at the save doors with the rest (`labelDeclarationIssues`), never here.
     */
    subLabelOf: TypeRelationListZ.optional(),
    equivalentLabel: TypeRelationListZ.optional(),
    /*
     * Q-770: the type hierarchy, a type key each. Entity, fact and chrono only (COLLECTION_SCOPED_FIELDS); a type naming itself is refused in
     * TypeSchemasZ, everything across types at the save doors (`typeSchemasRefusal`), never here: a stored meta is parsed by this body.
     */
    subTypeOf: TypeRelationListZ.optional(),
    equivalentTo: TypeRelationListZ.optional(),
    disjointWith: TypeRelationListZ.optional(),
    // F-46: the type's own CEL rules, by name. Part of the type, so replaced with it; what each may be is judged in TypeSchemasZ.
    rules: rulesMapOf(TypeRuleZ, MAX_RULES_PER_TYPE).optional(),
    // Q-748: the type's address in an RDF export (a class, or an edge label's property); absent, the space's vocab names it.
    iri: IriZ.optional(),
    // Q-1009: the type's earlier names (for an edge, its earlier labels), newest first (RenamedFromZ).
    renamedFrom: RenamedFromZ.optional(),
  }).strict(),
]));

/**
 * The inline branch of {@link TypeSchemaZ} — one type's own definition — READ OUT of it, never restated. The schema library's entry body is
 * built from its shape (`api/schema-library.ts`, `Q-215`): it kept a hand-made copy that drifted (no `description`, no `whenDuePasses`, a
 * ReDoS naming pattern accepted, a PATCH that merged two keys of the eight the body took), and a copy "kept in step by a comment" is the
 * defect this repository produces most. The tolerant reader asks it which keys a type may carry.
 */
export const InlineTypeSchemaZ = TypeSchemaZ.def.out.options[1];
if (!InlineTypeSchemaZ?.shape?.namingPattern) {
  throw new Error('TypeSchemaZ no longer has its inline branch second in the union: re-anchor InlineTypeSchemaZ');
}

/**
 * Type-schema fields that only mean something on ONE collection.
 *
 * ## Why this list exists at all
 *
 * `retention.contentDays` is chrono-only, and three places said it was rejected elsewhere — its own docblock,
 * `chrono-retention.ts`, and `docs/integration-guide/04f-write-semantics.md`, which is an integrator's
 * authoritative reference. It was accepted, stored and silently ignored: `CONTENT_TIER_COLLECTIONS` was read in
 * exactly one place, the RESOLVER, which returns `undefined` for a non-chrono collection long after the write
 * was accepted.
 *
 * So an operator could set a content window on an entity type, get a 200, see it in their config, and watch it
 * do nothing for ever.
 *
 * ## One list rather than three guards
 *
 * `endpoints` and `functional` are edge-only for the same reason `contentDays` is chrono-only: each names
 * something the other collections do not have. Written as three separate checks, the third is the one somebody
 * forgets — which is precisely how the first came to be documented and absent for months.
 *
 * The REASON travels with the row so the refusal can say it. An operator who sets `endpoints` on an entity type
 * is making a reasonable guess about where the constraint lives rather than a typo, and "unrecognised key" would
 * leave them no better off.
 */
const COLLECTION_SCOPED_FIELDS: ReadonlyArray<{
  /** Dotted path within one type object. */
  path: string;
  /** The knowledge types it means anything on. */
  only: KnowledgeType | readonly KnowledgeType[];
  /** Why it is scoped, in the refusal message. */
  why: string;
}> = [
  {
    path: 'endpoints',
    only: 'edge',
    why: 'it declares what may sit at each END of a relationship, and only an edge has ends',
  },
  {
    path: 'functional',
    only: 'edge',
    why: 'it limits how many edges with this label one subject may have, and only an edge has a subject and an '
      + 'object',
  },
  {
    path: 'inverseFunctional',
    only: 'edge',
    why: 'it limits how many edges with this label one object may have, and only an edge has an object',
  },
  {
    path: 'inverseOf',
    only: 'edge',
    why: 'it names how a relationship reads from its other end, and only an edge has two ends',
  },
  {
    path: 'symmetric',
    only: 'edge',
    why: 'it says a relationship reads the same from both ends, and only an edge has two ends',
  },
  {
    path: 'transitive',
    only: 'edge',
    why: 'it says a chain of one relationship implies it end to end, and only an edge links one record to another',
  },
  // Q-778: an edge label's hierarchy; a record type's is subTypeOf and equivalentTo.
  ...LABEL_HIERARCHY_FIELDS.map(path => ({
    path, only: 'edge' as const, why: 'it places an edge label in the label hierarchy, and only an edge has a label',
  })),
  // Q-770: the type hierarchy is a record type's; an edge label's hierarchy is not declared by these fields.
  ...RDF_TYPE_RELATION_FIELDS.map(path => ({
    path,
    only: RELATION_KINDS as readonly KnowledgeType[],
    why: 'it places a record type in the type hierarchy, and an edge label\'s hierarchy is not declared this way',
  })),
  {
    path: 'retention.contentDays',
    only: 'chrono',
    why: 'the fields it drops are a chrono entry\'s — its description, its embedding and its matched text — so on '
      + 'another collection it names nothing. Use retention.days to delete records of any type',
  },
  {
    path: 'whenDuePasses',
    only: 'chrono',
    why: 'it says what a passed DUE MOMENT means, and only a chrono entry has one — nothing else in the brain '
      + 'carries a date the clock is compared against',
  },
];

/** The value at a dotted path, or `undefined`. Only two levels are needed and only two are supported. */
function atPath(obj: unknown, path: string): unknown {
  if (obj === null || typeof obj !== 'object') return undefined;
  const [head, ...rest] = path.split('.');
  const here = (obj as Record<string, unknown>)[head!];
  return rest.length === 0 ? here : atPath(here, rest.join('.'));
}

/**
 * The knowledge-type keys are SINGULAR, and `.strict()` means the plural spelling is a 400 rather than a no-op.
 *
 * The `superRefine` is where a collection-scoped field is refused, and this is the only layer that CAN: a
 * `TypeSchemaZ` validates one type object and cannot know whether it arrived under `entity` or `edge`, while the
 * resolver knows the collection but runs long after the write was accepted.
 */
/**
 * One per-type map per knowledge type, DERIVED from the tuple rather than written out.
 *
 * **This schema is `.strict()`, which makes it the only thing in the product that can REFUSE a key here** —
 * a fifth knowledge type would be rejected by this door while every other site accepted it, and the refusal
 * would name a body that is correct everywhere else. So it is the real authority on which kinds hold a type
 * schema, and it was a hand-written copy of the answer.
 *
 * `one-definition-of-the-knowledge-types.test.js` could not see it: that gate matches the four names as
 * QUOTED literals, and here they were property names.
 *
 * The cast is what `z.object` needs to keep its per-key inference after `fromEntries`, which widens the key
 * type to `string`. The SHAPE is still built from the tuple, so a fifth type joins this door on the commit
 * that declares it.
 */
const perTypeMap = () => z.preprocess(refuseInternalKeys, z.record(TypeNameZ, TypeSchemaZ)).optional();

/**
 * Could a schema declare a type of this name? A non-empty string of at most {@link TYPE_NAME_MAX} characters that names no object's
 * internals: the rule the per-type maps above refuse by. What it prevents: a door listing a type name no schema could ever hold (a
 * record-only name in a type's history), which a caller could then never ask for, or a map key that reaches a prototype.
 */
export function isDeclarableTypeName(name: unknown): name is string {
  const read = TypeNameZ.safeParse(name);
  return read.success && !isObjectInternalKey(read.data);
}

/**
 * The collection-scoped fields `schema` carries that do not belong under `collection`, as `{ path, message }` — the one answer for
 * every door that stores a type definition: the strict body below (every typeSchemas write and a peer's meta), the single-type
 * PUT, and the schema library, whose entry names its collection in `knowledgeType` and is refused for the same field the same way.
 */
export function collectionScopeIssues(collection: string, schema: unknown): { path: string[]; message: string }[] {
  const issues: { path: string[]; message: string }[] = [];
  for (const field of COLLECTION_SCOPED_FIELDS) {
    const only: readonly string[] = typeof field.only === 'string' ? [field.only] : field.only;
    if (only.includes(collection)) continue;
    if (atPath(schema, field.path) === undefined) continue;
    const named = only.length === 1 ? only[0]! : `${only.slice(0, -1).join(', ')} or ${only[only.length - 1]!}`;
    issues.push({
      path: field.path.split('.'),
      message: `${field.path} may only be set on an ${named} type, and this is under ${collection}: ${field.why}.`,
    });
  }
  return issues;
}

export const TypeSchemasZ = z.object(
  Object.fromEntries(KNOWLEDGE_TYPES.map(k => [k, perTypeMap()])) as Record<KnowledgeType, ReturnType<typeof perTypeMap>>,
).strict().superRefine((maps, ctx) => {
  for (const [collection, types] of Object.entries(maps)) {
    if (!types) continue;
    for (const [typeName, schema] of Object.entries(types as Record<string, unknown>)) {
      for (const issue of collectionScopeIssues(collection, schema)) {
        ctx.addIssue({ code: 'custom', path: [collection, typeName, ...issue.path], message: issue.message });
      }
      // F-46: each of the type's rules is one this instance can apply to a record of THIS collection, reading only what the type
      // declares, and the set is within the cost budget. Here and not in the type body, because only here is the collection known.
      for (const issue of typeRuleIssues(collection, schema)) {
        ctx.addIssue({ code: 'custom', path: [collection, typeName, ...issue.path], message: issue.message });
      }
      // The label declarations a type contradicts (alone or across labels) are NOT judged here: zod issues carry no code a client words them by, and a
      // stored meta parses by this body. Every save door asks `typeSchemasRefusal` (`label_declaration_refused`, each cause by id; Q-775 review F1).
      // Q-770: a type naming itself in a relation is the one relation contradiction a type decides alone; the rest are the save doors'.
      for (const issue of typeRelationIssues({ [collection]: { [typeName]: schema } }, true).filter(i => i.reason === 'self')) {
        ctx.addIssue({ code: 'custom', path: [collection, typeName, issue.field], message: issue.message });
      }
    }
  }
});

/**
 * Return names of any `$ref` library entries referenced in typeSchemas that do not
 * exist in `library` (the installed schema library unless one is handed in).  Used to reject PATCH/PUT early with 422.
 */
export function findBrokenLibraryRefs(
  typeSchemas: z.infer<typeof TypeSchemasZ> | undefined, library: readonly SchemaLibraryEntryLike[] = currentSchemaLibrary(),
): string[] {
  if (!typeSchemas) return [];
  const broken: string[] = [];
  for (const ktMap of Object.values(typeSchemas)) {
    if (!ktMap) continue;
    for (const schema of Object.values(ktMap)) {
      if (typeof schema === 'object' && schema !== null && '$ref' in schema) {
        const ref = (schema as { $ref: string }).$ref;
        // A `$ref` that names no entry (a bare name) is broken by the same words: it is said as it was written.
        const entry = libraryEntryNameOf(ref);
        const name = entry ?? ref;
        if ((entry === undefined || !library.some(e => e.name === entry)) && !broken.includes(name)) {
          broken.push(name);
        }
      }
    }
  }
  return broken;
}

/**
 * `typeSchemas` without the types whose `$ref` names a library entry this instance lacks, and those types as
 * `kind:Type` (`Q-60`). For schema ARRIVING from a network: refusing it whole for one missing entry left a member
 * with no schema at all for a space whose other types were fine, and the space's posture with it.
 */
export function withoutBrokenLibraryRefs(
  meta: ParsedSpaceMeta, library: readonly SchemaLibraryEntryLike[] = currentSchemaLibrary(),
): { meta: ParsedSpaceMeta; dropped: string[] } {
  const typeSchemas = meta.typeSchemas as Record<string, Record<string, unknown> | undefined> | undefined;
  if (!typeSchemas) return { meta, dropped: [] };
  const names = new Set(library.map(e => e.name));
  const dropped: string[] = [];
  const out: Record<string, Record<string, unknown>> = {};
  for (const [kt, ktMap] of Object.entries(typeSchemas)) {
    if (!ktMap) continue;
    out[kt] = {};
    for (const [type, schema] of Object.entries(ktMap)) {
      const ref = typeof schema === 'object' && schema !== null && '$ref' in schema ? (schema as { $ref: unknown }).$ref : null;
      // A reference that names no entry here — a missing one, or a `$ref` that is not `library:<name>` at all — is dropped alike.
      const name = libraryEntryNameOf(ref);
      if (ref !== null && (name === undefined || !names.has(name))) { dropped.push(`${kt}:${type}`); continue; }
      out[kt]![type] = schema;
    }
  }
  // A subset of what was parsed is parsed: nothing here is new, so the brand is kept (and this is the file that may keep it).
  return dropped.length === 0 ? { meta, dropped } : { meta: { ...meta, typeSchemas: out } as ParsedSpaceMeta, dropped };
}

/** The 422 body for a broken `$ref`, naming what is missing — "invalid schema" sends the caller to the wrong file. */
export function brokenRefsError(brokenRefs: string[]): string {
  return `Schema library ${brokenRefs.length === 1 ? 'entry' : 'entries'} not found: ${brokenRefs.join(', ')}. `
    + `Create ${brokenRefs.length === 1 ? 'it' : 'them'} via POST /api/schema-library before referencing.`;
}

/** A type that references a library entry filed under another kind: `kind`/`type` is the reference, `entryKind` the entry's. */
export interface WrongKindLibraryRef { entry: string; kind: string; type: string; entryKind: string }

/**
 * The `$ref`s in `typeSchemas` whose library entry is filed under a different knowledge type than the type that references it.
 *
 * An entity type that references an EDGE entry takes `endpoints` and `functional` from it, which only mean something on an edge:
 * every door accepted the reference and the fields never applied (`Q-215`). Checked against THIS instance's library, at the save of
 * the reference — never inside the shared parse, because a peer's library is its own, and an entry that names nothing here is the
 * broken-reference refusal's business ({@link findBrokenLibraryRefs}), not this one's.
 */
export function findWrongKindLibraryRefs(
  typeSchemas: z.infer<typeof TypeSchemasZ> | undefined, library: readonly SchemaLibraryEntryLike[] = currentSchemaLibrary(),
): WrongKindLibraryRef[] {
  if (!typeSchemas) return [];
  const wrong: WrongKindLibraryRef[] = [];
  for (const [kind, types] of Object.entries(typeSchemas)) {
    if (!types) continue;
    for (const [type, schema] of Object.entries(types)) {
      const ref = typeof schema === 'object' && schema !== null && '$ref' in schema ? (schema as { $ref: unknown }).$ref : null;
      const name = libraryEntryNameOf(ref);
      if (name === undefined) continue; // no reference, or one that names no entry: the broken-reference refusal's
      const entry = library.find(e => e.name === name);
      if (entry && entry.knowledgeType !== kind) wrong.push({ entry: entry.name, kind, type, entryKind: entry.knowledgeType });
    }
  }
  return wrong;
}

/** The 422 body for a `$ref` of the wrong kind, naming the entry, the type and what each is. */
export function wrongKindRefsError(wrong: WrongKindLibraryRef[]): string {
  return wrong.map(w => `Schema library entry '${w.entry}' is filed under ${w.entryKind}, so it cannot define the ${w.kind} type '${w.type}': `
    + `its fields only mean something on ${w.entryKind === 'edge' ? 'an edge' : `a ${w.entryKind}`}.`).join(' ')
    + ' Reference an entry of the right kind, or define the type inline.';
}

export const SpaceMetaBody = z.object({
  purpose: z.string().max(SPACE_PURPOSE_MAX).optional(),
  usageNotes: z.string().max(50_000).optional(),
  validationMode: z.enum(['off', 'warn', 'strict']).optional(),
  typeSchemas: TypeSchemasZ.optional(),
  strictLinkage: z.boolean().optional(),
  // The lowest of the three suppression tiers. `.strict()` above is why this has to be listed at all: without
  // it the field would be REJECTED as unknown, not silently ignored — which is the right failure, but still a
  // failure for a field the type now declares.
  suppressEmbeddings: z.boolean().optional(),
  // `F-26`: the space tier. Absent is today's behaviour, so an instance that sets nothing sees no change.
  whenDuePasses: z.enum(DATE_PASSED_VALUES).optional(),
  /*
   * `Q-217`: read by `brain/stamp-skew.ts`, declared on `SpaceMeta`, documented as writable in `04f-write-semantics.md` — and
   * refused by this body, so no door could set it and a peer layer carrying it was refused whole. An object replaced whole by a
   * merge (`spaces/meta-fields.ts`). `warnMinutes: 0` DISABLES the check; the stamp properties are names, first parseable wins.
   */
  stampSkew: z.object({
    warnMinutes: z.number().min(0).max(525_600).optional(),
    properties: z.array(z.string().min(1).max(200)).max(20).optional(),
  }).strict().optional(),
  // F-46: the CEL rules every record of the space is held to, beside each type's own. Replaced whole by every merge.
  rules: rulesMapOf(SpaceRuleZ, MAX_RULES_PER_SPACE).optional(),
  /*
   * Q-748: the space's RDF names. `baseEpoch` is what a peer sends (a local door overwrites it with the stored one); `rebase: true` is
   * write-only and never stored: it is how a caller asks for a different base. Every writer settles it by one rule (`spaces/rdf-settle.ts`).
   */
  rdf: z.object({
    enabled: z.boolean(),
    base: BaseIriZ.optional(),
    vocab: NamespaceIriZ.optional(),
    baseEpoch: z.number().int().min(0).max(RDF_BASE_EPOCH_MAX).optional(),
    rebase: z.literal(true).optional(),
  }).strict().optional(),
}).strict().superRefine((meta, ctx) => {
  // F-46: each space rule is one this instance can apply to every kind it names, and what APPLIES to one record (a type's own rules
  // and the space's for its kind) is at most MAX_APPLICABLE_RULES and within the cost budget — refused here, never truncated at write.
  for (const issue of [...spaceRuleIssues(meta.rules), ...applicableRuleIssues(meta)]) {
    ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
  }
});

// A key this body accepts that the merge table has no kind for would be carried by no merge: a write answered success and
// the value not stored (`Q-217`). Refuse to load, so the omission is made at the commit that adds the key and never after it.
for (const key of Object.keys(SpaceMetaBody.shape)) {
  if (!Object.hasOwn(META_FIELD_KINDS, key)) {
    throw new Error(`SpaceMetaBody accepts '${key}' and spaces/meta-fields.ts gives it no merge kind: say how a merge treats it`);
  }
}

/**
 * The fields the server OWNS: it writes them, `GET` returns them, and a caller may not set them.
 *
 * They are stripped from an incoming `meta` rather than rejected by `.strict()`. Reported by an integrator
 * doing the obvious thing — `GET` a space, edit one field of `meta.typeSchemas`, `PATCH` it back — and getting
 * `unrecognized_keys` for three fields they never wrote and cannot omit without knowing to. Their ask was
 * *"either merge, or do not return what you will not accept"*, and this is the second half; the merge half
 * already shipped as `mergeSpaceMeta`.
 *
 * **Only these, and `.strict()` still rejects everything else.** That distinction is the whole design:
 * a key the server itself emitted is echo-back noise and dropping it costs the caller nothing, while an
 * unknown key is a typo — and silently ignoring `validationMdoe` would let someone believe they had turned
 * validation on. Stripping everything would trade a real diagnostic for a convenience.
 *
 * The dry-run endpoint has stripped exactly these since it was written, so before this the two endpoints
 * disagreed about whether a round-tripped body was acceptable. One of them had to be wrong; the one that
 * accepted it was right.
 *
 * ## `needsReindex` joined the list, and the round-trip test is why
 *
 * It is derived state on the meta response — whether the space holds embeddings from a different model — added
 * so an MCP caller can poll after `reindex`. The moment `GET` returned it, a caller doing the obvious thing
 * (`GET`, edit one field, `PATCH` it back) got `unrecognized_keys` for a field they never wrote, which is
 * exactly the report this strip exists to answer. CI caught it: `type-schema-crud.test.js` round-trips a real
 * response rather than a hand-built body, so it fails the moment the response grows a field the PATCH refuses.
 *
 * The rule for anything added to this response in future: **derived, server-written, and echoed back means it
 * belongs here** — otherwise "do not return what you will not accept" is broken again.
 */
/*
 * `actualSchema` joined these at 5.0, when `er_model` folded into the space meta. It is DERIVED — counted
 * from the records the space actually holds — so a caller who GETs the meta, edits one field and PATCHes
 * the whole object back would otherwise be refused for sending something nobody can write. That is the
 * rule this list exists for: do not return what you will not accept.
 *
 * `reindexRun` joined in Q-99 part 2 — a running reindex's progress beside `needsReindex` — for the same reason, and
 * the same round-trip test caught it the same way.
 *
 * `invalidRules` joined in F-46 (bundle-23): the stored rules that no longer compile, named on the answer — derived from the rules, and
 * the third field the round-trip test caught arriving on GET without arriving here.
 *
 * `unknownWriteFields` joined in Q-320 (bundle-128), and it is the one entry that is a SETTING and not derived state: the meta answer
 * reports this instance's answer to an unknown write field so a reader can learn the mode, and the answer is spread flat, so a caller that
 * GETs the meta and PATCHes it back would otherwise be refused for a key it never wrote. It is stripped here on THIS door only — the
 * meta is the shared definition and the setting is local — and is set at the top level of `PATCH /api/spaces/:id` or by `update_space`.
 *
 * `schemaFingerprint` joined in Q-734 (bundle-265): the fingerprint of the schema the space's records are checked and stamped against,
 * derived from the schema itself, so a caller-set value would name a schema that is not the one in force.
 *
 * `typeHierarchy` joined in Q-771 (bundle-275): per kind, each related type's direct `parents`, `children` and `equivalents`, read from the
 * relations the schema states; a caller states the relations, never the hierarchy built from them.
 *
 * `schemaSummary` joined in Q-775 (bundle-276): the compact text of the declarations an agent reads, built from the effective schema; a caller
 * states the schema, never its summary.
 */
export const SERVER_OWNED_META_FIELDS = ['version', 'updatedAt', 'previousVersions', 'needsReindex', 'reindexRun', 'actualSchema', 'invalidRules', 'unknownWriteFields', 'rdfBaseConflict', SCHEMA_FINGERPRINT_FIELD, 'typeHierarchy', 'schemaSummary'] as const;

/** Drop the server-owned housekeeping fields from an incoming `meta`, leaving everything else to Zod. */
export function stripServerOwnedMeta(meta: unknown): unknown {
  if (meta == null || typeof meta !== 'object' || Array.isArray(meta)) return meta;
  const copy: Record<string, unknown> = { ...(meta as Record<string, unknown>) };
  for (const f of SERVER_OWNED_META_FIELDS) delete copy[f];
  return copy;
}

// ── The one parse, and the only value a store accepts (`Q-216`) ─────────────────────────────────────────────────────

declare const PARSED: unique symbol;

/**
 * A type definition the body parsed, or one that is IDENTICAL to what a store already holds. A brand and nothing at runtime: it
 * is the type of what {@link parseTypeSchema} (and the library's, through {@link parseInlineDefinition}) return, so a function that is
 * handed one has been handed a thing the one body accepted. A plain `TypeSchema` is not one, and neither is an object literal
 * with the same fields: it can be made in this module and nowhere else (`every-schema-storing-path-parses-through-the-one-body-schema`).
 */
export type ParsedTypeSchema = TypeSchema & { readonly [PARSED]: 'type-schema' };

/**
 * A space meta the body parsed — every part either parsed by the call that made it or identical to what the store it is for already
 * held. The only meta `storeNetworkLayer`, `commitOwnMetaEdit`, `updateSpace`'s meta write and space creation take, so a path that
 * stores a meta without parsing it is a type error and not a review finding: a passed network round used to reach the stores
 * with no parse at all, and `effectiveMeta` then dropped the layer that no longer parsed, silently (`Q-216`).
 */
export type ParsedSpaceMeta = SpaceMeta & { readonly [PARSED]: 'space-meta' };

type Obj = Record<string, unknown>;

/** The unknown names a tolerant reader met, collected up to the bound and counted beyond it (`boundedNames` says them). */
class UnknownNames {
  private readonly kept: string[] = [];
  private extra = 0;
  add(name: string): void { if (this.kept.length < MAX_UNKNOWN_NAMES) this.kept.push(name); else this.extra++; }
  list(): string[] { return boundedNames(this.kept, this.kept.length + this.extra); }
}

/** The keys a zod object accepts. Read from the schema, so a field added to it is known to the reader on the same commit. */
const keysOf = (schema: { shape: Record<string, unknown> }): Set<string> => new Set(Object.keys(schema.shape));

/**
 * `key` under `path`, dotted; `path` '' is the root, so a name read relative to one definition carries no leading dot. The one spelling of a
 * schema place: the stored reader names what it left out with it, and the server's version diff (`spaces/schema-diff.ts`) names what changed.
 */
export const placeUnder = (path: string, key: string): string => (path === '' ? key : `${path}.${key}`);

/** `value` without the keys `known` lacks, each one named under `path`. A value that is not an object is left for the body to refuse. */
function withoutUnknownKeys(value: unknown, known: Set<string>, path: string, names: UnknownNames): unknown {
  if (!isPlainObject(value)) return value;
  const out: Obj = {};
  for (const [k, v] of Object.entries(value)) {
    if (known.has(k)) setOwn(out, k, v); else names.add(placeUnder(path, k));
  }
  return out;
}

/** One type definition read for what this release knows. A `$ref` is one unit the body judges, and is left alone. */
function readKnownType(def: unknown, path: string, names: UnknownNames): unknown {
  if (!isPlainObject(def) || typeof def['$ref'] === 'string') return def;
  const out = withoutUnknownKeys(def, keysOf(InlineTypeSchemaZ), path, names) as Obj;
  const props = out['propertySchemas'];
  if (isPlainObject(props)) {
    const known = keysOf(PropertySchemaZ);
    const next: Obj = {};
    for (const [name, ps] of Object.entries(props)) setOwn(next, name, withoutUnknownKeys(ps, known, placeUnder(path, `propertySchemas.${name}`), names));
    out['propertySchemas'] = next;
  }
  if (isPlainObject(out['retention'])) out['retention'] = withoutUnknownKeys(out['retention'], keysOf(InlineTypeSchemaZ.shape.retention.unwrap()), placeUnder(path, 'retention'), names);
  if (isPlainObject(out['endpoints'])) out['endpoints'] = withoutUnknownKeys(out['endpoints'], keysOf(InlineTypeSchemaZ.shape.endpoints.unwrap()), placeUnder(path, 'endpoints'), names);
  return out;
}

/**
 * One inline type definition read for what this release knows, with the names it left out, each relative to the definition
 * (`futureField`, `propertySchemas.a.futureProp`). The tolerant reader's own rule for one type, for a reader that judges each type on its
 * own (`typesOfSpaceMeta`): a second copy of the strip would drift from this one the day a field is added. A `$ref` is left alone, as above.
 */
export function readKnownTypeDefinition(def: unknown): { def: unknown; unknown: string[] } {
  const names = new UnknownNames();
  const out = readKnownType(def, '', names);
  return { def: out, unknown: names.list() };
}

/**
 * `raw` with every meta key, knowledge-type key and type field this release has never heard of left out, and each one named.
 * The tolerant reader's whole mechanism: what it keeps is then parsed by the strict body, so a field that is KNOWN and WRONG still
 * refuses the meta. A type or property NAMED like an object's internals is not unknown, it is invalid, and reaches the body whole.
 */
function readKnownMeta(raw: Obj, names: UnknownNames): Obj {
  const metaKeys = keysOf(SpaceMetaBody);
  const out: Obj = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!metaKeys.has(k)) { names.add(k); continue; }
    if (k !== PER_TYPE_META_FIELD || !isPlainObject(v)) { setOwn(out, k, v); continue; }
    const kinds = new Set<string>(KNOWLEDGE_TYPES);
    const types: Obj = {};
    for (const [kind, defs] of Object.entries(v)) {
      if (!kinds.has(kind)) { names.add(`${k}.${kind}`); continue; }
      if (!isPlainObject(defs)) { setOwn(types, kind, defs); continue; }
      const defsOut: Obj = {};
      for (const [name, def] of Object.entries(defs)) setOwn(defsOut, name, readKnownType(def, `${k}.${kind}.${name}`, names));
      setOwn(types, kind, defsOut);
    }
    setOwn(out, k, types);
  }
  return out;
}

/**
 * For a union (a type is a `$ref` or an inline definition), the branch that is ABOUT the field: the first that is not merely an unknown key or
 * a missing `$ref`, else the last. Handed to `refusalOfParse`, so a refusal names what is wrong inside the type and not zod's `Invalid input`.
 */
function branchAboutTheField(branches: readonly ParseIssueLike[][]): readonly ParseIssueLike[] | undefined {
  const isPath = (i: ParseIssueLike): unknown[] => (Array.isArray(i.path) ? i.path : []);
  return branches.find(b => b.length > 0 && b.every(i => i.code !== 'unrecognized_keys' && isPath(i)[0] !== '$ref')) ?? branches[branches.length - 1];
}

/**
 * `kind:Type — reason` for a failing type, `field — reason` for a failing top-level field: where a refusal says WHAT was refused. Read from
 * the one bounded refusal (`refusalOfParse`), never from zod's issues: a type's name and a property's key are the caller's.
 */
function failedParts(refusal: ParseRefusal): string[] {
  const out: string[] = [];
  refusal.issues.forEach((issue, i) => {
    const [head, kind, type, ...rest] = issue.path;
    const typed = head === PER_TYPE_META_FIELD && kind !== undefined && type !== undefined;
    const part = typed ? `${kind}:${type}` : (head ?? 'meta');
    // Where inside the part it failed, when it says more than the part does.
    const inside = typed ? rest : issue.path.slice(1);
    const line = peerText(`${part} — ${inside.length > 0 ? `${inside.join('.')}: ` : ''}${refusal.reasons[i] ?? issue.code}`, { max: NAME_QUOTED });
    if (!out.includes(line)) out.push(line);
  });
  return out;
}

/** How many failing parts a refused meta names. */
const FAILED_PARTS_MAX = 20;

/** Rule refusals found outside a zod parse, as the error a parse would have given: one shape for every refusal of a meta. */
function ruleIssuesError(issues: readonly RuleIssue[]): z.ZodError {
  return new z.ZodError(issues.map(i => ({ code: 'custom' as const, path: i.path, message: i.message, input: undefined })));
}

/** What {@link parseSpaceMeta} answers. */
export type MetaParse =
  | { ok: true; meta: ParsedSpaceMeta; unknown: string[] }
  | { ok: false; message: string; failed: string[] };

/** How {@link parseSpaceMeta} reads. */
export interface MetaParseOptions {
  /**
   * The meta this one is read against — what the store it is for already holds. A part EQUAL to it is carried as it is and only what
   * DIFFERS is parsed: a write is answerable for what it changes, and a stored type a stricter body would refuse today (one saved
   * before a rule existed) must not wedge every later write that merely repeats it.
   */
  against?: SpaceMeta;
  /**
   * Keep what this release knows and name the rest, instead of refusing the meta for a key it has never heard of (R6-7). For what a
   * peer or a vote sends; never for a caller's own write, where an unknown key is a typo. A key that is KNOWN and wrong still refuses.
   */
  tolerant?: boolean;
}

/**
 * Parse a meta through `SpaceMetaBody` and mint the only value a store takes (`Q-216`).
 *
 * The one entry: a PATCH's merged result, a network layer arriving, the result of a passed round and space creation all end
 * here. Without `against` the whole meta is parsed. With it every part equal to `against` is carried and the rest is parsed — the
 * result is `ParsedSpaceMeta` because each part is one or the other.
 */
export function parseSpaceMeta(input: unknown, options: MetaParseOptions = {}): MetaParse {
  const stripped = stripServerOwnedMeta(input);
  if (!isPlainObject(stripped)) return { ok: false, message: 'a meta must be an object', failed: ['meta'] };
  const names = new UnknownNames();
  const candidate = options.tolerant ? readKnownMeta(stripped, names) : stripped;

  // What to parse: everything, or what differs from what the store holds (a changed field, and inside the types a changed type).
  const stored: Obj = options.against ? (stripServerOwnedMeta(options.against) as Obj) : {};
  let toParse: Obj = candidate;
  if (options.against) {
    toParse = {};
    for (const [k, v] of Object.entries(candidate)) {
      if (k !== PER_TYPE_META_FIELD || !isPlainObject(v)) {
        if (!isDeepStrictEqual(v, stored[k])) setOwn(toParse, k, v);
        continue;
      }
      const storedTypes = isPlainObject(stored[k]) ? stored[k] as Obj : {};
      const changed: Obj = {};
      for (const [kind, defs] of Object.entries(v)) {
        if (!isPlainObject(defs)) { setOwn(changed, kind, defs); continue; }
        const storedDefs = isPlainObject(storedTypes[kind]) ? storedTypes[kind] as Obj : {};
        const changedDefs: Obj = {};
        for (const [name, def] of Object.entries(defs)) if (!isDeepStrictEqual(def, storedDefs[name])) setOwn(changedDefs, name, def);
        if (Object.keys(changedDefs).length > 0) setOwn(changed, kind, changedDefs);
      }
      if (Object.keys(changed).length > 0) setOwn(toParse, k, changed);
    }
  }

  const result = SpaceMetaBody.safeParse(toParse);
  if (!result.success) {
    // Bounded prose for the message, and the failing parts read from the SAME refusal — never from zod's own issues, whose paths and
    // messages are the caller's names whole.
    const refusal = refusalOfParse(result.error, { maxIssues: FAILED_PARTS_MAX, unionBranch: branchAboutTheField });
    return { ok: false, message: refusal.error, failed: failedParts(refusal) };
  }
  const parsed = result.data as Obj;
  if (!options.against) return { ok: true, meta: parsed as unknown as ParsedSpaceMeta, unknown: names.list() };

  // F-46: what APPLIES to one record is judged on the meta as it will be stored — the part parsed above cannot see a stored type's rules
  // beside new space rules — and only for what this write changed, so an unrelated edit never re-judges a stored type.
  const changedTypes = new Set<string>();
  for (const [kind, defs] of Object.entries(isPlainObject(toParse[PER_TYPE_META_FIELD]) ? toParse[PER_TYPE_META_FIELD] as Obj : {})) {
    for (const name of Object.keys(isPlainObject(defs) ? defs : {})) changedTypes.add(`${kind}:${name}`);
  }
  const applicable = applicableRuleIssues(candidate, { spaceRules: Object.hasOwn(toParse, 'rules'), types: changedTypes });
  if (applicable.length > 0) {
    const refusal = refusalOfParse(ruleIssuesError(applicable), { maxIssues: FAILED_PARTS_MAX });
    return { ok: false, message: refusal.error, failed: failedParts(refusal) };
  }

  // Put the parts back in the order they arrived: a parsed part where one was parsed, the carried one where it was not.
  const out: Obj = {};
  for (const [k, v] of Object.entries(candidate)) {
    if (k !== PER_TYPE_META_FIELD || !isPlainObject(v)) { setOwn(out, k, Object.hasOwn(parsed, k) ? parsed[k] : v); continue; }
    const parsedTypes = isPlainObject(parsed[k]) ? parsed[k] as Obj : {};
    const types: Obj = {};
    for (const [kind, defs] of Object.entries(v)) {
      if (!isPlainObject(defs)) { setOwn(types, kind, defs); continue; }
      const parsedDefs = isPlainObject(parsedTypes[kind]) ? parsedTypes[kind] as Obj : {};
      const defsOut: Obj = {};
      for (const [name, def] of Object.entries(defs)) setOwn(defsOut, name, Object.hasOwn(parsedDefs, name) ? parsedDefs[name] : def);
      setOwn(types, kind, defsOut);
    }
    setOwn(out, k, types);
  }
  return { ok: true, meta: out as unknown as ParsedSpaceMeta, unknown: names.list() };
}

/** What {@link readPeerMeta} answers: a parse, and on success the edge-label declarations it dropped as contradictory. */
export type PeerMetaParse =
  | { ok: true; meta: ParsedSpaceMeta; unknown: string[]; contradictory: string[] }
  | { ok: false; message: string; failed: string[] };

/**
 * `incoming` without the declarations it contradicts ALONE, each named: the edge-label declarations (`labelDeclarationIssues`,
 * `edge:<label>.<field>`, Q-765) and the type relations a layer can judge (`withoutContradictoryRelations`, `<kind>:<Type>.<field>`, Q-770:
 * a missing or other-kind target and RDF off are kept, for the closure to ignore and name until what they lack arrives). The body's parse no
 * longer judges a contradiction (a save door refuses it, `typeSchemasRefusal`), so every reader of what ANOTHER member sent (a peer's meta, a
 * passed round) calls this before its parse and names what it dropped, and the reader of a stored schema version's text calls it to read the
 * type at all: the FIELD goes, the rest of its type and every other type stays. A version's text reader (`versionMetaOf`) does NOT name them: its
 * places stand for the records a version cannot judge (`reach`), and a dropped field stands for none, so it hands `dropped` on to nobody. Free of key order.
 * `incoming` is not changed; a value that is not a meta is handed on for the parse.
 *
 * `held`, what the READER already holds (a round's receiver), settles a contradiction between a declaration it holds and one `incoming` introduces
 * across labels (a label the held `inverseOf` names, an inverse name a held label claims): the held declaration stays and the introduced part is what
 * goes, named: the label `edge:<name>`, or the claimant's `edge:<label>.inverseOf`. A contradiction inside one type is the type's own: its field goes.
 */
export function withoutContradictoryDeclarations(incoming: unknown, reserved: ReadonlySet<string>, held?: unknown): { meta: unknown; dropped: string[] } {
  const labels = withoutContradictoryLabelDeclarations(incoming, reserved, held);
  if (!isPlainObject(labels.meta) || !isPlainObject(labels.meta[PER_TYPE_META_FIELD])) return labels;
  const relations = withoutContradictoryRelations(labels.meta[PER_TYPE_META_FIELD] as Obj);
  if (relations.dropped.length === 0) return labels;
  return { meta: { ...labels.meta, [PER_TYPE_META_FIELD]: relations.typeSchemas }, dropped: [...labels.dropped, ...relations.dropped] };
}

/** The edge-label half of {@link withoutContradictoryDeclarations}. */
function withoutContradictoryLabelDeclarations(incoming: unknown, reserved: ReadonlySet<string>, held?: unknown): { meta: unknown; dropped: string[] } {
  if (!isPlainObject(incoming)) return { meta: incoming, dropped: [] };
  const types = incoming[PER_TYPE_META_FIELD];
  const edges = isPlainObject(types) ? types['edge'] : undefined;
  if (!isPlainObject(edges)) return { meta: incoming, dropped: [] };
  // Q-778 (A7): a sub-label's endpoints are judged against the layer's own entity closure, read with RDF on as the relations are, made on the
  // first ask (only a sub-label under a parent with endpoints asks).
  const judged = (map: Obj): LabelDeclarationIssue[] => labelDeclarationIssues(map, reserved, entityAncestorsIn(types as Obj, true))
    .filter(i => !NOT_A_LAYERS_LABEL_REASONS.has(i.reason));
  const first = judged(edges);
  if (first.length === 0) return { meta: incoming, dropped: [] };
  // Q-775 (fix round 3, Ha): across labels the held side stays, and what the incoming map introduced is what goes.
  const settled = settledAgainstHeld(edges, first, held);
  const issues = settled.edges === edges ? first : judged(settled.edges);
  // `placesToDrop`: a functional label keeps its cardinality, its partner's hierarchy field goes.
  const out = withoutLabelFields(settled.edges, new Set(placesToDrop(issues)), new Set());
  return { meta: { ...incoming, [PER_TYPE_META_FIELD]: { ...(types as Obj), edge: out.edges } }, dropped: [...new Set([...settled.dropped, ...out.dropped])] };
}

/**
 * `edges` without the labels `labelsOut` and each field `places` names (`edge:<label>.<field>`), and what went: a place is named only when its
 * field was there. The one rebuild of an arriving label map, so a drop and a settlement cannot name a place differently. A label untouched keeps its object.
 */
function withoutLabelFields(edges: Obj, places: ReadonlySet<string>, labelsOut: ReadonlySet<string>): { edges: Obj; dropped: string[] } {
  const out: Obj = {};
  const dropped = [...labelsOut].map(l => `edge:${l}`);
  for (const [label, def] of Object.entries(edges)) {
    if (labelsOut.has(label)) continue;
    if (!isPlainObject(def) || !Object.keys(def).some(k => places.has(`edge:${label}.${k}`))) { setOwn(out, label, def); continue; }
    const next: Obj = {};
    for (const [k, v] of Object.entries(def)) if (places.has(`edge:${label}.${k}`)) dropped.push(`edge:${label}.${k}`); else setOwn(next, k, v);
    setOwn(out, label, next);
  }
  return { edges: out, dropped };
}

/**
 * `edges` with the part a contradiction ACROSS labels owes to what `held` already holds taken out, and the places taken out. A label that `held`
 * holds unchanged and that `issues` flag is the receiver's own: when the label it names, or the claimant of its inverse name, is not held, THAT is
 * what the incoming map introduced, and it goes (the label for a name that is already a label, the claimant's `inverseOf` for a claimed name, and
 * for a label hierarchy's contradiction the introduced label's field, `introducedHierarchyFields`, Q-778 A7). With
 * both sides held, or nothing held, nothing is taken out here and the caller drops the flagged fields as it always did. `edges` itself when untouched.
 */
function settledAgainstHeld(edges: Obj, issues: readonly LabelDeclarationIssue[], held: unknown): { edges: Obj; dropped: string[] } {
  const heldTypes = isPlainObject(held) ? held[PER_TYPE_META_FIELD] : undefined;
  const heldEdges = isPlainObject(heldTypes) ? heldTypes['edge'] : undefined;
  if (!isPlainObject(heldEdges)) return { edges, dropped: [] };
  const stays = (label: string): boolean => Object.hasOwn(heldEdges, label) && Object.hasOwn(edges, label) && isDeepStrictEqual(heldEdges[label], edges[label]);
  const leftOutLabels = new Set<string>();
  const leftOutClaims = new Set<string>();
  const leftOutFields = new Set<string>();
  for (const issue of issues) {
    if (issue.name === undefined || !stays(issue.label)) continue;
    if (HIERARCHY_SETTLED_REASONS.has(issue.reason)) {
      // A ring names one other member, but any member the incoming map introduced makes it: `introducedHierarchyFields` reads them all (Q-778 R2).
      const introduces = issue.reason === 'sub-label-cycle' || (!stays(issue.name) && Object.hasOwn(edges, issue.name));
      if (introduces) for (const place of introducedHierarchyFields(issue, issues, edges, stays)) leftOutFields.add(place);
    } else if (issue.reason === 'names-a-label' || issue.reason === 'functional-on-inverse-name') {
      if (!stays(issue.name) && Object.hasOwn(edges, issue.name)) leftOutLabels.add(issue.name);
    } else if (issue.reason === 'claimed-twice') {
      for (const other of issues) {
        if (other.reason === 'claimed-twice' && other.name === issue.name && other.label !== issue.label && !stays(other.label)) leftOutClaims.add(other.label);
      }
    }
  }
  for (const label of leftOutClaims) leftOutFields.add(declarationPlace({ label, field: 'inverseOf' }));
  return leftOutLabels.size === 0 && leftOutFields.size === 0 ? { edges, dropped: [] } : withoutLabelFields(edges, leftOutFields, leftOutLabels);
}

/**
 * What a peer sent as a space's meta, read tolerantly (R6-7): the parsed meta of what this release knows, the names of what it does not,
 * and the edge-label declarations it dropped as contradictory (`reserved`: the labels the reading server writes itself, which no inverse may
 * name).
 */
export function readPeerMeta(incoming: unknown, options: { reserved?: ReadonlySet<string> } = {}): PeerMetaParse {
  const { meta, dropped } = withoutContradictoryDeclarations(incoming, options.reserved ?? new Set());
  const parsed = parseSpaceMeta(meta, { tolerant: true });
  // The names are a peer's labels: bounded and cleaned as every other name from a peer is (`unknownFields` carries them to the answers).
  return parsed.ok ? { ...parsed, contradictory: boundedNames(dropped) } : parsed;
}

/**
 * What a layer (or an own meta) a store ALREADY HOLDS says, for laying it under or over another: every part of it that is valid today,
 * and the names of the parts that are not (`Q-216`).
 *
 * A stored meta was parsed when it was stored, so this is not a gate, and it must not behave like one. `effectiveMeta` used to
 * parse each stored layer WHOLE and drop the layer when it failed — silently, so a member held a layer it did not run, and one type
 * saved before a rule existed (a pattern a stricter body refuses today) took every good type of its layer with it. A part that no
 * longer parses is left out of what is read and named in `skipped`; everything else is read. The whole parse goes first, so the case that
 * matters (nothing is wrong) costs one parse and not one per type. `unknown` names each key this release has never heard of, which the read
 * leaves out as the tolerant peer reader does: a reader that compares what it read (a schema version's diff) must know what it could not read.
 */
export function readStoredMeta(stored: unknown): { meta: Obj; skipped: string[]; unknown: string[] } {
  // A stored rule that no longer compiles is the rule engine's to skip and report (`invalidRulesOf`), never a reason to leave out the
  // type that carries it: the save-time rule checks are off while what a store holds is read.
  return readingStoredRules(() => readStoredMetaParts(stored));
}

function readStoredMetaParts(stored: unknown): { meta: Obj; skipped: string[]; unknown: string[] } {
  const stripped = stripServerOwnedMeta(stored);
  if (!isPlainObject(stripped)) return { meta: {}, skipped: [], unknown: [] };
  const names = new UnknownNames();
  const known = readKnownMeta(stripped, names);
  const unknown = names.list();
  const whole = SpaceMetaBody.safeParse(known);
  if (whole.success) return { meta: whole.data as Obj, skipped: [], unknown };

  const skipped = new UnknownNames();
  const out: Obj = {};
  const accept = (candidate: Obj): Obj | undefined => {
    const part = SpaceMetaBody.safeParse(candidate);
    return part.success ? part.data as Obj : undefined;
  };
  for (const [key, value] of Object.entries(known)) {
    if (key !== PER_TYPE_META_FIELD || !isPlainObject(value)) {
      const part = accept({ [key]: value });
      if (part && Object.hasOwn(part, key)) setOwn(out, key, part[key]); else skipped.add(key);
      continue;
    }
    const kinds: Obj = {};
    for (const [kind, defs] of Object.entries(value)) {
      if (!isPlainObject(defs)) { skipped.add(`${key}.${kind}`); continue; }
      const kept: Obj = {};
      for (const [name, def] of Object.entries(defs)) {
        const part = accept({ [key]: { [kind]: { [name]: def } } });
        const types = isPlainObject(part?.[key]) ? (part![key] as Obj)[kind] : undefined;
        if (isPlainObject(types) && Object.hasOwn(types, name)) setOwn(kept, name, types[name]); else skipped.add(`${kind}:${name}`);
      }
      if (Object.keys(kept).length > 0 || Object.keys(defs).length === 0) setOwn(kinds, kind, kept);
    }
    setOwn(out, key, kinds);
  }
  return { meta: out, skipped: skipped.list(), unknown };
}

/**
 * One type definition for `kind`, parsed with the collection it is filed under — the one answer for the single-type PUT, which parsed
 * `TypeSchemaZ` ALONE and so could not see that `endpoints` on an entity type is refused. `typeName` is the caller's, so a name that
 * names an object's internals is refused here as it is everywhere else.
 */
export function parseTypeSchema(kind: KnowledgeType, typeName: string, input: unknown):
  { ok: true; schema: ParsedTypeSchema } | { ok: false; refusal: Pick<ParseRefusal, 'error' | 'issues'> } {
  const result = TypeSchemasZ.safeParse({ [kind]: { [typeName]: input } });
  if (!result.success) {
    // The whole refusal every parse door sends (`{ error, issues }`, Q-315), on the paths of the body the caller SENT: the definition is
    // parsed under `<kind>.<type>` only so the collection can be seen, and a caller never wrote those two segments.
    const { error, issues } = refusalOfParse(result.error, { unionBranch: branchAboutTheField, under: [kind, typeName] });
    return { ok: false, refusal: { error, issues } };
  }
  const schema = (result.data[kind] as Obj | undefined)?.[typeName];
  if (!isPlainObject(schema)) return { ok: false, refusal: { error: `type '${peerText(typeName, { max: NAME_QUOTED })}' did not parse to a definition`, issues: [] } };
  return { ok: true, schema: schema as unknown as ParsedTypeSchema };
}

/**
 * One inline type definition — `body`, the inline branch or the schema library's entry body, which is built from it — parsed, and
 * checked against the collection it is filed under: the same collection-scope refusal the inline doors make. The library entry names
 * its collection in `knowledgeType`; without the second half `endpoints` on an entity entry was stored, and every space that
 * referenced the entry ran a constraint that could never apply (`Q-215`). The library passes its own body, so the two doors differ in
 * exactly the one field the library refuses (`retention`) and nowhere else.
 */
export function parseInlineDefinition(body: z.ZodType, kind: KnowledgeType, schema: unknown):
  { ok: true; schema: ParsedTypeSchema } | { ok: false; message: string } {
  const result = body.safeParse(schema);
  if (!result.success) return { ok: false, message: refusalOfParse(result.error, { unionBranch: branchAboutTheField }).error };
  const scope = collectionScopeIssues(kind, result.data);
  if (scope.length > 0) return { ok: false, message: scope.map(i => i.message).join(' ') };
  // What one entry contradicts alone is the library doors' to refuse with its causes (`entryDeclarationRefusal`, Q-775 review F1), not a message here.
  // F-46: the entry's rules are judged for the collection it is filed under, as an inline type's are.
  const rules = typeRuleIssues(kind, result.data);
  if (rules.length > 0) return { ok: false, message: refusalOfParse(ruleIssuesError(rules)).error };
  return { ok: true, schema: result.data as ParsedTypeSchema };
}

/**
 * The keys of a library entry's schema — an inline definition's fields, less `retention`, which an entry refuses. Derived from the
 * body, so `deleteFields` recognises every key the entry can hold and a field added to the body is recognised on the same commit.
 */
export const LIBRARY_SCHEMA_KEYS: readonly string[] = Object.freeze(Object.keys(InlineTypeSchemaZ.shape).filter(k => k !== 'retention'));

/**
 * Why a `deleteFields` path names nothing a library entry's schema has, or `undefined` when it names something it can hold (even
 * if it is not set now). The first segment must be a schema key; inside `endpoints` the second must be `from` or `to`. A typo is
 * refused naming it rather than ignored: ignored, the caller believes a constraint was removed while it still validates records.
 */
export function libraryDeletePathProblem(path: string): string | undefined {
  const [head, second, ...rest] = path.split('.');
  if (head === undefined || !LIBRARY_SCHEMA_KEYS.includes(head)) return `'${peerText(path, { max: NAME_QUOTED })}' starts with no key a library schema has`;
  if (head === 'endpoints' && second !== undefined && (!keysOf(InlineTypeSchemaZ.shape.endpoints.unwrap()).has(second) || rest.length > 0)) {
    return `'${peerText(path, { max: NAME_QUOTED })}' names nothing inside endpoints (from, to)`;
  }
  if (head !== 'endpoints' && head !== 'propertySchemas' && head !== 'rules' && second !== undefined) {
    return `'${peerText(path, { max: NAME_QUOTED })}' goes inside ${head}, which holds a single value`;
  }
  return undefined;
}

/**
 * `base` with its type schemas set to `typeSchemas` — for an edit of a space's own definitions, which commits whatever its callback
 * returns and so cannot refuse. The map is parsed against `base` (nothing the map repeats is parsed again, everything it changes is),
 * and a map that does not parse THROWS: the callers hand a map `TypeSchemasZ` parsed or one they built only of `$ref`s, so reaching
 * the throw is a defect to be found, never a refusal to hand a caller.
 */
export function withTypeSchemas(base: SpaceMeta, typeSchemas: unknown): ParsedSpaceMeta {
  const parsed = parseSpaceMeta({ ...base, [PER_TYPE_META_FIELD]: typeSchemas }, { against: base });
  if (!parsed.ok) throw new Error(`a type schema map that was already parsed did not parse: ${parsed.failed.join('; ')}`);
  return parsed.meta;
}

/**
 * A meta that is DERIVED from metas a store already holds, each of which was parsed when it was stored — the effective meta
 * (own definitions laid under each network layer) is the only one. It is the named trusted source, so the cast lives here and
 * nowhere else; anything that arrives from outside goes through {@link parseSpaceMeta}.
 */
export function derivedFromStored(meta: SpaceMeta): ParsedSpaceMeta {
  return meta as ParsedSpaceMeta;
}
