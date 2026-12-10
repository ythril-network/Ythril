/**
 * The quad source the SPARQL query door reads: the stored statements, and the statements the schema's declarations entail from them (bundle-277,
 * Q-1099; design 1B, F5, F6; amendments A5, A17, A22, A23). It wraps `createQuadSource` and is made at the query door only, one per attempt
 * (`sparql-answer.ts` `open`); the Linked Data pages, the export, a SPARQL view's CONSTRUCT and SPARQL Update read the stored form.
 *
 * ## What a pattern reads
 *
 * Followed from SPARQL 1.1 Entailment Regimes with the OWL 2 RL rules prp-inv1/2, prp-symp, prp-spo1, prp-eqp1/2, cax-sco and cax-eqc, at the
 * query door:
 *
 * - **An edge label** reads every spelling of its relationship: `?x ownedBy ?y` also matches `?y owns ?x` (an inverse name), a symmetric
 *   `marriedTo` matches from both ends, and a row stored under the inverse name before the declaration answers under the declared label. The
 *   spellings are `spellingsOf` (`edge-declared-form.ts`), the one rule the edge planner, the relabel and SPARQL Update ask, so no door reads a
 *   relationship another way. `spellingsOf` is never widened by a label hierarchy: it is one stored relationship's identity.
 * - **A label hierarchy** (`subLabelOf`, `equivalentLabel`, Q-778) is read on top of the spellings by this module's own read side: `?x relatedTo ?y`
 *   reads the rows of every label in `relatedTo`'s reading (`LabelReadings.readingOf`), each with its spellings ({@link rowsStating}); a row under
 *   `owns` states `owns` and every label above it (`LabelReadings.superOf`, {@link statementsStatedBy}). An inverse name reads its stored label's
 *   reading turned round. The labels of one orientation are one pattern (an `ANY_LABEL` slot).
 * - **A type** `?x a C` matches C, its equivalents and every sub-type of either (`TypeClosure.readingOf`, the reading `filter` asks); `<x> a ?c`
 *   answers the record's type with its ancestors and equivalents.
 * - **An unbound predicate** reads the same: `?s ?p ?o FILTER(?p = :x)` answers as `?s :x ?o` does. It is read once, and each row it answers is
 *   mapped to every statement it states; the one other read it needs is the pattern with its ends swapped and its predicate the labels whose rows
 *   state something from their other end (a symmetric label, an inverse name, or one through a label above it; never a plain sub-label), so
 *   the number of such labels never multiplies it and a hub's plain edges stay unread.
 *
 * Departed, by the D-75 cost rule: no transitive closure of a transitive label and no owl:sameAs substitution; no `sd:entailmentRegime` is
 * advertised. A label hierarchy is read to its closure, as the schema's readings hold it (made once per schema version).
 *
 * ## What it prevents
 *
 * - **A read of a space the caller cannot read.** The wrapper reads exactly the members the inner source resolved (`QuadSource.members`), with
 *   each member's own readings from its own meta, and each rewritten pattern is issued with its graph set to that member: a member the caller
 *   cannot read was never resolved, so it is never touched; a member outside a bound `GRAPH` is skipped before anything is rewritten.
 * - **A join that loses its batch.** The wrapper registers its own batch reader, which rewrites every pattern of the batch and makes one batch
 *   call of the inner source, so a join keeps its hundred bindings per find. A pattern no member rewrites is handed on unchanged, with the same
 *   finds as before (A23).
 * - **A type pattern read once per type.** `?x a C`'s patterns, one per matching type, are read in one batch call: one `$in` find of the
 *   records (`mergedFinds`), one find of an index. The call streams (`BatchMatcher.streamBatch`), so a query that stops early (a LIMIT) reads no
 *   more than it took, where the stored form streams and answers (Q2).
 * - **An unbounded rewrite.** A pattern rewritten into more than {@link ENTAILED_PATTERNS_MAX} patterns in one member is refused too-large (413),
 *   recorded as the query's refusal as every read refusal is, naming the type that matched too many. Only a type pattern multiplies: the types it
 *   matches. An answer's ancestor and equivalent rows are bounded by the schema's closure.
 * - **A statement twice.** An entailed statement (an edge label's, a type's) is answered once per member and match.
 */
