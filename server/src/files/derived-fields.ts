/**
 * What THIS instance derived from a file's bytes, and the ONE place every such field is written (`Q-240`, `Q-418`).
 *
 * ## The question this module answers
 *
 * *"Is the file this row belongs to still live, and where does a write of what its bytes produced land?"* A files row
 * carries two kinds of field. The AUTHORED ones (`description`, `tags`, `properties`, `author`, `seq`, `updatedAt`...)
 * are what `brain/merkle.ts` hashes (`FILE_HASH_PROJECTION`) and what replicates. The DERIVED ones — the vector and the
 * model that made it, `matchedText`, `excerpt`, the processing marks (`embeddingStatus`, `mediaJobError`, `mediaType`,
 * `chunkCount`, `convertedFileId`, `conversionError`), and the content and vectors of the chunk, caption and face rows
 * a file produces — are computed from this instance's copy of the bytes: never hashed, never sent.
 *
 * ## What it prevents, and the second half is newer than the first
 *
 * **The hashed field a writer adds by accident.** Nine writers said `{ $set: { embeddingStatus, updatedAt: now } }` each
 * in its own place. `updatedAt` is hashed, so a file that arrived from a peer carried the peer's stamp until this
 * instance's worker ran and this instance's after, and two instances holding identical data reported
 * `MERKLE_DIVERGENCE` over a status mark each had made on its own copy. The one-line `updatedAt` was the part nothing
 * stopped a writer adding.
 *
 * **The write that lands after the file was deleted.** A media job reads a file, spends a long step on it (a vision
 * call, a transcription, an embedding) and then writes. A delete inside that step flags the FILE's row
 * (`softDeleteFileMeta`) and removes the chunk rows it can see; the job then writes the rest — a vector onto an audit
 * row, a caption nobody can reach, a face row recall still finds. Every one of those writes filtered on the row it was
 * writing and asked nothing about the file it belonged to, and **a chunk row never carries `deletedAt`**: the flag sits
 * on the parent, so a predicate on the chunk asks the wrong row's question. That is the forgettable part, so it is
 * INSIDE here — a caller cannot drop it, because a caller does not write the field.
 *
 * ## The tiers, because the question is not the same for both
 *
 * A TOP-LEVEL row asks about itself: the write carries `NOT_A_FLAGGED_ROW` in its own filter, so a flagged row simply
 * does not match. A CHUNK, caption or face row asks about its PARENT: the parent is read first, and a write for a
 * parent that is gone or flagged is not made at all. Not making it is **not a failure** — the file was deleted, which is
 * the right outcome and nothing an operator needs told about; the caller gets `gone` and reports nothing.
 *
 * ## Absent is untouched, `undefined` is removed
 *
 * A key that is not in the argument is left as it is. A key present with the value `undefined` is `$unset` — what the
 * retry and the failure mark meant by `mediaJobError: undefined` while the driver stored it as `null`, which is not
 * the same as a row nothing has touched.
 *
 * ## The local-only set is derived, not listed
 *
 * `localFileFields()` is every `FileMetaDoc` key the divergence hash does not see (`FILE_HASH_PROJECTION`, an
 * inclusion list, exported by `brain/merkle.ts` for this), less the two identity keys that are not hashed and
 * not local either (below). It replaces `LOCAL_FILE_FIELDS` in `file-meta.ts`, a hand-written three, which is how a
 * fourth local field would have stamped `updatedAt` from `updateFileMeta` the day somebody forgot to add it to the list.
 * The key list is typed `Record<keyof FileMetaDoc, true>`, so the COMPILER holds it complete: a field added to
 * `FileMetaDoc` and to neither this nor the hash fails the build.
 *
 * ## The one exception, named rather than hidden
 *
 * {@link setDerivedDescriptionIfUnset} writes a field that IS hashed and DOES replicate. A description derived from the
 * bytes is still the file's description: the publisher derives its own and that one travels, which is why the write is
 * restricted to a file this instance authored and stamps a seq like any authored write. It lives here because what it
 * writes is derived from bytes, and because it was one of the writers landing a description on a deleted file.
 *
 * `a-files-derived-fields-are-written-by-one-module` holds the rule over the tree: a write that touches a derived field
 * anywhere else fails, and `a-file-row-derived-fields-write-goes-through-one-function` holds the processing half of it.
 */
import { col, asFilter, asUpdate, asDoc } from '../db/mongo.js';
import { spaceCollection, type SpacePart } from '../db/space-collection.js';
import { FILE_HASH_PROJECTION } from '../brain/merkle.js';
import { RETAGGED_FIELDS } from '../sync/retagged-fields.js';
// The vector's fields (the vector, its model and its mark) are the module's, never spelled here: a field the vector gains goes with it (Q-941).
import { UNSET_VECTOR } from '../sync/local-only-fields.js';
import { MACHINE_MADE_SOURCES, type MachineMadeSource } from './machine-made-sources.js';
import { NOT_A_FLAGGED_ROW } from './live-file-row.js';
import { versionsFor, type VersionAllocation } from '../util/version-stamp.js';
import { withLandingStamp, localRow } from '../sync/record-position-stream.js';
import { atReadSeq } from '../db/at-read-seq.js';
import { RecordVersionAtCeiling } from '../brain/write-precondition.js';
import { warnOnce } from '../util/warn-once.js';
import { log, peerText } from '../util/log.js';
import { deliveredByAPeer } from '../sync/delivered-by.js';
import { writtenHereFilter } from '../sync/written-here.js';
import { authorRef } from '../config/author.js';
import { toDocId } from '../util/paths.js';
import { inChunks } from '../util/chunks.js';
import { READ_CHUNK } from '../db/read-by-id.js';
import { requeueEmbedWorkOfChangedRow, retireEmbedWorkOfRemovedRows } from './file-embed-work.js';
import type { ClientSession } from 'mongodb';
import type { FileMetaDoc } from '../config/types.js';
import { writeUnderClaim, type JobClaim } from './media/lease.js';
import { BRAIN_COLLECTIONS, type BrainCollection } from '../config/types-knowledge.js';
import { assertSpaceTakesWrites, isSpaceNotWritable } from '../spaces/space-write-gate.js';

