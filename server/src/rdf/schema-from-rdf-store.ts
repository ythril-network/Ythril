/**
 * The statements of a schema file, indexed, and the ledger that says what became of each (bundle-270, slice S8, Q-754).
 *
 * ## What it prevents
 *
 * - **A statement lost.** Every statement the schema reader takes is in the ledger as a `taken` entry (the field it set) and every statement it
 *   names is a `notTaken` entry (why); a statement about a term or shape the reader owns that is in neither is found by {@link Ledger.sweep} and
 *   named, so a predicate the reader has no code for is reported, never passed over. The counts (`taken`, `notTaken`, `outside`) are computed
 *   from the entries and sum to the file's statements.
 * - **A list read two ways, or without an end.** {@link Store.list} reads a collection both as the model's list term (what the schema export
 *   writes) and as the `rdf:first` / `rdf:rest` chain the import parser yields, refuses a chain with no end or a cell that says two things, and
 *   is bounded.
 * - **A literal read as a guess.** {@link plainText} and {@link Literals} read a literal as the schema field's value only when the value is exactly
 *   what the literal says (a decimal whose double does not print back is unreadable, a language tag is no plain text), and answer `null` otherwise.
 * - **A reading without an end.** The number of statements is bounded, the work of reading them is not: a node may be named by many statements, and
 *   each reader follows every one. So the parser's statements end here. A reader is handed the file's texts as records, one for each text, and its
 *   statements as lists, and both count what is done with them (`schema-from-rdf-texts.ts`).
 *
 * Pure: no store, no file, no network.
 */
import type { KnowledgeType } from '@ythril-network/schema';
import { RENAMED_FROM_MAX, TypeNameZ } from '@ythril-network/schema/internal';
import { decimalLexical, temporalKind, type BlankTerm, type IriTerm, type Quad, type Term } from './literals.js';
import { Texts, type Items, type Text } from './schema-from-rdf-texts.js';
import { STANDARD_PREFIXES, YTHRIL_NS } from './ythril-vocabulary.js';

export { SCHEMA_RDF_MAX_QUADS, SCHEMA_RDF_MAX_READS, SchemaReadsExceeded, STATED_COST } from './schema-from-rdf-texts.js';
/** The names a refusal gives the two bounds of a schema file. */
export const SCHEMA_RDF_BOUND_NAMES = Object.freeze({ quads: 'schemaRdfMaxQuads', reads: 'schemaRdfMaxReads' } as const);
/** The most members of one collection (an enumeration, a choice): a longer list is not read. */
export const SCHEMA_RDF_MAX_LIST = 10_000;
/** The deepest nesting of blank nodes the reader follows when it counts what a statement covers. */
const COVER_MAX_DEPTH = 64;
/** The longest text of an object an entry carries, and what a text is cut to before it is quoted in one: a character more, so a cut text shows as cut. */
const TEXT_MAX = 200;
const QUOTED_MAX = TEXT_MAX + 1;

const ns = (prefix: string): string => STANDARD_PREFIXES[prefix] ?? '';
export const RDF = (local: string): string => ns('rdf').concat(local);
export const RDFS = (local: string): string => ns('rdfs').concat(local);
export const OWL = (local: string): string => ns('owl').concat(local);
export const SH = (local: string): string => ns('sh').concat(local);
export const XSD = (local: string): string => ns('xsd').concat(local);
export const YTHRIL = (local: string): string => YTHRIL_NS.concat(local);

/** The terms every reader asks for. */
export const RDF_TYPE = RDF('type');
const [RDF_FIRST, RDF_REST, RDF_NIL, XSD_STRING] = [RDF('first'), RDF('rest'), RDF('nil'), XSD('string')] as const;

