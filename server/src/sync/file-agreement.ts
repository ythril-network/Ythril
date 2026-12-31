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
 * A peer's copies of one file are one conflict record (`recordFileConflict`); the boot fold that merges the records an older build wrote,
 * one per copy, into it is `sync/conflict-fold.ts`.
 *
 * The agreed hash is LOCAL state, never replicated (the ingest schema does not declare `syncBase`, and the space hash leaves it out).
 */
import type { ConflictDoc, FileMetaDoc } from '../config/types.js';
import type { ConflictCopy } from '../config/types-conflicts.js';
import { col, asFilter, asUpdate } from '../db/mongo.js';
import { isDuplicateKey } from '../db/write-errors.js';
import { resolveSafePathChecked } from '../files/sandbox.js';
import { deleteStoredIfPresent } from '../files/stored-bytes.js';
import { fileConflictIdFor, carryingNetworks, conflictNetworkFor } from './metadata-conflict.js';
import { spaceCollection } from '../db/space-collection.js';
import { readStoredById } from '../db/read-by-id.js';
import { log, peerText } from '../util/log.js';
import { isTimeBoundEnded, withinFsBound } from '../util/time-bound.js';
import { toDocId } from '../util/paths.js';
import { assertSpaceTakesWrites, isActRefusal } from '../spaces/space-write-gate.js';
import { decideFilePull, type FilePullAction } from './file-conflict.js';
import { LIVE_FILE_ROW } from '../files/live-file-row.js';
import { forgetSent, sentAnythingTo, sentTo } from './sent-unconfirmed.js';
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

/**
 * Record that this instance and `peerId` now both hold `sha256` for the file at `filePath`, and forget what was sent there before. A space an act holds is
 * left alone, and so are the notes when the write fails: the next cycle asks them again.
 */
export async function recordSyncBase(spaceId: string, filePath: string, peerId: string, sha256: string): Promise<void> {
  try { assertSpaceTakesWrites(spaceId, 'files'); } catch (err) { if (isActRefusal(err)) return; throw err; }
  await col<SyncedFileMeta>(spaceCollection(spaceId, 'files'))
    .updateOne(asFilter<SyncedFileMeta>({ _id: filePath }), asUpdate<SyncedFileMeta>({ $set: { [syncBasePath(peerId)]: sha256 } }))
    .then(() => forgetSent(peerId, spaceId, filePath), err => log.warn(`recordSyncBase ${peerText(filePath)}: ${peerText(err)}`));
}

/**
 * The hash that this instance and `peerId` last both held of each file, as one cycle reads it, for the pull and for the push: the recorded one, or a version
 * the member lists that was sent to it and never confirmed (`sync/sent-unconfirmed.ts`), which is recorded here.
 */
export async function agreedVersions(
  spaceId: string, peerId: string, manifest: readonly { path: string; sha256: string }[], recorded: (path: string) => string | undefined,
): Promise<(path: string) => string | undefined> {
  const confirmed = new Map<string, string>();
  if (sentAnythingTo(peerId, spaceId)) for (const { path, sha256 } of manifest) {
    if (typeof path !== 'string') continue;   // the pull reports such an entry
    const key = toDocId(path);
    const sent = sentTo(peerId, spaceId, key);
    if (sent.length === 0) continue;
    if (sent.includes(sha256)) {
      confirmed.set(key, sha256);
      await recordSyncBase(spaceId, key, peerId, sha256);
    } else if (sha256 !== recorded(key)) {
      forgetSent(peerId, spaceId, key);   // it holds a version of its own now
    }
  }
  return path => confirmed.get(path) ?? recorded(path);
}

/**
 * What a peer's copy of the file at `key` (resolved key, never the peer's spelling) with `incomingSha256` becomes here, read from the
 * live row: `write` (no live file), `skip` (the same bytes, or the agreed version while ours moved on), `replace` (ours is still the
 * agreed version) or `conflict-copy`. A row deleted here, or one with no hash recorded, is no live copy to keep. `ours` is the version the live row
 * names.
 */
