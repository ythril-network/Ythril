/**
 * The type schemas of a space, read from the classes, properties and shapes of an RDF file (bundle-270, slice S8, Q-754; amendments A7, A13).
 * The inverse of `schemaGraph` (`schema-owl-shacl.ts`): a schema this product exports reads back as an equal schema, and a foreign ontology is
 * read as far as a type schema holds it exactly.
 *
 * ## What it prevents
 *
 * - **A schema that looks imported and is not.** Every statement of a type or property the reader takes is a `taken` entry (the field it set,
 *   the value), and every other statement about a term or shape it owns is a `notTaken` entry (the shape or term, the constraint, why): a
 *   statement is never dropped. The counts (`taken`, `notTaken`, `outside`) sum to the file's statements.
 * - **A strict space that accepts what its ontology forbids.** A statement is mapped to a field only where the field holds exactly what it
 *   says: `required`, a one-only edge label and an enumeration come back exactly as strict as they were written, a cardinality no field holds
 *   (`sh:minCount 2`, `sh:maxCount 2`) is named and never rounded, an `xsd:integer` is not a `number`, an exclusive bound is not a `minimum`,
 *   a bare `sh:class` is not an endpoint list (`schema-from-rdf-constraints.ts` holds the table of SHACL Core and the rule behind it).
 * - **A choice nobody made.** A statement CLAIMS a value for a field; a field is believed when its claims agree. A file that contradicts itself
 *   (one property with two datatypes, a class that is also an edge label, two names for one type, an enumeration in the axioms that differs
 *   from the shapes') is a REFUSAL carrying both statements, in every mode, and the answer is the stored schema unchanged. Names that collide
 *   after shortening (two addresses with one local part) are refused with both addresses, never merged and never numbered.
 * - **A write that loses work, or hides what it does.** `mode` says how the answer meets the stored type schemas (an argument, never touched):
 *   `generate` builds a whole schema into a space with no type; `expand` adds the types and properties that are absent; `update` also
 *   changes the stored values the file states. The answer lists each change; none deletes.
 * - **A space-level field.** The answer is type schemas only (amendment A7): the ontology's purpose, validation mode, strict linkage and rules
 *   are named `space-level`, never read.
 *
 * ## The answer
 *
 * `{ typeSchemas, taken, notTaken, changes, refusals, counts }`. `typeSchemas` is what the space's type schemas would be (all four kinds);
 * with a refusal it is the stored schema as it was. The addresses of the file's terms are kept: a term not under the space's own vocabulary
 * becomes the type's or property's `iri`; one the vocabulary names is read to its derived name and carries none.
 *
 * Pure: it reads the quads it is handed, up to the bounds of a schema file ({@link SCHEMA_RDF_MAX_QUADS}, {@link SCHEMA_RDF_MAX_READS}), the space's
 * reverse names and the stored type schemas, and nothing else.
 */
import { IriZ, KNOWLEDGE_TYPES, TypeSchemaZ, refusalOfParse, RDF_TYPE_RELATION_FIELDS, type KnowledgeType } from '@ythril-network/schema';
// Q-778: the label hierarchy fields an edge label is built with, each claimed per target as a type relation is (`LABEL_HIERARCHY_TERMS`).
import { LABEL_HIERARCHY_FIELDS } from '@ythril-network/schema/internal';
import type { Quad } from './literals.js';
import type { AddressNames } from './term-reverse.js';
import { SHACL_CONSTRAINTS, leftoverWhy, type ConstraintRow } from './schema-from-rdf-constraints.js';
import { ClassLines, INHERITED_FROM_MAX } from './schema-from-rdf-class-lines.js';
import {
  addressReadings, chooseName, isLive, mergeClaims, refuseWith, validPropertyKey, validTypeName, writeValue,
  type ClaimGroup, type Draft, type PropDraft, type ReadContext, type SchemaRefusal, type TypeDraft,
} from './schema-from-rdf-drafts.js';
import { schemaReadsText, type SchemaBound } from './schema-from-rdf-intake.js';
import { buildWhole, firstStoredType, meetStored, normalizedStored, type BuiltType, type SchemaChange, type SchemaMode, type StoredTypeSchemas, type TypeSchemasByKind } from './schema-from-rdf-modes.js';
import { settleLabelPairings } from './schema-from-rdf-pairings.js';
import { reservedEdgeNames } from '../spaces/reserved-edge-names.js';
import { discoverDeclared, nameTermsOutsideTheMapping, readDeclared, settleInversePairs } from './schema-from-rdf-owl.js';
import { discoverShapes, readShapes } from './schema-from-rdf-shacl.js';
import {
  Ledger, SCHEMA_RDF_BOUND_NAMES, SCHEMA_RDF_MAX_QUADS, SCHEMA_RDF_MAX_READS, SchemaReadsExceeded, Store,
  type NotTakenEntry, type Place, type SchemaSource, type Stmt, type TakenEntry,
} from './schema-from-rdf-store.js';
import { Texts, writtenLength, type Items, type Text } from './schema-from-rdf-texts.js';