/** What the file can declare a node to be, and the types that declare it. */
export const DECLARING = Object.freeze({
  class: [OWL('Class'), RDFS('Class')], label: [OWL('ObjectProperty')], property: [OWL('DatatypeProperty')], datatype: [RDFS('Datatype')],
} as const satisfies Readonly<Record<string, readonly string[]>>);
export type Declared = keyof typeof DECLARING;
const DECLARATIONS = Object.entries(DECLARING) as ReadonlyArray<readonly [Declared, readonly string[]]>;
/** Every node the file declares to be none of them. */
const UNDECLARED: readonly Declared[] = Object.freeze([]);

/** The vocabularies an entry names a term in, so a constraint reads `sh:minCount`. */
const SHORT_PREFIXES: readonly string[] = Object.freeze(['rdf', 'rdfs', 'owl', 'xsd', 'sh']);
/** An address as its prefixed name when a standard vocabulary of the schema's own is its start, else as it is. */
function short(address: string): string {
  for (const name of SHORT_PREFIXES) if (address.startsWith(ns(name))) return `${name}:${address.slice(ns(name).length)}`;
  return address.startsWith(YTHRIL_NS) ? `ythril:${address.slice(YTHRIL_NS.length)}` : address;
}

/** An address or a blank node the file names, and what the file states about it: one for all its mentions, so two mentions are compared as they are. */
export interface Node {
  readonly kind: 'iri' | 'blank';
  /** The address, or the label the file gives the blank node. */
  readonly text: Text;
  /** The statements about it, none until the file makes one. */
  stmts?: Items<Stmt>;
  /** What the file declares it to be, found when a reader first asks ({@link Store.isA}). */
  declared?: readonly Declared[];
}
/** A literal of one statement, its texts held once for the file. */
export interface Literal { readonly kind: 'literal'; readonly value: Text; readonly datatype?: Text; readonly language?: Text }
/** What a statement says of its subject. A triple term says nothing a schema holds, so it is not kept. */
export type Thing = Node | Literal | { readonly kind: 'list'; readonly items: Items<Thing> } | { readonly kind: 'triple' };

/** One statement of the file. */
export interface Stmt { readonly subject: Node; readonly predicate: Text; readonly object: Thing }
/** The object of `stmt` when it is an address, else `null`. */
export const objectIri = (stmt: Stmt): Node | null => (stmt.object.kind === 'iri' ? stmt.object : null);
/** Is the object of `stmt` the address `constant`, or one of a list of them? */
export const hasObject = (stmt: Stmt, constant: string | readonly string[]): boolean =>
  stmt.object.kind === 'iri' && (typeof constant === 'string' ? stmt.object.text.is(constant) : stmt.object.text.isOneOf(constant));

/** Where in the schema a statement was read to: a type, or a property of one. */
export interface Place { kind: KnowledgeType; type: string; prop?: string }
/** Which declarations a statement was read from. */
export type SchemaSource = 'declared' | 'shacl';

/**
 * Why a statement is not taken. `inverse-name` (Q-776): a statement of the property of an `owl:inverseOf` pair that is kept as the other's
 * inverse name, not as a label of its own. `too-large`: a statement past a bound of the reader (an `owl:AllDisjointClasses` node's members, the file's
 * pairs, or a node whose pairs would give a class more disjoint targets than a type relation lists; the inverse pairs the import probes for data; an
 * `iri` of a property whose address the walk of the inherited classes could not place, `INHERITED_FROM_MAX`), left unread rather than read in part.
 */
export type NotTakenWhy =
  | 'no-field' | 'looser-field' | 'unreadable-value' | 'space-level' | 'export-description' | 'second-value' | 'kept-as-stored' | 'no-owner'
  | 'inverse-name' | 'too-large';

/** What the other property of an `owl:inverseOf` pair is named, while its label `stored` holds it as its inverse name (`inverse-name`). */
export const INVERSE_NAME_TEXT = (stored: string): string =>
  `the other property of an owl:inverseOf pair: it is kept as the inverse name of the label ${stored}, never as a label of its own`;

