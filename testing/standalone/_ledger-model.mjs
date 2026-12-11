/**
 * The model of the triple index's change-stream follower and its barrier (Q-961 S15; the barrier design's option C), and the oracle every verdict is held
 * to. `the-in-flight-ledger-passes-no-answer-that-shows-a-write-in-part-under-random-interleavings.test.js` plays random sequences of its steps.
 *
 * ## What is modelled
 *
 * One space of {@link KEYS} records. Every write is a commit at one cluster time of one to three records (a transaction when more than one), acknowledged at
 * a later step. A SPLIT write (an unordered `bulkWrite`, an `insertMany`: several commits, one per record, outside a transaction) is its own run of steps: its
 * start writes an open-write marker (`open-writes.ts`), each part is one commit, its end removes the marker, and only then is it acknowledged. The store's
 * oplog holds the commits in time order beside entries of no record of the space (`noise`: another collection, the index's own apply commits) and the
 * follower's ticks (`tick`: an event the stream delivers, whose own time it certifies). Up to two processes each run a change stream over the oplog, which
 * hands over events in chunks that may end inside a commit time (case 1 of the probe spec: a resume position inside a transaction is at its commit time, not
 * past it). The process holding the lease applies: `prepare` reads the stored applied time `A`, takes the keys of the events in `(A, S]` from its feed
 * (`commit-feed.ts`, the real module) or, when the feed does not reach back to `A`, from the oplog (a replay; a replay below the oplog's oldest entry marks
 * the index stale), and reads their forms at a snapshot of `S`; `S` is the stream's certified time, cut back to a time no marker is open at (`cleanBelow`:
 * the markers whose span holds `S`, each cutting `S` to just below the time it was written at; `open-writes.ts`). `commit` applies the forms in chunks of two (a chunk
 * is one transaction: every chunk but the last leaves the index `catching-up` and `A` where it was, the last writes `A = S` and `ready`), each only while the
 * stored `A` is still in `[A_read, S)` and the index is still the build the run read, raising the counter `W`. A run that finds no key changed, a `ready`
 * index and a feed that holds every event after `A` applies nothing (the barrier passes on the feed). A barrier read takes `T_q` (the latest time) and the
 * state; its verdict (at a later step, after waits) re-reads the state and passes when the feed says the space is quiet between the state's `A` and `T_q`
 * (`CommitFeed.quietBetween`, real) at the stream's certified time. Other steps: a restart of a process (a new stream from the latest time, a new feed), a
 * lease handoff, a swap by another process (a build that reads the records from a start time on and swaps in with `A` = its start), a loss of oplog history, a
 * rebuild of a stale index, and the journal part of a run (`journal`).
 *
 * ## The oracle
 *
 * A verdict that passes at counter `W` lets an answer read the index at `W`. It must equal the records at one time `u` at or after every commit acknowledged
 * before the barrier read, where `u` stands in no split write's span (from its first commit to its last): then every acknowledged write is in it, and every
 * write, a transaction or a split one, is in it whole or not at all.
 *
 * ## Variants (negative controls the checker must catch)
 *
 * Each variant is the behaviour of the code before the S15 fix round named for it; the checker catches each, by a verdict that shows a write in part
 * (`violations`) or, where the fault is a barrier that never passes again, by a tail whose verdict is refused (`dead`).
 *
 *  - `cutInside`: a batch ends at the last event read, not below the stream position (a transaction cut across batches).
 *  - `formsNow`: the forms are read now, not at the snapshot of the batch's end time.
 *  - `earlyReadTime`: the barrier's read time is taken before the last acknowledged write.
 *  - `swapReady`: a swap sets the index `ready` at once, before the follower's first apply (the fill read each record at its own time after the start).
 *  - `earlyApply`: the first apply after a swap ends below the time the fill ended by (`readyAfter`): a commit the fill read in part (one record before it, another
 *    after) is then in the index in part, whatever the apply re-reads.
 *  - `noMarkers`: `S` is not cut back for an open split write: the index holds the commits of a split write that has not ended in part (F9).
 *  - `noBuildCheck`: an apply prepared under one build lands on the next (a swap came between its read and its commit) and marks it `ready` (F2, F8).
 *  - `chunkReady`: a chunk but the last leaves the index `ready` with `A` unmoved: a read that took its time before a commit finds the index holding the commit
 *    in part (F8).
 *  - `chunkForgets`: a chunk but the last leaves no mark of its run's end time: the run is cut (a lease handoff) and the next holder, whose stream stands
 *    behind, applies a range that ends below the chunk's commit and marks the index `ready` over it, held in part (the S15 fix round 2; `two` seed 25351).
 *  - `journalNow`: the journal part of a run writes the forms of the records its rows name, read now, and moves no `A` (unproven item 3).
 *  - `emptyKeepsA`: a run that replayed the store's history and found no change applies nothing, so `A` never moves past a feed that started after it and the
 *    barrier never passes again (F1; caught by the tail).
 *  - `eventCertifies`: an event certifies its own commit time at once, also inside a transaction whose other events are still to come (F5's tick, taken too far).
 *
 * The S15 fix round 3 (second barrier review) added, in the `request` mix (a write request of several stages under one marker; `STEPS.splitStart`):
 *
 *  - `stageMarkers`: each stage of a request has its own marker, ended with the stage and written again for the next (F1: `withLandingStamp` opened one per stamp).
 *  - `unmarkedWrite`: some requests write no marker at all (F2: a write path with no stamp, `retyped-entity-edges.ts`).
 *  - `failOpenGoesOn`: a marker that cannot be written lets the request go on unmarked (the unproven item; the code now refuses the request).
 *  - `forgetDrops`: the feed's `forget` deletes its entry and, on an empty list, sets nothing, so `knownFrom` falls back (F3).
 *  - `wallClockExpiry`: a live marker whose writer's wall clock is behind the follower's is taken as abandoned (the clock-skew item).
 *  - `markersFirst`: the markers are read before `S`, not after it (the live-read order of `open-writes.ts`).
 *  - `sweepEarly`: the follower removes any ended marker, not only the ones at or below the applied time (F5's sweep, taken too far).
 *  - `noBuildCheck` now drops the build check alone, and `noReadyAfterGuard` the `readyAfter` guard alone: a fill that ended before its swap (`buildEnd`) is the
 *    history only the build check refuses (F6's family: the build check has a control of its own).
 *
 * The S15 fix round 4 (third review) gave the `request` mix markers that age (`ageBound`: a marker is abandoned once older than the bound at its last renewal or its
 * end), a request that outlives the bound (`pause`), a client that disconnects (`disconnect`) and a write that may still land after its request failed
 * (`failRequest`, then `landLate`: the request is never acknowledged, its marker stays open and is no longer renewed):
 *
 *  - `noHeartbeat`: a marker is aged by the time it was written at, never renewed, so a request that runs past the bound loses its marker mid-write (R2).
 *  - `endOnClose`: the client's disconnect ends the request's marker, and the handler's later writes are outside every marker (R1).
 *  - `endsOnFailure`: a request whose write may still land ends its marker with the request, and the write commits after it (R3).
 *
 * A writer that dies is a request that failed and never lands: no model write waits for its marker, which ages out, and a dead writer's partial write is partial in
 * the store itself, so no oracle could hold it whole. A live marker is never judged dead (`wallClockExpiry`, `noHeartbeat`), and the specs of `open-writes.ts` hold
 * the abandonment of a marker whose writer died.
 */
