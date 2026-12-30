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
 * - **A text of the file held for each draft that shares it.** A draft holds the records of the file's texts (`schema-from-rdf-texts.ts`), never a
 *   copy; a text becomes a plain one only where it is written into the answer ({@link writeValue}).
 *
 * Pure.
 */
import { isDeepStrictEqual } from 'node:util';
import { UCUM_CODE_MAX, readUcum, type KnowledgeType } from '@ythril-network/schema';
import { isDeclarableTypeName, isObjectInternalKey } from '@ythril-network/schema/internal';
import { overCodePoints } from '../util/code-points.js';
import { recordOfAddress, shapeOfAddress, termOfIri, type AddressNames } from './term-reverse.js';
import { FIXED_TERM_IRIS } from './term-iri.js';
import type { ClassLines } from './schema-from-rdf-class-lines.js';
import { plainText, type Ledger, type Node, type Place, type SchemaSource, type StatementRef, type Stmt, type Store } from './schema-from-rdf-store.js';
import { Items, Text, writtenLength, type Texts } from './schema-from-rdf-texts.js';

/** The mark of a property: the languages its values are told apart by, or the usual unit of a quantity. */
export type Carries = { readonly kind: 'languages' } | { readonly kind: 'quantity'; readonly unit: string };
/** A rule of a type: its expression and its message. */
export interface RuleTexts { readonly rule: Text; readonly message: Text }
/** A plain value a file states: a member of an enumeration, a default, a bound. */
export type PlainValue = Text | number | boolean;
/** What a statement claims for a field: a value of the file, a word of the schema, a list, a mark or a rule. */
export type ClaimValue = PlainValue | string | Items<PlainValue> | readonly string[] | Carries | RuleTexts;

/**
 * One statement's claim on a field of a type or a property (`field` is a path: `minimum`, `retention.days`, `endpoints.from`). A field that lists
 * others by name (a type relation, the rules) is claimed once for each of them, its `target`.
 */
export interface Claim { readonly field: string; readonly target?: Text; readonly value: ClaimValue; readonly stmt: Stmt; readonly source: SchemaSource }

/** How strongly a name is stated: by an address the space's rules read, by a label, by the name the space's own schema gives the address, by the local part of an address. */
export type NameLevel = 'address' | 'label' | 'stored' | 'local';
export interface NameCandidate { text: Text; level: NameLevel; stmt?: Stmt; source: SchemaSource }

/** A statement that names something rather than sets a field (`(declaration)`, `(owner)`, `(reifier)`): taken once the draft has its name. */
export interface Structural { stmt: Stmt; field: string; source: SchemaSource; value?: boolean; declared?: boolean }

/** Something that collects claims, structural statements and name candidates; the draft and each of them are kept until the file is read. */
export class Draft {
  readonly claims: Items<Claim>;
  readonly names: Items<NameCandidate>;
  readonly structure: Items<Structural>;

  constructor(readonly texts: Texts) {
    texts.keep();
    [this.claims, this.names, this.structure] = [texts.list(), texts.list(), texts.list()];
  }

  claim(field: string, value: ClaimValue, stmt: Stmt, source: SchemaSource, target?: Text): void {
    this.texts.keep();
    this.claims.add({ field, value, stmt, source, ...(target === undefined ? {} : { target }) });
  }
  /** Take back every claim of `field` and answer them; the claims that stay keep their order. */
  unclaim(field: string): Items<Claim> {
    return this.claims.drop(c => c.field === field);
  }
  /** `stmt` is read as `field` (a pseudo-field) of this draft. */
  structural(field: string, stmt: Stmt, source: SchemaSource, extra: { value?: boolean; declared?: boolean } = {}): void {
    this.texts.keep();
    this.structure.add({ stmt, field, source, ...extra });
  }
  nameBy(text: Text, level: NameLevel, source: SchemaSource, stmt?: Stmt): void {
    this.texts.keep();
    this.names.add({ text, level, source, ...(stmt === undefined ? {} : { stmt }) });
  }
}

/** A property of a draft type, identified by its term within the type. */
export class PropDraft extends Draft {
  /** What the property is called, `null` for one that has no name, once a type below this one asks (`isHeldAbove`). */
  called?: Text | null;
  constructor(texts: Texts, readonly owner: TypeDraft, readonly term: Node) { super(texts); }
}

