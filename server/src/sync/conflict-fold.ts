/**
 * The boot fold of the conflict copy records written before a peer's copies of one file were one record (bundle-423, Q-83).
 *
 * ## What it prevents
 *
 * An older build wrote one record per copy, under a fresh uuid. The page and the resolve acts read one record per (space, original path,
 * peer), under `fileConflictIdFor`, so the records left from before must become that one record, or the queue shows the copies of one file
 * as many rows beside a record that holds them again. A key can hold more records than any one read: the fold reads a key in pages by id
 * (never the record under the key's id among them, which is read by its own id) and merges until none is left, so no number of old records
 * leaves a key half folded for ever.
 */
import type { ConflictDoc } from '../config/types.js';
import { col, asFilter, asDoc } from '../db/mongo.js';
import { idKeysetPage, eachIdPage } from '../db/id-keyset-page.js';
import { isDuplicateKey } from '../db/write-errors.js';
import { walkSpaces } from '../util/housekeeping-walk.js';
import { configuredSpaces } from '../spaces/space-lookup.js';
import { spaceCollection } from '../db/space-collection.js';
import { fileConflictIdFor } from './metadata-conflict.js';
import { copiesOf, evictCopies, KEY_WRITE_ATTEMPTS, MAX_OLDER_COPIES } from './file-agreement.js';

/** Every field a copy record holds: a page of legacy records is merged whole, and a pager's projection always names what it reads. */
const CONFLICT_FIELDS = {
  _id: 1, spaceId: 1, kind: 1, originalPath: 1, conflictPath: 1, peerInstanceId: 1, peerInstanceLabel: 1, detectedAt: 1,
  size: 1, sha256: 1, olderCopies: 1, networkId: 1, deleteOnlyPaths: 1,
} as const;

/** Records the key scan reads at once while it looks for the keys to fold. */
const KEY_SCAN_PAGE = 500;

/** The most legacy records of one key merged in one write: a key with more is folded in as many writes as it takes. */
const KEY_MERGE_CAP = 500;

/**
 * Merge up to {@link KEY_MERGE_CAP} legacy records of one key into the record under its derived id: every copy each names, newest first by
 * `detectedAt`, one path once. A record already under the id is written only where it still is what was read; a racing writer makes the
 * fold read again. The merged records are deleted after the write, so a crash between the two leaves them for the next run, which folds
 * them again (a path is named once). Returns how many legacy records it merged (0 when none is left, or the writers raced past the attempts).
 */
