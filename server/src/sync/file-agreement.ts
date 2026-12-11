/**
 * What this instance and one peer last agreed a file is, and what a peer's other copy of it becomes: the decision both byte doors
 * (the pull in `sync/file-sync.ts` and the peer upload at `POST /api/files/:spaceId`) take, and the records it leaves.
 *
 * ## What it prevents
 *
 * A file has no `seq`, so two copies with different bytes cannot be ordered: the rule (`decideFilePull`) replaces ours only when ours is
 * still the hash both last held (`syncBase.<peer>`), and otherwise keeps ours and saves theirs as a conflict copy. The pull asked it; the
 * upload door a peer pushes to did not, and stored a peer's bytes over the live file whenever no tombstone spoke (Q-410). So a sender
 * with no agreed hash whose clock ran ahead, or any client holding a peer token, overwrote local work with nothing to recover from.
 * Both doors now ask {@link decidePeerCopy}, record a conflict through {@link recordFileConflict} and an agreement through
 * {@link recordSyncBase}, so the two cannot answer the same situation differently.
 *
 * The agreed hash is LOCAL state, never replicated (the ingest schema does not declare `syncBase`, and the space hash leaves it out).
 */
import type { ConflictDoc, FileMetaDoc } from '../config/types.js';
import type { ConflictCopy } from '../config/types-conflicts.js';
import { col, asFilter, asDoc, asUpdate } from '../db/mongo.js';
import { isDuplicateKey } from '../db/write-errors.js';
import { resolveSafePathChecked } from '../files/sandbox.js';
import { deleteStoredIfPresent } from '../files/stored-bytes.js';
import { walkSpaces } from '../util/housekeeping-walk.js';
import { configuredSpaces } from '../spaces/space-lookup.js';
import { fileConflictIdFor, carryingNetworks, conflictNetworkFor } from './metadata-conflict.js';
import { spaceCollection } from '../db/space-collection.js';
import { log, peerText } from '../util/log.js';
import { toDocId } from '../util/paths.js';
import { assertSpaceTakesWrites, isActRefusal } from '../spaces/space-write-gate.js';
import { decideFilePull, type FilePullAction } from './file-conflict.js';
import { LIVE_FILE_ROW } from '../files/live-file-row.js';
import { emitNetworkWebhookEvent } from '../webhooks/dispatcher.js';
import { eventText } from '../webhooks/event-text.js';

/** A file row with the agreed hash per peer (`syncBase.<peer instance id>`). */
export type SyncedFileMeta = FileMetaDoc & { syncBase?: Record<string, string> };

/**
 * The Mongo path of the base recorded for `peerId` (`syncBase.<peer instance id>`): the ONE place the key is formed, read by the
 * pull, the push door and the file stamp report.
 */
export function syncBasePath(peerId: string): string {
  return `syncBase.${peerId}`;
}

/** Record that this instance and `peerId` now both hold `sha256` for the file at `filePath`. A space an act holds is left alone. */
export async function recordSyncBase(spaceId: string, filePath: string, peerId: string, sha256: string): Promise<void> {
  try { assertSpaceTakesWrites(spaceId, 'files'); } catch (err) { if (isActRefusal(err)) return; throw err; }
  await col<SyncedFileMeta>(spaceCollection(spaceId, 'files'))
    .updateOne(asFilter<SyncedFileMeta>({ _id: filePath }), asUpdate<SyncedFileMeta>({ $set: { [syncBasePath(peerId)]: sha256 } }))
    .catch(err => log.warn(`recordSyncBase ${peerText(filePath)}: ${peerText(err)}`));
}

/**
 * What a peer's copy of the file at `key` (resolved key, never the peer's spelling) with `incomingSha256` becomes here, read from the
 * live row: `write` (no live file), `skip` (the same bytes, or the agreed version while ours moved on), `replace` (ours is still the
 * agreed version) or `conflict-copy`. A row deleted here, or one with no hash recorded, is no live copy to keep.
 */