import { CommitFeed, certifiedBelow } from '../../server/dist/rdf/triple-index/commit-feed.js';

export const KEYS = ['r0', 'r1', 'r2', 'r3', 'r4'];
const SPACE = 's';
/** The records one chunk of an apply holds (the real follower's is 500; two makes a commit of three records cross a chunk). */
const CHUNK = 2;

/** A small deterministic generator (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A fresh world: a space whose index stands whole at time 1. `processes`: 1 or 2. */
export function newWorld({ processes = 1, variant = {}, config = {}, aux = () => 0.99 } = {}) {
  const w = {
    variant, config, aux, t: 1n, values: 0,
    history: new Map(KEYS.map(k => [k, [{ time: 0n, value: null }]])),
    oplog: [], oldest: 0n, commits: [],
    index: { A: 1n, W: 1, buildId: 1, status: 'ready', rows: new Map(), readyAfter: 0n },
    byCounter: new Map(), procs: [], lease: 0, build: null,
    markers: [], splits: [],
    verdicts: { passed: 0, refused: 0 }, violations: [], log: [],
  };
  w.byCounter.set(1, new Map());
  for (let i = 0; i < processes; i++) w.procs.push(newProcess(w, i));
  return w;
}

function newProcess(w, id) {
  // A stream opened at the latest time L (`startAtOperationTime`, inclusive): the feed is whole after L - 1.
  return { id, cursor: w.oplog.findIndex(e => e.time >= w.t) === -1 ? w.oplog.length : w.oplog.findIndex(e => e.time >= w.t), within: 0,
    position: w.t, ticked: 0n, feed: new CommitFeed(w.t - 1n), pending: null, queries: [], lastEvent: 0n };
}

/** The value of `key` at time `u`. */
export const valueAt = (w, key, u) => { let v = null; for (const h of w.history.get(key)) if (h.time <= u) v = h.value; return v; };

