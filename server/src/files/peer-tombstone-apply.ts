/**
 * THE ONE APPLY of a file tombstone a peer delivered — by push (`POST /api/sync/file-tombstones`) or by pull
 * (`syncFiles`, `sync/file-sync.ts`). Bundle-51: Q-242, Q-96, Q-229's loop.
 *
 * ## Why one function, and what each door used to do
 *
 * Each door had its own loop over the page, and each deleted the file a peer's tombstone NAMED, asking nobody whether the peer
 * could be believed: any peer able to push to a space erased any file in it. They differed in everything else — the push
 * route unlinked the bytes and left the row, the pull removed bytes and row and left the chunks, the media job and the
 * cached hash — and in the guard on the path (two hand copies of a normalisation that STRIPPED `../` and so turned an
 * escape into a delete inside the space). A tombstone also carried no version, so a file re-created at a deleted path was
 * deleted again on every later cycle and downloaded again by the next manifest pull, for as long as the tombstone was held.
 * It lives here, apart from `files/tombstones.ts` — the lifecycle over the collection `files/tombstone-store.ts` opens — because this one
 * reaches into the arrival writer's shape rules (`sync/arrivals.ts`), which that module must not import (a runtime cycle).
 *
 * ## The rule, in order, per element
 *
 *  1. **Shape**: a `_id`, a bounded `path`, a comparable `deletedAt`, an `issuer` that is text and a `rowSeq` that is a
 *     seq. A malformed element is refused ALONE and counted; the page goes on. A `deletedAt` in the future is CLAMPED to now
 *     (an older receiver positions by it, and a far-future one would sit above every acknowledgement for ever), unless the
 *     deletion names no version: its time is then what tells a file created again from the deleted one (`createdAgainSince`).
 *  2. **The path** is resolved through the sandbox by the one resolver of a peer's path (`peerFileKey`, which every door that
 *     looks a peer's path up shares, Q-404): a path that leaves the space, or goes through a link that does, is refused and
 *     touches nothing — never normalised into the tree. The row it names is keyed by the RESOLVED path, never by the
 *     sender's text. **A path this instance keeps for itself** (`isInstanceLocalFile`: a sidecar under a derived tree, a
 *     conflict copy, a retired per-type schema file) is IGNORED — counted in `ignored` and on `ythril_sync_file_arrivals_total{door="tombstone",outcome="ignored_instance_local"}`, never applied, stored or relayed: each instance
 *     derives its own, so a peer's deletion of its copy says nothing about this one's.
 *  3. **An id already held is a no-op.** The pull reads every tombstone every cycle; one this instance holds has been
 *     applied, and applied again it deletes the file a peer has since re-created (which the next manifest pull downloads,
 *     which the next read deletes: a loop for as long as the tombstone is held).
 *  4. **Authorised**, by the one authority (`authorises`, `sync/deletion-authority.ts`) over the page's `Delivery`: the
 *     issuer is the delivering peer and wrote the file (or the file names no author), or the deliverer is this space's
 *     direct upstream and the row carries ITS delivery stamp. An issuer-less tombstone (an older peer's) is read as issued
 *     by its deliverer. A declined one is NOT stored; it is counted, named by reason in the answer's `declined`, and said
 *     once per (peer, space, reason) window. A file this instance holds no row for is stored and deletes nothing — a deletion
 *     may arrive before its file, and storing it lets this node relay it.
 *  5. **The version**: a row the tombstone's issuer re-created at a seq above the tombstone's `rowSeq` is a RE-CREATION of the path
 *     and is kept — the question every arrival door asks (`recreatedSince`, `files/tombstone-shadow.ts`; a tombstone that arrives
 *     carries no content hash, so only its version half speaks). A seq above `rowSeq` that ANOTHER author wrote says nothing about
 *     the erased content coming back (two instances' counters are not one clock), so that row goes (Q-409). A tombstone with no
 *     `rowSeq` (from before 6.0.0, or of a path whose record was missing or could not be read) takes the file at the path, unless its issuer created that file after the deletion (`createdAgainSince`).
 *  6. **Removed completely** (`removeOneStoredFileHere`, `removeFileHere` after the unlink): the bytes, then the job, the conversion artefacts and chunk rows, the cached
 *     hash, the usage figure and the row — the steps of the local delete, so a peer's deletion leaves what the owner's does.
 *     No webhook: a peer's deletion is not an act of a user here. **The bytes of an entry another record names stay**: the old spelling of a
 *     case-only rename, applied after the new one arrived on a case-insensitive host, names the same entry as a live record at the new id
 *     (`liveRecordAtAnotherSpellingOfEntry`), so the tombstone removes the record it names and nothing of the entry.
 *  7. **Kept only to be passed on**: a relayed tombstone is stored — with its ISSUER (so the next hop judges it as that
 *     issuer's; an issuer-less one is stored with its deliverer), positioned by the RECEIVE time, and carrying the hash of the
 *     row it erased here — only when this instance serves the space to someone else. A leaf applies and does not keep the
 *     file's name.
 *
 * ## Noted before the removals, published after them
 *
 * On an instance that passes the deletions on, the page goes: decide every element, NOTE what is kept (`noteRelayedFileTombstones`: pending, with
 * the hash of the row about to go), remove the files, publish. Each order prevents one loss:
 *
 *  - **Published before the removal**, a deletion whose removal then failed would be HELD, and a held id is never applied again: the file would
 *    stay for ever with its deletion on record. A note is not held (`heldFileTombstoneIds` reads the published ones), so the page, sent again, is applied.
 *  - **Written only after the removal**, a store that failed in between would leave nothing. The page is sent again and finds row and bytes gone,
 *    and the deletion would be stored without the hash only that row knew: any peer still holding the bytes would bring the file back. The note has
 *    the hash, and refuses those bytes from the moment the file is gone.
 *  - **The clock of the space's deletions is read before the first removal** (`readFileDeletionClock`), so the publish is not refused for want of it.
 *
 * A page that stops leaves its notes; sent again it finishes them, and else the TTL sweep settles each by the file's row. Both ask one question of the row that
 * stands (`notedDeletionEnded`): a file that someone uploaded after the removal is another file than the noted one. It stays, and the deletion is
 * published beside it, as it would have been at the first try. An instance that serves nobody notes nothing, publishes nothing and needs no clock;
 * so it cannot tell, and a page of it that stopped part way judges such a file as a page that comes for the first time does.
 *
 * ## One page after another
 *
 * The same deletion can be under way twice in one space: pushed by a member while a cycle pulls it, or sent again by a sender that gave up waiting. Side by
 * side both read the old file, the first removed it, someone uploaded another one, and the second removed that. So the pages of a space take turns
 * (`pageTurns`), and the second finds what the first left: the id on record, or its note. The sweep takes no turn: it acts on a note only as it read it.
 *
 * What it does not do: the row's delete does not carry `deleteBound` as a record's does, because a file's bytes go first and cannot be bound by a
 * predicate. Each row is read again right before its removal and judged again when it changed, so what is left is a version that lands between
 * that read and the unlink.
 */
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { readStoredById } from '../db/read-by-id.js';
import { spaceCollection } from '../db/space-collection.js';
import { withinWriteBound } from '../db/write-bound.js';
import { keyedLock } from '../util/keyed-lock.js';
import { getConfig } from '../config/loader.js';
import type { FileMetaDoc } from '../config/types.js';
import { isComparableIso } from '../util/comparable-iso.js';
import { cursorCanNameId } from '../util/position-keyset.js';
import { seqRefusal, arrivalId, warnArrivalsNotStored, type ArrivalRefusal } from '../sync/arrivals.js';
import { refusalOfParse } from '../util/log.js';
import { authorises, fileTargetOf, MAX_ISSUER, type Delivery, type DeletionGround } from '../sync/deletion-authority.js';
import { recordDecline, sayDeclines, saidDeletions, type DeclineReason } from '../sync/decline-report.js';
import { servesOnward } from '../sync/served-watermark.js';
import { syncTombstonesAppliedTotal } from '../metrics/registry.js';
import { peerFileKey, PathNamesTheSpaceError } from './sandbox.js';
import { removeOneStoredFileHere } from './remove-file-here.js';
import { liveRecordAtAnotherSpellingOfEntry, removeOnlyTheRecordNamed } from './another-spelling-of-the-entry.js';
import { countFileArrival } from './bytes-arrived.js';
import { notedDeletionEnded, recreatedSince, STORED_ROW_PROJECTION, type NotedDeletion } from './tombstone-shadow.js';
import { isInstanceLocalFile } from '../sync/file-conflict.js';
import {
  dropRelayedNote, heldFileTombstoneIds, noteRelayedFileTombstones, readFileDeletionClock, relayedNotes, storeRelayedFileTombstones,
} from './tombstones.js';
import type { RelayedFileTombstone } from './relayed-tombstone-rows.js';
import { RequestRefusal } from '../util/errors.js';
import { MAX_PEER_PATH_LENGTH } from '../util/request-bounds.js';

