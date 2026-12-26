/**
 * The types and properties a schema file declares, as drafts: what each statement claims, before any claim is believed (bundle-270, slice S8).
 *
 * ## What it prevents
 *
 * - **A choice nobody made.** A statement does not set a field, it CLAIMS a value for it; a draft collects every claim, and {@link mergeClaims}
 *   believes a field only when its claims agree. Two claims that differ are a contradiction the caller refuses with both statements, never the
 *   first, never the stricter one.
 * - **A name read from the wrong place.** A type or property is named by the address the space's own rules give it (a vocabulary address, a
 *   shape address), else by its label, else by the local part of its address: {@link chooseName} reads the strongest level that speaks and
 *   refuses two names at that level, so `rdfs:label "Thing"` beside `sh:name "Item"` is a contradiction and a label under a vocabulary address
 *   that names another type is named, not obeyed.
 * - **A name that cannot be a key.** A name must be one a schema can hold (a type name as `isDeclarableTypeName`, a property key as the schema
 *   package reads one); one that is none is no type, never a rewritten one.
 *
 * Pure.
 */
import { isDeepStrictEqual } from 'node:util';
import { UCUM_CODE_MAX, readUcum, type KnowledgeType } from '@ythril-network/schema';
import { isDeclarableTypeName, isObjectInternalKey } from '@ythril-network/schema/internal';
import { overCodePoints } from '../util/code-points.js';
import type { IriTerm, BlankTerm } from './literals.js';
import { recordOfAddress, termOfIri, type AddressNames } from './term-reverse.js';
import { FIXED_TERM_IRIS } from './term-iri.js';
import { OWL, RDFS, plainText, stmtRef, type Ledger, type Place, type SchemaSource, type StatementRef, type Stmt, type Store } from './schema-from-rdf-store.js';

/** One statement's claim on a field of a type or a property (`field` is a path: `minimum`, `retention.days`, `endpoints.from`, `rules.<name>`). */
export interface Claim { field: string; value: unknown; stmt: Stmt; source: SchemaSource; order: number }

/** How strongly a name is stated: by an address the space's rules read, by a label, by the name the space's own schema gives the address, by the local part of an address. */
export type NameLevel = 'address' | 'label' | 'stored' | 'local';
export interface NameCandidate { text: string; level: NameLevel; stmt?: Stmt; source: SchemaSource }

/** A statement that names something rather than sets a field (`(declaration)`, `(owner)`, `(reifier)`): taken once the draft has its name. */
export interface Structural { stmt: Stmt; field: string; source: SchemaSource; value?: unknown; declared?: boolean }

/** Something that collects claims, structural statements and name candidates. */
export class Draft {
  readonly claims: Claim[] = [];
  readonly names: NameCandidate[] = [];
  readonly structure: Structural[] = [];

  claim(field: string, value: unknown, stmt: Stmt, source: SchemaSource): void {
    this.claims.push({ field, value, stmt, source, order: this.claims.length });
  }
  /** `stmt` is read as `field` (a pseudo-field) of this draft. */
  structural(field: string, stmt: Stmt, source: SchemaSource, extra: { value?: unknown; declared?: boolean } = {}): void {
    this.structure.push({ stmt, field, source, ...extra });
  }
  nameBy(text: string, level: NameLevel, source: SchemaSource, stmt?: Stmt): void {
    this.names.push({ text, level, source, ...(stmt === undefined ? {} : { stmt }) });
  }
}

/** A property of a draft type, identified by its term's address within the type. */
export class PropDraft extends Draft {
  name: string | undefined;
  constructor(readonly termIri: string) { super(); }
}

/** A type the file declares: a class, or an edge label, by the address of its term. */
export class TypeDraft extends Draft {
  kind: KnowledgeType | undefined;
  name: string | undefined;
  /** A draft the file contradicts or cannot name: it is read no further. */
  broken = false;
  /** The statements that make the term a class, and those that make it an edge label (a term that is both is a contradiction). */
  readonly classStmts: Stmt[] = [];
  readonly labelStmts: Stmt[] = [];
  readonly kinds: Array<{ kind: KnowledgeType; stmt: Stmt; source: SchemaSource }> = [];
  readonly shapes: Array<IriTerm | BlankTerm> = [];
  readonly props = new Map<string, PropDraft>();
  constructor(readonly termIri: string) { super(); }

  prop(termIri: string): PropDraft {
    let draft = this.props.get(termIri);
    if (draft === undefined) { draft = new PropDraft(termIri); this.props.set(termIri, draft); }
    return draft;
  }
}

