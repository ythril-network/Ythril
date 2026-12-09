/**
 * The RDF form of one record: a pure function from a stored document to quads, built from standard vocabularies (Q-749, design r4 section 5.2).
 *
 * ## What it prevents
 *
 * - **A record form built twice.** Every door and the schema graph ask this module; a second mapper would give one record two forms. It
 *   names everything through `term-iri.ts` and writes only declared `ythril:` terms (`ythrilIri` refuses an undeclared one).
 * - **Data read as links.** A property value is ONE plain literal on its property's address, never an IRI or a node, whatever the string looks
 *   like (a record id, a URL). Richer content is held as edges and links (decision record 23, owner 2026-11-18) and travels as what it is:
 *   an edge is the statement `<from> <term(label)> <to>` (several edges of one label are the one predicate several times, each with its own
 *   reifier, the record address of the edge, typed by its label's class `edgeClassIri` so the label's property shapes reach it alone), a link
 *   is `dcterms:references`, a nested thing is a record of its own reached by an edge.
 * - **A silent drop or a guess.** A property value that is a list or an object (only a direct database write can leave one), a value that
 *   does not fit its declared type, and a number that is no decimal give NO triple and are returned in `counts.skippedValues` as
 *   `{ recordId, kind, key, reason }`; the rest of the record is exported intact. `null` states nothing and is not counted. The mapper never
 *   throws on a stored value; it throws `rdf_not_enabled` only for a space that has RDF off.
 * - **A local-only field going out.** It reads only the fields of {@link RDF_READ_FIELDS} (also the export's cursor projection), so a vector,
 *   matched text, a write guard or an expiry stamp can never reach a triple. A fork row and a file that is no live file are left out whole.
 * - **Two members' exports of one space differing.** Properties and tags are sorted; the same record gives the same quads whatever the order of
 *   its keys.
 *
 * It sets no graph: the stream names the graph. A personal view's record keeps the address of its home space because the caller hands in the
 * home space's meta.
 */
import { companionOf, companionsOf, UCUM_CODE_MAX, type KnowledgeType, type SpaceMeta } from '@ythril-network/schema';
import { byCodePoint, SCHEMA_FINGERPRINT_FIELD } from '@ythril-network/schema/internal';
import { isRefKind, type RefKind } from '../config/types-knowledge.js';
import { quantityInUsualUnit } from '../spaces/quantities-in-usual-unit.js';
import {
  declaredTypeOf, iri, literalForBoolean, literalForDecimal, literalForInteger, literalForTemporal, literalForValue, plain, stdIri, tagged, temporalKind, triple, typeSchemaOf, ucumLiteral,
  type EdgeDetails, type IriTerm, type LeftOutReason, type LiteralTerm, type Quad, type StandardPrefix, type Term, type TemporalKind,
} from './literals.js';
import { agentIri, edgeClassIri, graphIri, propertyTermIris, recordAddressable, recordIri, resolveTermIri, versionIri, type TermKind } from './term-iri.js';
import { ythrilIri } from './ythril-vocabulary.js';
import { writableSourceAddress } from './source-address-values.js';

/** The record kinds this module gives a form: the four knowledge types, a link and a file. */
export type RdfRecordKind = KnowledgeType | 'link' | 'file';

export type { EdgeDetails } from './literals.js';

export interface RecordTriplesOptions {
  edgeDetails: EdgeDetails;
  /**
   * The caller's memory of agents already stated in this export, keyed by (agent, label). A record states its agent's label only when the pair
   * is not in it, and adds it. Omitted: every record states its agent, so a record's form is self-contained.
   */
  agentsSeen?: Set<string>;
  /**
   * The record's era (Q-1002): the unit each of its unit-less quantities was written in, when that is not the usual unit now. Every caller reads
   * it through `record-era.ts`, one batched read per page, so the export and the triple index state one form; `NO_ERA` for a record with none.
   */
  era: Readonly<Record<string, string>>;
}

