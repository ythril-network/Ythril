/**
 * Which deletions does this instance hold for a path, and do they refuse what arrives there? — the reading half of the answer.
 *
 * What the rows mean for an arrival is decided in `files/tombstone-shadow.ts`, which reads nothing. Here the tombstones of the paths, the live
 * rows beside them and, for a deletion that waits to be published, the disk are read and handed to those rules. The rows come through
 * `files/tombstone-store.ts`. Nothing here writes: how a tombstone is written, published, pruned and superseded is `files/tombstones.ts`, which
 * hands these names on, so every caller has one door to file tombstones.
 *
 * ## What it prevents
 *
 * A door that asks a narrower question than the others. File metadata and bytes arrive by several doors, and one that reads the published
 * tombstones alone lets a deleted file back in while its deletion waits to be published. Every arrival asks {@link decideArrivals} or
 * {@link bytesShadowed}; what may count only published rows asks {@link heldFileTombstones} and says why.
 */
import { authorRef } from '../config/author.js';
import { spaceCollection } from '../db/space-collection.js';
import { readStoredById } from '../db/read-by-id.js';
import { bytesHeldAt } from './held-spelling.js';
import { parentOfSidecar } from './moved-paths.js';
import { FILE_TOMBSTONE_QUERIES, PUBLISHED, readTombstonesById, tombstonesAtPaths, type StoredFileTombstone } from './tombstone-store.js';
import {
  heldByPath, erasedContent, erasedBy, shadowDecision, cannotTellIfDeleted, metaDecidedByRow, pathsDecidingArrivals, parentShadows, recreatedSince, STORED_ROW_PROJECTION,
  deletionSpeaksAgainstRecordHere, deletedHereWithoutContent, deletesEntryWithoutContent,
  type HeldFileTombstone, type FileArrival, type ArrivalVerdicts, type StoredFileRow,
} from './tombstone-shadow.js';

/** What a comparison reads of a tombstone: published or pending, the same fields (`HeldFileTombstone`, grouped by `heldByPath`). */
const HELD_PROJECTION = { _id: 1, path: 1, deletedAt: 1, rowSeq: 1, contentHash: 1, alsoErases: 1, issuer: 1, storedVia: 1, issuedHere: 1 } as const;

/**
 * THE one reader of the PUBLISHED tombstones held for a set of paths — one `$in` per chunk, by the `path` index — with what
 * a comparison needs of each (its id, the version it erased, the hash of the content it erased).
 *
 * **Published ones only, on purpose, and the stray drain reads only this** (`settleUnstored`): its answer decides whether a
 * record is DISCARDED, and a pending tombstone names an act that may not happen, which the drain deliberately waits on
 * (bundle-30 I15). What an ARRIVING file is compared with is wider — it adds the pending tombstones whose act has already
 * removed the path's bytes ({@link decideArrivals}, Q-348) — so the arrival sites ask THAT, never this directly.
 */
export async function heldFileTombstones(spaceId: string, paths: readonly string[]): Promise<Map<string, HeldFileTombstone[]>> {
  return heldByPath(await tombstonesAtPaths<StoredFileTombstone>(spaceId, paths, chunk => ({ path: { $in: chunk }, ...PUBLISHED }), HELD_PROJECTION));
}

/** The tombstones an arrival is compared with, and the pending ones that could not be judged ({@link readHeldFor}). */
interface HeldForArrivals {
  /** Published tombstones, and pending ones whose act has removed the path's bytes: a deletion that happened. */
  held: Map<string, HeldFileTombstone[]>;
  /** Pending tombstones whose path could not be looked at: neither an act that happened nor one that did not. */
  unlooked: Map<string, HeldFileTombstone[]>;
  /** The first failure to look, for the answer's `cause`. */
  cause?: unknown;
}

/**
 * The PENDING tombstones of some paths whose act has already removed the path's bytes here — a deletion that HAPPENED and is
 * only waiting to be published (Q-348) — and those whose path cannot be looked at. A pending row whose path still has bytes is in
 * neither: its act has not happened, or failed, and it shadows nothing. A row that names no version and no content shadows
 * nothing whatever the disk says, so it is not looked at.
 *
 * Read by path through {@link FILE_TOMBSTONE_QUERIES}' by-path question, then one look at the disk per path that has such a row
 * (`bytesHeldAt`, under any spelling the bytes are held under: only a missing path is an answer). Never `heldFileTombstones`: that one is the published ones, which the stray
 * drain reads and which must not widen.
 */
