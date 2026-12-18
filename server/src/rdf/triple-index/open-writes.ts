/**
 * The open-write markers of a space: what makes a write of several commits seen whole by the triple index (Q-961 S15; the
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
 * The unit is the write REQUEST: what a door answers once, however many stamps, commands or write paths it uses (a marker per stamp
 * left a request that runs several stamps, or a path with no stamp, seen in part between them). A request is {@link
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
 * - **A marker that outlives its writer.** A process that dies between the marker and its end leaves it open; one not renewed for {@link abandonedWriteMs}
 *   (twice the longest a write or a held transaction may run, as the journal's rows, `journal.ts`) is taken as abandoned: ignored by the follower, and
 *   removed. Age is the store's cluster time, never a host's wall clock: the writer's and the follower's clocks are never compared.
 * - **A live request taken as dead.** One marker spans a whole request, which may run far past that bound (an RDF import, a SPARQL Update, a large save_bulk): the
 *   process renews the markers of its running requests (`renewed`, a cluster time, by a heartbeat several times within the bound), and a marker is aged by its last
 *   renewal, so a request that runs is never abandoned and a writer that died, which renews nothing, still is. A marker left open on purpose (a write that
 *   may still land, {@link abandonMarker}) is not renewed.
 * - **A live request whose marker was swept anyway.** Renewals late for longer than the bound (an event-loop stall, a store outage; about 68 s with the defaults, or
 *   four slow spaces renewed one after another) let a follower take a running request's marker as dead. The follower may already have applied past it, so the marker
 *   is never written again: the next renewal sees it gone, counts it (`ythril_rdf_index_markers_total{outcome="swept-live"}`), says it once, and the request's next
 *   write in that space is refused with a retryable error ({@link OpenMarkerLost}). Renewing the spaces together keeps one slow space from costing the others' markers.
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
import { rdfIsOn } from '@ythril-network/schema';
import { getConfig } from '../../config/loader.js';
import { rdfIndexMarkersCount } from '../../metrics/rdf-index-write-count.js';
import { holdDeadlineMs, writeTimeoutMs } from '../../db/write-bound.js';
import { log, peerText } from '../../util/log.js';
import { warnOnce, SAY_ONCE_WINDOW_MS } from '../../util/warn-once.js';
import { errorChain } from '../../db/error-chain.js';
import { intervalJob } from '../../util/interval-job.js';
import { inChunks } from '../../util/chunks.js';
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
  const meta = spaces.find(s => s.id === spaceId)?.meta;
  return rdfIsOn(meta) && Boolean(meta?.rdf?.base);
}

const markers = (spaceId: string) => col<Document>(spaceCollection(spaceId, 'rdfState'));

const markerFailed = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/** The markers one read of the store takes: a space's markers are read a page at a time. */
export const MARKER_PAGE = 1_000;

/**
 * The most markers one run reads in all: more than this are open or unswept at once only when the follower stood still for as long as writers overlapped at
 * hundreds a second, and the run then applies nothing (it sweeps what is old enough, and the next run reads fewer).
 */
export const MARKERS_MAX = 100_000;

/** A marker this process wrote and has not ended. */
export interface OpenMarker { readonly spaceId: string; readonly id: string }

/** The label of the heartbeat that renews the markers of the requests this process runs. */
const HEARTBEAT_JOB = 'Open-write marker heartbeat';
/** How many times the heartbeat renews a marker within one abandonment bound: a renewal that is late or lost still leaves three before the marker is abandoned. */
const RENEWALS_PER_BOUND = 4;
/** The shortest pause between two renewals. */
const HEARTBEAT_MIN_MS = 100;

/** The markers this process wrote and neither ended nor abandoned: the ones its heartbeat renews, and when each was written (epoch ms of this process). */
const running = new Map<string, { readonly marker: OpenMarker; readonly since: number; readonly onSwept: (() => void) | undefined }>();

/**
 * The refusal of a write whose request lost its open-write marker while it ran (a follower swept it: the request's renewals were late for longer than the
 * abandonment bound, an event-loop stall or a store outage). The follower may already have applied past the marker, so what the request writes now would
 * be unmarked and could be seen in part: the write is refused, `503` and retryable, and the caller sends the request again as a new one. The marker is never
 * written again.
 */
export class OpenMarkerLost extends Error {
  override readonly name = 'OpenMarkerLost';
  readonly status = 503;
  readonly code = 'write_request_marker_lost';
  readonly retryable = true;
  constructor(readonly spaceId: string) {
    super('This write request lost its place in the space\'s triple index while it ran (the server was stalled or its store was unreachable for too long), so it cannot write more. Send the request again.');
  }
}