import { Readable } from 'node:stream';
import { DataFactory } from 'n3';
import type * as N3 from 'n3';
import type { SpaceMeta } from '@ythril-network/schema';
import { RELATION_KINDS, type LabelReadings, type TypeClosure } from '@ythril-network/schema/internal';
import { labelReadingsOfEdgeTypes } from '../spaces/schema-closure-memo.js';
import { typeClosureOf } from '../spaces/schema-validation.js';
import { declaredRow, spellingsOf, type Triplet } from '../brain/write-plan/edge-declared-form.js';
import { resolveTermIri, graphIri, type TermKind } from './term-iri.js';
import { addressNames, recordOfAddress, type AddressNames } from './term-reverse.js';
import { STANDARD_PREFIXES } from './ythril-vocabulary.js';
import { batchMatcherOf, fits, quadKeyOf, termKeyOf, withBatchMatcher, type BatchMatcher, type BoundPattern, type QuadSource } from './quad-source.js';
import { ANY_LABEL, anyLabelOf, isBound, type PatternSlot, type PatternTerm } from './quad-candidates.js';
import { SparqlRefusal, SPARQL_TOO_LARGE, SPARQL_TOO_MUCH_READ, sparqlRefusalOf } from './sparql-refusal.js';
import { peerText } from '../util/log.js';
import type { RdfMember } from './rdf-members.js';

/**
 * The most patterns one pattern is rewritten into in one member: for `?x a C` the types it matches (C, its sub-types and equivalents), for an
 * edge label one per orientation its rows are read from, for an unbound predicate the pattern itself and the turned read of its entailed labels. Past it the query is refused
 * too-large (A23): bind the pattern to a narrower type.
 */
export const ENTAILED_PATTERNS_MAX = 64;

const RDF_TYPE = `${STANDARD_PREFIXES['rdf']!}type`;
/** The two ends of a pattern as `spellingsOf` is handed them: no IRI can equal either, so a spelling says which end it starts from. */
const SUBJECT_END = '\u0000subject';
const OBJECT_END = '\u0000object';

/** A triplet's key: its ends and label. */
const tripletKeyOf = (t: Triplet): string => `${t.from}\u0000${t.label}\u0000${t.to}`;

/** Each triplet of `lists` once, in order. */
function distinctTriplets(lists: Iterable<readonly Triplet[]>): Triplet[] {
  const seen = new Set<string>();
  const out: Triplet[] = [];
  for (const list of lists) for (const t of list) { const k = tripletKeyOf(t); if (!seen.has(k)) { seen.add(k); out.push(t); } }
  return out;
}

/**
 * The statements a stored row `t` states at the query door (Q-778, design f, A4; OWL 2 RL prp-spo1, prp-eqp1/2 over prp-inv1/2 and prp-symp): every
 * spelling of its own relationship (`spellingsOf`), and every spelling of the same ends under each label above its declared label
 * (`LabelReadings.superOf`: its ancestors and equivalents). A row stored under an inverse name states what its stored label states.
 *
 * The READ side of the label hierarchy, and only it: `spellingsOf` stays the identity of one stored relationship (the write guards, the relabel,
 * SPARQL Update), so a sub-label never becomes a spelling of its parent there (design g).
 */
export function statementsStatedBy(readings: LabelReadings, t: Triplet): Triplet[] {
  const declared = declaredRow(readings, t);
  return distinctTriplets([
    spellingsOf(readings, t),
    ...readings.superOf(declared.label).map(up => spellingsOf(readings, { from: declared.from, to: declared.to, label: up })),
  ]);
}

/**
 * The stored rows that state `t` (Q-778, design f, A2, A4): for each member of its declared label's reading (`LabelReadings.readingOf`: the label,
 * its equivalents and every sub-label of either), every spelling of that member between the same ends; and a member read from its other end too
 * when a label above it within the reading is symmetric (a sub-label of a symmetric label states the parent both ways). The converse of
 * {@link statementsStatedBy}: a row this reads states `t`.
 */
export function rowsStating(readings: LabelReadings, t: Triplet): Triplet[] {
  const declared = declaredRow(readings, t);
  const reading = readings.readingOf(declared.label);
  return distinctTriplets([[t], ...reading.flatMap(m => [
    spellingsOf(readings, { from: declared.from, to: declared.to, label: m }),
    ...(readings.readFromBothEnds(m, reading) ? [spellingsOf(readings, { from: declared.to, to: declared.from, label: m })] : []),
  ])]);
}

