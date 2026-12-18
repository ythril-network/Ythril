/**
 * This process's change stream over every space's record collections: the commit order the triple index follows, and the barrier's "has the stream read
 * past this time" (Q-961 S15; the barrier design's option C, build plan round 1; owner decision on Q-961: the index follows the database's change stream,
 * a write's acknowledgement does not wait for its index apply, a server down longer than the oplog window rebuilds).
 *
 * ## The questions it answers
 *
 *  - "Which records of a space changed after `A` and up to `S`, every event of every commit time up to `S` included?" ({@link CommitStream.feed}, a
 *    {@link CommitFeed}; {@link replayChanges} reads them again from the store's history when the feed does not reach back to `A`).
 *  - "Has the stream read past the read time `T_q`?" ({@link CommitStream.untilCertified}): a barrier read in an explicit session gives `T_q` (its
 *    `operationTime`, at or after the commit time of every write acknowledged before it: the probe spec's case 2). The stream certifies `T_q` once its
 *    resume position stands past it, or it delivered a tick at or after it. An idle store is made to move past it by a tick write ({@link TICK_COLLECTION}:
 *    one instance-wide collection, which the stream delivers: the tick is one oplog entry of its own, so the stream has handed over every event before and at
 *    it, and a read time that stands at the tick is certified without a second one). A tick is no write of any space's collection, so what the star path
 *    holds between two queries is kept, and a read-only run on an idle store waits for the stream once, not per query.
 *  - "Which spaces have commits the follower has not applied?" The stream wakes the follower (`follow.ts`) for every space whose events it read.
 *
 * ## How
 *
 * One stream per process, opened at a time read just before (`startAtOperationTime`, inclusive), over the insert, update, replace and delete events of the
 * six record collections of every space, and the drops and renames of any collection. Events go into the feed in commit order; the stream's position (the
 * resume token's cluster time, read after every event) moves {@link CommitStream.position}. A drop or rename of a space's record collection marks that
 * space's index stale (a restore or a rename replaced its records in a way no event names) and forgets what the feed held of it. A stream that fails (the
 * history it resumes from is gone, the client closed) is opened again from now, with a new feed: every space's next apply then replays its own history from
 * its stored applied time, and a space whose history is gone is marked stale and rebuilt.
 *
 * ## What it prevents
 *
 *  - **A write path that reports the wrong thing (root-cause classes C1 to C4 of the design).** No write path reports anything: the store's commit order
 *    is the one source, for this process's writes, another process's, a restore's and a shell's alike.
 *  - **A transaction shown in part.** The feed's certified time is one tick below the stream's position, so no batch ends inside a commit time
 *    (`commit-feed.ts`).
 *  - **A barrier held by a quiet store.** A wait for a time the stream has not passed writes one tick after {@link TICK_AFTER_MS}, shared by every waiter.
 *  - **A feed that grows for a space nothing applies to.** An event of a space with no index to follow (RDF off, a space the configuration no longer has) is
 *    not kept: the feed learns that it lost track up to its time (`commit-feed.ts` `forgetUpTo`).
 *  - **A stream that outlives the client.** `stopCommitStream` is called by the shutdown before the database closes (`shutdown.ts`), and no later call opens another.
 */
import { Timestamp, type ChangeStream, type ChangeStreamDocument, type MongoClient } from 'mongodb';
import { getDb, getMongo, isCurrentClient, col, asFilter, asUpdate } from '../../db/mongo.js';
import { inReadSession } from '../../db/bounded-transaction.js';
import { parseSpaceCollection, spaceCollection, SPACE_COLLECTIONS } from '../../db/space-collection.js';
import { timeOf, timestampOf } from './cluster-time.js';
import { OPEN_WRITE_PREFIX, rdfOn } from './open-writes.js';
import { log, peerText } from '../../util/log.js';
import { warnOnce, SAY_ONCE_WINDOW_MS } from '../../util/warn-once.js';
import { rdfIndexStreamRestartsCount } from '../../metrics/rdf-index-write-count.js';
import { isShuttingDown } from '../../lifecycle.js';
import { RDF_KIND_COLLECTIONS } from '../rdf-kind-collections.js';
import type { RdfRecordKind } from '../record-triples.js';
import { CommitFeed, certifiedBelow } from './commit-feed.js';

