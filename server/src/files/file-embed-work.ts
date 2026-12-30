/**
 * Which embed work a file row has — the one answer every remover, every relocator and every writer that changes a file row's embed text
 * asks (bundle-111, Q-459; the writers through {@link requeueEmbedWorkOfChangedRow}, Q-428).
 *
 * ## What it prevents
 *
 * Every file row — a top-level file, a chunk, a converted or extracted sidecar, a caption or face row under an image — has its own embed
 * job, keyed `embedJobId('file', <row id>)`. Nothing that removed or moved rows touched those jobs:
 *
 *  - **a delete left every job of the file and its derived rows**, each answering `gone` when claimed, a terminal `failed` one for ever;
 *    and one left at a later move's destination stood in that move's way;
 *  - **a move left the moved file with its OLD path's vector.** A top-level file's embed text is built from its path, the re-key carries
 *    the vector with the row, and no job was queued at the new id — so the moved file ranked as the old path, for ever, while a peer that
 *    received the move embedded the new one.
 *
 * ## The two steps, and what each keeps inside so no caller can drop it
 *
 *  - {@link retireEmbedWorkOfRemovedRows}: the jobs of rows a remover took. **Derived ids are the caller's READ of the rows** (`rowsOfFiles`,
 *    `parentFileId`), never an id prefix: `file:a#` also matches a file literally named `a#1.md`, which is a file of its own and keeps its
 *    job. A wipe names every file row of the space.
 *  - {@link requeueEmbedWorkOfMovedRows}: AFTER the move's last batch committed (never inside a transaction: the queue takes no session,
 *    and a worker woken before the commit finds no row and deletes the job as `gone`). It reads the rows now AT THE DESTINATION — not the
 *    batches, so a retried owed move re-covers the batches an earlier attempt committed — queues every top-level row (its text changed with
 *    its path) and every derived row that had a job at its old id, and retires the old ids' jobs. **Best-effort**: the records are moved, so
 *    a failure is said once through the shared reporter and never makes the move owed; the rows keep their old vectors until the space is reembedded.
 *    A move into a suppressed ancestor is queued too: the worker answers `excluded` there and drops the vector.
 */
import { readStoredById } from '../db/read-by-id.js';
import { spaceCollection } from '../db/space-collection.js';
import { embedJobId, enqueueEmbedJobs, enqueueWriteEmbedJobs, retireEmbedJobs, EMBED_PRIORITY, EMBED_REPAIR_ROUTE } from '../brain/embed-queue.js';
import { rootsOfDirectoryPages, rowsOfFiles } from './derived-rows.js';
import { movedId, movedRoot, type PathKind } from './moved-paths.js';
import { sidecarsOwnedBy } from './sidecar-disk.js';
import { SAY_ONCE_WINDOW_MS, warnOnce } from '../util/warn-once.js';
import { withinWriteBound } from '../db/write-bound.js';
import { log, peerText } from '../util/log.js';
import { NOT_A_FLAGGED_ROW } from './live-file-row.js';
import type { RemoveBy } from './path-keyed-cache.js';

/**
 * Which rows a remover took: their ids, read from the rows (see the module docblock), or every file row of the space (a wipe, in its batches). `queuedBefore`:
 * when other rows were stored under some of the ids in the same step, whose jobs stay.
 */
export type RowsRemoved = { ids: readonly string[]; queuedBefore?: string } | { everyRow: RemoveBy };

/** Retire the embed jobs of the file rows a remover took. See the module docblock. */
export async function retireEmbedWorkOfRemovedRows(spaceId: string, rows: RowsRemoved): Promise<void> {
  if ('everyRow' in rows) { await rows.everyRow(spaceCollection(spaceId, 'embedJobs'), { recordType: 'file' }); return; }
  if (rows.ids.length > 0) await retireEmbedJobs(spaceId, 'file', [...new Set(rows.ids)], { queuedBefore: rows.queuedBefore });
}

/** A failure after a move's commit, said once per space per window: the move is finished either way. */
const requeueFailed = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/** A changed row that was not re-queued, said once per space per window: the write has landed either way. */
const changedRowNotQueued = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/**
 * Queue the embed job of ONE file row whose embed text a write just changed (its path, description or excerpt: `fileEmbedText`), on the
 * write lane (Q-428). The one function every such writer calls: the derived excerpt and the derived description (`derived-fields.ts`, each
 * only when its write landed) and the two metadata writes (`file-meta.ts`).
 *
 * ## What it keeps inside, so no writer can drop it
 *
 *  - **After the write's transaction**, never inside one: the queue takes no session, and a worker woken before the commit finds no row and
 *    deletes the job as `gone`. The caller calls it once its write has settled.
 *  - **Bounded and never throws**, as {@link requeueEmbedWorkOfMovedRows} is: the write has landed, so a store that stopped answering must
 *    not hold the writer, and a throw would be read by the writer as its own write failing (the media worker logged "failed to write
 *    description" and, the description being set, never wrote it again). A failure of the queue is said by the queue (one line, naming the repair);
 *    a throw that is not the queue's is said here once per space per window, naming the file and
 *    that a reembed repairs it.
 *
 * The derived description forgot its re-queue when each writer queued its own job (Q-428): a caption written as an image's description
 * never reached the row's vector until somebody reindexed.
 */