/**
 * The processing state of a top-level file row. Every field is local: derived from this instance's copy of the bytes.
 *
 * `undefined` as a value removes the field; leaving a key out leaves it alone.
 */
export interface FileProcessingState {
  embeddingStatus?: NonNullable<FileMetaDoc['embeddingStatus']> | undefined;
  mediaJobError?: string | undefined;
  mediaType?: NonNullable<FileMetaDoc['mediaType']> | undefined;
  chunkCount?: number | undefined;
  convertedFileId?: string | undefined;
  conversionError?: string | undefined;
}

/**
 * The state of a file nothing was done with: every key of `FileProcessingState`, held complete by the compiler, each removed. A caller whose
 * state is the whole of what a record may say lays it over this one, so nothing said before stays.
 */
export const NO_PROCESSING_STATE: Readonly<Record<keyof FileProcessingState, undefined>> = {
  embeddingStatus: undefined, mediaJobError: undefined, mediaType: undefined, chunkCount: undefined, convertedFileId: undefined, conversionError: undefined,
};

/** Every key a file row can carry, held complete by the compiler: a `FileMetaDoc` field missing here fails the build. */
const FILE_META_KEYS: Readonly<Record<keyof FileMetaDoc, true>> = {
  _id: true, spaceId: true, path: true, description: true, descriptionSource: true, excerpt: true, tags: true,
  properties: true, matchedText: true, createdAt: true, updatedAt: true, sizeBytes: true, sha256: true, author: true,
  seq: true, deletedAt: true, embedding: true, embeddingModel: true, embeddingConfiguration: true, parentFileId: true, chunkIndex: true,
  headingText: true, content: true, convertedFileId: true, chunkCount: true, conversionError: true, mediaType: true,
  embeddingStatus: true, chunkOffsetMs: true, chunkDurationMs: true, mediaJobError: true, faceEmbedding: true,
  faceEntityId: true, faceBbox: true, faceScore: true, wholeDocument: true, sourceSha256: true, feedMarker: true, bytesAbsentSince: true,
  retiredBy: true, suppressEmbeddings: true, _expireAt: true, syncBase: true,
};

/**
 * The keys the hash does not see and that are nonetheless NOT local state.
 *
 * The retagged fields (`RETAGGED_FIELDS`, `sync/retagged-fields.ts`: `spaceId`, the receiver's own retag of an arriving row,
 * which is read from there rather than spelled again) and `parentFileId`, which is declared
 * `never` on the wire so a chunk is refused rather than stripped into a file: both are on `IncomingFileMetaDoc`, and a
 * key that replicates is not local. They are identity, which no processing write has any business setting.
 */
const IDENTITY_KEYS: ReadonlySet<string> = new Set([...RETAGGED_FIELDS, 'parentFileId']);

let localKeys: ReadonlySet<string> | undefined;

/**
 * The file-row fields that are this instance's own: every `FileMetaDoc` key the divergence hash does not see, less the
 * identity keys. Computed on first use, not at load: `brain/merkle.ts` reaches the file modules, and a module-level read
 * of its export would be a read of a binding not yet initialised.
 */
export function localFileFields(): ReadonlySet<string> {
  localKeys ??= new Set(Object.keys(FILE_META_KEYS).filter(k => !Object.hasOwn(FILE_HASH_PROJECTION, k) && !IDENTITY_KEYS.has(k)));
  return localKeys;
}

/** Whether a write to `key` is a local write: one that is not authored, and so stamps neither `updatedAt` nor `seq`. */
export function isLocalFileField(key: string): boolean {
  return localFileFields().has(key);
}

/** What a write of derived fields did. `gone` is a success: the file was deleted, so there was nothing to record. */
export type DerivedWriteOutcome = 'written' | 'superseded' | 'gone';

/*
 * `MACHINE_MADE_SOURCES`, `MachineMadeSource` and `isMachineMadeSource` are defined in `files/machine-made-sources.ts` (an import-free module, so
 * the `Incoming*` schema leaf can read the wire enum without loading the media pipeline and the space hash) and re-exported here: this module is
 * where every other reader has always found them.
 */
export { MACHINE_MADE_SOURCES, isMachineMadeSource, type MachineMadeSource } from './machine-made-sources.js';

/** The fields a deleted file's row loses outright: what the bytes made, and the fingerprint of bytes that are gone. */
const STRIPPED = [...Object.keys(UNSET_VECTOR), 'matchedText', 'excerpt', 'sha256', 'embeddingStatus'];

/**
 * REMOVE everything a file's bytes made from a row — the stages, so the flag write and the one-off repair below cannot
 * disagree about what "everything" is.
 *
 * It is a pipeline because one removal is conditional and a plain `$unset` cannot ask a question. A `description` is the
 * person's when they wrote it and the file's own prose when a conversion produced it, and only the second is made from
 * bytes the space no longer has; `descriptionSource` tells them apart, so the description goes exactly when that marker
 * says `generated` or `extracted`, and the marker goes with it — it exists only in that case.
 *
 * What stays, deliberately: `path`, `author`, `createdAt`, `deletedAt`, the retention stamp, `tags`, `properties`, and a
 * description a person wrote. Those are what somebody deleted, not what the bytes produced.
 */
export function stripDerivedStages(): object[] {
  return [
    { $unset: STRIPPED },
    { $set: { description: { $cond: [{ $in: ['$descriptionSource', [...MACHINE_MADE_SOURCES]] }, '$$REMOVE', '$description'] } } },
    { $unset: ['descriptionSource'] },
  ];
}

/** The local fields a file's own row loses when its bytes are replaced: what the old bytes made it match by, and what was said of their processing. */
const REPLACED = [...Object.keys(UNSET_VECTOR), 'matchedText', 'excerpt', ...Object.keys(NO_PROCESSING_STATE)];

/**
 * Who is writing the new bytes, which decides whether the machine-made description goes with the local fields.
 *
 *  - `authored` — a person's upload (`upsertFileMeta`): an authored write that stamps a version, so removing the hashed description and
 *    its marker there is the author's change and pages to every peer like any other.
 *  - `arrival` — a peer's bytes (`recordArrivedFile`): the write stamps no version, so a hashed field changed in it would differ from the
 *    publisher's copy for good. The description is the publisher's; its removal arrives as the publisher's own authored write.
 */
export type ReplacedBytesWriter = 'authored' | 'arrival';

