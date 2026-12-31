/**
 * File metadata persistence layer.
 *
 * Each space has a `{spaceId}_files` MongoDB collection that records a
 * FileMetaDoc for every file managed by the space file store.  These
 * records are created / updated on every write, removed on deletion, and
 * have their `path` / `_id` updated on move / rename.
 *
 * The collection is intentionally separate from the disk operations in
 * files.ts so that callers (API routes + MCP router) can control exactly
 * when metadata is persisted, consistent with the existing tombstone
 * pattern in api/files.ts.
 */

import { toDocId } from '../util/paths.js';
import { adoptLegacyRow, adoptLegacyRowsUnder, legacyIdsOf } from './legacy-file-keys.js';
import { authorRef } from '../config/author.js';
import { col, asFilter, asDoc, asUpdate } from '../db/mongo.js';
import { readRowsById, readStoredById, READ_CHUNK } from '../db/read-by-id.js';
import { eachIdPage } from '../db/id-keyset-page.js';
import { reconcileLinks, assertDesiredLinks, type DesiredLinks } from '../brain/links.js';
import { versionsFor, type VersionAllocation } from '../util/version-stamp.js';
import { withLandingStamp, localRow, arrivalRow, type LocalLanding } from '../sync/record-position-stream.js';
import { writeInOneCommands } from '../db/one-command.js';
import { underPrefix } from '../util/under-prefix.js';
import { FEED_MARKER, feedMarkerStages, isFeedMarker, type RetiredBy } from './feed-marker.js';
import { raiseFileFeedFloorOver } from './file-feed-floor.js';
import { writeAtReadVersion } from '../brain/write-at-read-version.js';
import { writeFilterFor } from '../brain/write-precondition.js';
import { expiryForCreate } from '../brain/ttl.js';
import { requeueEmbedWorkOfChangedRow } from './file-embed-work.js';
import { embedArrivedFiles } from '../sync/embed-arrived-files.js';
import { mergePropertiesOrKeep, mergePropertiesStage, NO_TYPE } from '../brain/merge-fields.js';
import { stampOfArrival, BYTES_ABSENT_SINCE, RETIRED_BY } from '../sync/local-only-fields.js';
import { NEVER_RETURNED_PROJECTION } from '../brain/read-projection.js';
import { peerFileKey } from './sandbox.js';
import { getConfig } from '../config/loader.js';
import { isDuplicateKey } from '../db/write-errors.js';

/**
 * The optional fields a `deleteFields` path may clear on a file's metadata record.
 *
 * ## Why the link half is DERIVED and the rest is not
 *
 * A file's link arrays are whatever `LINK_CLASSES` says a file points at — three today (`entityIds`,
 * `memoryIds`, `chronoIds`), and one of them was added after this mechanism shipped. A field that is
 * SETTABLE and missing from this list is accepted at the door and then silently does nothing, which is the
 * exact failure `validateDeleteFields` exists to prevent at the other end. So a seventh link class must not
 * depend on somebody remembering this file.
 *
 * **THE THREE LINK CLASSES ARE NOT HERE, and they used to be — derived from `LINK_CLASSES`.** 5.0 removed
 * the arrays, so a file's links are not fields on it and `deleteFields` has nothing to clear: detaching a
 * class is `linkEntities: []` or one of its two siblings, which says the same thing in the vocabulary that
 * still exists. What is left are this record's own optional fields, which have no list to derive from.
 */
export const DELETABLE_FILE_META_FIELDS: readonly string[] = [
  'description', 'excerpt', 'tags', 'properties',
];
import { applyDeleteFields } from '../brain/delete-fields.js';
import type { FileMetaDoc, AuthorRef } from '../config/types.js';
import type { Filter } from 'mongodb';
import { spaceCollection } from '../db/space-collection.js';
import { LIVE_FILE_ROW, NOT_A_FLAGGED_ROW } from './live-file-row.js';
import { admitSpaceWrite, assertSpaceTakesWrites } from '../spaces/space-write-gate.js';
import { isLocalFileField, stripDerivedStages, replacedBytesStages } from './derived-fields.js';
import { updateGrowth } from '../quota/record-growth.js';
import { withRoom } from '../quota/space-room.js';

// `resolveEntityNames` lived here, used only to build embedding text. That job moved to `buildEmbedText`,
// which resolves the names itself from the STORED record — so keeping a second resolver here would be a
// spare copy waiting to be reached for, and the last spare copy in this file is what let its embedding text
// drift from `updateFileMeta`'s.

/**
 * THE one door from a caller's path to a file row id: the path's key (`toDocId`), with the row stored under a spelling bundle-71 no longer writes
 * put at that key first (`files/legacy-file-keys.ts`, Q-413: what it prevents, and why it is lazy). Every function below that turns a caller's path into a
 * row id asks it, and `toDocId` is spelled nowhere else in this file but {@link fileDirPrefixFor} and {@link fileRowIdsToRead} (the read door, which writes nothing): a lookup that built the key itself would be the
 * one that never finds the old row (`every-file-row-id-comes-through-one-door.test.js`).
 */
export async function fileRowIdFor(spaceId: string, filePath: string): Promise<string> {
  const key = toDocId(filePath);
  await adoptLegacyRow(spaceId, key);
  return key;
}

/**
 * The ids a READ of a file's row looks at: its key, and the legacy ids a row of that key is still stored under (`files/legacy-file-keys.ts`, Q-413). A read
 * door finds a row stored under an old spelling and re-keys nothing: only a door that writes does ({@link fileRowIdFor}), because a token holding only a
 * read right must never cause a write.
 */
async function fileRowIdsToRead(spaceId: string, filePath: string): Promise<string[]> {
  const key = toDocId(filePath);
  return [key, ...await legacyIdsOf(spaceId, key)];
}

/** {@link fileRowIdFor} for one path or many, each id once. */
async function fileRowIdsFor(spaceId: string, filePaths: string | readonly string[]): Promise<string[]> {
  const ids = new Set<string>();
  for (const p of typeof filePaths === 'string' ? [filePaths] : filePaths) ids.add(await fileRowIdFor(spaceId, p));
  return [...ids];
}

/**
 * {@link fileRowIdFor} for a directory: its key with no trailing slash (empty for the space's root, which callers refuse), after every legacy row at
 * or under it has been put at its key — the prefix form every `...ByPrefix` / `...Under` function uses, so a regular expression over ids finds them.
 */
export async function fileDirPrefixFor(spaceId: string, dirPath: string): Promise<string> {
  const norm = toDocId(dirPath).replace(/\/?$/, '');
  if (norm) await adoptLegacyRowsUnder(spaceId, norm);
  return norm;
}

/** What a write of a person states about the file beside its size. */
interface FileMetaWrite {
  description?: string; tags?: string[]; properties?: Record<string, string | number | boolean>; ttlDays?: number | null; sha256?: string;
  /** Only where no live record names other bytes at the path: there is one, and the write is refused ({@link PathHasAnotherRecord}). */
  onlyIfFree?: boolean;
}

/** A write that takes no other file's record (`onlyIfFree`) found one at the path. Nothing was written. */
export class PathHasAnotherRecord extends Error {
  override readonly name = 'PathHasAnotherRecord';
}

