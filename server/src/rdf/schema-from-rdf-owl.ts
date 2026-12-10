/**
 * The OWL and RDFS half of the schema reader: classes, object properties, datatype properties and the ontology header of a file, read to the
 * claims they make on a space's type schemas (bundle-270, slice S8, Q-754). The inverse of the axioms `schema-owl-shacl.ts` writes.
 *
 * ## What it prevents
 *
 * - **A statement read looser than it was written.** A datatype range is read as a `type` only for the datatypes a field holds exactly (a
 *   string, a boolean, a decimal, a double, a float); `xsd:integer` and the date datatypes are named `looser-field` (a number may be 1.5, a date
 *   field also takes the other date forms), `rdfs:Literal` and a union are named `no-field`. An enumeration is read whole or not at all.
 *   An object property's domain and range are named, never read as endpoints: an endpoint is checked only when the other end is an entity.
 * - **A property with no type.** A datatype property belongs to the type its own address names (a vocabulary address) or whose class its
 *   `rdfs:domain` names and the file declares; one with neither is named `no-owner`, never attached to a guess.
 * - **An edge label's reifier class read as a record type.** `<vocab>edge/<label>` is a class of the reifiers of the label (and, for a label
 *   the vocabulary names, the label's own address, punned), so it belongs to the label and is never a type of its own.
 * - **A class that is also an edge label.** Both statements are kept on the draft; the draft is refused with both.
 * - **The space's words about itself.** The ontology header's version is the export's description of itself; the purpose, the validation mode,
 *   the strict linkage and the space's rules are a space's, and this reader returns type schemas only (amendment A7): each is named
 *   `space-level`.
 *
 * Pure.
 */
import { MERGE_FNS, type KnowledgeType } from '@ythril-network/schema';
import { byCodePoint, storedSideOfInversePair } from '@ythril-network/schema/internal';
import type { Term } from './literals.js';
import {
  INVERSE_NAME_TEXT, OWL, RDF, RDFS, XSD, YTHRIL, isIntegerDatatype, keyOf, literalValue, numberValue, plainText, renamedFromOf, RENAMED_FROM_UNREADABLE,
  type Ledger, type NotTakenWhy, type Stmt,
} from './schema-from-rdf-store.js';
import {
  draftOf, FIXED_LABEL_TEXT, isFixedLabelTerm, nameKey, readCarries, readTerm, refuseWith, type PropDraft, type ReadContext, type TypeDraft,
} from './schema-from-rdf-drafts.js';
import { LABEL_HIERARCHY_TERMS, TYPE_RELATION_TERMS } from './schema-owl-shacl.js';

/**
 * The most classes one `owl:AllDisjointClasses` node is read with: a node of more is named `too-large`, never read in part (Q-776, A8). It is one
 * more than the targets a type relation lists (`TYPE_RELATION_TARGETS_MAX`, 32: a pin holds the two together), since the class first in code-point
 * order holds every other member as a `disjointWith` target, and a node past that would build a type the schema refuses.
 */
export const ALL_DISJOINT_MEMBERS_MAX = 33;
/** The most pairwise claims the `owl:AllDisjointClasses` nodes of one file make together: a node past it is named `too-large` (Q-776, A8). */
export const ALL_DISJOINT_PAIRS_MAX = 5_000;
/** The fewest classes a disjointness is between, and the size of a pair: one class alone is disjoint with nothing. */
const DISJOINT_PAIR_SIZE = 2;

const CLASS_TYPES: readonly string[] = [OWL('Class'), RDFS('Class')];
const NUMBER_DATATYPES: readonly string[] = [XSD('decimal'), XSD('double'), XSD('float')];
const DATE_DATATYPES: readonly string[] = [XSD('date'), XSD('dateTime'), XSD('dateTimeStamp')];

const objectIri = (stmt: Stmt): string | null => (stmt.quad.object.kind === 'iri' ? stmt.quad.object.value : null);

/** The labels of a term as name candidates of `draft`; a label that is no plain text is named. */
function addLabels(ctx: ReadContext, draft: { nameBy: TypeDraft['nameBy'] }, iri: string): void {
  for (const stmt of ctx.store.ofIri(iri, RDFS('label'))) {
    const text = plainText(stmt.quad.object);
    if (text === null) ctx.ledger.name(stmt, 'unreadable-value', 'a name is a plain text: a label with a language tag or a datatype is not read');
    else draft.nameBy(text, 'label', 'declared', stmt);
  }
}

/** Name every statement about `iri` that is not yet named: the term is none a schema holds. */
function rejectTerm(ctx: ReadContext, iri: string, why: NotTakenWhy, message: string): void {
  for (const stmt of ctx.store.ofIri(iri)) if (!ctx.ledger.isUsed(stmt)) ctx.ledger.name(stmt, why, message);
}

/**
 * Find the types the axioms declare: each class and each object property of the file becomes a draft by the address of its term, with the kind
 * and the names the term's address and labels give. A class that is an edge label's reifier is set aside for its label; a term that is none
 * a schema holds is named.
 */