export async function decidePeerCopy(
  spaceId: string, key: string, incomingSha256: string, peerId: string,
): Promise<{ action: FilePullAction; sameBytes: boolean; ours?: { sha256: string; sizeBytes: number } }> {
  const row = await col<SyncedFileMeta>(spaceCollection(spaceId, 'files')).findOne(
    asFilter<SyncedFileMeta>({ ...LIVE_FILE_ROW, _id: toDocId(key) }),
    { projection: { sha256: 1, sizeBytes: 1, [syncBasePath(peerId)]: 1 } },
  );
  const live = row && typeof row.sha256 === 'string' ? { path: key, sha256: row.sha256 } : undefined;
  const base = row?.syncBase?.[peerId];
  const action = decideFilePull(live, { path: key, sha256: incomingSha256 }, typeof base === 'string' ? base : undefined);
  return { action, sameBytes: live?.sha256 === incomingSha256, ...(row && live ? { ours: { sha256: live.sha256, sizeBytes: row.sizeBytes } } : {}) };
}

/** Does an open conflict of the file at `key`, with any peer, hold a copy of the version `sha256`? A copy that was recorded without its hash may. */
export async function openCopyMayHold(spaceId: string, key: string, sha256: string): Promise<boolean> {
  const mayBe = { $in: [sha256, null] };
  return await col<ConflictDoc>(spaceCollection(spaceId, 'conflicts')).findOne(asFilter<ConflictDoc>({
    originalPath: key, conflictPath: { $type: 'string' }, $or: [{ sha256: mayBe }, { olderCopies: { $elemMatch: { sha256: mayBe } } }],
  }), { projection: { _id: 1 } }) !== null;
}

/**
 * The most copies a record keeps besides its newest: past it the oldest leave the record (`evictCopies`). A peer that keeps sending new
 * bytes for one file would otherwise grow one record without end, and the page shows every copy a record names.
 */
export const MAX_OLDER_COPIES = 50;

/**
 * The longest the file-system look of one eviction (resolving the copy's path and deleting its bytes) is waited for. The boot fold evicts
 * inside a single-flight boot step: on a mount that stopped answering the look never returns and would stall every step after it. A look the
 * bound ends leaves the copy on disk and is said as a copy that could not be deleted; it never fails the door or the fold that evicted.
 */
const EVICT_LOOK_BOUND_MS = 10_000;

/** What a door knows of the copy it stored, beside its path: the network it came through (the sender's word), and its plaintext size and sha256. */
export interface ConflictCopyFacts { networkId?: string; size?: number; sha256?: string }

/** A value placed in an update pipeline as itself: a path or label that begins with `$` is a field reference to the pipeline. */
const lit = (value: unknown): { $literal: unknown } => ({ $literal: value });
/** A field set when `value` is known and removed when it is not, so a record never carries a `null` a reader must tell from absent. */
const setOrRemove = (value: unknown): unknown => (value === undefined ? '$$REMOVE' : lit(value));

/** A record's copies, newest first: its newest (the top-level fields) and the ones it replaced. */
export function copiesOf(doc: Pick<ConflictDoc, 'conflictPath' | 'detectedAt' | 'size' | 'sha256' | 'olderCopies'>): ConflictCopy[] {
  const newest: ConflictCopy = {
    path: doc.conflictPath, detectedAt: doc.detectedAt,
    ...(doc.size !== undefined ? { size: doc.size } : {}), ...(doc.sha256 !== undefined ? { sha256: doc.sha256 } : {}),
  };
  return [newest, ...(doc.olderCopies ?? [])];
}

/** The copy that holds a peer's version already, and whether the page shows that version as the peer's own now. */
export interface HeldCopy { path: string; shown: boolean }