export async function decidePeerCopy(
  spaceId: string, key: string, incomingSha256: string, peerId: string,
): Promise<{ action: FilePullAction; sameBytes: boolean }> {
  const row = await col<SyncedFileMeta>(spaceCollection(spaceId, 'files')).findOne(
    asFilter<SyncedFileMeta>({ ...LIVE_FILE_ROW, _id: toDocId(key) }),
    { projection: { sha256: 1, [syncBasePath(peerId)]: 1 } },
  );
  const live = row && typeof row.sha256 === 'string' ? { path: key, sha256: row.sha256 } : undefined;
  const base = row?.syncBase?.[peerId];
  const action = decideFilePull(live, { path: key, sha256: incomingSha256 }, typeof base === 'string' ? base : undefined);
  return { action, sameBytes: live?.sha256 === incomingSha256 };
}

/**
 * The most copies a record keeps besides its newest: past it the oldest leave the record (`evictCopies`). A peer that keeps sending new
 * bytes for one file would otherwise grow one record without end, and the page shows every copy a record names.
 */
export const MAX_OLDER_COPIES = 50;

/** What a door knows of the copy it stored, beside its path: the network it came through (the sender's word), and its plaintext size and sha256. */
export interface ConflictCopyFacts { networkId?: string; size?: number; sha256?: string }

/** A value placed in an update pipeline as itself: a path or label that begins with `$` is a field reference to the pipeline. */
const lit = (value: unknown): { $literal: unknown } => ({ $literal: value });
/** A field set when known and removed when not, so a record never carries a `null` a reader must tell from absent. */
const known = (value: unknown): unknown => (value === undefined ? '$$REMOVE' : lit(value));

/** A record's copies, newest first: its newest (the top-level fields) and the ones it replaced. */
export function copiesOf(doc: Pick<ConflictDoc, 'conflictPath' | 'detectedAt' | 'size' | 'sha256' | 'olderCopies'>): ConflictCopy[] {
  const newest: ConflictCopy = {
    path: doc.conflictPath, detectedAt: doc.detectedAt,
    ...(doc.size !== undefined ? { size: doc.size } : {}), ...(doc.sha256 !== undefined ? { sha256: doc.sha256 } : {}),
  };
  return [newest, ...(doc.olderCopies ?? [])];
}

/** How many times a write on one key is tried when a racing writer took the key first (a concurrent first insert, a guarded write that missed). */
const KEY_WRITE_ATTEMPTS = 3;

/**
 * Make `conflictPath` the newest copy of the record under `id`, and the copy it replaces the first of `olderCopies`, in ONE atomic write: the
 * replaced copy is read from the stored record inside the write, so racing writers on one key each push the copy the other set, and none
 * is lost. Returns the record as it was before (null for the first copy). A concurrent first insert of the key raises a duplicate key on
 * the loser, which writes again over the record the winner made.
 */
async function setNewestCopy(spaceId: string, id: string, fields: Record<string, unknown>, conflictPath: string): Promise<ConflictDoc | null> {
  const replaced = { path: '$conflictPath', detectedAt: '$detectedAt', size: '$size', sha256: '$sha256' };
  const older = { $filter: { input: { $concatArrays: [[replaced], { $ifNull: ['$olderCopies', []] }] }, cond: { $ne: ['$$this.path', lit(conflictPath)] } } };
  const pipeline: Record<string, unknown>[] = [{ $set: {
    olderCopies: { $cond: [{ $ifNull: ['$conflictPath', false] }, { $slice: [older, MAX_OLDER_COPIES] }, { $ifNull: ['$olderCopies', []] }] },
    ...fields,
  } }];
  for (let attempt = 1; ; attempt++) {
    try {
      return await col<ConflictDoc>(spaceCollection(spaceId, 'conflicts'))
        .findOneAndUpdate(asFilter<ConflictDoc>({ _id: id }), pipeline, { upsert: true, returnDocument: 'before' });
    } catch (err) {
      if (isDuplicateKey(err) && attempt < KEY_WRITE_ATTEMPTS) continue;
      throw err;
    }
  }
}