/** One value (or field) left out of a record's form, named so the operator can find and repair it. */
export interface SkippedValue {
  recordId: string;
  kind: RdfRecordKind;
  /** The property key, or the field name when a field of the record itself did not hold what it must. */
  key: string;
  reason: LeftOutReason;
}

export interface RecordTriplesCounts {
  skippedValues: SkippedValue[];
  /** Time values written as plain strings because they are no calendar date or time. */
  untypedTemporals: number;
}

/** Why a record has no form at all: a fork row, a row that is no live file, a record that cannot be given an address. */
export type LeftOutRecord = 'fork' | 'not-live' | 'unaddressable';

export interface RecordTriplesResult {
  quads: Quad[];
  counts: RecordTriplesCounts;
  leftOut?: LeftOutRecord;
}

const SHARED_FIELDS = ['_id', 'tags', 'description', 'author', 'createdAt', 'updatedAt', SCHEMA_FINGERPRINT_FIELD, 'superseded', 'forkOf', 'sourceAddresses'] as const;

/**
 * The fields the mapper reads, per record kind, and nothing else. Also the export's cursor projection. Includes the marks that exclude a
 * row (`forkOf`; `parentFileId`, `deletedAt`, `feedMarker`), so the exclusion holds even if a caller forgets the cursor's filter.
 */
export const RDF_READ_FIELDS: Readonly<Record<RdfRecordKind, readonly string[]>> = Object.freeze({
  entity: Object.freeze([...SHARED_FIELDS, 'name', 'type', 'properties']),
  fact: Object.freeze([...SHARED_FIELDS, 'fact', 'type', 'properties']),
  chrono: Object.freeze([...SHARED_FIELDS, 'title', 'type', 'startsAt', 'endsAt', 'status', 'confidence', 'properties', 'recurrence', 'contentRedacted']),
  edge: Object.freeze([...SHARED_FIELDS, 'from', 'to', 'fromKind', 'toKind', 'label', 'type', 'weight', 'properties']),
  link: Object.freeze(['_id', 'from', 'fromKind', 'to', 'toKind']),
  file: Object.freeze(['_id', 'path', 'description', 'tags', 'properties', 'createdAt', 'updatedAt', 'sizeBytes', 'sha256', 'parentFileId', 'deletedAt', 'feedMarker']),
});

/** Every kind a member's statements come from, in walk order: the one list the export's walk and the quad source's candidates are derived from. */
export const RDF_RECORD_KINDS: readonly RdfRecordKind[] = Object.freeze(['entity', 'fact', 'chrono', 'edge', 'link', 'file']);
/** The kinds that carry an author, so an agent's statements (the knowledge kinds). */
export const AUTHORED_RDF_KINDS: readonly RdfRecordKind[] = Object.freeze(['entity', 'fact', 'chrono', 'edge']);
const AUTHORED = AUTHORED_RDF_KINDS;
/** The kinds that carry the common fields (dates, keywords, description). */
const COMMON: readonly RdfRecordKind[] = Object.freeze(['entity', 'fact', 'chrono', 'edge', 'file']);
const std = (prefix: StandardPrefix, local: string): string => stdIri(prefix, local).value;

/**
 * The predicates this mapper writes on its own account (not a term of the space's schema or vocabulary), each with the record kinds whose
 * form writes it (bundle-271, Q-756, design §1.1). The quad source reads, for a pattern with one of these as its predicate, only these kinds:
 * a kind missing here is a statement the source never finds, which `the-mapper-predicate-table-matches-the-mapper.test.js` refuses (and a
 * kind listed that writes no such term, which only costs reads).
 */