/** A statement taken: the field it set (a pseudo-field in parentheses when it names rather than sets), and the value. */
export interface TakenEntry {
  source: SchemaSource; subject: string; constraint: string; object: string; field: string; where: Place; value?: unknown;
  /** For a statement that names a class or a label as a type's address: whether the file itself declares it (an OWL class, an object property). */
  declared?: boolean;
}
/** A statement named, never dropped: the shape or term, the constraint, why, and in words. */
export interface NotTakenEntry { subject: string; constraint: string; object: string; why: NotTakenWhy; message: string; where?: Place }
/** A statement named in a refusal. */
export interface StatementRef { subject: string; constraint: string; object: string }

/** An entry and the statement it is about; what that statement covers is asked once for all of them, when the counts are made ({@link Store.reached}). */
interface Held<T> { entry: T; readonly stmt: Stmt }
/** A taken entry, numbered in the order it was taken; `gone` once it is named instead. */
interface HeldTaken extends Held<TakenEntry> { readonly n: number; gone?: true }

/** The key of a field of a place: a kind, a field of the schema and at most three names a schema can hold. */
const placeKey = (where: Place, field: string): string => JSON.stringify([where.kind, where.type, where.prop, field]);
/** The characters of a place an entry carries. */
const placeLength = (where: Place | undefined): number => (where === undefined ? 0 : where.type.length + (where.prop?.length ?? 0));

/** The statements of a file by subject, and the readers of what hangs off them. */
export class Store {
  readonly all: Items<Stmt>;
  readonly literals: Literals;
  readonly #addresses = new Map<Text, Node>();
  readonly #blanks = new Map<Text, Node>();
  /** The statements of a node the file says nothing about. */
  readonly #none: Items<Stmt>;
  readonly #short: (address: Text) => string;
  readonly #quoted: (address: Text) => string;

  constructor(readonly texts: Texts = new Texts()) {
    this.all = texts.list();
    this.#none = texts.list();
    this.literals = new Literals(texts);
    this.#short = texts.reading(short);
    this.#quoted = texts.reading(address => short(address).slice(0, QUOTED_MAX));
  }