export function discoverDeclared(ctx: ReadContext): void {
  const { store } = ctx;
  for (const subject of store.withType([OWL('Ontology')])) ctx.owned.add(keyOf(subject));
  const both = store.withType([OWL('DatatypeProperty')]).filter(s => s.kind === 'iri' && store.isA(s.value, [OWL('ObjectProperty')]));
  for (const subject of both) {
    if (subject.kind !== 'iri') continue;
    const [a] = store.ofIri(subject.value, RDF('type')).filter(s => objectIri(s) === OWL('DatatypeProperty'));
    const [b] = store.ofIri(subject.value, RDF('type')).filter(s => objectIri(s) === OWL('ObjectProperty'));
    ctx.owned.add(keyOf(subject));
    ctx.skip.add(subject.value);
    if (a !== undefined && b !== undefined) refuseWith(ctx, 'contradiction', 'a property is declared both a datatype property and an object property', [a, b]);
  }
  for (const subject of store.withType(CLASS_TYPES)) {
    if (subject.kind !== 'iri' || ctx.skip.has(subject.value)) continue;
    const iri = subject.value;
    ctx.owned.add(keyOf(subject));
    const read = readTerm(ctx, iri);
    if (read.how === 'rejected') { rejectTerm(ctx, iri, read.why, read.message); continue; }
    if (read.how === 'derived' && read.prop !== undefined) { rejectTerm(ctx, iri, 'unreadable-value', 'it is the address of a property, and a class is declared here'); continue; }
    if (read.how === 'derived' && read.kind === 'file') { rejectTerm(ctx, iri, 'no-field', 'a file has no type: its properties are the only terms the export writes for one'); continue; }
    if (read.how === 'derived' && read.kind === 'edge') { ctx.reifiers.push(iri); continue; }
    const draft = draftOf(ctx, iri);
    const classStmts = store.ofIri(iri, RDF('type')).filter(s => CLASS_TYPES.includes(objectIri(s) ?? ''));
    draft.classStmts.push(...classStmts);
    if (read.how === 'derived' && read.type !== null && classStmts[0] !== undefined) {
      draft.kinds.push({ kind: read.kind as KnowledgeType, stmt: classStmts[0], source: 'declared' });
      draft.nameBy(read.type, 'address', 'declared');
    }
    if (read.how === 'foreign' && classStmts[0] !== undefined) {
      draft.claim('iri', iri, classStmts[0], 'declared');
      if (read.stored !== undefined) { draft.kinds.push({ kind: read.stored.kind, stmt: classStmts[0], source: 'declared' }); draft.nameBy(read.stored.type, 'stored', 'declared'); }
    }
    addLabels(ctx, draft, iri);
  }
  for (const subject of store.withType([OWL('ObjectProperty')])) {
    if (subject.kind !== 'iri' || ctx.skip.has(subject.value)) continue;
    const iri = subject.value;
    ctx.owned.add(keyOf(subject));
    const read = readTerm(ctx, iri);
    if (read.how === 'rejected') { rejectTerm(ctx, iri, read.why, read.message); continue; }
    if (read.how === 'derived' && read.prop !== undefined) { rejectTerm(ctx, iri, 'unreadable-value', 'it is the address of a property, and an edge label is declared here'); continue; }
    if (isFixedLabelTerm(read, iri)) { rejectTerm(ctx, iri, 'no-field', FIXED_LABEL_TEXT); continue; }
    const draft = draftOf(ctx, iri);
    const typeStmt = store.ofIri(iri, RDF('type')).find(s => objectIri(s) === OWL('ObjectProperty'));
    if (typeStmt === undefined) continue;
    draft.labelStmts.push(typeStmt);
    if (read.how === 'derived' && read.type !== null) {
      draft.kinds.push({ kind: read.kind as KnowledgeType, stmt: typeStmt, source: 'declared' });
      draft.nameBy(read.type, 'address', 'declared');
    }
    draft.kinds.push({ kind: 'edge', stmt: typeStmt, source: 'declared' });
    if (read.how === 'foreign') {
      draft.claim('iri', iri, typeStmt, 'declared');
      if (read.stored !== undefined) { draft.kinds.push({ kind: read.stored.kind, stmt: typeStmt, source: 'declared' }); draft.nameBy(read.stored.type, 'stored', 'declared'); }
    }
    addLabels(ctx, draft, iri);
  }
}

// -- ranges ------------------------------------------------------------------------------------------------------------------------------

interface RangeRead { claims: Array<{ field: string; value: unknown }>; unread: Array<{ why: 'no-field' | 'looser-field' | 'unreadable-value'; message: string }> }

function datatypeClaim(iri: string): RangeRead {
  if (iri === XSD('string')) return { claims: [{ field: 'type', value: 'string' }], unread: [] };
  if (iri === XSD('boolean')) return { claims: [{ field: 'type', value: 'boolean' }], unread: [] };
  if (NUMBER_DATATYPES.includes(iri)) return { claims: [{ field: 'type', value: 'number' }], unread: [] };
  if (iri === RDFS('Literal')) return { claims: [], unread: [{ why: 'no-field', message: 'any literal: a property with no type takes one, and the date type this is written for is stated by the property\'s shape' }] };
  if (isIntegerDatatype(iri)) return { claims: [], unread: [{ why: 'looser-field', message: 'whole numbers only: the type number also takes 1.5, so it would accept what this refuses' }] };
  if (DATE_DATATYPES.includes(iri)) return { claims: [], unread: [{ why: 'looser-field', message: 'one date form: the type date takes all of them, so it would accept what this refuses' }] };
  return { claims: [], unread: [{ why: 'no-field', message: 'a datatype no field holds' }] };
}

function restrictionsRead(ctx: ReadContext, node: Term): RangeRead {
  const out: RangeRead = { claims: [], unread: [] };
  const members = ctx.store.list(node);
  if (members === null) return { claims: [], unread: [{ why: 'unreadable-value', message: 'the restrictions are no list' }] };
  for (const member of members) {
    const facets = member.kind === 'blank' ? ctx.store.of(member) : [];
    const facet = facets.length === 1 ? facets[0]! : undefined;
    const predicate = facet?.quad.predicate.value;
    const bound = facet === undefined ? null : numberValue(facet.quad.object);
    if (predicate === XSD('minInclusive') && bound !== null) out.claims.push({ field: 'minimum', value: bound });
    else if (predicate === XSD('maxInclusive') && bound !== null) out.claims.push({ field: 'maximum', value: bound });
    else if (predicate === XSD('minExclusive') || predicate === XSD('maxExclusive')) out.unread.push({ why: 'looser-field', message: 'a bound the value must pass: a minimum or maximum accepts the bound itself' });
    else out.unread.push({ why: 'no-field', message: 'a facet no field holds' });
  }
  return out;
}