export const RDF_MAPPER_PREDICATE_KINDS: Readonly<Record<string, readonly RdfRecordKind[]>> = Object.freeze({
  [std('rdf', 'type')]: COMMON,
  // An entity's name and a chrono entry's title, and the label of the agent every authored record states.
  [std('rdfs', 'label')]: AUTHORED,
  [std('dcterms', 'created')]: COMMON,
  [std('dcterms', 'modified')]: COMMON,
  [std('schema', 'keywords')]: COMMON,
  [std('schema', 'description')]: COMMON,
  [std('prov', 'wasAttributedTo')]: AUTHORED,
  [std('dcterms', 'conformsTo')]: AUTHORED,
  [ythrilIri('superseded')]: AUTHORED,
  // The addresses an imported record's subject had in its files (Q-967, `rdf/source-address.ts`).
  [std('owl', 'sameAs')]: AUTHORED,
  [std('schema', 'text')]: ['fact'],
  [std('time', 'hasBeginning')]: ['chrono'],
  [std('time', 'hasEnd')]: ['chrono'],
  [std('time', 'inXSDDateTimeStamp')]: ['chrono'],
  [std('time', 'inXSDDateTime')]: ['chrono'],
  [std('time', 'inXSDDate')]: ['chrono'],
  [std('schema', 'eventStatus')]: ['chrono'],
  [std('schema', 'startDate')]: ['chrono'],
  [std('schema', 'endDate')]: ['chrono'],
  [ythrilIri('status')]: ['chrono'],
  [ythrilIri('confidence')]: ['chrono'],
  [ythrilIri('recurrenceFreq')]: ['chrono'],
  [ythrilIri('recurrenceInterval')]: ['chrono'],
  [ythrilIri('recurrenceUntil')]: ['chrono'],
  [ythrilIri('contentRedacted')]: ['chrono'],
  [std('rdf', 'reifies')]: ['edge'],
  [std('rdf', 'subject')]: ['edge'],
  [std('rdf', 'predicate')]: ['edge'],
  [std('rdf', 'object')]: ['edge'],
  [ythrilIri('weight')]: ['edge'],
  [ythrilIri('edgeType')]: ['edge'],
  [std('dcterms', 'references')]: ['link'],
  [ythrilIri('path')]: ['file'],
  [ythrilIri('sizeBytes')]: ['file'],
  [std('schema', 'sha256')]: ['file'],
});

/** The classes this mapper types records with on its own account (`rdf:type` objects that are no term of the space), each with its kinds. */
export const RDF_MAPPER_CLASS_KINDS: Readonly<Record<string, readonly RdfRecordKind[]>> = Object.freeze({
  [ythrilIri('Entity')]: ['entity'],
  [ythrilIri('Untyped')]: ['entity'],
  [ythrilIri('Fact')]: ['fact'],
  [std('prov', 'Agent')]: AUTHORED,
  [std('time', 'Instant')]: ['chrono'],
  [std('time', 'Interval')]: ['chrono'],
  [std('schema', 'Event')]: ['chrono'],
  [std('rdf', 'Statement')]: ['edge'],
  [std('schema', 'MediaObject')]: ['file'],
});

/** How many left-out values an export names one by one; the rest are counted (design r4 section 5.2). */
export const SKIPPED_VALUES_NAMED_MAX = 100;

export interface SkippedSummary { count: number; named: SkippedValue[]; unnamed: number }

/** The export's tally of left-out values: the count of all of them, the first {@link SKIPPED_VALUES_NAMED_MAX} named, the rest counted. */
export function createSkippedLog(): { add(values: readonly SkippedValue[]): void; summary(): SkippedSummary } {
  let count = 0;
  const named: SkippedValue[] = [];
  return {
    add(values) {
      for (const v of values) {
        count++;
        if (named.length < SKIPPED_VALUES_NAMED_MAX) named.push(v);
      }
    },
    summary: () => ({ count, named: [...named], unnamed: count - named.length }),
  };
}

const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isBag = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

const TYPE = (): IriTerm => stdIri('rdf', 'type');
const CHRONO_INSTANT_PREDICATE: Record<TemporalKind, string> = { dateTimeStamp: 'inXSDDateTimeStamp', dateTime: 'inXSDDateTime', date: 'inXSDDate' };