/**
 * Which of a peer's `versions` (the key of a file, and the hash the peer lists or sends for it) lie here already as a copy in the open conflict with
 * that peer. The answer is a look-up: the copy that holds the version, or nothing. Both byte doors ask it before they store a
 * conflict copy, so a version is kept beside ours once, and hand what they find to {@link showHeldCopy}.
 *
 * `shown`: the copy is the record's newest, which the page shows and a resolution takes as the incoming version. A version held only among the older
 * ones is one the peer went back to, and is not shown; but where the newest is a version the peer offers beside it (two spellings of one name), both
 * are the peer's own now and neither takes the other's place, or they would change places on every cycle.
 *
 * The BYTES decide: `hashAt` answers the hash of what lies at a path now, or nothing. A copy that somebody deleted, renamed or changed by hand
 * holds nothing back, and neither does one nobody can look at: each doubt costs one more copy, none hides a version. A copy whose record names
 * another version is not asked about: it stands for that version on the page, whatever lies in it.
 */
export async function heldConflictCopies(
  spaceId: string, peerId: string, versions: readonly { key: string; sha256: string }[],
  hashAt: (path: string) => string | undefined | Promise<string | undefined>,
): Promise<(key: string, sha256: string) => HeldCopy | undefined> {
  const idOf = (key: string): string => fileConflictIdFor(spaceId, key, peerId);
  const docs = await readStoredById<ConflictDoc>(spaceCollection(spaceId, 'conflicts'), versions.map(v => idOf(v.key)),
    { conflictPath: 1, detectedAt: 1, sha256: 1, olderCopies: 1, deleteOnlyPaths: 1 });
  // By key AND hash: a peer that keeps two spellings of one name offers two versions of one key, and a copy of one says nothing of the other.
  const versionOf = (key: string, sha256: string): string => JSON.stringify([key, sha256]);
  const offered = new Set(versions.map(v => versionOf(v.key, v.sha256)));
  const held = new Map<string, HeldCopy>();
  for (const { key, sha256 } of versions) {
    const doc = docs.get(idOf(key));
    if (doc?.conflictPath == null) continue;   // the page lists no record without a newest copy, so it shows nobody this version
    for (const copy of copiesOf(doc)) {
      if (doc.deleteOnlyPaths?.includes(copy.path)) continue;   // a resolution is to delete it, whatever is chosen next
      if (copy.sha256 !== undefined && copy.sha256 !== sha256) continue;
      if (await hashAt(copy.path) !== sha256) continue;
      const shown = copy.path === doc.conflictPath || (doc.sha256 !== undefined && offered.has(versionOf(key, doc.sha256)));
      held.set(versionOf(key, sha256), { path: copy.path, shown });
      break;
    }
  }
  return (key, sha256) => held.get(versionOf(key, sha256));
}

/** How many times a write on one key is tried when a racing writer took the key first (a concurrent first insert, a guarded write that missed). */
export const KEY_WRITE_ATTEMPTS = 3;

/**
 * A stored record's newest copy as one copy of `olderCopies` (the top-level fields it keeps its newest in), as an update pipeline reads it:
 * the ONE spelling both the write that pushes the newest down ({@link asNewestCopy}) and the close that lists a row's copies (`closeHandledCopies`) use.
 */
export const NEWEST_COPY = { path: '$conflictPath', detectedAt: '$detectedAt', size: '$size', sha256: '$sha256' } as const;

/**
 * The write that makes the copy at `conflictPath` a record's newest and the copy it replaces the first of `olderCopies`: the replaced copy is read
 * from the stored record inside the write, so racing writers on one key each push the copy the other set, and none is lost. The network is
 * recorded only as `conflictNetworkFor` admits it. `more` is what a record made by this write says beside its copy.
 */
function asNewestCopy(
  spaceId: string, peerId: string, conflictPath: string, detectedAt: string, facts: ConflictCopyFacts, more: Record<string, unknown> = {},
): Record<string, unknown>[] {
  const older = { $filter: { input: { $concatArrays: [[NEWEST_COPY], { $ifNull: ['$olderCopies', []] }] }, cond: { $ne: ['$$this.path', lit(conflictPath)] } } };
  return [{ $set: {
    olderCopies: { $cond: [{ $ifNull: ['$conflictPath', false] }, { $slice: [older, MAX_OLDER_COPIES] }, { $ifNull: ['$olderCopies', []] }] },
    conflictPath: lit(conflictPath), detectedAt: lit(detectedAt), size: setOrRemove(facts.size), sha256: setOrRemove(facts.sha256),
    networkId: setOrRemove(conflictNetworkFor(spaceId, peerId, facts.networkId)),
    ...more,
  } }];
}