/** The deepest a range may nest its parts: a range that holds itself is no range. */
const RANGE_DEPTH_MAX = 16;

function rangeOf(ctx: ReadContext, range: Term, depth = 0): RangeRead {
  if (range.kind === 'iri') return datatypeClaim(range.value);
  if (range.kind !== 'blank' || depth > RANGE_DEPTH_MAX) return { claims: [], unread: [{ why: 'no-field', message: 'a range no field holds' }] };
  const out: RangeRead = { claims: [], unread: [] };
  const merge = (part: RangeRead): void => { out.claims.push(...part.claims); out.unread.push(...part.unread); };
  for (const stmt of ctx.store.of(range)) {
    const predicate = stmt.quad.predicate.value;
    if (predicate === RDF('type')) continue;
    if (predicate === OWL('oneOf')) {
      const members = ctx.store.list(stmt.quad.object);
      const values = members === null ? null : members.map(literalValue);
      if (values === null || values.some(v => v === null)) merge({ claims: [], unread: [{ why: 'unreadable-value', message: 'an enumeration with a member that is no plain value (or no list) is not read: a shorter list would refuse what the file allows' }] });
      else merge({ claims: [{ field: 'enum', value: values }], unread: [] });
    } else if (predicate === OWL('onDatatype')) {
      const base = stmt.quad.object.kind === 'iri' ? stmt.quad.object.value : '';
      merge(NUMBER_DATATYPES.includes(base) ? { claims: [{ field: 'type', value: 'number' }], unread: [] } : datatypeClaim(base));
    } else if (predicate === OWL('withRestrictions')) {
      merge(restrictionsRead(ctx, stmt.quad.object));
    } else if (predicate === OWL('intersectionOf')) {
      const parts = ctx.store.list(stmt.quad.object);
      if (parts === null) merge({ claims: [], unread: [{ why: 'unreadable-value', message: 'the parts of the range are no list' }] });
      else for (const part of parts) merge(rangeOf(ctx, part, depth + 1));
    } else {
      merge({ claims: [], unread: [{ why: 'no-field', message: 'a range no field holds (a union, a complement)' }] });
    }
  }
  return out;
}

function readRange(ctx: ReadContext, stmt: Stmt, props: readonly PropDraft[]): void {
  const read = rangeOf(ctx, stmt.quad.object);
  for (const prop of props) for (const claim of read.claims) prop.claim(claim.field, claim.value, stmt, 'declared');
  if (read.claims.length === 0 && read.unread.length === 0) ctx.ledger.name(stmt, 'no-field', 'a range no field holds');
  for (const part of read.unread) ctx.ledger.name(stmt, part.why, part.message);
}

// -- reading -----------------------------------------------------------------------------------------------------------------------------

/**
 * `owl:inverseOf` of an edge label: the name the other property's address gives under the space's own vocabulary is the label's `inverseOf`.
 * An address that is no edge of the space's vocabulary (a foreign property, a record type, a property of a type) names no inverse name a
 * schema holds, so it is named, never guessed at.
 */
function readInverse(ctx: ReadContext, draft: TypeDraft, stmt: Stmt): void {
  const other = objectIri(stmt);
  const read = other === null ? undefined : readTerm(ctx, other);
  if (read?.how === 'derived' && read.kind === 'edge' && read.type !== null && read.prop === undefined) draft.claim('inverseOf', read.type, stmt, 'declared');
  else ctx.ledger.name(stmt, 'no-field', 'the other end of an inverse is read only as an edge label under the space\'s own vocabulary: any other term names no inverse name a schema holds');
}

/** A live edge label the file declares at `iri`, named and kinded, or undefined. */
function labelDraftAt(ctx: ReadContext, iri: string | null): TypeDraft | undefined {
  const draft = iri === null ? undefined : ctx.drafts.get(iri);
  return draft !== undefined && !draft.broken && draft.kind === 'edge' && draft.name !== undefined ? draft : undefined;
}

const INVERSE_TOO_LARGE_TEXT = 'the file\'s inverse pairs name more labels than the import probes for stored edges: the pair is left undecided, each property a label of its own';

/**
 * The `owl:inverseOf` pairs between two edge labels the file itself declares (Q-776): one is kept as the stored label holding the other as its
 * inverse name, the other is no label of its own and each of its statements is named `inverse-name`. The space's stored declaration wins (expand,
 * update); else `storedSideOfInversePair` decides by the file's own statement and the labels with data. With no data probed (`too-large`) a pair
 * whose direction the data decides is left undecided: its statements are named `too-large`. Runs after the types are named, before their axioms
 * are read; the labels whose data is asked are collected in `probeLabels`.
 */
export function settleInversePairs(ctx: ReadContext): void {
  const decided = new Set<TypeDraft>();
  for (const pair of inversePairsOf(ctx)) {
    if (decided.has(pair.a) || decided.has(pair.b)) continue;
    const stored = settleStoredSide(ctx, pair);
    if (stored === undefined) continue;
    decided.add(pair.a);
    decided.add(pair.b);
    recordInversePair(ctx, pair, stored);
  }
}