/**
 * Create or update the metadata record for a file after a write.
 * On first write `createdAt` is set; subsequent writes update `updatedAt` and
 * `sizeBytes`.  `description`, `tags`, and `properties` are only updated when supplied.
 *
 * Two first writes of one path can both find no record. The one that inserts second then goes once more, from its read, as the rewrite it
 * would have been a moment later: a version and a position of its own, over the record that is there now. `isSecondPass` is that pass's own mark,
 * no caller's: a second meeting is thrown.
 */
export async function upsertFileMeta(spaceId: string, filePath: string, sizeBytes: number, opts: FileMetaWrite = {}, isSecondPass = false): Promise<void> {
  // Refused before anything is read; the store write below is admitted and counted again, at the instant it is made.
  assertSpaceTakesWrites(spaceId, 'files');
  const normalised = await fileRowIdFor(spaceId, filePath);
  const now = new Date().toISOString();

  const stored = await col<FileMetaDoc>(spaceCollection(spaceId, 'files')).findOne(
    asFilter<FileMetaDoc>({ _id: normalised }),
  );
  // A FEED MARKER at the path (what a deleted file left where soft delete is off, `files/feed-marker.ts`) is ABSENT to a write: the new file starts clean,
  // carrying nothing of the marker or of the file that was deleted (vet-privacy). The create below replaces it.
  const marker = isFeedMarker(stored);
  const existing = marker ? null : stored;
  /** Is `row` a live record that names other bytes than these? */
  const namesOthers = (row: FileMetaDoc | null): boolean => row !== null && !isFeedMarker(row) && row.deletedAt === undefined && row.sha256 !== opts.sha256;
  if (opts.onlyIfFree && namesOthers(stored)) throw new PathHasAnotherRecord(normalised);

  // The embedding is ENQUEUED after the write, for the same reason as `updateFileMeta` below.
  //
  // This path had a second defect on top of the stale read, and it is the one worth naming: the text it
  // built omitted `excerpt` entirely — a converted document's own opening prose — while `updateFileMeta`
  // included it. So a re-upload silently dropped that prose out of the file's vector, and the only symptom
  // was that a document stopped being findable by its own opening words. Three copies of "what goes into a
  // file's embedding" existed and two of them disagreed; `buildEmbedText` is now the only one.
  if (existing) {
    // `P-32`: an authored write advances the space counter, which is what pages this record to a peer.
    // A re-upload can change the description, the tags and the properties, so it is an authored write.
    const $set: Record<string, unknown> = { updatedAt: now, sizeBytes };
    if (opts.description !== undefined) $set['description'] = opts.description;
    if (opts.tags !== undefined) $set['tags'] = opts.tags;
    // NOT in `$set`: that bag is mapped through `$literal` below, and a merge stage stored as a literal is text. The properties of a rewrite MERGE over the
    // stored bag, as `updateFileMeta`'s do (X-6: an absence never deletes, removing a key is `deleteFields`), and they do so in this write's own pipeline.
    // Only when stated. A writer that does not compute a hash must not erase the one already there — that would
    // turn "unknown" into a permanent state and the skip below into dead code.
    if (opts.sha256 !== undefined) $set['sha256'] = opts.sha256;
    // A write to a soft-deleted path means the file is live again — clear the flag.
    // And the bytes are here: a stamp of the absent-bytes sweep goes in this write (Q-337), or the next pass reads a live file as an orphan.
    // A live row carries no retirement reason either (`RETIRED_BY`): a path the sweep retired and a person writes again is a new life.
    const $unset: Record<string, unknown> = { deletedAt: '', [BYTES_ABSENT_SINCE]: '', [RETIRED_BY]: '' };
    // Only an EXPLICIT ttlDays on a re-upload touches expiry: >0 (re)stamps, 0/null clears it. A plain
    // overwrite (ttlDays omitted) leaves any existing TTL untouched — it must not silently reset.
    if (opts.ttlDays !== undefined) {
      const expireAt = expiryForCreate(spaceId, opts.ttlDays, { collection: 'file' });
      if (expireAt) $set['_expireAt'] = expireAt; else $unset['_expireAt'] = '';
    }
    // Asked again in the write itself: the version is read afresh for every attempt, so it alone does not say that the record is still the one judged above.
    const stillFree = opts.onlyIfFree ? { $or: [{ deletedAt: { $exists: true } }, { sha256: opts.sha256 }] } : {};
    // Each branch's store write is ONE admitted and counted unit, from its own check (`admitSpaceWrite`).
    await admitSpaceWrite(spaceId, 'files', () => writeAtReadVersion(spaceId, 'files', normalised, undefined, async (at) => {
      // A PIPELINE, because what OTHER bytes made goes in this same write (`replacedBytesStages`, files/derived-fields.ts): asked by the
      // database of the stored hash, before the stage that sets the new one, so the row never holds the new hash beside the old bytes'
      // description, excerpt or vector. Every value is a `$literal`: a description that starts with `$` is text, not a field path.
      const values = Object.fromEntries(Object.entries({ ...$set, ...at.patch }).map(([k, v]) => [k, { $literal: v }]));
      const files = col<FileMetaDoc>(spaceCollection(spaceId, 'files'));
      const res = await files.updateOne(
        asFilter<FileMetaDoc>({ $and: [writeFilterFor(normalised, { readSeq: at.readSeq }), stillFree] }),
        [
          ...(opts.sha256 !== undefined ? replacedBytesStages(opts.sha256, 'authored') : []),
          { $set: values },
          ...(opts.properties !== undefined ? [{ $set: { properties: mergePropertiesStage(opts.properties) } }] : []),
          { $unset: Object.keys($unset) },
        ] as never,
      );
      if (res.matchedCount > 0) return res;
      if (opts.onlyIfFree && namesOthers(await files.findOne(asFilter<FileMetaDoc>({ _id: normalised })))) throw new PathHasAnotherRecord(normalised);
      return null;
    }, 'file.upsert'));
  } else {
    // A per-record ttlDays wins; otherwise the space's `file` retention bucket applies. Files have their OWN
    // bucket rather than sharing one with a knowledge collection: they are the largest and most obviously
    // disposable of the five, and they have no type, so the schema tier cannot reach them.
    const expireAt = expiryForCreate(spaceId, opts.ttlDays, { collection: 'file' });
    const [stamp] = await versionsFor(spaceId, [normalised], { parts: ['files'] }) as [VersionAllocation];
    const created = admitSpaceWrite(spaceId, 'files', () => withLandingStamp(spaceId, [localRow(stamp.version)], async ([landing]): Promise<unknown> => {
      const doc: FileMetaDoc = {
        _id: normalised,
        spaceId,
        path: normalised,
        ...(opts.description !== undefined ? { description: opts.description } : {}),
        tags: opts.tags ?? [],
        ...(opts.properties !== undefined ? { properties: opts.properties } : {}),
        createdAt: now,
        updatedAt: now,
        sizeBytes,
        ...(opts.sha256 !== undefined ? { sha256: opts.sha256 } : {}),
        author: authorRef(),
        ...landing!,
        ...(expireAt ? { _expireAt: expireAt } : {}),
      };
      const files = col<FileMetaDoc>(spaceCollection(spaceId, 'files'));
      if (!marker) return files.insertOne(asDoc<FileMetaDoc>(doc));
      // Only while it is still a marker: a row that became live meanwhile is not overwritten, and the insert then meets it as any concurrent create does.
      const replaced = await files.replaceOne(asFilter<FileMetaDoc>({ _id: normalised, ...FEED_MARKER }), asDoc<FileMetaDoc>(doc));
      return replaced.matchedCount > 0 ? replaced : files.insertOne(asDoc<FileMetaDoc>(doc));
    }, 'file.upsert'));
    try {
      await created;
    } catch (err) {
      if (isSecondPass || !isDuplicateKey(err)) throw err;
      return upsertFileMeta(spaceId, filePath, sizeBytes, opts, true);
    }
  }

  // Both branches, unconditionally. A create enqueues for the reason every brain create does — the write
  // should not pay the model's latency — and an update for the correctness reason above. Through the one re-queue of a changed file row
  // (`file-embed-work.ts`), which keeps the write lane and never throws into a write that has landed.
  await requeueEmbedWorkOfChangedRow(spaceId, normalised);
}

