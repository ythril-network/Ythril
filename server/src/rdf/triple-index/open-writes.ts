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
 * The unit is the write REQUEST: what a door answers once, however many stamps, commands or write paths it uses (S15 fix round 3, the second review's F1 and
 * F2: a marker per stamp left a request that runs several stamps, or a path with no stamp, seen in part between them). A request is {@link
 * ../write-request.ts withWriteRequest}, opened at the doors (the REST routes, the MCP tools, sync arrivals) and carried in async context; its marker
 * `{ _id: 'open:<uuid>', ts }` is written into the space's `rdf_state` by the first write of the request to that space (`withLandingStamp`, or the database
 * door for a write with no stamp, `journal.ts`) and gets its `ended` when the request ends, in a `finally`. `ts` and `ended` are cluster times
 * (`$$CLUSTER_TIME` in an update pipeline): `ts` is at or before the marker's own commit, so before every commit of the request, and `ended` after every commit
 * of it. Every commit of the request is in `[ts, ended]`. The follower reads the markers of the space (one read of a small range, {@link timeWithNoWriteOpen}) after it read the stream's certified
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
 *   removed. Age is the store's cluster time, never a host's wall clock: the writer's and the follower's clocks are never compared.
 * - **A marker that leaks.** Markers are removed by a follower run whatever state the space's index is in ({@link sweepMarkers}: no index, a stale one, RDF
 *   off), and one read takes at most {@link MARKERS_MAX}.
 * - **A request that goes on unmarked.** A marker that cannot be written refuses the request (the write is not made), as a journal row that cannot be written
 *   does. The request's own error ends the marker; one that says its write may still land (`mayStillLand`) leaves it open until abandoned.
 * - **A restart that forgets what the stream never saw.** The markers are data: a write that began before this process's stream opened, or in another
 *   process, holds the follower back as any other.
 *
 * Cost: two writes of one small document per write request that writes (not per row, not per stamp), one read of a small range per follower run.
 */
import { randomUUID } from 'node:crypto';
import type { Document } from 'mongodb';
import { col, asFilter } from '../../db/mongo.js';
import { spaceCollection } from '../../db/space-collection.js';
import { getConfig } from '../../config/loader.js';
import { holdDeadlineMs, writeTimeoutMs } from '../../db/write-bound.js';
import { log, peerText } from '../../util/log.js';
import { warnOnce, SAY_ONCE_WINDOW_MS } from '../../util/warn-once.js';
import { errorChain } from '../../db/error-chain.js';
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

/** The most markers one read takes: more than this are open or unswept at once only when the follower stood still, and the run then applies nothing (it sweeps, and the next run reads fewer). */
export const MARKERS_MAX = 1_000;

/** A marker this process wrote and has not ended. */
export interface OpenMarker { readonly spaceId: string; readonly id: string }

/**
 * Write the open-write marker of a write request of `spaceId`: `{ _id: 'open:<uuid>', ts }`, `ts` the store's cluster time at or before the marker's own commit,
 * so before every commit of the request. `null` for a space with RDF off (no index to hold whole). A marker that cannot be written REJECTS: the request is
 * refused unsent, as a journal row that cannot be written refuses its write (`journal.ts`): a write that went on unmarked would be seen in part, and the store
 * that failed the marker fails the write in nearly every such case.
 */
export async function openMarker(spaceId: string): Promise<OpenMarker | null> {
  if (!rdfOn(spaceId)) return null;
  const id = `${OPEN_WRITE_PREFIX}${randomUUID()}`;
  await markers(spaceId).updateOne(asFilter<Document>({ _id: id }), [{ $set: { ts: '$$CLUSTER_TIME' } }], { upsert: true });
  return { spaceId, id };
}

/**
 * End a marker: its `ended` is a cluster time after every commit of its request. A failure to end it is said once per window; the marker is then taken as
 * abandoned once old ({@link abandonedWriteMs}), which holds the follower back until then and shows no write in part.
 */
export async function endMarker(marker: OpenMarker): Promise<void> {
  await markers(marker.spaceId).updateOne(asFilter<Document>({ _id: marker.id }), [{ $set: { ended: '$$CLUSTER_TIME' } }]).then(() => undefined, (err: unknown) => markerFailed(marker.spaceId,
    () => log.warn(`Triple index of space '${peerText(marker.spaceId)}': a write's open-write marker could not be ended; it is taken as abandoned once old: ${peerText(String(err))}`)));
}

/** A marker as read: its id, the time it was written at, and the time its request ended at (`null`: open). */
interface Marker { id: string; ts: bigint | null; ended: bigint | null }

/** Up to {@link MARKERS_MAX} + 1 markers of `spaceId`. */
async function readMarkers(spaceId: string): Promise<Marker[]> {
  const rows = await markers(spaceId).find(asFilter<Document>({ _id: { $gte: OPEN_WRITE_PREFIX, $lt: `${OPEN_WRITE_PREFIX.slice(0, -1)};` } }), { limit: MARKERS_MAX + 1 }).toArray();
  const time = (v: unknown): bigint | null => (v !== undefined && v !== null ? timeOf(v as Parameters<typeof timeOf>[0]) : null);
  return rows.map(r => ({ id: String(r['_id']), ts: time(r['ts']), ended: time(r['ended']) }));
}

/** The whole seconds of a cluster time (its high half). */
const secondsOf = (t: bigint): bigint => t >> 32n;

/** Milliseconds in a second: the abandonment age is set in milliseconds and a cluster time counts seconds. */
const MS_PER_SECOND = 1000;

