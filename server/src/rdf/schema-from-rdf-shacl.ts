/**
 * The SHACL half of the schema reader: node shapes and property shapes of a file, read to the claims they make on a space's type schemas
 * (bundle-270, slice S8, Q-754). The inverse of the shapes `schema-owl-shacl.ts` writes.
 *
 * ## What it prevents
 *
 * - **A constraint read looser than it was written.** Each constraint is read only in a form whose field holds exactly what it says
 *   (`schema-from-rdf-constraints.ts` holds the table and the rule): a bare `sh:minInclusive` only on a value the shape types as a number, a bare
 *   `sh:pattern` only on text and only where SPARQL and ECMAScript read it alike with no flags, a datatype only where a field is that datatype,
 *   a count of one for required and for a one-only label (never a count of two), an endpoint list only in the guarded form the export writes
 *   (an end that is no entity passes). What is not read is named by the sweep of {@link Ledger}, never passed over.
 * - **An enumeration shorter than the file's.** `sh:in` is read whole or not at all; the integer the export writes beside a whole decimal
 *   is one member.
 * - **A shape guessed into a type.** A node shape is a type only through its target (a class, or the subjects of a property); one that targets
 *   nothing, or both, is named or refused. A class the shape targets may be one the file does not declare, and the entry says so.
 * - **An edge label's properties lost.** The properties of an edge hang on shapes aimed at the label's reifiers, not on its node shape; they
 *   are found by their shape's address or their target, and attached to the label by name.
 *
 * Pure.
 */
import {
  DATE_PASSED_VALUES, MAX_MESSAGE_LENGTH, MAX_PATTERN_LENGTH, MAX_RULE_LENGTH, MERGE_FNS, RULE_NAME_PATTERN, hasReDoSRisk, libraryEntryNameOf,
  type KnowledgeType,
} from '@ythril-network/schema';
import { isObjectPrototypeName } from '@ythril-network/schema/internal';
import { overCodePoints } from '../util/code-points.js';
import { CDT_UCUM, QUANTITY_VALUES, RDF_DIR_LANG_STRING, RDF_LANG_STRING } from './literals.js';
import { patternReadsAlike } from './portable-pattern.js';
import type { Inherited } from './schema-from-rdf-class-lines.js';
import {
  hasObject, objectIri, RDFS, RDF_TYPE, SH, XSD, YTHRIL, plainText, RENAMED_FROM_UNREADABLE, type Node, type Stmt, type Thing,
} from './schema-from-rdf-store.js';
import {
  draftOf, FIXED_LABEL_TEXT, isFixedLabelTerm, isLive, keepOwnAddress, nameByAddress, nameByLabels, propOf, readCarries, refuseWith,
  type LiveType, type PropDraft, type ReadContext, type TypeDraft,
} from './schema-from-rdf-drafts.js';
import type { Items, Text } from './schema-from-rdf-texts.js';

const NUMBER_DATATYPES: readonly string[] = [XSD('decimal'), XSD('double'), XSD('float')];
const DATE_FAMILY: readonly string[] = [XSD('date'), XSD('dateTime'), XSD('dateTimeStamp')];
const [XSD_STRING, XSD_BOOLEAN, XSD_DECIMAL, XSD_INTEGER, RDFS_LABEL] = [XSD('string'), XSD('boolean'), XSD('decimal'), XSD('integer'), RDFS('label')] as const;
const [NODE_SHAPE, PROPERTY_SHAPE] = [SH('NodeShape'), SH('PropertyShape')] as const;
const [TARGET_CLASS, TARGET_SUBJECTS_OF, TARGET_OBJECTS_OF, TARGET_NODE] = [SH('targetClass'), SH('targetSubjectsOf'), SH('targetObjectsOf'), SH('targetNode')] as const;
const [PATH, PROPERTY, NAME, DESCRIPTION, DEFAULT_VALUE, FLAGS] = [SH('path'), SH('property'), SH('name'), SH('description'), SH('defaultValue'), SH('flags')] as const;
const [DATATYPE, CLASS, IN, PATTERN, MIN_COUNT, MAX_COUNT] = [SH('datatype'), SH('class'), SH('in'), SH('pattern'), SH('minCount'), SH('maxCount')] as const;
const [MIN_LENGTH, MIN_INCLUSIVE, MAX_INCLUSIVE, NOT, OR] = [SH('minLength'), SH('minInclusive'), SH('maxInclusive'), SH('not'), SH('or')] as const;
const [CARRIES, USUAL_UNIT, OWN_PATTERN, MERGE_FN, RENAMED_FROM] = [YTHRIL('carries'), YTHRIL('usualUnit'), YTHRIL('pattern'), YTHRIL('mergeFn'), YTHRIL('renamedFrom')] as const;
const [ENTITY, UNTYPED, ENDPOINT_FROM, ENDPOINT_TO, REQUIRED_EDGE_PROPERTY] = [
  YTHRIL('Entity'), YTHRIL('Untyped'), YTHRIL('endpointFrom'), YTHRIL('endpointTo'), YTHRIL('requiredEdgeProperty'),
] as const;
const [NAMING_PATTERN, RETENTION_DAYS, RETENTION_CONTENT_DAYS, SUPPRESS_EMBEDDINGS, WHEN_DUE_PASSES, UNRESOLVED_REF] = [
  YTHRIL('namingPattern'), YTHRIL('retentionDays'), YTHRIL('retentionContentDays'), YTHRIL('suppressEmbeddings'), YTHRIL('whenDuePasses'), YTHRIL('unresolvedRef'),
] as const;
const [RULE, RULE_NAME, RULE_EXPRESSION, RULE_MESSAGE] = [YTHRIL('rule'), YTHRIL('ruleName'), YTHRIL('ruleExpression'), YTHRIL('ruleMessage')] as const;
/** The longest a retention is: a hundred years of days (the schema's own bound). */
const RETENTION_DAYS_MAX = 36500;
/** How deep a choice may nest: the export's forms are three deep. */
const ATOM_DEPTH_MAX = 4;
/** A guarded bound has two members (not a number, or the bound); an endpoint choice has a class and the escape at least. */
const GUARD_MEMBERS = 2;