/**
 * Record bytes a PEER sent for a file: the local machinery only, never an authored write (`Q-143`).
 *
 * The file-sync pull used `upsertFileMeta`, the upload writer, and so stamped this instance's next `seq` on a file it
 * did not author — after which its copy outranked the publisher's, and the publisher's next description or tag edit
 * was skipped on arrival. An upload is a person changing the content; bytes arriving are not.
 *
 * A known record gets its size and hash. A record the metadata has not reached yet is created at `seq` 0 and
 * authored by the peer, so the first authored metadata to arrive replaces it whatever its `seq`.
 *
 * `filePath` is the PEER's text and is resolved here, by the one resolver (`peerFileKey`, Q-404): the bytes were written at the
 * resolved path, and a row keyed by the spelling (`x/../k.txt`) is one nothing ever reads again. A caller that already holds the
 * key passes it — resolving a key gives the key.
 */
export async function recordArrivedFile(
  spaceId: string,
  filePath: string,
  sizeBytes: number,
  sha256: string,
  from: AuthorRef,
): Promise<void> {
  assertSpaceTakesWrites(spaceId, 'files');
  const { key: normalised } = await peerFileKey(spaceId, filePath);
  await adoptLegacyRow(spaceId, normalised);
  const now = new Date().toISOString();
  // A record NEW here takes this instance's file retention window, as an upload does; one already stored keeps its
  // expiry, because arriving bytes are not an authored write and must not re-slide it.
  const expireAt = expiryForCreate(spaceId, undefined, { collection: 'file' });
  /*
   * Q-725: an arrival takes a POSITION and never a version (`arrivalRow`): the row's `seq` stays the publisher's, so it does not outrank the publisher's
   * next edit, and its position moves, so a reader paging by position (a client's change feed, a peer) hears the file changed. The hold wraps the row
   * write alone, never the byte copy (done before this is called). Bytes equal to what the live row already records are no change: nothing is written
   * and no position taken, so a retried pull emits nothing.
   */
  // An UPSERT: it creates the row when none is there, so it is ONE admitted and counted unit from its own check (`admitSpaceWrite`).
  const changed = await admitSpaceWrite(spaceId, 'files', async () => {
    const files = col<FileMetaDoc>(spaceCollection(spaceId, 'files'));
    const stored = await files.findOne(asFilter<FileMetaDoc>({ _id: normalised }),
      { projection: { seq: 1, sha256: 1, sizeBytes: 1, deletedAt: 1, feedMarker: 1, [BYTES_ABSENT_SINCE]: 1 } }) as Pick<FileMetaDoc, 'seq' | 'sha256' | 'sizeBytes' | 'deletedAt' | 'feedMarker'> & { [BYTES_ABSENT_SINCE]?: string } | null;
    if (stored && stored.deletedAt === undefined && stored.sha256 === sha256 && stored.sizeBytes === sizeBytes) {
      // No change to the record, but the bytes it records are here again: the absent-bytes sweep's stamp goes (Q-337). This is the one arrival that
      // writes no row, so a clearing that rode on the row write would never run for it, and the sweep could retire a file that is on disk.
      if (stored[BYTES_ABSENT_SINCE] !== undefined) {
        await files.updateOne(asFilter<FileMetaDoc>({ _id: normalised, [BYTES_ABSENT_SINCE]: { $exists: true } }), { $unset: { [BYTES_ABSENT_SINCE]: '' } } as never);
      }
      return false;
    }
    if (stored && !isFeedMarker(stored)) {
      /*
       * A row already held takes the new bytes in a PIPELINE, so what OTHER bytes made this instance's copy match by (its excerpt, vector and
       * `matchedText`) goes in the same write, asked by the database of the stored hash (`replacedBytesStages`, files/derived-fields.ts). The
       * description is the publisher's and is not touched ('arrival'): its removal arrives as the publisher's own authored write. `posAtSeq` is
       * the row's own `seq`, read inside the write, so an authored edit between the read and the write cannot leave the two apart.
       */
      const held = await withLandingStamp(spaceId, [arrivalRow(typeof stored.seq === 'number' ? stored.seq : 0)], ([landing]) => files.updateOne(
        asFilter<FileMetaDoc>({ _id: normalised, feedMarker: { $exists: false } }),
        [
          ...replacedBytesStages(sha256, 'arrival'),
          { $set: { sizeBytes: { $literal: sizeBytes }, sha256: { $literal: sha256 }, pos: { $literal: landing!.pos }, posAtSeq: { $ifNull: ['$seq', 0] } } },
          { $unset: ['deletedAt', BYTES_ABSENT_SINCE, RETIRED_BY] },
        ] as never,
      ), 'file.arrival');
      if (held.matchedCount > 0) return true;
    }
    // No row, or a FEED MARKER at the path (a file deleted here, its bytes arriving again): a new row, which starts clean - nothing of the marker.
    await withLandingStamp(spaceId, [arrivalRow(0)], async ([landing]) => {
      const created = {
        spaceId, path: normalised, tags: [], author: from, createdAt: now, updatedAt: now, seq: 0,
        // On INSERT only, by whom these bytes arrived (`deliveredBy`, bundle-51): a record new here is delivered by the peer
        // whose bytes created it. A known row keeps its stamp — an upstream pushing bytes to a path this instance wrote, or
        // that another peer delivered, gains nothing over it.
        // Never an absent key (`stampOfArrival`): a row stamped with nothing is a row nobody can say who delivered.
        deliveredBy: stampOfArrival({ restore: false, doc: {}, deliveredBy: from.instanceId }),
        pos: landing!.pos, posAtSeq: landing!.posAtSeq,
        ...(expireAt ? { _expireAt: expireAt } : {}),
      };
      const replaced = await files.replaceOne(asFilter<FileMetaDoc>({ _id: normalised, ...FEED_MARKER }),
        asDoc<FileMetaDoc>({ _id: normalised, ...created, sizeBytes, sha256 } as FileMetaDoc));
      if (replaced.matchedCount > 0) return;
      await files.updateOne(
        asFilter<FileMetaDoc>({ _id: normalised }),
        asUpdate<FileMetaDoc>({
          $set: { sizeBytes, sha256 },
          // Bytes on disk mean the file is live: a path soft-deleted here and re-created upstream comes back, as the
          // upload writer has always made it (`Q-239`).
          $unset: { deletedAt: '', [BYTES_ABSENT_SINCE]: '', [RETIRED_BY]: '' },
          $setOnInsert: created,
        } as never),
        { upsert: true },
      );
    }, 'file.arrival');
    return true;
  });
  if (!changed) return;
  // A peer's bytes, not a local write: queued in the background lane, and by the RECEIVER's rules — the same step
  // every arriving file's metadata takes, so a file this instance suppresses is not queued and holds no vector
  // (bundle-30 I6, D3: this called `enqueueEmbedJob` directly, past the suppression check).
  await embedArrivedFiles(spaceId, [normalised]);
}