/** How long a getMore of the stream waits for an event before it answers with its position. */
const AWAIT_MS = 100;
/** How long a wait for a time the stream has not passed lasts before it writes a tick. */
export const TICK_AFTER_MS = 20;
/** The most record keys a replay reads before it gives up and the index is rebuilt instead. */
const REPLAY_KEYS_MAX = 100_000;
/**
 * The longest a replay reads the store's history: one object, so a spec shortens it (`replayBudget.ms`). A replay that does not reach its end within it gives
 * up as {@link ReplayRefusal} `too-slow`, and the index is rebuilt.
 */
export const replayBudget = { ms: 30_000 };
/**
 * The one collection the tick writes: instance-wide, so a wait for a space that is deleted or renamed meanwhile leaves no collection of it behind. The
 * stream delivers its events (and so certifies their time, {@link CommitStream.certified}); no space's collection is written, so what the star path holds
 * between two queries (`star/verdict-mirror.ts`) is not dropped by it.
 */
export const TICK_COLLECTION = 'ythril_commit_ticks';

/** Where a resume token's cluster time ends in its `_data` hex: the type byte's two characters, then the time's 8 bytes as sixteen. */
const TOKEN_TIME_HEX_END = 18;
/** The type byte of a resume token's first component, a timestamp, in hex. */
const TOKEN_TIME_TYPE_HEX = '82';

/** A resume token's cluster time: the first component of its `_data` key string (the type byte 0x82, then 8 bytes big-endian); `null` when unreadable. */
export function tokenTime(token: unknown): bigint | null {
  const hex = (token as { _data?: unknown } | null)?._data;
  if (typeof hex !== 'string' || hex.length < TOKEN_TIME_HEX_END || !hex.startsWith(TOKEN_TIME_TYPE_HEX)) return null;
  return BigInt(`0x${hex.slice(TOKEN_TIME_TYPE_HEX.length, TOKEN_TIME_HEX_END)}`);
}

/** A space's `rdf_state` collection, where its open-write markers are. */
const MARKER_COLLECTION = new RegExp(`^[^_]+_${SPACE_COLLECTIONS.rdfState}$`);

/** The record kind of each record collection's suffix. */
const KIND_OF_SUFFIX: ReadonlyMap<string, RdfRecordKind> = new Map(RDF_KIND_COLLECTIONS.map(({ kind, collection }) => [SPACE_COLLECTIONS[collection], kind]));
/** A space's record collection, by name: `<space>_<suffix>` (a space id holds no `_`). */
const RECORD_COLLECTION = new RegExp(`^[^_]+_(${[...KIND_OF_SUFFIX.keys()].map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`);

/** Every collection the commit stream reads: a record collection, a space's state row (its open-write markers), and the tick's. */
const STREAM_COLLECTIONS = new RegExp(`^(?:${RECORD_COLLECTION.source.slice(1, -1)}|${MARKER_COLLECTION.source.slice(1, -1)}|${TICK_COLLECTION})$`);

/** The space and record key (`<kind>:<id>`) an event's collection and document key name, or `null` for a collection of no record. */
function recordOf(collection: string, id: unknown): { spaceId: string; key: string } | null {
  const parsed = parseSpaceCollection(collection);
  if (parsed === null) return null;
  const kind = KIND_OF_SUFFIX.get(parsed.suffix);
  return kind === undefined ? null : { spaceId: parsed.spaceId, key: `${kind}:${String(id)}` };
}

/** The space whose record collection `collection` is, or `null`. */
function spaceOfRecordCollection(collection: string | undefined): string | null {
  if (collection === undefined) return null;
  const parsed = parseSpaceCollection(collection);
  return parsed !== null && KIND_OF_SUFFIX.has(parsed.suffix) ? parsed.spaceId : null;
}