/** What one member's meta entails, made once per meta object (a meta lives for its schema version and is replaced, never edited). */
interface MemberReading {
  readonly readings: LabelReadings;
  readonly closure: TypeClosure;
  readonly names: AddressNames;
  /**
   * By address: the edge labels a pattern entails something of: a label with more than one spelling (a symmetric label, a label with an inverse
   * name, an inverse name), and a label of a hierarchy (one with a sub-label, an equivalent or a label above it, Q-778).
   */
  readonly entailed: ReadonlyMap<string, string>;
  /**
   * The labels of `entailed` a row states something under from its other end (its own symmetric or inverse name, or one through a label above it),
   * as one predicate slot, or null for none: the turned read of an unbound predicate names only these, so a hub's plain edges stay unread (A5).
   */
  readonly turnedLabels: PatternTerm | null;
  /** By address: the own types the closure relates to another (a type may share its address with another). */
  readonly classes: ReadonlyMap<string, ReadonlyArray<{ kind: string; type: string }>>;
  /**
   * What a row under `label` states ({@link statementsStatedBy}), with the two ends as the placeholders {@link SUBJECT_END} and {@link OBJECT_END},
   * made once per label and member: a statement only puts its own ends in (amendment 5: once per member and predicate, never once per statement read).
   */
  statedByLabel(label: string): Triplet[];
  /** The rows that state `label` between the placeholder ends ({@link rowsStating}), made once per label and member. */
  rowsStatingLabel(label: string): Triplet[];
  labelIri(label: string): string;
  classIri(kind: string, type: string): string;
}

const READINGS = new WeakMap<SpaceMeta, MemberReading>();
function readingOf(meta: SpaceMeta): MemberReading {
  const held = READINGS.get(meta);
  if (held) return held;
  const readings = labelReadingsOfEdgeTypes(meta.typeSchemas?.edge, meta);
  const closure = typeClosureOf(meta);
  const labelIris = new Map<string, string>();
  const labelIri = (label: string): string => {
    let iri = labelIris.get(label);
    if (iri === undefined) { iri = resolveTermIri(meta, 'edge', label); labelIris.set(label, iri); }
    return iri;
  };
  const placeholders = (label: string): Triplet => ({ from: SUBJECT_END, to: OBJECT_END, label });
  const byLabel = (make: (t: Triplet) => Triplet[]): ((label: string) => Triplet[]) => {
    const memo = new Map<string, Triplet[]>();
    return (label) => {
      let got = memo.get(label);
      if (got === undefined) { got = make(placeholders(label)); memo.set(label, got); }
      return got;
    };
  };
  const statedByLabel = byLabel(t => statementsStatedBy(readings, t));
  const rowsStatingLabel = byLabel(t => rowsStating(readings, t));
  const entailed = new Map<string, string>();
  const turned = new Map<string, string>();
  // Each declared label that entails anything, and the labels its statements and its rows are under (an inverse name is no key of the schema).
  for (const declared of Object.keys(meta.typeSchemas?.edge ?? {})) {
    const stated = statedByLabel(declared), stating = rowsStatingLabel(declared);
    if (stated.length <= 1 && stating.length <= 1) continue;
    for (const t of [...stated, ...stating]) entailed.set(labelIri(t.label), t.label);
  }
  for (const [iri, label] of entailed) if (statedByLabel(label).some(t => t.from === OBJECT_END)) turned.set(iri, label);
  const classes = new Map<string, Array<{ kind: string; type: string }>>();
  for (const kind of RELATION_KINDS) {
    const map = (meta.typeSchemas as unknown as Record<string, Record<string, unknown> | undefined> | undefined)?.[kind] ?? {};
    for (const type of Object.keys(map)) {
      if (closure.readingOf(kind, type).length <= 1 && closure.ancestorsOf(kind, type).length === 0) continue;
      const iri = resolveTermIri(meta, kind as TermKind, type);
      (classes.get(iri) ?? classes.set(iri, []).get(iri)!).push({ kind, type });
    }
  }
  const made: MemberReading = {
    readings, closure, names: addressNames(meta), entailed, turnedLabels: turned.size > 0 ? anyLabelOf(turned) : null, classes, statedByLabel, rowsStatingLabel, labelIri,
    classIri: (kind, type) => resolveTermIri(meta, kind as TermKind, type),
  };
  READINGS.set(meta, made);
  return made;
}