/**
 * Is this file row what `recordArrivedFile` makes: a placeholder that arriving bytes created, with nothing authored in it?
 *
 * The shape that function writes is version 0 and an author that is only the deliverer (`author.instanceId` = `deliveredBy`,
 * by lack of anyone else). It is asked HERE, beside the writer, so the rule that recognises the row cannot drift from the code
 * that makes it: the deletion authority reads such a row as authorless (`fileTargetOf`, Q-405), and a second spelling of the
 * shape would stop recognising a placeholder the moment the writer's shape changed, leaving the file's origin unable to delete it.
 * A row anything has authored (metadata at a seq above 0, or at 0 from an author who is not the deliverer) is not one.
 */
export function isArrivedPlaceholder(row: { seq?: number; author?: { instanceId?: string }; deliveredBy?: string }): boolean {
  const author = row.author?.instanceId;
  return row.seq === 0 && author !== undefined && author !== '' && author === row.deliveredBy;
}

/**
 * Read one file-metadata record by path, or null.
 *
 * Exists for the audit before-snapshot: `updateFileMeta` reads the same document internally but returns
 * only the new one, and the audit change list needs the prior state. Kept as a plain getter rather than
 * changing that signature, so nothing else has to care.
 */
export async function getFileMeta(spaceId: string, filePath: string): Promise<FileMetaDoc | null> {
  const ids = await fileRowIdsToRead(spaceId, filePath);
  const key = ids[0]!;
  // A deleted file's audit record is not a file record: every door that reads one through here — the inspect route,
  // the audit before-snapshot, the extract route's parent — must answer "not found", as it does for a hard delete.
  const rows = await readStoredById<FileMetaDoc>(spaceCollection(spaceId, 'files'), ids, 'all', { filter: NOT_A_FLAGGED_ROW });
  // The row at the key wins; a legacy row (stored under another spelling of the path, Q-413) is PRESENTED at the key. The row is this
  // read's own object and is never stored, so it is relabelled in place: a read causes no write, and no copy of a stored record is made.
  const row = rows.get(key) ?? ids.slice(1).map(id => rows.get(id)).find(r => r !== undefined);
  if (row === undefined) return null;
  row._id = key;
  row.path = key;
  return row;
}

/**
 * Partially update the metadata record for a file (tags, description,
 * entity/chrono/fact linkage, properties).  Re-embeds the record on
 * every successful update.  Returns the updated document, or null if the
 * record does not exist.
 */