/** One pair of edge labels the file states an `owl:inverseOf` between: `a` is the code-point-earlier address, `stmts` its statements. */
interface InversePair { a: TypeDraft; b: TypeDraft; stmts: Stmt[] }

/** The file's `owl:inverseOf` statements between two labels it declares, grouped by the pair (either direction is one pair). */
function inversePairsOf(ctx: ReadContext): InversePair[] {
  const pairs = new Map<string, InversePair>();
  for (const stmt of ctx.store.all) {
    if (stmt.quad.predicate.value !== OWL('inverseOf') || stmt.quad.subject.kind !== 'iri') continue;
    const s = labelDraftAt(ctx, stmt.quad.subject.value);
    const o = labelDraftAt(ctx, objectIri(stmt));
    if (s === undefined || o === undefined || s === o) continue;
    const [a, b] = byCodePoint(s.termIri, o.termIri) <= 0 ? [s, o] : [o, s];
    const key = JSON.stringify([a.termIri, b.termIri]);
    const pair = pairs.get(key);
    if (pair === undefined) pairs.set(key, { a, b, stmts: [stmt] }); else pair.stmts.push(stmt);
  }
  return [...pairs.values()];
}

/**
 * Which of the pair is the stored label: the space's stored declaration, else a name already stored as a label (it cannot become an inverse
 * name, Q-765), else the file's statement and the labels with data. `undefined` when the data would decide and none was probed (`too-large`):
 * the pair's statements are then named and each property stays a label of its own. It settles, so it has two effects beside its answer: it names
 * the pair's statements `too-large` in that case, and it adds both labels to `probeLabels` when the data decides.
 */
function settleStoredSide(ctx: ReadContext, { a, b, stmts }: InversePair): TypeDraft | undefined {
  const storedInverse = (x: TypeDraft, y: TypeDraft): boolean => {
    const def = Object.hasOwn(ctx.storedEdges, x.name!) ? ctx.storedEdges[x.name!] : undefined;
    return typeof def === 'object' && def !== null && (def as { inverseOf?: unknown }).inverseOf === y.name;
  };
  const storedLabel = (x: TypeDraft): boolean => Object.hasOwn(ctx.storedEdges, x.name!);
  if (storedInverse(a, b)) return a;
  if (storedInverse(b, a)) return b;
  if (storedLabel(a) !== storedLabel(b)) return storedLabel(a) ? a : b;
  if (ctx.labelsWithData === 'too-large') {
    for (const stmt of stmts) { ctx.handled.add(stmt.i); ctx.ledger.name(stmt, 'too-large', INVERSE_TOO_LARGE_TEXT); }
    return undefined;
  }
  ctx.probeLabels.add(a.name!);
  ctx.probeLabels.add(b.name!);
  const first = stmts[0]!;
  const subject = first.quad.subject.kind === 'iri' && first.quad.subject.value === a.termIri ? a : b;
  const object = subject === a ? b : a;
  const bothWays = stmts.some(s => s.quad.subject.kind === 'iri' && s.quad.subject.value === object.termIri);
  const side = (d: TypeDraft) => ({ iri: d.termIri, label: d.name! });
  return storedSideOfInversePair({ subject: side(subject), object: side(object), bothWays }, ctx.labelsWithData).iri === subject.termIri ? subject : object;
}

/** Record the decision: the stored label holds the other as its inverse name, and the other is dropped, each of its statements named. */
function recordInversePair(ctx: ReadContext, { a, b, stmts }: InversePair, stored: TypeDraft): void {
  const dropped = stored === a ? b : a;
  // The stored label's own statement of the pair, else the one triple the file states (its subject is the dropped side: A13).
  const claimed = stmts.find(s => s.quad.subject.kind === 'iri' && s.quad.subject.value === stored.termIri) ?? stmts[0]!;
  stored.claim('inverseOf', dropped.name!, claimed, 'declared');
  for (const stmt of stmts) ctx.handled.add(stmt.i);
  dropInverseSide(ctx, dropped, stored.name!, claimed);
}

/** The dropped side of a pair: no label of its own, its name and every other statement named `inverse-name`. */
function dropInverseSide(ctx: ReadContext, dropped: TypeDraft, stored: string, claimed: Stmt): void {
  const { ledger } = ctx;
  dropped.broken = true;
  const message = INVERSE_NAME_TEXT(stored);
  ledger.retire({ kind: 'edge', type: dropped.name! }, '(name)', 'inverse-name', message);
  for (const stmt of ctx.store.ofIri(dropped.termIri)) {
    if (stmt === claimed || ledger.isUsed(stmt)) continue;
    ctx.handled.add(stmt.i);
    ledger.name(stmt, 'inverse-name', message);
  }
}

/** The class draft a member of an `owl:AllDisjointClasses` list names: a class the file declares, of a record kind, or undefined. */
function classDraftAt(ctx: ReadContext, member: Term): TypeDraft | undefined {
  if (member.kind !== 'iri' || !ctx.store.isA(member.value, CLASS_TYPES)) return undefined;
  const draft = ctx.drafts.get(member.value);
  return draft !== undefined && !draft.broken && draft.kind !== undefined && draft.kind !== 'edge' && draft.name !== undefined ? draft : undefined;
}

/** The `disjointWith` targets `draft` holds already, by field: its claims scanned once. */
const disjointTargetsOf = (draft: TypeDraft): Set<string> => new Set(draft.claims.filter(c => c.field.startsWith('disjointWith.')).map(c => c.field));

