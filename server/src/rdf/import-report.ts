/**
 * The report of an RDF import: what it read, what it would land or landed per kind, every reason with its statements, and the statements it
 * left out on purpose (bundle-270, slice S6, Q-753). Both import doors, both status doors and the audit row read it.
 *
 * ## What it prevents
 *
 * - **A value of the file repeated.** A statement is shown by its subject, its predicate and its object; a literal object by its datatype (or
 *   language) and its length, never its text. A planner's refusal is shown by its code, the record's kind and subject, and the field names a
 *   schema refusal lists. A refusal without a schema body carries the planner's own sentence (Q-759, lead's decision: the generic sentence
 *   left a caller unable to tell what to change); a schema refusal's sentence, which quotes values, is never shown. The audit row takes
 *   counts only.
 * - **A refusal named for the wrong cause.** A record that lacks a required field is `missing-required-field` with the field, never the
 *   generic `plan_refused`; an edge or link refused because every record it ends at that is missing was itself refused is `end-refused` naming
 *   that end, never the schema violation its dangling end reads as (bundle-271: 30 503 records and 60 000 edges of the benchmark were named for
 *   neither); one that also holds a link to a record that does not exist is `stored-link-dangling`, and never quotes that stored id.
 * - **An answer as large as the file.** At most {@link RDF_IMPORT_REASONS_NAMED_MAX} reasons are named, each with at most
 *   {@link STATEMENTS_PER_REASON_MAX} statements; every reason is counted (`reasonCount`, `reasonsByCode`), and a refusing reason past the cap
 *   still refuses.
 * - **A refused import that does not name what refused it.** Recorded reasons alone can fill the cap, in a strict space too, so a refusing
 *   reason past it takes the place of a recorded one.
 */
import { peerText } from '../util/log.js';
import type { RdfFormat } from './serialize.js';
import { reasonOutcome, type ImportMode, type ImportReasonCode } from './import-reasons.js';
import type { Quad, Term } from './literals.js';
import type { OpKind, ReasonEntry } from './quads-to-ops.js';
import type { NamedChange } from '../spaces/schema-rdf-entries.js';
import type { InferredBlock } from './schema-from-data.js';

/** How many terms an inference took: types, properties and edge labels, counted whole (the audit row's `schemaInferred`). */
export const inferredTermCount = (block: InferredBlock): number => (block.counts['types'] ?? 0) + (block.counts['properties'] ?? 0) + (block.counts['edges'] ?? 0);

/** The most reasons an answer names one by one; the rest are counted (`reasonCount`, `reasonsByCode`). */
export const RDF_IMPORT_REASONS_NAMED_MAX = 100;
/** The most statements one named reason shows. */
export const STATEMENTS_PER_REASON_MAX = 20;
/** The longest field name a refusal row may name in the report: a longer one is a value written into a name's place, and is left out. */
const FIELD_NAME_MAX_CHARS = 200;
/**
 * The kinds an import writes, in the order its windows commit: what a record points at is stored before the record. NOT the planners' `COMMIT_ORDER`
 * (facts, entities, chrono, edges): a fact's link rows are made straight after its stage and a row whose entity is not stored yet is taken back
 * (`takeBackLinksToGoneEntities`), so with facts first every link a file states from a fact to an entity of the same file was lost (fix round 4, R1).
 * A chrono entry's links name entities and facts, an edge's ends name entities, facts and chrono entries: all earlier here.
 */
export const IMPORT_OP_ORDER: readonly OpKind[] = ['entity', 'fact', 'chrono', 'edge'];

/** The code of the reason a record of a commit window is left out for ({@link ReportBuilder.leftOutAtCommit}). */
export const STORED_RECORD_GONE = 'stored_record_gone';

/** The code of the reason a record was written without every link the file states for it ({@link ReportBuilder.linksNotWritten}). */
export const LINKS_NOT_WRITTEN = 'links_not_written';

/** The code of a planner's refusal the planner gave no code or cause for ({@link ReportBuilder.planner}). */
export const PLAN_REFUSED = 'plan_refused';