export async function updateFileMeta(
  spaceId: string,
  filePath: string,
  opts: {
    description?: string;
    tags?: string[];
    /**
     * The entities, chrono entries and facts this file links to — DESIRED LINK SETS, never stored fields.
     *
     * They were `entityIds`, `chronoIds` and `memoryIds`, and they were both: written onto the record AND
     * handed to `reconcileLinks`. 5.0 removes the arrays, so these are the input and the link records are
     * the storage. Each named class is REPLACED wholesale; an omitted one is untouched.
     */
    linkEntities?: string[];
    linkChronos?: string[];
    linkFacts?: string[];
    properties?: Record<string, string | number | boolean>;
    /**
     * The two record markers a metadata conflict's `keep-local` puts back (Q-426), and no door passes: `descriptionSource` (where a description came from)
     * and `suppressEmbeddings` (the record's own opt-out). Given, BOTH are written as stated: a marker the object lacks is removed, because the kept
     * metadata is applied as it was and not merged into what stands. Omitted, neither is touched (a `description` still drops its stale source).
     */
    markers?: { descriptionSource?: string; suppressEmbeddings?: boolean };
  },
  /** Dot-notation paths to remove, applied AFTER the merge — the only way to unset. See the block below. */
  deleteFieldsPaths?: string[],
  /**
   * Told the entity ids whose `linkEntities` link was taken back because the entity was deleted while the file's links were written (`link_target_removed`,
   * Q-305): the file stays written, and the door says which link was not kept in its answer's `warnings` (`linkTargetRemovedWarnings`), as every record door does.
   */
  onLinksTakenBack?: (entityIds: readonly string[]) => void,
): Promise<FileMetaDoc | null> {
  // Refused before anything is read; the store write below is admitted and counted again, at the instant it is made.
  assertSpaceTakesWrites(spaceId, 'files');
  /*
   * REFERENCES ARE VALIDATED HERE, so a caller cannot reach the collection around the check.
   *
   * The existence check sat only at the two API doors (`api/brain/file-meta.ts` and `mcp/tools/file.ts`),
   * which meant `strictLinkage`'s promise — that a stored reference resolves — held only for callers who
   * remembered it. `files/media/face-embedder.ts` calls this function directly to attach an auto-labelled
   * face's entity, and was never checked. The id comes from a live match so it resolves in practice, but
   * the guarantee was structural in name only.
   *
   * It is `assertDesiredLinks` now — one assertion for the class AND the existence, shared with every
   * other writer, and made before the record is touched so a refusal cannot leave a half-applied update.
   *
   * Owner's ruling, 2026-08-29: *"all upsert/update/insert things must validate."* Same shape as the
   * `upsertEdge` fix, one record type over.
   *
   * Existence is gated on `isStrictLinkage` exactly as the doors were, so a space that opted out is
   * unaffected — the setting exists for staged imports where targets are resolved in a later pass, and
   * moving the check must not quietly withdraw that. The CLASS check is not gated: a file cannot link to
   * another file whatever the space says.
   */
  // The one assertion every writer makes before it writes — class and existence, from `links.ts`.
  const links: DesiredLinks = {
    ...(opts.linkEntities !== undefined ? { entity: opts.linkEntities } : {}),
    ...(opts.linkFacts !== undefined ? { fact: opts.linkFacts } : {}),
    ...(opts.linkChronos !== undefined ? { chrono: opts.linkChronos } : {}),
  };
  await assertDesiredLinks(spaceId, 'file', links);

  const normalised = await fileRowIdFor(spaceId, filePath);
  // The flag is read HERE, where the edit is decided, so every write below it is governed by one read: a flagged row
  // returns null and the doors answer 404. Editing one would write a description, tags and properties onto an audit
  // record, re-queue the embed job the strip removed, and reconcile links off a file that is gone.
  const existing = await col<FileMetaDoc>(spaceCollection(spaceId, 'files'))
    .findOne(asFilter<FileMetaDoc>({ _id: normalised, ...NOT_A_FLAGGED_ROW })) as FileMetaDoc | null;
  if (!existing) return null;

  const now = new Date().toISOString();

  // The re-embed is ENQUEUED after the write — see `embedStoredRecord`, and the note on
  // `BrainEmbedRecordType` for why `file` is in that union at all.
  //
  // This function used to build the text here, from `existing` plus `opts`, and spread the result into
  // `$set` UNCONDITIONALLY while every content field below is guarded by `opts.X !== undefined`. So two
  // concurrent writes to different fields both landed and lost no field — and each wrote a whole embedding
  // describing only its own view, leaving the stored vector describing a record that existed nowhere. There
  // was nothing to notice it with: a file row's `seq` advances only on an AUTHORED write, so a derived-field
  // write leaves it where it was and no precondition on it could have been violated — unlike the four brain
  // types, whose seq advances on every write and which had the identical defect.
  const $set: Record<string, unknown> = { updatedAt: now };
  if (opts.description !== undefined) $set['description'] = opts.description;
  if (opts.tags !== undefined) $set['tags'] = opts.tags;

  /**
   * `properties` MERGES, as it does on all four brain record types (X-6).
   *
   * It replaced until now, and `brain/fact.ts` records what that costs, because the same defect was found
   * and fixed there first: *"An agent patching one key silently destroyed every other property on the record,
   * with no error anywhere."* The sweep that reached fact, chrono, entity and edge did not reach this file,
   * so five tools that take the same-looking arguments had one that behaved differently.
   *
   * Removing a key is `deleteFields`' job below — an absence never means "delete", here or anywhere else.
   *
   * **Callers who send the whole object are unaffected**, which until now was the only thing that worked.
   */
  // A file has no type schema: its keys are ordinary keys, never companions (Q-994).
  const mergedProps = mergePropertiesOrKeep(existing.properties, opts.properties, NO_TYPE);
  if (opts.properties !== undefined) $set['properties'] = mergedProps;

  // A description written WITHOUT declaring a source is a person's own words — the API and the UI edit
  // it that way — so the old provenance has to go with it. Leaving a stale `generated` behind would have
  // the record claim a model wrote what an operator just typed, which is the one thing this field exists
  // to stop being ambiguous.
  const $unset: Record<string, ''> = {};
  // A description given here is a CALLER's, never a derived one (the derived writer is `setDerivedDescriptionIfUnset`,
  // which sets the marker itself), so the stale provenance always goes with it.
  if (opts.description !== undefined) $unset['descriptionSource'] = '';
  if (opts.markers !== undefined) {
    for (const key of ['descriptionSource', 'suppressEmbeddings'] as const) {
      const value = opts.markers[key];
      if (value === undefined) $unset[key] = ''; else { $set[key] = value; delete $unset[key]; }
    }
  }

  /**
   * `deleteFields`, applied AFTER the merge — the same shape and order as the four brain writers.
   *
   * It arrives WITH the merge above and not after it, because the merge alone would have removed the only
   * way a file property could be cleared. Shipping them apart would have traded one silent data loss for a
   * stale key nobody can delete.
   *
   * Every optional field is in the reflect list. A field accepted at the edge and missing here is accepted
   * and then does nothing, which is the failure `validateDeleteFields` exists to prevent at the other end.
   */
  if (deleteFieldsPaths && deleteFieldsPaths.length > 0) {
    const merged: Record<string, unknown> = {
      description: opts.description !== undefined ? opts.description : existing.description,
      excerpt: existing.excerpt,
      tags: opts.tags ?? existing.tags,
      properties: mergedProps ?? {},
    };
    applyDeleteFields(merged, deleteFieldsPaths);

    for (const field of DELETABLE_FILE_META_FIELDS) {
      if (!(field in merged)) {
        $unset[field] = '';
        delete $set[field];
      } else if (deleteFieldsPaths.some(p => p === field || p.startsWith(field + '.'))) {
        $set[field] = merged[field];
      }
    }
  }

  // `P-32`: the only writer of a file's three link arrays, its tags, its description and its properties —
  // every one of them authored, so a write touching any of them advances the space counter and pages the record to
  // a peer. A write touching only local fields (`isLocalFileField`: what the hash does not see, such as the media
  // worker's excerpt) is not authored and stamps nothing: on a receiver, a stamp made its copy outrank the publisher's
  // next edit (`Q-143`).
  const linksGiven = Object.keys(links).length > 0;
  const authored = linksGiven
    || [...Object.keys($set), ...Object.keys($unset)].some(k => k !== 'updatedAt' && !isLocalFileField(k));
  if (!authored) delete $set['updatedAt'];
  // Room for what the patch and its links add, held until both are written: a link that found the space full would leave the patch without it.
  await withRoom(spaceId, () => updateGrowth(spaceId, 'file', normalised, existing, $set, $unset, links), async () => {
    /** The one update, `landing` the stamp of an authored write (and its read version, which the filter names) or absent for a local-fields write. */
    const write = async (landing?: { patch: LocalLanding; readSeq: number | null }) => {
      const set = landing === undefined ? $set : { ...$set, ...landing.patch };
      const update = {
        ...(Object.keys(set).length > 0 ? { $set: set } : {}),
        ...(Object.keys($unset).length > 0 ? { $unset } : {}),
      };
      if (Object.keys(update).length === 0) return null;
      // A local-fields write stamps nothing and so names no version; an authored one lands only on the version its stamp read.
      const filter = landing === undefined ? { _id: normalised } : writeFilterFor(normalised, { readSeq: landing.readSeq });
      const res = await col<FileMetaDoc>(spaceCollection(spaceId, 'files')).updateOne(asFilter<FileMetaDoc>(filter), asUpdate<FileMetaDoc>(update));
      return res.matchedCount > 0 ? res : null;
    };
    // ONE admitted and counted unit, from its own check (`admitSpaceWrite`).
    await admitSpaceWrite(spaceId, 'files', () => (authored
      ? writeAtReadVersion(spaceId, 'files', normalised, undefined, (at) => write({ patch: at.patch, readSeq: at.readSeq }), 'file.update')
      : write()));

    // ONE enqueue, unconditionally, after the write. Not gated on which fields moved: any such condition
    // could only be computed from the read above, which is the stale value this change exists to stop using.
    await requeueEmbedWorkOfChangedRow(spaceId, normalised);

    /*
     * A file's THREE classes — the only record kind with all of them, and the only one whose `_id` is a path.
     *
     * Reconciled from the merged values this function computed, and only for the classes the caller named:
     * omitting `chronoIds` on a patch means "leave the chrono links", not "remove them". `updateFileMeta` is
     * also the ONLY writer of these three fields, so this one call covers every door - REST, MCP and the face
     * labeller, which appends through here rather than writing the array itself.
     */
    if (!linksGiven) return;
    const { takenBack } = await reconcileLinks(spaceId, normalised, 'file', links, existing.author ?? authorRef());
    if (takenBack.length > 0) onLinksTakenBack?.(takenBack);
  });

  // Face recognition side-effects when entity links change.
  //
  // Two cases:
  //   A) Image not yet processed (no face-chunk records) AND reprocessSyncedImages=true
  //      → enqueue a media job so face embeddings are produced.  Once the job runs, a
  //        subsequent label propagation (case B) may fire automatically via image-embedder.
  //   B) Exactly ONE person-type entity AND exactly ONE face-chunk
  //      → propagate that entity as the face label for the chunk (gallery entry).
  //
  // Non-person entities are invisible to both paths.
  // Examples:
  //   [john(person)]                → case B if 1 face chunk, case A if 0
  //   [john(person), london(loc)]   → london ignored; same as above for john
  //   [john(person), alice(person)] → 2 persons — ambiguous, skip case B; still runs case A
  //   [london(location)]            → 0 persons — skip case B; still runs case A
  if (opts.linkEntities !== undefined && opts.linkEntities.length > 0) {
    try {
      const { getFaceRecognitionConfig } = await import('../config/loader.js');
      const faceCfg = getFaceRecognitionConfig();
      if (faceCfg.enabled) {
        const faceChunkCount = await col<FileMetaDoc>(spaceCollection(spaceId, 'files')).countDocuments(
          asFilter<FileMetaDoc>({ parentFileId: normalised, faceEmbedding: { $exists: true } }),
        );

        if (faceChunkCount === 0 && faceCfg.reprocessSyncedImages) {
          // Case A: image not yet processed by face recognizer — enqueue for processing.
          const { resolveInputFormat } = await import('../files/converters/pipeline.js');
          if (resolveInputFormat(normalised) === 'image') {
            const { enqueueMediaJob } = await import('./media/job-queue.js');
            // Shared table. The inline map this replaced defaulted to `image/jpeg`, so any image whose
            // extension it did not list was actively mislabelled rather than merely unknown.
            const { mimeTypeForPath } = await import('./mime.js');
            await enqueueMediaJob(spaceId, normalised, mimeTypeForPath(normalised), 'image');
          }
        } else if (faceChunkCount === 1) {
          // Case B: face chunks exist — propagate label if exactly 1 person entity.
          const entities = await readRowsById<{ _id: string; type: string }>(
            spaceCollection(spaceId, 'entities'), opts.linkEntities, { type: 1 });
          const personEntities = entities.filter(e =>
            faceCfg.personEntityTypes.some(t => t.toLowerCase() === e.type.toLowerCase()),
          );
          if (personEntities.length === 1) {
            const { propagateFaceLabel } = await import('./media/face-embedder.js');
            await propagateFaceLabel(spaceId, normalised, personEntities[0]!._id);
          }
        }
      }
    } catch { /* non-fatal — face side-effects must never block file meta write */ }
  }

  return col<FileMetaDoc>(spaceCollection(spaceId, 'files'))
    .findOne(asFilter<FileMetaDoc>({ _id: normalised }), { projection: NEVER_RETURNED_PROJECTION }) as Promise<FileMetaDoc | null>;
}