export { SHACL_CONSTRAINTS, SCHEMA_RDF_BOUND_NAMES, SCHEMA_RDF_MAX_QUADS, SCHEMA_RDF_MAX_READS };
export { isSchemaGroup, schemaGroupsOf, schemaReadsText, SCHEMA_DECLARING_CLASSES, SchemaIntake, type SchemaBound } from './schema-from-rdf-intake.js';
export type { ConstraintRow, SchemaChange, SchemaMode, SchemaRefusal, SchemaSource, StoredTypeSchemas, TypeSchemasByKind, TakenEntry, NotTakenEntry };

export interface SchemaFromRdfOptions {
  /** Which declarations to read: `declared` for OWL and RDFS classes and properties, `shacl` for shapes. */
  from: readonly SchemaSource[];
  mode: SchemaMode;
  /** The space's reverse names (`addressNames(meta, source?)`), so addresses under its vocabulary (or a source's) read to their derived names. */
  names: AddressNames;
  /** The type schemas the space has (`meta.typeSchemas`), for `expand` and `update`, and to refuse `generate` into a space with a type. */
  stored?: StoredTypeSchemas;
  /**
   * The labels of the space that hold stored edges, as the import probed them (Q-776): the direction of an `owl:inverseOf` pair the file declares
   * is decided by them. `too-large`: the file named more labels than the probe reads, and such a pair is left undecided. Absent: no label has data.
   */
  labelsWithData?: ReadonlySet<string> | 'too-large';
  /** What the reading may cost, for a caller with less room than {@link SCHEMA_RDF_MAX_READS}: never more than that. */
  maxReads?: number;
}

export interface SchemaFromRdfAnswer {
  typeSchemas: TypeSchemasByKind;
  taken: TakenEntry[];
  notTaken: NotTakenEntry[];
  changes: SchemaChange[];
  refusals: SchemaRefusal[];
  counts: { statements: number; taken: number; notTaken: number; outside: number };
  /** The labels of the file's inverse pairs whose direction the data decides: the import probes them and reads the file again (Q-776). */
  probeLabels?: string[];
}

const SOURCES: readonly string[] = Object.freeze(['declared', 'shacl']);
const MODES: readonly string[] = Object.freeze(['generate', 'expand', 'update']);
const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isIri = (address: string): boolean => IriZ.safeParse(address).success;

/** The first statement a draft's claims and structure give: where a refusal about the draft points when nothing says more. */
function anchorOf(draft: Draft): Stmt | undefined {
  return draft.structure.first()?.stmt ?? draft.claims.first()?.stmt;
}

/** Name every statement the draft holds that is not yet named: it has no name a schema can hold. */
function dropDraft(ctx: ReadContext, draft: Draft, why: 'unreadable-value', message: string): void {
  for (const held of [draft.structure, draft.claims]) for (const { stmt } of held.each()) if (!ctx.ledger.isUsed(stmt)) ctx.ledger.name(stmt, why, message);
}

/** The statements a refusal points at, each once. */
const pointsAt = (...stmts: Array<Stmt | undefined>): Stmt[] => [...new Set(stmts.filter((s): s is Stmt => s !== undefined))];

// -- types: kind, name, collisions -------------------------------------------------------------------------------------------------------