/** The code of a record refused because it lacks a required field (`name`, `title`, `fact`, ...); the reason names the field (Q-759). */
export const MISSING_REQUIRED_FIELD = 'missing-required-field';

/** The code of an edge or link refused under strict linkage because a record it ends at was itself refused in this import (Q-759). */
export const END_REFUSED = 'end-refused';

/** The code of a new entity or chrono entry refused because its subject states no label and its address gives no name to take (Q-759, review F4). */
export const ADDRESS_GIVES_NO_NAME = 'address-gives-no-name';

/**
 * The code of a record refused under strict linkage because a link it already holds points at a record that does not exist, and that end is not
 * one this import refused (Q-759, review F1). The end is the store's, not the file's: its id is never named.
 */
export const STORED_LINK_DANGLING = 'stored-link-dangling';

/**
 * A planner's refusal as the report reads it: the planner's code, sentence and schema body, and what names its cause (`ImportRefusal` of
 * `import-plan.ts`): the id the record was seeded under, the required field it lacks, the ends strict linkage found missing.
 */
export interface PlannerRefusal {
  code?: string;
  reason?: string;
  violation?: Record<string, unknown>;
  seededId?: string;
  missingField?: string;
  missingEnds?: readonly string[];
  addressGivesNoName?: true;
}

/** One statement of a reason: its subject, predicate and object, a literal object shown by its datatype and length only. */
export interface ReportStatement { subject: string; predicate: string; object: string; graph?: string }

/** One reason an import answers. */
export interface ReportReason {
  code: string;
  outcome: 'refused' | 'recorded';
  message: string;
  statements: ReportStatement[];
  /** The statements this reason covers, of which `statements` shows the first. */
  statementCount: number;
  /** A planner's refusal: the kind of the record, its subject, and the fields a schema refusal names. */
  kind?: string;
  subject?: string;
  fields?: string[];
  /** An {@link END_REFUSED} reason: the subject of the end that was refused in this import. */
  end?: string;
  /** A `source-address-held-twice` reason (Q-967): the ids of the stored records that hold the subject's address. */
  records?: string[];
}

export type RdfImportStatus = 'running' | 'completed' | 'refused' | 'failed' | 'dry-run';

export interface RdfImportReport {
  importId: string;
  space: string;
  status: RdfImportStatus;
  dryRun: boolean;
  format: RdfFormat;
  mode: ImportMode;
  quads: number;
  subjects: number;
  kinds: Record<OpKind, { inserted: number; converged: number }>;
  /** Per kind, the converged records that already said what the file states: nothing was written for them (a part of `converged`, never of `inserted`). */
  unchanged?: Record<OpKind, number>;
  reasons: ReportReason[];
  reasonCount: number;
  reasonsByCode: Record<string, number>;
  notTaken: Record<string, number>;
  startedAt: string;
  endedAt?: string;
  /** Our sentence when the import failed for good (its folder was lost or cannot be read, or the space can no longer hold it). */
  error?: string;
  /** The status and code a door answers a failure for good by: the same on both doors, kept so the status door and a later reader see it. */
  failure?: { status: number; code: string; detail?: Record<string, unknown> };
  /** When an owed act (one that failed and will be tried again) is retried: said by the status door, from the act. */
  retryAt?: string;
  /** An import with `schema` set (Q-955): what its schema step built and wrote. Absent without `schema`. */
  schema?: RdfImportSchemaReport;
}

/**
 * The schema step of an import with `schema` set: whether it wrote the schema (a no-change file writes nothing), the types it added and changed
 * (`kind:type`, named up to a bound, counted whole), the stored schema's fingerprint before the import and the one its records carry, who wrote it,
 * and the notices a `PATCH` of the same change answers (`networkWriteNotice`, `convertNotice`).
 */