/**
 * What becomes of copies that left a record past {@link MAX_OLDER_COPIES}. Best-effort: it never fails the door that recorded the copy.
 *
 * ## What it prevents
 *
 * A copy that leaves the record leaves the page, so its bytes would stay on disk named by nothing. Deleting them all would delete a peer's
 * version nobody looked at. So only a copy whose bytes a kept copy also holds (the same sha256) is deleted: nothing is lost with it. A copy
 * with bytes of its own stays on disk, logged once as `FILE_CONFLICT_EVICTED`, and a path the record still names is never touched.
 */
async function evictCopies(spaceId: string, originalPath: string, peerLabel: string, evicted: readonly ConflictCopy[], kept: readonly ConflictCopy[]): Promise<void> {
  const keptPaths = new Set(kept.map(c => c.path));
  const keptHashes = new Set(kept.flatMap(c => (c.sha256 !== undefined ? [c.sha256] : [])));
  for (const copy of evicted) {
    if (keptPaths.has(copy.path)) continue;
    const duplicate = copy.sha256 !== undefined && keptHashes.has(copy.sha256);
    const said = `'${peerText(copy.path)}' of '${peerText(originalPath)}' from peer '${peerText(peerLabel)}' in space '${peerText(spaceId)}'`;
    if (!duplicate) {
      log.warn(`FILE_CONFLICT_EVICTED: ${said} left the conflict record past its ${MAX_OLDER_COPIES} older copies; its bytes are kept on disk, as no kept copy holds them.`);
      continue;
    }
    try {
      await deleteStoredIfPresent(await resolveSafePathChecked(spaceId, copy.path), { skipDirectory: true });
      log.warn(`FILE_CONFLICT_EVICTED: ${said} left the conflict record past its ${MAX_OLDER_COPIES} older copies; deleted, as a kept copy holds the same bytes.`);
    } catch (err) {
      log.warn(`FILE_CONFLICT_EVICTED: ${said} left the conflict record and could not be deleted (kept on disk): ${peerText(err)}`);
    }
  }
}

/**
 * Record a conflict copy: ours kept at `originalPath`, the peer's bytes saved at `conflictPath`, for the operator to settle in Settings ->
 * Conflicts. A peer's copies of one file are ONE record (`fileConflictIdFor`): this copy becomes its newest, and the one it replaces moves
 * to the front of `olderCopies` with its own size and hash. The network is recorded only as `conflictNetworkFor` admits it. Logged once as
 * `FILE_CONFLICT`, the same line whichever door met it.
 */
export async function recordFileConflict(
  spaceId: string, originalPath: string, conflictPath: string, peer: { instanceId: string; label: string }, facts: ConflictCopyFacts = {},
): Promise<void> {
  const detectedAt = new Date().toISOString();
  // A configuration that cannot be read names no network; it never fails the door that stored the bytes.
  const networkId = ((): string | undefined => { try { return conflictNetworkFor(spaceId, peer.instanceId, facts.networkId); } catch { return undefined; } })();
  const before = await setNewestCopy(spaceId, fileConflictIdFor(spaceId, originalPath, peer.instanceId), {
    spaceId: lit(spaceId), originalPath: lit(originalPath), conflictPath: lit(conflictPath), detectedAt: lit(detectedAt),
    peerInstanceId: lit(peer.instanceId), peerInstanceLabel: lit(peer.label),
    size: known(facts.size), sha256: known(facts.sha256), networkId: known(networkId),
  }, conflictPath);
  if (before?.conflictPath) {
    const chain = copiesOf(before).filter(c => c.path !== conflictPath);
    const newest: ConflictCopy = { path: conflictPath, detectedAt, ...(facts.sha256 !== undefined ? { sha256: facts.sha256 } : {}) };
    await evictCopies(spaceId, originalPath, peer.label, chain.slice(MAX_OLDER_COPIES), [newest, ...chain.slice(0, MAX_OLDER_COPIES)]);
  }
  log.warn(
    `FILE_CONFLICT: '${peerText(originalPath)}' from peer '${peerText(peer.label)}' differs from local copy. `
    + `Conflict copy saved as '${peerText(conflictPath)}'. Resolve in Settings → Conflicts.`,
  );
  // Q-147: one event per conflict, whichever door met it. About the space, as every network that carries it with this peer does (a
  // record names the one network the copy came through; the event names every one the space is shared over). Queued, and a throw
  // building it never reaches the door.
  const networks = ((): { id: string; label: string }[] => { try { return carryingNetworks(spaceId, peer.instanceId); } catch { return []; } })();
  emitNetworkWebhookEvent({
    event: 'sync.file_conflict.created',
    spaceId,
    // Handed to the queue as well as named in the entry, so the match can read which networks the conflict is about (Q-148).
    networks,
    entry: () => ({
      path: originalPath, conflictPath, peer: { instanceId: eventText(peer.instanceId), label: eventText(peer.label) },
      networks: networks.map(n => ({ id: n.id, label: eventText(n.label) })), detectedAt,
    }),
  });
}