/**
 * The pipeline stages that drop what a file's PREVIOUS bytes made from its own row — exactly when the stored `sha256` differs from
 * the `sha256` of the bytes being recorded, and evaluated by the database against the row as it stands, so they run in the write that
 * records the new bytes and leave no window in which the row says one hash and matches by another's text.
 *
 * What it prevents: a file rewritten with other text kept the old excerpt, vector and `matchedText` on its own row, and a derived
 * description that the new run could never replace ({@link setDerivedDescriptionIfUnset} writes only where none is stored), so recall
 * kept finding the file by the words it no longer holds — for good when the door skips the new bytes and no run follows. The chunk and
 * caption rows are a run's to clear; this is the parent row's half. And a write that ended here, before the dispatcher said anything of the
 * new bytes, left `complete` beside their hash, so the same upload sent again was taken for one that is done with.
 *
 * What stays: `sha256` (the caller's stage after these sets the new one) and a description a person wrote (no `descriptionSource`). The
 * dispatcher writes the new processing state. A row with no stored hash counts as replaced: unknown bytes are processed. Put
 * these stages BEFORE the stage that sets the new hash, and queue the row's re-embed after the write, so it is re-embedded from what
 * remains. Same bytes keep everything.
 */
export function replacedBytesStages(sha256: string, writer: ReplacedBytesWriter): object[] {
  const replaced = { $ne: ['$sha256', { $literal: sha256 }] };
  const drop = (field: string, when: object = replaced) => ({ $cond: [when, '$$REMOVE', `$${field}`] });
  return [{
    // One stage: every expression reads the row as it was, so the description's test sees the marker removed beside it.
    $set: {
      ...Object.fromEntries(REPLACED.map(f => [f, drop(f)])),
      ...(writer === 'authored' ? {
        description: drop('description', { $and: [replaced, { $in: ['$descriptionSource', [...MACHINE_MADE_SOURCES]] }] }),
        descriptionSource: drop('descriptionSource'),
      } : {}),
    },
  }];
}

/**
 * Strip the rows of one space that were FLAGGED BEFORE the flag write started stripping — a bounded, idempotent repair.
 *
 * Strip-at-flag is forward-only. A row an earlier release flagged still holds the vector, the matched text, the excerpt,
 * the content hash, the processing state and a machine-made description — bytes' worth of a deleted file, for ever on a
 * space with no file retention window, where the reap never reaches it.
 *
 * **It needs no marker, and that is the design rather than an omission.** The work it has left is a QUERY: a flagged row
 * that still holds any of those fields. Stripping one takes it out of the query for good, so a second pass over the same
 * space matches nothing and writes nothing, and a pass interrupted halfway resumes by asking the same question. (A
 * marker is for a repair whose query would re-match later writes — the delivered-by backfill is that kind; this is not.)
 *
 * The fields are LOCAL, so this is not the boot-time rewrite of synced data that rule warns about: nothing it removes
 * was ever hashed or offered to a peer.
 *
 * @returns how many rows it stripped
 */
export async function stripFlaggedRowsOnce(spaceId: string, limit: number): Promise<number> {
  // Housekeeping: a space an act is emptying has nothing worth stripping, and the sweep must not count it a failure.
  try { assertSpaceTakesWrites(spaceId, 'files'); } catch (err) { if (isSpaceNotWritable(err)) return 0; throw err; }
  const owed = {
    deletedAt: { $exists: true },
    $or: [
      ...STRIPPED.map(f => ({ [f]: { $exists: true } })),
      { descriptionSource: { $in: [...MACHINE_MADE_SOURCES] } },
    ],
  };
  const files = col<FileMetaDoc>(spaceCollection(spaceId, 'files'));
  const page = await files.find(asFilter<FileMetaDoc>(owed as never), { projection: { _id: 1 }, limit }).toArray();
  if (page.length === 0) return 0;
  const r = await files.updateMany(
    asFilter<FileMetaDoc>({ _id: { $in: page.map(d => String(d._id)) } }),
    stripDerivedStages() as never,
  );
  return r.modifiedCount;
}

/** A derived row names the file it came from; without it there is no liveness question to ask. */
function requireParent(parentFileId: string | undefined): string {
  if (parentFileId === undefined) throw new Error('writeDerivedFields: a derived row names the file it came from');
  return parentFileId;
}

/**
 * Is the file a DERIVED row belongs to still here? Read once per write, by the parent's id, in the session of the write it decides.
 *
 * A chunk, caption or face row carries no `deletedAt` of its own, so this is the only form of the question that means
 * anything for one. A parent that is absent (the delete removed it outright) and a parent that is flagged (the delete
 * kept its audit record) answer the same: no.
 *
 * **What makes the answer hold until the row lands, and what it does not cover.** The check cannot move into the write's filter —
 * the derived row is a different document from its parent — so the guarantee is the claim fence's (`media/lease.ts`): **a derived row is
 * only written by the run that holds the file's claim, in the same transaction that reads the parent; whoever removes or re-keys a
 * file takes the claims first** (a delete, a move, a directory delete, a space wipe). A write either lands before the revocation and the
 * removal then finds its row, or finds its claim gone and writes nothing.
 *
 * - **Rows a previous release already leaked stay only until the repair reaches them** (`files/leaked-rows-repair.ts`, Q-465: a step of the TTL
 *   sweep, a few pages per cycle, so it can take a while after an upgrade): their parent is flagged or absent, so no default read reaches
 *   them, but a leaked FACE row is matched by the gallery search, and a file re-uploaded at the same path inherits them.
 * - **The face auto-label is not under the claim** (`media/face-embedder.ts`): it links an entity to the file through `updateFileMeta`, an
 *   authored write that cannot join a session. It is guarded by a `holdsClaim` read just before it and by rethrowing abandonment, which
 *   narrows the window a path reused in that instant could reach and does not close it.
 */
async function parentIsLive(spaceId: string, parentFileId: string, session?: ClientSession): Promise<boolean> {
  const parent = await col<FileMetaDoc>(spaceCollection(spaceId, 'files')).findOne(
    asFilter<FileMetaDoc>({ _id: parentFileId, ...NOT_A_FLAGGED_ROW }), { projection: { _id: 1 }, ...(session ? { session } : {}) },
  );
  return parent !== null;
}