function append(w, entry) { w.oplog.push(entry); }

/** A marker of split write `id`, written at `time`; `skewed`: its writer's wall clock stands behind the follower's by more than the abandonment bound. */
function newMarker(w, id, time) {
  return { id, ts: time, insertTime: time, closedAt: null, renewed: time, skewed: w.config.skewed > 0 && w.aux() < w.config.skewed };
}

/** The marker of split `s` that is open now (`splitPart` under `stageMarkers` closes it and writes another). */
function openMarkerOf(w, s) { return w.markers.find(m => m.id === s.id && m.closedAt === null); }

/** The last commit time every event of which process `p`'s stream has read: one below its position, or the time of the last tick it read (a tick is no part of a transaction). */
const certifiedOf = (p) => (p.ticked > certifiedBelow(p.position) ? p.ticked : certifiedBelow(p.position));

/** Whether `u` stands inside a split write's span: from its first commit up to its last (up to ever, while it has not ended). */
function insideSplit(w, u) {
  return w.splits.some(s => s.first !== null && s.first <= u && (!s.ended || u < s.last));
}

/**
 * The latest time at or below `s` that no open-write marker is open at (`open-writes.ts` `timeWithNoWriteOpen`): a marker whose span holds `s` cuts `s` to
 * just below the time it was written at, and the cut time is tested again.
 */
function cleanBelow(w, s, markers = w.markers) {
  // `wallClockExpiry`: a live marker whose writer's wall clock stands behind the follower's by more than the abandonment bound is taken as abandoned (the code
  // before the round compared two hosts' clocks); the code now ages a marker by the store's cluster time, which a live write in the model never outlasts.
  const unskewed = w.variant.wallClockExpiry ? markers.filter(m => !m.skewed) : markers;
  const upTo = s;
  const live = unskewed.filter(m => !agedAt(w, m, upTo));
  for (let i = 0; i < 16; i++) {
    const open = live.filter(m => m.insertTime <= s && (m.closedAt === null || m.closedAt > s));
    if (open.length === 0) return s;
    s = open.reduce((least, m) => (m.ts < least ? m.ts : least), open[0].ts) - 1n;
  }
  return 0n;
}

/**
 * Whether marker `m` is taken as abandoned at the stream's certified time `s` (`open-writes.ts` `aged`): older than the bound at its last renewal, or at its end.
 * The marker of a request that runs is renewed all along by its heartbeat (`open-writes.ts`), so a live request's marker never ages; `noHeartbeat` is the code before
 * the round, which aged a marker by the time it was written at. The marker of a request that failed with a write that may still land is no longer renewed.
 */
function agedAt(w, m, s) {
  const bound = w.config.ageBound ?? 0n;
  if (bound === 0n) return false;
  const running = m.closedAt === null && !w.splits[m.id]?.failed;
  if (running && !w.variant.noHeartbeat) return false;
  return s - (m.closedAt ?? m.renewed) > bound;
}

/** A commit's acknowledgement: a commit of a split write is acknowledged with its whole write, after the write ended; a write of a request that failed is never acknowledged. */
function ackable(w, c) { return !c.acked && (c.split === undefined || (w.splits[c.split].ended && !w.splits[c.split].failed)); }