/** Why a file is refused: it contradicts itself, two addresses give one name, the space has a schema already, or the file is too large. */
export type RefusalCode = 'contradiction' | 'name-collision' | 'schema-not-empty' | 'too-large' | 'invalid-schema';

/** A refusal: in words, and the statements it is about (two at least for a contradiction and a collision). */
export interface SchemaRefusal { code: RefusalCode; message: string; statements: StatementRef[]; where?: Place; field?: string }

/** What the two readers share while they read one file. */
export interface ReadContext {
  readonly store: Store;
  readonly ledger: Ledger;
  readonly names: AddressNames;
  /** The types the file declares, by the address of their term. */
  readonly drafts: Map<string, TypeDraft>;
  /** The types by kind and name, once named. */
  readonly byName: Map<string, TypeDraft>;
  /** The subjects (index keys) whose every statement the reader answers for. */
  readonly owned: Set<string>;
  readonly refusals: SchemaRefusal[];
  /** The addresses of classes that are an edge label's reifiers. */
  readonly reifiers: string[];
  /** The addresses the declarations of which contradict each other: read no further. */
  readonly skip: Set<string>;
  /**
   * The labels of the space that hold stored edges, as the import probed them (Q-776), or `too-large` when the file's inverse pairs name more
   * labels than the probe reads: an inverse pair's stored direction is decided by them (`settleInversePairs`).
   */
  readonly labelsWithData: ReadonlySet<string> | 'too-large';
  /** The space's stored edge labels (`meta.typeSchemas.edge`): a stored inverse declaration wins on expand and update. */
  readonly storedEdges: Readonly<Record<string, unknown>>;
  /** Out: the labels of the inverse pairs whose direction the data decides, which the import probes before it reads the file again. */
  readonly probeLabels: Set<string>;
  /** The numbers of the statements a pair or a node reader already answered for, so a later reader of the same subject passes them over. */
  readonly handled: Set<number>;
}

/** What a term's address says of itself under the space's names (and a source's). */
export type TermReading =
  /** Under no name of the space's: its address is its own. `stored` is the type or property the space's own schema gives that explicit address, if it does. */
  | { how: 'foreign'; stored?: { kind: KnowledgeType; type: string; prop?: string } }
  | { how: 'derived'; kind: KnowledgeType | 'file'; type: string | null; prop?: string }
  | { how: 'rejected'; why: 'no-field' | 'unreadable-value'; message: string };

/** The address of a type or property term, read by the space's rules: derived from its vocabulary, foreign, or no term the schema can hold. */
export function readTerm(ctx: Pick<ReadContext, 'names'>, address: string): TermReading {
  const read = termOfIri(address, ctx.names);
  switch (read.answer) {
    case 'foreign':
      // Under the space's base (or a source's) lie its records, its ontology and its agents: no term of a schema has an address there.
      return recordOfAddress(address, ctx.names).answer === 'foreign' ? { how: 'foreign' }
        : { how: 'rejected', why: 'no-field', message: 'it is an address under the space\'s base, where its records, ontology and agents live, so no type or property is mapped to it' };
    case 'refused': return { how: 'rejected', why: 'unreadable-value', message: read.message };
    case 'product': return { how: 'rejected', why: 'no-field', message: 'it is a term of the product\'s own vocabulary, which no type or property of a schema is' };
    case 'mapper-predicate': return { how: 'rejected', why: 'no-field', message: 'it is a predicate the record mapper writes on every record, so no property of a schema is mapped to it' };
    case 'term': {
      const owner = read.owners[0];
      if (owner === undefined) return { how: 'foreign' };
      // An address the space's own schema declares outside its vocabulary is an explicit `iri` of a stored term: it is the file's own address,
      // which the space knows by a name. One under its vocabulary is the derived name, whether the schema declares the term or not.
      if (read.how === 'schema' && !ctx.names.sides.some(side => address.startsWith(side.vocab))) {
        return owner.kind === 'file' || owner.type === null ? { how: 'foreign' }
          : { how: 'foreign', stored: { kind: owner.kind, type: owner.type, ...(owner.prop === undefined ? {} : { prop: owner.prop }) } };
      }
      return { how: 'derived', kind: owner.kind, type: owner.type, ...(owner.prop === undefined ? {} : { prop: owner.prop }) };
    }
  }
}

