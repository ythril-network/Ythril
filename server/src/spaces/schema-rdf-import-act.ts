/**
 * A space's schema built or extended from an RDF file of OWL, RDFS and SHACL, without data: the one act `POST /api/spaces/:id/schema-rdf` and
 * MCP `import_schema_rdf` run (bundle-270, Q-754, design revisions 2 and 3). The data import's schema option (Q-955) calls its shared step,
 * {@link proposeSchemaFromRdf}.
 *
 * ## What it prevents
 *
 * - **Two doors that differ.** Parameters (`SchemaRdfImportParams`, judged before anything else), rungs, bounds, every refusal and its code, and
 *   the answer are decided here; a door reads its body off its wire and puts the answer back on it.
 * - **A schema nobody approved.** The build is written through the settings write act (`space-meta-write-act.ts`), the chain PATCH and
 *   `schema_update` write through, so validation, library references, term clashes, the field rungs (rules need `schema: admin`) and the
 *   import's hold are that chain's and not a copy. Only the types the file changes are sent, in merge mode, with the version the door read as
 *   `ifMatch`: a type the file does not name is never re-sent, and a schema changed while the file was read is refused 412
 *   `schema_rdf_changed` rather than overwritten (challenge F3).
 * - **A dry run that answers unlike the write.** The planner runs for a dry run as well (F2): a refusal the write would meet, the dry run meets.
 * - **A vote round nobody asked for.** A space in a network is refused 409 `schema_rdf_networked`, carrying the dry-run answer (F6) and naming
 *   the doors that do open a round; the write is asked with `refuseIfNetworked`, so a space joined to a network while the file was read is
 *   refused in the step that would apply, and no round opens (F1). This is the one schema write on a networked space that is not a vote.
 * - **A space-level field taken from a file.** Only type schemas are built (amendment A7); the ontology's purpose, validation mode, strict
 *   linkage and rules are named as not taken.
 * - **An unbounded read.** The body is counted against this door's own byte bound and the upload's idle bound, a gzip body against the
 *   reader's ratio and this door's inflated bound, and the quads are collected up to {@link SCHEMA_RDF_MAX_QUADS} and to what the mapping may cost
 *   ({@link SchemaIntake}) and refused 413 past either, before the mapping runs (F5); a file whose reading costs more than that is refused 413 as well. One
 *   build reads at a time per instance; a second is answered busy, never queued. The answer names at most {@link SCHEMA_RDF_ENTRIES_NAMED_MAX} statements of
 *   each list and counts them all, a refusal's reasons are capped, and an entry or a reason repeats no long text or value (`schema-rdf-entries.ts`).
 */
import { z } from 'zod';
import { isFixedDefinition, withRdfFixedDefinitions, type SpaceMeta, type KnowledgeType } from '@ythril-network/schema';
import { getConfig } from '../config/loader.js';
import { col } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { distinctStringsOf } from '../db/distinct-strings.js';
import { throwIfStoreSide } from '../brain/store-failure.js';
import { StoreTimeout } from '../db/write-timeout.js';
import { refusalOfParse } from '../util/log.js';
import { isInstanceAdmin } from '../auth/instance-admin.js';
import { describeFieldRequirement } from '../auth/space-field-rights.js';
import { rdfSpaceState, RDF_TERM_CLASH, type RdfCaller } from '../rdf/rdf-space-state.js';
import { RDF_FORMATS, type RdfFormat } from '../rdf/serialize.js';
import { parseRdf } from '../rdf/parse.js';
import { counted, BodyTooLarge } from '../rdf/import-upload.js';
import {
  RDF_BOUND_EXCEEDED, RDF_UNSUPPORTED_ENCODING, RDF_UNSUPPORTED_FORMAT, RDF_UPLOAD_COOLDOWN, RDF_UPLOAD_STALLED, RDF_UPLOAD_TOO_SLOW, rdfDocumentRefusalOf, rdfFormatOf, rdfParamBool, rdfParamList,
  refusal, type RdfDocumentRefusal,
} from '../rdf/rdf-document.js';
import { addressNames, type SourceNames } from '../rdf/term-reverse.js';
import type { Quad } from '../rdf/literals.js';
import { RDF_IMPORT_REASONS_NAMED_MAX } from '../rdf/import-report.js';
import {
  generateRefusal, schemaFromRdf, schemaReadsText, SCHEMA_RDF_BOUND_NAMES, SCHEMA_RDF_MAX_QUADS, SchemaIntake,
  type SchemaBound, type SchemaChange, type SchemaFromRdfAnswer, type SchemaMode, type SchemaSource, type TakenEntry,
} from '../rdf/schema-from-rdf.js';
import { meetStored, normalizedStored } from '../rdf/schema-from-rdf-modes.js';
import { Ledger, Store } from '../rdf/schema-from-rdf-store.js';
import { Texts } from '../rdf/schema-from-rdf-texts.js';
import { inferBoundText, INFER_BOUND_KNOB, type InferFirst, type InferredBlock, type InferResult } from '../rdf/schema-from-data.js';
import { NO_ROOM_CODE } from '../quota/quota-answer.js';
import { schemaFingerprintOf } from './schema-stamp.js';
import { inlineResolvableRefs } from './schema-validation.js';
import { assertSchemaWritable } from './schema-write-gate.js';
import { spaceWriteClosedAnswer } from './space-write-gate.js';
import { planSpaceMetaUpdate, type MetaUpdatePlan, type WriteCaller } from './meta-update.js';
import { writeSpaceMeta, fieldRefusalsOf, SPACE_META_WRITE_NETWORKED } from './space-meta-write-act.js';
import { schemaRoomRefusal } from './schema-room.js';
import { namedChange, namedInferred, namedNotTaken, namedStatement, namedTaken, shownText, type NamedChange, type NamedTaken } from './schema-rdf-entries.js';
import { unknownSpaceAnswer, lostSpaceAnswer } from './unknown-space.js';
import { RDF_IMPORT_ADDRESS_MAX } from './rdf-import-files.js';