const NAME_UNREADABLE = 'a name is a plain text: a name with a language tag or a datatype is not read';
const ENUM_UNREADABLE = 'an enumeration with a member that is no plain value (or that is no list) is not read: a shorter list would refuse what the file allows';
const PATTERN_UNUSABLE = 'a pattern the schema cannot run (too long, a quantified group holding a quantifier, or not an expression)';
const PATTERN_READ_TWO_WAYS = 'a pattern SPARQL and ECMAScript do not read alike (or one the schema cannot run)';
const PATTERN_WITH_FLAGS = 'a pattern with flags means something else than the schema\'s pattern, which has none';
const NO_ENDPOINT_TEXT = 'a class the file does not declare (and the space\'s names do not read) has no entity type to be an endpoint';
const WAS_UNREADABLE = 'the value is no plain value a field holds';

const byObject = (a: Stmt, b: Stmt): number => {
  const [x, y] = [objectIri(a), objectIri(b)];
  return x === null || y === null ? 0 : x.text.compare(y.text);
};

/** The node shapes of the file: a subject that states a target or is typed `sh:NodeShape`, and is no property shape (it has no path). */
function nodeShapes(ctx: ReadContext): Items<Node> {
  const typed = ctx.store.withType([SH('NodeShape')]);
  const targeted = ctx.store.withPredicate([TARGET_CLASS, TARGET_SUBJECTS_OF, TARGET_OBJECTS_OF, TARGET_NODE]);
  const seen = new Set<Node>();
  const out = ctx.store.texts.list<Node>();
  for (const subjects of [typed, targeted]) {
    for (const subject of subjects.each()) {
      if (seen.has(subject) || ctx.store.of(subject).some(s => s.predicate.is(PATH))) continue;
      seen.add(subject);
      out.add(subject);
    }
  }
  return out;
}

/** A pattern the schema can hold and run: bounded, no risk of a quantified group holding a quantifier, and an expression ECMAScript reads. */
function usablePattern(text: string): boolean {
  if (overCodePoints(text, MAX_PATTERN_LENGTH) || hasReDoSRisk(text)) return false;
  try { new RegExp(text); return true; } catch { return false; }
}
const isUsable = (ctx: ReadContext, pattern: Text): boolean => ctx.store.texts.reading(usablePattern)(pattern);
/** Can the schema run `pattern`, and does SPARQL read it alike? */
const readsAlike = (ctx: ReadContext, pattern: Text): boolean => isUsable(ctx, pattern) && ctx.store.texts.reading(patternReadsAlike)(pattern);

/**
 * Find the types the shapes declare: each node shape that targets a class or the subjects of a property becomes (or joins) the draft of that
 * term, with its kind and names from its target, its address and its `sh:name`. A shape of no target, of two kinds of target, or of a term no
 * schema holds is named or refused.
 */
export function discoverShapes(ctx: ReadContext): void {
  const { store, ledger } = ctx;
  for (const shape of nodeShapes(ctx).each()) {
    ctx.owned.add(shape);
    for (const stmt of store.of(shape).each()) {
      if (stmt.predicate.is(TARGET_OBJECTS_OF) || stmt.predicate.is(TARGET_NODE)) ledger.name(stmt, 'no-field', 'a shape aimed at the objects of a property, or at one node, is no type: a type is a class or the subjects of an edge label');
    }
    const targets = (predicate: string): Items<Stmt> => {
      const all = store.of(shape, predicate);
      for (const stmt of all.each()) if (stmt.object.kind !== 'iri') ledger.name(stmt, 'unreadable-value', 'a target is an address');
      return all.where(s => s.object.kind === 'iri').sorted(byObject);
    };
    const [classes, labels] = [targets(TARGET_CLASS), targets(TARGET_SUBJECTS_OF)];
    const [asClass, asLabel] = [classes.first(), labels.first()];
    if (asClass !== undefined && asLabel !== undefined) {
      refuseWith(ctx, 'contradiction', 'a shape targets a class and the subjects of a property: a type is a record type or an edge label, never both', [asClass, asLabel]);
      continue;
    }
    const target = asClass ?? asLabel;
    const term = target === undefined ? null : objectIri(target);
    if (target === undefined || term === null || ctx.skip.has(term)) continue;
    for (const stmt of (asClass === undefined ? labels : classes).each()) {
      if (stmt !== target) ledger.name(stmt, 'second-value', 'a type has one class (or label): this shape\'s other targets are not read');
    }
    const read = ctx.readTerm(term.text);
    if (read.how === 'rejected') { ledger.name(target, read.why, read.message); continue; }
    if (read.how === 'derived' && (read.prop !== undefined || read.kind === 'file' || (read.kind === 'edge' && asClass !== undefined))) {
      ledger.name(target, 'no-field', read.kind === 'file' ? 'a file has no type schema' : read.kind === 'edge' ? 'the class of an edge label\'s reifiers: the label is the type, not this class' : 'it is the address of a property, and a type is targeted here');
      continue;
    }
    // A shape aimed at a fixed label (what a pre-bundle export wrote for sameAs) is no own edge type: the OWL reader's question, asked here too.
    if (asClass === undefined && isFixedLabelTerm(read, term)) { ledger.name(target, 'no-field', FIXED_LABEL_TEXT); continue; }
    const draft = draftOf(ctx, term);
    draft.shapes.add(shape);
    if (asClass !== undefined) draft.classStmts.add(target); else draft.labelStmts.add(target);
    if (asClass === undefined) draft.kinds.add({ kind: 'edge', stmt: target });
    nameByAddress(draft, read, target, 'shacl');
    keepOwnAddress(draft, read, target, 'shacl');
    const at = shape.kind === 'iri' ? ctx.readShape(shape.text) : undefined;
    if (at !== undefined && at.prop === undefined) { draft.kinds.add({ kind: at.kind, stmt: target }); draft.nameBy(at.type, 'address', 'shacl'); }
    nameByLabels(ctx, draft, store.of(shape, NAME), 'shacl', NAME_UNREADABLE);
  }
}

// -- the forms a choice (sh:or) is written in ---------------------------------------------------------------------------------------------

type Atom =
  | { readonly form: 'datatype'; readonly datatype: Text; /** The enumeration and pattern the export puts on the member of a marked property they apply to. */ readonly on?: Items<Stmt> }
  | { readonly form: 'class'; readonly term: Node }
  | { readonly form: 'minInclusive' | 'maxInclusive'; readonly bound: Thing }
  | { readonly form: 'pattern'; readonly text: Text }
  | { readonly form: 'not'; readonly inner: Atom }
  | { readonly form: 'or'; readonly members: Items<Atom> };