/** The steps a sequence is made of, each `(w, rnd) => void`. */
export const STEPS = {
  write(w, rnd) {
    const n = 1 + Math.floor(rnd() * 3);
    const keys = [...new Set(Array.from({ length: n }, () => KEYS[Math.floor(rnd() * KEYS.length)]))];
    const time = ++w.t;
    const del = rnd() < 0.15;
    for (const k of keys) w.history.get(k).push({ time, value: del ? null : `v${++w.values}` });
    append(w, { time, events: keys.map(key => ({ key })) });
    w.commits.push({ time, keys, acked: false });
  },
  /** A split write starts: its marker is written (one oplog entry, no event of a record), then its parts commit one at a time. */
  splitStart(w, rnd) {
    if (w.splits.some(s => !s.ended)) return;
    const n = 2 + Math.floor(rnd() * 2);
    const keys = [...new Set(Array.from({ length: n }, () => KEYS[Math.floor(rnd() * KEYS.length)]))];
    const del = rnd() < 0.15;
    // A request's marker is written before its first commit. When the write of the marker fails the request is refused, nothing is written (the code now);
    // `failOpenGoesOn` is the code before: the request went on, unmarked. `unmarkedWrite`: a write path that opens no marker at all (a write with no stamp).
    const failing = w.config.failMarkers > 0 && w.aux() < w.config.failMarkers;
    if (failing && !w.variant.failOpenGoesOn) return;
    const unmarked = failing || (w.variant.unmarkedWrite === true && w.aux() < 0.5);
    // A request of several stages (a stamp per kind, then the link reconcile): the stage boundaries stand before the parts at these indexes.
    const stages = w.config.stages === true ? new Set(Array.from({ length: keys.length }, (_, i) => i).filter(i => i > 0 && w.aux() < 0.5)) : new Set();
    const time = ++w.t;
    append(w, { time, events: [] });
    const id = w.splits.length;
    if (!unmarked) w.markers.push(newMarker(w, id, time));
    w.splits.push({ id, keys, done: 0, first: null, last: null, ended: false, del, stages, gap: false, unmarked });
  },
  /** The next part of the open split write commits (one record, its own commit time). */
  splitPart(w) {
    const s = w.splits.find(x => !x.ended && !x.failed);
    if (s === undefined || s.done >= s.keys.length) return;
    if (w.variant.stageMarkers && !s.unmarked && s.stages.has(s.done)) {
      // `stageMarkers`: the code before the round gave each stage its own marker, ended with the stage and written again for the next, a gap between them.
      const time = ++w.t;
      append(w, { time, events: [] });
      if (!s.gap) { openMarkerOf(w, s).closedAt = time; s.gap = true; } else { w.markers.push(newMarker(w, s.id, time)); s.gap = false; s.stages.delete(s.done); }
      return;
    }
    const time = ++w.t;
    const k = s.keys[s.done++];
    w.history.get(k).push({ time, value: s.del ? null : `v${++w.values}` });
    append(w, { time, events: [{ key: k }] });
    w.commits.push({ time, keys: [k], acked: false, split: s.id });
    s.first ??= time;
    s.last = time;
  },
  /** The open split write ends once every part committed: its marker is removed. */
  splitEnd(w) {
    const s = w.splits.find(x => !x.ended && !x.failed);
    if (s === undefined || s.done < s.keys.length) return;
    s.ended = true;
    const time = ++w.t;
    append(w, { time, events: [] });
    // The marker may be gone already (swept once its end stood below the applied time), or never written (an unmarked request).
    const open = w.markers.find(m => m.id === s.id && m.closedAt === null);
    if (open !== undefined) open.closedAt = time;
  },
  /**
   * Time passes while the open split request runs (a long import, a request past the abandonment bound): the store's cluster time moves by two bounds and a tick
   * reaches the streams. The request's marker is renewed by its heartbeat all along (`agedAt`). Never while a failed request's write may still land: the model
   * holds that such a write ends within the bound (the write bound's backstop ends the server operation within 400 ms, `db/write-bound.ts`).
   */
  pause(w) {
    const bound = w.config.ageBound ?? 0n;
    if (bound === 0n || w.splits.some(s => s.failed && !s.ended)) return;
    w.t += 2n * bound;
    append(w, { time: ++w.t, events: [], tick: true });
  },
  /**
   * The client of the open split request disconnects. The request goes on until its handler answers (`write-request.ts`): nothing changes. `endOnClose` is the code
   * before the round, which ended the request's marker at the close, so the parts the handler committed after it were outside every marker (R1).
   */
  disconnect(w) {
    const s = w.splits.find(x => !x.ended && !x.failed);
    if (s === undefined || !w.variant.endOnClose) return;
    const open = openMarkerOf(w, s);
    if (open === undefined) return;
    const time = ++w.t;
    append(w, { time, events: [] });
    open.closedAt = time;
  },
  /**
   * The next write of the open split request fails with an outcome the server cannot know (`StoreTimeout` with `mayStillLand`): the request is over and answers an
   * error (never acknowledged), and the write may commit later (`landLate`). Its marker stays open, no longer renewed, and is abandoned once old. `endsOnFailure` is
   * the code before the round, which ended the marker with the request (R3).
   */
  failRequest(w) {
    const s = w.splits.find(x => !x.ended && !x.failed);
    if (s === undefined || s.done >= s.keys.length) return;
    s.failed = true;
    const open = openMarkerOf(w, s);
    if (open === undefined) return;
    open.renewed = w.t;
    if (!w.variant.endsOnFailure) return;
    const time = ++w.t;
    append(w, { time, events: [] });
    open.closedAt = time;
  },
  /** The write that may still land commits (one part of the failed request, its own commit time). */
  landLate(w) {
    const s = w.splits.find(x => x.failed && !x.ended);
    if (s === undefined) return;
    if (s.done < s.keys.length) {
      const time = ++w.t;
      const k = s.keys[s.done++];
      w.history.get(k).push({ time, value: s.del ? null : `v${++w.values}` });
      append(w, { time, events: [{ key: k }] });
      w.commits.push({ time, keys: [k], acked: false, split: s.id });
      s.first ??= time;
      s.last = time;
    }
    if (s.done >= s.keys.length) s.ended = true;
  },
  ack(w, rnd) {
    const open = w.commits.filter(c => ackable(w, c));
    if (open.length === 0) return;
    const c = open[Math.floor(rnd() * open.length)];
    if (c.split === undefined) { c.acked = true; return; }
    for (const x of w.commits) if (x.split === c.split) x.acked = true;
  },
  noise(w) { append(w, { time: ++w.t, events: [] }); },
  /**
   * A follower run or a wake forgets what the feed holds of the space (`follow.ts`: a space with no form, an index nothing applies to; the stream's wakes). The
   * feed keeps what it lost (`commit-feed.ts` `forget`). `forgetDrops`: the code before the round, which deleted the entry and, on an empty list, set nothing, so
   * the next range started from the feed's first time again.
   */
  forget(w, rnd) {
    const p = w.procs[Math.floor(rnd() * w.procs.length)];
    if (!w.variant.forgetDrops) { p.feed.forget(SPACE); return; }
    const s = p.feed.spaces.get(SPACE);
    const last = s?.times[s.times.length - 1];
    p.feed.spaces.delete(SPACE);
    if (last !== undefined) p.feed.of(SPACE).knownFrom = last;
  },
  /** A process reads the markers (a run's read, taken early: only `markersFirst` uses it, and it is the order the code does not have). */
  snapshotMarkers(w, rnd) {
    const p = w.procs[Math.floor(rnd() * w.procs.length)];
    p.markerSnap = w.markers.map(m => ({ ...m }));
  },
  /** The follower removes the markers no run needs any more: a marker ended at or below the index's applied time (`open-writes.ts`). `sweepEarly`: any ended one. */
  sweep(w) {
    w.markers = w.markers.filter(m => !(m.closedAt !== null && (w.variant.sweepEarly || m.closedAt <= w.index.A)));
  },
  /** The follower's tick: an event of no record the stream delivers, and so certifies. */
  tick(w) { append(w, { time: ++w.t, events: [], tick: true }); },
  deliver(w, rnd) {
    const p = w.procs[Math.floor(rnd() * w.procs.length)];
    let budget = 1 + Math.floor(rnd() * 3);
    while (p.cursor < w.oplog.length) {
      const e = w.oplog[p.cursor];
      if (e.time < w.oldest) { restartProcess(w, p); return; }
      p.position = e.time;
      while (p.within < e.events.length && budget > 0) {
        p.feed.noteEvent(SPACE, e.time, e.events[p.within].key);
        p.lastEvent = e.time;
        if (w.variant.eventCertifies) p.ticked = e.time;
        p.within++; budget--;
      }
      if (p.within < e.events.length) return;
      p.cursor++; p.within = 0;
      if (e.tick) p.ticked = e.time;
      if (budget === 0 && rnd() < 0.5) return;
    }
  },
  prepare(w) {
    const p = w.procs[w.lease];
    if (p === undefined || p.pending !== null || w.index.status === 'stale') return;
    const A = w.index.A;
    // A swapped-in index turns ready only by an apply that ends at or after the time its fill ended by (`readyAfterTs`, `follow.ts`).
    const needS = w.index.status === 'catching-up' && !w.variant.earlyApply ? w.index.readyAfter : 0n;
    let S = w.variant.cutInside ? (p.lastEvent > certifiedOf(p) ? p.lastEvent : certifiedOf(p)) : certifiedOf(p);
    // The markers are read after `S` and live (`open-writes.ts`). `markersFirst`: read before it, at the last `snapshotMarkers`, so a write that began between the
    // two is missed.
    if (!w.variant.noMarkers) S = cleanBelow(w, S, w.variant.markersFirst && p.markerSnap !== undefined ? p.markerSnap : w.markers);
    p.markerSnap = undefined;
    if (S <= A || S < needS) return;
    let keys = p.feed.changedBetween(SPACE, A, S);
    const replayed = keys === null;
    if (keys === null) {
      // A replay from the store's history: below its oldest entry the history is lost, and the index is marked stale.
      if (A + 1n < w.oldest) { markStale(w); return; }
      keys = [...new Set(w.oplog.filter(e => e.time > A && e.time <= S).flatMap(e => e.events.map(ev => ev.key)))];
    }
    // Nothing changed, a `ready` index, and a feed that holds every event after `A`: the barrier passes on the feed, and nothing is applied (`follow.ts`).
    // `emptyKeepsA`: the same after a replay too, so a feed that started after `A` is never caught up with.
    if (keys.length === 0 && w.index.status === 'ready' && (!replayed || w.variant.emptyKeepsA)) return;
    const at = w.variant.formsNow ? w.t : S;
    const forms = [...keys].map(k => [k, valueAt(w, k, at)]);
    const chunks = [];
    for (let i = 0; i < Math.max(1, forms.length); i += CHUNK) chunks.push(forms.slice(i, i + CHUNK));
    p.pending = { A, S, buildId: w.index.buildId, chunks, next: 0 };
  },
  /** The next chunk of the prepared apply (one transaction). */
  commit(w, _rnd, holder) {
    const p = holder ?? w.procs[w.lease];
    if (p === undefined || p.pending === null) return;
    const { A, S, buildId, chunks } = p.pending;
    const buildChanged = w.index.buildId !== buildId && !w.variant.noBuildCheck;
    const last = p.pending.next === chunks.length - 1;
    // A moving chunk lands on a `catching-up` index only at or after its `readyAfter` (`store.ts` `applyTripleIndexBatch`). The two guards each have a control
    // of their own: `noBuildCheck` drops the build check alone, `noReadyAfterGuard` this one alone. An apply prepared under the build before a swap whose fill
    // ended before the apply's end time (the `request` mix's `buildEnd`) is the history only the build check refuses.
    const belowMark = last && w.index.status === 'catching-up' && S < w.index.readyAfter && !w.variant.earlyApply && !w.variant.noReadyAfterGuard;
    if (w.index.status === 'stale' || buildChanged || belowMark || w.index.A < A || w.index.A >= S) { p.pending = null; return; }
    for (const [k, v] of chunks[p.pending.next]) { if (v === null) w.index.rows.delete(k); else w.index.rows.set(k, v); }
    if (last) { w.index.A = S; w.index.status = 'ready'; } else {
      if (!w.variant.chunkReady) w.index.status = 'catching-up';
      // A chunk but the last marks its run's end time: an apply of another process that ends below it would re-read no key of this chunk.
      if (!w.variant.chunkForgets && S > w.index.readyAfter) w.index.readyAfter = S;
    }
    raise(w);
    if (last) { p.feed.applied(SPACE, S); p.pending = null; } else p.pending.next++;
    append(w, { time: ++w.t, events: [] });
  },
  /** The journal part of a run: the records its rows name get the forms read now, and no `A` moves (the code before the fix; the fix writes none). */
  journal(w, rnd) {
    if (!w.variant.journalNow || w.index.status !== 'ready') return;
    const k = KEYS[Math.floor(rnd() * KEYS.length)];
    const v = valueAt(w, k, w.t);
    if (v === null) w.index.rows.delete(k); else w.index.rows.set(k, v);
    raise(w);
    append(w, { time: ++w.t, events: [] });
  },
  read(w, rnd) {
    const p = w.procs[Math.floor(rnd() * w.procs.length)];
    const ackedMax = w.commits.filter(c => c.acked).reduce((m, c) => (c.time > m ? c.time : m), 0n);
    const readAt = w.variant.earlyReadTime && ackedMax > 0n ? ackedMax - 1n : w.t;
    p.queries.push({ readAt, ackedMax });
  },
  verdict(w, rnd) {
    const p = w.procs[Math.floor(rnd() * w.procs.length)];
    const q = p.queries.shift();
    if (q === undefined) return;
    judge(w, p, q);
  },
  restart(w, rnd) { restartProcess(w, w.procs[Math.floor(rnd() * w.procs.length)]); },
  handoff(w) {
    if (w.procs.length < 2) return;
    // The run that lost the lease stops at its next batch (the lease is checked inside each batch, `follow.ts`); `stale` keeps what it had prepared, for the
    // controls that drop the lease's cover.
    const lost = w.procs[w.lease];
    if (lost.pending !== null) w.stale = { p: lost, pending: lost.pending };
    lost.pending = null;
    w.lease = 1 - w.lease;
  },
  /**
   * A run that lost its lease lands its next chunk anyway. The real store refuses it (the lease is checked inside every batch), so this is a step of the
   * controls only: `noBuildCheck` and `noReadyAfterGuard` each drop their check and the lease's cover of it, since without a run that lands after its lease
   * went, neither check is reachable (each is the second guard behind the lease).
   */
  staleCommit(w) {
    if (w.stale === undefined) return;
    // A run that applied a chunk and lost its lease takes it again between its chunks (`follow.ts` `applyInChunks`: `takeTripleIndexLease` after every chunk but the
    // last), so its next chunk reaches the store's guards: a step the real store takes, in every run. A run whose lease is lost before its first chunk, or that lands
    // its last chunk without retaking it, is refused by the lease check of every batch (`store.ts` `applyInTransaction`); only the controls that drop a guard land it.
    const retaken = w.stale.pending.next > 0;
    if (!retaken && !(w.variant.noBuildCheck || w.variant.noReadyAfterGuard)) return;
    const { p, pending } = w.stale;
    const saved = p.pending;
    p.pending = pending;
    STEPS.commit(w, null, p);
    w.stale = p.pending === null ? undefined : { p, pending: p.pending };
    p.pending = saved;
    if (retaken) w.lease = p.id;
  },
  buildStart(w) { if (w.build === null) w.build = { start: w.t, rows: new Map(), read: new Set() }; },
  buildFill(w, rnd) {
    if (w.build === null) return;
    const k = KEYS[Math.floor(rnd() * KEYS.length)];
    const v = valueAt(w, k, w.t);
    w.build.read.add(k);
    if (v === null) w.build.rows.delete(k); else w.build.rows.set(k, v);
  },
  /** The fill ended: every record read (`rebuild.ts`); the swap that follows stands at a later time, and its `readyAfter` is this one. */
  buildEnd(w) {
    if (w.build === null || w.build.fillEnd !== undefined) return;
    for (const k of KEYS) if (!w.build.read.has(k)) STEPS.buildFill(w, () => KEYS.indexOf(k) / KEYS.length + 1e-9);
    w.build.fillEnd = w.t;
  },
  buildSwap(w) {
    if (w.build === null) return;
    for (const k of KEYS) if (!w.build.read.has(k)) STEPS.buildFill(w, () => KEYS.indexOf(k) / KEYS.length + 1e-9);
    // `catching-up` until the follower's first apply (`rebuild.ts`): the fill read each record at some time after the start.
    w.index = { A: w.build.start, W: w.index.W, buildId: w.index.buildId + 1, status: w.variant.swapReady ? 'ready' : 'catching-up', rows: w.build.rows, readyAfter: w.build.fillEnd ?? w.t };
    w.build = null;
    raise(w);
    append(w, { time: ++w.t, events: [] });
  },
  loseHistory(w, rnd) {
    if (w.oplog.length < 4) return;
    const cut = w.oplog[Math.floor(rnd() * (w.oplog.length - 2))].time;
    if (cut > w.oldest) w.oldest = cut;
  },
  rebuild(w) {
    if (w.index.status !== 'stale') return;
    const rows = new Map();
    for (const k of KEYS) { const v = valueAt(w, k, w.t); if (v !== null) rows.set(k, v); }
    w.index = { A: w.t, W: w.index.W, buildId: w.index.buildId + 1, status: 'catching-up', rows, readyAfter: w.t };
    raise(w);
    append(w, { time: ++w.t, events: [] });
  },
};

