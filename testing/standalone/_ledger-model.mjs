/**
 * An exact model of one space's records, its triple index and its record writes, and a driver that plays a random interleaving of them
 * against the in-flight ledger (`server/src/rdf/triple-index/in-flight.ts`) and checks every barrier verdict "passed" against the model
 * (Q-961 S13h; `the-in-flight-ledger-passes-no-answer-that-shows-a-write-in-part-under-random-interleavings.test.js`).
 *
 * ## The rule the oracle states (ticket Q-961)
 *
 * Every write acknowledged when the barrier command started is in the index at the counter W the command read. A write committed and not
 * acknowledged may be missing from it, and is held whole or not at all. The oracle reads the model's true index at W, never the ledger:
 *
 *  - a touch is one record a write changed, at the version the write stamped for it;
 *  - the index holds a touch when its version of the record is exactly that one; it is superseded when the index holds a later version of
 *    the record (a later write changed it: nothing of this write shows there, so it counts neither way); it misses it otherwise;
 *  - an acknowledged write must have no touch missing; any other write must not have a touch held and another one missing (a part).
 *
 * ## What the model plays (each a step, see {@link generate})
 *
 *  - writes: `stamp` / `stampMore` (position blocks, the hook of the writer: `add(first, count, atSeq, ids)`), `commit` (the rows stand in the
 *    store, all at once), `land`, `release` (acknowledged), `abort` (never commits). A record is touched by one uncommitted write at a time;
 *  - the follower: `run` (reads the cap), `readPart` (one collection's rows above the run's `after`, read at its own moment), `mark` (the
 *    batch is assembled and its positions are marked, `applyingPositions`, with the range the batch covers, so a position of it at which the
 *    batch found no row because a later write moved it is said), `end` (the transaction: committed at a counter, wrote nothing, or
 *    never ended with its commit unknown); `extra` re-applies a standing record at its own position (a re-read);
 *  - `unknown` (`stampedSoFarIsUnknown`), `bump` (the counter rises by a commit the ledger never heard of), `flood` (more than
 *    `APPLIED_KEPT_MAX` positions applied at once: the ledger forgets them all);
 *  - a barrier read: `bStart` (the command reads W, the state's `appliedPos` and the positions standing above it) and `bEnd` (the rows are named, the
 *    ledger judges, the oracle checks a passed verdict).
 *
 * Not expressed: deletes and tombstones, a build swap or a stale index (`onTripleIndexReplaced`), another process's applies and rows, writers
 * that give no version or id, more than one barrier command open, more than 64 rows above `appliedPos`.
 */

/** The records of the space: the part (a record collection) each stands in. `initial`: stored and in the index before the first step. */
export const RECORDS = [
  { id: 'e0', part: 'entities', initial: true },
  { id: 'e1', part: 'entities', initial: true },
  { id: 'f0', part: 'facts', initial: true },
  { id: 'f1', part: 'facts', initial: false },
  { id: 'l0', part: 'links', initial: false },
];
/** The two things a passed verdict can get wrong; `play`'s `only` asks for one. */
export const REASONS = { part: 'write in part', missing: 'acknowledged write missing' };
const PARTS = ['entities', 'facts', 'links'];
const BASE = 1_000_000;
const BATCHES_PER_RUN = 3;
const BUILD = 'build-a';