/** Refuse a derived write naming a key the hash covers: a derived field is this instance's own, a hashed one replicates. */
function refuseHashed(where: string, keys: readonly string[]): void {
  for (const key of keys) {
    if (Object.hasOwn(FILE_HASH_PROJECTION, key)) {
      throw new Error(`${where}: '${key}' is hashed and replicates — a derived write must not set it`);
    }
  }
}

/**
 * WHICH ROW is being written, and therefore which liveness question applies. An explicit argument at every call,
 * never inferred, because the wrong answer is silent: `derived` asks about a row that cannot carry the flag, and
 * `not-a-file` asks nothing at all.
 *
 *  - `top-level` — a file's own row. Its filter gains `NOT_A_FLAGGED_ROW`, so a flagged row does not match.
 *  - `derived` — a chunk, caption or face row. Its PARENT is read first (`parentFileId` is then required), because a
 *    derived row never carries `deletedAt` of its own.
 *  - `not-a-file` — a record of another kind, written through the one embed site that serves every kind. There is no
 *    flag to ask about: a delete removes the row, which the caller's own `atReadSeq` precondition already sees.
 */
export type FileRowTier = 'top-level' | 'derived' | 'not-a-file';

/**
 * Write what this instance derived from one record's bytes — the vector and its model, `matchedText`, `excerpt` — on
 * the version the caller read.
 *
 * `filter` is the caller's own precondition (for an embed job, `atReadSeq`: the write lands on the version it read or on
 * nothing). The liveness question is added here, per `tier`. Stamps no `updatedAt` and no `seq`, whatever it is handed,
 * and refuses a hashed key.
 *
 * **It takes a collection SUFFIX because the embed job is one site for every record kind** (`embedStoredRecord` writes
 * the collection of whichever kind it was handed). Splitting that into a file writer and a record writer would make the
 * same update exist twice, and the copy that forgot the file question is exactly what this module exists to prevent.
 * The suffix rather than a whole name is deliberate: a write through a bare variable cannot be attributed to a space's
 * collection at all, so this module's own write would have been the one the gate below it could not see.
 *
 * @throws when `set` or `unset` names a field the divergence hash sees, or when a derived row names no parent
 */
export async function writeDerivedFields(o: {
  spaceId: string;
  /** The collection the row lives in, as a space-collection suffix (`files`, `facts`, ...). */
  collectionSuffix: SpacePart;
  tier: FileRowTier;
  /** The row's own precondition, including its `_id`. */
  filter: Record<string, unknown>;
  /** Required when `tier` is `derived`: the file the row came from, whose liveness decides the write. */
  parentFileId?: string | undefined;
  set?: Record<string, unknown>;
  unset?: Record<string, unknown>;
  /** The transaction of a write made under a claim (`setDerivedExcerpt`): the parent is read, and the row written, in it. */
  session?: ClientSession;
}): Promise<DerivedWriteOutcome> {
  const { spaceId, collectionSuffix, tier, filter, parentFileId, set, unset, session } = o;
  assertSpaceTakesWrites(spaceId, (BRAIN_COLLECTIONS as readonly string[]).includes(collectionSuffix) ? collectionSuffix as BrainCollection : undefined);
  refuseHashed('writeDerivedFields', [...Object.keys(set ?? {}), ...Object.keys(unset ?? {})]);
  /*
   * A FILE THAT IS GONE DROPS WHAT A WRITE WOULD ADD AND KEEPS WHAT IT WOULD REMOVE.
   *
   * The guard exists to stop a job landing what the bytes made on a row whose file has been deleted. A REMOVAL is the
   * opposite of that: a chunk whose parent is gone is an orphan, and taking its vector away is what a deleted file's
   * own strip would have done had it been able to see the row. Refusing the whole write would leave the orphan
   * searchable — which is how the first version of this guard turned the suppressed branch of the embed job, whose
   * whole purpose is to remove a stale vector, into a no-op.
   */
  const live = tier !== 'derived' || await parentIsLive(spaceId, requireParent(parentFileId), session);
  const adds = set && Object.keys(set).length > 0 ? set : undefined;
  const removes = unset && Object.keys(unset).length > 0 ? unset : undefined;
  if (!live && removes === undefined) return 'gone';
  const r = await col(spaceCollection(spaceId, collectionSuffix)).updateOne(
    asFilter({ ...filter, ...(tier === 'top-level' ? NOT_A_FLAGGED_ROW : {}) }),
    asUpdate({
      ...(live && adds ? { $set: adds } : {}),
      ...(removes ? { $unset: removes } : {}),
    }),
    session ? { session } : {},
  );
  return r.matchedCount === 0 ? 'superseded' : 'written';
}

/**
 * Store a row DERIVED from a file — a conversion chunk, an image caption, a transcript segment, a face — as a whole
 * document, upserted so a retry after a partial failure re-runs cleanly.
 *
 * **Under the run's claim** (`claim`, `media/lease.ts`): the fence, the parent's read and the row's write are one transaction, so the row
 * is written only by the run that still holds the file's claim, and a delete or a move that takes the claim first either finds the row
 * in place or leaves the run nothing to write. A run that lost its claim gets `JobLeaseLostError`, never `gone`: it is an abandonment,
 * not a file that was deleted.
 *
 * The parent's liveness is the precondition, and `gone` means the file was deleted while the job ran: the row is not
 * created, which is what the delete had already decided. The upsert is why the check cannot be a predicate in the
 * filter — a non-matching filter on `replaceOne(upsert: true)` INSERTS rather than skipping, which is how a guard put
 * there would have created exactly the row it meant to refuse.
 *
 * **The row carries the bytes it was made from** ({@link stampedWith}): the claim's `sourceSha256` is set on it HERE, so no caller can write a
 * derived row that cannot be told from another run's, and the next run over other bytes can clear it (`clearRowsOfOtherBytes`).
 */