/**
 * Retire the LIVE file rows among `ids` (one page, at most `READ_CHUNK`) as ONE position block and one bulk write of per-row patches: `'flag'` flags each
 * and strips what its bytes made (soft delete on: the audit row), `'mark'` replaces each by its FEED MARKER (soft delete off, `files/feed-marker.ts`).
 * Either way the retirement and its position are ONE write per row, so no crash can leave a row gone or flagged without the position a change feed
 * reads it by (bundle-255). `posAtSeq` is the row's own `seq`, read inside the write. A row that is not live (already flagged, a marker, a chunk) is
 * not touched: a second deletion takes no new position. Answers the ids it retired.
 */
async function retireLivePage(spaceId: string, ids: readonly string[], how: 'flag' | 'mark', opts: RetireOptions = {}): Promise<string[]> {
  if (ids.length === 0) return [];
  const coll = col<FileMetaDoc>(spaceCollection(spaceId, 'files'));
  // `onlyIf` narrows both the read and the write: a row rewritten since the caller decided is neither read here nor retired.
  const live = { ...LIVE_FILE_ROW, ...(opts.onlyIf ?? {}) };
  const rows = await coll.find(asFilter<FileMetaDoc>({ _id: { $in: [...ids] }, ...live }), { projection: { _id: 1, seq: 1 } })
    .toArray() as unknown as Array<{ _id: string; seq?: number }>;
  if (rows.length === 0) return [];
  const deletedAt = new Date().toISOString();
  // The hold lasts one bulk write per page: the block is taken, the page's patches written, the hold released.
  await withLandingStamp(spaceId, rows.map(r => arrivalRow(typeof r.seq === 'number' ? r.seq : 0)), (patches) => writeInOneCommands(rows.map((r, i) => ({
    updateOne: {
      filter: asFilter<FileMetaDoc>({ _id: r._id, ...live }),
      update: (how === 'flag' ? flagAndStrip(patches[i]!.pos, deletedAt, opts.retiredBy) : feedMarkerStages(spaceId, patches[i]!.pos, deletedAt, opts.retiredBy)) as never,
    },
  })), (slice, { ordered }) => coll.bulkWrite(slice, { ordered }), { ordered: false }), 'file.retire');
  // With a filter, a row read live may have changed before the write: only what the write retired is answered, read back by the retirement's own
  // instant (the marker and the flag both carry it).
  if (opts.onlyIf === undefined) return rows.map(r => r._id);
  const taken = await coll.find(asFilter<FileMetaDoc>({ _id: { $in: rows.map(r => r._id) }, deletedAt }), { projection: { _id: 1 } }).toArray();
  return taken.map(r => String(r._id));
}

/**
 * How a retirement may be narrowed and said (Q-337). `onlyIf` is merged into the filter of the read and of the write, so a row rewritten after the
 * caller decided is not retired (the absent-bytes sweep passes the stamp, hash and update time it decided on); `retiredBy` is carried on the
 * marker or the flag ({@link RetiredBy}).
 */
export interface RetireOptions {
  onlyIf?: Readonly<Record<string, unknown>>;
  retiredBy?: RetiredBy;
}

/**
 * Take a deleted file's metadata record out of view where soft delete is OFF: its live row becomes its FEED MARKER ({@link retireLivePage}), and what
 * else is stored at the ids (a derived row keyed there, an audit row an earlier soft delete left) is removed, the change feed's floor raised over it
 * FIRST (`files/file-feed-floor.ts`). One position block and one bulk write per `READ_CHUNK` ids, so many rows are never one write each.
 */
export async function deleteFileMeta(
  spaceId: string,
  filePaths: string | readonly string[],
  opts: RetireOptions = {},
): Promise<number> {
  const ids = await fileRowIdsFor(spaceId, filePaths);
  if (ids.length === 0) return 0;
  let retired = 0;
  await admitSpaceWrite(spaceId, 'files', async () => {
    const coll = col<FileMetaDoc>(spaceCollection(spaceId, 'files'));
    for (let i = 0; i < ids.length; i += READ_CHUNK) {
      const part = ids.slice(i, i + READ_CHUNK);
      retired += (await retireLivePage(spaceId, part, 'mark', opts)).length;
      // A narrowed retirement takes the live rows it matched and nothing else stored at the ids.
      if (opts.onlyIf !== undefined) continue;
      const rest = await coll.find(asFilter<FileMetaDoc>({ _id: { $in: part }, feedMarker: { $exists: false } }), { projection: { _id: 1, pos: 1 } })
        .toArray() as unknown as Array<{ _id: string; pos?: number }>;
      if (rest.length === 0) continue;
      await raiseFileFeedFloorOver(spaceId, rest);
      await coll.deleteMany(asFilter<FileMetaDoc>({ _id: { $in: rest.map(r => r._id) }, feedMarker: { $exists: false }, $or: [{ parentFileId: { $exists: true } }, { deletedAt: { $exists: true } }] }));
    }
  });
  return retired;
}

/**
 * Remove all metadata records whose path starts with `dirPath/`.
 * Used when an entire directory is deleted recursively.
 *
 * What hangs off the files goes first (the derived rows and the audit rows an earlier soft delete flagged); the live file rows go LAST,
 * a page at a time ({@link retireLiveRowsInPages}), because they are what tells a retry the delete is still owed.
 */
