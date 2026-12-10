/**
 * The quads of one subject turned into the record operation they state: the inverse of the record form (`record-triples.ts`) for every
 * triple it writes, and the RDF import's only reader of a foreign file's meaning (bundle-270, slice S3, Q-752).
 *
 * ## What it prevents
 *
 * - **A quad lost or taken in silence.** Every quad of a group lands in exactly one place: taken into an operation, left out on purpose
 *   (`notTaken`, a row of `NOT_TAKEN`: server-owned, derived, a file, the export's description), or answered by a reason (a row of
 *   `IMPORT_REASONS`, refused or recorded by the mode). The answer's three counts sum to the group's size; anything else throws.
 * - **A converge that deletes.** A fact's and a chrono's converge rewrites the link set, an entity's sets name and type (plan amendment A4).
 *   So a converge carries every writable field the file does not state as stored, the union of the stored and the stated tags and links,
 *   and the stored properties with the stated ones over them. RDF states what is; absence is not a statement.
 * - **A supplied id made an identity.** An address under this space's base whose record is stored converges onto it; every other subject
 *   is an insert under the id the caller minted for it (`ctx.minted`), with the address as its correlation. Nothing here mints.
 * - **A tagged string read as a plain one.** The reader keeps a literal's language apart from its datatype. On a property marked as text in
 *   several languages each language lands under its companion key (`label@de`), and a quantity's `cdt:ucum` value as the value and its
 *   `@unit` with the plain number beside it checked as its echo (Q-1001, `readMarked`); on a property with no mark a tag or a unit is
 *   answered by the reason that names the mark and kept under the key the naming rule gives where the mode records it (`readUnmarked`); on
 *   a field a tag is refused in strict and kept as the plain text in warn and off only with its reason recorded, never silently.
 * - **A second name rule.** Addresses and terms are read by `term-reverse.ts` (`recordOfAddress`, `termOfIri`), which applies the forward
 *   rule: a property the Direct Mapping names for an undeclared key comes back through it, never through a decoder here.
 *
 * ## The group
 *
 * All quads of one subject in one graph, with the nodes that hang on it: a chrono's `#start` and `#end` time nodes ({@link groupSubjectOf}
 * says which group a quad belongs to). An edge is read from its reifier's group (both forms: `rdf:reifies` of a triple term, and the
 * classic `rdf:Statement`); its asserted triple sits in its from record's group and is taken there when a reifier names it, or is an edge
 * of its own, without details, when none does. A group that mixes two graphs or two subjects is the caller's defect and throws.
 *
 * ## The context
 *
 * What only the whole file and the store know, handed in as data: the names (`addressNames`), the resolved meta, the mode, whether blank
 * subjects mint, the stored records (with their link rows) by {@link recordKey}, the ids minted for new subjects (by subject address,
 * `_:<id>` for a blank node, {@link tripletKey} for an edge without details), and the triplets the file asserts and reifies
 * ({@link tripletsOfGroup} over every group). The module reads no store, makes no request and holds no state.
 */
import { companionOf, type SpaceMeta } from '@ythril-network/schema';
import { convergedProperties, distinctObjects, markOf, readMarked, readUnmarked, shapeOfValue, type MarkedEntry, type MarkedTypeSchema, type MarkReaders } from './marked-statements.js';
import { isRefKind, type RefKind } from '../config/types-knowledge.js';
import { IMPORT_REASONS, NOT_TAKEN, reasonOutcome, type ImportMode, type ImportReasonCode, type NotTakenCode } from './import-reasons.js';
import { CDT_UCUM, stdIri, temporalKind, type BlankTerm, type IriTerm, type LiteralTerm, type Quad, type Term } from './literals.js';
import type { RecordKind, TermOwner } from './term-iri.js';
import { namersOfProperty } from './property-home.js';
import { recordOfAddress, termOfIri, type AddressNames } from './term-reverse.js';
import { edgeLabelOf, spokenOf } from './edge-label-of.js';
import { endsOfStoredEdge, statesStoredEdge } from './edge-statement-agrees.js';
import { ythrilIri } from './ythril-vocabulary.js';
import { MAX_SOURCE_ADDRESSES, OWL_SAME_AS, storedSourceAddresses, unionOfAddresses } from './source-address-values.js';
import { readSourceAddresses } from './source-address-statements.js';
import { declaredTypeOf, typeSchemaOf } from './literals.js';
import { localPart } from './schema-from-rdf-drafts.js';
import { RDF_TYPE, RDF_REIFIES, RDF_SUBJECT, RDF_PREDICATE, RDF_OBJECT, isEdgeObject, termKey, tripletKey } from './triplet-keys.js';

// The triplet keys moved to `triplet-keys.ts` (this file is frozen by the size ratchet); the names the translator's callers know stay here.
export { tripletKey, tripletsOfGroup } from './triplet-keys.js';

/** The record kinds an import writes. A file is never imported (its bytes are not in RDF). */
export type OpKind = 'entity' | 'fact' | 'chrono' | 'edge';
export type PropertyValue = string | number | boolean;
export type Properties = Record<string, PropertyValue>;
/** A record's link set, by the kind it points at. */
export type Links = Partial<Record<RefKind, string[]>>;

export interface EntityFields { name?: string; type?: string | null; description?: string; tags: string[]; properties: Properties }
export interface FactFields { fact?: string; type?: string; description?: string; tags: string[]; properties: Properties }
export interface Recurrence { freq?: string; interval?: number; until?: string }
export interface ChronoFields {
  title?: string; type?: string; startsAt?: string; endsAt?: string; status?: string; confidence?: number; recurrence?: Recurrence;
  description?: string; tags: string[]; properties: Properties;
}
export interface EdgeFields {
  from: string; fromKind: RefKind; to: string; toKind: RefKind; label: string;
  type?: string; weight?: number; description?: string; tags: string[]; properties: Properties;
}

interface OpBase {
  op: 'insert' | 'converge';
  /** The stored id (converge) or the id the caller minted (insert). */
  id: string;
  /** What the file calls the record: its subject address, `_:<id>` for a blank node, a triplet key for an edge without details. */
  correlation: string;
  /** The graph the quads came from, `null` for the default graph. */
  graph: string | null;
  /**
   * A new entity or chrono entry the file gives no name: its subject states no `rdfs:label` and its address's local name is blank or holds a
   * control character, so no default name was taken. The report names that cause (`address-gives-no-name`) for the required-field refusal.
   */
  addressGivesNoName?: true;
  /**
   * The record's source addresses as the operation leaves them (Q-967, `rdf/source-address.ts`): an insert's own foreign address and the
   * `owl:sameAs` values it states; a converge's union of the stored ones with those. Absent: the write leaves the stored ones alone.
   */
  sourceAddresses?: string[];
}
export type RecordOp =
  | (OpBase & { kind: 'entity'; fields: EntityFields })
  | (OpBase & { kind: 'fact'; fields: FactFields; links: Links })
  | (OpBase & { kind: 'chrono'; fields: ChronoFields; links: Links })
  | (OpBase & { kind: 'edge'; fields: EdgeFields });

/** A stored record the caller read: its document and, for a kind that holds links, its link rows by the kind they point at. */
export interface StoredRecord { doc: Readonly<Record<string, unknown>>; links?: Readonly<Partial<Record<RefKind, readonly string[]>>> }
/** The id the caller minted for a new record, and the kind it minted it as. */
export interface MintedRecord { kind: RecordKind; id: string }