export async function upsertDerivedFileRow(spaceId: string, claim: JobClaim, doc: FileMetaDoc): Promise<DerivedWriteOutcome> {
  // Refused before the row is built. NOT counted by the fence, on purpose: the run's CLAIM is this write's fence (see `writeUnderClaim`). A wipe
  // revokes the space's claims while a run's write is open and its removal waits for that write's transaction, and a run that lost its claim writes
  // nothing — so a row cannot land after the act's delete, and a counted unit would hold the act's drain behind the very jobs the act revokes.
  assertSpaceTakesWrites(spaceId, 'files');
  const parentFileId = doc.parentFileId;
  if (parentFileId === undefined) throw new Error('upsertDerivedFileRow: a derived row names the file it came from');
  return writeUnderClaim(spaceId, claim, async (session): Promise<DerivedWriteOutcome> => {
    if (!await parentIsLive(spaceId, parentFileId, session)) return 'gone';
    await col<FileMetaDoc>(spaceCollection(spaceId, 'files')).replaceOne(
      asFilter<FileMetaDoc>({ _id: doc._id }), asDoc<FileMetaDoc>(stampedWith(claim, doc)), { upsert: true, session },
    );
    return 'written';
  });
}

/**
 * The START of an image, audio or video run: remove the rows of `fileId` that were made from OTHER bytes than this run's, before the run
 * spends a model call — in chunks of `READ_CHUNK`, each under the run's claim ({@link writeUnderClaim}), so a run that loses its claim
 * stops at the next chunk and removes nothing of the run that replaced it. Returns how many rows it removed.
 *
 * ## What it prevents
 *
 * A file written again at its path keeps its derived rows until something removes them, and a media run writes the same ids (`#media-chunk0`,
 * `#face-chunkN`) only for what it finds: new bytes with one face fewer left the old image's extra face row, matched by the gallery, under the new
 * image. The rows name the bytes they came from ({@link stampedWith}), so the run that starts over other bytes takes them away — at ITS start,
 * under ITS claim, never at the door: a door-side delete lands after, or over, the run the same write started (bundle-236, C1/C3).
 *
 * ## The rule
 *
 * A row is another run's when `sourceSha256` is PRESENT and differs from the claim's. A row with none (written before the stamp existed, or by
 * a run with no known hash) counts as the same bytes and stays, and a claim with no `sourceSha256` (an extracted image's job) clears nothing: with no
 * hash to compare there is nothing to call different. A same-bytes re-run (a deferred job's faces-only run) keeps its caption, as it always has.
 * Only the rows whose `parentFileId` is the file are read: a media file's derived rows are one level deep. A text run clears EVERY derived row of its
 * file instead (`deleteConversionArtifactsUnderClaim`), because a conversion's rows are not the same set twice: at its start when they are of other bytes,
 * else when it has something to put in their place ({@link isMadeOfTheseBytes}).
 */
export async function clearRowsOfOtherBytes(spaceId: string, claim: JobClaim, fileId: string): Promise<number> {
  const bytes = claim.sourceSha256;
  if (!bytes) return 0;
  assertSpaceTakesWrites(spaceId, 'files');
  const files = col<FileMetaDoc>(spaceCollection(spaceId, 'files'));
  const ofOtherBytes = { parentFileId: fileId, sourceSha256: { $exists: true, $ne: bytes } };
  let cleared = 0;
  for (;;) {
    const page = await files.find(asFilter<FileMetaDoc>(ofOtherBytes as never), { projection: { _id: 1 }, limit: READ_CHUNK }).toArray();
    if (page.length === 0) return cleared;
    const ids = page.map(r => String(r._id));
    await writeUnderClaim(spaceId, claim, session => files.deleteMany(asFilter<FileMetaDoc>({ _id: { $in: ids }, ...ofOtherBytes } as never), { session }));
    await retireEmbedWorkOfRemovedRows(spaceId, { ids });
    cleared += ids.length;
  }
}

/**
 * Was all that is derived from `fileId` made of the very bytes the run reads, and is there something? By the stamp {@link clearRowsOfOtherBytes} reads. A row
 * without one counts as made of other bytes here, and so does everything for a claim with no hash: what is answered as the file's own stays searchable while
 * the run reads the file, and after that when it cannot be read or has no room, so it must not be the text of a file that was replaced.
 */
export async function isMadeOfTheseBytes(spaceId: string, claim: JobClaim, fileId: string): Promise<boolean> {
  const bytes = claim.sourceSha256;
  if (!bytes) return false;
  const files = col<FileMetaDoc>(spaceCollection(spaceId, 'files'));
  const isThereOne = async (sourceSha256: unknown): Promise<boolean> => (
    await files.countDocuments(asFilter<FileMetaDoc>({ parentFileId: fileId, sourceSha256 } as never), { limit: 1 }) === 1);
  return await isThereOne(bytes) && !await isThereOne({ $ne: bytes });
}

/**
 * The write door's half of {@link clearRowsOfOtherBytes}, for the rows that rule cannot judge: remove the rows of `fileId` that carry NO
 * `sourceSha256` (written before the stamp existed), in chunks of `READ_CHUNK`. Returns how many it removed.
 *
 * ## What it prevents
 *
 * A picture replaced by other bytes, on an instance upgraded from a release before the stamp: its caption and face rows have no stamp, the
 * run's clear counts them as the same bytes, and they stayed under the new picture for good. Called by `replaceContent` for NEW bytes of a
 * media file only, AFTER the write that revoked the old run's claim and made the job the new bytes' (the old run's writes are fenced, and
 * every row the new run writes is stamped, so this delete can never remove the new run's work: it is called only when the new bytes' hash is
 * known, which is what makes the new run stamp). Never on a same-bytes write or a retry: an unstamped row may hold a person's face label.
 */
export async function clearUnstampedRowsOfFile(spaceId: string, fileId: string): Promise<number> {
  assertSpaceTakesWrites(spaceId, 'files');
  const files = col<FileMetaDoc>(spaceCollection(spaceId, 'files'));
  const unstamped = { parentFileId: fileId, sourceSha256: { $exists: false } };
  let cleared = 0;
  for (;;) {
    const page = await files.find(asFilter<FileMetaDoc>(unstamped as never), { projection: { _id: 1 }, limit: READ_CHUNK }).toArray();
    if (page.length === 0) return cleared;
    const ids = page.map(r => String(r._id));
    await files.deleteMany(asFilter<FileMetaDoc>({ _id: { $in: ids }, ...unstamped } as never));
    await retireEmbedWorkOfRemovedRows(spaceId, { ids });
    cleared += ids.length;
  }
}