export { SCHEMA_RDF_MAX_QUADS };

/** The most bytes a schema file's body may hold: a schema of a few thousand types is a few megabytes; the data import's bound is for records. */
const SCHEMA_RDF_BODY_MAX_BYTES =33_554_432;
/** How many times the plain bound a gzip schema body may inflate to, so a compressed file is never refused for being compressed. */
const INFLATED_TIMES_PLAIN = 4;
const SCHEMA_RDF_INFLATED_MAX_BYTES =INFLATED_TIMES_PLAIN * SCHEMA_RDF_BODY_MAX_BYTES;
/** The statements a refusal reason names: a contradiction or collision is between two. */
const STATEMENTS_PER_REASON = 2;
/** The most taken, not-taken and change entries an answer names, each list; the counts are of every entry. */
export const SCHEMA_RDF_ENTRIES_NAMED_MAX = 500;
/** The name of the body's bound a 413 names; the reader names its own ({@link SCHEMA_RDF_BOUND_NAMES}). */
const BODY_BOUND = 'schemaRdfBodyMaxBytes';

/** The HTTP statuses the act answers with, each named. */
const HTTP = {
  OK: 200, BAD_REQUEST: 400, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409, PRECONDITION_FAILED: 412, TOO_LARGE: 413, UNPROCESSABLE: 422,
} as const;

// ── Refusal codes ─────────────────────────────────────────────────────────────────────────────────────────────

const SCHEMA_RDF_BAD_PARAM ='schema_rdf_bad_param';
/** A caller below the rung a file with rules needs (`schema: admin`, the settings write's field rungs); `schema: write` is the guard's. */
export const SCHEMA_RDF_RUNG = 'schema_rdf_rung';
const SCHEMA_RDF_NETWORKED = 'schema_rdf_networked';
const SCHEMA_RDF_NOT_EMPTY = 'schema_rdf_not_empty';
const SCHEMA_RDF_BUSY = 'schema_rdf_busy';
const SCHEMA_RDF_CHANGED = 'schema_rdf_changed';
/** The file's schema refused: a contradiction, a name collision, an invalid type, or the settings write's verdict (its size among them); every reason listed. */
const SCHEMA_RDF_REFUSED ='schema_rdf_refused';
const SPACE_NOT_FOUND = 'space_not_found';
/** What the schema import says it did not do because of a file it refuses; the data import, which shares the steps below, says its own (`NOTHING_IMPORTED`). */
const NOTHING_BUILT = 'no schema was built';

/** Every code either door answers: its own, the document reader's, the space state's, the existence rule's, the import hold's and the storage limits'. */
export const SCHEMA_RDF_IMPORT_REFUSAL_CODES: readonly string[] = Object.freeze([
  SCHEMA_RDF_BAD_PARAM, SCHEMA_RDF_RUNG, SCHEMA_RDF_NETWORKED, SCHEMA_RDF_NOT_EMPTY, SCHEMA_RDF_BUSY, SCHEMA_RDF_CHANGED, SCHEMA_RDF_REFUSED,
  RDF_TERM_CLASH, RDF_UNSUPPORTED_FORMAT, RDF_UNSUPPORTED_ENCODING, RDF_UPLOAD_STALLED, RDF_UPLOAD_TOO_SLOW, RDF_UPLOAD_COOLDOWN, RDF_BOUND_EXCEEDED,
  'rdf_malformed', 'rdf_relative_iri', 'rdf_remote_context', 'rdf_jsonld_not_streamable', 'rdf_gzip_invalid', 'rdf_unsupported', 'rdf_source_failed',
  'rdf_not_enabled', 'rdf_base_conflict', 'rdf_base_shared', 'rdf_base_nested', 'rdf_unwritable', SPACE_NOT_FOUND, 'space_being_rdf_imported', NO_ROOM_CODE,
]);

// ── Parameters ────────────────────────────────────────────────────────────────────────────────────────────────

const MODES = ['generate', 'expand', 'update'] as const;
const SOURCES = ['declared', 'shacl'] as const;
/** What a `from` this door does not take is answered with: the sources it reads, and the door that infers a schema from records. */
const SCHEMA_RDF_FROM_TEXT ='from names declared (OWL and RDFS) or shacl (shapes); a schema inferred from the records (data) is built by import_rdf with schema and from: data';
/** What `from` reads when it is not given: the OWL and RDFS declarations and the shapes. */
export const SCHEMA_RDF_FROM_DEFAULT: readonly SchemaSource[] = Object.freeze([...SOURCES]);

/** The parameters both doors take, judged before any logic runs; a door passes only these names. */
export const SchemaRdfImportParams = z.object({
  format: z.enum(RDF_FORMATS as unknown as [RdfFormat, ...RdfFormat[]]).optional(),
  mode: z.enum(MODES),
  // A file without data has no records to infer a schema from: `data` is the data import's (`import_rdf` with `schema` and `from: data`, Q-755).
  from: z.array(z.enum(SOURCES, { error: SCHEMA_RDF_FROM_TEXT })).min(1).max(SOURCES.length).optional(),
  sourceBase: z.string().min(1).max(RDF_IMPORT_ADDRESS_MAX).optional(),
  sourceVocab: z.string().min(1).max(RDF_IMPORT_ADDRESS_MAX).optional(),
  dryRun: z.boolean().optional(),
}).strict().refine(p => p.sourceVocab === undefined || p.sourceBase !== undefined, { message: 'sourceVocab needs sourceBase', path: ['sourceVocab'] });
export type SchemaRdfImportParamsT = z.infer<typeof SchemaRdfImportParams>;

