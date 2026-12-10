import { TYPE_FIELD } from './ttl.js';
import type { KnowledgeType, BrainEmbedRecordType } from '../config/types.js';
import { getSpaceMeta } from '../spaces/schema-validation.js';
import { RECORD_SUPPRESS_FIELD, parseRecordFlag } from './record-flag.js';
import { col, asFilter } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { NOT_A_FLAGGED_ROW } from '../files/live-file-row.js';
import { walkUpFileChains } from '../files/ancestry.js';

/**
 * Should this record be embedded at all?
 *
 * ## Why the tiers, and why THIS order
 *
 * Asked by an operator for records that are **state rather than prose**: a queue row whose name and
 * description never change, whose weight is PATCHed every tick, and which nobody will ever search for by
 * meaning. Each of those writes re-embedded text byte-identical to the last, ~4,800 times a day, producing a
 * vector that already existed.
 *
 * `record > schema > space`, matching `retention` exactly (owner decision). Two tiered settings that resolve
 * differently is the kind of thing nobody discovers until it is wrong, and there is no reason for this one to
 * be novel.
 *
 * ## Suppresses the WRITE, not the read
 *
 * The operator was explicit: excluding from search while still computing the vector saves nothing, because
 * the cost is the embedding call. So this is consulted where a vector is WRITTEN.
 *
 * ## The edge trap
 *
 * A schema is looked up by the record's type field, and **edges key on `label` while everything else keys on
 * `type`**. `EdgeDoc` carries both, so reading `type` for an edge finds a schema that is never there and
 * looks like it worked — the suppression would silently never apply to the one record kind the owner
 * specifically widened this to cover. `TYPE_FIELD` already encodes that and is reused rather than re-derived.
 */
export interface SuppressInputs {
  /** The per-record flag, if the record carries one. `undefined` means "not stated". */
  record?: boolean | undefined;
  /** The type schema for this record's type, if any. */
  schema?: { suppressEmbeddings?: boolean } | undefined;
  /** The space-wide setting from the Danger Zone. */
  space?: boolean | undefined;
}

/** `record > schema > space`, with "not stated" falling through rather than counting as `false`. */
export function embeddingSuppressed(i: SuppressInputs): boolean {
  if (i.record !== undefined) return i.record;
  if (i.schema?.suppressEmbeddings !== undefined) return i.schema.suppressEmbeddings;
  return i.space === true;
}

/**
 * ## One name for the record tier, and only one
 *
 * The per-record tier was called `excludeFromVectorSearch` until 3.1.0 while the two tiers below it were
 * already called `suppressEmbeddings`. Owner-raised 2026-08-15: the old name reads as *removed from
 * search*, which would include traversal, and it does not — the flag is implemented as the ABSENCE of a
 * vector, so `query`, `list`, `get`, the `traverse` tool and recall's own `traverse` expansion all still
 * reach the record. `suppressEmbeddings` names what actually happens, at every tier.
 *
 * ## The old spelling is GONE as of 4.0 (`D-6`), both halves at once
 *
 * It survived as an input alias AND as a stored key written beside this one, because these are per-space
 * collections that replicate by whole-document `replaceOne`, last-writer-wins by seq — not a field merge.
 * A peer on a pre-3.1.0 build rewriting a normalised record would drop a field it does not know, and the
 * record it re-embeds is one its owner asked to keep unembedded: a suppressed record becoming rankable
 * again, plus the model call that was the point of suppressing it.
 *
 * **What made it safe to drop is the peer floor (`N-1`), not time passing.** The floor is this instance's
 * own MAJOR, so a 4.x build refuses every 3.x peer and no peer that could strip the mark is on the
 * network. `release-gate.mjs` refuses a tag below 4.0 while this key is absent, which is where that
 * assumption is actually tested.
 *
 * **Both halves went together, deliberately.** Leaving the stored key and dropping the input means a
 * record already carrying it keeps working while nobody can set it — two spellings, one readable.
 * Dropping the stored key and keeping the input means a caller is told 201 for a field that is written
 * and never read. Either alone is worse than both staying.
 *
 * No stored-value migration is needed: every write since 3.1.0 has set this key, and a record that
 * carries only the legacy one predates 3.1.0 — which the floor now excludes from the network anyway.
 */
