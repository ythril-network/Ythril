/**
 * The open-write markers of a space: what makes a write of several commits seen whole by the triple index (Q-961 S15 fix round, review finding F9; the
 * barrier design's option C, `commit-stream.ts`, `follow.ts`).
 *
 * ## The question it answers
 *
 * "Is there a write of this space that has committed some of its rows and not all?" The change stream shows commits in the store's order, and the follower
 * applies the records that changed up to a time `S` it chose (`follow.ts`), whole per commit. A transaction is one commit, so no `S` falls inside it. A write
 * of several documents outside a transaction (an unordered `bulkWrite`, an `insertMany`) is one commit per document, and an `S` between two of them left the
 * index holding the write in part, and a barrier that passed on "no event between the applied time and the read time" let an answer show it. The owner's
 * rule is per write: a write committed and not yet acknowledged may be missing from an answer, and is then seen whole or not at all.
 *
 * ## How
 *
 * Every positioned write passes `withLandingStamp` (`sync/record-position-stream.ts`), the one point where the rows of a write are known: a write of two or
 * more rows outside a transaction runs inside {@link withOpenWrite}, which writes a marker `{ _id: 'open:<uuid>', ts, at }` into the space's `rdf_state`
 * before the first row and sets its `ended` after the last, in a `finally`. `ts` and `ended` are cluster times (`$$CLUSTER_TIME` in an update pipeline): `ts`
 * is at or before the marker's own commit, so before every commit of the write, and `ended` after every commit of it. Every commit of the write is in
 * `[ts, ended]`. The follower reads the markers of the space (one read of a small range, {@link timeWithNoWriteOpen}) after it read the stream's certified
 * time `S`, and cuts `S` back to just below the `ts` of any marker whose span holds it (`ts <= S` and not ended by `S`); the cut time is tested again, in
 * memory, until no span holds it. The index so stands at a time no write is half done, and a read time inside the write finds the write's events after the
 * applied time, so the barrier reads the records.
 *
 * Why one read of the live rows is whole: a write that began after the read has its first commit after `S` (the read is later than `S`); one that began
 * before it has its marker in the read, open or ended with both times. A marker is removed only once the index's applied time stands past its `ended`
 * (the follower's own run, {@link timeWithNoWriteOpen}), so no run reads a store from which a span that holds its `S` was removed. The read is of the live
 * rows, never a snapshot at `S`: a snapshot read of a time the store wrote a moment ago waits for it to be durable (about a second on an idle store), and the
 * first query after every boot would wait that long.
 *
 * ## What it prevents
 *
 * - **A write shown in part.** See above.
 * - **A marker that outlives its writer.** A process that dies between the marker and its end leaves it open; one older than {@link abandonedWriteMs}
 *   (twice the longest a write or a held transaction may run, as the journal's rows, `journal.ts`) is taken as abandoned: ignored by the follower, and
 *   removed.
 * - **A write failed for the index's sake.** A marker that cannot be written (the store failing) is said once per window, and the write goes on: the store
 *   fails the write too in nearly every such case, and an optional index never fails a space (`optional-index-cannot-fail-a-space`).
 * - **A restart that forgets what the stream never saw.** The markers are data: a write that began before this process's stream opened, or in another
 *   process, holds the follower back as any other.
 *
 * Cost: two writes of one small document per write of several rows (not per row), one read of a small range per follower run.
 */
import { randomUUID } from 'node:crypto';
import type { Document } from 'mongodb';
import { col, asFilter } from '../../db/mongo.js';
import { spaceCollection } from '../../db/space-collection.js';
import { getConfig } from '../../config/loader.js';
import { holdDeadlineMs, writeTimeoutMs } from '../../db/write-bound.js';
import { log, peerText } from '../../util/log.js';
import { warnOnce, SAY_ONCE_WINDOW_MS } from '../../util/warn-once.js';
import { timeOf } from './cluster-time.js';

/** The `_id` prefix of a marker in `rdf_state` (the follower's own rows are `state`, `lease`, `build`, `verify`). */
export const OPEN_WRITE_PREFIX = 'open:';

/** How many of the longest write bounds a marker must outlive before it is taken as abandoned. */
const ABANDONED_AFTER_BOUNDS = 2;
/** How many times a time is cut back for open markers before the run gives up for now (a write begins at most once per commit it takes). */
const MAX_CUTS = 16;

/**
 * How old a row of a write that has not ended (a journal row not done, an open-write marker) must be before it is taken as abandoned (its writer died):
 * twice the longest a write or a held transaction may run, so a write still in flight is never taken for a dead one.
 */
export function abandonedWriteMs(): number {
  return ABANDONED_AFTER_BOUNDS * Math.max(writeTimeoutMs(), holdDeadlineMs());
}

/**
 * Whether `spaceId` has RDF on, so an index. A configuration not loaded yet (a boot step) is answered yes: a row or a marker too many is cleared.
 */
export function rdfOn(spaceId: string): boolean {
  let spaces;
  try { spaces = getConfig().spaces; } catch { return true; }
  const rdf = spaces.find(s => s.id === spaceId)?.meta?.rdf;
  return rdf?.enabled === true && Boolean(rdf.base);
}