/** One pattern a pattern is rewritten into in one member; `raw`: a statement it reads that entails nothing is answered as it is (the asked pattern itself). */
interface Sub { readonly pattern: BoundPattern; readonly raw: boolean }
/** How one pattern is read in one member: its rewritten patterns, whether any answer is entailed, and whether they are read in one batch call. */
interface Plan { readonly member: RdfMember; readonly reading: MemberReading; readonly subs: Sub[]; readonly entails: boolean; readonly batched: boolean }

const slotKey = (t: PatternSlot): string => (!isBound(t) ? '?' : t.termType === ANY_LABEL ? JSON.stringify([ANY_LABEL, (t.of ?? []).map(a => a.value)]) : termKeyOf(t));
const named = (t: PatternSlot): t is PatternTerm => isBound(t) && t.termType === 'NamedNode';

/**
 * The too-large refusal for `what` (the pattern that matched too many, as the caller wrote it), past {@link ENTAILED_PATTERNS_MAX}, naming its subject:
 * a type reads its sub-types and equivalents, a label its sub-labels, equivalents and inverse names.
 */
function tooManyPatterns(what: string, subject: 'type' | 'label' | 'pattern'): SparqlRefusal {
  const read = subject === 'type' ? 'types once the schema\'s sub-types and equivalents are read'
    : subject === 'label' ? 'reads once the schema\'s sub-labels, equivalent labels and inverse names are read'
      : 'types or labels once the schema\'s sub-types, sub-labels, equivalents and inverse names are read';
  const narrower = subject === 'type' ? 'name a narrower type' : subject === 'label' ? 'name a narrower label' : 'bind the predicate or the type';
  return new SparqlRefusal(SPARQL_TOO_LARGE, SPARQL_TOO_MUCH_READ,
    `The pattern on ${what} reads more than ${ENTAILED_PATTERNS_MAX} ${read}, so nothing of it is answered: ${narrower}`);
}

/** The patterns one pattern is rewritten into in one member, each once (the asked pattern first), every one read in the member's graph. */
class SubPatterns {
  private readonly subs = new Map<string, Sub>();
  constructor(private readonly graph: N3.NamedNode) {}
  get size(): number { return this.subs.size; }
  add(s: PatternSlot, p: PatternSlot, o: PatternSlot, raw = false): void {
    const key = `${slotKey(s)} ${slotKey(p)} ${slotKey(o)}`;
    if (!this.subs.has(key)) this.subs.set(key, { pattern: [s, p, o, this.graph], raw });
  }
  all(): Sub[] { return [...this.subs.values()]; }
}

/** Can the slot be an end of an edge: unbound, or the address of a record that is no edge (an agent, a class or a literal never is)? */
function canBeEdgeEnd(reading: MemberReading, t: PatternSlot): boolean {
  if (!isBound(t)) return true;
  if (!named(t)) return false;
  const end = recordOfAddress(t.value, reading.names);
  return end.answer === 'record' && end.kind !== 'edge';
}

/**
 * The pattern `(s, ?, o)` with its ends swapped, for the rows that state it from the other end (an inverse name, a symmetric label's other
 * direction); none when an end cannot be an edge's, since no edge row then states it.
 */
function addTurnedEnds(reading: MemberReading, subs: SubPatterns, s: PatternSlot, o: PatternSlot): void {
  // Only the labels a row states something under from its other end are read turned (`turnedLabels`): a hub's every other edge, a plain
  // sub-label's included (A5), stays unread. With both ends free the asked pattern reads every edge already.
  const turned = reading.turnedLabels;
  if (turned !== null && (isBound(s) || isBound(o)) && canBeEdgeEnd(reading, s) && canBeEdgeEnd(reading, o)) subs.add(o, turned, s);
}

/** One predicate slot for `labels`: the label itself for one, every one at once ({@link anyLabelOf}) for more. */
function labelSlot(reading: MemberReading, labels: readonly string[]): PatternTerm {
  return labels.length === 1 ? DataFactory.namedNode(reading.labelIri(labels[0]!)) : anyLabelOf(labels.map(l => [reading.labelIri(l), l] as const));
}