export { RECORD_SUPPRESS_FIELD } from './record-flag.js';

/**
 * The JSON-schema fragment for `suppressEmbeddings`, published by every tool that takes it: the four update tools and `save_edge`, and the edge
 * nested in a record write (`edgeInputSchema`, the one list `save_bulk` judges a nested edge's keys against). It lives here, beside the behaviour
 * it describes, and not in `mcp/tools/shared.ts` (which re-exports it), because `brain/` may not import the MCP transport.
 */
export const SUPPRESS_EMBEDDINGS_SCHEMA = {
  type: 'boolean',
  description:
    'Retire this record from semantic RANKING. Implemented as the ABSENCE of a vector, NOT a query-time '
    + 'filter: a suppressed record cannot be RANKED by recall even deliberately, because there is no vector '
    + 'to rank. Everything that does not rank still reaches it in full — filter, list, get, the `graph_traverse` '
    + 'tool, AND recall\'s own `traverse` expansion, which walks edges out of a match and never consults a '
    + 'vector. So a record suppressed here is still findable through its relationships; it just stops '
    + 'competing on meaning. May be the only field you send — retiring a record is a complete edit.\n\n'
    + 'THIS IS THE TOP OF THREE TIERS OF ONE SWITCH, ALL THREE SPELLED THE SAME. A type schema carries '
    + '`suppressEmbeddings`, and so does the space; they resolve `record > schema > space`, the same order '
    + '`ttlDays` uses. So when a record is unembedded and this field is not why, check `space_meta` — '
    + 'the tier below is answering.\n\n'
    + '`false` MEANS "NOT STATED", NOT "DO EMBED". It falls through to the tiers below rather than '
    + 'overriding them, so setting it false CANNOT re-embed a record whose type or space suppresses '
    + 'embedding — the suppression there still wins, and the write succeeds while nothing changes. On a '
    + 'record that no other tier suppresses, false does restore the vector.',
} as const;

/**
 * The record tier's value for a stored document.
 *
 * Returns `true` or `undefined` and never `false`, which is not a rounding of the stored value but the tier
 * rule: **`false` means "not stated"** and must fall THROUGH to the schema and space tiers rather than
 * overriding them. Returning `false` here would make the space-wide switch do nothing for any record that
 * had ever been explicitly un-suppressed.
 *
 */
export function recordSuppression(doc: Record<string, unknown> | undefined): true | undefined {
  const v = doc?.[RECORD_SUPPRESS_FIELD];
  return v === true ? true : undefined;
}

/**
 * Would the record a write LEAVES be suppressed? The record tier from the write when it states one, and from
 * the STORED record when it does not (`Q-194`).
 *
 * Asked with the payload alone, a write that did not restate the flag read as "not suppressed" and an inline
 * embed stored a vector on a record its author had retired from meaning-ranked search — `upsertEntity`,
 * `saveFact`, `createChrono`, `upsertEdge` and the merge each did. The stored flag is the forgettable half, so
 * it is this function's to read, not each writer's.
 *
 * @param typed the fields the type tier keys on as the record will have them (`type`, or `label` for an edge).
 */
export function suppressedAfterWrite(
  spaceId: string,
  recordType: BrainEmbedRecordType,
  stored: Record<string, unknown> | null | undefined,
  typed: Record<string, unknown>,
  stated: boolean | undefined,
  /**
   * The meta the write judges with, when it is not the stored one: the plan schema an import proposes (`planMetaFor`), whose type tier decides
   * for the record the import will leave (review F7). Omitted, the stored meta is read, as for every door.
   */
  meta?: ReturnType<typeof getSpaceMeta>,
): boolean {
  return embeddingSuppressedFor(spaceId, recordType, {
    ...typed,
    [RECORD_SUPPRESS_FIELD]: stated !== undefined ? stated : stored?.[RECORD_SUPPRESS_FIELD],
  }, meta === undefined ? getSpaceMeta(spaceId) : meta);
}