/** How many `disjointWith` targets `draft`, holding `held`, would have when it also took each of `later` (of its kind) as one: the targets it holds already, each once. */
function targetsAfter(held: ReadonlySet<string>, draft: TypeDraft, later: readonly TypeDraft[]): number {
  const targets = new Set(held);
  for (const y of later) if (y.kind === draft.kind) targets.add(`disjointWith.${y.name!}`);
  return targets.size;
}

/**
 * `owl:AllDisjointClasses` with `owl:members` (Q-776, F12, A8): the pairwise `owl:disjointWith` claims the axiom means (OWL 2 Mapping to RDF),
 * each on the member first in code-point order of its address, as `disjointWith.<other>`. A member that is no class the file declares (a foreign
 * class, a literal), a member listed twice and a list of fewer than two classes are named; a node of more than {@link ALL_DISJOINT_MEMBERS_MAX}
 * classes read (a foreign member or a repeat is not one), one whose pairs would pass {@link ALL_DISJOINT_PAIRS_MAX} for the file, or one that would give
 * a class more targets than a type relation lists together with the file's other `disjointWith` claims, is named `too-large` whole.
 */
function readAllDisjointClasses(ctx: ReadContext): void {
  const { ledger } = ctx;
  let pairsLeft = ALL_DISJOINT_PAIRS_MAX;
  for (const node of ctx.store.withType([OWL('AllDisjointClasses')])) {
    ctx.owned.add(keyOf(node));
    const own = ctx.store.of(node).filter(s => !ledger.isUsed(s));
    const typeStmts = own.filter(s => s.quad.predicate.value === RDF('type') && objectIri(s) === OWL('AllDisjointClasses'));
    const memberStmts = own.filter(s => s.quad.predicate.value === OWL('members'));
    const nameAll = (why: NotTakenWhy, message: string): void => {
      for (const s of [...typeStmts, ...memberStmts]) if (!ledger.isUsed(s)) ledger.name(s, why, message);
    };
    const members = memberStmts.length === 1 ? ctx.store.list(memberStmts[0]!.quad.object) : null;
    if (members === null) { nameAll('unreadable-value', 'an AllDisjointClasses node names its classes in one list of owl:members'); continue; }
    const membersStmt = memberStmts[0]!;
    // The cap counts the classes READ, not the entries of the list (R2-2): a foreign member or a repeat builds no target, so it makes a node no larger.
    // The members are named after the count, so a node past the cap is named whole (`too-large`) and no member of it is named another way first.
    const read: TypeDraft[] = [];
    const problems = new Map<NotTakenWhy, string>();
    for (const member of members) {
      const draft = classDraftAt(ctx, member);
      if (draft === undefined) problems.set('no-owner', 'a member that is no class the file declares (a foreign class, a literal) names no type: the other members are read');
      else if (read.includes(draft)) problems.set('second-value', 'a class listed twice: a type is never disjoint with itself');
      else read.push(draft);
      if (read.length > ALL_DISJOINT_MEMBERS_MAX) break;
    }
    if (read.length > ALL_DISJOINT_MEMBERS_MAX) { nameAll('too-large', `an AllDisjointClasses node is read with at most ${ALL_DISJOINT_MEMBERS_MAX} classes: this one is not read`); continue; }
    for (const [why, message] of problems) ledger.name(membersStmt, why, message);
    if (read.length < DISJOINT_PAIR_SIZE) { nameAll('no-field', 'an AllDisjointClasses node of fewer than two classes the file declares states no disjointness'); continue; }
    const pairs = (read.length * (read.length - 1)) / DISJOINT_PAIR_SIZE;
    if (pairs > pairsLeft) { nameAll('too-large', `the AllDisjointClasses nodes of one file make at most ${ALL_DISJOINT_PAIRS_MAX} pairs: this node is not read`); continue; }
    read.sort((x, y) => byCodePoint(x.termIri, y.termIri));
    // The targets a class holds are counted over every node and every owl:disjointWith statement of the file together (V8): a node at the member
    // cap beside one statement on its first class would build a type the schema refuses, and the whole write would be refused by the type's name.
    const held = new Map(read.map(x => [x, disjointTargetsOf(x)] as const));
    if (read.some((x, i) => targetsAfter(held.get(x)!, x, read.slice(i + 1)) > ALL_DISJOINT_MEMBERS_MAX - 1)) {
      nameAll('too-large', `an AllDisjointClasses node is not read when it gives a class more than ${ALL_DISJOINT_MEMBERS_MAX - 1} disjointWith targets together with the file's other statements: this one is not read`);
      continue;
    }
    pairsLeft -= pairs;
    for (let i = 0; i < read.length; i++) {
      for (let j = i + 1; j < read.length; j++) {
        const [x, y] = [read[i]!, read[j]!];
        if (x.kind === y.kind) x.claim(`disjointWith.${y.name!}`, y.name!, membersStmt, 'declared');
        else ledger.name(membersStmt, 'no-field', `classes of two kinds (${x.kind} and ${y.kind}) are disjoint by their kinds: no field holds it`);
      }
    }
    for (const s of typeStmts) read[0]!.structural('(all-disjoint-classes)', s, 'declared');
  }
}

/** The predicates the D-75 term set maps (b1), and the name and description a term holds: a statement of one is never "a term outside the set". */
const B1_PREDICATES: ReadonlySet<string> = new Set([
  RDFS('label'), RDFS('comment'), RDFS('subClassOf'), OWL('equivalentClass'), OWL('disjointWith'), OWL('inverseOf'), OWL('sameAs'), OWL('differentFrom'),
]);

/**
 * Name every OWL or RDFS statement of the file no reader answered for (Q-776: a term outside the D-75 term set is named not taken, never left
 * outside): its predicate is an OWL or RDFS term, or it types its subject with one. Asked after the types are built, so a claim the build took
 * is never named too.
 */