/**
 * The row a run writes, carrying the bytes the run analyses: `sourceSha256` from the run's claim (`JobClaim.sourceSha256`), on every derived
 * row, so the one place that stamps it is the one place a derived row is written. A claim with no hash (an extracted image's job, a lazy
 * repair's) stamps nothing: a row with no `sourceSha256` counts as made from the same bytes as any run (`clearRowsOfOtherBytes`).
 */
function stampedWith(claim: JobClaim, doc: FileMetaDoc): FileMetaDoc {
  return claim.sourceSha256 ? { ...doc, sourceSha256: claim.sourceSha256 } : doc;
}

/**
 * Store the rows a CONVERSION derived from one file — its passages, and the images it extracted — replacing whatever a
 * previous run of the same conversion left.
 *
 * Replace-by-id rather than a bare insert, for two reasons the pipeline paid for: a transaction aborts on its first
 * duplicate key (the old `ordered: false` tolerance cannot exist inside one), and a write conflict makes
 * `withTransaction` run its callback again from the top.
 *
 * **It holds the LEASE itself and reads the FLAG, and the two are not the same question.** The lease (`writeUnderClaim`, here, so a caller
 * cannot drop it) is coordination: it stops a job whose claim another worker has taken, and orders the run against a delete or a move
 * that took the claim. The flag is the DATA's own answer to "is this file still here", and it is the authoritative one — a row flagged by
 * a delete that never touched the lease (an operator's own write, a peer's tombstone applied) is invisible to the claim and decisive
 * here. Both are read in the one transaction.
 *
 * The delete before the insert is the writer's own replacement of its previous run's rows, inside its claim: it is a holder of the
 * claim, not a remover of the file's rows.
 *
 * **What goes, what comes and what the file's own row says of it (`parts`) are one transaction** (Q-982). Whatever fails, the file has all that an earlier run
 * made of it or all that this one did, and its row never names parts that are not there. `insteadOf`: the rows of the earlier run that go even when no row of
 * their id is stored now.
 *
 * Every row it stores carries the claim's `sourceSha256` ({@link stampedWith}), stamped here and not by the caller.
 */
export async function replaceDerivedFileRows(
  spaceId: string,
  claim: JobClaim,
  parentFileId: string,
  docs: readonly FileMetaDoc[],
  { batch, insteadOf = [], parts }: {
    batch: number;
    insteadOf?: readonly string[];
    parts?: Pick<FileProcessingState, 'chunkCount' | 'convertedFileId'>;
  },
): Promise<DerivedWriteOutcome> {
  // Refused before the rows are written. NOT counted by the fence, for the reason `upsertDerivedFileRow` gives: the run's claim is the fence.
  assertSpaceTakesWrites(spaceId, 'files');
  return writeUnderClaim(spaceId, claim, async (session): Promise<DerivedWriteOutcome> => {
    if (!await parentIsLive(spaceId, parentFileId, session)) return 'gone';
    const files = col<FileMetaDoc>(spaceCollection(spaceId, 'files'));
    for (const ids of inChunks([...new Set([...insteadOf, ...docs.map(d => d._id)])], READ_CHUNK)) {
      await files.deleteMany(asFilter<FileMetaDoc>({ _id: { $in: ids } }), { session });
    }
    for (const slice of inChunks(docs, batch)) {
      await files.insertMany(slice.map(d => asDoc<FileMetaDoc>(stampedWith(claim, d))), { session });
    }
    if (parts) await setFileProcessingState(spaceId, parentFileId, parts, { session });
    return 'written';
  });
}

/**
 * Store the EXCERPT a conversion derived from a document's own opening prose.
 *
 * It is local (the hash does not see it), so it stamps neither `seq` nor `updatedAt`, and it goes in even where a person
 * has written their own description: it is the document's own text rather than a competing summary, and it is what makes
 * a remembered phrase find the record. The embed job is re-queued because the excerpt is part of the file's embed text — after the
 * transaction, which is the run's claim fence: a run that lost its claim writes no excerpt and queues nothing.
 */
export async function setDerivedExcerpt(spaceId: string, claim: JobClaim, filePath: string, excerpt: string): Promise<DerivedWriteOutcome> {
  const _id = toDocId(filePath);
  const outcome = await writeUnderClaim(spaceId, claim, session => writeDerivedFields({
    spaceId, collectionSuffix: 'files', tier: 'top-level', filter: { _id }, set: { excerpt }, session,
  }), { landed: async (o) => o !== 'written' || await fileHoldsText(spaceId, _id, { excerpt }) });
  if (outcome === 'written') await requeueEmbedWorkOfChangedRow(spaceId, _id);
  return outcome;
}

/**
 * Whether the live file row holds the text a run derived: what says that a write landed whose commit answer was lost (Q-1141). Read as failed, the text
 * was stored and the row never queued: the worker completes the job over a failed text write, and a later run finds the text there.
 */
async function fileHoldsText(spaceId: string, _id: string, text: { excerpt: string } | { description: string }): Promise<boolean> {
  return await col<FileMetaDoc>(spaceCollection(spaceId, 'files'))
    .countDocuments(asFilter<FileMetaDoc>({ _id, ...NOT_A_FLAGGED_ROW, ...text }), { limit: 1 }) === 1;
}

/**
 * Rewrite the derived content of a row that already exists — the video re-embed, which replaces a transcript segment's
 * text and vector with the keyframe captions that overlap it.
 *
 * `updatedAt` is accepted here and nowhere else in this module, because a derived row is never hashed: it carries no
 * authored half, and its `updatedAt` is a local note of when the pipeline last touched it.
 */
export async function updateDerivedFileRow(
  spaceId: string, claim: JobClaim, rowId: string, parentFileId: string, set: Record<string, unknown>,
): Promise<DerivedWriteOutcome> {
  assertSpaceTakesWrites(spaceId, 'files');
  return writeUnderClaim(spaceId, claim, async (session): Promise<DerivedWriteOutcome> => {
    if (!await parentIsLive(spaceId, parentFileId, session)) return 'gone';
    const r = await col<FileMetaDoc>(spaceCollection(spaceId, 'files')).updateOne(
      asFilter<FileMetaDoc>({ _id: rowId }), asUpdate<FileMetaDoc>({ $set: set }), { session },
    );
    return r.matchedCount === 0 ? 'superseded' : 'written';
  });
}