/** Mongo fragment matching the records the record tier does NOT suppress. */
export function recordNotSuppressedFilter(): Record<string, unknown> {
  return { [RECORD_SUPPRESS_FIELD]: { $ne: true } };
}

/**
 * Read the record tier out of a request body or a set of MCP tool args.
 *
 * One parser for both doors, because this is exactly the shape that goes wrong here: the same rule written
 * twice, one copy validating and the other checking only `typeof === 'boolean'` and silently dropping
 * anything else. `undefined` means the caller said nothing; the refusal text is shared so a `400` and a tool
 * error read identically.
 *
 * The pre-3.1.0 spelling is no longer accepted (`D-6`). It was an input alias for as long as the stored key
 * existed — refusing a name the database depended on would have been the worse half — and both left at
 * once, which is why a caller sending it now gets a refusal rather than a silent drop.
 */
export function parseRecordSuppression(
  body: unknown,
): { ok: true; value: boolean | undefined } | { ok: false; error: string } {
  return parseRecordFlag(body, RECORD_SUPPRESS_FIELD);
}

/**
 * The type name to look a schema up by, for a given record.
 *
 * Exported because the caller has the document and this file has the rule. Returning `undefined` rather than
 * guessing keeps an untyped record out of the schema tier instead of matching some other type's schema.
 */