export interface QuadsToOpsContext {
  names: AddressNames;
  /** The space's RESOLVED meta: the declared type of each property is read from it. */
  meta: SpaceMeta;
  mode: ImportMode;
  blankNodes: 'refuse' | 'mint';
  /** By {@link recordKey}. */
  stored: ReadonlyMap<string, StoredRecord>;
  /** By correlation. */
  minted: ReadonlyMap<string, MintedRecord>;
  /** {@link tripletKey}s the file asserts, and those a reifier in it names: from {@link tripletsOfGroup} over every group. */
  asserted: ReadonlySet<string>;
  reified: ReadonlySet<string>;
  /**
   * What an import that infers its schema from its data names and does not infer (Q-755): the (kind, type, predicate) pairs
   * ({@link leaveOutKey}) and the classes ({@link leaveOutClassKey}). Their statements are left out (`not-inferred`), never refused as a
   * predicate or a class of no term; a subject typed only by classes left out is left out whole. Absent: nothing is left out.
   */
  leaveOut?: ReadonlySet<string>;
  /**
   * The records that already hold a subject's address as a source address (Q-967), by correlation key (a subject address, or an object address an
   * edge or a link ends at): the subject converges onto its holder, and an end lands on it. From `holdersOf` (`rdf/source-address.ts`).
   */
  held?: Pick<ReadonlyMap<string, MintedRecord>, 'get'>;
  /** The subjects whose address cannot be resolved to one record (two holders, or a holder of another kind), by key: answered whole by the code. */
  clashes?: Pick<ReadonlyMap<string, { code: 'source-address-held-twice' | 'contradicting-kind'; records: readonly string[] }>, 'get'>;
  /**
   * The run's claims on the source addresses no record holds yet (`SourceResolution.claim`, `rdf/import-sources.ts`): asked of every new address a subject
   * states, it answers the record that claimed the address first, so two subjects of one run never both keep one fresh address. Absent: no claim is kept.
   */
  claims?: { claim(address: string, record: string): string | undefined };
  /**
   * Why a source address is not kept (`sourceAddressRefusal` of `rdf/source-address.ts`), or null when it is. Absent: the translation keeps no
   * source address and states no `owl:sameAs` (a caller that has not asked for them).
   */
  sourceAddressRefusal?: (address: string) => 'not-an-address' | 'names-a-space-record' | null;
}

/** The key of a (kind, type, predicate) pair in {@link QuadsToOpsContext.leaveOut}. */
export function leaveOutKey(kind: string, type: string, predicate: string): string {
  return JSON.stringify([kind, type, predicate]);
}

/** The key of a class address in {@link QuadsToOpsContext.leaveOut}: a class the inference named and did not take. */
export function leaveOutClassKey(iri: string): string {
  return JSON.stringify(['class', iri]);
}

/** A reason a quad could not be taken. `kept`: recorded, and the value went into the operation in its plain form. */
export interface ReasonEntry { code: ImportReasonCode; message: string; outcome: 'refused' | 'recorded'; kept: boolean; quads: Quad[]; records?: string[] }
/** A quad left out on purpose. */
export interface NotTakenEntry { quad: Quad; why: NotTakenCode; message: string }
export interface QuadsToOpsResult { ops: RecordOp[]; reasons: ReasonEntry[]; notTaken: NotTakenEntry[]; taken: number }

/** The key of a stored record in `ctx.stored`. */
export function recordKey(kind: RecordKind, id: string): string {
  return JSON.stringify([kind, id]);
}

/** The key of the group a quad of `subject` belongs to: a chrono's time node belongs to its record, anything else to itself. */
export function groupSubjectOf(subject: IriTerm | BlankTerm, names: AddressNames): string {
  if (subject.kind === 'blank') return termKey(subject);
  const read = recordOfAddress(subject.value, names);
  return read.answer === 'record-part' ? subject.value.slice(0, subject.value.length - read.part.length - 1) : subject.value;
}

const STATEMENT_PARTS = new Set([RDF_REIFIES, RDF_SUBJECT, RDF_PREDICATE, RDF_OBJECT]);
const REFERENCES = stdIri('dcterms', 'references').value;
// ---------------------------------------------------------------------------------------------------------------------------------------
// The vocabulary of the record form, read back

const std = (prefix: Parameters<typeof stdIri>[0], local: string): string => stdIri(prefix, local).value;
const SERVER_OWNED = new Set([
  std('dcterms', 'created'), std('dcterms', 'modified'), std('dcterms', 'conformsTo'), std('prov', 'wasAttributedTo'),
  ythrilIri('superseded'), ythrilIri('contentRedacted'),
]);
const DERIVED = new Set([
  std('time', 'hasBeginning'), std('time', 'hasEnd'), std('time', 'inXSDDateTimeStamp'), std('time', 'inXSDDateTime'), std('time', 'inXSDDate'),
  std('schema', 'eventStatus'),
]);
const DERIVED_CLASSES = new Set([std('time', 'Interval'), std('time', 'Instant'), std('schema', 'Event')]);
const KIND_CLASSES: Readonly<Record<string, RecordKind>> = Object.freeze({
  [ythrilIri('Entity')]: 'entity', [ythrilIri('Fact')]: 'fact', [std('schema', 'MediaObject')]: 'file', [std('rdf', 'Statement')]: 'edge',
});
const UNTYPED = ythrilIri('Untyped');
const AGENT_CLASS = std('prov', 'Agent');
const REPORT_CLASS = ythrilIri('ExportReport');
/** The statements of the export's description graph: its report node, the report's left-out nodes, and what a data graph says of itself. */
const REPORT_PREDICATES = new Set([
  ...['recordCount', 'complete', 'nextAfter', 'leftOutCount', 'leftOutValue', 'leftOutRecord', 'leftOutKey', 'leftOutReason', 'fileTriplesWithheld'].map(ythrilIri),
  std('dcterms', 'hasPart'), std('dcterms', 'isPartOf'), std('sh', 'shapesGraph'),
]);

type Target = 'string' | 'number' | 'integer' | 'boolean' | 'date' | 'temporal' | 'any';
interface FieldSpec { field: string; target: Target; multi?: true; part?: keyof Recurrence }
const COMMON_FIELDS: Readonly<Record<string, FieldSpec>> = {
  [std('schema', 'keywords')]: { field: 'tags', target: 'string', multi: true },
  [std('schema', 'description')]: { field: 'description', target: 'string' },
};
/** Per kind, the predicates the record form writes for a writable field, and what the field holds. */
const FIELDS: Readonly<Record<OpKind, Readonly<Record<string, FieldSpec>>>> = Object.freeze({
  entity: { ...COMMON_FIELDS, [std('rdfs', 'label')]: { field: 'name', target: 'string' } },
  fact: { ...COMMON_FIELDS, [std('schema', 'text')]: { field: 'fact', target: 'string' } },
  chrono: {
    ...COMMON_FIELDS,
    [std('rdfs', 'label')]: { field: 'title', target: 'string' },
    [std('schema', 'startDate')]: { field: 'startsAt', target: 'temporal' },
    [std('schema', 'endDate')]: { field: 'endsAt', target: 'temporal' },
    [ythrilIri('status')]: { field: 'status', target: 'string' },
    [ythrilIri('confidence')]: { field: 'confidence', target: 'number' },
    [ythrilIri('recurrenceFreq')]: { field: 'recurrence', target: 'string', part: 'freq' },
    [ythrilIri('recurrenceInterval')]: { field: 'recurrence', target: 'integer', part: 'interval' },
    [ythrilIri('recurrenceUntil')]: { field: 'recurrence', target: 'temporal', part: 'until' },
  },
  edge: { ...COMMON_FIELDS, [ythrilIri('weight')]: { field: 'weight', target: 'number' }, [ythrilIri('edgeType')]: { field: 'type', target: 'string' } },
});
/**
 * What a predicate is on a record of `kind` before any term of a schema is asked: the server's own statement, one derived from a field, a
 * writable field of the record form, a part of an edge's statement, its type, a link, or none of these (a term of a schema, or of none). The one
 * reader the translation's field reader and the schema inference (`schema-from-data.ts`) share, so the inference never infers a property the
 * translation would read as a field or leave out.
 */