/**
 * How long a request's marker is renewed: a request that has not answered after this long is taken as hung (a handler that never reaches `res.end` keeps its
 * marker alive for as long as the process lives, and its space's index stands still for as long). The marker is then no longer renewed, ages out as abandoned
 * ({@link abandonedWriteMs}) and is removed; the request itself is not touched. An hour: far past any import or bulk write the server accepts.
 */
const RENEWAL_CAP_MS = 60 * 60_000;
let renewalCapForTest: number | null = null;

/** Set the renewal cap to `ms` for a spec (`null`: the real one). */
export function setRenewalCapForTest(ms: number | null): void {
  renewalCapForTest = ms;
}

const renewalCapMs = (): number => renewalCapForTest ?? RENEWAL_CAP_MS;

/**
 * Renew every running marker, the spaces together (one space's slow store, up to the write bound, never delays another's renewal past the abandonment bound):
 * `renewed` is a cluster time, and a marker is aged by its last renewal ({@link aged}). A marker already ended is left as it is; one past {@link RENEWAL_CAP_MS} is
 * no longer renewed. A renewal that matched fewer markers than it asked for means a running marker is gone ({@link noteSweptLive}).
 */
async function renewRunningMarkers(): Promise<void> {
  const bySpace = new Map<string, string[]>();
  const now = Date.now();
  for (const [id, { marker: m, since }] of [...running]) {
    if (now - since > renewalCapMs()) {
      running.delete(id);
      markerFailed(`hung ${m.spaceId}`, () => log.warn(`Triple index of space '${peerText(m.spaceId)}': a write request has run for more than ${Math.round(renewalCapMs() / 60_000)} min without answering; its open-write marker is no longer renewed and ages out`));
      continue;
    }
    const ids = bySpace.get(m.spaceId);
    if (ids === undefined) bySpace.set(m.spaceId, [m.id]); else ids.push(m.id);
  }
  if (running.size === 0) heartbeat.stop();
  await Promise.all([...bySpace].map(async ([spaceId, ids]) => {
    try {
      const done = await markers(spaceId).updateMany(asFilter<Document>({ _id: { $in: ids }, ended: { $exists: false } }), [{ $set: { renewed: '$$CLUSTER_TIME' } }]);
      if (done.matchedCount < ids.length) await noteSweptLive(spaceId, ids);
    } catch (err: unknown) {
      markerFailed(`renew ${spaceId}`,
        () => log.warn(`Triple index of space '${peerText(spaceId)}': the open-write markers of its running requests could not be renewed; they are taken as abandoned once old: ${peerText(String(err))}`));
    }
  }));
}

/**
 * Find which of `ids` (markers of `spaceId` this process still runs) a renewal did not match because the marker is GONE, and treat each as swept while live.
 * An ended marker is still there (and its request took it out of {@link running} before it ended it), so only a marker that is neither stored nor ended by its own
 * request was removed by a follower: the request's renewals were late for longer than the abandonment bound. The follower may already have applied past it, so
 * the marker is not written again: it is counted (`ythril_rdf_index_markers_total{outcome="swept-live"}`), said once per window, and its request is told
 * (`onSwept`), which refuses the request's next write in that space.
 */
async function noteSweptLive(spaceId: string, ids: readonly string[]): Promise<void> {
  const stored = new Set((await markers(spaceId).find(asFilter<Document>({ _id: { $in: [...ids] } }), { projection: { _id: 1 }, limit: ids.length }).toArray()).map(r => String(r['_id'])));
  let swept = 0;
  for (const id of ids) {
    const entry = running.get(id);
    if (entry === undefined || stored.has(id)) continue;
    running.delete(id);
    swept++;
    entry.onSwept?.();
  }
  if (running.size === 0) heartbeat.stop();
  if (swept === 0) return;
  rdfIndexMarkersCount.add('swept-live', swept);
  markerFailed(`swept-live ${spaceId}`, () => log.warn(`Triple index of space '${peerText(spaceId)}': ${swept} open-write marker(s) were removed while the request that wrote them still ran (its renewals were late for more than ${Math.round(abandonedWriteMs() / MS_PER_SECOND)} s: a stalled server or an unreachable store); the request's next write in this space is refused, and it must be sent again`));
}

const heartbeat = intervalJob(HEARTBEAT_JOB, () => Math.max(HEARTBEAT_MIN_MS, Math.floor(abandonedWriteMs() / RENEWALS_PER_BOUND)), renewRunningMarkers);

/**
 * Stop the heartbeat for good: the shutdown handler calls it before the drain, so no renewal starts over a closing connection. The markers of requests still
 * finishing are ended by those requests; a marker nobody renews any more is aged like a writer's that died.
 */