function raise(w) {
  w.index.W++;
  w.byCounter.set(w.index.W, new Map(w.index.rows));
}

function markStale(w) {
  w.index.status = 'stale';
  w.index.W++;
}

function restartProcess(w, p) {
  const fresh = newProcess(w, p.id);
  Object.assign(p, fresh);
}

/** The verdict of query `q` of process `p` now (the module docblock), held to the oracle when it passes. */
function judge(w, p, q) {
  const { A, W, status } = w.index;
  const passes = status === 'ready' && p.feed.quietBetween(SPACE, A, q.readAt, certifiedOf(p));
  if (!passes) { w.verdicts.refused++; return false; }
  w.verdicts.passed++;
  const rows = w.byCounter.get(W);
  const candidates = [q.ackedMax, ...w.commits.map(c => c.time).filter(t => t > q.ackedMax)].filter(u => !insideSplit(w, u));
  const matches = candidates.some(u => KEYS.every(k => (rows.get(k) ?? null) === valueAt(w, k, u)));
  if (!matches) w.violations.push({ W, readAt: q.readAt, ackedMax: q.ackedMax, rows: Object.fromEntries(rows) });
  return true;
}

/** The step kinds of each mix, with weights. */
export const MIXES = {
  one: { processes: 1, steps: { write: 5, ack: 4, noise: 2, deliver: 6, prepare: 4, commit: 4, read: 3, verdict: 3 } },
  restart: { processes: 1, steps: { write: 5, ack: 4, noise: 2, deliver: 6, prepare: 4, commit: 4, read: 3, verdict: 3, restart: 1 } },
  two: { processes: 2, steps: { write: 5, ack: 4, noise: 2, deliver: 7, prepare: 4, commit: 4, read: 3, verdict: 3, handoff: 1, restart: 1 } },
  swap: { processes: 2, steps: { write: 5, ack: 4, noise: 2, deliver: 7, prepare: 4, commit: 4, read: 3, verdict: 3, buildStart: 1, buildFill: 2, buildSwap: 1 } },
  loss: { processes: 1, steps: { write: 5, ack: 4, noise: 2, deliver: 6, prepare: 4, commit: 4, read: 3, verdict: 3, restart: 1, loseHistory: 1, rebuild: 1 } },
  // Split writes, the follower's ticks and the journal part, with a handoff, a restart and a swap among them.
  split: { processes: 2, steps: { write: 3, splitStart: 2, splitPart: 5, splitEnd: 2, ack: 4, noise: 1, tick: 2, deliver: 7, prepare: 4, commit: 4, read: 3, verdict: 3, journal: 1, handoff: 1, restart: 1, buildStart: 1, buildFill: 2, buildSwap: 1 } },
  // The write request of the S15 fix round 3: a request of several stages under one marker, a marker that cannot be written (the request is refused), a marker
  // whose writer's clock is skewed, the feed's forget, the markers read live, the follower's sweep of them, and a fill that ended before its swap.
  // The S15 fix round 4 added the markers that age (`ageBound`), a request that runs past the bound (`pause`), a client that disconnects (`disconnect`) and a write
  // that may still land after its request failed (`failRequest`, `landLate`).
  request: { processes: 2, config: { failMarkers: 0.25, skewed: 0.3, stages: true, ageBound: 6n }, steps: {
    write: 3, splitStart: 3, splitPart: 9, splitEnd: 2, ack: 4, noise: 1, tick: 2, deliver: 7, prepare: 4, commit: 4, read: 3, verdict: 3, forget: 2, snapshotMarkers: 5,
    sweep: 4, handoff: 2, restart: 1, staleCommit: 3, buildStart: 2, buildFill: 2, buildEnd: 2, buildSwap: 2, pause: 2, disconnect: 2, failRequest: 1, landLate: 3 } },
};