const FIXED_LABEL_IRIS: ReadonlySet<string> = new Set(Object.values(FIXED_TERM_IRIS));
const isFixedLabel = (name: string): boolean => Object.hasOwn(FIXED_TERM_IRIS, name);

/**
 * Is the term at `iri`, read as `read`, a fixed edge label (Q-769): OWL's own `owl:sameAs` or `owl:differentFrom`, or the vocabulary's
 * `edge/sameAs` an older export wrote? A space with RDF on has them by construction, so a file's declaration of one, by an axiom or by a shape
 * aimed at it, is no own edge type (Q-776). An own term that holds one of the OWL addresses as its `iri` keeps it, and is read as that term.
 * ONE question for the OWL and the SHACL reader: a reader that did not ask it would build an own `sameAs` type an RDF-on space refuses.
 */
export function isFixedLabelTerm(read: TermReading, iri: string): boolean {
  if (read.how === 'derived') return read.kind === 'edge' && read.prop === undefined && read.type !== null && isFixedLabel(read.type);
  if (read.how !== 'foreign') return false;
  if (read.stored === undefined) return FIXED_LABEL_IRIS.has(iri);
  return read.stored.kind === 'edge' && read.stored.prop === undefined && isFixedLabel(read.stored.type);
}
/** What a fixed label's declaration is named with. */
export const FIXED_LABEL_TEXT = 'a fixed label of a space with RDF on (OWL\'s own owl:sameAs or owl:differentFrom): the space has it by construction, so it is no edge type of its own';

/** The `owl:equivalentClass` statements of a file read backwards (object to subjects), made once per file: an equivalence holds both ways. */
const EQUIVALENTS_BACK = new WeakMap<Store, ReadonlyMap<string, readonly string[]>>();
/** The answers of {@link classesInheritedFrom} per file, by class: bounded by the file's classes. */
const INHERITED_FROM = new WeakMap<Store, Map<string, ReadonlySet<string>>>();

function equivalentsBack(store: Store): ReadonlyMap<string, readonly string[]> {
  const held = EQUIVALENTS_BACK.get(store);
  if (held !== undefined) return held;
  const out = new Map<string, string[]>();
  for (const { quad } of store.all) {
    if (quad.predicate.value !== OWL('equivalentClass') || quad.subject.kind !== 'iri' || quad.object.kind !== 'iri') continue;
    (out.get(quad.object.value) ?? out.set(quad.object.value, []).get(quad.object.value)!).push(quad.subject.value);
  }
  EQUIVALENTS_BACK.set(store, out);
  return out;
}

/**
 * How many classes one walk of {@link classesInheritedFrom} takes in: the nearest ones, a chain read as far as this and no further. A file of N
 * classes in one chain would otherwise hold the whole chain per class (N squared entries, a container's memory at a few ten thousands); a class past
 * the bound is read by the ancestors within it. The bound is exact: no walk, nor the equivalents of one class, adds a class past it. A walk that left
 * a class out says so ({@link inheritedFromWasCut}), and the reader names every `iri` it could not place by the ancestors it read as `too-large`
 * (`dropInheritedIri`): the `iri` is left out, and the statement is named and not taken.
 */
export const INHERITED_FROM_MAX = 256;
/** A walk's answer is kept for the next ask only when it is this small: the answers of a long chain are made again, never held per class. */
const INHERITED_FROM_KEPT_MAX = 32;

/** Whether a walk left a class out because of the bound, set by the first function to do so. */
interface Cut { cut: boolean }

/**
 * The class at `address` and every class the file makes it equivalent to, either way, transitively; at most {@link INHERITED_FROM_MAX}, and a class
 * left out for that is said in `cut`.
 */
function equivalenceClassOf(ctx: Pick<ReadContext, 'store'>, back: ReadonlyMap<string, readonly string[]>, address: string, cut: Cut): Set<string> {
  const out = new Set([address]);
  const stack = [address];
  while (stack.length > 0) {
    const at = stack.pop()!;
    const next = [...ctx.store.ofIri(at, OWL('equivalentClass')).flatMap(s => (s.quad.object.kind === 'iri' ? [s.quad.object.value] : [])), ...(back.get(at) ?? [])];
    for (const c of next) {
      if (out.has(c)) continue;
      if (out.size >= INHERITED_FROM_MAX) { cut.cut = true; return out; }
      out.add(c);
      stack.push(c);
    }
  }
  return out;
}

/** The answers of {@link classesInheritedFrom} that stopped at the bound: a class was left out of them. */
const CUT_AT_BOUND = new WeakSet<ReadonlySet<string>>();