export function predicateRole(predicate: string, kind: OpKind): 'server-owned' | 'derived' | 'field' | 'statement' | 'type' | 'link' | 'other' {
  if (SERVER_OWNED.has(predicate)) return 'server-owned';
  if (DERIVED.has(predicate)) return 'derived';
  if (Object.hasOwn(FIELDS[kind], predicate) || predicate === OWL_SAME_AS) return 'field';
  if (predicate === RDF_TYPE) return 'type';
  if (STATEMENT_PARTS.has(predicate)) return 'statement';
  return predicate === REFERENCES ? 'link' : 'other';
}

/** The writable fields of each kind, which a converge fills from the stored record when the file does not state them (a change set's converge too, `subject-changes.ts`). */
export const WRITABLE: Readonly<Record<OpKind, readonly string[]>> = Object.freeze({
  entity: ['name', 'type', 'description'],
  fact: ['fact', 'type', 'description'],
  chrono: ['title', 'type', 'startsAt', 'endsAt', 'status', 'confidence', 'description'],
  edge: ['type', 'weight', 'description'],
});
/**
 * The kinds that hold link rows and the kinds they link to (`brain/link-adjacency.ts`, `LINK_CLASSES`, files aside: none is imported). A copy,
 * because this module reads no store and the store's module does; `the-rdf-import-writes-only-through-the-planners.test.js` holds the two equal.
 */
export const LINKS_HELD: Readonly<Partial<Record<OpKind, readonly RefKind[]>>> = Object.freeze({ fact: ['entity'], chrono: ['entity', 'fact'] });

// ---------------------------------------------------------------------------------------------------------------------------------------
// Literals

const XSD = (local: string): string => std('xsd', local);
const DECIMAL_TYPES = new Set(['decimal', 'double', 'float'].map(XSD));
const INTEGER_TYPES = new Set([
  'integer', 'nonNegativeInteger', 'positiveInteger', 'nonPositiveInteger', 'negativeInteger', 'long', 'int', 'short', 'byte',
  'unsignedLong', 'unsignedInt', 'unsignedShort', 'unsignedByte',
].map(XSD));
const TEMPORAL_TYPES: Readonly<Record<string, 'date' | 'dateTime' | 'dateTimeStamp'>> = Object.freeze({
  [XSD('date')]: 'date', [XSD('dateTime')]: 'dateTime', [XSD('dateTimeStamp')]: 'dateTimeStamp',
});
const STRING_TYPE = XSD('string');
const BOOLEAN_TYPE = XSD('boolean');
const DECIMAL_LEXICAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const INTEGER_LEXICAL = /^[+-]?\d+$/;

type Read = { ok: true; value: PropertyValue } | { ok: false; code: ImportReasonCode; lexical?: string };

const isPlain = (l: LiteralTerm): boolean => l.datatype === undefined || l.datatype === STRING_TYPE;
const temporalOf = (l: LiteralTerm): boolean => {
  const kind = l.datatype === undefined ? undefined : TEMPORAL_TYPES[l.datatype];
  return kind !== undefined && temporalKind(l.value) === kind;
};
function numberOf(l: LiteralTerm, integer: boolean): number | null {
  if (l.datatype === undefined) return null;
  const isInteger = INTEGER_TYPES.has(l.datatype);
  if (!isInteger && (integer || !DECIMAL_TYPES.has(l.datatype))) return null;
  if (!(isInteger ? INTEGER_LEXICAL : DECIMAL_LEXICAL).test(l.value.trim())) return null;
  const n = Number(l.value.trim());
  return Number.isFinite(n) && (!isInteger || Number.isSafeInteger(n)) ? n : null;
}

/** What a statement's object is to a property of no declared type: the plain value it reads to, a node, or `other` (a value none holds). */
export type LiteralCategory = 'string' | 'number' | 'boolean' | 'date' | 'quantity' | 'other' | 'node';

/**
 * The category of an object as {@link readLiteral} reads it for a property of no declared type: a plain or language-tagged text is a `string`
 * (the tag is the translation's own refusal), a well-formed date a `date`, a well-formed boolean a `boolean`, a number of a numeric datatype a
 * `number`, any other literal `other`, and an address or blank node a `node`. The one reader both the translation and the schema inference
 * (`schema-from-data.ts`) ask, so an inferred datatype is the one the translation then reads by.
 */
export function literalCategory(object: Term): LiteralCategory {
  if (object.kind !== 'literal') return 'node';
  if (object.language !== undefined) return 'string';
  if (object.datatype === CDT_UCUM) return 'quantity';
  if (temporalOf(object)) return 'date';
  if (isPlain(object)) return 'string';
  if (object.datatype === BOOLEAN_TYPE) {
    const v = object.value.trim();
    return v === 'true' || v === '1' || v === 'false' || v === '0' ? 'boolean' : 'other';
  }
  return numberOf(object, false) === null ? 'other' : 'number';
}

/** One literal as the value of a field or property of `target`. A refusal carries the lexical form a looser mode may keep, where one fits. */
function readLiteral(object: Term, target: Target): Read {
  if (object.kind !== 'literal') return { ok: false, code: 'object-not-a-plain-value' };
  const takesText = target === 'string' || target === 'any';
  if (object.language !== undefined) return takesText ? { ok: false, code: 'language-tagged-literal', lexical: object.value } : { ok: false, code: 'language-tagged-literal' };
  const refused: Read = { ok: false, code: 'datatype-refused', lexical: object.value };
  switch (target) {
    case 'string': return { ok: true, value: object.value };
    case 'temporal': return isPlain(object) || temporalOf(object) ? { ok: true, value: object.value } : { ok: false, code: 'datatype-refused' };
    case 'date': return temporalOf(object) ? { ok: true, value: object.value } : refused;
    case 'number': case 'integer': {
      const n = numberOf(object, target === 'integer');
      return n === null ? refused : { ok: true, value: n };
    }
    case 'boolean': {
      if (object.datatype !== BOOLEAN_TYPE) return refused;
      const v = object.value.trim();
      return v === 'true' || v === '1' ? { ok: true, value: true } : v === 'false' || v === '0' ? { ok: true, value: false } : refused;
    }
    case 'any': {
      const category = literalCategory(object);
      if (category === 'string' || category === 'date') return { ok: true, value: object.value };
      if (category === 'boolean') return readLiteral(object, 'boolean');
      return category === 'number' ? { ok: true, value: numberOf(object, false)! } : refused;
    }
  }
}

