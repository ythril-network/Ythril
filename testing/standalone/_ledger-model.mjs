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
export function newWorld({ processes = 1, variant = {} } = {}) {
  const w = {
    variant, t: 1n, values: 0,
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
function cleanBelow(w, s) {
  for (let i = 0; i < 16; i++) {
    const open = w.markers.filter(m => m.insertTime <= s && (m.closedAt === null || m.closedAt > s));
    if (open.length === 0) return s;
    s = open.reduce((least, m) => (m.ts < least ? m.ts : least), open[0].ts) - 1n;
  }
  return 0n;
}

/** A commit's acknowledgement: a commit of a split write is acknowledged with its whole write, after the write ended. */
function ackable(w, c) { return !c.acked && (c.split === undefined || w.splits[c.split].ended); }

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
    const time = ++w.t;
    append(w, { time, events: [] });
    w.markers.push({ id: w.splits.length, ts: time, insertTime: time, closedAt: null });
    w.splits.push({ id: w.splits.length, keys, done: 0, first: null, last: null, ended: false, del: rnd() < 0.15 });
  },
  /** The next part of the open split write commits (one record, its own commit time). */
  splitPart(w) {
    const s = w.splits.find(x => !x.ended);
    if (s === undefined || s.done >= s.keys.length) return;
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
    const s = w.splits.find(x => !x.ended);
    if (s === undefined || s.done < s.keys.length) return;
    s.ended = true;
    const time = ++w.t;
    append(w, { time, events: [] });
    w.markers.find(m => m.id === s.id).closedAt = time;
  },
  ack(w, rnd) {
    const open = w.commits.filter(c => ackable(w, c));
    if (open.length === 0) return;
    const c = open[Math.floor(rnd() * open.length)];
    if (c.split === undefined) { c.acked = true; return; }
    for (const x of w.commits) if (x.split === c.split) x.acked = true;
  },
  noise(w) { append(w, { time: ++w.t, events: [] }); },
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
    if (!w.variant.noMarkers) S = cleanBelow(w, S);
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
  commit(w) {
    const p = w.procs[w.lease];
    if (p === undefined || p.pending === null) return;
    const { A, S, buildId, chunks } = p.pending;
    const buildChanged = w.index.buildId !== buildId && !w.variant.noBuildCheck;
    const last = p.pending.next === chunks.length - 1;
    // A moving chunk lands on a `catching-up` index only at or after its `readyAfter` (`store.ts` `applyTripleIndexBatch`). In the model this also holds an
    // apply prepared under the build before a swap (it ends below the swapped-in build's `readyAfter`, or else re-reads every key the fill could have read
    // in part), so the build check and this guard overlap: `noBuildCheck`, the code before F2, which had neither, drops both, or its fault is never seen.
    const belowMark = last && w.index.status === 'catching-up' && S < w.index.readyAfter && !w.variant.earlyApply && !w.variant.noBuildCheck;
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
    w.procs[w.lease].pending = null;
    w.lease = 1 - w.lease;
  },
  buildStart(w) { if (w.build === null) w.build = { start: w.t, rows: new Map(), read: new Set() }; },
  buildFill(w, rnd) {
    if (w.build === null) return;
    const k = KEYS[Math.floor(rnd() * KEYS.length)];
    const v = valueAt(w, k, w.t);
    w.build.read.add(k);
    if (v === null) w.build.rows.delete(k); else w.build.rows.set(k, v);
  },
  buildSwap(w) {
    if (w.build === null) return;
    for (const k of KEYS) if (!w.build.read.has(k)) STEPS.buildFill(w, () => KEYS.indexOf(k) / KEYS.length + 1e-9);
    // `catching-up` until the follower's first apply (`rebuild.ts`): the fill read each record at some time after the start.
    w.index = { A: w.build.start, W: w.index.W, buildId: w.index.buildId + 1, status: w.variant.swapReady ? 'ready' : 'catching-up', rows: w.build.rows, readyAfter: w.t };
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
  const w = newWorld({ processes: MIXES[sequence.mix].processes, variant });
  const rnd = rng(sequence.seed + 1);
  for (const name of sequence.steps) STEPS[name](w, rnd);
  // The tail.
  for (let s = w.splits.find(x => !x.ended); s !== undefined; s = w.splits.find(x => !x.ended)) {
    while (s.done < s.keys.length) STEPS.splitPart(w);
    STEPS.splitEnd(w);
  }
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