const markers = (spaceId: string) => col<Document>(spaceCollection(spaceId, 'rdfState'));

const markerFailed = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/**
 * Run `write` (a write of several rows of `spaceId`, outside a transaction) with an open-write marker of the space for its span. A space with RDF off has
 * no index to hold whole, and writes none.
 */
export async function withOpenWrite<T>(spaceId: string, write: () => Promise<T>): Promise<T> {
  if (!rdfOn(spaceId)) return write();
  const _id = `${OPEN_WRITE_PREFIX}${randomUUID()}`;
  let written = false;
  try {
    await markers(spaceId).updateOne(asFilter<Document>({ _id }), [{ $set: { ts: '$$CLUSTER_TIME', at: Date.now() } }], { upsert: true });
    written = true;
  } catch (err) {
    markerFailed(spaceId, () => log.warn(`Triple index of space '${peerText(spaceId)}': a write's open-write marker could not be written; the write goes on: ${peerText(String(err))}`));
  }
  try {
    return await write();
  } finally {
    if (written) {
      await markers(spaceId).updateOne(asFilter<Document>({ _id }), [{ $set: { ended: '$$CLUSTER_TIME' } }]).catch((err: unknown) => markerFailed(spaceId,
        () => log.warn(`Triple index of space '${peerText(spaceId)}': a write's open-write marker could not be ended; it is taken as abandoned once old: ${peerText(String(err))}`)));
    }
  }
}

/** A marker as read: its id, the time it was written at, the time its write ended at (`null`: open), and the wall-clock time of its writer. */
interface Marker { id: string; ts: bigint | null; ended: bigint | null; at: number }

/** The markers of `spaceId` there are now. */
async function readMarkers(spaceId: string): Promise<Marker[]> {
  const rows = await markers(spaceId).find(asFilter<Document>({ _id: { $gte: OPEN_WRITE_PREFIX, $lt: `${OPEN_WRITE_PREFIX.slice(0, -1)};` } })).toArray();
  const time = (v: unknown): bigint | null => (v !== undefined && v !== null ? timeOf(v as Parameters<typeof timeOf>[0]) : null);
  return rows.map(r => ({ id: String(r['_id']), ts: time(r['ts']), ended: time(r['ended']), at: typeof r['at'] === 'number' ? r['at'] : 0 }));
}

/**
 * The latest time at or below `upTo` that no write of `spaceId` is half done at, never below `floor` (the index's applied time): the follower's end time for
 * a run (the module docblock). A time that would stand at or below `floor` is answered `floor`: there is nothing to apply until the write ends. `cutBy`: the
 * ids of the markers whose spans cut it (open ones, and ended ones the stream has not certified past). `upTo` must have been read before this call.
 * Removes the markers that no run needs any more: an open one taken as abandoned, an ended one at or below `floor`.
 */
export async function timeWithNoWriteOpen(spaceId: string, upTo: bigint, floor: bigint): Promise<{ at: bigint; cutBy: string[] }> {
  const abandonedBefore = Date.now() - abandonedWriteMs();
  const read = await readMarkers(spaceId);
  const gone = read.filter(m => (m.ended === null && m.at < abandonedBefore) || (m.ended !== null && m.ended <= floor));
  if (gone.length > 0) {
    await markers(spaceId).deleteMany(asFilter<Document>({ _id: { $in: gone.map(m => m.id) } })).catch(() => undefined);
  }
  const goneIds = new Set(gone.map(m => m.id));
  const live = read.filter(m => !goneIds.has(m.id));
  const cutBy = new Set<string>();
  let at = upTo;
  for (let cut = 0; cut < MAX_CUTS && at > floor; cut++) {
    // A marker without a time (never written so) holds the run back as far as it can.
    const holding = live.filter(m => m.ts === null || (m.ts <= at && (m.ended === null || m.ended > at)));
    if (holding.length === 0) return { at, cutBy: [...cutBy] };
    for (const m of holding) cutBy.add(m.id);
    at = holding.reduce<bigint>((low, m) => (m.ts === null ? floor : (m.ts < low ? m.ts : low)), at) - 1n;
  }
  return { at: floor, cutBy: [...cutBy] };
}

/** How long a poll of the markers waits between two reads. */
const WRITE_POLL_MS = 5;

/**
 * Resolve true once none of the markers `ids` of `spaceId` is open any more (their writes ended, or the markers were taken as abandoned), false at `until`
 * (epoch ms). A run for a time that an open write cuts back (`timeWithNoWriteOpen`) waits for those writes, the ones in flight at the time it must reach, and
 * not for every write that begins meanwhile: a write takes milliseconds, so a query that arrives during it is answered by the index once it ended.
 */
export async function untilWritesEnded(spaceId: string, ids: readonly string[], until: number): Promise<boolean> {
  for (;;) {
    const open = await markers(spaceId).find(asFilter<Document>({ _id: { $in: ids }, ended: { $exists: false } }), { projection: { _id: 1 }, limit: ids.length }).toArray();
    if (open.length === 0) return true;
    if (Date.now() >= until) return false;
    await new Promise(resolve => setTimeout(resolve, WRITE_POLL_MS));
  }
}