/** The accumulator of one record: its quads, what it left out, the agents it states. */
class Form {
  readonly quads: Quad[] = [];
  readonly skipped: SkippedValue[] = [];
  untypedTemporals = 0;
  constructor(readonly meta: SpaceMeta, readonly kind: RdfRecordKind, readonly recordId: string, readonly opts: RecordTriplesOptions) {}

  add(subject: IriTerm, predicate: IriTerm, object: Term): void {
    this.quads.push({ subject, predicate, object });
  }
  skip(key: string, reason: LeftOutReason): void {
    this.skipped.push({ recordId: this.recordId, kind: this.kind, key, reason });
  }
  /** A time value as a literal; a string that is no calendar date or time stays plain and is counted. */
  temporal(value: string): LiteralTerm {
    const literal = literalForTemporal(value);
    if (literal.datatype === undefined) this.untypedTemporals++;
    return literal;
  }
  /** `subject predicate <text>` when `value` is a non-empty string; a value of another type is left out and named by its field. */
  text(subject: IriTerm, predicate: IriTerm, value: unknown, field: string): void {
    if (value === undefined || value === null || value === '') return;
    if (typeof value !== 'string') { this.skip(field, 'does-not-fit-its-declared-type'); return; }
    this.add(subject, predicate, plain(value));
  }
  /** A time field of the record itself. */
  time(subject: IriTerm, predicate: IriTerm, value: unknown, field: string): void {
    if (value === undefined || value === null || value === '') return;
    if (typeof value !== 'string') { this.skip(field, 'does-not-fit-its-declared-type'); return; }
    this.add(subject, predicate, this.temporal(value));
  }
  /** A number field of the record itself, as a decimal. */
  decimal(subject: IriTerm, predicate: IriTerm, value: unknown, field: string): void {
    if (value === undefined || value === null) return;
    const literal = typeof value === 'number' ? literalForDecimal(value) : null;
    if (literal === null) { this.skip(field, 'does-not-fit-its-declared-type'); return; }
    this.add(subject, predicate, literal);
  }

  /** dcterms:created / modified, keywords, description. */
  common(subject: IriTerm, d: Record<string, unknown>): void {
    this.time(subject, stdIri('dcterms', 'created'), d['createdAt'], 'createdAt');
    this.time(subject, stdIri('dcterms', 'modified'), d['updatedAt'], 'updatedAt');
    const tags = d['tags'];
    if (Array.isArray(tags)) {
      const words = [...new Set(tags.filter((t): t is string => typeof t === 'string'))].sort();
      for (const w of words) this.add(subject, stdIri('schema', 'keywords'), plain(w));
      if (words.length !== new Set(tags).size) this.skip('tags', 'not-a-plain-value');
    } else if (tags !== undefined && tags !== null) this.skip('tags', 'not-a-plain-value');
    this.text(subject, stdIri('schema', 'description'), d['description'], 'description');
  }

  /** The triples every knowledge record carries beside {@link common}: the author, the superseded mark, the schema version it conforms to. */
  knowledge(subject: IriTerm, d: Record<string, unknown>): void {
    this.common(subject, d);
    const author = d['author'];
    if (isBag(author) && isText(author['instanceId'])) {
      const id = author['instanceId'];
      const label = isText(author['instanceLabel']) ? author['instanceLabel'] : null;
      const agent = iri(agentIri(this.meta, id));
      this.add(subject, stdIri('prov', 'wasAttributedTo'), agent);
      // The type is stated once per agent id; each label once per (agent, label): one agent under two labels is one Agent with two labels.
      const seen = this.opts.agentsSeen;
      const typeKey = JSON.stringify([id]);
      if (!seen?.has(typeKey)) {
        seen?.add(typeKey);
        this.add(agent, TYPE(), stdIri('prov', 'Agent'));
      }
      const labelKey = JSON.stringify([id, label]);
      if (label !== null && !seen?.has(labelKey)) {
        seen?.add(labelKey);
        this.add(agent, stdIri('rdfs', 'label'), plain(label));
      }
    }
    if (d['superseded'] === true) this.add(subject, iri(ythrilIri('superseded')), literalForBoolean(true));
    // Each source address as `owl:sameAs`, sorted so two members write one form (Q-967). A value that is no text is no address.
    const sources = d['sourceAddresses'];
    if (Array.isArray(sources)) {
      // A stored value the writers cannot spell (a peer stored it: the door keeps whatever a peer sends of a hashed field) is left out and named, as every
      // value the writer cannot write is, and never stops the space's export (`writableSourceAddress`).
      for (const a of [...new Set(sources.filter(isText))].sort()) {
        if (writableSourceAddress(a)) this.add(subject, stdIri('owl', 'sameAs'), iri(a));
        else this.skip('sourceAddresses', 'not-a-plain-value');
      }
    }
    const stamp = d[SCHEMA_FINGERPRINT_FIELD];
    if (isText(stamp)) this.add(subject, stdIri('dcterms', 'conformsTo'), iri(versionIri(this.meta, stamp)));
  }