/** A cluster time read now: the `operationTime` of one read in an explicit session (at or after every write acknowledged before it). */
export async function clusterTimeNow(): Promise<bigint> {
  return inReadSession(async (session) => {
    await getDb().command({ ping: 1 }, { session });
    const at = session.operationTime;
    if (!(at instanceof Timestamp)) throw new Error('the store answered no operation time: the triple index follows a replica set\'s change stream');
    return timeOf(at);
  });
}

const streamFailed = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/** What the stream does with a space: wake its follower, and mark its index stale (both registered by `follow.ts`, so this module writes no index). */
interface CommitStreamHooks { wake: (spaceId: string) => void; replaced: (spaceId: string) => void }

/** One change stream of this process and what it read (the module docblock). */
export class CommitStream {
  readonly feed: CommitFeed;
  /** The resume position's cluster time: every event of a commit time below it was read. */
  position: bigint;
  private stream: ChangeStream | null = null;
  private stopped = false;
  private readonly waiters = new Set<{ at: bigint; resolve: (ok: boolean) => void }>();
  /** The spaces that hold events the follower has not applied, and the oldest event each was last woken for ({@link CommitStream.wakeCertified}). */
  private readonly pending = new Set<string>();
  private readonly wokenFor = new Map<string, bigint>();
  /** The spaces a write ended its open-write marker of (`open-writes.ts`), and the time of the removal: the follower, cut back by the marker, runs again once the stream certified it. */
  private readonly markerRemoved = new Map<string, bigint>();
  /** The commit time of the last tick the stream delivered (the tick is one oplog entry of its own, so the stream has read every event before and at it). */
  private ticked = 0n;
  private ticking: Promise<void> | null = null;
  /** The loop's end: resolves when the stream stopped (stopped, failed, or the client closed). */
  readonly ended: Promise<void>;

  private constructor(readonly client: MongoClient, readonly startedAt: bigint, private readonly hooks: CommitStreamHooks) {
    this.feed = new CommitFeed(startedAt - 1n);
    this.position = startedAt;
    this.ended = this.loop();
  }

  /** Open a stream at a time read now. */
  static async open(hooks: CommitStreamHooks): Promise<CommitStream> {
    const startedAt = await clusterTimeNow();
    return new CommitStream(getMongo(), startedAt, hooks);
  }

  /**
   * The last commit time every event of which the stream has read: one below the position (the position's own time may be cut inside a transaction), or
   * the time of the last tick it delivered (a tick is one oplog entry of no transaction, so everything up to it was handed over before it).
   */
  get certified(): bigint {
    const below = certifiedBelow(this.position);
    return this.ticked > below ? this.ticked : below;
  }

  /** Whether the stream still runs over the client the process uses now. */
  get live(): boolean { return !this.stopped && isCurrentClient(this.client); }

  private async loop(): Promise<void> {
    try {
      this.stream = getDb().watch([
        // ONE branch for every collection the stream reads (the records', the tick, and the space's state row where an open-write marker ends, `take` tells
        // them apart), then the drops: with the tick and the marker as branches of their own (a literal `ns.coll`, and a `documentKey._id` regex) a stream
        // beside another database's 100 000 oplog entries a second never advanced its position, and no read was certified (Q-961 rule 3, probe in the commit).
        { $match: { $or: [
          { operationType: { $in: ['insert', 'update', 'replace', 'delete'] }, 'ns.coll': { $regex: STREAM_COLLECTIONS.source } },
          { operationType: { $in: ['drop', 'rename', 'dropDatabase', 'invalidate'] } },
        ] } },
        { $project: { operationType: 1, ns: 1, to: 1, documentKey: 1, clusterTime: 1 } },
      ], { startAtOperationTime: timestampOf(this.startedAt), maxAwaitTimeMS: AWAIT_MS });
      while (!this.stopped && !isShuttingDown() && isCurrentClient(this.client)) {
        const ev = await this.stream.tryNext() as (ChangeStreamDocument & { clusterTime?: Timestamp; to?: { coll?: string } }) | null;
        if (ev !== null) this.take(ev);
        const at = tokenTime(this.stream.resumeToken);
        if (at !== null && at > this.position) this.position = at;
        if (ev === null || this.stream.bufferedCount() === 0) {
          this.settleWaiters();
          this.wakeCertified();
        }
        if (ev !== null && (ev.operationType === 'invalidate' || ev.operationType === 'dropDatabase')) break;
      }
    } catch (err) {
      if (!this.stopped && !isShuttingDown() && isCurrentClient(this.client)) {
        streamFailed('stream', () => log.warn(`Triple index: the change stream stopped; it is opened again and each space replays its history: ${peerText(String(err))}`));
      }
    } finally {
      this.stopped = true;
      for (const w of this.waiters) w.resolve(false);
      this.waiters.clear();
      await this.stream?.close().catch(() => undefined);
    }
  }