/** The kind of the type `draft` drafts and the first statement that declares it, or undefined for one the file contradicts, which is then refused. */
function kindOf(ctx: ReadContext, draft: TypeDraft): { kind: KnowledgeType; at: Stmt } | undefined {
  const [asClass, asLabel] = [draft.classStmts.first(), draft.labelStmts.first()];
  const at = asClass ?? asLabel;
  if (at === undefined) return undefined;
  if (asClass !== undefined && asLabel !== undefined) {
    refuseWith(ctx, 'contradiction', 'a term is declared both a record type (a class) and an edge label (a property): it cannot be both', [asClass, asLabel]);
    return undefined;
  }
  const first = draft.kinds.first();
  const other = first === undefined ? undefined : draft.kinds.find(k => k.kind !== first.kind);
  if (first !== undefined && other !== undefined) {
    refuseWith(ctx, 'contradiction', `the file gives one type two kinds: ${first.kind} and ${other.kind}`, [first.stmt, other.stmt]);
    return undefined;
  }
  const kind: KnowledgeType = first?.kind ?? (asLabel !== undefined ? 'edge' : 'entity');
  if ((asClass !== undefined) === (kind === 'edge')) {
    refuseWith(ctx, 'contradiction', kind === 'edge' ? 'a class is read as an edge label by its address' : 'a property is read as a record type by its address', [at, first?.stmt ?? at]);
    return undefined;
  }
  return { kind, at };
}

function finalizeTypes(ctx: ReadContext): void {
  const { ledger, store: { texts } } = ctx;
  const isTypeName = texts.reading(validTypeName);
  const live = texts.list<TypeDraft>();
  for (const draft of ctx.types.each()) {
    const read = kindOf(ctx, draft);
    if (read === undefined) { draft.broken = true; continue; }
    const { kind, at } = read;
    const local = ctx.localName(draft.term.text);
    if (local !== null) draft.nameBy(local, 'local', 'declared');
    const choice = chooseName(draft.names, isTypeName);
    if (!choice.ok) {
      draft.broken = true;
      if (choice.reason === 'conflict') {
        refuseWith(ctx, 'contradiction', `a type has two names: ${choice.a.text.write()} and ${choice.b.text.write()}`, pointsAt(choice.a.stmt ?? at, choice.b.stmt ?? at));
      } else {
        const message = choice.reason === 'invalid' ? 'a name no schema can hold (empty, too long, or an object\'s internals)' : 'no name: no label, and the address has no local part';
        for (const stmts of [draft.classStmts, draft.labelStmts]) for (const s of stmts.each()) ledger.name(s, 'unreadable-value', message);
      }
      continue;
    }
    const name = choice.name.write();
    const where: Place = { kind, type: name };
    draft.kind = kind;
    draft.name = choice.name;
    draft.place = where;
    for (const c of choice.agreeing.each()) if (c.stmt !== undefined) ledger.take(c.source, c.stmt, '(name)', where);
    for (const c of choice.demoted.each()) if (c.stmt !== undefined) ledger.name(c.stmt, 'second-value', `the type is named ${name}, by its address or its other names: this ${c.level} says another`, where);
    live.add(draft);
  }
  for (const draft of live.each()) {
    if (!isLive(draft)) continue;
    const named = ctx.byName[draft.kind];
    const held = named.get(draft.name);
    if (held === undefined) { named.set(draft.name, draft); continue; }
    const first = (d: TypeDraft): Stmt | undefined => d.classStmts.first() ?? d.labelStmts.first();
    refuseWith(ctx, 'name-collision', `two addresses give one name: ${held.term.text.write()} and ${draft.term.text.write()} are both the ${draft.kind} type ${draft.place.type}`,
      [first(held), first(draft)].filter((s): s is Stmt => s !== undefined));
    held.broken = true;
    named.delete(draft.name);
    draft.broken = true;
  }
}

// -- fields: claims, merged, taken, built -------------------------------------------------------------------------------------------------

/** Take what a draft's structural statements name, now that it has its place. */
function emitStructure(ctx: ReadContext, draft: Draft, where: Place): void {
  for (const s of draft.structure.each()) ctx.ledger.take(s.source, s.stmt, s.field, where, s.value, s.declared === undefined ? {} : { declared: s.declared });
}

/** The fields that list targets, each claimed on its own. */
const TARGET_FIELDS: readonly string[] = Object.freeze([...RDF_TYPE_RELATION_FIELDS, ...LABEL_HIERARCHY_FIELDS]);