  /**
   * Each property as one literal on its term, typed by its declared type; what is no plain value or does not fit is left out and named. A
   * property its type marks (`carries`, Q-1000) is read through the naming rule (`companionsOf`): a property in several languages writes its
   * plain value and one tagged literal per language on its own term, a quantity its decimal in the usual unit and, when a unit is stored, a
   * `cdt:ucum` literal of the stored value. A companion key is never a predicate of its own; one the rule refuses is left out and named.
   */
  properties(subject: IriTerm, raw: unknown, termKind: TermKind, type: string | null): void {
    if (raw === undefined || raw === null) return;
    if (!isBag(raw)) { this.skip('properties', 'not-a-plain-value'); return; }
    const typeSchema = markedTypeOf(this.meta, termKind, type);
    const read = typeSchema === undefined ? undefined : companionsOf(raw, typeSchema);
    // Every address the property has for this type (each namer's along the hierarchy, `property-home.ts`): the record meets every shape that targets it.
    const terms = (key: string): IriTerm[] => propertyTermIris(this.meta, termKind, type, key).map(iri);
    // The keys are visited in code-point order, so two members' exports of one record agree whatever the order a store gave its keys.
    const entries = Object.entries(raw);
    entries.sort(([a], [b]) => byCodePoint(a, b));
    for (const [key, value] of entries) {
      if (value === null || value === undefined) continue;
      if (key === '') { this.skip(key, 'key-has-no-address'); continue; }
      const companion = typeSchema === undefined ? undefined : companionOf(key, typeSchema);
      if (companion?.kind === 'refused') { this.skip(key, 'companion-refused'); continue; }
      if (companion?.kind === 'unit') {
        // Written with its quantity; a unit with no number beside it has nothing to be written with, and is named, never lost.
        const base = raw[companion.property];
        if (typeof base !== 'number' || !Number.isFinite(base)) this.skip(key, 'companion-refused');
        continue;
      }
      if (companion?.kind === 'language') {
        const kept = read?.byProperty.get(companion.property)?.languages.get(companion.tag.language);
        if (kept?.key !== key) this.skip(key, 'language-repeated');
        else if (typeof value !== 'string') this.skip(key, 'does-not-fit-its-declared-type');
        else for (const t of terms(companion.property)) this.add(subject, t, tagged(value, companion.tag));
        continue;
      }
      const mark = typeSchema?.propertySchemas?.[key]?.carries;
      if (mark?.kind === 'quantity') { this.quantity(subject, terms(key), key, value, this.unitOf(read?.byProperty.get(key)?.unit, key), mark.unit); continue; }
      const outcome = literalForValue(value, declaredTypeOf(this.meta, termKind, type, key));
      if (outcome.kind === 'left-out') { this.skip(key, outcome.reason); continue; }
      if (outcome.kind === 'literal') for (const t of terms(key)) this.add(subject, t, outcome.literal);
    }
  }