async function actedPendingTombstones(
  spaceId: string, pendingRows: ReadonlyArray<HeldFileTombstone & { path: string }>,
): Promise<{ gone: Map<string, HeldFileTombstone[]>; unlooked: Map<string, HeldFileTombstone[]>; cause?: unknown }> {
  const speaking = heldByPath(pendingRows.filter(t => typeof t.rowSeq === 'number' || erasedContent(t)));
  const gone = new Map<string, HeldFileTombstone[]>();
  const unlooked = new Map<string, HeldFileTombstone[]>();
  let cause: unknown;
  for (const [p, here] of speaking) {
    try {
      if (!await bytesHeldAt(spaceId, p)) gone.set(p, here);
    } catch (err) {
      unlooked.set(p, here);
      cause ??= err;
    }
  }
  return { gone, unlooked, ...(cause !== undefined ? { cause } : {}) };
}

/** The tombstones an arrival at each of `paths` is compared with: the published ones, and the pending ones whose act has happened. */
async function readHeldFor(spaceId: string, paths: readonly string[]): Promise<HeldForArrivals> {
  // ONE read per chunk of paths for both kinds, split in memory: the published rows (`heldFileTombstones`' question) and the pending ones.
  const rows = await tombstonesAtPaths<StoredFileTombstone>(spaceId, paths,
    chunk => ({ path: { $in: chunk }, $or: [PUBLISHED, FILE_TOMBSTONE_QUERIES.pendingByPath({ paths: chunk }).filter] }), { ...HELD_PROJECTION, pending: 1 });
  const held = heldByPath(rows.filter(t => t.pending !== true));
  const { gone, unlooked, cause } = await actedPendingTombstones(spaceId, rows.filter(t => t.pending === true));
  for (const [p, rows] of gone) {
    const already = held.get(p);
    if (already) already.push(...rows); else held.set(p, [...rows]);
  }
  return { held, unlooked, ...(cause !== undefined ? { cause } : {}) };
}

/**
 * The paths of `rows` THIS instance deleted at or after the version each row carries: a tombstone held for the path (published, or pending
 * with its act already done, as an arrival reads them) that was issued here (`issuedHere`) for a row version at or above the row's. A
 * restore leaves such a row out, because the deletion happened after its backup (bundle-40 R5a, D-69). Only the bit and two versions are
 * compared; a tombstone with no recorded version covers nothing, and a pending one whose path could not be looked at is not counted.
 */
export async function deletedHereSince(spaceId: string, rows: ReadonlyArray<{ path: string; seq: number }>): Promise<Set<string>> {
  const out = new Set<string>();
  if (rows.length === 0) return out;
  const { held } = await readHeldFor(spaceId, rows.map(r => r.path));
  for (const r of rows) {
    if ((held.get(r.path) ?? []).some(t => t.issuedHere === true && typeof t.rowSeq === 'number' && t.rowSeq >= r.seq)) out.add(r.path);
  }
  return out;
}

/**
 * Which of `paths` hold ANY file tombstone, pending or published: a delete in flight owns the path, whether or not its act has happened. What the
 * absent-bytes sweep holds a record for (Q-337): a record a delete is about to retire, or one a peer's delete still governs, is not its to remove.
 */
export async function pathsWithAnyFileTombstone(spaceId: string, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const rows = await tombstonesAtPaths<StoredFileTombstone>(spaceId, paths, chunk => ({ path: { $in: chunk } }), HELD_PROJECTION);
  return new Set(rows.map(t => t.path));
}

/** Which of `ids` are published tombstones already held here: an id held is never applied a second time. */
export async function heldFileTombstoneIds(spaceId: string, ids: readonly string[]): Promise<Set<string>> {
  const rows = await readTombstonesById<object>(spaceId, ids, { _id: 1 }, PUBLISHED);
  return new Set(rows.keys());
}

/**
 * Which of `arrivals` a held tombstone shadows, and which it could not be decided for — THE predicate every arrival site asks
 * (the metadata writer, the manifest pull, the byte doors): one chunked read of the published tombstones by path for all of
 * them, one of the pending ones, then {@link shadowDecision} per arrival.
 *
 * **A pending tombstone counts when its act has already removed the path's bytes here** (Q-348): the delete happened and is only
 * waiting to be published, and in that window every peer that still holds the file would otherwise bring it back. It shadows
 * exactly as a published one does — by version for metadata, by content hash for bytes. One whose path still has bytes
 * shadows nothing. When the path cannot be looked at (anything but "it does not exist"), an arrival that tombstone would shadow is
 * `undecided`: a metadata arrival is then decided by the stored row ({@link metaDecidedByRow}); for bytes the door fails closed (`bytesShadowed`, a retryable 503 for the one path) and the manifest pull leaves it for the next cycle.
 *
 * **A sidecar is judged by its PARENT's tombstone too** (Q-349): the tombstones read for an arrival at `_converted/<p>.md` or under
 * `_extracted/<p>/` include the ones held for `<p>`, and {@link shadowedByParent} decides whether they shadow it — the same two
 * pending states (acted, not looked at) apply to the parent's.
 *
 * For BYTES it also reads the LIVE row at the path and asks whether the path was re-created since the tombstone
 * (`recreatedSince`, the question the sidecar rule asks too — Q-407): a live row with other bytes, or a newer version by the
 * tombstone's issuer, so identical bytes re-created by their issuer as a newer version arrive with their metadata first, and pass.
 * Another author's higher seq is not a re-creation. The same row says whether the content follows its record (Q-1234): it stands here, no deletion refused
 * it, and the member that brings the bytes delivered it or wrote it (`deletionSpeaksAgainstRecordHere`), so every caller names that member. That read
 * happens only for an arrival some held tombstone could shadow, so a path nobody deleted costs no more than the tombstone reads.
 */