  /** Take in one statement of the file. @throws SchemaReadsExceeded */
  add(quad: Quad): void {
    const stmt: Stmt = { subject: this.node(quad.subject), predicate: this.texts.of(quad.predicate.value), object: this.#thing(quad.object) };
    this.all.add(stmt);
    (stmt.subject.stmts ??= this.texts.list()).add(stmt);
  }

  /** The one node of an address, or of a blank label. */
  node(term: IriTerm | BlankTerm): Node {
    const [text, nodes] = term.kind === 'iri' ? [this.texts.of(term.value), this.#addresses] as const : [this.texts.of(term.id), this.#blanks] as const;
    let node = nodes.get(text);
    if (node === undefined) {
      this.texts.keep();
      node = { kind: term.kind, text };
      nodes.set(text, node);
    }
    return node;
  }

  #thing(term: Term): Thing {
    switch (term.kind) {
      case 'iri': case 'blank': return this.node(term);
      case 'literal': return {
        kind: 'literal', value: this.texts.of(term.value), ...(term.datatype === undefined ? {} : { datatype: this.texts.of(term.datatype) }),
        ...(term.language === undefined ? {} : { language: this.texts.of(term.language) }),
      };
      case 'list': {
        const items = this.texts.list<Thing>();
        // A member costs about what the two statements of its cell would.
        for (const item of term.items) { this.texts.keep(); items.add(this.#thing(item)); }
        return { kind: 'list', items };
      }
      case 'triple': this.node(term.subject); this.texts.of(term.predicate.value); this.#thing(term.object); return { kind: 'triple' };
    }
  }

  /** The statements about `subject`, of `predicate` (an address) when given. */
  of(subject: Node, predicate?: string): Items<Stmt> {
    const stmts = subject.stmts ?? this.#none;
    return predicate === undefined ? stmts : stmts.where(s => s.predicate.is(predicate));
  }
  /** The subjects (addresses and blank nodes) that state one of `types` with `rdf:type`, once each, in file order. */
  withType(types: readonly string[]): Items<Node> {
    return this.#subjectsOf(s => s.predicate.is(RDF_TYPE) && hasObject(s, types));
  }
  /** The subjects that state one of `predicates`, once each, in file order. */
  withPredicate(predicates: readonly string[]): Items<Node> {
    return this.#subjectsOf(s => s.predicate.isOneOf(predicates));
  }
  #subjectsOf(states: (stmt: Stmt) => boolean): Items<Node> {
    const seen = new Set<Node>();
    const out = this.texts.list<Node>();
    for (const { subject } of this.all.where(states).each()) if (!seen.has(subject)) { seen.add(subject); out.add(subject); }
    return out;
  }
  /** Does the file declare `subject` to be one of `asked`? Its statements are looked through once, however many statements name it. */
  isA(subject: Node, ...asked: readonly Declared[]): boolean {
    const declared = subject.declared ??= this.#declaredOf(subject);
    return asked.some(one => declared.includes(one));
  }
  #declaredOf(subject: Node): readonly Declared[] {
    const found = new Set<Declared>();
    for (const stmt of this.of(subject).each()) {
      if (stmt.predicate.is(RDF_TYPE)) for (const [declared, types] of DECLARATIONS) if (hasObject(stmt, types)) found.add(declared);
    }
    if (found.size === 0) return UNDECLARED;
    this.texts.keep();
    return [...found];
  }

  /**
   * The members of a collection: the model's list term, `rdf:nil`, or a chain of `rdf:first` / `rdf:rest` cells. `null` for what is no list:
   * a cell with no or several firsts or rests, a chain that loops or ends in no `rdf:nil`, or one over {@link SCHEMA_RDF_MAX_LIST}.
   */
  list(term: Thing): Items<Thing> | null {
    if (term.kind === 'list') return term.items.size > SCHEMA_RDF_MAX_LIST ? null : term.items;
    if (term.kind !== 'iri' && term.kind !== 'blank') return null;
    const items = this.texts.list<Thing>();
    const seen = new Set<Node>();
    let cell: Thing = term;
    while (cell.kind === 'blank') {
      if (seen.has(cell) || items.size >= SCHEMA_RDF_MAX_LIST) return null;
      seen.add(cell);
      const first: Items<Stmt> = this.of(cell, RDF_FIRST);
      const rest: Items<Stmt> = this.of(cell, RDF_REST);
      if (first.size !== 1 || rest.size !== 1) return null;
      items.add(first.first()!.object);
      cell = rest.first()!.object;
    }
    return cell.kind === 'iri' && cell.text.is(RDF_NIL) ? items : null;
  }

  /**
   * The statements `from` and all they cover: the nodes their objects open (a list, a nested shape), to a bounded depth. One walk for all of them,
   * level by level, so each node is opened once however many statements name it, and at the least depth any way to it has.
   */
  reached(from: Iterable<Stmt>): ReadonlySet<Stmt> {
    const out = new Set<Stmt>();
    const opened = new Set<Node>();
    const opens = (thing: Thing, into: Items<Thing>): void => { if (thing.kind === 'blank' || thing.kind === 'list') into.add(thing); };
    const add = (stmt: Stmt, into: Items<Thing>): void => {
      if (out.has(stmt)) return;
      out.add(stmt);
      opens(stmt.object, into);
    };
    let level = this.texts.list<Thing>();
    for (const stmt of from) add(stmt, level);
    for (let depth = 0; level.size > 0 && depth <= COVER_MAX_DEPTH; depth++) {
      const next = this.texts.list<Thing>();
      for (const thing of level.each()) {
        if (thing.kind === 'list') { for (const item of thing.items.each()) opens(item, next); continue; }
        if (thing.kind !== 'blank' || opened.has(thing)) continue;
        opened.add(thing);
        for (const stmt of this.of(thing).each()) add(stmt, next);
      }
      level = next;
    }
    return out;
  }

  /** An address as an entry names it ({@link short}). It counts where it is written. */
  shortOf(address: Text): string { return this.#short(address); }

  /** A term as the text an entry shows: an address short or whole, a literal quoted with its datatype or language, a node by its label. */
  #shown(term: Thing): string {
    let text: string;
    switch (term.kind) {
      case 'iri': text = this.#quoted(term.text); break;
      case 'blank': text = `_:${term.text.start(QUOTED_MAX)}`; break;
      case 'literal':
        text = `"${term.value.start(TEXT_MAX)}"${term.language !== undefined ? '@'.concat(term.language.start(QUOTED_MAX)) : term.datatype !== undefined ? '^^'.concat(this.#quoted(term.datatype)) : ''}`;
        break;
      case 'list': text = '(a list)'; break;
      case 'triple': text = '(a triple term)'; break;
    }
    return text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX)}...` : text;
  }

  /** A statement as its subject, constraint and object, in the words an entry and a refusal show. */
  refOf({ subject, predicate, object }: Stmt): StatementRef {
    return {
      subject: subject.kind === 'iri' ? subject.text.report() : `_:${subject.text.report()}`,
      constraint: this.texts.report(this.#short(predicate)), object: this.texts.report(this.#shown(object)),
    };
  }
}

/** Entries by a short text. */
type ByShortText<T> = Map<string, Items<T>>; // bounded: a place, or a sentence that names one label: the names in it are those a schema can hold

/** What became of each statement: taken as a field, named not taken, or in a refusal. */
export class Ledger {
  readonly #taken: Items<HeldTaken>;
  readonly #named: Items<Held<NotTakenEntry>>;
  readonly #refused: Items<Stmt>;
  readonly #used = new Set<Stmt>();
  /**
   * The taken entries by the field and place they set, and those named `inverse-name` by their message: made when an entry first moves, as most files
   * move none. No other named entry moves, and the message of one may be as long as an address.
   */
  #takenAt: ByShortText<HeldTaken> | undefined;
  #inverseNamed: ByShortText<Held<NotTakenEntry>> | undefined;

  constructor(readonly store: Store) {
    const { texts } = store;
    [this.#taken, this.#named, this.#refused] = [texts.list(), texts.list(), texts.list()];
  }

  /** Add `item` to the list `index` keeps under `key`. */
  #listUnder<T>(index: ByShortText<T>, key: string, item: T): void {
    let list = index.get(key);
    if (list === undefined) { list = this.store.texts.list<T>(); index.set(key, list); }
    list.add(item);
  }
  #takenIndex(): ByShortText<HeldTaken> {
    if (this.#takenAt === undefined) {
      this.#takenAt = new Map();
      for (const held of this.#taken.each()) this.#listUnder(this.#takenAt, placeKey(held.entry.where, held.entry.field), held);
    }
    return this.#takenAt;
  }
  #inverseIndex(): ByShortText<Held<NotTakenEntry>> {
    if (this.#inverseNamed === undefined) {
      this.#inverseNamed = new Map();
      for (const held of this.#named.each()) if (held.entry.why === 'inverse-name') this.#listUnder(this.#inverseNamed, held.entry.message, held);
    }
    return this.#inverseNamed;
  }
  #keepNamed(entry: NotTakenEntry, stmt: Stmt): void {
    this.store.texts.keep(entry.message.length + placeLength(entry.where));
    const held = { entry, stmt };
    this.#named.add(held);
    if (this.#inverseNamed !== undefined && entry.why === 'inverse-name') this.#listUnder(this.#inverseNamed, entry.message, held);
  }

  /** `stmt` sets `field` of `where` to `value` (or names it, for a field in parentheses); `characters` are those of the value. */
  take(source: SchemaSource, stmt: Stmt, field: string, where: Place, value?: unknown, extra: { declared?: boolean; characters?: number } = {}): void {
    const { declared, characters = 0 } = extra;
    this.store.texts.enter(characters + placeLength(where));
    this.#used.add(stmt);
    const entry: TakenEntry = { source, ...this.store.refOf(stmt), field, where, ...(value === undefined ? {} : { value }), ...(declared === undefined ? {} : { declared }) };
    const held: HeldTaken = { entry, stmt, n: this.#taken.size };
    this.#taken.add(held);
    if (this.#takenAt !== undefined) this.#listUnder(this.#takenAt, placeKey(where, field), held);
  }
  /** `stmt` is named: no field holds it, or no value reads from it, or the like. */
  name(stmt: Stmt, why: NotTakenWhy, message: string, where?: Place): void {
    this.#used.add(stmt);
    this.#keepNamed({ ...this.store.refOf(stmt), why, message, ...(where === undefined ? {} : { where }) }, stmt);
  }
  /** `stmt` is in a refusal: counted as named. */
  refuse(stmt: Stmt): void {
    this.store.texts.keep();
    this.#used.add(stmt);
    this.#refused.add(stmt);
  }
  /** Is `stmt` already taken or named? */
  isUsed(stmt: Stmt): boolean {
    return this.#used.has(stmt);
  }

  /**
   * The statements of the subjects the reader owns that nothing took or named, each handed to `why` to be named. This is what keeps a predicate
   * the reader has no code for from being passed over.
   */
  sweep(owned: ReadonlySet<Node>, why: (stmt: Stmt) => { why: NotTakenWhy; message: string }): void {
    for (const stmt of this.store.all.each()) {
      if (this.#used.has(stmt) || !owned.has(stmt.subject)) continue;
      const answer = why(stmt);
      this.name(stmt, answer.why, answer.message);
    }
  }

  /** A taken entry that a mode will not apply is named instead, once per statement. */
  keepAsStored(where: Place, field: string, message: string): number {
    return this.retire(where, field, 'kept-as-stored', message);
  }

  /**
   * The statements named `inverse-name` for the label `stored` ({@link INVERSE_NAME_TEXT}), named `to` with `text` instead: the one move from named to
   * named. A reading that settled under one assumption and found it did not hold (a pair's inverse name kept as the stored label's, while the mode
   * kept the stored label whole) says what became of the statement, not what it would have become.
   */
  renameInverseNames(stored: string, to: Exclude<NotTakenWhy, 'inverse-name'>, text: string): number {
    const index = this.#inverseIndex();
    const message = INVERSE_NAME_TEXT(stored);
    const moved = index.get(message);
    if (moved === undefined) return 0;
    index.delete(message);
    for (const held of moved.each()) {
      this.store.texts.keep(text.length);
      held.entry = { ...held.entry, why: to, message: text };
    }
    return moved.size;
  }

  /** The taken entries that set `field` of `where`, named not taken instead (`why`), the last taken first: the one move from taken to named. */
  retire(where: Place, field: string, why: NotTakenWhy, message: string): number {
    const index = this.#takenIndex();
    const key = placeKey(where, field);
    const moved = index.get(key)?.sorted((a, b) => b.n - a.n);
    if (moved === undefined) return 0;
    index.delete(key);
    for (const held of moved.each()) {
      const { entry, stmt } = held;
      held.gone = true;
      this.#keepNamed({ subject: entry.subject, constraint: entry.constraint, object: entry.object, why, message, where: entry.where }, stmt);
    }
    return moved.size;
  }

  /** The taken entries that set `field` of `where` set `to` instead: a statement read as another field that holds exactly what it says. */
  reread(where: Place, field: string, to: string): void {
    const index = this.#takenIndex();
    const moved = index.get(placeKey(where, field));
    if (moved === undefined) return;
    index.delete(placeKey(where, field));
    const both = this.store.texts.list<HeldTaken>();
    for (const held of index.get(placeKey(where, to))?.each() ?? []) both.add(held);
    for (const held of moved.each()) { held.entry.field = to; both.add(held); }
    index.set(placeKey(where, to), both.sorted((a, b) => a.n - b.n));
  }

  /** The entries, and how many of the file's statements they cover: a statement a taken entry covers is taken, whatever else covers it too. */
  entries(): { taken: TakenEntry[]; notTaken: NotTakenEntry[]; counts: { statements: number; taken: number; notTaken: number; outside: number } } {
    const kept = this.#taken.where(held => held.gone !== true);
    const [named, refused] = [this.#named, this.#refused];
    const taken = this.store.reached((function* stmts() { for (const held of kept.each()) yield held.stmt; })());
    let notTaken = 0;
    for (const stmt of this.store.reached((function* stmts() { for (const held of named.each()) yield held.stmt; yield* refused.each(); })())) if (!taken.has(stmt)) notTaken++;
    const statements = this.store.all.size;
    return {
      taken: Array.from(kept.each(), held => held.entry),
      notTaken: Array.from(named.each(), held => held.entry),
      counts: { statements, taken: taken.size, notTaken, outside: statements - taken.size - notTaken },
    };
  }
}

// -- literals ----------------------------------------------------------------------------------------------------------------------------

const INTEGER_FAMILY: ReadonlySet<string> = new Set([
  'integer', 'int', 'long', 'short', 'byte', 'nonNegativeInteger', 'positiveInteger', 'nonPositiveInteger', 'negativeInteger',
  'unsignedInt', 'unsignedLong', 'unsignedShort', 'unsignedByte',
]);
const DATE_FAMILY: ReadonlySet<string> = new Set(['date', 'dateTime', 'dateTimeStamp']);
const DECIMAL_LEXICAL = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
const DOUBLE_LEXICAL = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const INTEGER_LEXICAL = /^[+-]?\d+$/;

/** The form a datatype's literals are read in: one for all the integers, one for the dates; `null` for a datatype no field holds. */
type Family = 'boolean' | 'decimal' | 'integer' | 'double' | 'date';
function familyOf(datatype: string): Family | null {
  if (!datatype.startsWith(ns('xsd'))) return null;
  const local = datatype.slice(ns('xsd').length);
  if (local === 'boolean' || local === 'decimal') return local;
  if (INTEGER_FAMILY.has(local)) return 'integer';
  if (local === 'double' || local === 'float') return 'double';
  return DATE_FAMILY.has(local) ? 'date' : null;
}

/** The text of a plain literal (no language, no datatype or `xsd:string`), else `null`. */
export function plainText(term: Thing): Text | null {
  return term.kind === 'literal' && term.language === undefined && (term.datatype === undefined || term.datatype.is(XSD_STRING)) ? term.value : null;
}

/** What the ledger says of a `ythril:renamedFrom` {@link Literals.earlierNames} could not read, on every reader alike. */
export const RENAMED_FROM_UNREADABLE = 'earlier names are one plain text holding a JSON array of at most 20 names';

/** The names a JSON array holds, else `null`. */
function namesIn(text: string): readonly string[] | null {
  let list: unknown;
  try { list = JSON.parse(text); } catch { return null; }
  return Array.isArray(list) && list.length <= RENAMED_FROM_MAX && list.every(n => TypeNameZ.safeParse(n).success) ? list as string[] : null;
}

/** A decimal's lexical form with no sign `+`, no leading or trailing zero: the form {@link decimalLexical} prints. */
function canonicalDecimal(lexical: string): string {
  const negative = lexical.startsWith('-');
  const [whole = '', fraction = ''] = lexical.replace(/^[+-]/, '').split('.');
  const w = whole.replace(/^0+(?=\d)/, '') || '0';
  // Counted from the end, not by a pattern: `0+$` tries every zero of a long run as its start.
  let end = fraction.length;
  while (end > 0 && fraction[end - 1] === '0') end--;
  const f = fraction.slice(0, end);
  const body = f === '' ? w : `${w}.${f}`;
  return negative && body !== '0' ? `-${body}` : body;
}
function decimalOf(lexical: string): number | null {
  if (!DECIMAL_LEXICAL.test(lexical)) return null;
  const n = Number(lexical);
  return Number.isFinite(n) && decimalLexical(n) === canonicalDecimal(lexical) ? n : null;
}
function integerOf(lexical: string): number | null {
  const n = INTEGER_LEXICAL.test(lexical) ? Number(lexical) : Number.NaN;
  return Number.isSafeInteger(n) ? n : null;
}
function doubleOf(lexical: string): number | null {
  const n = DOUBLE_LEXICAL.test(lexical) ? Number(lexical) : Number.NaN;
  return Number.isFinite(n) ? n : null;
}

/** What the literals of a file state, each text read once. */
export class Literals {
  readonly #familyOf: (datatype: Text) => Family | null;
  readonly #numbers: Readonly<Record<'decimal' | 'integer' | 'double', (lexical: Text) => number | null>>;
  readonly #isDate: (lexical: Text) => boolean;
  readonly #namesIn: (text: Text) => readonly string[] | null;

  constructor(readonly texts: Texts) {
    this.#familyOf = texts.reading(familyOf);
    this.#numbers = { decimal: texts.reading(decimalOf), integer: texts.reading(integerOf), double: texts.reading(doubleOf) };
    this.#isDate = texts.reading(lexical => temporalKind(lexical) !== null);
    this.#namesIn = texts.reading(namesIn);
  }

  /** Is `address` a datatype of the integer family (`xsd:integer` and the types derived from it)? */
  isInteger(address: Text): boolean { return this.#familyOf(address) === 'integer'; }

  /**
   * The value a literal states, as a property's enumeration member, default or bound is written: a text, a finite number, a boolean. A decimal
   * is read only when its double prints back as the same decimal; a date literal is its text. `null` for anything else (a language tag, a
   * datatype no field holds, an unreadable lexical form).
   */
  value(term: Thing): Text | number | boolean | null {
    if (term.kind !== 'literal') return null;
    const text = plainText(term);
    if (text !== null) return text;
    const { value, datatype, language } = term;
    if (language !== undefined || datatype === undefined) return null;
    const family = this.#familyOf(datatype);
    if (family === null) return null;
    if (family === 'boolean') return value.isOneOf(['true', '1']) ? true : value.isOneOf(['false', '0']) ? false : null;
    if (family === 'date') return this.#isDate(value) ? value : null;
    return this.#numbers[family](value);
  }

  /**
   * The values the members of an enumeration state, `null` when it is no list or a member states none: it is read whole or not at all, since a shorter
   * list would refuse what the file allows.
   */
  values(members: Items<Thing> | null): Items<Text | number | boolean> | null {
    if (members === null) return null;
    const out = this.texts.list<Text | number | boolean>();
    for (const member of members.each()) {
      const value = this.value(member);
      if (value === null) return null;
      out.add(value);
    }
    return out;
  }

  /** The number a literal states, for a bound or a count: a number from {@link value}, else `null`. */
  number(term: Thing): number | null {
    const value = this.value(term);
    return typeof value === 'number' ? value : null;
  }

  /** The whole number a literal of the integer family states, else `null`. */
  whole(term: Thing): number | null {
    return term.kind === 'literal' && term.datatype !== undefined && this.isInteger(term.datatype) ? this.number(term) : null;
  }

  /**
   * `ythril:renamedFrom` read back (Q-1009): the earlier names, newest first, from the one plain literal the export writes them in (a JSON array of
   * names), else `null`. A list the schema would refuse (not names, more than `RENAMED_FROM_MAX`, a name longer than a type name) is `null`, so the
   * caller names it as an unreadable value and never stores half of it.
   */
  earlierNames(term: Thing): readonly string[] | null {
    const text = plainText(term);
    return text === null ? null : this.#namesIn(text);
  }
}