  /**
   * The unit a quantity's value is in: its stored companion, else the unit of the record's era (Q-1002: a value written without a unit under an
   * earlier usual unit), else none (the usual unit now). A caller in plain JavaScript that hands no era reads none.
   */
  private unitOf(stored: { value: unknown } | undefined, key: string): unknown {
    if (stored !== undefined) return stored.value;
    const era = (this.opts as Partial<RecordTriplesOptions>).era;
    return era !== undefined && Object.hasOwn(era, key) ? era[key] : undefined;
  }

  /**
   * A quantity: its decimal in the usual unit (the one conversion, `quantityInUsualUnit`), and the stored value with its stored unit as a
   * `cdt:ucum` literal when a unit is stored. A unit that does not convert writes the UCUM literal alone and names the value; a unit that is
   * no code (not a string, holding a space, or longer than a UCUM code) writes nothing of it.
   */
  private quantity(subject: IriTerm, predicates: readonly IriTerm[], key: string, value: unknown, unit: unknown, usual: string): void {
    if (typeof value !== 'number' || !Number.isFinite(value)) { this.skip(key, 'does-not-fit-its-declared-type'); return; }
    const addEach = (object: Term): void => { for (const p of predicates) this.add(subject, p, object); };
    if (unit === undefined || unit === null) { addEach(literalForDecimal(value)!); return; }
    if (typeof unit !== 'string' || unit === '' || unit.length > UCUM_CODE_MAX || /\s/.test(unit)) { this.skip(key, 'unit-not-convertible'); return; }
    const converted = quantityInUsualUnit(value, unit, usual);
    if (converted === undefined) this.skip(key, 'unit-not-convertible');
    else addEach(literalForDecimal(converted)!);
    addEach(ucumLiteral(value, unit)!);
  }
}

/** The part of a type schema the marked properties are read from. */
type MarkedType = { propertySchemas?: Record<string, { carries?: { kind: 'languages' } | { kind: 'quantity'; unit: string } } | undefined> };

/** The type schema of `type` of `kind` when one of its properties carries a mark (own keys only), else `undefined`: an unmarked record keeps its form. */
function markedTypeOf(meta: SpaceMeta, kind: TermKind, type: string | null): MarkedType | undefined {
  if (type === null || kind === 'file') return undefined;
  const def = typeSchemaOf(meta, kind, type) as MarkedType | undefined;
  const props = def?.propertySchemas;
  if (!isBag(props)) return undefined;
  return Object.values(props).some(p => p?.carries?.kind === 'languages' || p?.carries?.kind === 'quantity') ? def : undefined;
}

const typeOf = (d: Record<string, unknown>): string | null => (isText(d['type']) ? d['type'] : null);
const fragmentOf = (subject: IriTerm, name: string): IriTerm => iri(`${subject.value}#${name}`);

function entityForm(f: Form, d: Record<string, unknown>, s: IriTerm): void {
  const type = typeOf(d);
  f.add(s, TYPE(), iri(ythrilIri('Entity')));
  f.add(s, TYPE(), iri(resolveTermIri(f.meta, 'entity', type)));
  f.text(s, stdIri('rdfs', 'label'), d['name'], 'name');
  f.knowledge(s, d);
  f.properties(s, d['properties'], 'entity', type);
}

function factForm(f: Form, d: Record<string, unknown>, s: IriTerm): void {
  const type = typeOf(d);
  f.add(s, TYPE(), iri(ythrilIri('Fact')));
  if (type !== null) f.add(s, TYPE(), iri(resolveTermIri(f.meta, 'fact', type)));
  f.text(s, stdIri('schema', 'text'), d['fact'], 'fact');
  f.knowledge(s, d);
  f.properties(s, d['properties'], 'fact', type);
}