/** One member of a choice: a node with one statement, or a datatype with an enumeration and a pattern beside it, in one of the forms the export writes; `null` for anything else. */
function atomOf(ctx: ReadContext, term: Thing, depth: number): Atom | null {
  if (term.kind !== 'blank' || depth > ATOM_DEPTH_MAX) return null;
  const stmts = ctx.store.of(term);
  // The choice is held whole until its form is known, and it may name one member many times: a member counts as kept, with the statements it holds.
  ctx.store.texts.keep();
  if (stmts.size !== 1) {
    const datatypes = stmts.where(s => s.predicate.is(DATATYPE));
    const beside = stmts.where(s => s.predicate.is(IN) || s.predicate.is(PATTERN));
    const named = datatypes.first()?.object;
    return datatypes.size === 1 && beside.size > 0 && beside.size === stmts.size - 1 && named?.kind === 'iri' ? { form: 'datatype', datatype: named.text, on: beside } : null;
  }
  const { predicate: p, object: o } = stmts.first()!;
  if (p.is(DATATYPE) && o.kind === 'iri') return { form: 'datatype', datatype: o.text };
  if (p.is(CLASS) && o.kind === 'iri') return { form: 'class', term: o };
  if (p.is(MIN_INCLUSIVE)) return { form: 'minInclusive', bound: o };
  if (p.is(MAX_INCLUSIVE)) return { form: 'maxInclusive', bound: o };
  if (p.is(PATTERN)) { const text = plainText(o); return text === null ? null : { form: 'pattern', text }; }
  if (p.is(NOT)) { const inner = atomOf(ctx, o, depth + 1); return inner === null ? null : { form: 'not', inner }; }
  if (p.is(OR)) { const members = atomsOf(ctx, o, depth + 1); return members === null ? null : { form: 'or', members }; }
  return null;
}
/** The members of a choice, `null` when they are no list or one of them has none of the forms. */
function atomsOf(ctx: ReadContext, choice: Thing, depth = 0): Items<Atom> | null {
  const items = ctx.store.list(choice);
  if (items === null) return null;
  const atoms = ctx.store.texts.list<Atom>();
  for (const item of items.each()) {
    const atom = atomOf(ctx, item, depth);
    if (atom === null) return null;
    atoms.add(atom);
  }
  return atoms;
}

/** Are `atoms` exactly `datatypes`, in any order? */
const areDatatypes = (atoms: Items<Atom>, datatypes: readonly string[]): boolean =>
  atoms.size === datatypes.length && !atoms.some(a => a.form !== 'datatype') && datatypes.every(d => atoms.some(a => a.form === 'datatype' && a.datatype.is(d)));
const NUMBER_FORM: readonly string[] = [XSD_DECIMAL, XSD_INTEGER];
const DATE_FORM: readonly string[] = [XSD('dateTimeStamp'), XSD('dateTime'), XSD('date'), XSD_STRING];
const LANGUAGES_FORM: readonly string[] = [XSD_STRING, RDF_LANG_STRING, RDF_DIR_LANG_STRING];
const QUANTITY_FORM: readonly string[] = [XSD_DECIMAL, XSD_INTEGER, CDT_UCUM];
/** The datatypes a guarded pattern does not apply to. */
const NO_TEXT_FORM: readonly string[] = [XSD_DECIMAL, XSD_INTEGER, XSD_BOOLEAN];
const isNoNumber = (a: Atom | undefined): boolean => a?.form === 'not' && a.inner.form === 'or' && areDatatypes(a.inner.members, NUMBER_FORM);

/** The statements of a languages-marked shape that count its values: one per language, at most one plain (`schema-owl-shacl.ts`). */
const MARKED_LANGUAGE_COUNTS: readonly string[] = Object.freeze(['uniqueLang', 'qualifiedValueShape', 'qualifiedMaxCount', 'qualifiedMinCount'].map(l => SH(l)));

type OrForm =
  | { readonly form: 'number' | 'date' | 'languages' | 'quantity' | 'unknown' } | { readonly form: 'minimum' | 'maximum'; readonly bound: Thing }
  | { readonly form: 'pattern'; readonly text: Text } | { readonly form: 'endpoints'; readonly classes: Items<Node> };

/** Which form of the export a choice is: a number's type, a date's, a guarded bound, a guarded pattern, an edge's endpoints. */
function orFormOf(ctx: ReadContext, atoms: Items<Atom>): OrForm {
  if (areDatatypes(atoms, NUMBER_FORM)) return { form: 'number' };
  if (areDatatypes(atoms, DATE_FORM)) return { form: 'date' };
  if (areDatatypes(atoms, LANGUAGES_FORM)) return { form: 'languages' };
  if (areDatatypes(atoms, QUANTITY_FORM)) return { form: 'quantity' };
  if (atoms.size === GUARD_MEMBERS) {
    const [guard, bound] = atoms.each();
    if (isNoNumber(guard) && bound?.form === 'minInclusive') return { form: 'minimum', bound: bound.bound };
    if (isNoNumber(guard) && bound?.form === 'maxInclusive') return { form: 'maximum', bound: bound.bound };
  }
  if (atoms.size === NO_TEXT_FORM.length + 1 && areDatatypes(atoms.where(a => a.form !== 'pattern'), NO_TEXT_FORM)) {
    const pattern = atoms.find(a => a.form === 'pattern');
    if (pattern?.form === 'pattern') return { form: 'pattern', text: pattern.text };
  }
  if (atoms.size < GUARD_MEMBERS) return { form: 'unknown' };
  // The classes, and last of all the end that is no entity.
  const classes = ctx.store.texts.list<Node>();
  let last: Atom | undefined;
  for (const atom of atoms.each()) {
    if (last?.form === 'class') classes.add(last.term);
    else if (last !== undefined) return { form: 'unknown' };
    last = atom;
  }
  return last?.form === 'not' && last.inner.form === 'class' && last.inner.term.text.is(ENTITY) ? { form: 'endpoints', classes } : { form: 'unknown' };
}

/** The members of the choice `stmt` states, and the form they are written in. */
function choiceOf(ctx: ReadContext, stmt: Stmt): { readonly atoms: Items<Atom> | null; readonly form: OrForm } {
  const atoms = atomsOf(ctx, stmt.object);
  return { atoms, form: atoms === null ? { form: 'unknown' } : orFormOf(ctx, atoms) };
}