export function nameTermsOutsideTheMapping(ledger: Ledger): void {
  const isTerm = (iri: string): boolean => iri.startsWith(OWL('')) || iri.startsWith(RDFS(''));
  for (const stmt of ledger.store.all) {
    if (ledger.isUsed(stmt)) continue;
    const { predicate, object } = stmt.quad;
    // A predicate of b1 (or a name or a description) about no term the reader takes is a statement about something else, an individual's:
    // it is no term outside the set, so it is not named with that text.
    if (B1_PREDICATES.has(predicate.value)) continue;
    if (!isTerm(predicate.value) && !(predicate.value === RDF('type') && object.kind === 'iri' && isTerm(object.value))) continue;
    ledger.name(stmt, 'no-field', 'an OWL or RDFS term outside the terms a schema holds: no field holds it');
  }
}

/** Each type relation by the term the export writes it as (`TYPE_RELATION_TERMS`, Q-770). */
const RELATION_BY_PREDICATE: ReadonlyMap<string, string> = new Map(Object.entries(TYPE_RELATION_TERMS).map(([field, term]) => [term.value, field]));

/**
 * `rdfs:subClassOf`, `owl:equivalentClass` or `owl:disjointWith` of a class: the class the object's address gives under the space's own
 * vocabulary, of the same kind, is a target of the type's `field`, one claim per target (`<field>.<type>`, gathered into the list when the
 * definition is built). Any other object (a foreign class, an edge label, a restriction) names no type a schema holds, so it is named.
 */
function readRelation(ctx: ReadContext, draft: TypeDraft, stmt: Stmt, field: string): void {
  const other = objectIri(stmt);
  const read = other === null ? undefined : readTerm(ctx, other);
  // A target the export gave an address of its own (the type's `iri`) is no derived name, but it is a class this same file declares, of the
  // same kind, under the name the file gives it: the relation is to that type.
  const declared = read?.how === 'foreign' && other !== null ? ctx.drafts.get(other) : undefined;
  if (read?.how === 'derived' && read.kind === draft.kind && read.type !== null && read.prop === undefined) {
    draft.claim(`${field}.${read.type}`, read.type, stmt, 'declared');
  } else if (declared !== undefined && !declared.broken && declared.kind === draft.kind && declared.name !== undefined) {
    draft.claim(`${field}.${declared.name}`, declared.name, stmt, 'declared');
  } else {
    ctx.ledger.name(stmt, 'no-field', 'a type relation is read only to a class of the same kind under the space\'s own vocabulary: any other term names no type a schema holds');
  }
}

/** Each label hierarchy field by the term the export writes it as (`LABEL_HIERARCHY_TERMS`, Q-778). */
const LABEL_RELATION_BY_PREDICATE: ReadonlyMap<string, string> = new Map(Object.entries(LABEL_HIERARCHY_TERMS).map(([field, term]) => [term.value, field]));

/**
 * `rdfs:subPropertyOf` or `owl:equivalentProperty` of an edge label (Q-778, design h, A8): a target that is an edge label the file declares, or
 * one the space already holds, under the space's own vocabulary (or the file's own address for a label it declares) is a target of the label's
 * `field`, one claim per target (`<field>.<label>`). Any other target (no edge label of the file or the space, a datatype property, a foreign
 * term) names no label a schema holds, so this reader names it itself.
 */
function readLabelRelation(ctx: ReadContext, draft: TypeDraft, stmt: Stmt, field: string): void {
  const other = objectIri(stmt);
  const read = other === null ? undefined : readTerm(ctx, other);
  const fileLabel = labelDraftAt(ctx, other);
  const derived = read?.how === 'derived' && read.kind === 'edge' && read.type !== null && read.prop === undefined ? read.type : undefined;
  const target = fileLabel?.name ?? (derived !== undefined && (ctx.byName.has(nameKey('edge', derived)) || Object.hasOwn(ctx.storedEdges, derived)) ? derived : undefined);
  if (target !== undefined) draft.claim(`${field}.${target}`, target, stmt, 'declared');
  else ctx.ledger.name(stmt, 'no-field', 'a label hierarchy is read only between edge labels the file or the space declares: any other term names no label a schema holds');
}

/** The statements about a class or an edge label that read as claims: its comment, its one-only mark, its readings; the rest named. */
function readTypeAxioms(ctx: ReadContext, draft: TypeDraft): void {
  const { ledger } = ctx;
  const label = draft.kind === 'edge';
  for (const stmt of ctx.store.ofIri(draft.termIri)) {
    if (ledger.isUsed(stmt) || ctx.handled.has(stmt.i)) continue;
    const predicate = stmt.quad.predicate.value;
    const object = objectIri(stmt);
    if (predicate === RDF('type')) {
      if (CLASS_TYPES.includes(object ?? '') && !label) draft.structural('(declaration)', stmt, 'declared');
      else if (object === OWL('ObjectProperty') && label) draft.structural('(declaration)', stmt, 'declared');
      else if (object === OWL('FunctionalProperty') && label) draft.claim('functional', true, stmt, 'declared');
      else if (object === OWL('InverseFunctionalProperty') && label) draft.claim('inverseFunctional', true, stmt, 'declared');
      else if (object === OWL('SymmetricProperty') && label) draft.claim('symmetric', true, stmt, 'declared');
      else if (object === OWL('TransitiveProperty') && label) draft.claim('transitive', true, stmt, 'declared');
    } else if (predicate === OWL('inverseOf') && label) {
      readInverse(ctx, draft, stmt);
    } else if (label && LABEL_RELATION_BY_PREDICATE.has(predicate)) {
      readLabelRelation(ctx, draft, stmt, LABEL_RELATION_BY_PREDICATE.get(predicate)!);
    } else if (!label && RELATION_BY_PREDICATE.has(predicate)) {
      readRelation(ctx, draft, stmt, RELATION_BY_PREDICATE.get(predicate)!);
    } else if (predicate === RDFS('isDefinedBy')) {
      ledger.name(stmt, 'export-description', 'which ontology a term belongs to is the export\'s own statement about itself: no field holds it');
    } else if (predicate === RDFS('comment')) {
      const text = plainText(stmt.quad.object);
      if (text === null) ledger.name(stmt, 'unreadable-value', 'a description is a plain text: a comment with a language tag or a datatype is not read');
      else draft.claim('description', text, stmt, 'declared');
    } else if (label && (predicate === RDFS('domain') || predicate === RDFS('range'))) {
      ledger.name(stmt, 'looser-field', 'the classes at the ends of an edge label: endpoints are checked only when the other end is an entity, so they would accept a fact where this refuses one');
    }
  }
}