async function foldPage(spaceId: string, originalPath: string, peerInstanceId: string): Promise<number> {
  const coll = col<ConflictDoc>(spaceCollection(spaceId, 'conflicts'));
  const id = fileConflictIdFor(spaceId, originalPath, peerInstanceId);
  for (let attempt = 1; attempt <= KEY_WRITE_ATTEMPTS; attempt++) {
    // Read as a page of one: the write below is guarded by what was read (its newest path and its count of older copies), so a writer
    // that raced makes it match nothing and the fold reads again.
    const [current] = await coll.find(asFilter<ConflictDoc>({ _id: id })).limit(1).toArray() as ConflictDoc[];
    const { rows: legacy } = await idKeysetPage<ConflictDoc>({
      collection: spaceCollection(spaceId, 'conflicts'), size: KEY_MERGE_CAP, projection: CONFLICT_FIELDS,
      filter: { kind: { $ne: 'metadata' }, originalPath, peerInstanceId, _id: { $ne: id } },
    }, undefined);
    if (legacy.length === 0) return 0;
    const seen = new Set<string>();
    // Stable: the record under the id first, so of two copies at one instant its order stands.
    const records = [...(current ? [current] : []), ...legacy];
    // A record a crash left without a newest copy names none (`path` null): it is never merged in as the newest.
    const copies = records.flatMap(copiesOf)
      .filter(c => c.path != null && (seen.has(c.path) ? false : (seen.add(c.path), true)))
      .sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
    const newest = copies[0]!;
    const from = records.reduce((a, b) => (b.detectedAt > a.detectedAt ? b : a));
    const deleteOnly = [...new Set(records.flatMap(r => r.deleteOnlyPaths ?? []))].filter(p => seen.has(p));
    const doc: ConflictDoc = {
      _id: id, spaceId, originalPath, conflictPath: newest.path, detectedAt: newest.detectedAt,
      ...(newest.size !== undefined ? { size: newest.size } : {}), ...(newest.sha256 !== undefined ? { sha256: newest.sha256 } : {}),
      peerInstanceId, peerInstanceLabel: from.peerInstanceLabel, ...(from.networkId !== undefined ? { networkId: from.networkId } : {}),
      olderCopies: copies.slice(1, 1 + MAX_OLDER_COPIES), ...(deleteOnly.length > 0 ? { deleteOnlyPaths: deleteOnly } : {}),
    };
    if (current) {
      const r = await coll.replaceOne(asFilter<ConflictDoc>({ _id: id, conflictPath: current.conflictPath,
        $expr: { $eq: [{ $size: { $ifNull: ['$olderCopies', []] } }, (current.olderCopies ?? []).length] } }), doc);
      if (r.matchedCount === 0) continue;
    } else {
      try { await coll.insertOne(asDoc<ConflictDoc>(doc)); } catch (err) { if (isDuplicateKey(err)) continue; throw err; }
    }
    await coll.deleteMany(asFilter<ConflictDoc>({ _id: { $in: legacy.map(r => r._id) } }));
    await evictCopies(spaceId, originalPath, from.peerInstanceLabel, copies.slice(1 + MAX_OLDER_COPIES), [newest, ...doc.olderCopies!]);
    return legacy.length;
  }
  return 0;
}

/** Fold every legacy record of one key: a page at a time until a page is not full. */
async function foldKey(spaceId: string, originalPath: string, peerInstanceId: string): Promise<void> {
  while (await foldPage(spaceId, originalPath, peerInstanceId) === KEY_MERGE_CAP);
}

/** The keys of a space's copy records that are not under their derived id: read in pages by id, so the read is bounded however many there are. */
async function keysToFold(spaceId: string): Promise<Array<{ originalPath: string; peerInstanceId: string }>> {
  const keys = new Map<string, { originalPath: string; peerInstanceId: string }>();
  await eachIdPage<Pick<ConflictDoc, '_id' | 'originalPath' | 'peerInstanceId'>>({
    collection: spaceCollection(spaceId, 'conflicts'), size: KEY_SCAN_PAGE, filter: { kind: { $ne: 'metadata' } },
    projection: { _id: 1, originalPath: 1, peerInstanceId: 1 },
  }, async (page) => {
    for (const r of page) {
      if (r._id === fileConflictIdFor(spaceId, r.originalPath, r.peerInstanceId)) continue;
      keys.set(JSON.stringify([r.originalPath, r.peerInstanceId]), { originalPath: r.originalPath, peerInstanceId: r.peerInstanceId });
    }
  });
  return [...keys.values()];
}

/** The step the boot fold is reported under. */
const FOLD_STEP = 'conflict-fold';

/**
 * Fold the copy records written before a peer's copies of one file were one record (bundle-423, Q-83): in every configured space, each
 * record not under its key's derived id (a uuid, or a renamed space's id) is merged into the record under it, by (original path, peer),
 * newest first, and then deleted. Rerunnable: a run folds what an earlier one left, and changes nothing where nothing is left.
 *
 * Allowed at boot because the conflicts collection is this instance's own state, never replicated: no peer overwrites what it writes.
 * Run before the sync scheduler, so no pull writes beside a record still to be folded.
 */
export async function foldFileConflicts(): Promise<void> {
  await walkSpaces(FOLD_STEP, configuredSpaces(), async (space) => {
    for (const key of await keysToFold(space.id)) await foldKey(space.id, key.originalPath, key.peerInstanceId);
  }, { when: 'next boot' });
}