/** A small seeded generator (mulberry32). */
export function rngOf(seed) {
  let a = (seed >>> 0) + 0x6d2b79f5;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The steps of one sequence of `seed`: 20 to 60 of them, every one data (a write is named by its number, a record by its index), so a sequence
 * with steps dropped still plays (a step whose subject is gone does nothing). The generator tracks only the stage of each write, the
 * records the uncommitted writes hold and whether an apply is marked or a barrier command is open, to pick steps that can happen.
 */
export function generate(seed) {
  const rng = rngOf(seed);
  const int = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
  const pick = (xs) => xs[int(0, xs.length - 1)];
  const sample = (xs, k) => { const left = [...xs]; const out = []; while (out.length < k) out.push(left.splice(int(0, left.length - 1), 1)[0]); return out; };
  const length = int(20, 60);
  const batch = int(2, 4);
  const steps = [];
  const stage = new Map();
  const heldRecords = new Set();
  const recordsOf = new Map();
  let nextWrite = 1;
  let marked = false;
  let barrier = false;
  while (steps.length < length) {
    const options = [];
    const free = RECORDS.map((_r, i) => i).filter(i => !heldRecords.has(i));
    const writesAt = (...st) => [...stage].filter(([, s]) => st.includes(s)).map(([w]) => w);
    if (free.length > 0) options.push([11, () => {
      const w = nextWrite++;
      const recs = sample(free, int(1, Math.min(3, free.length)));
      stage.set(w, 'stamped'); recordsOf.set(w, recs); for (const r of recs) heldRecords.add(r);
      return { k: 'stamp', w, recs, gap: int(0, 2) };
    }]);
    if (free.length > 0 && writesAt('stamped').length > 0) options.push([3, () => {
      const w = pick(writesAt('stamped'));
      const recs = sample(free, int(1, Math.min(2, free.length)));
      for (const r of recs) heldRecords.add(r);
      recordsOf.get(w).push(...recs);
      return { k: 'stampMore', w, recs, gap: int(0, 2) };
    }]);
    const done = (w) => { for (const r of recordsOf.get(w)) heldRecords.delete(r); };
    if (writesAt('stamped').length > 0) {
      options.push([11, () => { const w = pick(writesAt('stamped')); stage.set(w, 'committed'); done(w); return { k: 'commit', w }; }]);
      options.push([1.5, () => { const w = pick(writesAt('stamped')); stage.set(w, 'aborted'); done(w); return { k: 'abort', w }; }]);
    }
    if (writesAt('committed').length > 0) options.push([9, () => { const w = pick(writesAt('committed')); stage.set(w, 'landed'); return { k: 'land', w }; }]);
    if (writesAt('landed', 'aborted').length > 0) options.push([8, () => { const w = pick(writesAt('landed', 'aborted')); stage.set(w, 'released'); return { k: 'release', w }; }]);
    options.push([4, () => ({ k: 'run' })]);
    options.push([9, () => ({ k: 'readPart', part: pick(PARTS) })]);
    if (!marked) options.push([9, () => { marked = true; return { k: 'mark', ...(rng() < 0.25 ? { extra: int(0, RECORDS.length - 1) } : {}) }; }]);
    if (marked) options.push([12, () => { marked = false; return { k: 'end', how: pick(['commit', 'commit', 'commit', 'commit', 'nothing', 'lostCommit', 'lostRollback']) }; }]);
    options.push([2.5, () => ({ k: 'unknown', up: rng() < 0.3 ? 'high' : 'none' })]);
    options.push([1.5, () => ({ k: 'bump' })]);
    if (!barrier) options.push([6, () => { barrier = true; return { k: 'bStart' }; }]);
    if (barrier) options.push([9, () => { barrier = false; return { k: 'bEnd' }; }]);
    const total = options.reduce((s, [wt]) => s + wt, 0);
    let at = rng() * total;
    for (const [wt, make] of options) { at -= wt; if (at <= 0) { steps.push(make()); break; } }
  }
  // A flood is slow (more than APPLIED_KEPT_MAX entries): one sequence in 200 has one.
  if (seed % 200 === 0) steps.splice(int(0, steps.length), 0, { k: 'flood' });
  return { seed, batch, steps };
}

/** One step as a line a person reads. */
export function describeStep(s) {
  const recs = (xs) => xs.map(i => RECORDS[i].id).join(',');
  switch (s.k) {
    case 'stamp': return `stamp W${s.w} touches [${recs(s.recs)}] (gap ${s.gap})`;
    case 'stampMore': return `stampMore W${s.w} touches [${recs(s.recs)}] (a second block, gap ${s.gap})`;
    case 'commit': case 'land': case 'release': case 'abort': return `${s.k} W${s.w}`;
    case 'readPart': return `readPart ${s.part}`;
    case 'mark': return `mark the batch${s.extra === undefined ? '' : ` + re-read of ${RECORDS[s.extra].id}`}`;
    case 'end': return `end the apply: ${s.how}`;
    case 'unknown': return `stampedSoFarIsUnknown(${s.up === 'high' ? 'highest stamped' : '0'})`;
    default: return s.k;
  }
}

function deferred() {
  let open;
  const shut = new Promise((resolve) => { open = resolve; });
  return { shut, open };
}

let spaces = 0;

/**
 * Play `sequence` ({ seed, batch, steps }) against the ledger. `mods` is `{ ledger, stream }`: the built in-flight module and the records
 * position stream (whose `stamped` hook is the ledger's, once `followInFlightWrites()` was called). Answers `{ failure, barriers, passed,
 * trace }`: `failure` is `null` or `{ at, reason, detail }`; `trace` is one line per step with the model's state, when `trace` is asked for.
 */
export async function play(mods, sequence, { trace = false, only = null } = {}) {
  const { ledger, stream, keptMax } = mods;
  const space = `fuzz-${++spaces}`;
  const hooks = stream.stamped;
  const out = { failure: null, barriers: 0, passed: 0, trace: [] };
  const store = RECORDS.map((r, i) => (r.initial ? { pos: BASE - 10 + i, at: 0, w: 0 } : null));
  const index = RECORDS.map(r => (r.initial ? 0 : -1));
  const writes = new Map();
  const S = { counter: 10, appliedPos: BASE - 1, nextPos: BASE, nextAt: 1 };
  let run = null;
  let apply = null;
  let barrier = null;

  const inStore = (part, after, limit) => store.map((row, rec) => (row !== null && RECORDS[rec].part === part && row.pos > after ? { rec, pos: row.pos, at: row.at } : null))
    .filter(r => r !== null).sort((a, b) => a.pos - b.pos).slice(0, limit);
  const heldRecords = () => new Set([...writes.values()].filter(w => !w.committed && !w.aborted).flatMap(w => w.blocks.flatMap(b => b.items.map(i => i.rec))));
  const block = (w, recs, gap) => {
    const first = S.nextPos;
    const items = recs.map((rec, i) => ({ rec, pos: first + i, at: S.nextAt++ }));
    S.nextPos += recs.length + gap;
    w.blocks.push({ first, items });
    w.hook.add(first, items.length, items.map(i => i.at), items.map(i => RECORDS[i.rec].id));
  };
  const commitCounter = (changes, target) => {
    S.counter++;
    for (const c of changes) index[c.rec] = Math.max(index[c.rec], c.at);
    S.appliedPos = Math.max(S.appliedPos, target);
  };
  /** The check: what a passed verdict says, against the model's index at the barrier's counter. */
  const check = (snap, passed) => {
    out.barriers++;
    if (!passed) return;
    out.passed++;
    for (const w of writes.values()) {
      if (w.aborted) continue;
      const touches = w.blocks.flatMap(b => b.items);
      const held = touches.filter(t => snap.index[t.rec] === t.at);
      const missing = touches.filter(t => snap.index[t.rec] < t.at);
      const name = (ts) => ts.map(t => `${RECORDS[t.rec].id}@v${t.at}`).join(',');
      const where = `index at W=${snap.counter}: ${RECORDS.map((r, i) => `${r.id}@v${snap.index[i]}`).join(' ')}; appliedPos ${snap.appliedPos - BASE}`;
      if (snap.acked.has(w.id) && missing.length > 0) {
        if (only !== null && only !== REASONS.missing) continue;
        out.failure ??= { reason: REASONS.missing, detail: `W${w.id} was acknowledged when the command started; the index misses ${name(missing)}. ${where}` };
      } else if (!snap.acked.has(w.id) && held.length > 0 && missing.length > 0) {
        if (only !== null && only !== REASONS.part) continue;
        out.failure ??= { reason: REASONS.part, detail: `W${w.id} is held in the index for ${name(held)} and missing for ${name(missing)}. ${where}` };
      }
    }
  };

  const steps = sequence.steps;
  for (let i = 0; i < steps.length && out.failure === null; i++) {
    const s = steps[i];
    try {
      switch (s.k) {
        case 'stamp': {
          if (writes.has(s.w) || s.recs.some(r => heldRecords().has(r))) break;
          const w = { id: s.w, hook: hooks.opened(space), blocks: [], committed: false, landed: false, released: false, aborted: false };
          writes.set(s.w, w);
          block(w, s.recs, s.gap);
          break;
        }
        case 'stampMore': {
          const w = writes.get(s.w);
          if (w === undefined || w.committed || w.aborted || s.recs.some(r => heldRecords().has(r))) break;
          block(w, s.recs, s.gap);
          break;
        }
        case 'commit': {
          const w = writes.get(s.w);
          if (w === undefined || w.committed || w.aborted) break;
          w.committed = true;
          for (const b of w.blocks) for (const it of b.items) store[it.rec] = { pos: it.pos, at: it.at, w: w.id };
          break;
        }
        case 'abort': {
          const w = writes.get(s.w);
          if (w === undefined || w.committed || w.aborted) break;
          w.aborted = true;
          break;
        }
        case 'land': {
          const w = writes.get(s.w);
          if (w === undefined || !w.committed || w.landed) break;
          w.landed = true; w.hook.landed();
          break;
        }
        case 'release': {
          const w = writes.get(s.w);
          if (w === undefined || w.released || !(w.landed || w.aborted)) break;
          w.released = true; w.hook.release();
          break;
        }
        case 'run': {
          if (run !== null || apply !== null) break;
          const held = [...writes.values()].filter(w => !w.committed && !w.aborted).flatMap(w => w.blocks.map(b => b.first));
          run = { cap: Math.min(S.nextPos, ...held), after: S.appliedPos, batches: 1, read: new Map() };
          break;
        }
        case 'readPart': {
          if (apply !== null) break;
          if (run === null) {
            const held = [...writes.values()].filter(w => !w.committed && !w.aborted).flatMap(w => w.blocks.map(b => b.first));
            run = { cap: Math.min(S.nextPos, ...held), after: S.appliedPos, batches: 1, read: new Map() };
          }
          if (!run.read.has(s.part)) run.read.set(s.part, inStore(s.part, run.after, sequence.batch));
          break;
        }
        case 'mark': {
          if (apply !== null) break;
          if (run === null) {
            const held = [...writes.values()].filter(w => !w.committed && !w.aborted).flatMap(w => w.blocks.map(b => b.first));
            run = { cap: Math.min(S.nextPos, ...held), after: S.appliedPos, batches: 1, read: new Map() };
          }
          for (const p of PARTS) if (!run.read.has(p)) run.read.set(p, inStore(p, run.after, sequence.batch));
          const read = [...run.read.values()].flat().sort((a, b) => a.pos - b.pos).slice(0, sequence.batch);
          const full = read.length === sequence.batch;
          const lastPos = read.length > 0 ? read[read.length - 1].pos : run.after;
          const changes = read.map(r => ({ rec: r.rec, pos: r.pos, at: r.at, id: RECORDS[r.rec].id, part: RECORDS[r.rec].part }));
          const again = s.extra === undefined ? null : store[s.extra];
          if (again !== null && again !== undefined && !changes.some(c => c.rec === s.extra)) {
            changes.push({ rec: s.extra, pos: again.pos, at: again.at, id: RECORDS[s.extra].id, part: RECORDS[s.extra].part });
          }
          const target = full ? Math.min(lastPos, run.cap - 1) : run.cap - 1;
          // The follower says the range its batch covers (`follow.ts` `followPositions`): a position of it that no change names (its row was taken
          // by a later write) is a position the batch found no row at.
          apply = { mark: ledger.applyingPositions(space, changes.map(({ pos, id, part }) => ({ pos, id, part })), { after: run.after, upTo: target }), changes, target, full, lastPos };
          break;
        }
        case 'end': {
          if (apply === null) break;
          const a = apply;
          apply = null;
          if (s.how === 'commit') {
            commitCounter(a.changes, a.target);
            a.mark.ended({ counter: S.counter, buildId: BUILD }, a.target);
            if (a.full && run !== null && run.batches < BATCHES_PER_RUN) { run.after = a.lastPos; run.batches++; run.read = new Map(); } else run = null;
          } else if (s.how === 'nothing') {
            a.mark.ended(null, a.target);
            run = null;
          } else {
            if (s.how === 'lostCommit') commitCounter(a.changes, a.target);
            run = null;
          }
          break;
        }
        case 'unknown': {
          ledger.stampedSoFarIsUnknown(space, s.up === 'high' ? S.nextPos - 1 : 0);
          break;
        }
        case 'bump': S.counter++; break;
        case 'flood': {
          const ghosts = [];
          for (let g = 0; g <= keptMax; g++) ghosts.push({ pos: S.nextPos + g, id: `ghost-${g}`, part: 'ghost' });
          S.nextPos += keptMax + 2;
          S.counter++;
          ledger.applyingPositions(space, ghosts).ended({ counter: S.counter, buildId: BUILD }, S.appliedPos);
          break;
        }
        case 'bStart': {
          if (barrier !== null) break;
          const snap = {
            appliedPos: S.appliedPos, counter: S.counter, index: [...index],
            acked: new Set([...writes.values()].filter(w => w.released).map(w => w.id)),
            positions: store.map((row, rec) => (row !== null && row.pos > S.appliedPos ? { part: RECORDS[rec].part, pos: row.pos } : null)).filter(p => p !== null),
          };
          const gate = deferred();
          const verdict = ledger.judgedAbove(space, async () => {
            await gate.shut;
            const rows = snap.positions.flatMap(p => store.map((row, rec) => (row !== null && RECORDS[rec].part === p.part && row.pos === p.pos ? { part: p.part, pos: p.pos, id: RECORDS[rec].id, at: row.at } : null)).filter(r => r !== null));
            return { appliedPos: snap.appliedPos, writes: snap.counter, buildId: BUILD, positions: snap.positions, rows };
          }, r => r);
          barrier = { gate, verdict, snap };
          break;
        }
        case 'bEnd': {
          if (barrier === null) break;
          const b = barrier;
          barrier = null;
          b.gate.open();
          const { passed } = await b.verdict;
          check(b.snap, passed);
          break;
        }
        default: throw new Error(`unknown step ${s.k}`);
      }
    } catch (err) {
      out.failure = { reason: 'the ledger threw', detail: String(err?.stack ?? err) };
    }
    if (out.failure !== null) out.failure.at = i;
    if (trace) out.trace.push(`${String(i).padStart(2)} ${describeStep(s)}   | counter ${S.counter} appliedPos ${S.appliedPos - BASE} index ${RECORDS.map((r, k) => `${r.id}@v${index[k]}`).join(' ')} store ${RECORDS.map((r, k) => `${r.id}@${store[k] === null ? '-' : `p${store[k].pos - BASE}v${store[k].at}`}`).join(' ')}`);
  }
  if (barrier !== null) {
    barrier.gate.open();
    const { passed } = await barrier.verdict;
    if (out.failure === null) { check(barrier.snap, passed); if (out.failure !== null) out.failure.at = steps.length; }
  }
  ledger.forgetInFlightLedger(space);
  return out;
}

/** Drop steps one at a time, then the chunks that remain, for as long as the sequence still fails: the shortest sequence this finds. */
export async function shrink(mods, sequence, only = null) {
  let steps = sequence.steps;
  const fails = async (xs) => (await play(mods, { ...sequence, steps: xs }, { only })).failure !== null;
  for (let again = true; again;) {
    again = false;
    for (let i = steps.length - 1; i >= 0; i--) {
      const less = [...steps.slice(0, i), ...steps.slice(i + 1)];
      if (await fails(less)) { steps = less; again = true; }
    }
  }
  return { ...sequence, steps };
}