// -- one side of an edge's endpoints ------------------------------------------------------------------------------------------------------

interface Side { listed?: { readonly stmt: Stmt; readonly members: Items<Text> }; readonly annotations: Items<{ readonly stmt: Stmt; readonly member: Text }> }
/** What a type's shapes say beside its fields: the endpoints of an edge, and the properties every edge of the type carries. */
interface Sides { readonly from: Side; readonly to: Side; readonly required: Items<{ readonly stmt: Stmt; readonly term: Node }> }
function newSides(ctx: ReadContext): Sides {
  const { texts } = ctx.store;
  texts.keep();
  return { from: { annotations: texts.list() }, to: { annotations: texts.list() }, required: texts.list() };
}

/** The name of the entity type a class is: the untyped bucket, a type the file declares at that address, or a type the space's vocabulary names. */
function memberOf(ctx: ReadContext, term: Node): Text | null {
  if (term.text.is(UNTYPED)) return ctx.store.texts.of('UNTYPED');
  const draft = ctx.drafts.get(term);
  if (draft !== undefined) return isLive(draft) && draft.kind === 'entity' ? draft.name : null;
  const read = ctx.readTerm(term.text);
  return read.how === 'derived' && read.kind === 'entity' && read.type !== null && read.prop === undefined ? read.type : null;
}

/** The members a list of classes names, each once in order; `null` when a class names no entity type. */
function membersOf(ctx: ReadContext, classes: Items<Node>): Items<Text> | null {
  const seen = new Set<Text>();
  const out = ctx.store.texts.list<Text>();
  for (const term of classes.each()) {
    const member = memberOf(ctx, term);
    if (member === null) return null;
    if (!seen.has(member)) { seen.add(member); out.add(member); }
  }
  return out;
}

/** Read an endpoint choice into `side`: the members in the order written, or the choice named when it is not the export's form or a class has no name. */
function readEndpointOr(ctx: ReadContext, stmt: Stmt, side: Side): void {
  const { form } = choiceOf(ctx, stmt);
  if (form.form !== 'endpoints') {
    ctx.ledger.name(stmt, 'looser-field', 'a choice of classes that is not the guarded form the export writes (classes, and an end that is no entity passes): endpoints would let a fact through');
    return;
  }
  const members = membersOf(ctx, form.classes);
  if (members === null) ctx.ledger.name(stmt, 'unreadable-value', NO_ENDPOINT_TEXT);
  else side.listed = { stmt, members };
}

/** Put one side's claims on the draft: the list in the order written, held against its annotations; annotations alone give the members in their order. */
function finishSide(ctx: ReadContext, draft: TypeDraft, field: 'endpoints.from' | 'endpoints.to', side: Side): void {
  const { listed, annotations } = side;
  const first = annotations.first();
  if (listed === undefined && first === undefined) return;
  const annotated = new Set<Text>();
  const members = ctx.store.texts.list<Text>();
  for (const { member } of annotations.each()) if (!annotated.has(member)) { annotated.add(member); members.add(member); }
  if (listed !== undefined) {
    draft.claim(field, listed.members, listed.stmt, 'shacl');
    if (first === undefined) return;
    const inChoice = new Set<Text>(listed.members.each());
    for (const a of annotations.each()) {
      if (inChoice.has(a.member)) draft.structural(field, a.stmt, 'shacl');
      else refuseWith(ctx, 'contradiction', `an edge type's ${field} says ${a.member.write()} in one place and the choice beside it does not`, [a.stmt, listed.stmt], { field });
    }
    const unmarked = listed.members.find(m => !annotated.has(m));
    if (unmarked !== undefined) refuseWith(ctx, 'contradiction', `an edge type's ${field} lists ${unmarked.write()} in its choice and its annotations do not`, [listed.stmt, first.stmt], { field });
  } else if (first !== undefined) {
    draft.claim(field, members, first.stmt, 'shacl');
    for (const a of annotations.each()) if (a !== first) draft.structural(field, a.stmt, 'shacl');
  }
}

// -- property shapes ---------------------------------------------------------------------------------------------------------------------

/** The members of an enumeration the export wrote: the integer beside a whole decimal of the same value is the same member. */
function membersWithoutTwins(ctx: ReadContext, items: Items<Thing>): Items<Thing> {
  const { literals, texts } = ctx.store;
  const out = texts.list<Thing>();
  let prev: Thing | undefined;
  for (const item of items.each()) {
    const twin = prev?.kind === 'literal' && item.kind === 'literal' && item.datatype?.is(XSD_INTEGER) === true && prev.datatype?.is(XSD_DECIMAL) === true
      && literals.number(prev) !== null && literals.number(prev) === literals.number(item);
    if (twin) continue;
    out.add(item);
    prev = item;
  }
  return out;
}
/** The values of the enumeration `stmt` states, `null` when it is not read. */
function enumOf(ctx: ReadContext, stmt: Stmt): ReturnType<ReadContext['store']['literals']['values']> {
  const items = ctx.store.list(stmt.object);
  return items === null ? null : ctx.store.literals.values(membersWithoutTwins(ctx, items));
}

/** What one shape of a property says about its own value type, read before its constraints: a bound or a pattern depends on it. */
function typeOfShape(ctx: ReadContext, shape: Node): { number: boolean; string: boolean } {
  const datatypes = ctx.store.of(shape, DATATYPE);
  let number = datatypes.size > 0 && !datatypes.some(s => !hasObject(s, NUMBER_DATATYPES));
  const string = datatypes.size === 1 && datatypes.some(s => hasObject(s, XSD_STRING));
  for (const stmt of ctx.store.of(shape, OR).each()) if (choiceOf(ctx, stmt).form.form === 'number') number = true;
  return { number, string };
}

/** The datatype statement of a property shape: a type, or named looser (a field would accept more) or no field. */
function readDatatype(ctx: ReadContext, stmt: Stmt, prop: PropDraft): void {
  const datatype = objectIri(stmt)?.text;
  if (datatype === undefined) ctx.ledger.name(stmt, 'unreadable-value', 'a datatype is an address');
  else if (datatype.is(XSD_STRING)) prop.claim('type', 'string', stmt, 'shacl');
  else if (datatype.is(XSD_BOOLEAN)) prop.claim('type', 'boolean', stmt, 'shacl');
  else if (datatype.isOneOf(NUMBER_DATATYPES)) prop.claim('type', 'number', stmt, 'shacl');
  else if (ctx.store.literals.isInteger(datatype)) ctx.ledger.name(stmt, 'looser-field', 'whole numbers only: the type number also takes 1.5, so it would accept what this refuses');
  else if (datatype.isOneOf(DATE_FAMILY)) ctx.ledger.name(stmt, 'looser-field', 'one date form: the type date takes all of them, so it would accept what this refuses');
  else ctx.ledger.name(stmt, 'no-field', 'a datatype no field holds');
}