/**
 * The patterns of the rows that state `label` ({@link rowsStating}): the labels read from the asked end in ONE slot and those read from the other end
 * in another (A5), so a hierarchy adds at most one pattern per orientation however many labels it holds, and {@link ENTAILED_PATTERNS_MAX} counts
 * orientations, not labels. The asked label from the asked end is the plan's raw pattern already.
 */
function addRowsStating(reading: MemberReading, subs: SubPatterns, label: string, s: PatternSlot, o: PatternSlot): void {
  const straight: string[] = [], turned: string[] = [];
  for (const t of reading.rowsStatingLabel(label)) {
    if (t.from === OBJECT_END) turned.push(t.label);
    else if (t.label !== label) straight.push(t.label);
  }
  if (straight.length > 0) subs.add(s, labelSlot(reading, straight), o);
  if (turned.length > 0 && !(isBound(o) && o.termType === 'Literal')) subs.add(o, labelSlot(reading, turned), s);
}

/**
 * The types `?x a o` matches besides o itself, each its own pattern, read in one batch call (one `$in` find of the records, one find of an index,
 * A5; the object is bound, so every pattern of the plan is a narrowed read). True when `o` is a type the closure relates to another.
 */
function addMatchedTypes(reading: MemberReading, subs: SubPatterns, s: PatternSlot, o: PatternSlot): boolean {
  const related = relatedTypes(reading, o);
  for (const { kind, matched } of related) {
    for (const t of matched) subs.add(s, DataFactory.namedNode(RDF_TYPE), DataFactory.namedNode(reading.classIri(kind, t)));
  }
  return related.length > 0;
}

/**
 * The own types a bound object names that the closure relates to another (a sub-type below it, an equivalent), each with the types `?x a <o>` matches
 * ({@link TypeClosure.readingOf}). THE rule of what a type pattern entails: the batched read of the matched types ({@link addMatchedTypes}) and the
 * decision whether a type read entails anything ({@link typeEntails}) both ask it, so the plan's `batched` and `entails` cannot drift. None for an
 * object that is no address, or a type related to none.
 */
function relatedTypes(reading: MemberReading, o: PatternSlot): Array<{ kind: string; matched: readonly string[] }> {
  if (!named(o)) return [];
  const related: Array<{ kind: string; matched: readonly string[] }> = [];
  for (const { kind, type } of reading.classes.get(o.value) ?? []) {
    const matched = reading.closure.readingOf(kind, type);
    if (matched.length > 1) related.push({ kind, matched });
  }
  return related;
}

/** Does a read of `rdf:type` statements entail anything: the matched types of a bound object (one the closure relates to another), or the ancestors of each type statement read for an unbound one. */
function typeEntails(reading: MemberReading, o: PatternSlot): boolean {
  if (reading.classes.size === 0) return false;
  return !isBound(o) || relatedTypes(reading, o).length > 0;
}

/**
 * Whether the pattern `(s, p, o)` entails anything in `member`'s schema: an edge label with other spellings (a symmetric label, an inverse name) or in
 * a label hierarchy (one with a sub-label, an equivalent or a label above it, Q-778) read by its label or by an unbound predicate, or a type read (`rdf:type`, bound or unbound) in a schema where a type is related to another. THE one decision:
 * the plan of a pattern asks it, and so does any other door that reads a member's statements and must not answer a pattern that entails nothing differently
 * (the engine's path: the SPARQL engine's own session, q961, which rebases over this bundle and asks whether a pattern entails anything without building
 * its sub-patterns), so the two cannot drift. It builds no sub-pattern and refuses nothing (the too-large refusal is the plan's).
 *
 * `s` is part of the shape because a caller asks with the whole pattern it was handed and the signature must not change the day a rule reads the subject;
 * no rule does today (a bound subject narrows what a read finds, it never makes a pattern entail anything), so it is not read.
 */
export function patternEntails(member: RdfMember, _s: PatternSlot, p: PatternSlot, o: PatternSlot): boolean {
  const reading = readingOf(member.meta);
  if (!isBound(p)) return reading.entailed.size > 0 || typeEntails(reading, o);
  if (!named(p)) return false;
  return reading.entailed.has(p.value) || (p.value === RDF_TYPE && typeEntails(reading, o));
}