/**
 * Record what this instance did with the bytes of one or several top-level file rows.
 *
 * Sets only the fields named, never `updatedAt` and never `seq`; a field given as `undefined` is removed. A key that is
 * not a processing field, or that the hash sees, THROWS: that is a programming error the type already refuses, and
 * running on it would put a hashed field back on a status mark. An empty state throws too — nothing to record.
 *
 * A row a soft delete flagged takes no mark: the file is deleted, so there is no progress on it to record.
 *
 * Several ids are one `updateMany`, so a bulk retry stays one round trip.
 *
 * **This is the operator-side and enqueue-side writer** (a queued job's `pending`, a dispatch's `skipped`, a retry's reset): it asks
 * nothing of any claim. A media RUN marks its file through {@link markFileProcessing}, which writes the same state under the run's
 * claim; `session` is how that one reaches this writer's body.
 *
 * @throws when `state` names a field that is not a processing field, or is empty
 */
export async function setFileProcessingState(
  spaceId: string,
  target: string | readonly string[],
  state: FileProcessingState,
  opts: { session?: ClientSession } = {},
): Promise<void> {
  assertSpaceTakesWrites(spaceId, 'files');
  const $set: Record<string, unknown> = {};
  const $unset: Record<string, ''> = {};
  const given = Object.keys(state);
  if (given.length === 0) throw new Error('setFileProcessingState: nothing to record');
  refuseHashed('setFileProcessingState', given);
  for (const key of given) {
    if (!Object.hasOwn(NO_PROCESSING_STATE, key) || !isLocalFileField(key)) {
      throw new Error(`setFileProcessingState: '${key}' is not a file processing field`);
    }
    const value = (state as Record<string, unknown>)[key];
    if (value === undefined) $unset[key] = '';
    else $set[key] = value;
  }
  const ids = typeof target === 'string' ? [target] : [...target];
  if (ids.length === 0) return;
  await col<FileMetaDoc>(spaceCollection(spaceId, 'files')).updateMany(
    asFilter<FileMetaDoc>({ _id: ids.length === 1 ? ids[0]! : { $in: ids }, ...NOT_A_FLAGGED_ROW }),
    asUpdate<FileMetaDoc>({
      ...(Object.keys($set).length > 0 ? { $set } : {}),
      ...(Object.keys($unset).length > 0 ? { $unset } : {}),
    }),
    opts.session ? { session: opts.session } : {},
  );
}

/**
 * Record what a media RUN did with the bytes of its file, under the run's claim: {@link setFileProcessingState} for the one row the job
 * is about, in the transaction that is the claim fence. A run that lost its claim marks nothing and gets `JobLeaseLostError` — a path
 * is reused, and the mark would land on the file that replaced its own.
 */
export async function markFileProcessing(spaceId: string, claim: JobClaim, state: FileProcessingState): Promise<void> {
  await writeUnderClaim(spaceId, claim, session => setFileProcessingState(spaceId, claim.jobId, state, { session }));
}

/**
 * The decline {@link setDerivedDescriptionIfUnset} says out loud, keyed per space and row: a retry of the same job does not
 * repeat it, a different row is said again, and a restart says each once more. A boolean latch would mute every row after
 * the first, which is the one-row-reported-and-the-rest-invisible shape a `warnOnce` exists to prevent.
 */
const saidPeerDelivered = warnOnce<string>();

/** The skip of a derived description onto a file whose version is at the ceiling: once per space, so a space of them is one line. */
const saidAtCeiling = warnOnce<string>();

/**
 * Store a description DERIVED from a file's bytes, only where the operator has not written one — decided by the
 * DATABASE, in one operation. The one derived write of a field the hash sees.
 *
 * Returns whether it wrote, so a caller can log the difference rather than infer it. **False is routine, not a
 * failure**: a person's description is already there, the file was authored by another instance, it has no author
 * and a peer delivered it, there is no row for the path, or the row is the audit record of a deleted file. Only the
 * author-less peer-delivered case is said, because it is the only one with nothing else to show for it.
 *
 * ## Why this is not `updateFileMeta` with a read in front of it
 *
 * The media worker used to do exactly that: `findOne`, compute `operatorWrote` from the result, then write on that
 * decision. The intent was right and documented — *"Only the description itself is theirs to keep"* — but a
 * read-modify-write cannot win the race it exists to win. An operator PATCH landing between the read and the write was
 * silently overwritten by the derived text, and nothing reported it: no field is missing, no status is wrong, the
 * description is simply somebody else's.
 *
 * Same shape as the 2.5.1 embedding defect, which computed a vector from the record *as the write had read it*.
 *
 * The filter carries the condition, so MongoDB arbitrates: if the stored description became non-empty in the meantime,
 * the update matches nothing and the operator's text stands. `^\s*$` rather than `''` because the guard it replaces
 * used `.trim()`, and a whitespace-only description was treated as absent.
 *
 * ## Why the author clause (`Q-143`)
 *
 * A description is hashed and replicates by `seq`. Derived on a RECEIVER it either stamps a seq that outranks the
 * publisher's next edit, or — unstamped — can never replicate and reports a divergence for ever. The publisher derives
 * its own from the same bytes, and that one travels.
 *
 * ## Under the run's claim, and what that costs
 *
 * The write is the run's, so it is made in the transaction that is the claim fence (`media/lease.ts`): a run that lost its claim to a delete
 * and a re-upload of the path describes nothing and gets `JobLeaseLostError`. The transaction stamps a version and a position, so it runs through
 * `inHeldTransaction` with the holder `file.describe` (`positionHolder`): the floor stays held until the commit. The stamp's own counter
 * update is outside the session, so a transaction that rolls back or is retried burns a number — a gap, which nothing pages over
 * wrongly; only a REUSED number would.
 */