/**
 * The enumeration a marked property's members carry (`sh:in` on the string member of text in several languages, on each number member of a
 * quantity): one claim of `enum` from the first, the same list on the others read as the same statement; a pattern beside a string member is the
 * one `ythril:pattern` states, read as that. An enumeration that is no list of plain values is named, as a flat one is.
 */
function readMemberConstraints(ctx: ReadContext, atoms: Items<Atom>, prop: PropDraft): void {
  let claimed = false;
  for (const atom of atoms.each()) {
    if (atom.form !== 'datatype' || atom.on === undefined) continue;
    for (const stmt of atom.on.each()) {
      if (stmt.predicate.is(PATTERN)) { prop.structural('pattern', stmt, 'shacl'); continue; }
      if (claimed) { prop.structural('enum', stmt, 'shacl'); continue; }
      const values = enumOf(ctx, stmt);
      if (values === null) ctx.ledger.name(stmt, 'unreadable-value', ENUM_UNREADABLE);
      else { prop.claim('enum', values, stmt, 'shacl'); claimed = true; }
    }
  }
}

function readChoice(ctx: ReadContext, stmt: Stmt, prop: PropDraft): void {
  const { atoms, form } = choiceOf(ctx, stmt);
  switch (form.form) {
    case 'number': case 'quantity': case 'languages':
      if (atoms !== null) readMemberConstraints(ctx, atoms, prop);
      prop.claim('type', form.form === 'languages' ? 'string' : 'number', stmt, 'shacl');
      break;
    case 'date': prop.claim('type', 'date', stmt, 'shacl'); break;
    case 'minimum': case 'maximum': {
      const bound = ctx.store.literals.number(form.bound);
      if (bound === null) ctx.ledger.name(stmt, 'unreadable-value', 'a bound is a number');
      else prop.claim(form.form, bound, stmt, 'shacl');
      break;
    }
    case 'pattern':
      if (isUsable(ctx, form.text)) prop.claim('pattern', form.text, stmt, 'shacl');
      else ctx.ledger.name(stmt, 'unreadable-value', PATTERN_UNUSABLE);
      break;
    case 'endpoints': case 'unknown':
      ctx.ledger.name(stmt, 'no-field', 'a choice that is none of the forms the export writes (a number, a date, a guarded bound or pattern): no field holds it');
  }
}

/** The constraints of a property shape that are not about the label of an edge: each read as a claim, or named. */
function readConstraints(ctx: ReadContext, shape: Node, prop: PropDraft, kind: KnowledgeType): void {
  const { ledger, store } = ctx;
  const { literals } = store;
  const typed = typeOfShape(ctx, shape);
  const hasCount = store.of(shape, MIN_COUNT).some(s => literals.whole(s.object) === 1);
  const hasFlags = store.of(shape, FLAGS).size > 0;
  const alone = store.texts.list<PropDraft>();
  alone.add(prop);
  const mark = readCarries(ctx, store.of(shape, CARRIES), store.of(shape, USUAL_UNIT), alone, 'shacl');
  for (const stmt of store.of(shape).each()) {
    if (ledger.isUsed(stmt)) continue;
    const { predicate: p, object: o } = stmt;
    if (p.is(RDF_TYPE)) { if (hasObject(stmt, PROPERTY_SHAPE)) prop.structural('(declaration)', stmt, 'shacl'); }
    // The counts of a marked property's shape (Q-1000): one value per language and one plain value, or a decimal beside its UCUM literal.
    else if (mark?.kind === 'languages' && p.isOneOf(MARKED_LANGUAGE_COUNTS)) prop.structural('carries', stmt, 'shacl');
    else if (mark?.kind === 'quantity' && p.is(MAX_COUNT) && literals.whole(o) === QUANTITY_VALUES) prop.structural('carries', stmt, 'shacl');
    else if (p.is(DESCRIPTION)) {
      const text = plainText(o);
      if (text === null) ledger.name(stmt, 'unreadable-value', 'a description is a plain text');
      else prop.claim('description', text, stmt, 'shacl');
    } else if (p.is(MAX_COUNT)) {
      if (literals.whole(o) === 1) prop.structural('(every property)', stmt, 'shacl');
      else ledger.name(stmt, 'no-field', 'a property holds one value, always: a count of anything else is no field');
    } else if (p.is(MIN_COUNT)) {
      const n = literals.whole(o);
      if (n === 1) prop.claim('required', true, stmt, 'shacl');
      else if (n === 0) prop.structural('required', stmt, 'shacl', { value: false });
      else ledger.name(stmt, 'no-field', 'required means one value present and not empty: a count of anything else is no field');
    } else if (p.is(MIN_LENGTH)) {
      if (literals.whole(o) === 1 && hasCount) prop.claim('required', true, stmt, 'shacl');
      else ledger.name(stmt, 'no-field', 'a length of one beside a count of one is what required states; any other length is no field');
    } else if (p.is(DATATYPE)) readDatatype(ctx, stmt, prop);
    else if (p.is(IN)) {
      const values = enumOf(ctx, stmt);
      if (values === null) ledger.name(stmt, 'unreadable-value', ENUM_UNREADABLE);
      else prop.claim('enum', values, stmt, 'shacl');
    } else if (p.is(MIN_INCLUSIVE) || p.is(MAX_INCLUSIVE)) {
      const bound = literals.number(o);
      if (bound === null) ledger.name(stmt, 'unreadable-value', 'a bound is a number');
      else if (typed.number) prop.claim(p.is(MIN_INCLUSIVE) ? 'minimum' : 'maximum', bound, stmt, 'shacl');
      else ledger.name(stmt, 'looser-field', 'a bound on a value that may be another type: the schema reads a range only on a number, so it would let a text through');
    } else if (p.is(PATTERN)) {
      const text = plainText(o);
      if (text === null) ledger.name(stmt, 'unreadable-value', 'a pattern is a plain text');
      else if (hasFlags) ledger.name(stmt, 'no-field', PATTERN_WITH_FLAGS);
      else if (!typed.string) ledger.name(stmt, 'looser-field', 'a pattern on a value that may be another type: the schema reads a pattern only on text, so it would let a number through');
      else if (!readsAlike(ctx, text)) ledger.name(stmt, 'unreadable-value', PATTERN_READ_TWO_WAYS);
      else prop.claim('pattern', text, stmt, 'shacl');
    } else if (p.is(OR)) readChoice(ctx, stmt, prop);
    else if (p.is(OWN_PATTERN)) {
      const text = plainText(o);
      if (text !== null && isUsable(ctx, text)) prop.claim('pattern', text, stmt, 'shacl');
      else ledger.name(stmt, 'unreadable-value', PATTERN_UNUSABLE);
    } else if (p.is(MERGE_FN)) {
      const text = plainText(o);
      if (text?.isOneOf(MERGE_FNS) === true) prop.claim('mergeFn', text, stmt, 'shacl');
      else ledger.name(stmt, 'unreadable-value', 'a merge function is one of the names the schema knows');
    } else if (p.is(RENAMED_FROM)) {
      const earlier = literals.earlierNames(o);
      if (earlier !== null) prop.claim('renamedFrom', earlier, stmt, 'shacl');
      else ledger.name(stmt, 'unreadable-value', RENAMED_FROM_UNREADABLE);
    } else if (p.is(DEFAULT_VALUE)) {
      const value = literals.value(o);
      if (value === null) ledger.name(stmt, 'unreadable-value', WAS_UNREADABLE);
      else prop.claim('default', value, stmt, 'shacl');
    } else if (p.is(TARGET_CLASS) && kind === 'edge' && o.kind === 'iri') prop.structural('(declaration)', stmt, 'shacl');
  }
}