/** A class that is an edge label's reifier: taken with its label when the file has the label, named when it has not. */
function readReifier(ctx: ReadContext, iri: string): void {
  const { ledger, store } = ctx;
  const read = readTerm(ctx, iri);
  const draft = read.how === 'derived' && read.type !== null ? ctx.byName.get(nameKey('edge', read.type)) : undefined;
  for (const stmt of store.ofIri(iri)) {
    if (ledger.isUsed(stmt)) continue;
    const predicate = stmt.quad.predicate.value;
    const object = objectIri(stmt);
    if (draft === undefined || draft.broken) {
      if (predicate === RDF('type') || predicate === RDFS('isDefinedBy') || predicate === RDFS('label')) ledger.name(stmt, 'no-owner', 'the class of the reifiers of an edge label the file does not declare: the label is the type, and it is not built from this');
    } else if (predicate === RDF('type') && CLASS_TYPES.includes(object ?? '')) draft.structural('(reifier)', stmt, 'declared');
    else if (predicate === RDFS('isDefinedBy')) ledger.name(stmt, 'export-description', 'which ontology a term belongs to is the export\'s own statement about itself: no field holds it');
    else if (predicate === RDFS('label') && plainText(stmt.quad.object) === draft.name) draft.structural('(reifier)', stmt, 'declared');
  }
}

/** The declared owners of a datatype property: the type its own address names, then the classes its domains name that the file declares. */
function ownersOf(ctx: ReadContext, iri: string, derived: { kind: KnowledgeType | 'file'; type: string | null; prop?: string } | undefined): Array<{ draft: TypeDraft; domain?: Stmt }> {
  const owners: Array<{ draft: TypeDraft; domain?: Stmt }> = [];
  const own = derived?.prop !== undefined && derived.kind !== 'file' && derived.type !== null ? ctx.byName.get(nameKey(derived.kind, derived.type)) : undefined;
  if (own !== undefined && !own.broken) owners.push({ draft: own });
  for (const stmt of ctx.store.ofIri(iri, RDFS('domain'))) {
    const object = stmt.quad.object;
    if (object.kind !== 'iri') { ctx.ledger.name(stmt, 'no-field', 'a domain that is no class (a union, a restriction) names no one type'); continue; }
    const draft = ctx.drafts.get(object.value);
    if (draft === undefined || draft.broken || draft.name === undefined || !ctx.store.isA(object.value, CLASS_TYPES)) {
      ctx.ledger.name(stmt, 'no-owner', 'the file does not declare this class, so the property has no type to belong to');
    } else if (owners.length > 0 && own !== undefined) {
      const first = owners[0]!;
      if (first.draft === draft) first.domain = stmt;
      else ctx.ledger.name(stmt, 'second-value', 'the property\'s own address names another type');
    } else if (owners.some(o => o.draft === draft)) {
      ctx.ledger.name(stmt, 'second-value', 'the same domain twice');
    } else owners.push({ draft, domain: stmt });
  }
  return owners;
}