/** Records the fold reads at once while it looks for the keys to fold, and the most records of one key it merges in one pass. */
const FOLD_PAGE = 500;

/**
 * Fold one key's records into the record under its derived id: every copy each names, newest first by `detectedAt`, one path once. A record
 * already under the id is written only where it still is what was read; a racing writer makes the fold read again. The folded records are
 * deleted after the write, so a crash between the two leaves them for the next run, which folds them again (a path is named once).
 */
async function foldKey(spaceId: string, originalPath: string, peerInstanceId: string): Promise<void> {
  const coll = col<ConflictDoc>(spaceCollection(spaceId, 'conflicts'));
  const id = fileConflictIdFor(spaceId, originalPath, peerInstanceId);
  for (let attempt = 1; attempt <= KEY_WRITE_ATTEMPTS; attempt++) {
    const all = await coll.find(asFilter<ConflictDoc>({ kind: { $ne: 'metadata' }, originalPath, peerInstanceId })).limit(FOLD_PAGE).toArray() as ConflictDoc[];
    const current = all.find(r => r._id === id);
    const legacy = all.filter(r => r._id !== id);
    if (legacy.length === 0) return;
    const seen = new Set<string>();
    // Stable: the record under the id first, so of two copies at one instant its order stands.
    const copies = [...(current ? [current] : []), ...legacy].flatMap(copiesOf)
      .filter(c => (seen.has(c.path) ? false : (seen.add(c.path), true)))
      .sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
    const newest = copies[0]!;
    const from = [...(current ? [current] : []), ...legacy].reduce((a, b) => (b.detectedAt > a.detectedAt ? b : a));
    const deleteOnly = [...new Set(all.flatMap(r => r.deleteOnlyPaths ?? []))].filter(p => seen.has(p));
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
    if (legacy.length < FOLD_PAGE) return;
  }
}

/** The keys of a space's copy records that are not under their derived id: read in pages by id, so the read is bounded however many there are. */
async function keysToFold(spaceId: string): Promise<Array<{ originalPath: string; peerInstanceId: string }>> {
  const coll = col<ConflictDoc>(spaceCollection(spaceId, 'conflicts'));
  const keys = new Map<string, { originalPath: string; peerInstanceId: string }>();
  for (let after: string | undefined; ;) {
    const page = await coll.find(asFilter<ConflictDoc>({ kind: { $ne: 'metadata' }, ...(after !== undefined ? { _id: { $gt: after } } : {}) }),
      { projection: { _id: 1, originalPath: 1, peerInstanceId: 1 } }).sort({ _id: 1 }).limit(FOLD_PAGE).toArray();
    for (const r of page) {
      if (r._id === fileConflictIdFor(spaceId, r.originalPath, r.peerInstanceId)) continue;
      keys.set(JSON.stringify([r.originalPath, r.peerInstanceId]), { originalPath: r.originalPath, peerInstanceId: r.peerInstanceId });
    }
    if (page.length < FOLD_PAGE) return [...keys.values()];
    after = page[page.length - 1]!._id;
  }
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