/** The shape of an entity's name: only its pattern is a field (the naming pattern). */
function readNamePattern(ctx: ReadContext, shape: Node, draft: TypeDraft): void {
  const { ledger, store } = ctx;
  const hasFlags = store.of(shape, FLAGS).size > 0;
  for (const stmt of store.of(shape).each()) {
    if (ledger.isUsed(stmt)) continue;
    const { predicate: p, object: o } = stmt;
    if (p.is(RDF_TYPE) && hasObject(stmt, PROPERTY_SHAPE)) draft.structural('(declaration)', stmt, 'shacl');
    else if (p.is(PATH)) draft.structural('(declaration)', stmt, 'shacl');
    else if (p.is(NAME) && plainText(o)?.is('name') === true) draft.structural('(name)', stmt, 'shacl');
    else if (p.is(PATTERN)) {
      const text = plainText(o);
      if (text === null) ledger.name(stmt, 'unreadable-value', 'a pattern is a plain text');
      else if (hasFlags) ledger.name(stmt, 'no-field', PATTERN_WITH_FLAGS);
      else if (!readsAlike(ctx, text)) ledger.name(stmt, 'unreadable-value', PATTERN_READ_TWO_WAYS);
      else draft.claim('namingPattern', text, stmt, 'shacl');
    }
  }
}

/** The property shape of an edge label itself: the object side's endpoints and the one-only mark. */
function readLabelShape(ctx: ReadContext, shape: Node, draft: LiveType, sides: Sides): void {
  const { ledger, store } = ctx;
  for (const stmt of store.of(shape).each()) {
    if (ledger.isUsed(stmt)) continue;
    const { predicate: p, object: o } = stmt;
    if (p.is(RDF_TYPE) && hasObject(stmt, PROPERTY_SHAPE)) draft.structural('(declaration)', stmt, 'shacl');
    else if (p.is(PATH)) draft.structural('(declaration)', stmt, 'shacl');
    else if (p.is(NAME) && plainText(o) === draft.name) draft.structural('(name)', stmt, 'shacl');
    else if (p.is(MAX_COUNT)) {
      if (store.literals.whole(o) === 1) draft.claim('functional', true, stmt, 'shacl');
      else ledger.name(stmt, 'no-field', 'one-only is a count of one: a label that allows two or more is the label as it is, and no field says so');
    } else if (p.is(OR)) readEndpointOr(ctx, stmt, sides.to);
    else if (p.is(CLASS)) ledger.name(stmt, 'looser-field', 'the class of the end of an edge label: endpoints are checked only when the other end is an entity, so they would accept a fact where this refuses one');
  }
}

/** The types the classes of an answer stand for, by kind and name. */
type TypesAmong = Readonly<Record<KnowledgeType, Set<Text>>>;
/** {@link typesAmong} for each answer that is still held: a type's properties are read one after the other, and one answer is held for them ({@link ClassLines}). */
const TYPES_AMONG = new WeakMap<Inherited, TypesAmong>();

/** The types `inherited` stands for, by a type's derived address or by the draft of the class. Asked only once the file's types are named. */
function typesAmong(ctx: ReadContext, inherited: Inherited): TypesAmong {
  const held = TYPES_AMONG.get(inherited);
  if (held !== undefined) return held;
  const out: TypesAmong = { entity: new Set(), fact: new Set(), chrono: new Set(), edge: new Set() };
  for (const term of inherited.each()) {
    const read = ctx.readTerm(term.text);
    if (read.how === 'derived' && read.kind !== 'file' && read.prop === undefined && read.type !== null) out[read.kind].add(read.type);
    const draft = ctx.drafts.get(term);
    if (draft?.kind !== undefined && draft.name !== undefined) out[draft.kind].add(draft.name);
  }
  TYPES_AMONG.set(inherited, out);
  return out;
}