export function stopOpenWriteHeartbeat(): void {
  heartbeat.stop();
}

/** Stop renewing `marker`: it ended, or its request failed with a write that may still land and its marker is left to age. */
function stopRenewing(marker: OpenMarker): void {
  running.delete(marker.id);
  if (running.size === 0) heartbeat.stop();
}

/**
 * Leave `marker` open and renew it no more: its request failed with a write that may still land (`mayStillLand`), so the write is still to be seen whole, and the
 * marker is abandoned once it has not been renewed for the bound ({@link abandonedWriteMs}).
 */
export function abandonMarker(marker: OpenMarker): void {
  stopRenewing(marker);
}

/**
 * Write the open-write marker of a write request of `spaceId`: `{ _id: 'open:<uuid>', ts }`, `ts` the store's cluster time at or before the marker's own commit,
 * so before every commit of the request. `null` for a space with RDF off (no index to hold whole). A marker that cannot be written REJECTS: the request is
 * refused unsent, as a journal row that cannot be written refuses its write (`journal.ts`): a write that went on unmarked would be seen in part, and the store
 * that failed the marker fails the write in nearly every such case.
 */
export async function openMarker(spaceId: string, onSwept?: () => void): Promise<OpenMarker | null> {
  if (!rdfOn(spaceId)) return null;
  const id = `${OPEN_WRITE_PREFIX}${randomUUID()}`;
  await markers(spaceId).updateOne(asFilter<Document>({ _id: id }), [{ $set: { ts: '$$CLUSTER_TIME' } }], { upsert: true });
  const marker = { spaceId, id };
  // A request may run past the abandonment bound (an import, a SPARQL Update, a large save_bulk): its marker is renewed for as long as it runs, so it is aged by
  // the last renewal and a writer that died, which renews nothing, still is. `onSwept` is called when a follower removed the marker while the request still ran.
  running.set(id, { marker, since: Date.now(), onSwept });
  heartbeat.start();
  return marker;
}

/**
 * End a marker: its `ended` is a cluster time after every commit of its request. A failure to end it is said once per window; the marker is then taken as
 * abandoned once old ({@link abandonedWriteMs}), which holds the follower back until then and shows no write in part.
 */
export async function endMarker(marker: OpenMarker): Promise<void> {
  stopRenewing(marker);
  await markers(marker.spaceId).updateOne(asFilter<Document>({ _id: marker.id }), [{ $set: { ended: '$$CLUSTER_TIME' } }]).then(() => undefined, (err: unknown) => markerFailed(marker.spaceId,
    () => log.warn(`Triple index of space '${peerText(marker.spaceId)}': a write's open-write marker could not be ended; it is taken as abandoned once old: ${peerText(String(err))}`)));
}

/** A marker as read: its id, the time it was written at, the time its request last renewed it at, and the time the request ended at (`null`: open). */
export interface Marker { id: string; ts: bigint | null; renewed: bigint | null; ended: bigint | null }

/** What {@link readMarkers} read: the markers, and whether they are all of the space's (`false`: {@link MARKERS_MAX} were read and more stand). */
interface MarkersRead { rows: Marker[]; complete: boolean }

/**
 * The markers of `spaceId`, a page of {@link MARKER_PAGE} at a time by `_id`, up to {@link MARKERS_MAX}. A page is one small read, and the markers of a
 * space that was written at 50 requests a second for a minute (3 000, none removable while the writes overlap) are read whole: a read that stopped at one
 * page answered the applied time, and nothing removed those markers either, so the space's index stood still until they were old enough to be abandoned.
 */
async function readMarkers(spaceId: string): Promise<MarkersRead> {
  const time = (v: unknown): bigint | null => (v !== undefined && v !== null ? timeOf(v as Parameters<typeof timeOf>[0]) : null);
  const upper = `${OPEN_WRITE_PREFIX.slice(0, -1)};`;
  const out: Marker[] = [];
  let lower: Document = { $gte: OPEN_WRITE_PREFIX };
  for (;;) {
    const page = await markers(spaceId).find(asFilter<Document>({ _id: { ...lower, $lt: upper } }), { sort: { _id: 1 }, limit: MARKER_PAGE, projection: { ts: 1, renewed: 1, ended: 1 } }).toArray();
    for (const r of page) out.push({ id: String(r['_id']), ts: time(r['ts']), renewed: time(r['renewed']), ended: time(r['ended']) });
    if (page.length < MARKER_PAGE) return { rows: out, complete: true };
    if (out.length >= MARKERS_MAX) return { rows: out, complete: false };
    lower = { $gt: String(page[page.length - 1]!['_id']) };
  }
}