export async function deleteFileMetaByPrefix(
  spaceId: string,
  dirPath: string,
  { onRetired }: RetireUnderOptions = {},
): Promise<void> {
  const norm = await fileDirPrefixFor(spaceId, dirPath);
  if (!norm) return; // guard: empty path would match everything
  const coll = col<FileMetaDoc>(spaceCollection(spaceId, 'files'));
  // The removals are ONE admitted and counted unit, from their own check (`admitSpaceWrite`).
  await admitSpaceWrite(spaceId, 'files', async () => {
    // What hangs off the files, and the deletion rows earlier deletes left under the folder (audit rows, feed markers), a page at a time: each page
    // raises the change feed's floor over the positions it removes FIRST, so a cursor from before an erased deletion is refused, never served past it.
    await eachIdPage<{ _id: string; pos?: number }>(
      { collection: spaceCollection(spaceId, 'files'), filter: { _id: underPrefix(norm + '/'), $or: [{ parentFileId: { $exists: true } }, { deletedAt: { $exists: true } }] }, projection: { _id: 1, pos: 1 }, size: READ_CHUNK },
      async rows => {
        await raiseFileFeedFloorOver(spaceId, rows);
        await coll.deleteMany(asFilter<FileMetaDoc>({ _id: { $in: rows.map(r => String(r._id)) }, $or: [{ parentFileId: { $exists: true } }, { deletedAt: { $exists: true } }] }));
      },
    );
    // The live files leave their feed markers, a page at a time, last.
    await retireLiveRowsInPages(spaceId, norm + '/', ids => retireLivePage(spaceId, ids, 'mark'), onRetired);
  });
}

/** What a retire of the rows under a directory tells its caller. */
export interface RetireUnderOptions {
  /**
   * Called with the paths of each page of live file rows once that page has been retired (removed or flagged), in `_id` order: the
   * paths a directory delete announces. Never called for a derived row, an audit row an earlier delete flagged or a row that was
   * not live when the page was read, so a path is told once however the act is retried: a retry finds the rows already gone.
   */
  onRetired?: (paths: readonly string[]) => void;
}

/**
 * Retire the LIVE file rows under `prefix` (a directory's id and a slash) a page at a time: each page is read, retired by `retirePage`
 * and handed to `onRetired`, in that order, then the next is read after the last id. A page, and never the whole subtree at once, so a
 * directory of a million files is not one command nor one list in memory; read BEFORE its retire, because afterwards the rows are gone
 * or flagged and nothing says which were live. The announcement follows the retire, so a retire that fails announces nothing for its
 * page and the retry (which finds those rows still live) announces them once: at-most-once, as the single-file delete is.
 */
async function retireLiveRowsInPages(
  spaceId: string, prefix: string, retirePage: (ids: string[]) => Promise<unknown>, onRetired?: (paths: readonly string[]) => void,
): Promise<void> {
  await eachIdPage<{ _id: string }>(
    { collection: spaceCollection(spaceId, 'files'), filter: { _id: underPrefix(prefix), ...LIVE_FILE_ROW }, projection: { _id: 1 }, size: READ_CHUNK },
    async rows => {
      const ids = rows.map(r => String(r._id));
      await retirePage(ids);
      onRetired?.(ids);
    },
  );
}

/**
 * The paths of the live file records at `path` or under `path/` — files only, never their derived records, and never
 * one already soft-deleted. What a delete or move whose bytes have already gone still owes, which is how a retry
 * after a store failure finds the act it has to complete (bundle-30 I14): the record is the marker, and the cascades
 * remove it last.
 */
export async function fileRecordPaths(spaceId: string, path: string): Promise<string[]> {
  const filter = await liveFileRecords(spaceId, path, 'at-or-under');
  if (!filter) return [];
  // `LIVE_FILE_ROW` here as well as in `liveFileRecords`: the predicate belongs to the READ, so a caller handing this
  // function another filter cannot make it answer about a chunk or an audit row.
  const rows = await col<FileMetaDoc>(spaceCollection(spaceId, 'files'))
    .find(asFilter<FileMetaDoc>({ ...filter, ...LIVE_FILE_ROW }), { projection: { _id: 1 } }).toArray();
  return rows.map(r => String(r._id));
}

/**
 * Whether any live file record is at `path` or under `path/` — the yes/no form of {@link fileRecordPaths}, read as one
 * record (bundle-30 I15, preship-3 P3-7). A retried move asks it of its source; the list it used to load held every
 * record id under a folder to answer one bit.
 */
export async function hasLiveFileRecordAt(spaceId: string, path: string): Promise<boolean> {
  return anyLiveFileRecord(spaceId, await liveFileRecords(spaceId, path, 'at-or-under'));
}

/**
 * Whether the live file record AT `path` itself exists — not one under it. What a delete of ONE file asks of a path
 * whose bytes are gone: a record the delete is still owed (the bytes went, a store failure stopped the rest) answers
 * yes; a record a soft delete flagged, a derived chunk or face record, and a folder that only has files under it
 * answer no, so a retried delete of a file that is already gone is not found rather than done a second time (Q-343).
 * {@link hasLiveFileRecordAt} is at-or-under and answers a move's question, not this one.
 */
export async function hasLiveFileRecordExactlyAt(spaceId: string, path: string): Promise<boolean> {
  return anyLiveFileRecord(spaceId, await liveFileRecords(spaceId, path, 'exactly-at'));
}

/** Whether any live file record is strictly under `dir/` — what a directory delete a store failure stopped still owes. */
export async function hasLiveFileRecordUnder(spaceId: string, dir: string): Promise<boolean> {
  return anyLiveFileRecord(spaceId, await liveFileRecords(spaceId, dir, 'under'));
}

async function anyLiveFileRecord(spaceId: string, filter: Filter<FileMetaDoc> | null): Promise<boolean> {
  if (!filter) return false;
  // The function is named for LIVE file records, so the predicate is inside it rather than in each caller's filter:
  // every caller passes `liveFileRecords(...)`, and the one that forgets must not get a different answer.
  return (await col<FileMetaDoc>(spaceCollection(spaceId, 'files'))
    .findOne(asFilter<FileMetaDoc>({ ...filter, ...LIVE_FILE_ROW }), { projection: { _id: 1 } })) !== null;
}

/**
 * The live FILE records of a scope around `path`: `'under'` is under `path/`, `'exactly-at'` is `path` alone and
 * `'at-or-under'` is both. Never a derived record, never a soft-deleted one. `null` for an empty path, which would
 * match everything.
 */
async function liveFileRecords(spaceId: string, path: string, scope: 'under' | 'exactly-at' | 'at-or-under'): Promise<Filter<FileMetaDoc> | null> {
  // A row stored under a legacy spelling is put at its key before the key is looked up (`fileRowIdFor`, `fileDirPrefixFor`).
  const norm = scope === 'exactly-at' ? (await fileRowIdFor(spaceId, path)).replace(/\/?$/, '') : await fileDirPrefixFor(spaceId, path);
  if (!norm) return null;
  const under = { _id: underPrefix(norm + '/') };
  const reach = scope === 'under' ? under : scope === 'exactly-at' ? { _id: norm } : { $or: [{ _id: norm }, under] };
  return asFilter<FileMetaDoc>({ ...reach, ...LIVE_FILE_ROW });
}