export async function setDerivedDescriptionIfUnset(
  spaceId: string,
  claim: JobClaim,
  filePath: string,
  description: string,
  /**
   * Where the text came from, stored beside it as `descriptionSource`. Omitted leaves the marker UNSET and removes a
   * stored one, because a caller that does not say where a derived description came from must not leave the previous
   * marker standing over new text.
   */
  descriptionSource?: MachineMadeSource,
): Promise<boolean> {
  assertSpaceTakesWrites(spaceId, 'files');
  const _id = toDocId(filePath);
  const self = authorRef().instanceId ?? null;
  /**
   * The conditions — built from named PARTS, and every filter below is a combination of them.
   *
   * Written once, deliberately. The first version of the pre-read below spelled them again as a JS predicate over the
   * row, and the two disagreed immediately: a stored `author.instanceId` of `null` on an instance with none
   * configured matches this filter (`{field: null}` matches null AND missing) and fails `===`, so every file was
   * declined. One rule, two implementations.
   */
  // Never onto the audit record of a deleted file: the flag write strips a machine-made description, so a flagged row
  // SATISFIES the "no description" condition, and this write would put derived text back on it and stamp it a seq —
  // which the flag itself deliberately does not do.
  const thisRow = { _id, ...NOT_A_FLAGGED_ROW };
  const noDescription = { $or: [
    { description: { $exists: false } },
    { description: null },
    // Built from a RegExp rather than a string literal, because `'^\s*$'` in a JS string is `^s*$` — the backslash is
    // dropped and the pattern matches "sss" instead of whitespace. It did exactly that here, and the whitespace-only
    // assertion is what caught it. A RegExp literal cannot lose the escape.
    { description: { $regex: /^\s*$/ } },
  ] };
  /*
   * WHOSE ROW IT IS: the one predicate's (`sync/written-here.ts`, bundle-81 §6d). No peer delivered it, and it is authored here or has no
   * author at all (written before authorship was stamped, E4 item 3, `Q-280`). A row a peer delivered is the publisher's, and a description
   * derived on it here is the `Q-143` defect: it stamps a seq that outranks the publisher's next edit, or never replicates and reports a
   * divergence for ever. DELIVERY comes first: a record this instance authored and a peer relayed back is the peer's to describe (it used to be
   * described here under `Q-280`'s form), because an arrival's author is the sender's text.
   *
   * `deliveredBy`, not `syncBase`: any peer metadata arrival sets `deliveredBy`, while `syncBase` is set only by the
   * bytes pull, so a row whose metadata arrived and whose bytes never did carries one and not the other. And through
   * `sync/delivered-by.ts`, because `''` is "nobody's delivery" — the back-fill stamps it on every author-less local row
   * — and a hand-written `$exists: false` would decline every one of those.
   */
  const ours = writtenHereFilter();

  const writable = asFilter<FileMetaDoc>({ ...thisRow, $and: [noDescription, ours] } as never);

  /*
   * ANSWERED BEFORE A VERSION IS TAKEN. Every one of this write's declines is routine — a person's description is
   * there, the row is another instance's, there is no row, the row is flagged — and a stamp moves the counter before the
   * write runs, so each decline would leave the space counter naming a version no record holds.
   *
   * The read asks whether a version is worth taking; the WRITE asks the same filter again, which is what decides the
   * race a person's description can win in between.
   *
   * The description is part of the file's embed text (`fileEmbedText`), so a write that LANDED re-queues the row (Q-428) — after the
   * transaction has settled, as the excerpt's write does: a run that lost its claim, or a write that declined, queues nothing.
   */
  const landed = await writeUnderClaim(spaceId, claim, async (session) => {
    const files = col<FileMetaDoc>(spaceCollection(spaceId, 'files'));
    if (await files.findOne(writable, { projection: { _id: 1 }, session }) === null) {
      /*
       * One decline is SAID, the one the narrowing above introduced: an author-less row a peer delivered. Every other
       * decline existed before and is routine; this one turns an old peer-delivered file into one that stays
       * description-less on this instance with nothing to read, so an operator wondering why needs the line. Asked
       * only on a decline, of the same parts, so it cannot describe a different row from the one the write refused.
       */
      const peerDelivered = asFilter<FileMetaDoc>(
        { ...thisRow, $and: [noDescription, deliveredByAPeer(self)] } as never,
      );
      // `deliveredBy` is local-only (`sync/local-only-fields.ts`), so `FileMetaDoc` does not declare it.
      const theirs = await files.findOne(peerDelivered, { projection: { _id: 1, deliveredBy: 1, author: 1 }, session }) as { deliveredBy?: unknown; author?: unknown } | null;
      // Said for a row with no author only: a row a peer AUTHORED is routinely another instance's, and no line is owed for it.
      if (theirs && theirs.author === undefined) {
        saidPeerDelivered(`${spaceId}\u0000${_id}`, () => log.warn(
          `No derived description for ${peerText(spaceId)}/${peerText(filePath)}: it has no author and was delivered by `
          + `peer ${peerText(theirs.deliveredBy)}, so it is the publisher's to describe, not this instance's. The `
          + `publisher's own description arrives by sync; a person can still write one here.`,
        ));
      }
      return false;
    }
    let stamp: VersionAllocation;
    try {
      [stamp] = await versionsFor(spaceId, [_id], { parts: ['files'], session }) as [VersionAllocation];
    } catch (err) {
      // A housekeeping write: a row whose version is at the ceiling is skipped (counted by the stamp, said once per space), never a failure of the run.
      if (!(err instanceof RecordVersionAtCeiling)) throw err;
      saidAtCeiling(spaceId, () => log.warn(
        `No derived description for ${peerText(spaceId)}/${peerText(filePath)}: the file's version is already at the highest number sync accepts, `
        + 'so this instance can no longer change it; the instance that wrote it can.',
      ));
      return false;
    }
    // `P-32`: an authored write, so it takes a version and a position and pages to a peer. It lands only on the version the stamp read.
    const r = await withLandingStamp(spaceId, [localRow(stamp.version)], ([patch]) => files.updateOne(
      asFilter<FileMetaDoc>({ $and: [writable, atReadSeq(_id, stamp.readSeq)] } as never),
      asUpdate<FileMetaDoc>({
        $set: { description, updatedAt: new Date().toISOString(), ...patch!, ...(descriptionSource ? { descriptionSource } : {}) },
        ...(descriptionSource ? {} : { $unset: { descriptionSource: '' } }),
      }), { session }), 'file.describe');
    return r.modifiedCount > 0;
  }, { positionHolder: 'file.describe', landed: async (wrote) => !wrote || await fileHoldsText(spaceId, _id, { description }) });
  if (landed) await requeueEmbedWorkOfChangedRow(spaceId, _id);
  return landed;
}