function readDataProperty(ctx: ReadContext, iri: string): void {
  const { ledger, store } = ctx;
  const read = readTerm(ctx, iri);
  if (read.how === 'rejected') { rejectTerm(ctx, iri, read.why, read.message); return; }
  if (read.how === 'derived' && (read.prop === undefined || read.kind === 'file')) {
    rejectTerm(ctx, iri, 'no-field', read.kind === 'file' ? 'a file has no type schema: its properties are no property of one' : 'it is the address of a type, and a property is declared here');
    return;
  }
  const owners = ownersOf(ctx, iri, read.how === 'derived' ? read : undefined);
  if (owners.length === 0) { rejectTerm(ctx, iri, 'no-owner', 'a property belongs to a type, and the file names none this one can be read to (no address of the space\'s, no declared domain)'); return; }
  const props = owners.map(o => {
    const prop = o.draft.prop(iri);
    if (read.how === 'derived' && read.prop !== undefined) prop.nameBy(read.prop, 'address', 'declared');
    if (read.how === 'foreign') {
      const declaration = store.ofIri(iri, RDF('type')).find(s => objectIri(s) === OWL('DatatypeProperty') || objectIri(s) === RDF('Property'));
      if (declaration !== undefined) prop.claim('iri', iri, declaration, 'declared');
      if (read.stored?.prop !== undefined) prop.nameBy(read.stored.prop, 'stored', 'declared');
    }
    for (const stmt of store.ofIri(iri, RDFS('label'))) {
      const text = plainText(stmt.quad.object);
      if (text === null) ledger.name(stmt, 'unreadable-value', 'a name is a plain text: a label with a language tag or a datatype is not read');
      else prop.nameBy(text, 'label', 'declared', stmt);
    }
    if (o.domain !== undefined) prop.structural('(owner)', o.domain, 'declared');
    return prop;
  });
  const carries = store.ofIri(iri, YTHRIL('carries'));
  readCarries(ctx, carries, store.ofIri(iri, YTHRIL('usualUnit')), props, 'declared');
  // A marked property's range is any literal (Q-1000): the kind its mark names says its type, whole mark or half.
  const markKind = carries.length === 1 ? plainText(carries[0]!.quad.object) : null;
  const typeOfMark = markKind === 'languages' ? 'string' : markKind === 'quantity' ? 'number' : undefined;
  for (const stmt of store.ofIri(iri)) {
    if (ledger.isUsed(stmt)) continue;
    const predicate = stmt.quad.predicate.value;
    const object = objectIri(stmt);
    if (predicate === RDF('type')) {
      if (object === OWL('DatatypeProperty') || object === RDF('Property')) for (const p of props) p.structural('(declaration)', stmt, 'declared');
      else if (object === OWL('FunctionalProperty')) for (const p of props) p.structural('(every property)', stmt, 'declared');
    } else if (predicate === RDFS('isDefinedBy')) {
      ledger.name(stmt, 'export-description', 'which ontology a term belongs to is the export\'s own statement about itself: no field holds it');
    } else if (predicate === RDFS('comment')) {
      const text = plainText(stmt.quad.object);
      if (text === null) ledger.name(stmt, 'unreadable-value', 'a description is a plain text: a comment with a language tag or a datatype is not read');
      else for (const p of props) p.claim('description', text, stmt, 'declared');
    } else if (predicate === RDFS('range') && typeOfMark !== undefined && object === RDFS('Literal')) {
      for (const p of props) p.claim('type', typeOfMark, stmt, 'declared');
    } else if (predicate === RDFS('range')) {
      readRange(ctx, stmt, props);
    } else if (predicate === YTHRIL('mergeFn')) {
      const text = plainText(stmt.quad.object);
      if (text !== null && (MERGE_FNS as readonly string[]).includes(text)) for (const p of props) p.claim('mergeFn', text, stmt, 'declared');
      else ledger.name(stmt, 'unreadable-value', 'a merge function is one of the names the schema knows');
    } else if (predicate === YTHRIL('renamedFrom')) {
      const names = renamedFromOf(stmt.quad.object);
      if (names !== null) for (const p of props) p.claim('renamedFrom', names, stmt, 'declared');
      else ledger.name(stmt, 'unreadable-value', RENAMED_FROM_UNREADABLE);
    }
  }
}

/** The ontology node: the export's description of itself, and the space's own fields, which this reader leaves to the space. */
function readOntology(ctx: ReadContext): void {
  const { ledger, store } = ctx;
  for (const subject of store.withType([OWL('Ontology')])) {
    for (const stmt of store.of(subject)) {
      if (ledger.isUsed(stmt)) continue;
      const predicate = stmt.quad.predicate.value;
      if (predicate === RDF('type') || predicate === OWL('versionIRI') || predicate === OWL('versionInfo')) {
        ledger.name(stmt, 'export-description', 'the ontology and its version are the export\'s own statement about itself: no field holds them');
      } else if (predicate === RDFS('comment') || predicate === YTHRIL('validationMode') || predicate === YTHRIL('strictLinkage') || predicate === YTHRIL('rule')) {
        ledger.name(stmt, 'space-level', 'a field of the space, not of a type: this reader answers type schemas only, and the space\'s own door sets it');
      }
    }
  }
}

/** Read the declarations: the types' own axioms, the reifier classes, the datatype properties, the ontology. Types must be named and kinded first. */
export function readDeclared(ctx: ReadContext): void {
  for (const draft of ctx.drafts.values()) {
    if (!draft.broken && draft.kind !== undefined && draft.name !== undefined) readTypeAxioms(ctx, draft);
  }
  for (const iri of ctx.reifiers) readReifier(ctx, iri);
  readAllDisjointClasses(ctx);
  const seen = new Set<string>();
  const declared = ctx.store.withType([OWL('DatatypeProperty')]);
  for (const subject of ctx.store.withType([RDF('Property')])) {
    if (subject.kind !== 'iri' || ctx.store.isA(subject.value, [OWL('DatatypeProperty'), OWL('ObjectProperty')])) continue;
    ctx.owned.add(keyOf(subject));
    if (holdsPlainValues(ctx, subject.value)) declared.push(subject);
    else rejectTerm(ctx, subject.value, 'no-field', 'a property of no declared kind: its range does not say whether it holds a plain value or a record');
  }
  for (const subject of declared) {
    if (subject.kind !== 'iri' || seen.has(subject.value) || ctx.skip.has(subject.value)) continue;
    seen.add(subject.value);
    ctx.owned.add(keyOf(subject));
    readDataProperty(ctx, subject.value);
  }
  readOntology(ctx);
}

/** Does an RDFS property's range say it holds plain values: a datatype of XML Schema, `rdfs:Literal`, or a datatype expression? */
function holdsPlainValues(ctx: ReadContext, iri: string): boolean {
  return ctx.store.ofIri(iri, RDFS('range')).some(s => {
    const range = s.quad.object;
    if (range.kind === 'blank') return ctx.store.of(range, RDF('type')).some(t => t.quad.object.kind === 'iri' && t.quad.object.value === RDFS('Datatype'));
    return range.kind === 'iri' && (range.value === RDFS('Literal') || range.value.startsWith(XSD('')));
  });
}