  /**
   * Wake the follower of each space whose oldest unapplied event the stream has now certified (S15). A wake at the event itself finds nothing to apply: the
   * stream's position stands AT the event's commit time, and a batch ends one tick below it (`certifiedBelow`), so the event is certified only once the position
   * moves on (the next event, or an idle getMore's position). Once per oldest event: a follower that did not apply it (held, another process's lease, a failed
   * run) is run again by the next commit or the barrier's catch-up, never by a spin of this loop.
   */
  private wakeCertified(): void {
    const certified = this.certified;
    for (const spaceId of this.pending) {
      const oldest = this.feed.oldestPending(spaceId);
      if (oldest === null) { this.pending.delete(spaceId); this.wokenFor.delete(spaceId); continue; }
      if (oldest > certified || this.wokenFor.get(spaceId) === oldest) continue;
      this.wokenFor.set(spaceId, oldest);
      (hooksOf ?? this.hooks).wake(spaceId);
    }
    // A write that ended its open-write marker: the follower, cut back by the marker, applies the write's commits now.
    for (const [spaceId, removedAt] of this.markerRemoved) {
      if (removedAt > certified) continue;
      this.markerRemoved.delete(spaceId);
      (hooksOf ?? this.hooks).wake(spaceId);
    }
  }

  private take(ev: ChangeStreamDocument & { clusterTime?: Timestamp; to?: { coll?: string } }): void {
    const time = ev.clusterTime instanceof Timestamp ? timeOf(ev.clusterTime) : this.position;
    const coll = 'ns' in ev ? (ev.ns as { coll?: string }).coll : undefined;
    if (ev.operationType === 'drop' || ev.operationType === 'rename') {
      for (const spaceId of new Set([spaceOfRecordCollection(coll), spaceOfRecordCollection(ev.to?.coll)])) {
        if (spaceId === null) continue;
        this.feed.forgetUpTo(spaceId, time);
        (hooksOf ?? this.hooks).replaced(spaceId);
      }
      return;
    }
    if (coll === undefined || !('documentKey' in ev)) return;
    const key = (ev.documentKey as { _id?: unknown })._id;
    // The tick is one oplog entry of its own: the stream has handed over every event before it and at it.
    if (coll === TICK_COLLECTION) { if (time > this.ticked) this.ticked = time; return; }
    if (ev.operationType === 'update' && typeof key === 'string' && key.startsWith(OPEN_WRITE_PREFIX)) {
      const spaceId = parseSpaceCollection(coll)?.spaceId;
      if (spaceId !== undefined) this.markerRemoved.set(spaceId, time);
      return;
    }
    const record = recordOf(coll, key);
    if (record === null) return;
    // A space with no index to follow (RDF off, or a space the configuration no longer has) keeps no event: its feed only learns that it lost track up to
    // this time, so an index started later replays from the store's history (`commit-feed.ts` `forgetUpTo`).
    if (!rdfOn(record.spaceId)) { this.feed.forgetUpTo(record.spaceId, time); return; }
    this.feed.noteEvent(record.spaceId, time, record.key);
    this.pending.add(record.spaceId);
  }