export async function decideArrivals(spaceId: string, arrivals: readonly FileArrival[]): Promise<ArrivalVerdicts> {
  if (arrivals.length === 0) return { shadowed: new Set(), erased: new Set(), undecided: new Set() };
  return judgeArrivals(spaceId, await readHeldFor(spaceId, pathsDecidingArrivals(arrivals.map(a => a.path))), arrivals);
}

/** {@link decideArrivals} over tombstones already read. */
async function judgeArrivals(spaceId: string, read: HeldForArrivals, arrivals: readonly FileArrival[]): Promise<ArrivalVerdicts> {
  const { shadowed, erased } = await shadowedAgainst(spaceId, read.held, arrivals);
  const waiting = arrivals.filter(a => !shadowed.has(a.id) && pathsDecidingArrivals([a.path]).some(p => read.unlooked.has(p)));
  if (waiting.length === 0) return { shadowed, erased, undecided: new Set() };
  // The same predicate, with the rows that could not be looked at counted as happened: what they would shadow is undecided.
  const withUnlooked = new Map(read.held);
  for (const a of waiting) {
    for (const p of pathsDecidingArrivals([a.path])) withUnlooked.set(p, [...(read.held.get(p) ?? []), ...(read.unlooked.get(p) ?? [])]);
  }
  const { shadowed: undecided } = await shadowedAgainst(spaceId, withUnlooked, waiting);
  await decideMetadataByRow(spaceId, undecided, shadowed, arrivals);
  return { shadowed, erased, undecided, ...(undecided.size > 0 ? { cause: read.cause } : {}) };
}

/**
 * Decide the undecided METADATA arrivals from the stored row at their deciding path (the arrival's own, or a sidecar's parent's): the row
 * answers what the disk could not ({@link metaDecidedByRow}, which says why). A shadowed one joins `shadowed`, a not-shadowed one leaves
 * `undecided`, and what stays undecided is the one case that cannot occur. Bytes are left as they are. One read of the rows for all of them.
 */
async function decideMetadataByRow(
  spaceId: string, undecided: Set<string>, shadowed: Set<string>, arrivals: readonly FileArrival[],
): Promise<void> {
  const metas = arrivals.filter((a): a is FileArrival & { kind: 'meta'; seq: number } => a.kind === 'meta' && undecided.has(a.id));
  if (metas.length === 0) return;
  const decidingPath = (a: FileArrival): string => parentOfSidecar(a.path)?.parent ?? a.path;
  const rows = await readStoredById<StoredFileRow>(spaceCollection(spaceId, 'files'), metas.map(decidingPath), STORED_ROW_PROJECTION);
  for (const a of metas) {
    const verdict = metaDecidedByRow(a.seq, rows.get(decidingPath(a)));
    if (verdict === 'undecided') continue;
    undecided.delete(a.id);
    if (verdict === 'shadowed') shadowed.add(a.id);
  }
}

/**
 * Whether a PEER's bytes for `path` are shadowed — the byte door's question, which asks by path FIRST: the hash of the bytes
 * (`sha256Of`, called only when needed, and awaited) is computed only when some tombstone for the path — published, or pending and
 * not looked at — carries a content hash to compare it with, so a path nobody deleted — nearly every upload — costs the indexed
 * reads and no hashing of the body. A path that cannot be looked at throws a retryable `503` ({@link cannotTellIfDeleted}) for that path.
 * `from` is the member the door proves brings the bytes, `undefined` where none does.
 */
export async function bytesShadowed(
  spaceId: string, path: string, sha256Of: () => string | Promise<string>, from: string | undefined,
): Promise<boolean> {
  const asked = pathsDecidingArrivals([path]);
  const read = await readHeldFor(spaceId, asked);
  const here = asked.flatMap(p => [...(read.held.get(p) ?? []), ...(read.unlooked.get(p) ?? [])]);
  // A sidecar's parent's tombstone speaks for it whatever the sidecar's own bytes are: the hash is still taken, for the one verdict.
  const hashed = here.some(erasedContent);
  if (!hashed && !here.some(deletesEntryWithoutContent)) return false;
  const { shadowed, undecided, cause } = await judgeArrivals(spaceId, read,
    [{ id: path, path, kind: 'bytes', sha256: hashed ? await sha256Of() : undefined, deliveredBy: from }]);
  if (undecided.size > 0) throw cannotTellIfDeleted(cause);
  return shadowed.has(path);
}