const isBag = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The declared type of a property, read by the record form's own reader (`declaredTypeOf`), or `any` for an undeclared one. */
function declaredTarget(meta: SpaceMeta, kind: OpKind, type: string | null, prop: string): Target {
  return declaredTypeOf(meta, kind, type, prop) ?? 'any';
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// The ledger: every quad of a group in exactly one place

class Ledger {
  readonly placed = new Set<Quad>();
  readonly reasons: ReasonEntry[] = [];
  readonly notTaken: NotTakenEntry[] = [];
  taken = 0;
  constructor(readonly group: readonly Quad[], readonly mode: ImportMode) {}

  private place(q: Quad): void {
    if (this.placed.has(q)) throw new Error('quads-to-ops placed one quad twice');
    this.placed.add(q);
  }
  take(q: Quad): void { this.place(q); this.taken++; }
  skip(q: Quad, why: NotTakenCode): void { this.place(q); this.notTaken.push({ quad: q, why, message: NOT_TAKEN[why] }); }
  /** Answers `quads` with a reason; `keepable`: the value can be kept in its plain form when the mode records the reason. Says whether it was kept. */
  reason(code: ImportReasonCode, quads: readonly Quad[], keepable = false, records?: readonly string[]): boolean {
    const open = quads.filter(q => !this.placed.has(q));
    if (open.length === 0) return false;
    open.forEach(q => this.place(q));
    const outcome = reasonOutcome(code, this.mode);
    const kept = keepable && outcome === 'recorded';
    this.reasons.push({ code, message: IMPORT_REASONS[code].message, outcome, kept, quads: open, ...(records ? { records: [...records] } : {}) });
    return kept;
  }
  open(quads: readonly Quad[]): Quad[] { return quads.filter(q => !this.placed.has(q)); }
  /** Every quad not yet placed, answered by one reason; `records`: the stored records the reason names. */
  rest(code: ImportReasonCode, records?: readonly string[]): void { this.reason(code, this.open(this.group), false, records); }
  skipRest(why: NotTakenCode): void { this.open(this.group).forEach(q => this.skip(q, why)); }
  result(ops: RecordOp[]): QuadsToOpsResult {
    const inReasons = this.reasons.reduce((n, r) => n + r.quads.length, 0);
    if (this.taken + this.notTaken.length + inReasons !== this.group.length) throw new Error('quads-to-ops left a quad of the group unaccounted for');
    return { ops, reasons: this.reasons, notTaken: this.notTaken, taken: this.taken };
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Ends of edges and links

type End = { ref: { kind: RefKind; id: string } } | { file: true } | { code: ImportReasonCode };

/** An edge's or a link's end: a record this space stores, or one the file describes (minted); a file this space does not hold is left out. */
function endOf(term: Term, ctx: QuadsToOpsContext): End {
  if (term.kind === 'blank') {
    const m = ctx.minted.get(termKey(term));
    return m && isRefKind(m.kind) ? { ref: { kind: m.kind, id: m.id } } : { code: 'edge-end-unknown' };
  }
  if (term.kind !== 'iri') return { code: 'object-not-a-plain-value' };
  const read = recordOfAddress(term.value, ctx.names);
  if (read.answer === 'record') {
    const stored = read.of === 'space' && ctx.stored.has(recordKey(read.kind, read.id));
    if (read.kind === 'file') return stored ? { ref: { kind: 'file', id: read.id } } : { file: true };
    if (stored && isRefKind(read.kind)) return { ref: { kind: read.kind, id: read.id } };
  } else if (read.answer !== 'foreign') {
    return { code: 'edge-end-unknown' };
  }
  // A record an earlier file brought, by the source address it keeps (Q-967), before an id minted for a subject of this file.
  const m = ctx.held?.get(term.value) ?? ctx.minted.get(term.value);
  return m && isRefKind(m.kind) ? { ref: { kind: m.kind, id: m.id } } : { code: 'edge-end-unknown' };
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// The translation of one group

export interface Subject { term: IriTerm | BlankTerm; key: string; address: { of: 'space' | 'source'; kind: RecordKind; id: string } | null }
/** A type statement read as a candidate for the record's type: the quad, the types that own its class, and whether the schema or only the vocabulary names it. */
export interface TypeCandidate { quad: Quad; owners: TermOwner[]; how: 'schema' | 'vocabulary' }
/** The kind and type a subject's types settle, and the type quads that settle them: taken by the caller only once the record is read. */
interface Decided { kind: RecordKind | null; type: string | null | undefined; settling: Quad[]; leftOut: number }

/**
 * What one `rdf:type` object says of its subject: no address (a blank class or a literal), a kind marker of the record form, the untyped
 * entity's class, a class derived from a field (a time node, an event) or the server's own (an agent), or a class address of the file.
 */
export type ClassReading =
  | { as: 'not-an-address' } | { as: 'marker'; kind: RecordKind } | { as: 'untyped' } | { as: 'derived' } | { as: 'server-owned' } | { as: 'class'; iri: string };

/**
 * The one reader of a subject's `rdf:type` objects: the translation decides a subject's kind and type by it ({@link decideKind}), and the
 * schema inference (`schema-from-data.ts`) reads which classes a subject is typed with by it, so the two never disagree about which classes
 * are a file's own and which the record form or the server owns.
 */
export function classOfType(object: Term): ClassReading {
  if (object.kind !== 'iri') return { as: 'not-an-address' };
  const kind = Object.hasOwn(KIND_CLASSES, object.value) ? KIND_CLASSES[object.value] : undefined;
  if (kind !== undefined) return { as: 'marker', kind };
  if (object.value === UNTYPED) return { as: 'untyped' };
  if (DERIVED_CLASSES.has(object.value)) return { as: 'derived' };
  if (object.value === AGENT_CLASS) return { as: 'server-owned' };
  return { as: 'class', iri: object.value };
}

/**
 * The class a type statement names, as the term of the space (or of a source) it reads as: its owners and how it was read. `null` for an object that
 * is no class address of a term. The one resolution of a class statement to the types that own it, for the translation ({@link typeCandidateOf}) and
 * for the Update's reading of what it states (`subject-changes.ts`).
 */
export function classTermOf(object: Term, names: AddressNames): { owners: readonly TermOwner[]; how: 'schema' | 'vocabulary' } | null {
  const read = classOfType(object);
  const t = read.as === 'class' ? termOfIri(read.iri, names) : null;
  return t?.answer === 'term' ? { owners: t.owners, how: t.how } : null;
}

/** The candidate a type statement is for the record's type: the untyped entity's class, or a class term none of whose owners is a property; else `null`. */
export function typeCandidateOf(q: Quad, names: AddressNames): TypeCandidate | null {
  if (classOfType(q.object).as === 'untyped') return { quad: q, owners: [{ kind: 'entity', type: null }], how: 'schema' };
  const term = classTermOf(q.object, names);
  return term !== null && term.owners.every(w => w.prop === undefined) ? { quad: q, owners: [...term.owners], how: term.how } : null;
}

/**
 * The types of `kind` that `candidates` name, in the order the translator takes them (the type the schema declares wins over one only the vocabulary
 * reads; among equals, the first address in code-unit order): the first is the record's type. The quads of a candidate that names no one type of the
 * kind (a term shared by several) are `unsettled`. The ONE rule of which type a record has among the types stated for it: the translation decides by
 * it ({@link decideKind}) and so does an Update (`typeDecidedBy`), so what an Update reads at the new type's addresses is read at the type the import
 * would give the record.
 */
export function resolveTypes(candidates: readonly TypeCandidate[], kind: RecordKind): { resolved: Array<{ quad: Quad; type: string | null; how: 'schema' | 'vocabulary' }>; unsettled: Quad[] } {
  const owned = candidates.map(c => ({ c, mine: c.owners.filter(w => w.kind === kind) }));
  const order = (r: { quad: Quad; how: string }): string => `${r.how === 'schema' ? 0 : 1}${r.quad.object.kind === 'iri' ? r.quad.object.value : ''}`;
  const resolved = owned.filter(o => o.mine.length === 1).map(o => ({ quad: o.c.quad, type: o.mine[0]!.type, how: o.c.how }));
  return { resolved: resolved.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0)), unsettled: owned.filter(o => o.mine.length !== 1).map(o => o.c.quad) };
}

/** The type of a `kind` record that the type statements `types` give it, as {@link decideKind} decides it: `undefined` when none names a type of the kind. */
export function typeDecidedBy(types: readonly Quad[], kind: RecordKind, names: AddressNames): string | null | undefined {
  return resolveTypes(types.flatMap(q => typeCandidateOf(q, names) ?? []), kind).resolved[0]?.type;
}

/** Reads the subject's types: its kind and type, or answers the group (two kinds, a contradiction) and says so with `null`. */
function decideKind(L: Ledger, subject: Subject, types: readonly Quad[], statesStatement: boolean, ctx: QuadsToOpsContext): Decided | null {
  const markers = new Set<RecordKind>();
  const markerQuads: Quad[] = [];
  const candidates: TypeCandidate[] = [];
  let leftOut = 0;
  for (const q of types) {
    const read = classOfType(q.object);
    if (read.as === 'not-an-address') { L.reason('class-without-term', [q]); continue; }
    if (read.as === 'marker') { markers.add(read.kind); markerQuads.push(q); continue; }
    if (read.as === 'derived') { L.skip(q, 'derived'); continue; }
    if (read.as === 'server-owned') { L.skip(q, 'server-owned'); continue; }
    const candidate = typeCandidateOf(q, ctx.names);
    if (candidate !== null) candidates.push(candidate);
    else if (read.as === 'class' && ctx.leaveOut?.has(leaveOutClassKey(read.iri))) { L.skip(q, 'not-inferred'); leftOut += 1; }
    else L.reason('class-without-term', [q]);
  }
  if (statesStatement) markers.add('edge');
  const addressKind = subject.address?.kind;
  const kinds = new Set(markers);
  if (addressKind !== undefined) kinds.add(addressKind);
  for (const c of candidates) {
    const ownerKinds = new Set(c.owners.map(w => w.kind));
    if (ownerKinds.size === 1 && (kinds.size === 0 || ![...kinds].some(k => ownerKinds.has(k)))) kinds.add([...ownerKinds][0]!);
  }
  if (kinds.size > 1) {
    L.rest(addressKind !== undefined && [...kinds].some(k => k !== addressKind) ? 'contradicting-kind' : 'types-of-two-kinds');
    return null;
  }
  const kind = kinds.size === 1 ? [...kinds][0]! : null;
  const settling = [...markerQuads];
  if (kind === null) {
    candidates.forEach(c => L.reason('shared-term-unsettled', [c.quad]));
    return { kind, type: undefined, settling, leftOut };
  }
  const { resolved, unsettled } = resolveTypes(candidates, kind);
  unsettled.forEach(q => L.reason('shared-term-unsettled', [q]));
  const first = resolved[0];
  for (const r of resolved) {
    if (r.type === first!.type) settling.push(r.quad);
    else L.reason('several-types-of-one-kind', [r.quad]);
  }
  return { kind, type: first === undefined ? undefined : first.type, settling, leftOut };
}

/** The values a field or property takes from its quads, with the reasons the rest earn. */
function readValues(L: Ledger, quads: readonly Quad[], target: Target, multi: boolean, keepable: boolean): PropertyValue[] {
  if (!multi && distinctObjects(quads) > 1) { L.reason('several-values', quads); return []; }
  const values: PropertyValue[] = [];
  for (const q of quads) {
    const read = readLiteral(q.object, target);
    if (read.ok) { L.take(q); values.push(read.value); continue; }
    const kept = L.reason(read.code, [q], keepable && read.lexical !== undefined);
    if (kept && read.lexical !== undefined) values.push(read.lexical);
  }
  return multi ? values : values.slice(0, 1);
}

/**
 * The plain properties of a record, each from the statements at the addresses it states it at. One property at several addresses (an inherited one,
 * written at each namer's): one value is the property, and one address alone is enough; two values at two addresses are no choice the import makes
 * (`inherited-values-differ`).
 */
function readPlainProperties(
  L: Ledger, kind: OpKind, type: string | null | undefined, plain: ReadonlyMap<string, readonly (readonly Quad[])[]>, ctx: QuadsToOpsContext, properties: Properties,
): void {
  for (const [prop, byAddress] of plain) {
    const all = byAddress.flat();
    if (byAddress.length > 1 && byAddress.every(qs => distinctObjects(qs) === 1) && distinctObjects(all) > 1) { L.reason('inherited-values-differ', all); continue; }
    const values = readValues(L, all, declaredTarget(ctx.meta, kind, type ?? null, prop), false, true);
    if (values[0] !== undefined) properties[prop] = values[0];
  }
}

/** The writable fields and properties the group's statements give a record of `kind` and `type`. */
function readFields(
  L: Ledger, kind: OpKind, type: string | null | undefined, quads: readonly Quad[], ctx: QuadsToOpsContext,
  sources: { stored: readonly string[]; room: number; self?: string | undefined } = { stored: [], room: MAX_SOURCE_ADDRESSES },
): { fields: Record<string, unknown>; properties: Properties; tags: string[]; sameAs: string[] } {
  const byPredicate = new Map<string, Quad[]>();
  for (const q of quads) {
    const list = byPredicate.get(q.predicate.value);
    if (list === undefined) byPredicate.set(q.predicate.value, [q]); else list.push(q);
  }
  const fields: Record<string, unknown> = {};
  const properties: Properties = {};
  const tags: string[] = [];
  const recurrence: Recurrence = {};
  const sameAs: string[] = [];
  const typeSchema = typeof type === 'string' ? typeSchemaOf(ctx.meta, kind, type) as MarkedTypeSchema | undefined : undefined;
  const readers: MarkReaders = { isPlain, numberOf: l => numberOf(l, false), readRest: (prop, qs) => readValues(L, qs, declaredTarget(ctx.meta, kind, type ?? null, prop), false, true)[0] };
  /** The statements of each marked property (by its name), its own predicate's and its old-form companions' (Q-1001, design Q8). */
  const marked = new Map<string, MarkedEntry[]>();
  /** The statements of each property with no mark that carry a tag or a unit (design Q2), by property. */
  const unmarked = new Map<string, Quad[][]>();
  /** The statements of each plain property, by the address they state it at. */
  const plain = new Map<string, Quad[][]>();
  for (const [p, qs] of byPredicate) {
    if (p === OWL_SAME_AS) { sameAs.push(...readSourceAddresses(L, qs, ctx, sources)); continue; }
    const role = predicateRole(p, kind);
    if (role === 'server-owned' || role === 'derived') { qs.forEach(q => L.skip(q, role)); continue; }
    const spec = role === 'field' ? FIELDS[kind][p] : undefined;
    if (spec !== undefined) {
      const values = readValues(L, qs, spec.target, spec.multi === true, spec.target === 'string');
      if (spec.field === 'tags') tags.push(...values.filter((v): v is string => typeof v === 'string'));
      else if (spec.part !== undefined && values[0] !== undefined) Object.assign(recurrence, { [spec.part]: values[0] });
      else if (values[0] !== undefined) fields[spec.field] = values[0];
      continue;
    }
    if (typeof type === 'string' && ctx.leaveOut?.has(leaveOutKey(kind, type, p))) { qs.forEach(q => L.skip(q, 'not-inferred')); continue; }
    const t = termOfIri(p, ctx.names);
    if (t.answer === 'term' && t.owners.some(w => w.prop !== undefined)) {
      // A property of this record's type: its own, or one it inherits, at any address its record writes it at (each namer's, `property-home.ts`).
      // The space's own schema names the type among the owners of every such address; an address under a source's vocabulary is read by its
      // spelling alone and names the namer, which the type holds the property from. An untyped record's type is null and owns its properties:
      // only a type not yet read (undefined) owns nothing.
      const holds = (w: TermOwner): boolean => w.prop !== undefined && w.kind === kind && type !== undefined
        && (w.type === type || (type !== null && w.type !== null && namersOfProperty(ctx.meta, kind, type, w.prop).includes(w.type)));
      const mine = [...new Map(t.owners.filter(holds).map(w => [w.prop, w] as const)).values()];
      if (mine.length !== 1) { L.reason(t.owners.length > 1 ? 'shared-term-unsettled' : 'property-of-another-type', qs); continue; }
      const prop = mine[0]!.prop!;
      const companion = typeSchema === undefined ? undefined : companionOf(prop, typeSchema);
      const base = companion === undefined || companion.kind === 'refused' ? undefined : companion.property;
      if (base !== undefined && markOf(typeSchema, base) !== undefined) {
        (marked.get(base) ?? marked.set(base, []).get(base)!).push({ key: prop, quads: qs, ...(companion?.kind === 'language' ? { tag: companion.tag } : {}) });
        continue;
      }
      if (qs.some(q => ['tagged', 'ucum'].includes(shapeOfValue(q.object, readers)))) {
        (unmarked.get(prop) ?? unmarked.set(prop, []).get(prop)!).push(qs);
        continue;
      }
      (plain.get(prop) ?? plain.set(prop, []).get(prop)!).push(qs);
      continue;
    }
    L.reason(t.answer === 'mapper-predicate' || t.answer === 'product' ? 'field-not-of-this-kind' : 'predicate-without-term', qs);
  }
  // A property one address of which carries a tag or a unit is read as such at every address (R5-2): its statements at the other addresses go with it,
  // so values that differ between the addresses are told apart there (R6-3), and never read apart and then replaced with no word.
  for (const [prop, byAddress] of plain) if (unmarked.has(prop)) { unmarked.get(prop)!.push(...byAddress); plain.delete(prop); }
  readPlainProperties(L, kind, type, plain, ctx, properties);
  for (const [base, entries] of marked) readMarked(L, readers, base, markOf(typeSchema, base)!, entries, properties);
  for (const [prop, byAddress] of unmarked) readUnmarked(L, readers, prop, byAddress, properties);
  if (Object.keys(recurrence).length > 0) fields['recurrence'] = recurrence;
  return { fields, properties, tags, sameAs };
}

/**
 * What a subject's record stands at before its `owl:sameAs` statements are read (Q-967): the source addresses it holds, how many more they may add (its
 * own new address counted first) and the id its record has (a converge's stored id, else the id minted for it).
 */
function standingOfSources(kind: OpKind, subject: Subject, foreign: boolean, ctx: QuadsToOpsContext): { stored: string[]; room: number; self: string | undefined } {
  const doc = subject.address?.of === 'space' ? ctx.stored.get(recordKey(kind, subject.address.id))?.doc : undefined;
  const stored = storedSourceAddresses(doc);
  const own = foreign && subject.term.kind === 'iri' && ctx.sourceAddressRefusal?.(subject.key) === null && !stored.includes(subject.key) ? 1 : 0;
  // The id the subject's record has (`finishRecordOp`'s own rule): the stored one it converges onto, else the id minted for it.
  const self = doc !== undefined && subject.address?.of === 'space' ? subject.address.id : ctx.minted.get(subject.key)?.id;
  return { stored, room: Math.max(0, MAX_SOURCE_ADDRESSES - stored.length - own), self };
}

/**
 * The source addresses an operation leaves its record with (Q-967): the stored ones (a converge's), the subject's own address when it is a foreign
 * one, and the `owl:sameAs` values the subject states; at most {@link MAX_SOURCE_ADDRESSES}, a further one recorded and not kept. `undefined`
 * when the caller asks for none, or when the record holds none and gains none (no empty field is written onto a record that never had one).
 */
function sourceAddressesOf(op: RecordOp, subject: Subject, foreign: boolean, stated: readonly string[], ctx: QuadsToOpsContext): string[] | undefined {
  if (ctx.sourceAddressRefusal === undefined) return undefined;
  const storedDoc = op.op === 'converge' ? ctx.stored.get(recordKey(op.kind, op.id))?.doc : undefined;
  const stored = storedSourceAddresses(storedDoc);
  // A subject under another space's base here (that space's own export) is that record's identity there: not kept, and no reason, for the
  // file stated no source address. An `owl:sameAs` naming such an address is a statement, and is answered (`readFields`).
  const own = foreign && subject.term.kind === 'iri' && ctx.sourceAddressRefusal(subject.key) === null ? [subject.key] : [];
  // The stated values were held to the room by `readFields` (a further one is answered `source-addresses-over-bound`); the subject's own address
  // takes a place only while one is free, as `standingOfSources` counted it.
  const all = unionOfAddresses(stored, stored.length < MAX_SOURCE_ADDRESSES ? own : [], stated);
  if (all.length === 0 && (storedDoc === undefined || storedDoc['sourceAddresses'] === undefined)) return undefined;
  return all;
}

const sortedUnion = (...lists: readonly (readonly unknown[] | undefined)[]): string[] =>
  [...new Set(lists.flatMap(l => (l ?? []).filter((v): v is string => typeof v === 'string')))].sort();

/** The field a record's `rdfs:label` is read into, per kind that has one. */
const NAME_FIELD: Partial<Record<OpKind, 'name' | 'title'>> = { entity: 'name', chrono: 'title' };
const RDFS_LABEL = std('rdfs', 'label');

/**
 * A new entity or chrono entry whose subject states no `rdfs:label` is named by its address's local name (Q-759): the schema reader's own
 * rule for a term without a label (`localPart`), so a schema-less file of typed addresses lands in a strict space and is not refused 30 000
 * records at a time for a name it never meant to give. A subject that states a label keeps whatever the label's reading answered (a
 * refused label stays refused), a blank node has no address to name it by, and a converge keeps the stored name (the caller asks only for a
 * new record).
 *
 * The name is the local name trimmed. A local name that is empty after trimming, or holds a control character (`%0A`, `%00`), is no name:
 * nothing is set and `false` is answered, so the caller marks the record and the report names the address as the cause. `true` otherwise,
 * also when the subject is not one this names (no name field, a label stated, a blank node).
 */
function nameByAddress(kind: OpKind, subject: Subject, data: readonly Quad[], fields: Record<string, unknown>): boolean {
  const field = NAME_FIELD[kind];
  if (field === undefined || fields[field] !== undefined || subject.term.kind !== 'iri') return true;
  if (data.some(q => q.predicate.value === RDFS_LABEL)) return true;
  const local = localPart(subject.term.value).trim();
  if (local === '' || /\p{Cc}/u.test(local)) return false;
  fields[field] = local;
  return true;
}

/** The operation of a record: insert under the minted id, or converge onto the stored one with every unstated field as stored. */
function finishRecordOp(kind: OpKind, subject: Subject, graph: string | null, read: { fields: Record<string, unknown>; properties: Properties; tags: string[] }, links: Links, ctx: QuadsToOpsContext): RecordOp {
  const storedKey = subject.address?.of === 'space' ? recordKey(kind, subject.address.id) : null;
  const stored = storedKey === null ? undefined : ctx.stored.get(storedKey);
  let id: string;
  const fields: Record<string, unknown> = { ...read.fields };
  let tags = sortedUnion(read.tags);
  let properties: Properties = { ...read.properties };
  const allLinks: Links = {};
  if (stored !== undefined && subject.address !== null) {
    id = subject.address.id;
    const doc = stored.doc;
    for (const f of WRITABLE[kind]) if (!(f in fields) && doc[f] !== undefined && doc[f] !== null) fields[f] = doc[f];
    if (kind === 'chrono' && isBag(doc['recurrence'])) fields['recurrence'] = { ...doc['recurrence'], ...(isBag(fields['recurrence']) ? fields['recurrence'] : {}) };
    tags = sortedUnion(Array.isArray(doc['tags']) ? doc['tags'] : [], read.tags);
    const typeName = kind === 'edge' ? fields['label'] : fields['type'];
    properties = convergedProperties(typeof typeName === 'string' ? typeSchemaOf(ctx.meta, kind, typeName) as MarkedTypeSchema | undefined : undefined, isBag(doc['properties']) ? doc['properties'] as Properties : {}, read.properties);
    for (const [k, ids] of Object.entries(stored.links ?? {})) if (isRefKind(k) && ids && ids.length > 0) allLinks[k] = [...ids];
  } else {
    const minted = ctx.minted.get(subject.key);
    if (minted === undefined || minted.kind !== kind) throw new TypeError(`quads-to-ops: no id was minted for this new ${kind} (correlation key missing or minted as another kind)`);
    id = minted.id;
  }
  for (const [k, ids] of Object.entries(links)) if (isRefKind(k) && ids) allLinks[k] = sortedUnion(allLinks[k], ids);
  const common = { op: stored !== undefined ? 'converge' as const : 'insert' as const, id, correlation: subject.key, graph };
  const body = { ...fields, tags, properties };
  if (kind === 'entity') return { ...common, kind, fields: body as unknown as EntityFields };
  if (kind === 'fact') return { ...common, kind, fields: body as unknown as FactFields, links: allLinks };
  if (kind === 'chrono') return { ...common, kind, fields: body as unknown as ChronoFields, links: allLinks };
  return { ...common, kind, fields: body as unknown as EdgeFields };
}

/** The triple an edge's details state: one `rdf:reifies` of a triple term, or one each of `rdf:subject`, `rdf:predicate`, `rdf:object`. */
function statementOf(L: Ledger, quads: readonly Quad[]): { s: IriTerm | BlankTerm; p: IriTerm; o: Term } | null {
  const of = (p: string): Quad[] => quads.filter(q => q.predicate.value === p);
  const reifies = of(RDF_REIFIES);
  if (reifies.length > 1) { L.reason('several-values', reifies); return null; }
  const r = reifies[0];
  if (r !== undefined) {
    if (r.object.kind !== 'triple') { L.reason('object-not-a-plain-value', [r]); return null; }
    return { s: r.object.subject, p: r.object.predicate, o: r.object.object };
  }
  const [s, p, o] = [of(RDF_SUBJECT), of(RDF_PREDICATE), of(RDF_OBJECT)];
  if (s.length > 1 || p.length > 1 || o.length > 1) { L.reason('several-values', [...s, ...p, ...o]); return null; }
  const [s0, p0, o0] = [s[0]?.object, p[0]?.object, o[0]?.object];
  if (s0 === undefined || p0 === undefined || o0 === undefined) return null;
  if (!isEdgeObject(s0) || p0.kind !== 'iri') { L.reason('object-not-a-plain-value', [s[0]!, p[0]!]); return null; }
  return { s: s0, p: p0, o: o0 };
}

/** The edge an edge's details state (its reifier's group). */
function edgeOp(L: Ledger, subject: Subject, graph: string | null, classLabel: string | null | undefined, settling: readonly Quad[], quads: readonly Quad[], ctx: QuadsToOpsContext): RecordOp | null {
  const st = statementOf(L, quads.filter(q => STATEMENT_PARTS.has(q.predicate.value)));
  if (st === null) { L.rest('edge-without-statement'); return null; }
  const label = edgeLabelOf(spokenOf({ subject: st.s, predicate: st.p, object: st.o }), ctx.names);
  if (label === null) { L.rest('predicate-without-term'); return null; }
  if (label === 'shared') { L.rest('shared-term-unsettled'); return null; }
  if (classLabel !== undefined && classLabel !== label) { L.rest('contradicting-kind'); return null; }
  if (!isEdgeObject(st.o)) { L.rest('object-not-a-plain-value'); return null; }
  if (!ctx.asserted.has(tripletKey(st.s, st.p, st.o))) { L.rest('annotation-on-unasserted-triple'); return null; }
  const from = endOf(st.s, ctx);
  const to = endOf(st.o, ctx);
  if ('file' in from || 'file' in to) { L.skipRest('file'); return null; }
  if ('code' in from) { L.rest(from.code); return null; }
  if ('code' in to) { L.rest(to.code); return null; }
  // An edge's address names ONE stored edge, and the planner keys an edge by its triplet: a statement of other ends or another label would
  // converge onto the address and write a NEW edge carrying the stored one's values (review F3). The address and the statement must agree.
  const addressed = (subject.address?.of === 'space' ? ctx.stored.get(recordKey('edge', subject.address.id))?.doc : undefined) as
    { from?: unknown; to?: unknown; label?: unknown; fromKind?: unknown; toKind?: unknown } | undefined;
  // (A stored edge always states its ends; a context row that does not is a partial one and there is nothing to compare it with.)
  // The statement may spell the stored edge from the other end (a symmetric label) or under its inverse name: that is the edge, not another one.
  if (addressed?.from !== undefined && !statesStoredEdge(ctx.meta, addressed, { from: from.ref.id, to: to.ref.id, label })) {
    L.rest('contradicting-kind');
    return null;
  }
  [...settling, ...quads.filter(q => STATEMENT_PARTS.has(q.predicate.value))].forEach(q => L.take(q));
  const foreign = subject.term.kind === 'iri' && (subject.address === null || subject.address.of === 'source');
  const read = readFields(L, 'edge', label, L.open(quads), ctx, standingOfSources('edge', subject, foreign, ctx));
  // The planner finds an edge by the triplet of the operation, and one relationship can be stored as two rows (06h, "Rows stored before the declaration"): a
  // statement at a row's address in another spelling would be found at the OTHER row. The operation of an addressed statement that agrees with the stored
  // edge (`statesStoredEdge`) is that edge's own ends and label, so its triplet finds the addressed row (M11-1). The statement's label read its details above.
  read.fields = { ...read.fields, ...(addressed?.from !== undefined ? endsOfStoredEdge(addressed) : { from: from.ref.id, fromKind: from.ref.kind, to: to.ref.id, toKind: to.ref.kind, label }) };
  const finished = finishRecordOp('edge', subject, graph, read, {}, ctx);
  const sources = sourceAddressesOf(finished, subject, foreign, read.sameAs, ctx);
  return sources === undefined ? finished : { ...finished, sourceAddresses: sources };
}

/**
 * The edges and links a subject asserts (`<subject> <label> <to>`, `<subject> dcterms:references <to>`). An asserted triple a reifier
 * names is carried by that reifier's operation; one no reifier names is an edge of its own, without details.
 */
function relations(L: Ledger, from: End, fromKind: OpKind | null, graph: string | null, edgeQuads: readonly Quad[], linkQuads: readonly Quad[], ctx: QuadsToOpsContext): { ops: RecordOp[]; links: Links } {
  const ops: RecordOp[] = [];
  const links: Links = {};
  for (const q of edgeQuads) {
    const label = edgeLabelOf(spokenOf(q), ctx.names)!;
    if (label === 'shared') { L.reason('shared-term-unsettled', [q]); continue; }
    if (!isEdgeObject(q.object)) { L.reason('object-not-a-plain-value', [q]); continue; }
    const to = endOf(q.object, ctx);
    if ('file' in to) { L.skip(q, 'file'); continue; }
    if (ctx.reified.has(tripletKey(q.subject, q.predicate, q.object))) { L.take(q); continue; }
    if ('code' in to) { L.reason(to.code, [q]); continue; }
    if (!('ref' in from)) { L.reason('file' in from ? 'edge-end-unknown' : from.code, [q]); continue; }
    const key = tripletKey(q.subject, q.predicate, q.object);
    const minted = ctx.minted.get(key);
    if (minted === undefined || minted.kind !== 'edge') throw new TypeError('quads-to-ops: no id was minted for an edge without details (its triplet key)');
    L.take(q);
    ops.push({
      op: 'insert', kind: 'edge', id: minted.id, correlation: key, graph,
      fields: { from: from.ref.id, fromKind: from.ref.kind, to: to.ref.id, toKind: to.ref.kind, label, tags: [], properties: {} },
    });
  }
  for (const q of linkQuads) {
    const to = endOf(q.object, ctx);
    if ('file' in to) { L.skip(q, 'file'); continue; }
    if ('code' in to) { L.reason(to.code, [q]); continue; }
    if (fromKind === null) { L.reason('ref' in from ? 'link-has-no-class' : 'edge-end-unknown', [q]); continue; }
    if (!(LINKS_HELD[fromKind] ?? []).includes(to.ref.kind)) { L.reason('link-has-no-class', [q]); continue; }
    L.take(q);
    (links[to.ref.kind] ??= []).push(to.ref.id);
  }
  return { ops, links };
}

/** Do a statement's two ends resolve to one record (the subject's own address, or an address it holds)? */
function endsOnItself(subject: IriTerm | BlankTerm, object: Term, ctx: QuadsToOpsContext): boolean {
  if (object.kind !== 'iri' && object.kind !== 'blank') return false;
  const from = endOf(subject, ctx);
  const to = endOf(object, ctx);
  return 'ref' in from && 'ref' in to && from.ref.kind === to.ref.kind && from.ref.id === to.ref.id;
}

/** Is the group the export's description: its report node, a left-out node of it, or the data graph speaking of itself? */
function isDescription(own: readonly Quad[], subject: Subject, names: AddressNames): boolean {
  if (subject.term.kind === 'iri') {
    const read = recordOfAddress(subject.term.value, names);
    if (read.answer === 'other' && read.what === 'graph') return true;
  }
  if (own.some(q => q.predicate.value === RDF_TYPE && q.object.kind === 'iri' && q.object.value === REPORT_CLASS)) return true;
  return own.every(q => REPORT_PREDICATES.has(q.predicate.value));
}

/** A group's subject as the translation reads it, or why it states no record of its own before its types are read. */
export type SubjectRead =
  | { read: 'empty' }
  | { read: 'left-out'; why: 'export-description' | 'server-owned' }
  | { read: 'refused'; why: 'not-an-address-the-export-writes' | 'blank-node-subject' }
  | { read: 'subject'; subject: Subject; own: Quad[]; statesStatement: boolean; types: Quad[] };

/**
 * The one reader of a group's subject: its own statements (those of the nodes that hang on it are not its own), whether it is the export's
 * description, a server-owned node, an address the export never writes, a blank subject the import does not mint, or a subject with its
 * address, its statement parts and its types. The translation, the kind pass ({@link recordKindOfGroup}) and the schema inference
 * (`schema-from-data.ts`) read subjects through it, so the three skip and keep the same subjects.
 */
export function readSubject(group: readonly Quad[], key: string, names: AddressNames, blankNodes: 'refuse' | 'mint'): SubjectRead {
  const own = group.filter(q => termKey(q.subject) === key);
  const first = own[0];
  if (first === undefined) return { read: 'empty' };
  const subject: Subject = { term: first.subject, key, address: null };
  if (isDescription(own, subject, names)) return { read: 'left-out', why: 'export-description' };
  if (first.subject.kind === 'iri') {
    const read = recordOfAddress(first.subject.value, names);
    if (read.answer === 'other') return { read: 'left-out', why: 'server-owned' };
    if (read.answer === 'refused') return { read: 'refused', why: 'not-an-address-the-export-writes' };
    if (read.answer === 'record') subject.address = { of: read.of, kind: read.kind, id: read.id };
  }
  const statesStatement = own.some(q => STATEMENT_PARTS.has(q.predicate.value));
  if (first.subject.kind === 'blank' && !statesStatement && blankNodes !== 'mint') return { read: 'refused', why: 'blank-node-subject' };
  return { read: 'subject', subject, own, statesStatement, types: own.filter(q => q.predicate.value === RDF_TYPE) };
}

function translate(L: Ledger, group: readonly Quad[], key: string, graph: string | null, ctx: QuadsToOpsContext): RecordOp[] {
  group.filter(q => termKey(q.subject) !== key).forEach(q => L.skip(q, 'derived'));
  const at = readSubject(group, key, ctx.names, ctx.blankNodes);
  if (at.read === 'empty') return [];
  if (at.read === 'left-out') { L.skipRest(at.why); return []; }
  if (at.read === 'refused') { L.rest(at.why); return []; }
  const { subject, own, statesStatement, types } = at;
  const first = own[0]!;
  // A subject whose address the file gives and no record of this space is named by (Q-967): its source address, which a record may already hold.
  const foreign = subject.term.kind === 'iri' && (subject.address === null || subject.address.of === 'source');
  if (foreign) {
    const clash = ctx.clashes?.get(key);
    if (clash) { L.rest(clash.code, clash.records); return []; }
    const holder = ctx.held?.get(key);
    if (holder) subject.address = { of: 'space', kind: holder.kind, id: holder.id };
  }
  const decided = decideKind(L, subject, types, statesStatement, ctx);
  if (decided === null) return [];
  const { kind, type, settling, leftOut } = decided;
  if (kind === 'file') { L.skipRest('file'); return []; }
  // A subject typed by a class the inference left out and by no class that settles a type has no record to be: it is left out whole.
  if (leftOut > 0 && type === undefined && kind !== 'edge') { L.skipRest('not-inferred'); return []; }
  if (kind === 'edge') {
    const op = edgeOp(L, subject, graph, type, settling, own.filter(q => q.predicate.value !== RDF_TYPE), ctx);
    return op === null ? [] : [op];
  }
  settling.forEach(q => L.take(q));
  const rest = L.open(own);
  // An `owl:sameAs` whose object lands on the subject's own record (a held address of it, A1) stays a source address, with that reading's answer.
  const edgeQuads = rest.filter(q => edgeLabelOf(spokenOf(q), ctx.names, () => endsOnItself(first.subject, q.object, ctx)) !== null);
  const linkQuads = rest.filter(q => q.predicate.value === REFERENCES);
  const data = rest.filter(q => !edgeQuads.includes(q) && !linkQuads.includes(q));
  if (kind === null) {
    data.filter(q => SERVER_OWNED.has(q.predicate.value)).forEach(q => L.skip(q, 'server-owned'));
    L.reason('no-kind', L.open(data));
    return relations(L, endOf(first.subject, ctx), null, graph, edgeQuads, linkQuads, ctx).ops;
  }
  const read = readFields(L, kind, type, data, ctx, standingOfSources(kind, subject, foreign, ctx));
  if (kind === 'entity' && type !== undefined) read.fields['type'] = type;
  else if (type !== undefined && type !== null) read.fields['type'] = type;
  const ownRef = (op: RecordOp): End => ({ ref: { kind, id: op.id } });
  // The record's id is known before its relations are read: a converge's stored id, or the id minted for its address.
  const probe = finishRecordOp(kind, subject, graph, { fields: {}, properties: {}, tags: [] }, {}, ctx);
  const nameless = probe.op === 'insert' && !nameByAddress(kind, subject, data, read.fields);
  const rel = relations(L, ownRef(probe), kind, graph, edgeQuads, linkQuads, ctx);
  const finished = finishRecordOp(kind, subject, graph, read, rel.links, ctx);
  const sources = sourceAddressesOf(finished, subject, foreign, read.sameAs, ctx);
  const op: RecordOp = sources === undefined ? finished : { ...finished, sourceAddresses: sources };
  return [nameless ? { ...op, addressGivesNoName: true } : op, ...rel.ops];
}

/**
 * The record kind a group's subject states, read exactly as {@link quadsToOps} reads it (its address, its types, a stated triple), or `null`
 * when the group states no record: the export's description, a server-owned node, a refused address, a blank subject the import does not
 * mint, two kinds. The importer asks it of every group before any is translated, to mint each new subject's id under the kind its
 * translation will check (a blank reifier is an edge's group, so its id is minted as an edge's). Pure.
 */
export function recordKindOfGroup(group: readonly Quad[], ctx: Pick<QuadsToOpsContext, 'names' | 'mode' | 'blankNodes'>): RecordKind | null {
  const head = group[0];
  if (head === undefined) return null;
  const key = groupSubjectOf(head.subject, ctx.names);
  const at = readSubject(group, key, ctx.names, ctx.blankNodes);
  if (at.read !== 'subject') return null;
  // Only the names are read on the way to a kind; the rest of a context is the translation's.
  const probe: QuadsToOpsContext = { ...ctx, meta: {}, stored: new Map(), minted: new Map(), asserted: new Set(), reified: new Set() };
  return decideKind(new Ledger(group, ctx.mode), at.subject, at.types, at.statesStatement, probe)?.kind ?? null;
}

/**
 * The record operations the quads of one subject state, with a reason for every quad that cannot be taken and the quads left out on
 * purpose. `group` holds every quad of one subject in one graph and the nodes that hang on it ({@link groupSubjectOf}); a group of two
 * graphs or two subjects throws, and so does a new record the caller minted no id for. Pure.
 */
export function quadsToOps(group: readonly Quad[], ctx: QuadsToOpsContext): QuadsToOpsResult {
  const L = new Ledger(group, ctx.mode);
  const head = group[0];
  if (head === undefined) return L.result([]);
  const graph = head.graph?.value ?? null;
  if (group.some(q => (q.graph?.value ?? null) !== graph)) throw new TypeError('quads-to-ops: a group holds the quads of one graph; this one mixes two');
  const key = groupSubjectOf(head.subject, ctx.names);
  if (group.some(q => groupSubjectOf(q.subject, ctx.names) !== key)) throw new TypeError('quads-to-ops: a group holds the quads of one subject and the nodes that hang on it; this one holds two subjects');
  return L.result(translate(L, group, key, graph, ctx));
}