/** Read one property shape of `draft`: the label's own shape of an edge, an entity's name shape, or a property. */
function readPropertyShape(ctx: ReadContext, shape: Node, draft: LiveType, sides: Sides, hung?: Stmt): void {
  const { ledger, store } = ctx;
  ctx.owned.add(shape);
  const paths = store.of(shape, PATH);
  const path = paths.first();
  const term = path === undefined ? null : objectIri(path);
  if (paths.size !== 1 || path === undefined || term === null) {
    for (const s of paths.each()) ledger.name(s, 'no-field', 'a path that is no single property (a sequence, an inverse, an alternative) names no one property');
    if (hung !== undefined) ledger.name(hung, 'no-field', 'a property shape of no single property');
    return;
  }
  if (draft.kind === 'edge' && term === draft.term) {
    if (hung !== undefined) draft.structural('(declaration)', hung, 'shacl');
    readLabelShape(ctx, shape, draft, sides);
    return;
  }
  if (draft.kind === 'entity' && term.text.is(RDFS_LABEL)) {
    if (hung !== undefined) draft.structural('(declaration)', hung, 'shacl');
    readNamePattern(ctx, shape, draft);
    return;
  }
  const read = ctx.readTerm(term.text);
  if (read.how === 'rejected') { ledger.name(path, read.why, read.message); return; }
  // A path at the derived address of a class the file makes this type inherit from is the type's redeclaration of that class's property: the
  // address is the ancestor's, and the shape narrows it (bundle-277 H2, design Q2).
  const inherited = read.how === 'derived' && read.type !== draft.name && read.type !== null && read.kind === draft.kind
    && typesAmong(ctx, ctx.lines.above(draft.term))[draft.kind].has(read.type);
  if (read.how === 'derived' && (read.prop === undefined || read.kind === 'file' || read.kind !== draft.kind || (read.type !== draft.name && !inherited))) {
    ledger.name(path, 'no-field', read.prop === undefined ? 'it is the address of a type, and a property is stated here' : 'the property\'s own address belongs to another type, and an address under the space\'s vocabulary is its own: it cannot be this type\'s explicit address');
    return;
  }
  if (draft.kind === 'edge' && hung !== undefined) { ledger.name(path, 'no-field', 'a property of the subjects of an edge label: the properties of an edge hang on shapes aimed at its reifiers'); return; }
  const prop = propOf(ctx, draft, term);
  if (hung !== undefined) prop.structural('propertySchemas', hung, 'shacl');
  if (read.how === 'derived' && read.prop !== undefined) { prop.nameBy(read.prop, 'address', 'shacl'); prop.structural('(declaration)', path, 'shacl'); }
  else { prop.claim('iri', term.text, path, 'shacl'); if (read.how === 'foreign' && read.stored?.prop !== undefined) prop.nameBy(read.stored.prop, 'stored', 'shacl'); }
  const at = shape.kind === 'iri' ? ctx.readShape(shape.text) : undefined;
  if (at?.prop !== undefined && at.kind === draft.kind && at.type === draft.name) prop.nameBy(at.prop, 'address', 'shacl');
  nameByLabels(ctx, prop, store.of(shape, NAME), 'shacl', NAME_UNREADABLE);
  readConstraints(ctx, shape, prop, draft.kind);
}

// -- the node shape of a type ---------------------------------------------------------------------------------------------------------------

const RULE_NAME_RE = new RegExp(RULE_NAME_PATTERN);
/** Can a schema hold a rule of this name? */
const validRuleName = (name: string): boolean => RULE_NAME_RE.test(name) && !isObjectPrototypeName(name);
const RULE_PARTS: readonly string[] = [RULE_NAME, RULE_EXPRESSION, RULE_MESSAGE];
const fitsARule = (text: string): boolean => !overCodePoints(text, MAX_RULE_LENGTH);
const fitsAMessage = (text: string): boolean => !overCodePoints(text, MAX_MESSAGE_LENGTH);
/** Does `text` say something, in at most `max` characters? Its length answers that for all but a text that is longer in units: only that one is read (`fits`). */
const holdsText = (ctx: ReadContext, text: Text, max: number, fits: (text: string) => boolean): boolean =>
  text.length > 0 && (text.length <= max || ctx.store.texts.reading(fits)(text));

function readRule(ctx: ReadContext, draft: TypeDraft, stmt: Stmt): void {
  const parts = stmt.object.kind === 'blank' ? ctx.store.of(stmt.object) : undefined;
  const only = (part: string): Text | null => {
    const held = parts?.where(s => s.predicate.is(part));
    const one = held?.size === 1 ? held.first() : undefined;
    return one === undefined ? null : plainText(one.object);
  };
  const known = parts?.some(s => !s.predicate.isOneOf(RULE_PARTS)) === false;
  const [name, rule, message] = [only(RULE_NAME), only(RULE_EXPRESSION), only(RULE_MESSAGE)];
  if (known && name !== null && rule !== null && message !== null && ctx.store.texts.reading(validRuleName)(name)
    && holdsText(ctx, rule, MAX_RULE_LENGTH, fitsARule) && holdsText(ctx, message, MAX_MESSAGE_LENGTH, fitsAMessage)) draft.claim('rules', { rule, message }, stmt, 'shacl', name);
  else ctx.ledger.name(stmt, 'unreadable-value', 'a rule is a node with exactly a name the schema allows, an expression and a message (and no part of a space\'s rule, such as its kinds)');
}

const isLibraryRef = (ref: string): boolean => libraryEntryNameOf(ref) !== undefined;