/** The believed fields of a type or a property, their values as the definition holds them. */
class Fields {
  /** The fields that hold one value, with the first statement that claims it. */
  readonly #plain = new Map<string, { readonly value: unknown; readonly stmt: Stmt }>(); // bounded: the fields of a schema
  /** The fields that list others by name: each name, its value and its text. */
  readonly #listed = new Map<string, Items<{ readonly name: Text; readonly value: unknown }>>(); // bounded: the fields of a schema that list others by name
  /** The first statement of a field other than the type's address and its reference to a library entry. */
  own: Stmt | undefined;

  constructor(readonly texts: Texts) {}

  add({ field, target, first }: ClaimGroup, value: unknown): void {
    if (field !== '$ref' && field !== 'iri') this.own ??= first.stmt;
    if (target === undefined) { this.#plain.set(field, { value, stmt: first.stmt }); return; }
    let listed = this.#listed.get(field);
    if (listed === undefined) { listed = this.texts.list(); this.#listed.set(field, listed); }
    listed.add({ name: target, value });
  }
  of(field: string): unknown { return this.#plain.get(field)?.value; }
  stmtOf(field: string): Stmt | undefined { return this.#plain.get(field)?.stmt; }
  /** What `field` lists, in the order the file states it. */
  listed(field: string): Items<{ readonly name: Text; readonly value: unknown }> { return this.#listed.get(field) ?? this.texts.list(); }
}

/**
 * Believe the claims of a draft: a field whose claims agree is its value and each claim is taken; a field whose claims differ is a refusal
 * naming two of them. A description is the exception: a type holds one, the first (shapes before axioms) wins and a different second is named.
 */
function settle(ctx: ReadContext, draft: Draft, where: Place): Fields | undefined {
  const { ledger, store: { texts } } = ctx;
  const described = draft.claims.where(c => c.field === 'description');
  const winner = described.find(c => c.source === 'shacl') ?? described.first();
  for (const c of described.each()) if (c.value !== winner?.value) ledger.name(c.stmt, 'second-value', 'a type or property holds one description: the first the file states is kept', where);
  const merged = mergeClaims(texts, draft.claims, c => c.field !== 'description' || c.value === winner?.value);
  for (const { field, target, a, b } of merged.conflicts.each()) {
    const stated = target === undefined ? field : `${field}.${target.write()}`;
    const [one, other] = [a, b].map(c => String(JSON.stringify(writeValue(texts, c.value).value)));
    refuseWith(ctx, 'contradiction', `${stated} is stated two ways: ${one} and ${other}`, [a.stmt, b.stmt], { where, field: stated });
  }
  if (merged.conflicts.size > 0) return undefined;
  const fields = new Fields(texts);
  for (const group of merged.fields.each()) {
    const { field, target, first, claims } = group;
    // Every value claimed as an address is the text of one the file names.
    if (field === 'iri' && !texts.reading(isIri)(first.value as Text)) {
      for (const c of claims.each()) ledger.name(c.stmt, 'unreadable-value', 'an address a schema can hold (an absolute address with no character an RDF writer cannot spell)', where);
      continue;
    }
    const { value, characters } = writeValue(texts, first.value);
    texts.build(characters);
    fields.add(group, value);
    // A target of a type relation or of a label hierarchy is taken as the field it builds (Q-778), so a pairing the table refuses, and a stored field
    // that `expand` keeps, retire it. A rule is a field of its own.
    const taken = target === undefined || TARGET_FIELDS.includes(field) ? field : `${field}.${target.write()}`;
    for (const c of claims.each()) ledger.take(c.source, c.stmt, taken, where, value, { characters });
  }
  return fields;
}

/** The definition of a property from its believed fields. */
function propertyDef(fields: Fields): Record<string, unknown> {
  const def: Record<string, unknown> = {};
  for (const field of ['iri', 'description', 'type', 'enum', 'minimum', 'maximum', 'pattern', 'mergeFn', 'carries', 'renamedFrom']) {
    const value = fields.of(field);
    if (value !== undefined) def[field] = value;
  }
  if (fields.of('required') === true) def['required'] = true;
  const dflt = fields.of('default');
  if (dflt !== undefined) def['default'] = dflt;
  return def;
}

/** The definition of a type from its believed fields and its properties. */
function typeDef(fields: Fields, props: Record<string, unknown>): Record<string, unknown> {
  const def: Record<string, unknown> = {};
  const ref = fields.of('$ref');
  if (ref !== undefined) { def['$ref'] = ref; return def; }
  for (const field of ['iri', 'description', 'namingPattern', 'renamedFrom']) {
    const value = fields.of(field);
    if (value !== undefined) def[field] = value;
  }
  const retention: Record<string, unknown> = {};
  for (const member of ['days', 'contentDays']) { const v = fields.of(`retention.${member}`); if (v !== undefined) retention[member] = v; }
  if (Object.keys(retention).length > 0) def['retention'] = retention;
  const embeddings = fields.of('suppressEmbeddings');
  if (embeddings !== undefined) def['suppressEmbeddings'] = embeddings;
  const due = fields.of('whenDuePasses');
  if (due !== undefined) def['whenDuePasses'] = due;
  const endpoints: Record<string, unknown> = {};
  for (const side of ['from', 'to']) { const v = fields.of(`endpoints.${side}`); if (v !== undefined) endpoints[side] = v; }
  if (Object.keys(endpoints).length > 0) def['endpoints'] = endpoints;
  if (fields.of('functional') === true) def['functional'] = true;
  if (fields.of('inverseFunctional') === true) def['inverseFunctional'] = true;
  if (fields.of('symmetric') === true) def['symmetric'] = true;
  if (fields.of('transitive') === true) def['transitive'] = true;
  const inverse = fields.of('inverseOf');
  if (inverse !== undefined) def['inverseOf'] = inverse;
  // Q-770: one claim per target, gathered in code-unit order, the order the export writes them in. Q-778: an edge label's hierarchy (`subLabelOf`,
  // `equivalentLabel`) is claimed the same way.
  for (const field of TARGET_FIELDS) {
    const targets = fields.listed(field);
    if (targets.size > 0) def[field] = Array.from(targets.sorted((a, b) => a.name.compare(b.name)).each(), t => t.value);
  }
  const rules = fields.listed('rules');
  if (rules.size > 0) {
    const held: Record<string, unknown> = {};
    for (const { name, value } of rules.each()) held[name.write()] = value;
    def['rules'] = held;
  }
  if (Object.keys(props).length > 0) def['propertySchemas'] = props;
  return def;
}

/**
 * The name of the property draft of ANOTHER type, read before that type's properties are built: the strongest name it states, else the local part of
 * its address (which `buildProperties` gives every draft as its weakest name). The property being built asks its own chosen name.
 */
function nameOfHeld(ctx: ReadContext, prop: PropDraft): Text | null {
  if (prop.called === undefined) {
    const choice = chooseName(prop.names, ctx.store.texts.reading(validPropertyKey));
    prop.called = choice.ok ? choice.name : ctx.localName(prop.term.text);
  }
  return prop.called;
}

/** Does a class the file makes the type of `prop` inherit from hold a property called `name` at the same address? */
function isHeldAbove(ctx: ReadContext, prop: PropDraft, name: Text): boolean {
  const holders = ctx.holders.get(prop.term);
  if (holders === undefined || holders.size <= 1) return false;
  const inherited = ctx.lines.above(prop.owner.term);
  const holdsIt = (held: PropDraft | undefined): boolean => held !== undefined && nameOfHeld(ctx, held) === name;
  // The shorter list is gone through: those who hold the address, once the line above the type is known, or the line.
  return inherited.isWhole && holders.size < inherited.size
    ? holders.some(held => inherited.has(held.owner.term) && holdsIt(held))
    : inherited.some(node => holdsIt(ctx.drafts.get(node)?.prop(prop.term)));
}

/**
 * A sub-type's property at an address a class the file makes it inherit from holds a property of the SAME NAME at (its `iri`, `schema:name`) is the
 * sub-type's redeclaration of that property (bundle-277 H2, design Q2): the address is the ancestor's, so it is no `iri` of the sub-type's own, and
 * the statement that claimed it is read as the declaration. An equivalent of the type is no ancestor (two equivalent types that share an `iri` both
 * keep it), and a property of another name at the address is the sub-type's own (R4-3). The walk of the inherited classes is bounded
 * ({@link INHERITED_FROM_MAX}): where it stopped before it could place an `iri`, the `iri` is left out and its statement is named `too-large` (and not taken), so the
 * import never keeps an address as the type's own in silence.
 */
function dropInheritedIri(ctx: ReadContext, prop: PropDraft, name: Text, placed: Place): void {
  if (!prop.claims.some(c => c.field === 'iri')) return;
  if (isHeldAbove(ctx, prop, name)) {
    for (const c of prop.unclaim('iri').each()) prop.structural('(declaration)', c.stmt, c.source);
  } else if (ctx.lines.isCut(prop.owner.term)) {
    // A statement named is not also taken (R6-4): taken wins in the ledger's counts, and the report would count it taken.
    for (const c of prop.unclaim('iri').each()) {
      ctx.ledger.name(c.stmt, 'too-large', `the type inherits from more than ${INHERITED_FROM_MAX} classes, the most the reader walks: whether this address is an ancestor's is not read, so the iri is left out`, placed);
    }
  }
}

/** The properties of a type, named and settled: their names (refused when two addresses give one), their claims, their definitions. */
function buildProperties(ctx: ReadContext, draft: TypeDraft, where: Place): Record<string, unknown> {
  const { ledger, store: { texts } } = ctx;
  const isPropertyKey = texts.reading(validPropertyKey);
  const out: Record<string, unknown> = {};
  const held = new Map<Text, PropDraft>();
  const named = texts.list<{ prop: PropDraft; placed: Place & { prop: string } }>();
  const refused = new Set<PropDraft>();
  for (const prop of draft.properties.each()) {
    const at = anchorOf(prop);
    const local = ctx.localName(prop.term.text);
    if (local !== null) prop.nameBy(local, 'local', 'declared');
    const choice = chooseName(prop.names, isPropertyKey);
    if (!choice.ok) {
      refused.add(prop);
      if (choice.reason === 'conflict') {
        refuseWith(ctx, 'contradiction', `a property has two names: ${choice.a.text.write()} and ${choice.b.text.write()}`, pointsAt(choice.a.stmt ?? at, choice.b.stmt ?? at), { where });
      } else dropDraft(ctx, prop, 'unreadable-value', choice.reason === 'invalid' ? 'a name no schema can hold as a property key' : 'no name: no label, and the address has no local part');
      continue;
    }
    const name = choice.name.write();
    const placed = { ...where, prop: name };
    dropInheritedIri(ctx, prop, choice.name, placed);
    for (const c of choice.agreeing.each()) if (c.stmt !== undefined) ledger.take(c.source, c.stmt, '(key)', placed);
    for (const c of choice.demoted.each()) if (c.stmt !== undefined) ledger.name(c.stmt, 'second-value', `the property is named ${name}, by its address or its other names: this ${c.level} says another`, placed);
    const other = held.get(choice.name);
    if (other !== undefined) {
      refuseWith(ctx, 'name-collision', `two addresses give one name: ${other.term.text.write()} and ${prop.term.text.write()} are both the property ${name} of ${where.kind} type ${where.type}`,
        [anchorOf(other), at].filter((s): s is Stmt => s !== undefined), { where });
      refused.add(other);
      refused.add(prop);
      continue;
    }
    held.set(choice.name, prop);
    named.add({ prop, placed });
  }
  for (const { prop, placed } of named.each()) {
    if (refused.has(prop)) continue;
    emitStructure(ctx, prop, placed);
    const fields = settle(ctx, prop, placed);
    if (fields === undefined) continue;
    texts.build(writtenLength(placed.prop));
    out[placed.prop] = propertyDef(fields);
  }
  return out;
}

/** The types the file builds, settled; each is checked by the schema package's own parse before it is answered. */
function buildTypes(ctx: ReadContext): BuiltType[] {
  const { texts } = ctx.store;
  const built = texts.list<BuiltType>();
  for (const draft of ctx.types.each()) {
    if (!isLive(draft)) continue;
    const where = draft.place;
    emitStructure(ctx, draft, where);
    const props = buildProperties(ctx, draft, where);
    const fields = settle(ctx, draft, where);
    if (fields === undefined) continue;
    const ref = fields.stmtOf('$ref');
    if (ref !== undefined && (fields.own !== undefined || Object.keys(props).length > 0)) {
      refuseWith(ctx, 'contradiction', 'a type refers to a library entry and also states fields of its own', [ref, ...(fields.own === undefined ? [] : [fields.own])], { where });
      continue;
    }
    const def = typeDef(fields, props);
    const parsed = TypeSchemaZ.safeParse(def);
    if (!parsed.success) {
      refuseWith(ctx, 'invalid-schema', `the ${where.kind} type ${where.type} read from the file is no type schema: ${refusalOfParse(parsed.error).error}`, [], { where });
      continue;
    }
    texts.build(writtenLength(where.type));
    built.add({ kind: where.kind, name: where.type, def });
  }
  return [...built.sorted((a, b) => KNOWLEDGE_TYPES.indexOf(a.kind) - KNOWLEDGE_TYPES.indexOf(b.kind) || byName(a.name, b.name)).each()];
}

/**
 * The refusal of `generate` into a space that already holds a type, or null: the one "space has types" question the mapping asks, and the
 * inference asks it through here too when no declaration is read (Q-755), never a copy.
 */
export function generateRefusal(mode: SchemaMode, stored: StoredTypeSchemas | undefined): SchemaRefusal | null {
  if (mode !== 'generate') return null;
  const have = firstStoredType(normalizedStored(stored));
  return have === undefined ? null : { code: 'schema-not-empty', message: `generate builds into a space with no type, and this one has ${have}: use expand or update`, statements: [] };
}

// -- the entry -------------------------------------------------------------------------------------------------------------------------------

function checkOptions(options: SchemaFromRdfOptions): void {
  if (!Array.isArray(options.from) || options.from.length === 0 || options.from.some(f => !SOURCES.includes(f))) {
    throw new TypeError('from names the declarations to read: declared (OWL and RDFS classes and properties), shacl (shapes), or both');
  }
  if (!MODES.includes(options.mode)) throw new TypeError('mode is generate, expand or update');
  if (options.names === undefined || options.names === null) throw new TypeError('names are the space\'s reverse names (addressNames)');
}

/** A term of an export's vocabulary, by the default spelling (`<base>vocab/<kind>/<name>`): its group is the exporting space's base. */
const VOCAB_TERM = /^(.+\/)vocab\/(?:entity|fact|chrono|edge)\//;

/**
 * The refusals with the way out added when the file is another space's export read as this space's (Q-778 drive observation O1): none of its
 * terms reads as one of the space's, so every label came back as a class-and-property contradiction in words that named neither the file's base
 * nor `sourceBase`. When no source was given, every refusal names statements, and every subject of them is a vocabulary term under one base other
 * than the space's, each refusal says so and names `sourceBase`. Any other refusal is left as it is.
 */
function withSourceBaseHint(texts: Texts, refusals: SchemaRefusal[], names: AddressNames): SchemaRefusal[] {
  const own = names.sides[0];
  if (own === undefined || refusals.length === 0 || names.sides.some(s => s.of === 'source')) return refusals;
  let base: string | undefined;
  for (const refusal of refusals) {
    if (refusal.statements.length === 0) return refusals;
    for (const { subject } of refusal.statements) {
      const under = VOCAB_TERM.exec(subject)?.[1];
      if (under === undefined || (base !== undefined && under !== base)) return refusals;
      base = under;
    }
  }
  if (base === undefined || base === own.base) return refusals;
  const hint = ` (every term of the file sits under ${base}, which is not this space's base ${own.base}: if the file is another space's export, read it with sourceBase ${base})`;
  return refusals.map(r => {
    texts.keep(hint.length);
    return { ...r, message: `${r.message}${hint}` };
  });
}

/** The answer for a file past a bound: refused whole, with the bound named. The stored schema stands and nothing is taken, since a schema built from a part of a file is none. */
function refusedForSize(options: SchemaFromRdfOptions, statements: number, bound: SchemaBound, message: string): SchemaFromRdfAnswer {
  return {
    typeSchemas: normalizedStored(options.stored), taken: [], notTaken: [], changes: [],
    refusals: [{ code: 'too-large', message, statements: [], bound }],
    counts: { statements, taken: 0, notTaken: 0, outside: statements },
  };
}

/**
 * The type schemas the classes, properties and shapes of `quads` give, and what became of each statement. Never throws for what a file says:
 * a contradiction, a collision, a stored schema `generate` may not build into, a file over {@link SCHEMA_RDF_MAX_QUADS} and one whose reading costs more
 * than {@link SCHEMA_RDF_MAX_READS} are `refusals`. The statements are taken in one by one, no further than the first bound.
 *
 * @throws TypeError for options that are none (a mode that is not one, no source of declarations, no names).
 */
export function schemaFromRdf(quads: Iterable<Quad>, options: SchemaFromRdfOptions): SchemaFromRdfAnswer {
  checkOptions(options);
  const limit = Math.min(options.maxReads ?? SCHEMA_RDF_MAX_READS, SCHEMA_RDF_MAX_READS);
  let statements = 0;
  try {
    const store = new Store(new Texts(limit));
    for (const quad of quads) {
      statements += 1;
      if (statements > SCHEMA_RDF_MAX_QUADS) {
        return refusedForSize(options, statements, { name: SCHEMA_RDF_BOUND_NAMES.quads, limit: SCHEMA_RDF_MAX_QUADS }, `a schema file holds at most ${SCHEMA_RDF_MAX_QUADS} statements`);
      }
      store.add(quad);
    }
    return readSchema(store, options);
  } catch (err) {
    if (!(err instanceof SchemaReadsExceeded)) throw err;
    return refusedForSize(options, statements, { name: SCHEMA_RDF_BOUND_NAMES.reads, limit }, schemaReadsText(limit));
  }
}

/** {@link schemaFromRdf} for the statements `store` holds. @throws SchemaReadsExceeded */
function readSchema(store: Store, options: SchemaFromRdfOptions): SchemaFromRdfAnswer {
  const { texts } = store;
  const ledger = new Ledger(store);
  const storedEdges: Readonly<Record<string, unknown>> = options.stored?.edge ?? {};
  const ctx: ReadContext = {
    store, ledger, lines: new ClassLines(store), ...addressReadings(texts, options.names), types: texts.list(), drafts: new Map(), holders: new Map(),
    byName: { entity: new Map(), fact: new Map(), chrono: new Map(), edge: new Map() }, owned: new Set(), refusals: [], reifiers: texts.list(), skip: new Set(),
    labelsWithData: options.labelsWithData ?? new Set(), storedEdge: texts.reading(label => (Object.hasOwn(storedEdges, label) ? storedEdges[label] : undefined)),
    probeLabels: new Set(), handled: new Set(),
  };
  const sources = new Set<SchemaSource>(options.from);
  if (sources.has('declared')) discoverDeclared(ctx);
  if (sources.has('shacl')) discoverShapes(ctx);
  finalizeTypes(ctx);
  if (sources.has('declared')) settleInversePairs(ctx);
  if (sources.has('declared')) readDeclared(ctx);
  if (sources.has('shacl')) readShapes(ctx);
  const built = buildTypes(ctx);
  // The edge labels the file built, settled against the table of contradicting declarations: mapped or named, never handed on to be refused whole.
  settleLabelPairings(built, ledger, reservedEdgeNames());
  ledger.sweep(ctx.owned, stmt => leftoverWhy(store.shortOf(stmt.predicate)));
  if (sources.has('declared')) nameTermsOutsideTheMapping(ledger);

  const stored = normalizedStored(options.stored);
  const notEmpty = generateRefusal(options.mode, options.stored);
  if (notEmpty) ctx.refusals.push(notEmpty);
  let result: { typeSchemas: TypeSchemasByKind; changes: SchemaChange[] };
  if (ctx.refusals.length > 0) result = { typeSchemas: stored, changes: [] };
  else if (options.mode === 'generate') result = buildWhole(built);
  else result = meetStored(options.mode, built, options.stored, ledger);
  const entries = ledger.entries();
  return {
    typeSchemas: result.typeSchemas, taken: entries.taken, notTaken: entries.notTaken, changes: result.changes, refusals: withSourceBaseHint(texts, ctx.refusals, options.names), counts: entries.counts,
    ...(ctx.probeLabels.size > 0 ? { probeLabels: Array.from(ctx.probeLabels, label => label.write()).sort(byName) } : {}),
  };
}