/** The wire shape of one file tombstone. Unknown keys are stripped, so what is stored is only what is declared here. */
const FileTombstoneShape = z.object({
  // Not `max`, which counts characters where the cursor counts UTF-16 units: a page that ends on an id its cursor cannot name leaves out the
  // rest of that instant's deletions.
  _id: z.string().refine(cursorCanNameId, 'not an id that a page\'s cursor can name'),
  path: z.string().min(1).max(MAX_PEER_PATH_LENGTH),
  deletedAt: z.string().refine(isComparableIso, 'not an ISO timestamp'),
  issuer: z.string().max(MAX_ISSUER).optional(),
  rowSeq: z.number().optional(),
});

/** One element that passed shape and path: what the rest of the apply reads. */
interface Admitted {
  id: string;
  /** The file row's key: the RESOLVED path, relative to the space, never the sender's text. */
  key: string;
  abs: string;
  deletedAt: string;
  issuer: string | undefined;
  rowSeq: number | undefined;
}

/** What a page came to. */
export interface FileTombstoneApplyOutcome {
  /** Elements that passed shape and path — what the door admitted, whatever authorisation then decided. */
  applied: number;
  /** Elements refused on shape or path, each on its own. */
  refused: ArrivalRefusal[];
  /** Admitted elements the deletion authority declined: NOT stored, nothing deleted. */
  declined: ArrivalRefusal[];
  /** Elements at a path this instance keeps for itself (`isInstanceLocalFile`): neither applied nor stored nor an error. */
  ignored: number;
}