export interface RdfImportSchemaReport {
  written: boolean;
  typesAdded: string[];
  typesChanged: string[];
  typesAddedCount: number;
  typesChangedCount: number;
  fingerprintBefore: string;
  fingerprintAfter: string;
  caller?: string;
  notice: Record<string, unknown>;
  /** The sources the schema was read from (Q-755): `declared`, `shacl`, `data`. */
  from?: string[];
  /** The changes the step makes, each with the `source` it was read from (named up to a bound, counted whole; a long value is left out and named). */
  changes?: NamedChange[];
  changesCount?: number;
  /** With `data` in `from`: what the inference took, with its support and confidence, and what it named and did not infer. */
  inferred?: InferredBlock;
}

/** Every kind at zero. */
export const emptyKinds = (): RdfImportReport['kinds'] =>
  Object.fromEntries(IMPORT_OP_ORDER.map(kind => [kind, { inserted: 0, converged: 0 }])) as RdfImportReport['kinds'];

/** Every kind's unchanged count at zero. */
export const emptyUnchanged = (): Record<OpKind, number> =>
  Object.fromEntries(IMPORT_OP_ORDER.map(kind => [kind, 0])) as Record<OpKind, number>;
/** A term as a statement shows it: an address, a blank node, a triple term by its parts, a literal by its datatype and length. */
function termText(t: Term): string {
  switch (t.kind) {
    case 'iri': return t.value;
    case 'blank': return `_:${t.id}`;
    case 'literal': return `literal(${t.language !== undefined ? `language ${t.language}` : t.datatype ?? 'string'}, ${[...t.value].length} characters)`;
    case 'triple': return `<<( ${termText(t.subject)} ${termText(t.predicate)} ${termText(t.object)} )>>`;
    default: return '?';
  }
}

const statementOf = (q: Quad): ReportStatement => ({
  subject: termText(q.subject), predicate: q.predicate.value, object: termText(q.object), ...(q.graph ? { graph: q.graph.value } : {}),
});

/** The field names a schema refusal's rows name, never their values. */
function violationFields(v: Record<string, unknown>): string[] {
  const rows = Array.isArray(v['violations']) ? v['violations'] : [];
  const names = new Set<string>();
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue;
    for (const k of ['field', 'key', 'path', 'property']) {
      const name = (row as Record<string, unknown>)[k];
      if (typeof name === 'string' && name.length <= FIELD_NAME_MAX_CHARS) names.add(name);
    }
  }
  return [...names].slice(0, STATEMENTS_PER_REASON_MAX);
}