/** Did the walk that gave `inherited` ({@link classesInheritedFrom}) leave a class out because of {@link INHERITED_FROM_MAX}? */
export function inheritedFromWasCut(inherited: ReadonlySet<string>): boolean {
  return CUT_AT_BOUND.has(inherited);
}

/**
 * The classes the file makes the class at `termIri` inherit from: the classes its `rdfs:subClassOf` statements reach, and those of the classes it
 * is equivalent to, with every class they are equivalent to, transitively; never the class itself or its own equivalents (two equivalent types are
 * no ancestors of one another: both name a property both declare). Read from the statements, so it answers before any type is built, nearest first
 * and at most {@link INHERITED_FROM_MAX} classes. A shape of a sub-type whose path is the address such a class holds a property at is the
 * sub-type's redeclaration of it, and so is an `iri` of the sub-type's own at such an address (bundle-277 H2, design Q2).
 */
export function classesInheritedFrom(ctx: Pick<ReadContext, 'store'>, termIri: string): ReadonlySet<string> {
  const memo = INHERITED_FROM.get(ctx.store) ?? INHERITED_FROM.set(ctx.store, new Map()).get(ctx.store)!;
  const held = memo.get(termIri);
  if (held !== undefined) return held;
  const back = equivalentsBack(ctx.store);
  const walk: Cut = { cut: false };
  const own = equivalenceClassOf(ctx, back, termIri, walk);
  const out = new Set<string>();
  const queue = [...own];
  walking: for (const at of queue) {
    for (const s of ctx.store.ofIri(at, RDFS('subClassOf'))) {
      if (s.quad.object.kind !== 'iri') continue;
      for (const c of equivalenceClassOf(ctx, back, s.quad.object.value, walk)) {
        if (own.has(c) || out.has(c)) continue;
        if (out.size >= INHERITED_FROM_MAX) { walk.cut = true; break walking; }
        out.add(c);
        queue.push(c);
      }
    }
  }
  if (walk.cut) CUT_AT_BOUND.add(out);
  if (out.size <= INHERITED_FROM_KEPT_MAX) memo.set(termIri, out);
  return out;
}

/** The key of a type by kind and name. */
export const nameKey = (kind: KnowledgeType, name: string): string => `${kind}\u0000${name}`;

/** The draft of the term at `termIri`, made when the file first speaks of it. */
export function draftOf(ctx: ReadContext, termIri: string): TypeDraft {
  let draft = ctx.drafts.get(termIri);
  if (draft === undefined) { draft = new TypeDraft(termIri); ctx.drafts.set(termIri, draft); }
  return draft;
}

/** Refuse: answers `message` and names `statements`, which then count as named. */
export function refuseWith(ctx: ReadContext, code: RefusalCode, message: string, statements: readonly Stmt[], extra: { where?: Place; field?: string } = {}): void {
  for (const s of statements) ctx.ledger.refuse(s);
  ctx.refusals.push({ code, message, statements: statements.map(stmtRef), ...extra });
}

/** What a mark stated half is named with: the statements a reader could not read one whole mark from. */
const CARRIES_UNREADABLE = 'a mark is languages, or quantity with one usual unit the UCUM converter reads: a mark stated half is not read';

/**
 * The mark of a property (`carries`, Q-991) from the `ythril:carries` and `ythril:usualUnit` statements of one subject (a property term, or
 * its shape), read by the OWL and the SHACL reader alike: claimed whole by each of the statements, or each statement named unreadable.
 * What it prevents: a mark stored half. A quantity kept without its unit, or in a code the converter does not read, would leave every
 * unit-less value stored under it meaning nothing; a unit with no kind, or beside languages, says something no mark holds.
 */
export function readCarries(
  ctx: ReadContext, kinds: readonly Stmt[], units: readonly Stmt[], props: readonly PropDraft[], source: SchemaSource,
): { kind: 'languages' } | { kind: 'quantity'; unit: string } | undefined {
  const statements = [...kinds, ...units].filter(s => !ctx.ledger.isUsed(s));
  if (statements.length === 0) return undefined;
  const kind = kinds.length === 1 && kinds[0] !== undefined ? plainText(kinds[0].quad.object) : null;
  const unit = units.length === 1 && units[0] !== undefined ? plainText(units[0].quad.object) : null;
  let mark: { kind: 'languages' } | { kind: 'quantity'; unit: string } | undefined;
  if (kind === 'languages' && units.length === 0) mark = { kind };
  else if (kind === 'quantity' && unit !== null && unit.length <= UCUM_CODE_MAX && !('refused' in readUcum(unit))) mark = { kind, unit };
  if (mark === undefined) {
    for (const s of statements) ctx.ledger.name(s, 'unreadable-value', CARRIES_UNREADABLE);
    return undefined;
  }
  for (const s of statements) for (const prop of props) prop.claim('carries', mark, s, source);
  return mark;
}