/** The row of a file as the apply reads it: what authority reads, the version and the content hash it erases. */
type HeldFile = Pick<FileMetaDoc, 'author' | 'seq' | 'createdAt' | 'sha256' | 'deletedAt'> & { deliveredBy?: string };

function readRows(spaceId: string, keys: readonly string[]): Promise<Map<string, HeldFile>> {
  return readStoredById<HeldFile>(spaceCollection(spaceId, 'files'), keys, STORED_ROW_PROJECTION);
}

/** What one element comes to against the row its path has: declined, kept with nothing to remove, or kept once the file is removed. */
type Verdict =
  | { act: 'decline'; reason: DeclineReason; target: HeldFile | null }
  | { act: 'keep'; kept: RelayedFileTombstone }
  | { act: 'remove'; kept: RelayedFileTombstone; ground: DeletionGround };

/** `note` is what an earlier try of the page left for this deletion, when it left one. */
function judge(a: Admitted, row: HeldFile | undefined, delivery: Delivery, selfId: string, note: NotedDeletion | undefined): Verdict {
  // An older peer's tombstone names no issuer: it is read as issued by its deliverer.
  const issuer = a.issuer ?? delivery.peerInstanceId;
  const kept: RelayedFileTombstone = { _id: a.id, path: a.key, deletedAt: a.deletedAt, ...(issuer !== undefined ? { issuer } : {}), ...(a.rowSeq !== undefined ? { rowSeq: a.rowSeq } : {}) };
  // The earlier try removed its file: whatever stands at the path came later. Asked before the authority, which had its say when the note was written.
  if (note !== undefined && note.path === a.key && notedDeletionEnded(note, row)) return { act: 'keep', kept: { ...kept, nothingToErase: true } };
  // A row a soft delete already flagged is a deletion already recorded: nothing here is left to judge or to remove.
  // A placeholder that arriving bytes created has no author to speak for it (`fileTargetOf`, Q-405).
  const target = row !== undefined && row.deletedAt === undefined ? fileTargetOf(row) : null;
  const verdict = authorises(delivery, issuer, target, selfId);
  if (!verdict.ok) return { act: 'decline', reason: verdict.reason, target };
  // Nothing held, or a row that is a RE-CREATION of the path (a newer version by the tombstone's issuer, `recreatedSince`: the
  // one answer every arrival door gives, never a seq compared across authors): nothing to remove.
  // The deletion is still passed on — it is true of the older version, and a peer below may still hold it.
  if (verdict.ground === 'absent' || target === null || recreatedSince({ issuer, rowSeq: a.rowSeq, deletedAt: a.deletedAt }, target)) return { act: 'keep', kept: { ...kept, nothingToErase: true } };
  return { act: 'remove', ground: verdict.ground, kept: { ...kept,
    ...(typeof target.sha256 === 'string' && target.sha256 !== '' ? { contentHash: target.sha256 } : {}),
    ...(verdict.ground === 'upstream' && delivery.peerInstanceId ? { storedVia: delivery.peerInstanceId } : {}) } };
}