/** The report as it grows: reasons named up to the cap, every reason counted. */
export class ReportBuilder {
  private refusedBeyondNamed = false;
  /** The records a planner refused, by the id the import seeded them under: an edge or link ending at one is {@link END_REFUSED}. */
  private readonly refusedSubjects = new Map<string, string>();
  constructor(readonly report: RdfImportReport) {}
  /** Whether any reason refuses the import. */
  get refused(): boolean { return this.refusedBeyondNamed || this.report.reasons.some(r => r.outcome === 'refused'); }
  private add(reason: ReportReason): void {
    this.report.reasonCount += 1;
    this.report.reasonsByCode[reason.code] = (this.report.reasonsByCode[reason.code] ?? 0) + 1;
    const named = this.report.reasons;
    if (named.length >= RDF_IMPORT_REASONS_NAMED_MAX) {
      if (reason.outcome !== 'refused' || this.refusedBeyondNamed) return;
      const at = named.findIndex(r => r.outcome === 'recorded');
      if (at < 0) { this.refusedBeyondNamed = true; return; }
      named.splice(at, 1);
    }
    named.push(reason);
  }
  /** A reason the translation answered. */
  translation(r: ReasonEntry): void {
    this.add({
      code: r.code, outcome: r.outcome, message: r.message, statementCount: r.quads.length,
      statements: r.quads.slice(0, STATEMENTS_PER_REASON_MAX).map(statementOf),
      ...(r.records ? { records: r.records.slice(0, STATEMENTS_PER_REASON_MAX).map(id => peerText(id)) } : {}),
    });
  }
  /**
   * A planner's refusal of the record `subject` states, named by its cause (Q-759): an edge or link whose end this import refused is
   * {@link END_REFUSED}, naming that end's subject, unless an end it lacks was not refused here ({@link STORED_LINK_DANGLING}, naming none); a missing required field is {@link MISSING_REQUIRED_FIELD} with the field, or {@link ADDRESS_GIVES_NO_NAME} when the record was to be named by an address that gives no name; a schema
   * refusal is its body's own code; any other carries the planner's code and sentence. {@link PLAN_REFUSED} only when the planner gave neither.
   */
  planner(kind: string, subject: string, refusal: PlannerRefusal): void {
    if (refusal.seededId !== undefined) this.refusedSubjects.set(refusal.seededId, subject);
    const base = { outcome: 'refused' as const, kind, subject, statements: [], statementCount: 0 };
    const missing = refusal.missingEnds ?? [];
    if (missing.length > 0) {
      // Fixing the refused end is enough only when EVERY missing end was refused here; one that was not (a link the stored record already holds)
      // is what stays, and its id, the store's own, is neither named nor quoted from the planner's sentence.
      const refused = missing.map(id => this.refusedSubjects.get(id));
      const end = refused[0];
      if (end !== undefined && refused.every(s => s !== undefined)) {
        this.add({ ...base, code: END_REFUSED, end, message: `The ${kind} this subject states ends at a record that was refused in this import; the end named is that record's subject.` });
      } else {
        this.add({ ...base, code: STORED_LINK_DANGLING, message: 'A link this record already holds points at a record that does not exist; remove that link or turn strict linkage off.' });
      }
      return;
    }
    // The planner's own sentence wherever it gave one; the generic one names only the code.
    const sentence = (code: string): string =>
      refusal.reason ?? `The ${kind} this subject states would not be written (${code}): a bound, a link, a reference or its version refuses it.`;
    if (refusal.missingField !== undefined && refusal.addressGivesNoName) {
      this.add({
        ...base, code: ADDRESS_GIVES_NO_NAME, fields: [refusal.missingField],
        message: `The ${kind} this subject states has no name: it states no label, and its address's last part is blank, empty or holds a control character, so no name was taken from it. State an rdfs:label for it, or use an address with a name at its end.`,
      });
      return;
    }
    if (refusal.missingField !== undefined) {
      this.add({ ...base, code: MISSING_REQUIRED_FIELD, fields: [refusal.missingField], message: sentence(MISSING_REQUIRED_FIELD) });
      return;
    }
    if (refusal.violation) {
      // A schema refusal's code is its body's own `error` (`toStructured`), never spelled here.
      this.add({
        ...base, code: String(refusal.violation['error'] ?? PLAN_REFUSED), fields: violationFields(refusal.violation),
        message: `The ${kind} this subject states breaks the space's schema; the fields named are the ones it breaks.`,
      });
      return;
    }
    const code = refusal.code ?? PLAN_REFUSED;
    this.add({ ...base, code, message: sentence(code) });
  }
  /**
   * A reason the dry plan answers for a record it still plans (a stored edge's further source address, which is not kept): its outcome is the mode's,
   * as the table of reasons says (`reasonOutcome`), so a strict space refuses the import and a warn or off space records it.
   */
  plannedReason(code: ImportReasonCode, kind: string, subject: string, message: string): void {
    this.add({ code, outcome: reasonOutcome(code, this.report.mode), kind, subject, statements: [], statementCount: 0, message });
  }
  /**
   * A record of a commit window the store no longer let be written, though the dry plan passed it (a stored record it converges onto, links to
   * or ends at went meanwhile: the database's expiry). The import's earlier windows had landed, so it cannot be refused whole: the reason is
   * RECORDED, and the counts are taken back, so the report says what landed.
   */
  leftOutAtCommit(kind: OpKind, subject: string, op: 'insert' | 'converge'): void {
    this.add({
      code: STORED_RECORD_GONE, outcome: 'recorded', kind, subject, statements: [], statementCount: 0,
      message: `The ${kind} this subject states was not written: after the import was planned, a record it converges onto, links to or ends at was no longer stored. Every other record of the import was written.`,
    });
    this.report.kinds[kind][op === 'insert' ? 'inserted' : 'converged'] -= 1;
  }
  /**
   * A record of a commit window that was written, but not with every link the file states for it: a record a link points at was no longer stored when
   * the link rows were made (the row is taken back with it), or the store did not write them. The record itself stands, so the counts stay; the reason is
   * RECORDED. A link the file states is never lost without a word.
   */
  linksNotWritten(kind: OpKind, subject: string): void {
    this.add({
      code: LINKS_NOT_WRITTEN, outcome: 'recorded', kind, subject, statements: [], statementCount: 0,
      message: `The ${kind} this subject states was written, but not every link the file states for it: a record a link points at was no longer stored, or the store did not write the link rows.`,
    });
  }
  /** A statement left out on purpose. */
  notTaken(why: string, n = 1): void { this.report.notTaken[why] = (this.report.notTaken[why] ?? 0) + n; }
}