/** The `time:` nodes of a chrono entry: an instant when it has no end, an interval of two instants when both ends are calendar times. */
function chronoTimes(f: Form, s: IriTerm, start: unknown, end: unknown): void {
  if (!isText(start)) return;
  const startKind = temporalKind(start);
  const instant = (node: IriTerm, value: string, kind: TemporalKind): void => {
    f.add(node, TYPE(), stdIri('time', 'Instant'));
    f.add(node, stdIri('time', CHRONO_INSTANT_PREDICATE[kind]), literalForTemporal(value));
  };
  if (startKind === null) return;
  if (end === undefined || end === null || end === '') { instant(s, start, startKind); return; }
  const endKind = isText(end) ? temporalKind(end) : null;
  if (!isText(end) || endKind === null) return;
  f.add(s, TYPE(), stdIri('time', 'Interval'));
  const begin = fragmentOf(s, 'start');
  const finish = fragmentOf(s, 'end');
  f.add(s, stdIri('time', 'hasBeginning'), begin);
  f.add(s, stdIri('time', 'hasEnd'), finish);
  instant(begin, start, startKind);
  instant(finish, end, endKind);
}

function chronoForm(f: Form, d: Record<string, unknown>, s: IriTerm): void {
  const type = typeOf(d);
  if (type !== null) f.add(s, TYPE(), iri(resolveTermIri(f.meta, 'chrono', type)));
  if (type === 'event') {
    f.add(s, TYPE(), stdIri('schema', 'Event'));
    const status = d['status'];
    if (status === 'cancelled') f.add(s, stdIri('schema', 'eventStatus'), stdIri('schema', 'EventCancelled'));
    else if (status === 'upcoming' || status === 'active') f.add(s, stdIri('schema', 'eventStatus'), stdIri('schema', 'EventScheduled'));
  }
  chronoTimes(f, s, d['startsAt'], d['endsAt']);
  f.time(s, stdIri('schema', 'startDate'), d['startsAt'], 'startsAt');
  f.time(s, stdIri('schema', 'endDate'), d['endsAt'], 'endsAt');
  f.text(s, stdIri('rdfs', 'label'), d['title'], 'title');
  f.text(s, iri(ythrilIri('status')), d['status'], 'status');
  f.decimal(s, iri(ythrilIri('confidence')), d['confidence'], 'confidence');
  const rec = d['recurrence'];
  if (isBag(rec)) {
    f.text(s, iri(ythrilIri('recurrenceFreq')), rec['freq'], 'recurrence');
    if (rec['interval'] !== undefined && rec['interval'] !== null) {
      const interval = typeof rec['interval'] === 'number' ? literalForInteger(rec['interval']) : null;
      if (interval === null) f.skip('recurrence', 'does-not-fit-its-declared-type'); else f.add(s, iri(ythrilIri('recurrenceInterval')), interval);
    }
    f.time(s, iri(ythrilIri('recurrenceUntil')), rec['until'], 'recurrence');
  } else if (rec !== undefined && rec !== null) f.skip('recurrence', 'not-a-plain-value');
  if (d['contentRedacted'] === true) f.add(s, iri(ythrilIri('contentRedacted')), literalForBoolean(true));
  f.knowledge(s, d);
  f.properties(s, d['properties'], 'chrono', type);
}

/** The two ends of an edge or link as record addresses; the kind of an edge end defaults to entity, a link states both. */
function endsOf(meta: SpaceMeta, d: Record<string, unknown>, defaultKind: RefKind | null): { from: IriTerm; to: IriTerm } | null {
  const fromKind = d['fromKind'] ?? defaultKind;
  const toKind = d['toKind'] ?? defaultKind;
  if (!isText(d['from']) || !isText(d['to']) || !isRefKind(fromKind) || !isRefKind(toKind)) return null;
  if (!recordAddressable(fromKind, d['from']) || !recordAddressable(toKind, d['to'])) return null;
  return { from: iri(recordIri(meta, fromKind, d['from'])), to: iri(recordIri(meta, toKind, d['to'])) };
}