/** The annotations of a node shape that no standard term carries: naming pattern, retention, suppression, the due policy, rules, an unresolved reference, endpoints. */
function readAnnotation(ctx: ReadContext, draft: LiveType, stmt: Stmt, sides: Sides): void {
  const { ledger, store } = ctx;
  const { predicate: p, object: o } = stmt;
  const days = (field: 'retention.days' | 'retention.contentDays'): void => {
    const n = store.literals.whole(o);
    if (n === null || n < 1 || n > RETENTION_DAYS_MAX) ledger.name(stmt, 'unreadable-value', 'a retention is a whole number of days from 1 to 36500');
    else if (field === 'retention.contentDays' && draft.kind !== 'chrono') ledger.name(stmt, 'no-field', 'a content window is a chrono type\'s: on another type it names nothing');
    else draft.claim(field, n, stmt, 'shacl');
  };
  if (p.is(NAMING_PATTERN)) {
    const text = plainText(o);
    if (text !== null && isUsable(ctx, text)) draft.claim('namingPattern', text, stmt, 'shacl');
    else ledger.name(stmt, 'unreadable-value', PATTERN_UNUSABLE);
  } else if (p.is(RENAMED_FROM)) {
    const earlier = store.literals.earlierNames(o);
    if (earlier !== null) draft.claim('renamedFrom', earlier, stmt, 'shacl');
    else ledger.name(stmt, 'unreadable-value', RENAMED_FROM_UNREADABLE);
  } else if (p.is(RETENTION_DAYS)) days('retention.days');
  else if (p.is(RETENTION_CONTENT_DAYS)) days('retention.contentDays');
  else if (p.is(SUPPRESS_EMBEDDINGS)) {
    const value = store.literals.value(o);
    if (typeof value === 'boolean') draft.claim('suppressEmbeddings', value, stmt, 'shacl');
    else ledger.name(stmt, 'unreadable-value', 'a boolean');
  } else if (p.is(WHEN_DUE_PASSES)) {
    const text = plainText(o);
    if (text?.isOneOf(DATE_PASSED_VALUES) !== true) ledger.name(stmt, 'unreadable-value', 'a policy the schema knows (overdue or nothing)');
    else if (draft.kind !== 'chrono') ledger.name(stmt, 'no-field', 'a due policy is a chrono type\'s: on another type it names nothing');
    else draft.claim('whenDuePasses', text, stmt, 'shacl');
  } else if (p.is(RULE)) readRule(ctx, draft, stmt);
  else if (p.is(UNRESOLVED_REF)) {
    const text = plainText(o);
    if (text !== null && store.texts.reading(isLibraryRef)(text)) draft.claim('$ref', text, stmt, 'shacl');
    else ledger.name(stmt, 'unreadable-value', 'a reference to a schema library entry (library:<name>)');
  } else if (p.is(ENDPOINT_FROM) || p.is(ENDPOINT_TO)) {
    const member = draft.kind === 'edge' && o.kind === 'iri' ? memberOf(ctx, o) : null;
    if (draft.kind !== 'edge') ledger.name(stmt, 'no-field', 'endpoints are an edge type\'s: on another type they name nothing');
    else if (member === null) ledger.name(stmt, 'unreadable-value', NO_ENDPOINT_TEXT);
    else (p.is(ENDPOINT_FROM) ? sides.from : sides.to).annotations.add({ stmt, member });
  } else if (p.is(REQUIRED_EDGE_PROPERTY)) {
    if (draft.kind === 'edge' && o.kind === 'iri') sides.required.add({ stmt, term: o });
    else ledger.name(stmt, 'no-field', 'a property every edge of a type must carry: an edge type\'s');
  }
}

/** `declaring`: the statements that make the draft's term a class or an edge label. */
function readNodeShape(ctx: ReadContext, shape: Node, draft: LiveType, declaring: ReadonlySet<Stmt>, sides: Sides): void {
  const { ledger, store } = ctx;
  for (const stmt of store.of(shape).each()) {
    if (ledger.isUsed(stmt)) continue;
    const { predicate: p, object: o } = stmt;
    if (p.is(RDF_TYPE)) { if (hasObject(stmt, NODE_SHAPE)) draft.structural('(declaration)', stmt, 'shacl'); }
    else if (p.is(TARGET_CLASS) || p.is(TARGET_SUBJECTS_OF)) {
      if (declaring.has(stmt)) draft.structural('(declaration)', stmt, 'shacl', { declared: o.kind === 'iri' && store.isA(o, p.is(TARGET_CLASS) ? 'class' : 'label') });
    } else if (p.is(DESCRIPTION)) {
      const text = plainText(o);
      if (text === null) ledger.name(stmt, 'unreadable-value', 'a description is a plain text');
      else draft.claim('description', text, stmt, 'shacl');
    } else if (p.is(OR)) {
      if (draft.kind === 'edge') readEndpointOr(ctx, stmt, sides.from);
    } else if (p.is(PROPERTY)) {
      if (o.kind === 'iri' || o.kind === 'blank') readPropertyShape(ctx, o, draft, sides, stmt);
      else ledger.name(stmt, 'unreadable-value', 'a property shape is a node');
    } else readAnnotation(ctx, draft, stmt, sides);
  }
}

/** The property shapes that hang on no node shape: an edge's own, which name their label by address or by the class of its reifiers. */
function readStandaloneShapes(ctx: ReadContext, sidesOf: ReadonlyMap<TypeDraft, Sides>): void {
  const hung = new Set<Node>();
  for (const { predicate, object } of ctx.store.all.each()) if (predicate.is(PROPERTY) && (object.kind === 'iri' || object.kind === 'blank')) hung.add(object);
  for (const subject of ctx.store.withPredicate([PATH]).each()) {
    if (hung.has(subject) || ctx.owned.has(subject)) continue;
    const at = subject.kind === 'iri' ? ctx.readShape(subject.text) : undefined;
    let draft = at?.prop === undefined ? undefined : ctx.byName[at.kind].get(at.type);
    if (draft === undefined) {
      const target = ctx.store.of(subject, TARGET_CLASS).find(s => s.object.kind === 'iri');
      const term = target === undefined ? null : objectIri(target);
      const read = term === null ? undefined : ctx.readTerm(term.text);
      if (read?.how === 'derived' && read.kind === 'edge' && read.type !== null && read.prop === undefined) draft = ctx.byName.edge.get(read.type);
    }
    if (isLive(draft) && draft.kind === 'edge') readPropertyShape(ctx, subject, draft, sidesOf.get(draft) ?? newSides(ctx));
  }
}

/** Read the shapes: each type's node shape and the property shapes hung on it, then the standalone property shapes of edges. Types must be named and kinded first. */
export function readShapes(ctx: ReadContext): void {
  const shaped = ctx.store.texts.list<{ readonly draft: LiveType; readonly sides: Sides }>();
  const sidesOf = new Map<TypeDraft, Sides>();
  for (const draft of ctx.types.each()) {
    if (!isLive(draft) || draft.shapes.size === 0) continue;
    const sides = newSides(ctx);
    shaped.add({ draft, sides });
    sidesOf.set(draft, sides);
    const declaring = new Set<Stmt>();
    for (const stmts of [draft.classStmts, draft.labelStmts]) for (const stmt of stmts.each()) declaring.add(stmt);
    for (const shape of draft.shapes.each()) readNodeShape(ctx, shape, draft, declaring, sides);
  }
  readStandaloneShapes(ctx, sidesOf);
  for (const { draft, sides } of shaped.each()) {
    finishSide(ctx, draft, 'endpoints.from', sides.from);
    finishSide(ctx, draft, 'endpoints.to', sides.to);
    for (const { stmt, term } of sides.required.each()) {
      const prop = draft.prop(term);
      if (prop === undefined) ctx.ledger.name(stmt, 'no-owner', 'the property the file says every edge must carry has no shape of its own in the file');
      else prop.claim('required', true, stmt, 'shacl');
    }
  }
}