/** The audit changes of a report: counts only, never a value of the file. */
export function rdfImportAuditChanges(r: RdfImportReport): Array<{ field: string; to: string | number | boolean }> {
  const sum = (k: 'inserted' | 'converged'): number => IMPORT_OP_ORDER.reduce((n, kind) => n + r.kinds[kind][k], 0);
  return [
    { field: 'format', to: r.format }, { field: 'dryRun', to: r.dryRun }, { field: 'status', to: r.status },
    { field: 'quads', to: r.quads }, { field: 'subjects', to: r.subjects }, { field: 'inserted', to: sum('inserted') },
    { field: 'converged', to: sum('converged') }, { field: 'unchanged', to: IMPORT_OP_ORDER.reduce((n, kind) => n + (r.unchanged?.[kind] ?? 0), 0) },
    { field: 'reasons', to: r.reasonCount },
    { field: 'notTaken', to: Object.values(r.notTaken).reduce((n, v) => n + v, 0) },
    // The schema step's before and after (Q-955): fingerprints and counts, never a name the file chose; the row's token names the caller.
    ...(r.schema ? [
      { field: 'schemaWritten', to: r.schema.written }, { field: 'schemaFingerprintBefore', to: r.schema.fingerprintBefore },
      { field: 'schemaFingerprintAfter', to: r.schema.fingerprintAfter }, { field: 'schemaTypesAdded', to: r.schema.typesAddedCount },
      { field: 'schemaTypesChanged', to: r.schema.typesChangedCount },
      // Q-755: the sources asked and how many terms the inference took; counts and source names only, never a name the file chose.
      ...(r.schema.from ? [{ field: 'schemaFrom', to: r.schema.from.join(',') }] : []),
      ...(r.schema.inferred ? [{ field: 'schemaInferred', to: inferredTermCount(r.schema.inferred) }] : []),
    ] : []),
  ];
}

/** The completion row's counts, and the schema step's fingerprints and flag (written when nobody waits for the act; the row's allowlist keeps what it names). */
export function rdfImportActAudit(r: RdfImportReport): { counts: Record<string, number>; auditFields: Record<string, string | boolean> } {
  const changes = rdfImportAuditChanges(r);
  return {
    counts: Object.fromEntries(changes.flatMap((c): Array<[string, number]> => (typeof c.to === 'number' ? [[c.field, c.to]] : []))),
    auditFields: Object.fromEntries(changes.flatMap((c): Array<[string, string | boolean]> => (typeof c.to !== 'number' && c.field.startsWith('schema') ? [[c.field, c.to]] : []))),
  };
}

/** How many records of each kind were inserted, or converged: what the webhook of a landed import says. */
export const rdfImportCounts = (r: RdfImportReport, k: 'inserted' | 'converged'): Record<string, number> => (
  Object.fromEntries(IMPORT_OP_ORDER.map(kind => [kind, r.kinds[kind][k]])));