/**
 * The addresses of the types `?x a <o>` matches in `member` (o itself, its sub-types and its equivalents), for a door that answers a type pattern from
 * a union of postings (the star path, q961). `null`: `o` is no type the closure relates to another, so the pattern entails nothing. `'too-many'`: the
 * plan of the pattern would hold more than {@link ENTAILED_PATTERNS_MAX} patterns, so the query door refuses it too-large and the other door must hand
 * it on to be refused alike. Asks {@link relatedTypes} and counts as {@link planOf} counts (the asked pattern itself, then each matched type once), so
 * the matched types and the refusal cannot drift from the plan's.
 */
export function matchedTypeIris(member: RdfMember, o: PatternSlot): string[] | 'too-many' | null {
  const reading = readingOf(member.meta);
  const related = relatedTypes(reading, o);
  if (related.length === 0) return null;
  const iris = new Set<string>([(o as PatternTerm).value]);
  for (const { kind, matched } of related) for (const t of matched) iris.add(reading.classIri(kind, t));
  return iris.size > ENTAILED_PATTERNS_MAX ? 'too-many' : [...iris];
}

/** The matched types of a read of `rdf:type` statements, as sub-patterns: true when they are read in one batch call (a bound object the closure relates). */
function typeRead(reading: MemberReading, subs: SubPatterns, s: PatternSlot, o: PatternSlot): boolean {
  return reading.classes.size > 0 && isBound(o) && addMatchedTypes(reading, subs, s, o);
}

/**
 * An unbound predicate is read once, and each row is answered under every spelling it entails (`entailedBy`): a row stored under `owns` answers as
 * `ownedBy` too, whatever the labels. The one other read is the pattern with its ends swapped, so the number of labels never multiplies it.
 */
function unboundPredicate(reading: MemberReading, subs: SubPatterns, s: PatternSlot, o: PatternSlot): boolean {
  if (reading.entailed.size > 0) addTurnedEnds(reading, subs, s, o);
  return typeRead(reading, subs, s, o);
}

/** A predicate that names a label with other spellings reads each of them; `rdf:type` reads the type rule; any other predicate reads as it is. */
function boundPredicate(reading: MemberReading, subs: SubPatterns, p: PatternTerm, s: PatternSlot, o: PatternSlot): boolean {
  const label = reading.entailed.get(p.value);
  if (label !== undefined) {
    addRowsStating(reading, subs, label, s, o);
    return false;
  }
  return p.value === RDF_TYPE && typeRead(reading, subs, s, o);
}

/** The plan of `(s, p, o)` in `member`, its graph `graph`. Throws the too-large refusal past {@link ENTAILED_PATTERNS_MAX}. */
function planOf(member: RdfMember, graph: N3.NamedNode, s: PatternSlot, p: PatternSlot, o: PatternSlot): Plan {
  const reading = readingOf(member.meta);
  const subs = new SubPatterns(graph);
  subs.add(s, p, o, true);
  const batched = !isBound(p) ? unboundPredicate(reading, subs, s, o) : named(p) && boundPredicate(reading, subs, p, s, o);
  // Only a type's batch can be this large today (a label's rows are read in one pattern per orientation, however large its hierarchy, and an unbound
  // predicate adds one turned read), so the text names the type; the other two name what a plan that grows another way would be, and no case reaches them.
  if (subs.size > ENTAILED_PATTERNS_MAX) {
    throw batched && named(o) ? tooManyPatterns(`the type ${peerText(o.value)}`, 'type')
      : named(p) ? tooManyPatterns(`the predicate ${peerText(p.value)}`, 'label') : tooManyPatterns('the pattern', 'pattern');
  }
  return { member, reading, subs: subs.all(), entails: patternEntails(member, s, p, o), batched };
}

/**
 * The statements `quad` (stored, read in a plan's member) entails, itself among them, or null when it entails nothing: an edge statement of a
 * label with other spellings (between two records of the member), and a type statement of a related own type.
 */