/**
 * One element's admission: shape, seq, then the path through the sandbox. A refusal names the element by its id, never by
 * its path (a path is often personal in itself, and a refusal is logged).
 */
async function admit(raw: unknown, localSpaceId: string, now: string): Promise<{ ok: Admitted } | { refused: ArrivalRefusal } | { ignored: true }> {
  const parsed = FileTombstoneShape.safeParse(raw);
  if (!parsed.success) return { refused: { _id: arrivalId(raw), reason: `not a file tombstone (${refusalOfParse(parsed.error).error})` } };
  const t = parsed.data;
  const why = seqRefusal(t.rowSeq, { optional: true });
  if (why) return { refused: { _id: t._id, reason: `rowSeq: ${why}` } };
  let resolved: { abs: string; key: string };
  try {
    resolved = await peerFileKey(localSpaceId, t.path);
  } catch (err) {
    // A path that leaves the space (a `RequestRefusal`, never a runtime `RangeError`) is refused, and so is one that names the space itself. Any other failure to
    // look at it is that element's too: one path the file system will not resolve must not stop the page, and nothing was touched.
    const reason = err instanceof PathNamesTheSpaceError ? 'its path names the space itself'
      : err instanceof RequestRefusal ? 'its path leaves the space' : 'its path cannot be resolved here';
    return { refused: { _id: t._id, reason } };
  }
  // A path this instance keeps for ITSELF (`isInstanceLocalFile`: a sidecar under a derived tree, a conflict copy, a schema
  // snapshot) is no peer's to delete: each instance derives its own, so a peer's tombstone for one says nothing about this one's.
  // Ignored — not stored, not relayed, not an error: an older sender still publishes the deletion of its own sidecars.
  if (isInstanceLocalFile(resolved.key)) return { ignored: true };
  // A time ahead of this clock is lowered to it, but not where the time is what the file is judged by (`createdAgainSince`): lowered, the deletion would
  // look older than a file its issuer had already made, and a file deleted on purpose would stay here and behind this instance.
  const deletedAt = t.rowSeq !== undefined && t.deletedAt > now ? now : t.deletedAt;
  return { ok: { id: t._id, key: resolved.key, abs: resolved.abs, deletedAt, issuer: t.issuer, rowSeq: t.rowSeq } };
}

/**
 * Apply a page of file tombstones a peer delivered, to the space the door ADMITTED — see the module docblock.
 *
 * @param localSpaceId the local space the door admitted (the body's `spaceId` after the alias middleware, or the space the
 *   sync cycle is on) — never a tombstone's own `spaceId`
 * @param raw the elements as they arrived, unvalidated
 * @param delivery who delivered the page, from `deliveryOf` — what the deletion authority reads
 * @param where names the door and the peer, for the log lines only
 */
export async function applyPeerFileTombstones(
  localSpaceId: string, raw: readonly unknown[], delivery: Delivery, where: string,
): Promise<FileTombstoneApplyOutcome> {
  const out: FileTombstoneApplyOutcome = { applied: 0, refused: [], declined: [], ignored: 0 };
  const now = new Date().toISOString();
  // Keyed in a Map, because an id is a peer's text; a repeated id in one page is applied once.
  const page = new Map<string, Admitted>();
  for (const r of raw) {
    const a = await admit(r, localSpaceId, now);
    if ('refused' in a) { out.refused.push(a.refused); continue; }
    if ('ignored' in a) { out.ignored += 1; countFileArrival('tombstone', 'ignored_instance_local'); continue; }
    if (!page.has(a.ok.id)) page.set(a.ok.id, a.ok);
  }
  out.applied = page.size;
  warnArrivalsNotStored(where, localSpaceId, 'file tombstone', 'refused', out.refused);
  if (page.size === 0) return out;
  // Inside the write bound, so a store that hangs under one page does not hold the turn of the pages behind it.
  return pageTurns.run(localSpaceId, () => withinWriteBound(() => applyAdmitted(localSpaceId, page, delivery, where, out)));
}

/** One page of a space at a time, from its read of what is held to its publish (see "One page after another" in the module docblock). */
const pageTurns = keyedLock();