  private settleWaiters(): void {
    const certified = this.certified;
    for (const w of this.waiters) if (certified >= w.at) { this.waiters.delete(w); w.resolve(true); }
  }

  /**
   * Resolve true once the stream has read every event of a commit time at or before `at`, false at `until` (epoch ms) or when the stream stops. A wait
   * not answered within {@link TICK_AFTER_MS} writes a tick into {@link TICK_COLLECTION}, so an idle store moves the stream past `at`.
   */
  untilCertified(at: bigint, until: number): Promise<boolean> {
    if (this.certified >= at) return Promise.resolve(true);
    if (this.stopped) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const waiter = { at, resolve: (ok: boolean) => { clearTimeout(timer); clearTimeout(tick); resolve(ok); } };
      const timer = setTimeout(() => { if (this.waiters.delete(waiter)) resolve(false); }, Math.max(0, until - Date.now()));
      const tick = setTimeout(() => { if (this.waiters.has(waiter)) this.tick(); }, TICK_AFTER_MS);
      timer.unref();
      tick.unref();
      this.waiters.add(waiter);
    });
  }

  /** One tick at a time per process: an upsert of `{_id: 'tick'}` in {@link TICK_COLLECTION}, which the stream delivers (and so certifies up to). */
  private tick(): void {
    if (this.ticking !== null) return;
    this.ticking = col<{ _id: string; n?: number }>(TICK_COLLECTION)
      .updateOne(asFilter<{ _id: string; n?: number }>({ _id: 'tick' }), asUpdate<{ _id: string; n?: number }>({ $inc: { n: 1 } }), { upsert: true })
      .then(() => undefined, () => undefined)
      .finally(() => { this.ticking = null; });
  }

  /** Stop the stream: its loop ends at its next getMore, every waiter answers false. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.stream?.close().catch(() => undefined);
    await this.ended;
  }
}

let current: CommitStream | null = null;
let opening: Promise<CommitStream> | null = null;
let hooksOf: CommitStreamHooks | null = null;

/** Register what the stream does with a space (`follow.ts`, once at the application's start). */
export function commitStreamHooks(hooks: CommitStreamHooks): void { hooksOf = hooks; }

/**
 * This process's stream, opened (or opened again over the current client) when it does not run; `null` when no follower is registered (a process that
 * follows no index answers every barrier from the records).
 */
export async function commitStream(): Promise<CommitStream | null> {
  if (current !== null && current.live) return current;
  // A shutdown stopped the stream (`stopCommitStream`): a late wake or verdict does not open another under the closing client.
  if (isShuttingDown() && current === null && opening === null) return null;
  if (opening === null) {
    // A process with no follower registered (a store without the application) still reads the stream when a follower run or a verdict asks: it only
    // wakes no follower and marks nothing stale by itself.
    const hooks = hooksOf ?? { wake: () => undefined, replaced: () => undefined };
    // A stream that stopped by itself (a failure, a client replaced) is still held here: opening over it is a restart, and a flapping stream is a rate to read.
    const restarting = current !== null;
    opening = CommitStream.open(hooks).then((s) => { if (restarting) rdfIndexStreamRestartsCount.add(); current = s; return s; }).finally(() => { opening = null; });
  }
  return opening;
}

/** Stop this process's stream and open a new one from now (a restart of the follower, for the specs). */
export async function restartCommitStream(): Promise<void> {
  const was = current;
  current = null;
  await was?.stop();
  await commitStream();
}

/** Stop this process's stream (the shutdown, before the database closes). */
export async function stopCommitStream(): Promise<void> {
  const was = current;
  current = null;
  await was?.stop();
}

/** Forget what this process's stream holds of `spaceId` (a deleted space). */
export function forgetCommitFeedOf(spaceId: string): void {
  current?.feed.forget(spaceId);
}

/** Why a replay gave up: its history is gone, a collection of the space was replaced, it named too many records, or it did not reach its end in time. */
type ReplayRefusal = 'history-lost' | 'replaced' | 'too-many' | 'too-slow';