function entailedBy(reading: MemberReading, quad: N3.Quad): N3.Quad[] | null {
  const { subject, predicate, object, graph } = quad;
  if (predicate.termType !== 'NamedNode' || object.termType !== 'NamedNode') return null;
  const label = reading.entailed.get(predicate.value);
  if (label !== undefined && subject.termType === 'NamedNode') {
    const end = recordOfAddress(object.value, reading.names);
    if (end.answer !== 'record' || end.kind === 'edge') return null;
    return reading.statedByLabel(label).map((sp) => {
      const fromSubject = sp.from === SUBJECT_END;
      return DataFactory.quad(fromSubject ? subject : object, DataFactory.namedNode(reading.labelIri(sp.label)), fromSubject ? object : subject, graph);
    });
  }
  if (predicate.value === RDF_TYPE) {
    const owners = reading.classes.get(object.value);
    if (owners === undefined) return null;
    const out: N3.Quad[] = [];
    for (const { kind, type } of owners) {
      for (const t of [type, ...reading.closure.ancestorsOf(kind, type), ...reading.closure.equivalentsOf(kind, type)]) {
        out.push(DataFactory.quad(subject, predicate, DataFactory.namedNode(reading.classIri(kind, t)), graph));
      }
    }
    return out;
  }
  return null;
}

/** The statements of `quad`, read by `sub`, that the asked pattern answers; `seen` keeps each entailed one once per member and match. */
function* answered(plan: Plan, sub: Sub, quad: N3.Quad, s: PatternSlot, p: PatternSlot, o: PatternSlot, seen: Set<string>): Generator<N3.Quad> {
  const entailed = entailedBy(plan.reading, quad);
  if (entailed === null) {
    if (sub.raw && fits(s, quad.subject) && fits(p, quad.predicate) && fits(o, quad.object)) yield quad;
    return;
  }
  for (const q of entailed) {
    if (!(fits(s, q.subject) && fits(p, q.predicate) && fits(o, q.object))) continue;
    const key = quadKeyOf(q);
    if (seen.has(key)) continue;
    seen.add(key);
    yield q;
  }
}

/**
 * `inner` read at the query door with the statements its members' schemas entail. Make one per attempt (`readAcrossSwaps`'s `open`): it holds
 * the attempt's inner source, its batch reader and its refusal. Every other answer of the source (records read, paths, swaps) is the inner's.
 */