export function schemaKeyFor(
  kind: KnowledgeType,
  doc: Record<string, unknown> | undefined,
): string | undefined {
  const field = TYPE_FIELD[kind];
  const v = doc?.[field];
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

/**
 * Would a record of this shape be embedded, or suppressed? The three-tier resolution, callable BEFORE a write.
 *
 * ## Why this had to be extractable
 *
 * The comment below used to say *"this is the single place the flag has any effect. Every writer of a vector
 * reaches this function"* — and that was not true. The four creators (`fact.ts`, `entities.ts`, `chrono.ts`,
 * `edges.ts`) compute the vector INLINE when the caller asks for `waitForEmbedding`, `checkDuplicates` or
 * `checkContradictions`, and then skip the enqueue precisely because they already have one. The enqueue was
 * the only path that consulted suppression, so the inline path stored a vector the flag forbids and nothing
 * ever came back to remove it.
 *
 * **The default MCP write hit this**: `checkDuplicates` defaults to `true` on those tools, so an ordinary
 * `saveFact` into a suppressed space stored a vector, every time, and the operator's setting did nothing they
 * could see. `suppressEmbeddings` is implemented AS the absence of a vector — there is no query-time filter —
 * so a stored vector is not a cosmetic inconsistency, it is the feature not working.
 *
 * One function, both callers: the queue asks it about a stored document and a creator asks it about the
 * document it is about to store. A second copy of a three-tier resolution is exactly the drift this codebase
 * names as its most frequent defect, and this one already had a comment claiming the copy did not exist.
 *
 * `doc` need only carry what the decision reads — the record's own `suppressEmbeddings` and its type field
 * (`label` for an edge, `type` for the rest, which `schemaKeyFor` already encodes). A creator can pass the two
 * fields it has before the document is assembled.
 */
export function embeddingSuppressedFor(
  spaceId: string,
  recordType: BrainEmbedRecordType,
  doc: Record<string, unknown>,
  /**
   * The space's meta, when the caller resolved it once for a whole batch (`enqueueIngestedRecords`). Omitted,
   * it is resolved here — the same lookup, so a caller cannot pass a different space's tiers by forgetting.
   */
  meta: ReturnType<typeof getSpaceMeta> = getSpaceMeta(spaceId),
): boolean {
  // A FILE has no type and therefore no type schema — the same asymmetry `TtlBucket` exists to name. So a file
  // skips the middle tier entirely and is governed by the record flag or the space setting. Narrowing here
  // rather than casting, because a cast would silently index `typeSchemas` with `'file'` and always miss.
  const knowledgeType: KnowledgeType | undefined = recordType === 'file' ? undefined : recordType;
  const schemaKey = knowledgeType === undefined ? undefined : schemaKeyFor(knowledgeType, doc);
  return embeddingSuppressed({
    record: recordSuppression(doc),
    schema: knowledgeType === undefined || schemaKey === undefined
      ? undefined
      : meta?.typeSchemas?.[knowledgeType]?.[schemaKey],
    space: meta?.suppressEmbeddings === true,
  });
}

/**
 * Whether a derived record's ANCESTORS say its embeddings are suppressed — the half of {@link fileEmbeddingSuppressed}
 * that reads other rows.
 *
 * A chunk carries no flag of its own: its owner set one on the file. Read only one level up, the caption chunk of an
 * image extracted from a suppressed document would still embed, because the extracted image is the parent and the
 * document is the grandparent. A missing ancestor counts as suppressed — fail closed, because the alternative sends
 * the passage to an embedder that may be external, against a choice nobody can see any more. A flagged ancestor reads
 * as missing, which is the right answer too: nothing derived from a deleted file should be handed to an embedder.
 *
 * The walk is `files/ancestry.ts`'s, the one the move plan and the leaked-rows repair read their chains by, and it stops
 * at the first ancestor that carries the flag, so a record whose parent is suppressed costs one read.
 */
async function ancestorsSuppressed(
  spaceId: string,
  files: ReadonlyArray<Record<string, unknown>>,
): Promise<FileSuppression[]> {
  const starts = new Map<string, string>();
  files.forEach((file, i) => {
    const parentId = file['parentFileId'];
    if (typeof parentId === 'string') starts.set(String(i), parentId);
  });
  if (starts.size === 0) return files.map(() => null);
  const chains = await walkUpFileChains(spaceId, starts, {
    fields: { [RECORD_SUPPRESS_FIELD]: 1 },
    stopWhen: ancestor => recordSuppression({ ...ancestor }) === true,
  });
  return files.map((_, i) => {
    const end = chains.get(String(i))?.result.end;
    return end === 'stopped' ? 'suppressed' : end === 'gone' ? 'orphan' : null;
  });
}

/**
 * A file row's answer to the file question, saying WHY when it is suppressed:
 *
 * - `suppressed`: its own two tiers say so, or an ancestor carries the flag;
 * - `orphan`: a derived row whose ancestor is missing, or flagged (a deleted file reads as missing). Suppressed too (fail closed),
 *   but a row awaiting the chunk sweep rather than one an operator retired, which the backfill must not report as "the setting is
 *   still on" (`skippedSuppressed`);
 * - `null`: not suppressed.
 */
export type FileSuppression = 'suppressed' | 'orphan' | null;

/**
 * Would this FILE row hold a vector? The one answer for every writer of a vector onto a file row: the embed queue
 * (`embedStoredRecord`) and the producers that turn a file into passages (`storeConversionResults`, the image, audio
 * and video embedders), through {@link storedFileEmbeddingSuppressed}.
 *
 * ## What this prevents
 *
 * `suppressEmbeddings` is implemented AS the absence of a vector. The queue honoured it, and the four producers
 * above did not (Q-255): a file the operator had retired from meaning-ranked search kept a vector on every passage its
 * conversion or media job produced — found by exactly the mechanism the flag exists to switch off, and sent to an
 * embedder that may be external. The ancestor walk lived privately in the queue, so a producer that wanted it would
 * have written a second copy; it is here, once.
 *
 * A file has TWO tiers (record, space) — no type, so no type schema — which `embeddingSuppressedFor` already
 * resolves for `'file'`. On top of that a DERIVED row (a chunk, a converted or extracted copy, a caption chunk) is
 * suppressed when any ancestor is, up to {@link MAX_ANCESTRY}, or when an ancestor is missing.
 *
 * @param file the file row, or the fields a decision reads: its own `suppressEmbeddings` and its `parentFileId`.
 */
export async function fileEmbeddingSuppressed(spaceId: string, file: Record<string, unknown>): Promise<boolean> {
  return (await fileEmbeddingSuppressedMany(spaceId, [file]))[0] !== null;
}

/**
 * {@link fileEmbeddingSuppressed} for a page of file rows, in order, with the ancestors of every derived row read in ONE walk
 * (one read per level for the page, `walkUpFileChains`), so the backfill's walk asks the worker's own question without a read
 * per row. The worker asks it through {@link fileEmbeddingSuppressed}, so the two ask one spelling.
 */
export async function fileEmbeddingSuppressedMany(
  spaceId: string,
  files: ReadonlyArray<Record<string, unknown>>,
): Promise<FileSuppression[]> {
  const meta = getSpaceMeta(spaceId);
  const own = files.map(file => embeddingSuppressedFor(spaceId, 'file', file, meta));
  // Only the rows their own tiers leave open are walked: a row suppressed by its own tiers needs no ancestor read.
  const open = files.filter((_, i) => !own[i]);
  const byAncestor = await ancestorsSuppressed(spaceId, open);
  let next = 0;
  return own.map(suppressed => (suppressed ? 'suppressed' : byAncestor[next++] ?? null));
}

/**
 * The suppression question of ANY record kind, for a page of stored documents of one kind, in order: the worker's, the reindex
 * walk's and the backfill walk's one answer.
 *
 * A FILE row asks the file question (its two tiers, then its ancestors, read for the page in one walk) and may be `orphan`; every
 * other kind has no ancestors, so `embeddingSuppressedFor` answers and the result is `suppressed` or `null`. The kind split is written
 * here and nowhere else (`suppression-is-asked-through-one-module` holds the callers to it): three sites each wrote
 * `kind === 'file' ? fileQuestion : recordQuestion`, and a fourth that forgot the file half would re-queue a chunk of a suppressed
 * file on every call for ever.
 */
export async function recordSuppressedMany(
  spaceId: string,
  kind: BrainEmbedRecordType,
  docs: ReadonlyArray<Record<string, unknown>>,
): Promise<FileSuppression[]> {
  if (kind === 'file') return fileEmbeddingSuppressedMany(spaceId, docs);
  const meta = getSpaceMeta(spaceId);
  return docs.map(doc => (embeddingSuppressedFor(spaceId, kind, doc, meta) ? 'suppressed' : null));
}

/**
 * {@link fileEmbeddingSuppressed} for the file a JOB was claimed for, which is all a producer is given: its id.
 *
 * The row is read HERE, so a producer cannot decide from a copy it kept across the job. **A row that is not there
 * counts as suppressed** — the same fail-closed rule as a missing ancestor — and is not an embed failure: the job
 * did nothing wrong and a retry could not change it. A producer asks ONCE at its entry (one job, one answer), never
 * per chunk or per segment.
 */
export async function storedFileEmbeddingSuppressed(spaceId: string, fileId: string): Promise<boolean> {
  const row = await col(spaceCollection(spaceId, 'files')).findOne(
    // As above: a flagged row reads as missing and so as suppressed, so a job holding only the file's id writes no
    // vectors for a deleted file and is not a failure for it.
    asFilter({ _id: fileId, ...NOT_A_FLAGGED_ROW }),
    { projection: { parentFileId: 1, [RECORD_SUPPRESS_FIELD]: 1 } },
  ) as Record<string, unknown> | null;
  return row === null || await fileEmbeddingSuppressed(spaceId, row);
}