/**
 * Soft-delete: flag a single file's metadata record as deleted (`deletedAt = now`)
 * instead of removing it. No-op if the record does not exist, **and for one already flagged**: a deletion that is
 * already recorded is not stamped again, so a second tombstone for the same path — a peer's relayed one beside ours —
 * cannot re-flag the row. Used when `softDeleteFileMeta` is enabled so a deleted file leaves an auditable record.
 *
 * **The flag is LOCAL state, and it stamps no `seq` and no `updatedAt`** (`Q-257`). It used to take a seq "so a peer sees
 * the flag", and a peer never saw one: `deletedAt` is not a wire key, so the row went out stripped of it and landed LIVE,
 * removing the tombstone the peer held for the file — and its seq outranked the tombstone's `rowSeq`, so the file came back
 * on a third peer. The deletion reaches peers as the file TOMBSTONE the delete writes, which each applies by its own
 * setting; the flagged row is this instance's audit record, offered to nobody and hashed by nothing (`LIVE_FILE_ROW`).
 * On a receiver whose bytes later revive the path, a seq of the flag's own would also outrank the publisher's next edit.
 */
export async function markFileMetaDeleted(
  spaceId: string,
  filePaths: string | readonly string[],
  opts: RetireOptions = {},
): Promise<number> {
  const ids = await fileRowIdsFor(spaceId, filePaths);
  if (ids.length === 0) return 0;
  let retired = 0;
  await admitSpaceWrite(spaceId, 'files', async () => {
    for (let i = 0; i < ids.length; i += READ_CHUNK) retired += (await retireLivePage(spaceId, ids.slice(i, i + READ_CHUNK), 'flag', opts)).length;
  });
  return retired;
}

/**
 * The ONE write that flags a row and removes everything its bytes made — `Q-418`.
 *
 * ## Why it is one write and not two
 *
 * The flag and the strip have to land together or not at all. As two statements, a crash between them leaves a
 * flagged row still holding its vector and its text, and nothing ever re-runs the strip: the second attempt sees a
 * row that is already flagged and does nothing. So the window is not small, it is permanent.
 *
 * ## What goes, and why each
 *
 * The vector and its model, and `matchedText`: the row must not be rankable or findable by text. `excerpt`: a
 * verbatim passage of a document whose bytes are deleted. `sha256`: a fingerprint of those same bytes.
 * `embeddingStatus`: left at `complete` it makes a re-upload of identical bytes skip reprocessing, so a revived path
 * would never be read again. A machine-made `description` goes with its marker; a person's stays, with `path`,
 * `author`, `createdAt`, `deletedAt`, the retention stamp, `tags` and `properties` — what somebody deleted, not what
 * the bytes produced.
 *
 * ## Why the removal itself is not spelled here
 *
 * `stripDerivedStages` (`files/derived-fields.ts`) is the one definition of what the bytes made, and the one-off repair
 * of rows flagged by a release before this write existed uses the same stages. Two spellings would differ by exactly
 * one field on the day somebody adds one, and the repair would be the half that still held it.
 */
function flagAndStrip(pos: number, deletedAt: string = new Date().toISOString(), retiredBy?: RetiredBy): object[] {
  // The flag takes a POSITION (bundle-255: the change feed reads the deletion by it) and never a version: `posAtSeq` is the row's own `seq`, read in
  // the write, so the position repair (which re-stamps a row whose `posAtSeq` is not its `seq`) leaves it alone.
  // The reason is SET or REMOVED, never left: a row once retired by the sweep, revived, then deleted by a person is that person's delete.
  return [{
    $set: { deletedAt: { $literal: deletedAt }, pos: { $literal: pos }, posAtSeq: { $ifNull: ['$seq', 0] }, [RETIRED_BY]: retiredBy !== undefined ? { $literal: retiredBy } : '$$REMOVE' },
  }, ...stripDerivedStages()];
}

/**
 * Take a file's metadata row out of view as this instance is configured to: flag it (`softDeleteFileMeta`, retained for audit)
 * or remove it. The one answer for every row a delete retires — the file's own, and each sidecar row a peer's bytes made at a
 * path under it (`deleteConversionArtifacts`) — so a soft delete cannot flag the first and hard-delete the second.
 */
export async function retireFileMeta(spaceId: string, filePath: string): Promise<void> {
  await retireFileMetaMany(spaceId, [filePath]);
}

/**
 * {@link retireFileMeta} for many rows at once — ONE rule, the single row a parameter: one `updateMany` (flag-and-strip, only a live row) or one
 * `deleteMany` per `READ_CHUNK` ids, inside one admitted unit. The rows an ARRIVED sidecar made (a peer that never converted delivers its sidecars as
 * ordinary files) were retired one write per row, so a file with fifty of them cost fifty writes.
 */
export async function retireFileMetaMany(spaceId: string, filePaths: readonly string[], opts: RetireOptions = {}): Promise<number> {
  return getConfig().softDeleteFileMeta === true ? markFileMetaDeleted(spaceId, filePaths, opts) : deleteFileMeta(spaceId, filePaths, opts);
}

/**
 * {@link retireFileMeta} for every row under a directory: flag the file rows and remove their derived rows (`softDeleteFileMeta`),
 * or remove them all. The same configured answer as for one row, asked once for the whole subtree, so a directory's delete cannot
 * spell the soft-or-hard choice a second way from a file's.
 */
export async function retireFileMetaUnder(spaceId: string, dirPath: string, options: RetireUnderOptions = {}): Promise<void> {
  if (getConfig().softDeleteFileMeta === true) await markFileMetaDeletedByPrefix(spaceId, dirPath, options);
  else await deleteFileMetaByPrefix(spaceId, dirPath, options);
}

/**
 * Soft-delete a whole directory subtree: flag every live top-level file record under
 * `dirPath/` as deleted, and hard-remove the derived chunk records (which carry no
 * independent audit value). The `_converted`/`_extracted` sidecars are cleaned
 * separately by deleteConversionArtifactsByPrefix. As for one file ({@link markFileMetaDeleted}): a row already
 * flagged keeps its first flag, and the flag stamps no `seq` and no `updatedAt` — it is local state.
 */
export async function markFileMetaDeletedByPrefix(
  spaceId: string,
  dirPath: string,
  { onRetired }: RetireUnderOptions = {},
): Promise<void> {
  const norm = await fileDirPrefixFor(spaceId, dirPath);
  if (!norm) return; // guard: empty path would match everything
  const coll = col<FileMetaDoc>(spaceCollection(spaceId, 'files'));
  // The removals and the flagging are ONE admitted and counted unit, from their own check (`admitSpaceWrite`).
  await admitSpaceWrite(spaceId, 'files', async () => {
    // Remove derived chunk records outright, first: the LIVE file rows are what tell a retry the delete is still owed, so they go last.
    await coll.deleteMany(
      asFilter<FileMetaDoc>({ _id: underPrefix(norm + '/'), parentFileId: { $exists: true } }),
    );
    // Flag the user-visible file records, and strip what their bytes made, in the SAME write — the identical rule as
    // for one file, from the one place that states it. A directory delete reaches here and never through
    // `markFileMetaDeleted`, so a guard written there alone would simply not apply to a folder (`Q-418`).
    await retireLiveRowsInPages(spaceId, norm + '/', ids => retireLivePage(spaceId, ids, 'flag'), onRetired);
  });
}