/** {@link decideArrivals} over tombstones already read: the decision per arrival, and the live-row read bytes need. */
async function shadowedAgainst(
  spaceId: string, held: ReadonlyMap<string, HeldFileTombstone[]>, arrivals: readonly FileArrival[],
): Promise<Pick<ArrivalVerdicts, 'shadowed' | 'erased'>> {
  const shadowed = new Set<string>();
  const erased = new Set<string>();
  const self = authorRef().instanceId;
  const names = (t: HeldFileTombstone, sha256: string | undefined): boolean => sha256 !== undefined && erasedBy(t, sha256);
  const needRows = arrivals.filter(a => a.kind === 'bytes' && (held.get(a.path) ?? []).some(t => names(t, a.sha256) || deletesEntryWithoutContent(t)));
  const live = needRows.length === 0 ? new Map<string, StoredFileRow>()
    : await readStoredById<StoredFileRow>(spaceCollection(spaceId, 'files'), needRows.map(a => a.path), STORED_ROW_PROJECTION);
  for (const a of arrivals) {
    const here = held.get(a.path) ?? [];
    if (here.length === 0) continue;
    if (a.kind === 'meta') {
      if (shadowDecision(here, a)) shadowed.add(a.id);
      continue;
    }
    const row = live.get(a.path);
    // Passed, against every tombstone whose erased content these bytes are: the path was re-created since, by the one question the sidecar rule asks too
    // (Q-407), or its record stands here and who may bring its content does (Q-1234).
    const passed = here.filter(t => names(t, a.sha256))
      .every(t => recreatedSince(t, row) || !deletionSpeaksAgainstRecordHere(t, row, { from: a.deliveredBy, self }));
    if (a.sha256 !== undefined && shadowDecision(here, { kind: 'bytes', sha256: a.sha256, passed })) erased.add(a.id);
    if (erased.has(a.id) || here.some(t => deletedHereWithoutContent(t, row))) shadowed.add(a.id);
  }
  for (const id of await shadowedByParent(spaceId, held, arrivals.filter(a => !shadowed.has(a.id)), self)) shadowed.add(id);
  return { shadowed, erased };
}

/**
 * Which of `arrivals` are SIDECARS of a file a held tombstone erased — a sidecar follows its parent (bundle-71, Q-349).
 *
 * ## What it prevents
 *
 * A converted file's sidecars are derived rows where it was converted, and derived rows never replicate. A peer that never
 * converted holds them as ordinary files, and a peer that still holds them re-advertises them after the parent's deletion
 * reached it: the tombstone names the parent only, and the sidecar has no tombstone, no version and no author of its own here,
 * so nothing refused it and the deleted file's text came back without the file. Giving each sidecar its own tombstone was the
 * other answer, and the wrong one: it is declined at a peer (the sidecar's author is not the deleter), it carries no version or
 * hash to compare an arrival with, and it is re-applied every cycle at a leaf. The sidecar's deletion IS its parent's.
 *
 * ## The rule
 *
 * A sidecar of `p` (`parentOfSidecar`: `_converted/<p>.md`, anything under `_extracted/<p>/`) is shadowed — bytes and metadata
 * alike, the sidecar's own version and author notwithstanding — when the tombstones held for `p` shadow the PARENT. The
 * conditions are `parentShadows` and what it asks (`tombstone-shadow.ts`), the pure verdicts, and are stated only there;
 * this function reads the parent's tombstones and live row, and asks them for the instance `self`.
 *
 * Stated limit: a parent re-created AFTER its sidecar was refused does not bring the sidecar back until the sender restarts or
 * its hash changes (a receiver that never converts is fed by the pull).
 */
async function shadowedByParent(
  spaceId: string, held: ReadonlyMap<string, HeldFileTombstone[]>, arrivals: readonly FileArrival[], self: string,
): Promise<Set<string>> {
  const asked = arrivals.flatMap(a => {
    const parent = parentOfSidecar(a.path)?.parent;
    const here = parent === undefined ? [] : (held.get(parent) ?? []).filter(erasedContent);
    return parent !== undefined && here.length > 0 ? [{ id: a.id, parent, here }] : [];
  });
  const shadowed = new Set<string>();
  if (asked.length === 0) return shadowed;
  const rows = await readStoredById<StoredFileRow>(spaceCollection(spaceId, 'files'), [...new Set(asked.map(x => x.parent))],
    STORED_ROW_PROJECTION);
  for (const { id, parent, here } of asked) if (parentShadows(here, rows.get(parent), self)) shadowed.add(id);
  return shadowed;
}