/** An abandoned marker is said once per window per space: a writer that died leaves one, and a flood of them is one piece of news. */
const abandonedSaid = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/**
 * Remove the markers `gone` of `spaceId`, a page of {@link MARKER_PAGE} at a time. A failure is the next run's: the markers are removed again then.
 *
 * A marker that was never ended (`ended` null) was not removed because its request finished: its writer died, never ended it, or its request never answered
 * ({@link RENEWAL_CAP_MS}), and the space's index stood still for as long as it was open. Each one this process removes is counted
 * (`ythril_rdf_index_markers_total{outcome="abandoned"}`, by the deleted count, so a marker another process removed first is its count) and said once per window.
 */
async function removeMarkers(spaceId: string, gone: readonly Marker[]): Promise<void> {
  for (const chunk of inChunks(gone.filter(m => m.ended === null).map(m => m.id), MARKER_PAGE)) {
    const done = await markers(spaceId).deleteMany(asFilter<Document>({ _id: { $in: chunk } })).catch(() => null);
    if (done === null || done.deletedCount === 0) continue;
    rdfIndexMarkersCount.add('abandoned', done.deletedCount);
    abandonedSaid(spaceId, () => log.warn(`Triple index of space '${peerText(spaceId)}': ${done.deletedCount} open-write marker(s) were never ended and were removed as abandoned after ${Math.round(abandonedWriteMs() / MS_PER_SECOND)} s without a renewal (a writer that died, or a request that never answered); the space's index stood still while they were open`));
  }
  for (const chunk of inChunks(gone.filter(m => m.ended !== null).map(m => m.id), MARKER_PAGE)) await markers(spaceId).deleteMany(asFilter<Document>({ _id: { $in: chunk } })).catch(() => undefined);
}

/** The whole seconds of a cluster time (its high half). */
const secondsOf = (t: bigint): bigint => t >> 32n;

/** Milliseconds in a second: the abandonment age is set in milliseconds and a cluster time counts seconds. */
const MS_PER_SECOND = 1000;

/**
 * Whether a marker is taken as abandoned at cluster time `now`: it was last renewed (or, ended, ended; or, never renewed, began) more than {@link abandonedWriteMs} before. The two times are the
 * store's own, never a host's wall clock: a writer's clock that stands behind the follower's cannot drop a live marker. A marker with no time was never
 * written whole and is abandoned.
 */
function aged(m: Marker, now: bigint): boolean {
  const at = m.ended ?? m.renewed ?? m.ts;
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
  const { rows: read, complete } = await readMarkers(spaceId);
  const gone = read.filter(m => (m.ended !== null && m.ended <= floor) || aged(m, upTo));
  if (gone.length > 0) await removeMarkers(spaceId, gone);
  if (!complete) return { at: floor, cutBy: [] };
  const goneIds = new Set(gone.map(m => m.id));
  return cutBelowOpenWrites(read.filter(m => !goneIds.has(m.id)), upTo, floor);
}

/**
 * The pure half of {@link timeWithNoWriteOpen}: the latest time at or below `upTo` that no span of `live` holds, never below `floor`, and the ids of the markers
 * that cut it. A span holds a time when it began at or before it and has not ended by it (open, or `ended` after it). A time a span holds is cut to one below the
 * earliest `ts` among the spans holding it, and cut again until none holds it. A cut that reaches `floor` answers `floor`, and so does a chain of more than
 * {@link MAX_CUTS} cuts (a write begins at most once per commit it takes, so a longer one is a store being written faster than the run reads it: the next run tries again).
 */
export function cutBelowOpenWrites(live: readonly Marker[], upTo: bigint, floor: bigint): { at: bigint; cutBy: string[] } {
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
 * Remove the markers of `spaceId` a run that returns before it applies anything leaves behind (no index built, a stale one, an unsettled form, RDF off). `floor`: the index's applied time when it has one, `null` otherwise. An ended marker at or below `floor` goes, and so does one {@link aged} at
 * the store's cluster time now (`now`, asked only when a marker is not already gone by the floor): any index built after this stands at a time past it.
 */
export async function sweepMarkers(spaceId: string, floor: bigint | null, now: () => Promise<bigint>): Promise<void> {
  const { rows: read } = await readMarkers(spaceId);
  if (read.length === 0) return;
  const byFloor = (m: Marker): boolean => floor !== null && m.ended !== null && m.ended <= floor;
  const rest = read.filter(m => !byFloor(m));
  const at = rest.length > 0 ? await now() : 0n;
  const gone = read.filter(m => byFloor(m) || aged(m, at));
  if (gone.length > 0) await removeMarkers(spaceId, gone);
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