export async function requeueEmbedWorkOfChangedRow(spaceId: string, fileId: string): Promise<void> {
  const say = (why: unknown): void => {
    changedRowNotQueued(spaceId, () => log.warn(`embed queue: the file ${peerText(spaceId)}/${peerText(fileId)} `
      + `changed, but it was not re-queued for embedding (${peerText(why)}). It keeps the vector of its previous text until the space is reembedded `
      + `(${EMBED_REPAIR_ROUTE}).`));
  };
  try {
    await withinWriteBound(() => enqueueWriteEmbedJobs(spaceId, [{ recordType: 'file', recordId: fileId }], { priority: EMBED_PRIORITY.write }));
    // A batch the queue refuses is said by `enqueueWriteEmbedJobs` itself, naming the repair: said again here it would be two lines for one failure.
  } catch (err) {
    say(err);
  }
}

/**
 * Queue the embed work of the rows a move carried from `src` to `dst`, and retire the work at their old ids — after the last batch has
 * committed. Never throws (see the module docblock). `unplaced` are the sidecar paths AT THE SOURCE the move finished without: what stands
 * at their destinations is another file's, and is left alone.
 */
export async function requeueEmbedWorkOfMovedRows(
  spaceId: string, move: { src: string; dst: string; kind: PathKind; unplaced?: readonly string[] },
): Promise<void> {
  const { src, dst } = move;
  // Bounded here, not by the caller: on the request path nothing else bounds it, and a store that stopped answering would otherwise hold
  // the answer of a move that is already finished. Inside a walk's or a hold's scope the lower figure wins.
  try { await withinWriteBound(() => requeue(spaceId, move)); } catch (err) {
    requeueFailed(spaceId, () => log.warn(`embed queue: the move ${peerText(spaceId)}, ${peerText(src)} → ${peerText(dst)} finished, but its files were not `
      + `re-queued for embedding (${peerText(err)}). They keep the vectors of their old paths until the space is reembedded (${EMBED_REPAIR_ROUTE}).`));
  }
}

/** The work of {@link requeueEmbedWorkOfMovedRows}, inside its bound; it throws, and the wrapper says the failure. */
async function requeue(spaceId: string, move: { src: string; dst: string; kind: PathKind; unplaced?: readonly string[] }): Promise<void> {
  const { src, dst, kind } = move;
  const from = movedRoot(src);
  const to = movedRoot(dst);
  if (!from || !to) return;
  const unplacedThere = new Set((move.unplaced ?? []).map(p => movedId(p, from, to)).filter((p): p is string => p !== null));
  const owned = (await sidecarsOwnedBy(spaceId, to, kind)).filter(s => !unplacedThere.has(s.path));
  // A page of roots at a time (a directory of any size is never held whole): what is done per page is idempotent, and the sidecars `owned` are asked of each.
  if (kind === 'file') { await requeuePage(spaceId, from, to, (await rowsOfFiles(spaceId, [to], owned)).ids); return; }
  for await (const roots of rootsOfDirectoryPages(spaceId, to)) await requeuePage(spaceId, from, to, (await rowsOfFiles(spaceId, roots, owned)).ids);
}

/** The rows of one set of moved files (at their NEW ids) are queued again, and the jobs of their old ids go. */
async function requeuePage(spaceId: string, from: string, to: string, ids: ReadonlySet<string>): Promise<void> {
  const files = spaceCollection(spaceId, 'files');
  // A flagged row (a soft delete's audit record) has no embed work: it is neither queued nor counted as moved.
  const rows = [...(await readStoredById<{ _id: string; parentFileId?: string }>(files, [...ids], { parentFileId: 1 }, { filter: NOT_A_FLAGGED_ROW })).values()];
  if (rows.length === 0) return;
  const topLevel = new Set(rows.filter(r => r.parentFileId === undefined).map(r => r._id));
  const oldIdOf = new Map(rows.flatMap((r): Array<[string, string]> => { const old = movedId(r._id, to, from, topLevel); return old === null ? [] : [[r._id, old]]; }));

  const hadJob = await readStoredById<{ _id: string }>(spaceCollection(spaceId, 'embedJobs'),
    [...oldIdOf.values()].map(id => embedJobId('file', id)), { _id: 1 });
  const queue = rows.map(r => r._id).filter(id => topLevel.has(id) || (oldIdOf.has(id) && hadJob.has(embedJobId('file', oldIdOf.get(id)!))));
  await enqueueEmbedJobs(spaceId, 'file', queue, { priority: EMBED_PRIORITY.background });

  // An old id a file holds again (a re-upload at the source since the bytes moved) keeps its job: it is that file's.
  const heldAgain = await readStoredById<{ _id: string }>(files, [...oldIdOf.values()], { _id: 1 }, { filter: NOT_A_FLAGGED_ROW });
  await retireEmbedJobs(spaceId, 'file', [...oldIdOf.values()].filter(id => !heldAgain.has(id)));
}