/** A REST query or a tool's arguments as the parameters take them: booleans from their strings, `from` as a list. Only the names are read. */
function paramsOf(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {
    format: raw['format'], mode: raw['mode'], from: rdfParamList(raw['from']), sourceBase: raw['sourceBase'], sourceVocab: raw['sourceVocab'],
    dryRun: rdfParamBool(raw['dryRun']),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

// ── Test knobs ────────────────────────────────────────────────────────────────────────────────────────────────

interface SchemaRdfImportKnobs {
  bodyMaxBytes?: number;
  uploadIdleMs?: number;
  maxQuads?: number;
  /** What the reading of a file may cost, in place of the reader's own bound (never more than that). */
  maxReads?: number;
  entriesNamedMax?: number;
  /** The overall deadline of the inverse-pair probe in ms, in place of {@link INVERSE_PROBE_TOTAL_MS} (a seam that shows a slow store fails the import within it). */
  probeTotalMs?: number;
  hooks?: {
    /** Before the mapping reads the quads (a seam that shows a file over the quad bound never reaches it). */
    beforeMapping?: () => void;
    /** After the planner's verdict and before the write (a seam for a change made to the space meanwhile). Synchronous. */
    beforeWrite?: () => void;
    /** After each name the inference of a data import claims (a seam that counts the spellings it probed). */
    afterNameClaim?: (probes: number) => void;
  };
}
let knobs: SchemaRdfImportKnobs = {};
/** Replace the figures and hooks a test sets, or all of them with `null`. */
export function setSchemaRdfImportKnobsForTest(k: SchemaRdfImportKnobs | null): void { knobs = k ?? {}; }

// ── Answers ───────────────────────────────────────────────────────────────────────────────────────────────────

/** A refusal: its status, our sentence, its code, and what more a caller reads (the shape the RDF document front half declares). */
export type SchemaRdfImportRefusal = RdfDocumentRefusal;

/** The changed types of a proposal, per kind: only the types the file adds or changes. */
export type ChangedTypeSchemas = Partial<Record<KnowledgeType, Record<string, unknown>>>;

/** What the file would make of the space's type schemas: the changed types, the mapping's answer, and the version of the meta it read. */
export interface SchemaProposal {
  kind: 'proposed';
  changed: ChangedTypeSchemas;
  answer: SchemaFromRdfAnswer;
  /** The stored meta's version when the proposal read it: the `ifMatch` its write carries. */
  version: number;
  typesAdded: number;
  typesChanged: number;
  /** A data import that infers its schema (Q-755): what the inference took and named, the pairs it leaves out, the label groups it skips. */
  inferred?: InferredBlock;
  leaveOut?: string[];
  labelKeys?: string[];
}

/** The body both doors answer a build or a dry run with. */
export interface SchemaRdfImportBody {
  space: string; mode: SchemaMode; from: ProposalSource[]; format: RdfFormat; dryRun: boolean; written: boolean; version: number;
  typeSchemas: ChangedTypeSchemas;
  changes: NamedChange[]; taken: NamedTaken[]; notTaken: SchemaFromRdfAnswer['notTaken'];
  counts: SchemaFromRdfAnswer['counts'] & { changes: number; typesAdded: number; typesChanged: number };
  [notice: string]: unknown;
}

/** A build or a dry run answered: its body and the audit pair the doors hand their audit entry. */
export interface SchemaRdfImportDone {
  kind: 'done'; status: typeof HTTP.OK; body: SchemaRdfImportBody;
  audit: { before: Record<string, unknown>; after: Record<string, unknown> };
}

export type SchemaRdfImportAnswer = SchemaRdfImportDone | SchemaRdfImportRefusal;

/** What a door hands the act. */
export interface SchemaRdfImportInput {
  spaceId: string;
  /** The REST query or the tool's arguments; only the parameters' names are read. */
  params: Record<string, unknown>;
  /** The document: the REST body as it arrives, or the tool's inline text. */
  body: AsyncIterable<Uint8Array | string>;
  contentType?: string;
  contentEncoding?: string;
  /** Who calls: its rights decide the rung, and which networks a refusal may name. */
  caller: (RdfCaller & { id?: string }) | undefined;
  /** The heavy-call allowance's key (the token's id, or the request's address). */
  rateKey: string;
}

// ── The shared step ───────────────────────────────────────────────────────────────────────────────────────────

/** The refusal of a file whose statements were not all taken in: `statements` says what the bound on their number is of, `nothing` what was not done. */
export function schemaBoundRefusal(bound: SchemaBound, statements: string, nothing: string): SchemaRdfImportRefusal {
  const why = bound.name === SCHEMA_RDF_BOUND_NAMES.reads ? `The file is over a bound of the schema reader: ${schemaReadsText(bound.limit)}` : `The file holds more than ${bound.limit} ${statements}`;
  return refusal(HTTP.TOO_LARGE, RDF_BOUND_EXCEEDED, `${why}; ${nothing}`, { bound: bound.name, limit: bound.limit });
}

/**
 * The mapping's refusals as the door's: the file's own contradictions and collisions are 422, a build into a space with types 409. `nothing` is what the
 * door did not do: the same words, wherever in the reading the file is refused ({@link schemaBoundRefusal}).
 */
function mappingRefusal(answer: SchemaFromRdfAnswer, nothing: string): SchemaRdfImportRefusal {
  const reasons = answer.refusals.slice(0, RDF_IMPORT_REASONS_NAMED_MAX).map(r => ({
    code: r.code, message: shownText(r.message), statements: r.statements.slice(0, STATEMENTS_PER_REASON).map(namedStatement),
  }));
  const detail = { reasons, reasonCount: answer.refusals.length };
  if (answer.refusals.some(r => r.code === 'schema-not-empty')) {
    return refusal(HTTP.CONFLICT, SCHEMA_RDF_NOT_EMPTY, 'generate builds into a space with no type, and this one has types: use expand or update; nothing was written', detail);
  }
  const large = answer.refusals.find(r => r.bound !== undefined);
  if (large?.bound !== undefined) {
    return refusal(HTTP.TOO_LARGE, RDF_BOUND_EXCEEDED, `The file is over a bound of the schema reader: ${large.message}; ${nothing}`, { bound: large.bound.name, limit: large.bound.limit });
  }
  return refusal(HTTP.UNPROCESSABLE, SCHEMA_RDF_REFUSED, `The file's schema is refused, each reason with its statements; ${nothing}`, detail);
}

/** The changed types of `answer`, read from its changes: a type the file does not add to or change is not in it. */
function changedTypesOf(answer: SchemaFromRdfAnswer): { changed: ChangedTypeSchemas; added: number; changedCount: number } {
  const named = new Map<KnowledgeType, Set<string>>();
  const addedKeys = new Set<string>();
  for (const c of answer.changes) {
    if (!named.has(c.kind)) named.set(c.kind, new Set());
    named.get(c.kind)!.add(c.type);
    if (c.change === 'add-type') addedKeys.add(`${c.kind}\u0000${c.type}`);
  }
  const changed: ChangedTypeSchemas = {};
  let total = 0;
  for (const [kind, types] of named) {
    const all = answer.typeSchemas[kind] ?? {};
    // Own properties only, defined (never assigned): a type named like an inherited key is a type like any other.
    changed[kind] = Object.fromEntries([...types].filter(t => Object.hasOwn(all, t)).map(t => [t, all[t]]));
    total += types.size;
  }
  return { changed, added: addedKeys.size, changedCount: total - addedKeys.size };
}

/**
 * What `quads` would make of the type schemas of `spaceId` in `mode`: the types the file adds or changes, the mapping's answer, and the version
 * the stored meta had. The step the data import's schema option (Q-955) calls. Reads the stored schema (its library references resolved) and the
 * space's reverse names; writes nothing. A file the mapping refuses, a `generate` into a space with types, and a source address that is not one
 * are answered as refusals; the schema's room is the settings write's question. `nothing` says what the door left undone because of a refused file.
 */
export async function proposeSchemaFromRdf(
  spaceId: string, quads: Iterable<Quad>,
  options: { from: readonly SchemaSource[]; mode: SchemaMode; source?: SourceNames; infer?: InferStep; maxReads?: number | undefined; nothing: string },
): Promise<SchemaProposal | SchemaRdfImportRefusal> {
  const space = getConfig().spaces.find(s => s.id === spaceId);
  if (!space) {
    const lost = lostSpaceAnswer(null, spaceId);
    return refusal(lost.status, lost.body.code ?? SPACE_NOT_FOUND, lost.body.error);
  }
  // The resolution the fingerprint and the export read by (Q-1098): the fixed labels are terms of a space with RDF on.
  const meta = withRdfFixedDefinitions(inlineResolvableRefs((space.meta ?? {}) as SpaceMeta));
  let names;
  try { names = addressNames(meta, options.source); } catch (err) {
    if (err instanceof TypeError) return refusal(HTTP.BAD_REQUEST, SCHEMA_RDF_BAD_PARAM, `sourceBase or sourceVocab: ${err.message}`);
    throw err;
  }
  knobs.hooks?.beforeMapping?.();
  // The mapping meets the types as they are STORED (R2): a type that is a reference to a library entry is kept whole there, and handed its
  // resolved copy it would be rebuilt as a concrete type that replaces the reference. The resolved meta serves the address names alone.
  const stored = space.meta?.typeSchemas ?? {};
  let answer: SchemaFromRdfAnswer;
  if (options.from.length > 0) {
    const held = Array.isArray(quads) ? quads as readonly Quad[] : [...quads];
    const asked = { from: options.from, mode: options.mode, names, stored, ...(options.maxReads === undefined ? {} : { maxReads: options.maxReads }) };
    let read: SchemaFromRdfAnswer | undefined = schemaFromRdf(held, asked);
    // An inverse pair whose direction the data decides (Q-776, A24): its labels are probed, and the file is read again with what the probe found.
    // A probe that fails throws (a store fault): it is never read as "no data", and nothing is proposed or written.
    if (read.refusals.length === 0 && read.probeLabels !== undefined) {
      const { probeLabels } = read;
      read = undefined; // the second answer replaces the first, and the two are never held together
      const labelsWithData = await labelsWithDataOf(spaceId, probeLabels);
      read = schemaFromRdf(held, { ...asked, labelsWithData });
    }
    if (read.refusals.length > 0) return mappingRefusal(read, options.nothing);
    const sources = sourcesByPlace(read.taken);
    answer = { ...read, changes: read.changes.map(c => ({ ...c, source: sourceOfChange(c, sources, options.from) })) };
  } else {
    // A schema inferred from the data alone reads no declaration: the mapping's own "space has types" question is asked all the same.
    const notEmpty = generateRefusal(options.mode, stored);
    answer = { typeSchemas: normalizedStored(stored), taken: [], notTaken: [], changes: [], refusals: notEmpty ? [notEmpty] : [], counts: { statements: 0, taken: 0, notTaken: 0, outside: 0 } };
    if (notEmpty) return mappingRefusal(answer, options.nothing);
  }
  let inferred: InferResult | undefined;
  if (options.infer) {
    // The inference reads the names after the declared answer, so a declared term is the file's and never inferred again; its types meet that
    // answer in `expand`, so a declared or stored definition stands (Q-755).
    const first = answer;
    const firstNames = addressNames(inlineResolvableRefs({ ...(space.meta ?? {}), typeSchemas: first.typeSchemas } as SpaceMeta), options.source);
    inferred = await options.infer({ typeSchemas: first.typeSchemas, names: firstNames, ...(knobs.hooks?.afterNameClaim ? { onClaim: knobs.hooks.afterNameClaim } : {}) });
    if (inferred.over) {
      return refusal(HTTP.TOO_LARGE, RDF_BOUND_EXCEEDED, inferBoundText(inferred.over.bound, inferred.over.limit), { bound: INFER_BOUND_KNOB[inferred.over.bound], limit: inferred.over.limit });
    }
    const met = meetStored('expand', inferred.built, first.typeSchemas, new Ledger(new Store(new Texts(Infinity))));
    answer = { ...first, typeSchemas: met.typeSchemas, changes: [...first.changes, ...met.changes.map(c => ({ ...c, source: 'data' as const }))] };
  }
  // No count of types refuses the proposal (Q-981): the settings write that stores it asks the schema's room (`schema-room.ts`).
  const { changed, added, changedCount } = changedTypesOf(answer);
  return {
    kind: 'proposed', changed, answer, version: space.meta?.version ?? 0, typesAdded: added, typesChanged: changedCount,
    ...(inferred ? { inferred: inferred.inferred, leaveOut: inferred.leaveOut, labelKeys: inferred.labelKeys } : {}),
  };
}

/**
 * The most labels the import probes for stored edges (Q-776, A7, A14): past it a file's inverse pairs are left undecided and named too-large,
 * never decided by order alone. Even, because a pair is two labels.
 */
export const INVERSE_PROBE_LABELS_MAX = 1_000;
/** The labels one probe read asks for (one `$in`). */
export const INVERSE_PROBE_CHUNK = 100;
/** The longest one probe read may take: a read past it fails, and the import with it. */
export const INVERSE_PROBE_MAX_MS = 5_000;
/** The longest the whole probe may take, all its reads together: a slow store fails the import within it, never after a read per chunk. */
export const INVERSE_PROBE_TOTAL_MS = 8_000;

/**
 * Which of `labels` hold stored edges in `spaceId`: one distinct read of the label (`distinctStringsOf`, a cursor) per chunk of {@link INVERSE_PROBE_CHUNK}, each bounded by
 * {@link INVERSE_PROBE_MAX_MS} and the whole by {@link INVERSE_PROBE_TOTAL_MS} (a read takes what is left of it), stopping at the first that
 * fails; `too-large` past {@link INVERSE_PROBE_LABELS_MAX} labels. A failed or late read is thrown, never answered as "no data" (A7): the
 * door answers it as the store's fault, and nothing is written. The `(label, _id)` index of the edges (the schema conversion run's page) serves
 * each read where the space has it; without it the read scans, which is what the deadline bounds.
 */
async function labelsWithDataOf(spaceId: string, asked: readonly string[]): Promise<ReadonlySet<string> | 'too-large'> {
  if (asked.length > INVERSE_PROBE_LABELS_MAX) return 'too-large';
  const edges = col<{ _id: string; label: string }>(spaceCollection(spaceId, 'edges'));
  const found = new Set<string>();
  const deadline = Date.now() + (knobs.probeTotalMs ?? INVERSE_PROBE_TOTAL_MS);
  for (let i = 0; i < asked.length; i += INVERSE_PROBE_CHUNK) {
    const left = deadline - Date.now();
    if (left <= 0) throw new StoreTimeout('the probe for the stored edges of the file\'s inverse pairs');
    let rows: unknown[];
    try {
      rows = await distinctStringsOf(edges, 'label', { label: { $in: asked.slice(i, i + INVERSE_PROBE_CHUNK) } }, { maxTimeMS: Math.min(INVERSE_PROBE_MAX_MS, left) });
    } catch (err) {
      throwIfStoreSide(err);
      throw err;
    }
    for (const label of rows) if (typeof label === 'string') found.add(label);
  }
  return found;
}

/** The inference step a data import hands the proposal: run on the declared answer's types and names (`schema-from-data.ts`). */
export type InferStep = (first: InferFirst) => Promise<InferResult>;

const sourceKey = (kind: KnowledgeType, type: string, prop?: string): string => JSON.stringify([kind, type, prop]);

/** The declarations the taken statements of each type (its properties' among them) and of each property are of, made once for all changes of an answer. */
function sourcesByPlace(taken: readonly TakenEntry[]): ReadonlyMap<string, ReadonlySet<SchemaSource>> {
  const out = new Map<string, Set<SchemaSource>>();
  const add = (key: string, source: SchemaSource): void => { (out.get(key) ?? out.set(key, new Set()).get(key)!).add(source); };
  for (const { where, source } of taken) {
    add(sourceKey(where.kind, where.type), source);
    if (where.prop !== undefined) add(sourceKey(where.kind, where.type, where.prop), source);
  }
  return out;
}

/** Which declarations a change of the declared answer came from: the OWL and RDFS axioms when one of its statements is theirs, else the shapes. */
function sourceOfChange(c: SchemaChange, sources: ReadonlyMap<string, ReadonlySet<SchemaSource>>, from: readonly SchemaSource[]): 'declared' | 'shacl' {
  const mine = sources.get(sourceKey(c.kind, c.type, c.prop));
  if (mine?.has('declared')) return 'declared';
  if (mine?.has('shacl')) return 'shacl';
  return from.includes('declared') ? 'declared' : 'shacl';
}

// ── The door ──────────────────────────────────────────────────────────────────────────────────────────────────

/** A door is reading a schema file: one at a time, instance-wide, from before the first byte until it answered. */
let doorHeld = false;

/** The settings write's body for a proposal: only the changed types, merged over the stored ones. */
const writeBodyOf = (p: SchemaProposal): Record<string, unknown> => ({ meta: { typeSchemas: p.changed }, typeSchemasMode: 'merge' });

/** What a door says of its own in a refusal of the steps below: what it did not do, and the body a networked refusal carries. */
export interface DoorSays { nothing: string; proposed: () => SchemaRdfImportBody }

/** A refusal of the planner or of the settings write, as the door's. */
function chainRefusal(status: number, body: { error: string; code?: string; [k: string]: unknown }, door: DoorSays): SchemaRdfImportRefusal {
  if (status === HTTP.PRECONDITION_FAILED) {
    return refusal(HTTP.PRECONDITION_FAILED, SCHEMA_RDF_CHANGED, `The space's schema changed while the file was read; ${door.nothing}: send the file again`);
  }
  if (body.code === SPACE_META_WRITE_NETWORKED) return networkedRefusal(door.proposed());
  if (body.code === RDF_TERM_CLASH) return refusal(HTTP.UNPROCESSABLE, RDF_TERM_CLASH, `${shownText(body.error)}; ${door.nothing}`);
  // Nothing is wrong with the file: it is answered as every write there is no room for, with the limit and what would be in use.
  if (body.code === NO_ROOM_CODE) {
    const { error, code: _code, ...figures } = body;
    return refusal(status, NO_ROOM_CODE, error, figures);
  }
  const closed = status === HTTP.CONFLICT && typeof body.code === 'string' ? body : null;
  if (closed) return refusal(status, closed.code!, closed.error);
  return refusal(HTTP.UNPROCESSABLE, SCHEMA_RDF_REFUSED, `The schema the file builds is refused by the space's rules; ${door.nothing}`, {
    // The causes of a label declaration or a type relation travel in the row, by id (Q-775 review F2): the editor words them, the sentence is English.
    reasons: [{ code: body.code ?? 'invalid-schema', message: shownText(body.error), ...(body.causes === undefined ? {} : { causes: body.causes }) }],
    reasonCount: 1,
  });
}

/** The refusal of a caller whose rungs do not reach `fields` of the settings write (a type's rules need `schema: admin`). */
function rungRefusal(fields: readonly string[], nothing: string): SchemaRdfImportRefusal {
  return refusal(HTTP.FORBIDDEN, SCHEMA_RDF_RUNG, `Not allowed to change ${fields.map(describeFieldRequirement).join(', ')}: ${nothing}`);
}

function networkedRefusal(proposed: SchemaRdfImportBody): SchemaRdfImportRefusal {
  return refusal(HTTP.CONFLICT, SCHEMA_RDF_NETWORKED,
    `Space '${proposed.space}' is in a network, where a schema change is the network's to vote on and this door opens no vote: `
    + 'send the proposed types (in proposed.typeSchemas) through PATCH /api/spaces/:id or schema_update; nothing was written', { proposed });
}

/** The audit pair: the planner's snapshot on a build, nothing of the schema on a dry run; the counts and flags on both, never a value of the file. */
function auditOf(body: SchemaRdfImportBody, plan: MetaUpdatePlan['audit'] | null): SchemaRdfImportDone['audit'] {
  const facts = {
    dryRun: body.dryRun, format: body.format, mode: body.mode, statements: body.counts.statements, taken: body.counts.taken,
    notTaken: body.counts.notTaken, typesAdded: body.counts.typesAdded, typesChanged: body.counts.typesChanged,
  };
  return plan ? { before: { ...plan.before }, after: { ...plan.after, ...facts } } : { before: {}, after: facts };
}

/** The body of a proposal, its lists capped: what a door answers, and what a networked refusal carries as `proposed`. */
export function proposedBodyOf(
  spaceId: string, how: { mode: SchemaMode; dryRun: boolean }, from: ProposalSource[], format: RdfFormat, proposal: SchemaProposal,
): SchemaRdfImportBody {
  const max = knobs.entriesNamedMax ?? SCHEMA_RDF_ENTRIES_NAMED_MAX;
  const a = proposal.answer;
  return {
    space: spaceId, mode: how.mode, from, format, dryRun: how.dryRun, written: false, version: proposal.version,
    typeSchemas: proposal.changed,
    changes: a.changes.slice(0, max).map(namedChange), taken: a.taken.slice(0, max).map(namedTaken), notTaken: a.notTaken.slice(0, max).map(namedNotTaken),
    counts: { ...a.counts, changes: a.changes.length, typesAdded: proposal.typesAdded, typesChanged: proposal.typesChanged },
    ...(proposal.inferred ? { inferred: namedInferred(proposal.inferred) } : {}),
  };
}

/** What a proposal is read from: the declarations a file states, and for a data import the records themselves (`data`, Q-755). */
export type ProposalSource = SchemaSource | 'data';

/** The caller as the planner and the notices read it: its id, rights and legacy admin flag, nothing else. */
function writeCallerOf(caller: SchemaRdfImportInput['caller']): WriteCaller {
  if (!caller) return {};
  return { ...(caller.id ? { id: caller.id } : {}), ...(caller.rights ? { rights: caller.rights } : {}) };
}

/** A proposal the write would take: the type schemas the space holds after it (stored form, `$ref`s kept), and its whole merged meta. */
export interface JudgedProposal {
  kind: 'judged';
  /** What the space's type schemas are after the write: the planner's merge, or the mapping's own on a space whose write would be a vote. */
  merged: SpaceMeta['typeSchemas'];
  /** The planner's merged meta, from which the stored schema's fingerprint after the write is read; `undefined` where the write would be a vote. */
  mergedMeta: SpaceMeta | undefined;
}

/**
 * Judge `proposal` as its write would, without writing: the field rungs first (a file whose shapes give a type rules needs `schema: admin`), asked
 * by the write act's one function, then the planner's verdict. The step the schema door and the data import's schema option (Q-955) share, so a
 * dry run of either is refused what its write is refused: the room check (the size bound and the storage limits, `schemaRoomRefusal`) is asked here
 * too, so a dry run does not answer 200 where the write answers 507 `storage_exceeded`, or 422 `schema_rdf_refused` with the reason `schema_too_large`.
 * `dryRun`: no write follows, so a refusal of the room check is not counted as a refused one.
 */
export async function judgeSchemaProposal(
  spaceId: string, proposal: SchemaProposal, caller: SchemaRdfImportInput['caller'], door: DoorSays, dryRun: boolean,
): Promise<JudgedProposal | SchemaRdfImportRefusal> {
  const instanceAdmin = !!caller && isInstanceAdmin(caller);
  const fields = fieldRefusalsOf(spaceId, writeBodyOf(proposal), { rights: caller?.rights, instanceAdmin });
  if (fields.length > 0) return rungRefusal(fields, door.nothing);
  const space = getConfig().spaces.find(s => s.id === spaceId);
  const verdict = planSpaceMetaUpdate({ spaceId, space, body: writeBodyOf(proposal), ifMatch: String(proposal.version), caller: writeCallerOf(caller) });
  if (!verdict.ok) return chainRefusal(verdict.refusal.status, verdict.refusal.body as { error: string; code?: string; [k: string]: unknown }, door);
  const mergedMeta = verdict.plan.mergedMeta as SpaceMeta | undefined;
  // Where the write would be a vote (no merged meta), the proposal is asked of the round's own door, as a networked PATCH is: when proposed.
  const room = mergedMeta === undefined ? null : await schemaRoomRefusal(spaceId, space?.meta, mergedMeta, { onlyTried: dryRun });
  if (room) return chainRefusal(room.status, room.body, door);
  const merged = (mergedMeta?.typeSchemas ?? proposal.answer.typeSchemas) as SpaceMeta['typeSchemas'];
  return { kind: 'judged', merged: structuredClone(merged), mergedMeta };
}

/** A proposal written: the outcome's version, the audit pair the planner took, and the notices a PATCH of the same change answers. */
export interface WrittenProposal { kind: 'written'; version: number; audit: MetaUpdatePlan['audit']; notice: Record<string, unknown> }

/**
 * Write `proposal` through the settings write act, with the version it read as `ifMatch` and a networked space refused rather than voted on.
 * Every answer of the write other than an applied one is a refusal with the schema door's codes: the rungs (`schema_rdf_rung`), a lost space,
 * a moved version (`schema_rdf_changed`), a networked space or an outcome that is not applied (`schema_rdf_networked`), the hold, the planner.
 * A caller cannot leave an answer unmapped: there is no other way out of this function.
 */
export async function writeSchemaProposal(input: {
  spaceId: string; proposal: SchemaProposal; caller: SchemaRdfImportInput['caller']; rateKey: string; door: DoorSays;
}): Promise<WrittenProposal | SchemaRdfImportRefusal> {
  const { spaceId, proposal, caller } = input;
  const instanceAdmin = !!caller && isInstanceAdmin(caller);
  const written = await writeSpaceMeta({
    spaceId, body: writeBodyOf(proposal), ifMatch: String(proposal.version),
    caller: { record: writeCallerOf(caller), rights: caller?.rights, instanceAdmin },
    rateKey: input.rateKey, refuseIfNetworked: true,
  });
  if (written.kind === 'fields-refused') return rungRefusal(written.fields, input.door.nothing);
  if (written.kind === 'lost') {
    const lost = lostSpaceAnswer(null, spaceId);
    return refusal(lost.status, lost.body.code ?? SPACE_NOT_FOUND, lost.body.error);
  }
  if (written.kind === 'refused') return chainRefusal(written.status, written.body, input.door);
  if (written.outcome.outcome !== 'applied') return networkedRefusal(input.door.proposed());
  return { kind: 'written', version: written.outcome.space.meta?.version ?? proposal.version, audit: written.audit, notice: written.notice };
}

/**
 * Build or dry-run a schema from an RDF file for a door. Never throws for a caller's mistake or the space's state: every refusal is an answer.
 * A fault that is neither (the store, the disk) is thrown to the door.
 */
export async function schemaRdfImportAct(input: SchemaRdfImportInput): Promise<SchemaRdfImportAnswer> {
  const parsed = SchemaRdfImportParams.safeParse(paramsOf(input.params));
  if (!parsed.success) return refusal(HTTP.BAD_REQUEST, SCHEMA_RDF_BAD_PARAM, refusalOfParse(parsed.error).error);
  const p = parsed.data;
  const dryRun = p.dryRun === true;
  const cfg = getConfig();
  const unknown = unknownSpaceAnswer(null, input.spaceId, false, cfg);
  if (unknown) return refusal(unknown.status, unknown.body.code ?? SPACE_NOT_FOUND, unknown.body.error);
  // The rung (`schema: write`, a dry run too, amendment A10) is the doors' guard's: the route's `ROUTE_RIGHTS` row and the tool's
  // `TOOL_RIGHTS` row. The settings write's field rungs raise a file with rules to `admin` (`schema_rdf_rung` below).
  const state = rdfSpaceState(cfg, input.spaceId, input.caller, schemaFingerprintOf);
  if (!state.ok) return refusal(state.status, state.code, state.error, state.detail);
  // The import's hold, asked on every path before a byte is read: a dry run would answer by a schema the import may yet see change.
  try { assertSchemaWritable(input.spaceId); } catch (err) {
    const closed = spaceWriteClosedAnswer(err);
    if (!closed) throw err;
    return refusal(closed.status, closed.body.code, closed.body.error);
  }
  // A fixed label (in the resolved meta while RDF is on) is no type of the space's own: a space holding only those is empty.
  const ownTypes = Object.entries(state.meta.typeSchemas ?? {}).some(([kind, m]) => m && Object.entries(m).some(([type, def]) => !isFixedDefinition(kind, type, def)));
  if (p.mode === 'generate' && ownTypes) {
    return refusal(HTTP.CONFLICT, SCHEMA_RDF_NOT_EMPTY, 'generate builds into a space with no type, and this one has types: use expand or update; nothing was written');
  }
  const read = rdfFormatOf(p.format, input.contentType, input.contentEncoding, 'the schema import');
  if (!read.ok) return read.refusal;
  if (doorHeld) return refusal(HTTP.CONFLICT, SCHEMA_RDF_BUSY, 'Another schema file is being read on this instance: try again when it has been answered');
  doorHeld = true;
  try {
    return await readAndBuild(input, p, dryRun, read.format);
  } finally {
    doorHeld = false;
  }
}

/** The quads of the body, collected as far as the bounds of one reading go, or the bound they pass. */
async function quadsWithin(input: SchemaRdfImportInput, format: RdfFormat): Promise<readonly Quad[] | SchemaBound> {
  // No idle bound of the door's own unless a test sets one: the upload pace (and its test knob) applies, as at every door (Q-953, F5).
  const body = counted(input.body, knobs.bodyMaxBytes ?? SCHEMA_RDF_BODY_MAX_BYTES, 'schema-rdf', knobs.uploadIdleMs);
  const intake = new SchemaIntake(knobs.maxQuads, knobs.maxReads);
  for await (const q of parseRdf(body, format, { bounds: { maxInflatedBytes: SCHEMA_RDF_INFLATED_MAX_BYTES } })) {
    const bound = intake.add(q);
    if (bound !== null) return bound;
  }
  return intake.quads;
}

/** The body read under the bounds, the proposal, the planner's verdict, then the dry answer, the networked refusal or the write. */
async function readAndBuild(input: SchemaRdfImportInput, p: SchemaRdfImportParamsT, dryRun: boolean, format: RdfFormat): Promise<SchemaRdfImportAnswer> {
  let quads: readonly Quad[] | SchemaBound;
  try {
    quads = await quadsWithin(input, format);
  } catch (err) {
    if (err instanceof BodyTooLarge) {
      return refusal(HTTP.TOO_LARGE, RDF_BOUND_EXCEEDED, `The body is over the schema import's byte bound (${err.limit} bytes); ${NOTHING_BUILT}`, { bound: BODY_BOUND, limit: err.limit });
    }
    const answer = rdfDocumentRefusalOf(err, format, NOTHING_BUILT);
    if (answer) return answer;
    throw err;
  }
  if ('limit' in quads) return schemaBoundRefusal(quads, 'statements, the most a schema file may hold', NOTHING_BUILT);
  const from = [...(p.from ?? SCHEMA_RDF_FROM_DEFAULT)];
  const source: SourceNames | undefined = p.sourceBase === undefined ? undefined : { base: p.sourceBase, ...(p.sourceVocab !== undefined ? { vocab: p.sourceVocab } : {}) };
  const proposal = await proposeSchemaFromRdf(input.spaceId, quads, { from, mode: p.mode, ...(source ? { source } : {}), maxReads: knobs.maxReads, nothing: NOTHING_BUILT });
  if (proposal.kind === 'refused') return proposal;
  const proposed = proposedBodyOf(input.spaceId, { mode: p.mode, dryRun }, from, format, proposal);

  // What the write would refuse, the dry run refuses (the shared judgement: the field rungs, then the planner's verdict).
  const door: DoorSays = { nothing: NOTHING_BUILT, proposed: () => proposed };
  const judged = await judgeSchemaProposal(input.spaceId, proposal, input.caller, door, dryRun);
  if (judged.kind === 'refused') return judged;
  // A dry run writes nothing, and a build that changes nothing writes nothing either (R3): a write raises the version and pushes a history
  // snapshot, and a space in a network would be refused for a vote that has nothing to carry. Whether the space is in a network is asked once,
  // by the settings write below (`refuseIfNetworked`), whose refusal `chainRefusal` answers with the proposal.
  if (dryRun || proposal.answer.changes.length === 0) return { kind: 'done', status: HTTP.OK, body: proposed, audit: auditOf(proposed, null) };

  knobs.hooks?.beforeWrite?.();
  const written = await writeSchemaProposal({ spaceId: input.spaceId, proposal, caller: input.caller, rateKey: input.rateKey, door });
  if (written.kind === 'refused') return written;
  const body: SchemaRdfImportBody = { ...proposed, written: true, version: written.version, ...written.notice };
  return { kind: 'done', status: HTTP.OK, body, audit: auditOf(body, written.audit) };
}