/** Can a schema hold a type of this name? */
export const validTypeName = (name: string): boolean => isDeclarableTypeName(name);
/** Can a schema hold a property of this key? */
export const validPropertyKey = (name: string): boolean => name !== '' && !overCodePoints(name, PROPERTY_KEY_MAX) && !isObjectInternalKey(name);
/** The longest property key a schema holds (`PropertySchemas` keys are at most 200 characters). */
const PROPERTY_KEY_MAX = 200;

const LEVELS: readonly NameLevel[] = Object.freeze(['address', 'label', 'stored', 'local']);

export type NameChoice =
  | { ok: true; name: string; agreeing: NameCandidate[]; demoted: NameCandidate[] }
  | { ok: false; reason: 'none' }
  | { ok: false; reason: 'invalid'; text: string }
  | { ok: false; reason: 'conflict'; a: NameCandidate; b: NameCandidate };

/** The name the candidates give: the strongest level that has one, refused when that level has two, and when the name is one `valid` refuses. */
export function chooseName(candidates: readonly NameCandidate[], valid: (name: string) => boolean): NameChoice {
  for (const level of LEVELS) {
    const here = candidates.filter(c => c.level === level);
    const first = here[0];
    if (first === undefined) continue;
    const other = here.find(c => c.text !== first.text);
    if (other !== undefined) return { ok: false, reason: 'conflict', a: first, b: other };
    if (!valid(first.text)) return { ok: false, reason: 'invalid', text: first.text };
    return { ok: true, name: first.text, agreeing: candidates.filter(c => c.text === first.text), demoted: candidates.filter(c => c.text !== first.text) };
  }
  return { ok: false, reason: 'none' };
}

/** What follows the last `#`, `/` or `:` of an address. */
const LOCAL_PART = /[^#/:]*$/;

/** The local part of an address: what follows its last `#`, `/` or `:`, percent-decoded; `''` when there is none or it will not decode. */
export function localPart(address: string): string {
  const tail = LOCAL_PART.exec(address)?.[0] ?? '';
  try { return decodeURIComponent(tail); } catch { return ''; }
}

/** Fields whose value is a set: two claims agree when they hold the same members, whatever order they were written in. */
const SET_FIELDS: ReadonlySet<string> = new Set(['enum', 'endpoints.from', 'endpoints.to']);

/** Do two claims on `field` say the same? */
export function sameValue(field: string, a: unknown, b: unknown): boolean {
  if (SET_FIELDS.has(field) && Array.isArray(a) && Array.isArray(b)) {
    const key = (list: unknown[]): string[] => list.map(m => JSON.stringify(m)).sort();
    return isDeepStrictEqual(key(a), key(b));
  }
  return isDeepStrictEqual(a, b);
}

export interface Merged {
  /** The believed value of each field and the claims that state it, first claim first (a shape before an axiom, then file order). */
  fields: Map<string, { value: unknown; claims: Claim[] }>;
  /** Two claims that differ, one pair per field. */
  conflicts: Array<{ field: string; a: Claim; b: Claim }>;
}

const rank = (c: Claim): number => (c.source === 'shacl' ? 0 : 1);

/** Group the claims by field; a field is believed when all its claims agree. */
export function mergeClaims(claims: readonly Claim[]): Merged {
  const sorted = [...claims].sort((x, y) => rank(x) - rank(y) || x.order - y.order);
  const grouped = new Map<string, Claim[]>();
  for (const claim of sorted) {
    const held = grouped.get(claim.field);
    if (held === undefined) grouped.set(claim.field, [claim]); else held.push(claim);
  }
  const fields: Merged['fields'] = new Map();
  const conflicts: Merged['conflicts'] = [];
  for (const [field, held] of grouped) {
    const first = held[0]!;
    const other = held.find(c => !sameValue(field, first.value, c.value));
    if (other !== undefined) conflicts.push({ field, a: first, b: other });
    else fields.set(field, { value: first.value, claims: held });
  }
  return { fields, conflicts };
}