/** The random sequence of `seed` in `mix`: 20 to 60 step names. */
export function sequenceOf(seed, mix) {
  const rnd = rng(seed * 7919 + Object.keys(MIXES).indexOf(mix));
  const weights = Object.entries(MIXES[mix].steps);
  const total = weights.reduce((n, [, x]) => n + x, 0);
  const length = 20 + Math.floor(rnd() * 41);
  const steps = [];
  for (let i = 0; i < length; i++) {
    let pick = rnd() * total;
    for (const [name, x] of weights) { pick -= x; if (pick < 0) { steps.push(name); break; } }
  }
  return { seed, mix, steps };
}

/**
 * Play `sequence` (step names) under `variant`, then the tail: every split write ended and every write acknowledged, every stream read to the end, a tick, the
 * lease holder's apply (a rebuild first when the index is stale), a tick read by every stream, and a read with its verdict on every process: the tail's
 * verdicts must pass (`live`: the star path is never off for good). Answers the world.
 */
export function play(sequence, variant = {}) {
  const w = newWorld({ processes: MIXES[sequence.mix].processes, variant, config: MIXES[sequence.mix].config ?? {}, aux: rng(sequence.seed * 13 + 5) });
  const rnd = rng(sequence.seed + 1);
  for (const name of sequence.steps) STEPS[name](w, rnd);
  // The tail.
  for (let s = w.splits.find(x => !x.ended); s !== undefined; s = w.splits.find(x => !x.ended)) {
    if (s.failed) { while (!s.ended) STEPS.landLate(w); continue; }
    while (s.done < s.keys.length) STEPS.splitPart(w);
    STEPS.splitEnd(w);
  }
  // The marker of a failed request is abandoned once old: time passes past the bound (the tail's verdicts must pass).
  if ((w.config.ageBound ?? 0n) > 0n) { w.t += 3n * w.config.ageBound; append(w, { time: ++w.t, events: [], tick: true }); }
  for (const c of w.commits) c.acked = true;
  w.build = null;
  STEPS.rebuild(w);
  STEPS.noise(w);
  for (const p of w.procs) drain(w, p);
  for (let i = 0; i < 3; i++) {
    STEPS.rebuild(w);
    // Each process runs its own follower once (its barrier asks for a catch-up when its verdict is refused, and the lease is free between runs): a process whose
    // feed started after the applied time moves it past its start by an apply of no change.
    for (let who = 0; who < w.procs.length; who++) {
      w.lease = who;
      w.procs[who].pending = null;
      STEPS.prepare(w);
      for (let n = 0; n < 8 && w.procs[who].pending !== null; n++) STEPS.commit(w);
    }
    STEPS.noise(w);
    for (const p of w.procs) drain(w, p);
  }
  w.live = w.procs.every((p) => {
    const ackedMax = w.commits.reduce((m, c) => (c.time > m ? c.time : m), 0n);
    STEPS.noise(w);
    drain(w, p);
    return judge(w, p, { readAt: w.t - 1n, ackedMax });
  });
  return w;
}

function drain(w, p) {
  while (p.cursor < w.oplog.length) STEPS.deliver({ ...w, procs: [p] }, () => 0.99);
}