/** Apply the admitted elements of one page, in its turn. */
async function applyAdmitted(
  localSpaceId: string, page: ReadonlyMap<string, Admitted>, delivery: Delivery, where: string, out: FileTombstoneApplyOutcome,
): Promise<FileTombstoneApplyOutcome> {
  // An id already held is applied: skipped here, neither counted nor stored again.
  const held = await heldFileTombstoneIds(localSpaceId, [...page.keys()]);
  const fresh = [...page.values()].filter(a => !held.has(a.id));
  const cfg = getConfig();
  const selfId = cfg.instanceId;
  const relay = servesOnward(cfg, localSpaceId, delivery.peerInstanceId);
  // Before the rows are read, so that no wait for it lies between what is read of a file and its removal.
  if (relay && fresh.length > 0) await readFileDeletionClock(localSpaceId);
  const notes = relay ? await relayedNotes(localSpaceId, fresh.map(a => a.id)) : new Map<string, NotedDeletion>();
  const rows = await readRows(localSpaceId, fresh.map(a => a.key));

  const ledger = { declined: out.declined, declinedBy: new Map<string, ArrivalRefusal[]>() };
  const decline = (a: Admitted, v: Verdict & { act: 'decline' }): void =>
    recordDecline(ledger, { id: a.id, reason: v.reason, kind: 'file', what: 'file', issuer: a.issuer ?? delivery.peerInstanceId, delivery, target: v.target ?? undefined });
  const keep = new Map<string, RelayedFileTombstone>();
  const judged: Array<{ a: Admitted; row: HeldFile | undefined; verdict: Exclude<Verdict, { act: 'decline' }> }> = [];
  const removed: Record<DeletionGround, number> = { issuer: 0, upstream: 0 };
  let failure: unknown;
  let failed = false;
  try {
    for (const a of fresh) {
      const row = rows.get(a.key);
      const verdict = judge(a, row, delivery, selfId, notes.get(a.id));
      if (verdict.act === 'decline') { decline(a, verdict); continue; }
      keep.set(a.id, verdict.kept);
      judged.push({ a, row, verdict });
      if (verdict.act === 'remove') rows.delete(a.key); // a second tombstone for the path in this page finds it gone
    }
    // Before the first removal (see the module docblock); and only where there is someone to pass them on to.
    const generation = relay ? await noteRelayedFileTombstones(localSpaceId, [...keep.values()]) : undefined;
    // Looked at once more after the notes: a noted deletion refuses an arrival of the version it names, so a file that is not here now does not come.
    // One that came since the first read is judged below, although its deletion had found nothing.
    const standing = await readRows(localSpaceId, judged.map(({ a }) => a.key));
    const removedHere = new Set<string>();
    for (const { a, row, verdict: decided } of judged) {
      if (decided.act === 'keep' && !standing.has(a.key)) continue;
      // The row as it is now: the page's own read is behind a write and every removal before this one.
      const current = (await readRows(localSpaceId, [a.key])).get(a.key);
      // After a removal by this page the deletion had nothing left to erase, as if an earlier try had noted that: what stands here now came later.
      const note = removedHere.has(a.key) ? { path: a.key, issuer: decided.kept.issuer, rowSeq: a.rowSeq, nothingToErase: true } : notes.get(a.id);
      const verdict = isDeepStrictEqual(current, row) ? decided : judge(a, current, delivery, selfId, note);
      if (verdict.act === 'decline') {
        decline(a, verdict);
        keep.delete(a.id);
        if (relay) await dropRelayedNote(localSpaceId, a.id);
        continue;
      }
      keep.set(a.id, verdict.kept);
      if (verdict.act !== 'remove') continue;
      if (relay && verdict !== decided) await noteRelayedFileTombstones(localSpaceId, [verdict.kept]);
      // The bytes when there are some and they are a FILE: a peer's tombstone is for ONE path and never takes a tree with it. Not when a live
      // record at ANOTHER id names the same entry on this file system (the old spelling of a case-only rename, applied after the new one
      // arrived): those bytes are that record's, so the tombstone removes the record it names and nothing of the entry.
      if (await liveRecordAtAnotherSpellingOfEntry(localSpaceId, a.key, a.abs) !== null) await removeOnlyTheRecordNamed(localSpaceId, a.key);
      else await removeOneStoredFileHere(localSpaceId, a.key, a.abs);
      removedHere.add(a.key);
      removed[verdict.ground] += 1;
      syncTombstonesAppliedTotal.labels({ kind: 'file', ground: verdict.ground, outcome: 'deleted' }).inc();
    }
    // After the removals, never before (see the module docblock).
    if (relay) await storeRelayedFileTombstones(localSpaceId, [...keep.values()], generation);
    saidDeletions(where, 'file', localSpaceId, removed);
  } catch (err) {
    failed = true;
    failure = err;
  }
  sayDeclines(where, localSpaceId, 'file tombstone', delivery, ledger.declinedBy);
  if (failed) throw failure;
  return out;
}