function edgeForm(f: Form, d: Record<string, unknown>, s: IriTerm, ends: { from: IriTerm; to: IriTerm }, label: string): void {
  const predicate = iri(resolveTermIri(f.meta, 'edge', label));
  f.add(ends.from, predicate, ends.to);
  // The reifier is of its label's class, so the shapes of the label's own properties reach this label's edges and no other's.
  f.add(s, TYPE(), iri(edgeClassIri(f.meta, label)));
  if (f.opts.edgeDetails === 'rdf12') {
    f.add(s, stdIri('rdf', 'reifies'), triple(ends.from, predicate, ends.to));
  } else {
    f.add(s, TYPE(), stdIri('rdf', 'Statement'));
    f.add(s, stdIri('rdf', 'subject'), ends.from);
    f.add(s, stdIri('rdf', 'predicate'), predicate);
    f.add(s, stdIri('rdf', 'object'), ends.to);
  }
  f.decimal(s, iri(ythrilIri('weight')), d['weight'], 'weight');
  f.text(s, iri(ythrilIri('edgeType')), d['type'], 'type');
  f.knowledge(s, d);
  f.properties(s, d['properties'], 'edge', label);
}

function fileForm(f: Form, d: Record<string, unknown>, s: IriTerm): void {
  f.add(s, TYPE(), stdIri('schema', 'MediaObject'));
  f.text(s, iri(ythrilIri('path')), d['path'] ?? d['_id'], 'path');
  const size = d['sizeBytes'];
  if (size !== undefined && size !== null) {
    const literal = typeof size === 'number' ? literalForInteger(size) : null;
    if (literal === null) f.skip('sizeBytes', 'does-not-fit-its-declared-type'); else f.add(s, iri(ythrilIri('sizeBytes')), literal);
  }
  f.text(s, stdIri('schema', 'sha256'), d['sha256'], 'sha256');
  f.common(s, d);
  f.properties(s, d['properties'], 'file', null);
}

/**
 * The RDF form of `doc`, a stored record of `kind`, in the space whose RESOLVED meta is `meta` (library `$ref`s inlined). Never throws on a
 * stored value; throws `rdf_not_enabled` when the space has RDF off. A record with no form (a fork row, a row that is no live file, one that
 * cannot be addressed) answers no quads and says why in `leftOut`.
 */
export function recordTriples(meta: SpaceMeta, kind: RdfRecordKind, doc: unknown, opts: RecordTriplesOptions): RecordTriplesResult {
  graphIri(meta); // throws rdf_not_enabled before anything of the record is read
  const d = (doc !== null && typeof doc === 'object' ? doc : {}) as Record<string, unknown>;
  const none = (leftOut: LeftOutRecord): RecordTriplesResult => ({ quads: [], counts: { skippedValues: [], untypedTemporals: 0 }, leftOut });
  const idField = kind === 'file' ? d['path'] ?? d['_id'] : d['_id'];
  if (!isText(idField) || (kind !== 'link' && !recordAddressable(kind, idField))) return none('unaddressable');
  if (kind !== 'link' && kind !== 'file' && d['forkOf'] !== undefined && d['forkOf'] !== null) return none('fork');
  if (kind === 'file' && [d['parentFileId'], d['deletedAt'], d['feedMarker']].some(v => v !== undefined)) return none('not-live');
  const f = new Form(meta, kind, idField, opts);
  const done = (): RecordTriplesResult => ({ quads: f.quads, counts: { skippedValues: f.skipped, untypedTemporals: f.untypedTemporals } });

  if (kind === 'link') {
    const ends = endsOf(meta, d, null);
    if (ends === null) return none('unaddressable');
    f.add(ends.from, stdIri('dcterms', 'references'), ends.to);
    return done();
  }
  if (kind === 'edge') {
    const ends = endsOf(meta, d, 'entity');
    if (ends === null || !isText(d['label'])) return none('unaddressable');
    edgeForm(f, d, iri(recordIri(meta, 'edge', idField)), ends, d['label']);
    return done();
  }
  const subject = iri(recordIri(meta, kind, idField));
  if (kind === 'entity') entityForm(f, d, subject);
  else if (kind === 'fact') factForm(f, d, subject);
  else if (kind === 'chrono') chronoForm(f, d, subject);
  else fileForm(f, d, subject);
  return done();
}