/**
 * Whether a marker is taken as abandoned at cluster time `now`: it began (or, ended, ended) more than {@link abandonedWriteMs} before. The two times are the
 * store's own, never a host's wall clock: a writer's clock that stands behind the follower's cannot drop a live marker. A marker with no time was never
 * written whole and is abandoned.
 */
function aged(m: Marker, now: bigint): boolean {
  const at = m.ended ?? m.ts;
  return at === null || secondsOf(now) - secondsOf(at) > BigInt(Math.ceil(abandonedWriteMs() / MS_PER_SECOND));
}

/**
 * The latest time at or below `upTo` that no write request of `spaceId` is half done at, never below `floor` (the index's applied time): the follower's end time
 * for a run (the module docblock). A time that would stand at or below `floor` is answered `floor`: there is nothing to apply until the request ends. `cutBy`: the
 * ids of the markers whose spans cut it (open ones, and ended ones the stream has not certified past). `upTo` must have been read before this call, and is a cluster
 * time (the stream's certified time). Removes the markers no run needs any more: an ended one at or below `floor`, and one {@link aged} at `upTo`. A read that
 * hit {@link MARKERS_MAX} answers `floor`: it cannot know the markers it did not read.
 */
export async function timeWithNoWriteOpen(spaceId: string, upTo: bigint, floor: bigint): Promise<{ at: bigint; cutBy: string[] }> {
  const read = await readMarkers(spaceId);
  const gone = read.filter(m => (m.ended !== null && m.ended <= floor) || aged(m, upTo));
  if (gone.length > 0) {
    await markers(spaceId).deleteMany(asFilter<Document>({ _id: { $in: gone.map(m => m.id) } })).catch(() => undefined);
  }
  if (read.length > MARKERS_MAX) return { at: floor, cutBy: [] };
  const goneIds = new Set(gone.map(m => m.id));
  const live = read.filter(m => !goneIds.has(m.id));
  const cutBy = new Set<string>();
  let at = upTo;
  for (let cut = 0; cut < MAX_CUTS && at > floor; cut++) {
    const holding = live.filter(m => m.ts !== null && m.ts <= at && (m.ended === null || m.ended > at));
    if (holding.length === 0) return { at, cutBy: [...cutBy] };
    for (const m of holding) cutBy.add(m.id);
    at = holding.reduce<bigint>((low, m) => (m.ts! < low ? m.ts! : low), at) - 1n;
  }
  return { at: floor, cutBy: [...cutBy] };
}

/**
 * Remove the markers of `spaceId` a run that returns before it applies anything leaves behind (no index built, a stale one, an unsettled form, RDF off: S15 fix
 * round 3, F5). `floor`: the index's applied time when it has one, `null` otherwise. An ended marker at or below `floor` goes, and so does one {@link aged} at
 * the store's cluster time now (`now`, asked only when a marker is not already gone by the floor): any index built after this stands at a time past it.
 */
export async function sweepMarkers(spaceId: string, floor: bigint | null, now: () => Promise<bigint>): Promise<void> {
  const read = await readMarkers(spaceId);
  if (read.length === 0) return;
  const byFloor = (m: Marker): boolean => floor !== null && m.ended !== null && m.ended <= floor;
  const rest = read.filter(m => !byFloor(m));
  const at = rest.length > 0 ? await now() : 0n;
  const gone = read.filter(m => byFloor(m) || aged(m, at));
  if (gone.length > 0) await markers(spaceId).deleteMany(asFilter<Document>({ _id: { $in: gone.map(m => m.id) } })).catch(() => undefined);
}

/** Whether `err`, or an error it wraps, says its write may still land after the answer (`db/write-timeout.ts` `StoreTimeout.mayStillLand`). */
export function mayStillLand(err: unknown): boolean {
  return errorChain(err).some(e => (e as { mayStillLand?: unknown }).mayStillLand === true);
}

/** The first poll waits this long; each later one twice as long, up to {@link WRITE_POLL_MAX_MS}. */
const WRITE_POLL_MS = 5;
const WRITE_POLL_MAX_MS = 100;
/** How much longer each poll waits than the one before. */
const WRITE_POLL_BACKOFF = 2;

/**
 * Resolve `'ended'` once none of the markers `ids` of `spaceId` is open any more (their requests ended, or the markers were removed), `'timeout'` at `until`
 * (epoch ms), `'lease-lost'` when `renew` (the follower's lease, asked every `renewEveryMs`) says it is. A run for a time that an open write cuts back
 * (`timeWithNoWriteOpen`) waits for those writes once, the ones in flight at the time it must reach: a write takes milliseconds, so a query that arrives during
 * it is answered by the index once it ended. The poll backs off (5 ms, doubling to 100 ms), so a wait reads the markers a few dozen times, not once per 5 ms.
 */
export async function untilWritesEnded(spaceId: string, ids: readonly string[], until: number, renew: () => Promise<boolean>, renewEveryMs: number): Promise<'ended' | 'timeout' | 'lease-lost'> {
  let pause = WRITE_POLL_MS;
  let renewedAt = Date.now();
  for (;;) {
    const open = await markers(spaceId).find(asFilter<Document>({ _id: { $in: ids }, ended: { $exists: false } }), { projection: { _id: 1 }, limit: ids.length }).toArray();
    if (open.length === 0) return 'ended';
    if (Date.now() >= until) return 'timeout';
    if (Date.now() - renewedAt >= renewEveryMs) {
      if (!(await renew())) return 'lease-lost';
      renewedAt = Date.now();
    }
    await new Promise(resolve => setTimeout(resolve, pause));
    pause = Math.min(pause * WRITE_POLL_BACKOFF, WRITE_POLL_MAX_MS);
  }
}