/**
 * The record keys of `spaceId` that changed in `(after, upTo]`, read from the store's history with a stream of the space's record collections opened at
 * `after + 1`, or why not. `upTo` must be a time the process's stream certified (so the history holds an entry after it).
 */
export async function replayChanges(spaceId: string, after: bigint, upTo: bigint): Promise<string[] | ReplayRefusal> {
  const collections = RDF_KIND_COLLECTIONS.map(({ collection }) => spaceCollection(spaceId, collection));
  const keys = new Set<string>();
  let stream: ChangeStream | null = null;
  try {
    // The tick is read too: `upTo` may be the time of a tick the process's stream delivered ({@link CommitStream.certified}), and a replay that stood one tick
    // below it would wait for an oplog entry after it (an idle store writes one every ten seconds).
    // One branch, as the process's stream has (`loop`): the tick's own branch left a stream beside another database's traffic without a position. The tick's
    // drop or rename is told from a record collection's below.
    stream = getDb().watch([{ $match: { 'ns.coll': { $in: [...collections, TICK_COLLECTION] }, operationType: { $in: ['insert', 'update', 'replace', 'delete', 'drop', 'rename'] } } },
    { $project: { operationType: 1, ns: 1, documentKey: 1, clusterTime: 1 } }], { startAtOperationTime: timestampOf(after + 1n), maxAwaitTimeMS: AWAIT_MS });
    const until = Date.now() + replayBudget.ms;
    let ticked = 0n;
    for (;;) {
      const ev = await stream.tryNext() as (ChangeStreamDocument & { clusterTime?: Timestamp }) | null;
      if (ev !== null) {
        const time = ev.clusterTime instanceof Timestamp ? timeOf(ev.clusterTime) : 0n;
        if (time > upTo) break;
        const coll = 'ns' in ev ? (ev.ns as { coll?: string }).coll : undefined;
        if ((ev.operationType === 'drop' || ev.operationType === 'rename') && coll !== TICK_COLLECTION) return 'replaced';
        if (coll === TICK_COLLECTION) ticked = time > ticked ? time : ticked;
        const record = coll !== undefined && coll !== TICK_COLLECTION && 'documentKey' in ev ? recordOf(coll, (ev.documentKey as { _id?: unknown })._id) : null;
        if (record !== null && time > after) keys.add(record.key);
        if (keys.size > REPLAY_KEYS_MAX) return 'too-many';
      }
      const at = tokenTime(stream.resumeToken);
      const readTo = at === null ? ticked : (ticked > certifiedBelow(at) ? ticked : certifiedBelow(at));
      if (readTo >= upTo && (at !== null || ticked > 0n) && (ev === null || stream.bufferedCount() === 0)) break;
      // Not a throw: a replay that never reaches its end (a long downtime under heavy writes elsewhere) would be tried again by every run, each for its whole
      // budget, and the index would never be marked stale. It is refused as every other replay that cannot answer is, and the upkeep rebuilds.
      if (Date.now() > until) return 'too-slow';
    }
    return [...keys];
  } catch (err) {
    if (isHistoryLost(err)) return 'history-lost';
    throw err;
  } finally {
    await stream?.close().catch(() => undefined);
  }
}

/** The store's error code for a change stream whose resume point the oplog no longer holds (`ChangeStreamHistoryLost`). */
const CHANGE_STREAM_HISTORY_LOST = 286;

/** The store's answer that a stream cannot start where it was asked: the oplog no longer holds that time (ChangeStreamHistoryLost). */
function isHistoryLost(err: unknown): boolean {
  const e = err as { code?: unknown; codeName?: unknown; message?: unknown } | null;
  return e?.code === CHANGE_STREAM_HISTORY_LOST || e?.codeName === 'ChangeStreamHistoryLost' || (typeof e?.message === 'string' && /resume point may no longer be in the oplog|ChangeStreamHistoryLost/i.test(e.message));
}