/** A type the file declares: a class, or an edge label, by its term. */
export class TypeDraft extends Draft {
  kind: KnowledgeType | undefined;
  name: Text | undefined;
  /** Its kind and its name as the answer writes them, once it is named. */
  place: Place | undefined;
  /** A draft the file contradicts or cannot name: it is read no further. */
  broken = false;
  /** The statements that make the term a class, and those that make it an edge label (a term that is both is a contradiction). */
  readonly classStmts: Items<Stmt>;
  readonly labelStmts: Items<Stmt>;
  readonly kinds: Items<{ kind: KnowledgeType; stmt: Stmt }>;
  readonly shapes: Items<Node>;
  /** Its properties in the order the file first speaks of them. */
  readonly properties: Items<PropDraft>;
  /** They by their term, once it has one: most classes of an ontology have none. */
  #props: Map<Node, PropDraft> | undefined;

  constructor(texts: Texts, readonly term: Node) {
    super(texts);
    [this.classStmts, this.labelStmts, this.kinds, this.shapes, this.properties] = [texts.list(), texts.list(), texts.list(), texts.list(), texts.list()];
  }

  /** Its property at `term`, once the file spoke of one. */
  prop(term: Node): PropDraft | undefined { return this.#props?.get(term); }
  /** Its property at `term`, made now. */
  addProp(term: Node): PropDraft {
    const prop = new PropDraft(this.texts, this, term);
    if (this.#props === undefined) { this.texts.keep(); this.#props = new Map(); }
    this.#props.set(term, prop);
    this.properties.add(prop);
    return prop;
  }
}
/** A type that is read on: named, of one kind, and not contradicted. */
export type LiveType = TypeDraft & { kind: KnowledgeType; name: Text; place: Place };
export const isLive = (draft: TypeDraft | undefined): draft is LiveType =>
  draft !== undefined && !draft.broken && draft.kind !== undefined && draft.name !== undefined && draft.place !== undefined;

/** Why a file is refused: it contradicts itself, two addresses give one name, the space has a schema already, or the file is too large. */
export type RefusalCode = 'contradiction' | 'name-collision' | 'schema-not-empty' | 'too-large' | 'invalid-schema';

/** A refusal: in words, the statements it is about (two at least for a contradiction and a collision), and the bound of a file that is too large. */
export interface SchemaRefusal { code: RefusalCode; message: string; statements: StatementRef[]; where?: Place; field?: string; bound?: { name: string; limit: number } }

/** What the two readers share while they read one file. */
export interface ReadContext {
  readonly store: Store;
  readonly ledger: Ledger;
  readonly lines: ClassLines;
  /** What a term's address says of itself under the space's names (and a source's), worked out once for each address. */
  readonly readTerm: (address: Text) => TermReading<Text>;
  /** The type, or the property of one, that an address names a shape of under the same names, if it does. */
  readonly readShape: (address: Text) => ShapeReading | undefined;
  /** The local part of an address, a name for what has no other ({@link localPart}); `null` for one that has none. */
  readonly localName: (address: Text) => Text | null;
  /** The types the file declares in the order it first speaks of them, and by their term. */
  readonly types: Items<TypeDraft>;
  readonly drafts: Map<Node, TypeDraft>;
  /** The properties the types hold at one term. */
  readonly holders: Map<Node, Items<PropDraft>>;
  /** The types by kind and name, once named. */
  readonly byName: Readonly<Record<KnowledgeType, Map<Text, TypeDraft>>>;
  /** The subjects whose every statement the reader answers for. */
  readonly owned: Set<Node>;
  readonly refusals: SchemaRefusal[];
  /** The classes that are an edge label's reifiers. */
  readonly reifiers: Items<Node>;
  /** The terms the declarations of which contradict each other: read no further. */
  readonly skip: Set<Node>;
  /**
   * The labels of the space that hold stored edges, as the import probed them (Q-776), or `too-large` when the file's inverse pairs name more
   * labels than the probe reads: an inverse pair's stored direction is decided by them (`settleInversePairs`).
   */
  readonly labelsWithData: ReadonlySet<string> | 'too-large';
  /** The space's stored edge label of a name (`meta.typeSchemas.edge`), if it has one: a stored inverse declaration wins on expand and update. */
  readonly storedEdge: (label: Text) => unknown;
  /** Out: the labels of the inverse pairs whose direction the data decides, which the import probes before it reads the file again. */
  readonly probeLabels: Set<Text>;
  /** The statements a pair or a node reader already answered for, so a later reader of the same subject passes them over. */
  readonly handled: Set<Stmt>;
}

/** What a term's address says of itself under the space's names (and a source's); its names are plain texts, or records of a file's reading. */
export type TermReading<N = string> =
  /** Under no name of the space's: its address is its own. `stored` is the type or property the space's own schema gives that explicit address, if it does. */
  | { how: 'foreign'; stored?: { kind: KnowledgeType; type: N; prop?: N } }
  | { how: 'derived'; kind: KnowledgeType | 'file'; type: N | null; prop?: N }
  | { how: 'rejected'; why: 'no-field' | 'unreadable-value'; message: string };
/** What a shape's address names. */
export interface ShapeReading { readonly kind: KnowledgeType; readonly type: Text; readonly prop?: Text }

/** The address of a type or property term, read by the space's rules: derived from its vocabulary, foreign, or no term the schema can hold. */
export function readTerm({ names }: { readonly names: AddressNames }, address: string): TermReading {
  const read = termOfIri(address, names);
  switch (read.answer) {
    case 'foreign':
      // Under the space's base (or a source's) lie its records, its ontology and its agents: no term of a schema has an address there.
      return recordOfAddress(address, names).answer === 'foreign' ? { how: 'foreign' }
        : { how: 'rejected', why: 'no-field', message: 'it is an address under the space\'s base, where its records, ontology and agents live, so no type or property is mapped to it' };
    case 'refused': return { how: 'rejected', why: 'unreadable-value', message: read.message };
    case 'product': return { how: 'rejected', why: 'no-field', message: 'it is a term of the product\'s own vocabulary, which no type or property of a schema is' };
    case 'mapper-predicate': return { how: 'rejected', why: 'no-field', message: 'it is a predicate the record mapper writes on every record, so no property of a schema is mapped to it' };
    case 'term': {
      const owner = read.owners[0];
      if (owner === undefined) return { how: 'foreign' };
      // An address the space's own schema declares outside its vocabulary is an explicit `iri` of a stored term: it is the file's own address,
      // which the space knows by a name. One under its vocabulary is the derived name, whether the schema declares the term or not.
      if (read.how === 'schema' && !names.sides.some(side => address.startsWith(side.vocab))) {
        return owner.kind === 'file' || owner.type === null ? { how: 'foreign' }
          : { how: 'foreign', stored: { kind: owner.kind, type: owner.type, ...(owner.prop === undefined ? {} : { prop: owner.prop }) } };
      }
      return { how: 'derived', kind: owner.kind, type: owner.type, ...(owner.prop === undefined ? {} : { prop: owner.prop }) };
    }
  }
}

/** What a reading asks an address, each question worked out once for an address and answered with records of `texts`. */
export function addressReadings(texts: Texts, names: AddressNames): Pick<ReadContext, 'readTerm' | 'readShape' | 'localName'> {
  const propOf = (prop: string | undefined): { prop?: Text } => (prop === undefined ? {} : { prop: texts.of(prop) });
  return {
    readTerm: texts.reading((address): TermReading<Text> => {
      const read = readTerm({ names }, address);
      if (read.how === 'rejected') return read;
      if (read.how === 'derived') return { how: 'derived', kind: read.kind, type: read.type === null ? null : texts.of(read.type), ...propOf(read.prop) };
      const { stored } = read;
      return stored === undefined ? { how: 'foreign' } : { how: 'foreign', stored: { kind: stored.kind, type: texts.of(stored.type), ...propOf(stored.prop) } };
    }),
    readShape: texts.reading((address): ShapeReading | undefined => {
      const read = shapeOfAddress(address, names);
      return read.answer === 'shape' ? { kind: read.kind, type: texts.of(read.type), ...propOf(read.prop) } : undefined;
    }),
    localName: texts.reading((address) => {
      const local = localPart(address);
      return local === '' ? null : texts.of(local);
    }),
  };
}

const FIXED_LABELS: readonly string[] = Object.freeze(Object.keys(FIXED_TERM_IRIS));
const FIXED_LABEL_IRIS: readonly string[] = Object.freeze(Object.values(FIXED_TERM_IRIS));

/**
 * Is `term`, read as `read`, a fixed edge label (Q-769): OWL's own `owl:sameAs` or `owl:differentFrom`, or the vocabulary's
 * `edge/sameAs` an older export wrote? A space with RDF on has them by construction, so a file's declaration of one, by an axiom or by a shape
 * aimed at it, is no own edge type (Q-776). An own term that holds one of the OWL addresses as its `iri` keeps it, and is read as that term.
 * ONE question for the OWL and the SHACL reader: a reader that did not ask it would build an own `sameAs` type an RDF-on space refuses.
 */
export function isFixedLabelTerm(read: TermReading<Text>, term: Node): boolean {
  if (read.how === 'derived') return read.kind === 'edge' && read.prop === undefined && read.type !== null && read.type.isOneOf(FIXED_LABELS);
  if (read.how !== 'foreign') return false;
  if (read.stored === undefined) return term.text.isOneOf(FIXED_LABEL_IRIS);
  return read.stored.kind === 'edge' && read.stored.prop === undefined && read.stored.type.isOneOf(FIXED_LABELS);
}
/** What a fixed label's declaration is named with. */
export const FIXED_LABEL_TEXT = 'a fixed label of a space with RDF on (OWL\'s own owl:sameAs or owl:differentFrom): the space has it by construction, so it is no edge type of its own';

/** The key of a type by kind and name. */
export const nameKey = (kind: KnowledgeType, name: string): string => `${kind}\u0000${name}`;

/** The draft of the term `term`, made when the file first speaks of it. */
export function draftOf(ctx: ReadContext, term: Node): TypeDraft {
  let draft = ctx.drafts.get(term);
  if (draft === undefined) {
    draft = new TypeDraft(ctx.store.texts, term);
    ctx.drafts.set(term, draft);
    ctx.types.add(draft);
  }
  return draft;
}
/** The draft of the property of `type` at `term`, made when the file first speaks of it. */
export function propOf(ctx: ReadContext, type: TypeDraft, term: Node): PropDraft {
  let draft = type.prop(term);
  if (draft === undefined) {
    draft = type.addProp(term);
    let holders = ctx.holders.get(term);
    if (holders === undefined) { holders = ctx.store.texts.list(); ctx.holders.set(term, holders); }
    holders.add(draft);
  }
  return draft;
}

/** The kind and the name the address of a type gives it under the space's names, `stmt` being the statement that declares it. */
export function nameByAddress(draft: TypeDraft, read: TermReading<Text>, stmt: Stmt, source: SchemaSource): void {
  if (read.how !== 'derived' || read.type === null || read.kind === 'file') return;
  draft.kinds.add({ kind: read.kind, stmt });
  draft.nameBy(read.type, 'address', source);
}
/** An address of the type's own, kept, with the kind and the name the space's own schema gives a type there. */
export function keepOwnAddress(draft: TypeDraft, read: TermReading<Text>, stmt: Stmt, source: SchemaSource): void {
  if (read.how !== 'foreign') return;
  draft.claim('iri', draft.term.text, stmt, source);
  if (read.stored === undefined) return;
  draft.kinds.add({ kind: read.stored.kind, stmt });
  draft.nameBy(read.stored.type, 'stored', source);
}
/** The labels `stmts` give as names of `draft`; one that is no plain text is named with `unreadable`. */
export function nameByLabels(ctx: ReadContext, draft: Draft, stmts: Items<Stmt>, source: SchemaSource, unreadable: string): void {
  for (const stmt of stmts.each()) {
    const text = plainText(stmt.object);
    if (text === null) ctx.ledger.name(stmt, 'unreadable-value', unreadable);
    else draft.nameBy(text, 'label', source, stmt);
  }
}

/** What a character of a kept message takes at most: two bytes as soon as one of the message is outside Latin. */
const BYTES_OF_A_CHARACTER = 2;
/** Refuse: answers `message` and names `statements`, which then count as named. */
export function refuseWith(ctx: ReadContext, code: RefusalCode, message: string, statements: readonly Stmt[], extra: { where?: Place; field?: string } = {}): void {
  ctx.store.texts.keep(BYTES_OF_A_CHARACTER * message.length);
  for (const s of statements) ctx.ledger.refuse(s);
  ctx.refusals.push({ code, message, statements: statements.map(s => ctx.store.refOf(s)), ...extra });
}

/** What a mark stated half is named with: the statements a reader could not read one whole mark from. */
const CARRIES_UNREADABLE = 'a mark is languages, or quantity with one usual unit the UCUM converter reads: a mark stated half is not read';
/** The code of a usual unit, when the converter reads it. */
const unitOf = (code: string): string | null => (code.length <= UCUM_CODE_MAX && !('refused' in readUcum(code)) ? code : null);

/**
 * The mark of a property (`carries`, Q-991) from the `ythril:carries` and `ythril:usualUnit` statements of one subject (a property term, or
 * its shape), read by the OWL and the SHACL reader alike: claimed whole by each of the statements, or each statement named unreadable.
 * What it prevents: a mark stored half. A quantity kept without its unit, or in a code the converter does not read, would leave every
 * unit-less value stored under it meaning nothing; a unit with no kind, or beside languages, says something no mark holds.
 */
export function readCarries(ctx: ReadContext, kinds: Items<Stmt>, units: Items<Stmt>, props: Items<PropDraft>, source: SchemaSource): Carries | undefined {
  const both = [kinds.where(s => !ctx.ledger.isUsed(s)), units.where(s => !ctx.ledger.isUsed(s))] as const;
  if (both[0].size + both[1].size === 0) return undefined;
  const only = (stmts: Items<Stmt>): Text | null => { const stmt = stmts.size === 1 ? stmts.first() : undefined; return stmt === undefined ? null : plainText(stmt.object); };
  const [kind, code] = [only(kinds), only(units)];
  const unit = code === null ? null : ctx.store.texts.reading(unitOf)(code);
  let mark: Carries | undefined;
  if (kind?.is('languages') === true && units.size === 0) mark = { kind: 'languages' };
  else if (kind?.is('quantity') === true && unit !== null) mark = { kind: 'quantity', unit };
  for (const statements of both) {
    for (const s of statements.each()) {
      if (mark === undefined) ctx.ledger.name(s, 'unreadable-value', CARRIES_UNREADABLE);
      else for (const prop of props.each()) prop.claim('carries', mark, s, source);
    }
  }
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
  | { ok: true; name: Text; agreeing: Items<NameCandidate>; demoted: Items<NameCandidate> }
  | { ok: false; reason: 'none' }
  | { ok: false; reason: 'invalid'; text: Text }
  | { ok: false; reason: 'conflict'; a: NameCandidate; b: NameCandidate };

/** The name the candidates give: the strongest level that has one, refused when that level has two, and when the name is one `valid` refuses. */
export function chooseName(candidates: Items<NameCandidate>, valid: (name: Text) => boolean): NameChoice {
  for (const level of LEVELS) {
    const first = candidates.find(c => c.level === level);
    if (first === undefined) continue;
    const other = candidates.find(c => c.level === level && c.text !== first.text);
    if (other !== undefined) return { ok: false, reason: 'conflict', a: first, b: other };
    if (!valid(first.text)) return { ok: false, reason: 'invalid', text: first.text };
    return { ok: true, name: first.text, agreeing: candidates.where(c => c.text === first.text), demoted: candidates.where(c => c.text !== first.text) };
  }
  return { ok: false, reason: 'none' };
}

/** The characters a local part follows. */
const BEFORE_LOCAL_PART: readonly string[] = Object.freeze(['#', '/', ':']);

/**
 * The local part of an address: what follows its last `#`, `/` or `:`, percent-decoded; `''` when there is none or it will not decode. Looked for from
 * the end, not by a pattern: one that is anchored at the end alone tries every character of a long address as its start.
 */
export function localPart(address: string): string {
  const tail = address.slice(1 + Math.max(...BEFORE_LOCAL_PART.map(c => address.lastIndexOf(c))));
  try { return decodeURIComponent(tail); } catch { return ''; }
}

/** Fields whose value is a set: two claims agree when they hold the same members, whatever order they were written in. */
const SET_FIELDS: ReadonlySet<string> = new Set(['enum', 'endpoints.from', 'endpoints.to']);

/** Do two values of `field` in a stored or a built definition say the same? */
export function sameValue(field: string, a: unknown, b: unknown): boolean {
  if (SET_FIELDS.has(field) && Array.isArray(a) && Array.isArray(b)) {
    const key = (list: unknown[]): string[] => list.map(m => JSON.stringify(m)).sort();
    return isDeepStrictEqual(key(a), key(b));
  }
  return isDeepStrictEqual(a, b);
}

const isRule = (value: ClaimValue): value is RuleTexts => typeof value === 'object' && 'rule' in value;

/** Do two lists of an enumeration or of endpoints hold the same members, as often as each other, in any order? */
function sameMembers(a: Items<PlainValue>, b: Items<PlainValue>): boolean {
  if (a.size !== b.size) return false;
  const left = new Map<PlainValue, number>();
  for (const member of a.each()) left.set(member, (left.get(member) ?? 0) + 1);
  return !b.some(member => {
    const count = left.get(member) ?? 0;
    left.set(member, count - 1);
    return count === 0;
  });
}
/** Do two claims on one field say the same? A text is one record for the file, so two texts that are not the same record differ. */
function sameClaim(a: ClaimValue, b: ClaimValue): boolean {
  if (Object.is(a, b)) return true;
  if (a instanceof Text || b instanceof Text) return false;
  if (a instanceof Items || b instanceof Items) return a instanceof Items && b instanceof Items && sameMembers(a, b);
  if (isRule(a) || isRule(b)) return isRule(a) && isRule(b) && a.rule === b.rule && a.message === b.message;
  return isDeepStrictEqual(a, b);
}

/** A value as the answer holds it, and how many characters JSON writes for its texts and its numbers. */
export interface Written { readonly value: unknown; readonly characters: number }

/** `value` as a definition holds it: its texts and its numbers are written out, and count for it. */
export function writeValue(texts: Texts, value: ClaimValue): Written {
  if (value instanceof Text) return { value: value.write(), characters: value.written };
  if (typeof value === 'string') return { value: texts.write(value), characters: writtenLength(value) };
  if (typeof value !== 'object') return { value, characters: texts.write(String(value)).length };
  if (value instanceof Items) {
    const out: unknown[] = [];
    let characters = 0;
    for (const member of value.each()) {
      const written = writeValue(texts, member);
      out.push(written.value);
      characters += written.characters + 1;
    }
    return { value: out, characters };
  }
  if (isRule(value)) return { value: { rule: value.rule.write(), message: value.message.write() }, characters: value.rule.written + value.message.written };
  if (isNames(value)) return { value: value.map(name => texts.write(name)), characters: value.reduce((sum, name) => sum + writtenLength(name), 0) };
  // A mark: a word of the schema, and at most the code of one unit. What is kept for its claim pays for them.
  return { value: { ...value }, characters: 0 };
}
const isNames = (value: ClaimValue): value is readonly string[] => Array.isArray(value);

/** The claims on one field, or on one target of a field that lists others by name, in the order they are believed: a shape before an axiom, then file order. */
export interface ClaimGroup { readonly field: string; readonly target?: Text; readonly first: Claim; readonly claims: Items<Claim> }
export interface Merged {
  /** The groups whose claims agree: the field's value is the first claim's. */
  readonly fields: Items<ClaimGroup>;
  /** Two claims that differ, one pair for a group. */
  readonly conflicts: Items<{ readonly field: string; readonly target?: Text; readonly a: Claim; readonly b: Claim }>;
}

const BY_STRENGTH: readonly SchemaSource[] = Object.freeze(['shacl', 'declared']);

/** Group those of `claims` that are `kept` by field; a field is believed when all its claims agree. */
export function mergeClaims(texts: Texts, claims: Items<Claim>, kept: (claim: Claim) => boolean): Merged {
  const groups = texts.list<ClaimGroup>();
  const byField = new Map<string, ClaimGroup>(); // bounded: the fields of a schema
  const byTarget = new Map<string, Map<Text, ClaimGroup>>(); // bounded: the fields of a schema that list others by name
  const groupOf = (claim: Claim): ClaimGroup => {
    const { field, target } = claim;
    let targets = target === undefined ? undefined : byTarget.get(field);
    let group = target === undefined ? byField.get(field) : targets?.get(target);
    if (group === undefined) {
      group = { field, first: claim, claims: texts.list(), ...(target === undefined ? {} : { target }) };
      groups.add(group);
      if (target === undefined) byField.set(field, group);
      else {
        if (targets === undefined) { targets = new Map(); byTarget.set(field, targets); }
        targets.set(target, group);
      }
    }
    return group;
  };
  for (const source of BY_STRENGTH) for (const claim of claims.each()) if (claim.source === source && kept(claim)) groupOf(claim).claims.add(claim);
  const fields = texts.list<ClaimGroup>();
  const conflicts: Merged['conflicts'] = texts.list();
  for (const group of groups.each()) {
    const other = group.claims.find(c => !sameClaim(group.first.value, c.value));
    if (other === undefined) fields.add(group);
    else conflicts.add({ field: group.field, a: group.first, b: other, ...(group.target === undefined ? {} : { target: group.target }) });
  }
  return { fields, conflicts };
}