export function entailingQuadSource(inner: QuadSource): QuadSource {
  const innerBatch: BatchMatcher | undefined = batchMatcherOf(inner);
  let failed: SparqlRefusal | null = null;
  let defect: { error: unknown } | null = null;
  const record = (err: unknown): void => {
    const refusal = sparqlRefusalOf(err);
    if (refusal) failed ??= refusal; else defect ??= { error: err };
  };

  /** The plans of one pattern, one per member whose graph fits `g` (A22: skipped before anything is rewritten). */
  const plansOf = (s: PatternSlot, p: PatternSlot, o: PatternSlot, g: PatternSlot): Plan[] =>
    inner.members().flatMap((member) => {
      const graph = DataFactory.namedNode(graphIri(member.meta));
      return fits(g, graph) ? [planOf(member, graph, s, p, o)] : [];
    });

  /**
   * Each sub's statements as `[k, quad]`, streamed by one batch call of the inner source (one match each, for a source with no streamed batch
   * reader), so a reader that stops early reads no more than it took.
   */
  async function* streamAll(patterns: readonly BoundPattern[]): AsyncGenerator<readonly [number, N3.Quad], void, undefined> {
    if (innerBatch?.streamBatch) { yield* innerBatch.streamBatch(patterns); return; }
    for (const [k, pattern] of patterns.entries()) for await (const q of inner.match(...pattern)) yield [k, q as N3.Quad];
  }

  /** Each sub's statements, read by one batch call of the inner source (or one match each, for a source with no batch reader). */
  async function readAll(patterns: readonly BoundPattern[]): Promise<N3.Quad[][]> {
    if (innerBatch) return innerBatch.matchBatch(patterns);
    const out: N3.Quad[][] = [];
    for (const pattern of patterns) {
      const got: N3.Quad[] = [];
      for await (const q of inner.match(...pattern)) got.push(q as N3.Quad);
      out.push(got);
    }
    return out;
  }

  async function* entailedMatch(plans: Plan[], s: PatternSlot, p: PatternSlot, o: PatternSlot): AsyncGenerator<N3.Quad, void, undefined> {
    try {
      for (const plan of plans) {
        const seen = new Set<string>();
        if (plan.batched) {
          for await (const [k, quad] of streamAll(plan.subs.map(sub => sub.pattern))) yield* answered(plan, plan.subs[k]!, quad, s, p, o, seen);
          continue;
        }
        // A narrowing read streams: a query that stops early (LIMIT) reads no more of a sub than it takes.
        for (const sub of plan.subs) {
          for await (const quad of inner.match(...sub.pattern)) yield* answered(plan, sub, quad as N3.Quad, s, p, o, seen);
        }
      }
    } catch (err) {
      // No error enters the engine's iterators (as the inner source's streams): the query's refusal or defect is recorded and read when it ends.
      record(err);
    }
  }

  async function matchBatch(patterns: readonly BoundPattern[]): Promise<N3.Quad[][]> {
    try {
      if (failed) return patterns.map(() => []);
      const planned = patterns.map(([s, p, o, g]) => plansOf(s, p, o, g));
      if (innerBatch && planned.every(plans => plans.every(pl => !pl.entails))) return innerBatch.matchBatch(patterns);
      // A pattern no member rewrites is asked as it came (`plan` null), and answered as the inner source answers it.
      const asked: Array<{ at: number; plan: Plan | null; pattern: BoundPattern; sub?: Sub }> = [];
      planned.forEach((plans, at) => {
        if (plans.every(pl => !pl.entails)) { asked.push({ at, plan: null, pattern: patterns[at]! }); return; }
        for (const plan of plans) for (const sub of plan.subs) asked.push({ at, plan, pattern: sub.pattern, sub });
      });
      const found = await readAll(asked.map(a => a.pattern));
      const out = patterns.map((): N3.Quad[] => []);
      const seen = patterns.map(() => new Map<string, Set<string>>());
      asked.forEach(({ at, plan, sub }, k) => {
        if (plan === null || sub === undefined) { out[at]!.push(...(found[k] ?? [])); return; }
        const [s, p, o] = patterns[at]!;
        const mine = seen[at]!.get(plan.member.space) ?? seen[at]!.set(plan.member.space, new Set()).get(plan.member.space)!;
        for (const quad of found[k] ?? []) out[at]!.push(...answered(plan, sub, quad, s, p, o, mine));
      });
      return out;
    } catch (err) {
      record(err);
      return patterns.map(() => []);
    }
  }

  const source: QuadSource = {
    match(s, p, o, g) {
      let plans: Plan[];
      try {
        plans = plansOf(s, p, o, g);
      } catch (err) {
        record(err);
        return emptyStream();
      }
      if (plans.every(pl => !pl.entails)) return inner.match(s, p, o, g);
      const stream = Readable.from(entailedMatch(plans, s, p, o), { objectMode: true });
      // An error event nobody listens for ends the process (`quad-source.ts` `MatchStream`): none is raised, and none may be unheard.
      stream.on('error', () => undefined);
      return stream;
    },
    async countQuads(s, p, o, g) {
      try {
        const plans = plansOf(s, p, o, g);
        if (plans.every(pl => !pl.entails)) return await inner.countQuads(s, p, o, g);
        // The inner counts summed over the rewrite (A23): 0 only when no rewritten pattern can answer at all.
        let sum = 0;
        for (const plan of plans) for (const sub of plan.subs) sum += await inner.countQuads(...sub.pattern);
        return sum;
      } catch (err) {
        // A count never rejects (`quad-source.ts` says why): the refusal is recorded and the engine told 1, which skips no pattern.
        record(err);
        return 1;
      }
    },
    leftOut: () => inner.leftOut(),
    filesWithheld: () => inner.filesWithheld(),
    recordsRead: () => inner.recordsRead(),
    failure: () => failed ?? inner.failure(),
    defect: () => inner.defect() ?? defect,
    readRecords: () => inner.readRecords(),
    lostRace: () => inner.lostRace(),
    readPaths: () => inner.readPaths(),
    indexRowsRead: () => inner.indexRowsRead(),
    indexesMoved: () => inner.indexesMoved(),
    members: () => inner.members(),
  };
  return withBatchMatcher(source, { matchBatch });
}

/** A match that answers nothing: a pattern whose refusal was recorded. */
function emptyStream(): Readable {
  const stream = Readable.from([], { objectMode: true });
  stream.on('error', () => undefined);
  return stream;
}