/**
 * Write `pipeline` ({@link asNewestCopy}) on the record under `id`, which it makes when there is none, in ONE atomic write. Returns the record as it
 * was before (null for the first copy). A concurrent first insert of the key raises a duplicate key on the loser, which writes again over the
 * record the winner made.
 */
async function setNewestCopy(spaceId: string, id: string, pipeline: Record<string, unknown>[]): Promise<ConflictDoc | null> {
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
export async function evictCopies(spaceId: string, originalPath: string, peerLabel: string, evicted: readonly ConflictCopy[], kept: readonly ConflictCopy[]): Promise<void> {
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
      await withinFsBound(
        async () => deleteStoredIfPresent(await resolveSafePathChecked(spaceId, copy.path), { skipDirectory: true }),
        EVICT_LOOK_BOUND_MS, `the eviction of a conflict copy in space ${spaceId}`,
      );
      log.warn(`FILE_CONFLICT_EVICTED: ${said} left the conflict record past its ${MAX_OLDER_COPIES} older copies; deleted, as a kept copy holds the same bytes.`);
    } catch (err) {
      log.warn(`FILE_CONFLICT_EVICTED: ${said} left the conflict record and could not be deleted (kept on disk): ${peerText(err)}`);
      // A file system that stopped answering would hold the caller for the bound once per copy: the rest stay on disk this time.
      if (isTimeBoundEnded(err)) return;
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
  const before = await setNewestCopy(spaceId, fileConflictIdFor(spaceId, originalPath, peer.instanceId),
    asNewestCopy(spaceId, peer.instanceId, conflictPath, detectedAt, facts, {
      spaceId: lit(spaceId), originalPath: lit(originalPath), peerInstanceId: lit(peer.instanceId), peerInstanceLabel: lit(peer.label),
    }));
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
  const networks = carryingNetworks(spaceId, peer.instanceId);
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

/**
 * Show a version that lies here already ({@link heldConflictCopies}) as the peer's own now: its copy becomes the record's newest, with no bytes
 * written. Nothing is done for one that is shown.
 *
 * ## What it prevents
 *
 * The page shows the newest copy as the incoming version, and a resolution takes that one. A peer that went back to a version kept here among the older
 * copies would have the version it left placed as its own.
 *
 * Written only while the record still names the copy and no resolution is to delete it: a conflict resolved since the look stays closed. It is no new
 * conflict and no new copy, so no event is sent.
 *
 * `askedAt`: when the peer was asked for the list that names the version. A copy that became the newest after that shows what the peer held later, by an
 * upload of its own, and stays. An upload brings the version it names, so that door gives no such time.
 */
export async function showHeldCopy(
  spaceId: string, originalPath: string, held: HeldCopy, peer: { instanceId: string; label: string }, facts: ConflictCopyFacts, askedAt?: string,
): Promise<void> {
  if (held.shown) return;
  const written = await col<ConflictDoc>(spaceCollection(spaceId, 'conflicts')).updateOne(
    asFilter<ConflictDoc>({ _id: fileConflictIdFor(spaceId, originalPath, peer.instanceId), 'olderCopies.path': held.path, deleteOnlyPaths: { $ne: held.path },
      ...(askedAt !== undefined ? { detectedAt: { $lt: askedAt } } : {}) }),
    asNewestCopy(spaceId, peer.instanceId, held.path, new Date().toISOString(), facts),
  );
  if (written.modifiedCount === 0) return;
  log.info(`FILE_CONFLICT: '${peerText(originalPath)}' at peer '${peerText(peer.label)}' is again the version kept as '${peerText(held.path)}', which is shown as the incoming one.`);
}
