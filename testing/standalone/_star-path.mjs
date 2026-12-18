/**
 * What the star path's specs share (Q-961, slice S2): the setting `sparql.starPath` and the SPARQL bounds set live, the phases an answer
 * names (`Server-Timing`, where the star path names itself `star`), and a bounded wait until a space's snapshot is current.
 *
 * The engine's module (`server/dist/rdf/star/engine.js`) runs in this process, as the doors' application does, so a spec reads the snapshot
 * the queries read (`heldStarSnapshot`) and waits on the load the path started in the background (`starSnapshotLoading`).
 */
import assert from 'node:assert/strict';
import { performance, PerformanceObserver } from 'node:perf_hooks';
import { serverTimingOf } from './_server-timing.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';
import { elapse } from '../_shared/sleep.mjs';
import { RDFS_LABEL, RDF_TYPE, openStarSpace } from './_star-evaluator.mjs';
import { inOwnRequest } from './_own-request.mjs';

/** The star path's module. */
export const starEngine = () => import('../../server/dist/rdf/star/engine.js');

/** Set the keys of the config's `sparql` block in `fields` (`undefined` removes a key), live. */
export function setSparql(d, fields) {
  d.loader.mutateConfig((cfg) => {
    const block = { ...(cfg.sparql ?? {}) };
    for (const [k, v] of Object.entries(fields)) if (v === undefined) delete block[k]; else block[k] = v;
    cfg.sparql = block;
  });
}

/** Set `sparql.starPath` to `mode` (`off`, `shadow`, `on`), live. */
export const setStarPath = (d, mode) => setSparql(d, { starPath: mode });

/** The phases an answer names in its `Server-Timing` header (an empty map when it names none). */
export const phasesOf = (r) => serverTimingOf(r.headers['server-timing']) ?? new Map();

/** Whether the star path answered `r` (its phase `star`), else the existing engine did. */
export const answeredByStar = (r) => phasesOf(r).has('star');

/**
 * How many spaces the existing engine has read from the records, not the index, since the process started
 * (`ythril_rdf_index_reads_total{source="records"}`): a query reads the records when the index could not serve it (a verdict of `lagging`
 * after the certification wait of a loaded host, a stale mark).
 */
export async function recordsReads() {
  const { rdfIndexReadsTotal } = await import('../../server/dist/metrics/rdf-index-metrics.js');
  return (await rdfIndexReadsTotal.get()).values.find(v => v.labels.source === 'records')?.value ?? 0;
}

/**
 * Ask `ask()` (one request the existing engine answers over `space`) once, with `space`'s reads pinned to its index (`pinIndexReads`,
 * `triple-index/read.ts`), and fail at once when it read the records all the same: the records counter rose. The specs that write straight
 * into the index (`applyRecords`, which no record write stands behind) compare the existing engine's answer with the star path's, and the
 * records know none of those writes: an answer the engine read from them holds the state before the writes. Full run 48971537772 compared
 * such answers at S13d (`L:Tix` against `ember basil`); r13's retry until the verdict said `index` never got one in a minute on Full run
 * 48982774239's loaded hosts (the barrier's one second of certification wait passed for every ask). The pin decides the source, not the
 * host's load. The counter is the process's, so `ask` is the only request running meanwhile. Answers the answer.
 */
export async function readFromIndex(space, ask) {
  const { pinIndexReads } = await import('../../server/dist/rdf/triple-index/read.js');
  assert.equal(typeof pinIndexReads, 'function', 'the engine pins a space\'s reads to its index for the specs (pinIndexReads)');
  const unpin = pinIndexReads(space);
  try {
    const before = await recordsReads();
    const answer = await ask();
    const after = await recordsReads();
    assert.equal(after, before, `the existing engine read the records of ${space} under the pin (${after - before} read(s)): its answer would hold none of the spec's writes into the index`);
    return answer;
  } finally {
    unpin();
  }
}

/** The index's write counter of `space` now. */
export async function writesOf(d, space) {
  return (await d.col(`${space}_rdf_state`).findOne({ _id: 'state' }))?.writes ?? null;
}

const WAIT_STEP_MS = 50;

/**
 * Wait until `space`'s snapshot is held at the index's write counter now, at most `ms`: each probe asks `ask()` (a query, so a path that
 * loads on demand starts its load) and awaits the load it started; the wait fails naming what was held. Since S13b1 a snapshot behind the
 * counter may answer from its write overlay and start no load: one held behind with no load running is replaced (as a rebuild's swap
 * replaces it), so the next probe loads it.
 */
export async function untilSnapshotCurrent(d, space, ask, ms = 120_000) {
  const { heldStarSnapshot, starSnapshotLoading } = await starEngine();
  const { tripleIndexReplaced } = await import('../../server/dist/rdf/triple-index/index-replaced.js');
  let seen = 'nothing probed';
  return waitForValue(async () => {
    await ask();
    await starSnapshotLoading(space)?.catch(() => undefined);
    const writes = await writesOf(d, space);
    const held = heldStarSnapshot(space);
    if (held !== undefined && held.seq !== writes && starSnapshotLoading(space) === undefined) tripleIndexReplaced(space);
    seen = `held at ${held?.seq ?? 'none'}, the index at ${writes}`;
    return held !== undefined && held.seq === writes ? held : undefined;
  }, ms, WAIT_STEP_MS, () => `the star snapshot of ${space} is not current: ${seen}`);
}

/**
 * S13c: drop `space`'s snapshot (as a gap or a swap does) and have it loaded again while `write(n)` lands back to back (n = 0, 1, ...),
 * asking `ask()` (a star query; answers its response) until the star path answers from a snapshot whose load heard writes land under it
 * (`from` below `seq`) and its overlay (`starOverlayAnswers` raised). A snapshot whose load no write landed under is dropped again, so the
 * next load runs under the writes. The writer is stopped and awaited before this answers `{ snapshot, ms, writes, loads }`: the snapshot,
 * the milliseconds from the drop to that answer, the writes made, and the loads seen running. Fails after `ms` naming what was held.
 */
export async function reloadWhileWriting(d, space, ask, write, ms = 60_000) {
  const { heldStarSnapshot, starSnapshotLoading, starOverlayAnswers } = await starEngine();
  const { tripleIndexReplaced } = await import('../../server/dist/rdf/triple-index/index-replaced.js');
  const loads = new Set();
  let writes = 0;
  let stop = false;
  let failed = null;
  const writer = (async () => {
    while (!stop) {
      try { await write(writes); } catch (e) { failed = e; return; }
      writes++;
    }
  })();
  const started = Date.now();
  tripleIndexReplaced(space);
  let seen = 'nothing asked';
  try {
    const got = await waitForValue(async () => {
      if (failed) throw failed;
      const before = starOverlayAnswers();
      const r = await ask();
      const loading = starSnapshotLoading(space);
      if (loading) loads.add(loading);
      const held = heldStarSnapshot(space);
      seen = `held ${held === undefined ? 'none' : `from ${String(held.from)} at ${held.seq}`}, ${writes} writes, star ${answeredByStar(r)}`;
      if (held !== undefined && answeredByStar(r) && starOverlayAnswers() > before && held.from < held.seq) return { snapshot: held, ms: Date.now() - started };
      if (held !== undefined && !(held.from < held.seq) && loading === undefined) tripleIndexReplaced(space);
      return undefined;
    }, ms, WAIT_STEP_MS, () => `no snapshot loaded while writes landed answered: ${seen}`);
    return { ...got, writes, loads: loads.size };
  } finally {
    stop = true;
    await writer;
  }
}

/**
 * The three refusals the SPARQL door gives a query it takes (Q-961, contract row 6), each as the query that earns it, the request's
 * options, the `sparql` settings that make it, and the status and code it is refused with: the row cap, the index read cap, the deadline.
 * `iri` is the space's addresses (`openStarSpace`).
 */
export function refusalCases(iri) {
  const crossed = `SELECT ?p WHERE { ?p <${iri.feature}> ?f1 . ?p <${iri.feature}> ?f2 . ?p <${iri.feature}> ?f3 . `
    + `?p <${iri.feature}> ?f4 . ?p <${iri.feature}> ?f5 . ?p <${iri.feature}> ?f6 . FILTER (CONTAINS(STR(?f6), "no such text")) }`;
  return [
    { label: 'the row cap', text: `SELECT ?s ?l WHERE { ?s <${RDFS_LABEL}> ?l }`, opts: { params: { limit: 3 } }, sparql: {}, status: 413, code: 'sparql_too_many_results' },
    { label: 'the index read cap', text: `SELECT ?s ?t WHERE { ?s <${RDF_TYPE}> ?t }`, opts: {}, sparql: { maxIndexRowsRead: 1_000 }, status: 413, code: 'sparql_too_much_read' },
    { label: 'the deadline', text: crossed, opts: {}, sparql: { timeoutMs: 1_000, maxIndexRowsRead: 200_000_000 }, status: 503, code: 'sparql_timeout' },
  ];
}

/** The lease owner the specs' own applies hold (S13b1): no follower of the doors takes this name. */
const WRITER = 'q961-overlay-writer';

/** The term ids of a record row's statements (`rdf_records.q`: twelve bytes a statement, s, p and o big-endian). */
function statementIdsOf(row) {
  const buf = Buffer.from(row.q.buffer);
  const out = [];
  for (let at = 0; at < buf.length; at += 12) out.push([buf.readUInt32BE(at), buf.readUInt32BE(at + 4), buf.readUInt32BE(at + 8)]);
  return out;
}

/** The full key of every term of `space` by id (`keyOf`), and the id of every full key (`idOf`); a key stored by its hash is read from `v`. */
export async function termKeys(d, space) {
  const rows = await d.col(`${space}_rdf_terms`).find({ _id: { $gte: 0 } }).toArray();
  return { keyOf: new Map(rows.map(t => [t._id, t.v ?? t.k])), idOf: new Map(rows.map(t => [t.v ?? t.k, t._id])) };
}

/**
 * The statements the index holds for record `kind`:`id` (S13b1), each `[s, p, o]` as full term keys, as the follower hands a record's
 * statements to the store; none for a record the index holds no row of.
 */
export async function recordStatements(d, space, kind, id) {
  const row = await d.col(`${space}_rdf_records`).findOne({ _id: `${kind}:${id}` });
  if (!row) return [];
  const { keyOf } = await termKeys(d, space);
  return statementIdsOf(row).map(st => st.map(x => keyOf.get(x) ?? assert.fail(`term ${x} of record ${kind}:${id} is in no dictionary row`)));
}

/**
 * Apply `changes` (`{ kind, id, statements }`: each record's whole new statement set as full keys; none deletes its row) to `space`'s live
 * index through the store's own apply, as the follower does, under a lease held for the apply alone (S13b1: a write of terms the space
 * already holds, which a door's record write cannot make, since it stamps a new modified time). The apply announces what it committed
 * (`triple-index/applied.ts`). Answers the write counter after it.
 */
export async function applyRecords(d, space, changes) {
  const store = await import('../../server/dist/rdf/triple-index/store.js');
  const states = d.col(`${space}_rdf_state`);
  await states.updateOne({ _id: 'lease' }, { $set: { owner: WRITER, until: Date.now() + 600_000 } }, { upsert: true });
  try {
    const { formKey, appliedPos } = await states.findOne({ _id: 'state' });
    const outcome = await store.applyTripleIndexBatch(space, { formKey, owner: WRITER, appliedPos, changes: changes.map(c => ({ pos: 0, ...c })) });
    assert.equal(outcome, 'applied', `the spec's apply to ${space} was applied`);
  } finally {
    await states.deleteOne({ _id: 'lease', owner: WRITER });
  }
  return writesOf(d, space);
}

/** Record `kind`:`id` rewritten to `edit(its statements)` (the full keys the index holds for it), applied; answers the write counter after it. */
export async function rewriteRecord(d, space, kind, id, edit) {
  const now = await recordStatements(d, space, kind, id);
  assert.ok(now.length > 0, `record ${kind}:${id} states something`);
  return applyRecords(d, space, [{ kind, id, statements: edit(now) }]);
}

/** The step of {@link loopHeldByEngine}'s timer: a gap between two of its turns longer than this is time the event loop was held. */
const LOOP_TICK_MS = 1;

/**
 * The main thread's own CPU time so far, in ms (`process.threadCpuUsage`, user and system) (S13d4). What it prevents: a wall-clock gap
 * the process spent waiting for a CPU (a full host, a throttled container) read as the engine holding the event loop. It throws on a
 * node without `process.threadCpuUsage`, never answering a figure it cannot measure.
 */
export function mainThreadCpuMs() {
  assert.equal(typeof process.threadCpuUsage, 'function', `node ${process.version} measures the main thread's CPU time (process.threadCpuUsage)`);
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}

/**
 * Run `run` and answer its result with the longest the engine held the event loop meanwhile (`engineMs`), the longest garbage-collector
 * pause (`collectorMs`), the longest part of a delay the main thread did not run (`notRunningMs`) and the longest delay as the wall
 * clock saw it (`rawMs`) (S13d3, S13d4).
 *
 * A timer ticking every {@link LOOP_TICK_MS} ms stamps the loop's turns with the wall clock and the main thread's CPU time
 * ({@link mainThreadCpuMs}); each gap between two turns, less the tick, is a delay. Of a delay, the engine's share is the CPU time the
 * main thread spent over it less the part collector pauses cover (PerformanceObserver 'gc': start and duration, on the clock the turns
 * are stamped with), as S13d6 takes each reply's CPU. What it prevents: `monitorEventLoopDelay` counts a collector pause as delay
 * (S13d2: 54.8, 75.1 and 75.6 ms on b3c4ecc69), and a wall-clock gap counts the time the process waited for a CPU: with all 16 of the
 * host's CPUs booked, the 1.3 M-statement load showed 60.9 and 60.0 ms of "engine" delay on b250d52bd, while CPU-profiled runs found no
 * engine step over 19 ms. And the smaller of the CPU and the wall time less the pauses, taken before, still overstated a delay that
 * held a collector pause and a stall both (S13d7): the CPU counted the collector's own and the wall time the stall (Full run
 * 48998900651, S13d6: 56.4 ms of "engine" beside a 75.8 ms pause and 94.8 ms not running, while no reply of the read took over 22.8 ms
 * of CPU outside a pause). With no pause in a delay the share is its CPU whole, so an engine step that blocks still shows whole (a busy
 * step spends CPU through its delay, S13d3); a pause takes out at most its own wall time, so the share can understate only the engine
 * CPU of a delay that also held a pause the process was not run through. `worst` names the delay that set `engineMs` (its wall time,
 * CPU and pauses).
 */
export async function loopHeldByEngine(run) {
  const pauses = [];
  const observer = new PerformanceObserver((list) => { pauses.push(...list.getEntries()); });
  observer.observe({ entryTypes: ['gc'] });
  const turns = [performance.now()];
  const cpu = [mainThreadCpuMs()];
  let timer;
  const tick = () => { turns.push(performance.now()); cpu.push(mainThreadCpuMs()); timer = setTimeout(tick, LOOP_TICK_MS); };
  timer = setTimeout(tick, LOOP_TICK_MS);
  let result;
  try {
    result = await run();
  } finally {
    clearTimeout(timer);
    turns.push(performance.now());
    cpu.push(mainThreadCpuMs());
    // A pause's entry is queued after the pause, on an immediate: two more turns let the last ones arrive before the observer is read.
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    pauses.push(...observer.takeRecords());
    observer.disconnect();
  }
  const from = turns[0];
  const to = turns[turns.length - 1];
  const within = pauses.filter(p => p.startTime < to && p.startTime + p.duration > from);
  let engineMs = 0;
  let notRunningMs = 0;
  let rawMs = 0;
  let worst = null;
  for (let i = 1; i < turns.length; i++) {
    const a = turns[i - 1];
    const b = turns[i];
    const delay = Math.max(0, b - a - LOOP_TICK_MS);
    const ran = Math.max(0, cpu[i] - cpu[i - 1]);
    let covered = 0;
    for (const p of within) covered += Math.max(0, Math.min(b, p.startTime + p.duration) - Math.max(a, p.startTime));
    rawMs = Math.max(rawMs, delay);
    notRunningMs = Math.max(notRunningMs, delay - ran);
    const share = Math.max(0, ran - covered);
    if (share > engineMs) { engineMs = share; worst = { delayMs: delay, ranMs: ran, collectorMs: covered }; }
  }
  return { result, engineMs, worst, collectorMs: within.reduce((max, p) => Math.max(max, p.duration), 0), notRunningMs, rawMs };
}

/**
 * Hold the event loop with a busy loop until the main thread has spent at least `ms` ms of CPU on it, as an engine step that blocks
 * would (S13d3's control; S13d4 counts CPU, so a spin the host descheduled still spends its full share); answers the CPU ms spent.
 */
export function holdLoop(ms) {
  const start = mainThreadCpuMs();
  let now = start;
  while (now - start < ms) now = mainThreadCpuMs();
  return now - start;
}

/** `POST` `text` as `key` on `space`, answered 200; the response. */
export async function answered(d, key, space, text, opts = {}) {
  const r = await d.sparqlPost(key, space, text, opts);
  assert.equal(r.status, 200, `the SPARQL door answered ${r.status}: ${r.text.slice(0, 300)}`);
  return r;
}

/** The bindings of a SPARQL results JSON answer, each row its terms as text in the variables' order. */
export function rowsOf(r) {
  const vars = r.body.head.vars;
  return r.body.results.bindings.map(b => vars.map(v => (b[v] ? `${b[v].type}:${b[v].value}${b[v]['xml:lang'] ? `@${b[v]['xml:lang']}` : ''}${b[v].datatype ? `^^${b[v].datatype}` : ''}` : '-')));
}

/** The text `/metrics` sends now: `api/metrics.ts` sends `register.metrics()` of `metrics/registry.ts`, the registry every series joins. */
export async function metricsText() {
  const { register } = await import('../../server/dist/metrics/registry.js');
  return register.metrics();
}

/**
 * The value of the sample `name` whose labels are exactly `labels` in the `/metrics` text `text`, or `null` when the text has no such line
 * (S13h0). What it prevents: a series read from its module's state, which a series the scrape never sends still answers; and a sample of
 * the same name with more labels taken for the one asked. The label pattern is built per call (a shared global regex under-scans).
 */
export function sampleOf(text, name, labels = {}) {
  const want = Object.entries(labels).map(([k, v]) => `${k}=${JSON.stringify(String(v))}`).sort().join(',');
  for (const line of text.split('\n')) {
    if (line.startsWith('#')) continue;
    const m = /^([A-Za-z_:][A-Za-z0-9_:]*)(?:\{(.*)\})? (\S+)$/.exec(line);
    if (m === null || m[1] !== name) continue;
    const pairs = [...(m[2] ?? '').matchAll(/([A-Za-z_][A-Za-z0-9_]*)="((?:[^"\\]|\\.)*)"/g)].map(p => `${p[1]}="${p[2]}"`).sort().join(',');
    if (pairs === want) return Number(m[3]);
  }
  return null;
}

/**
 * Stop this process waking follower runs until the answered `restore()`: the change stream still reads and certifies every commit, and a
 * journaled write still leaves its row, but neither starts a run (`follow.ts` `followRecordWrites` registers both wakes; `restore` calls it
 * again, which registers them as the application did). The runs a wake started over `space` before are awaited first, so every later run
 * is one the spec starts. What it prevents: a case that holds one run at a step of its own (a lease take between chunks) and meets a run a
 * wake started for the same commits, which applied them before the held run or around it (Full run 48998900651, shard 1: the case's
 * second lease take was the wake's run's, and the run it held came after both chunks: 600 records held where the case meant 500).
 */
export async function stopFollowerWakes(space) {
  const { commitStreamHooks } = await import('../../server/dist/rdf/triple-index/commit-stream.js');
  const { journalRecordWrites } = await import('../../server/dist/rdf/triple-index/journal.js');
  const { followRecordWrites } = await import('../../server/dist/rdf/triple-index/follow.js');
  const { untilBackgroundSettled } = await import('../../server/dist/util/background-work.js');
  const none = () => undefined;
  commitStreamHooks({ wake: none, replaced: none });
  journalRecordWrites(none);
  try {
    await untilBackgroundSettled({ kind: 'triple-index-follow', key: space }, 60_000);
  } catch (e) { followRecordWrites(); throw e; }
  return () => followRecordWrites();
}

/**
 * How many times a follower run of `space` takes its lease (`store.ts` `takeTripleIndexLease`) within `ms`: the adversary of a case that
 * means to hold a run of its own, given the time a wake of the commits it just wrote needs to start one.
 */
export async function leaseTakesWithin(space, ms) {
  const { Collection } = await import('mongodb');
  const original = Collection.prototype.updateOne;
  let takes = 0;
  Collection.prototype.updateOne = function updateOne(filter, ...rest) {
    if (this.collectionName === `${space}_rdf_state` && filter?._id === 'lease' && Array.isArray(filter?.$or)) takes++;
    return original.call(this, filter, ...rest);
  };
  try { await elapse(ms, 'absence window: no follower run but the case\'s own may take the lease while it runs, so every take is counted'); } finally { Collection.prototype.updateOne = original; }
  return takes;
}

/**
 * Hold `space`'s follower at its next read of the forms of the records its commit range names (S15, `follow.ts` `formsAt`: a read of the records by
 * `_id` inside a snapshot session), so a write the stream showed stays committed and unapplied until `open()`. With `fail`, that read throws instead, as
 * a store failing under the follower does, and every later one too until `open()`. `reached` resolves at the first such read. The patch is process-wide (the
 * doors run in this process): always `open()` in a `finally`. What it prevents: a spec that "pauses" the follower by holding its lease, which ends the run at
 * once and lets the barrier take the records path whatever the follower's state, so the case under test never stands. A write's acknowledgement does not wait
 * for the follower (owner decision on Q-961): the write answers first and the follower stops after it.
 */
export async function pauseFollower(space, { fail = false } = {}) {
  const { Collection } = await import('mongodb');
  const original = Collection.prototype.find;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let reach;
  const reached = new Promise((resolve) => { reach = resolve; });
  Collection.prototype.find = function find(filter, options, ...rest) {
    const cursor = original.call(this, filter, options, ...rest);
    // The follower's session is a snapshot session whose time it set (`formsAt`): a write's own read of records by id (a held transaction's) is not held.
    const session = options?.session;
    const followerRead = this.collectionName.startsWith(`${space}_`) && session !== undefined && filter?._id?.$in !== undefined
      && (session.snapshotEnabled === true || session.snapshotTime !== undefined);
    if (!followerRead) return cursor;
    const toArray = cursor.toArray.bind(cursor);
    cursor.toArray = async () => {
      reach();
      if (fail) throw new Error('the store failed under the follower (S13h1 spec)');
      await gate;
      return toArray();
    };
    return cursor;
  };
  return { reached, open: () => { Collection.prototype.find = original; release(); } };
}

/**
 * Land `docs` (`[collection, doc]`, one collection) in `space` as one positioned write of this process, through the records stream as every
 * door's write does (`withLandingStamp`), with `during(step)` run inside the write while its positions are held: `step` is `'before'` (no
 * row written yet), then `'after'` once the rows are in. Answers the write's promise: it resolves when the write answers (after its
 * settled hook, the follower).
 */
export async function landHeld(d, space, docs, during = async () => undefined) {
  const stream = await import('../../server/dist/sync/record-position-stream.js');
  const [collection] = docs[0];
  return inOwnRequest(() => stream.withLandingStamp(space, docs.map(() => stream.localRow(1)), async (patches) => {
    await during('before');
    await d.col(d.spaceCollection(space, collection)).insertMany(docs.map(([, doc], i) => ({ ...doc, ...patches[i] })));
    await during('after');
  }, 'q961.s13h1'));
}

/** The count of the `verdict` phase an answer names in its `Server-Timing` (0 when it names none): how many verdicts the query read. */
export const verdictsRead = (r) => phasesOf(r).get('verdict')?.count ?? 0;

/**
 * Count the barrier commands of `space` and hold the ones that start while holding (S13h2): the aggregate over the state row that
 * `triple-index/read.ts` reads the index verdict with (the one with a `$lookup` into the journal). A held command has read its answer and
 * returns it only at `release()`, as a command that took long on a busy store does: the answer it hands over is the store as it stood when
 * the command started. Commands that start after `release()` are counted and not held. `stop()` restores the driver (always call it in a
 * `finally`; the patch is process-wide, the doors run in this process). `failAt`: the numbers (from 1) of the commands that fail with a store
 * error after they read, as a store that dropped its connection does. What it prevents: a spec that "slows" the barrier by holding a
 * lease or a write, which changes what the barrier reads, so the case under test never stands.
 */
export async function holdBarrier(space, { failAt = [] } = {}) {
  const { Collection } = await import('mongodb');
  const original = Collection.prototype.aggregate;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let holding = true;
  let commands = 0;
  let reach;
  const reached = new Promise((resolve) => { reach = resolve; });
  Collection.prototype.aggregate = function aggregate(pipeline, ...rest) {
    const cursor = original.call(this, pipeline, ...rest);
    const barrier = this.collectionName === `${space}_rdf_state` && Array.isArray(pipeline) && pipeline.some(stage => stage.$lookup?.as === 'journal');
    if (!barrier) return cursor;
    const toArray = cursor.toArray.bind(cursor);
    cursor.toArray = async () => {
      commands++;
      const number = commands;
      const held = holding;
      const rows = await toArray();
      if (held) { reach(); await gate; }
      if (failAt.includes(number)) throw new Error(`the store failed barrier command ${number} (spec)`);
      return rows;
    };
    return cursor;
  };
  const stop = () => { Collection.prototype.aggregate = original; holding = false; release(); };
  return { reached, commands: () => commands, release: () => { holding = false; release(); }, stop };
}

/**
 * Wait until a star read of `space` waits on its overlay for an event: the read asked for a counter past the overlay's head, which stamps `aheadFor`
 * (`star/overlay.ts` `viewAt`) in the same turn that starts its wait. Answers the overlay. What it prevents: a spec that makes a read "meet a late event" by
 * a delay after the commit. Since S15 the read's verdict first waits for the commit stream to read past the barrier's read time (`read.ts` `verdictNow`:
 * a tick after 20 ms on an idle store, the stream's own getMore up to 100 ms), so an event 60 ms late was announced before the read reached the overlay,
 * the read never waited, and the case counted no wait (`/metrics sends the served series ...`). Hold the event with `commitWithLateEvent(..., { held: true })`,
 * ask, wait here, then announce.
 */
export async function untilWaitingOnAhead(space) {
  const { heldStarOverlay } = await starEngine();
  return waitForValue(() => (heldStarOverlay(space)?.aheadFor(Date.now() + 1) > 0 ? heldStarOverlay(space) : undefined), 10_000, 5, () => `no read waits on the overlay of ${space}`);
}

/** How many statements {@link commitWithLateEvent} has added: each call states a label of the next product's on the next subject. */
let lateCommits = 0;

/**
 * Commit one statement to `space`'s index as the follower's apply does, and announce it `delayMs` later (S13i): the commit is in the store
 * at once (the counter raised, the quad row in, so the barrier and the index read it), its event (`triple-index/applied.ts`) is late, as
 * one whose apply's transaction committed and whose process has not yet run the announcement. With `gap`, the counter is raised by two and
 * the event names the second: a counter no event named, which closes the overlay. The statement gives product `prod-(10+n)` the label of
 * product `prod-(50+n)`. Answers the counter the commit wrote, the label (`text`), every subject address it names after the commit, sorted
 * (`subjects`), and `announced`,
 * which resolves once the event was sent. With `held`, `delayMs` is ignored and `announce()` sends the event. What it prevents: a "late event" made by holding the whole apply, which holds its commit too, so
 * the read never meets a counter past the overlay's head.
 */
export async function commitWithLateEvent(sp, space, delayMs, { gap = false, held = false } = {}) {
  const { Binary } = await import('mongodb');
  const store = await import('../../server/dist/rdf/triple-index/store.js');
  const { tripleIndexApplied } = await import('../../server/dist/rdf/triple-index/applied.js');
  const n = lateCommits++;
  const { idOf, keyOf } = await termKeys(sp.d, space);
  const label = idOf.get(`I${RDFS_LABEL}`);
  const from = sp.at(`prod-${50 + n}`);
  const to = sp.at(`prod-${10 + n}`);
  const s = idOf.get(`I${to}`);
  const named = await sp.d.col(`${space}_rdf_quads`).findOne({ s: idOf.get(`I${from}`), p: label });
  assert.ok(named, `product prod-${50 + n} has a label`);
  const o = named.o;
  const text = JSON.parse(keyOf.get(o).slice(1))[0];
  const quads = sp.d.col(`${space}_rdf_quads`);
  assert.equal(await quads.findOne({ s, p: label, o }), null, `prod-${10 + n} does not yet state the label ${text}`);
  // Every subject the label names after the commit: the ones that stated it before (several products may share a name) and the new one.
  const subjects = [...(await quads.find({ p: label, o }).toArray()).map(r => keyOf.get(r.s).slice(1)), to].sort();
  await quads.insertOne({ _id: new Binary(store.packStatement(s, label, o)), s, p: label, o, nK: 1, nF: 0 });
  const row = await sp.d.col(`${space}_rdf_state`).findOneAndUpdate({ _id: 'state' }, { $inc: { writes: gap ? 2 : 1 } }, { returnDocument: 'after' });
  const writes = row.writes;
  const send = () => tripleIndexApplied({ spaceId: space, writes, quads: [{ s, p: label, o, nK: 1, nF: 0, deleted: false }], terms: [] });
  // `held` (S13i fix): the event is sent when the spec calls `announce()`, not after a delay, so a spec holds it until the read it tests is waiting.
  let announce = () => undefined;
  const announced = held ? new Promise((resolve) => { announce = () => { send(); resolve(); }; })
    : elapse(delayMs, 'simulated latency: the commit\'s event is announced this long after the commit').then(send);
  return { writes, text, subjects, announced, announce };
}

/** How many batches {@link applyFoldingBatch} has applied: each names its products from it. */
let foldingBatches = 0;

/**
 * Apply one batch to `space`'s index that puts its overlay past the fold threshold (`fold.ts` `foldDue`), so exactly one fold starts: 1 200
 * statements in 200 new products (a type, a number and four labels each), past the 1 024 from which an overlay over a snapshot this small (its
 * bytes past a sixteenth of the snapshot's) is folded. Answers the write counter after it (S13i fix; the recipe of the metrics spec).
 */
export async function applyFoldingBatch(sp, space) {
  const batch = foldingBatches++;
  const num1 = `I${sp.iri.num1}`;
  const label = `I${RDFS_LABEL}`;
  const value = (await recordStatements(sp.d, space, 'entity', 'prod-0')).find(st => st[1] === num1)[2];
  const literal = (text) => `L${JSON.stringify([text, '', ''])}`;
  const product = (n) => `I${sp.at('prod-0').replace(/prod-0$/, `q961-fold-${batch}-${n}`)}`;
  return applyRecords(sp.d, space, Array.from({ length: 200 }, (_, n) => {
    const s = product(n);
    return { kind: 'entity', id: `q961-fold-${batch}-${n}`, statements: [[s, `I${sp.iri.productType}`, `I${sp.iri.types[n % 3]}`], [s, num1, value],
      ...[0, 1, 2, 3].map(j => [s, label, literal(`q961 fold ${batch} product ${n} ${j}`)])] };
  }));
}

/**
 * The collection `name` over the server's own client but not its observed database (S13h fix 6): a write through it is not journaled
 * (`rdf/triple-index/journal.ts` writes a row for every delete without a tombstone), so a spec that deletes a record by hand states the one
 * thing it tests, and no journal row sends the verdict to the records and the follower's journal pass to the record. What it prevents: a
 * case about the follower's positioned read that its own journal row answers (a delete through `d.col` journals), so the case could never fail.
 */
export function rawCollection(d, name) {
  const { getMongo, getDb } = d.door.mongo;
  const dbName = getDb().databaseName;
  assert.equal(typeof dbName, 'string', 'the observed database names its database');
  return getMongo().db(dbName).collection(name);
}

/**
 * Land one positioned write of this process of several rows of several collections (`landHeld` lands one collection), as a door's write
 * does (`withLandingStamp`): `rows` is `[{ collection, id, doc }]` (an insert of `doc`) or `[{ collection, id, set }]` (an update of the
 * row `id` that sets `set`), each stamped with the next position of the block in this order; `deletes` is `[[collection, id]]`, records
 * removed in the write without a stamp. Every statement goes through {@link rawCollection}. `during(step)` as in `landHeld`.
 */
export async function landHeldRows(d, space, rows, during = async () => undefined, { deletes = [] } = {}) {
  const stream = await import('../../server/dist/sync/record-position-stream.js');
  return inOwnRequest(() => stream.withLandingStamp(space, rows.map(() => stream.localRow(1)), async (patches) => {
    await during('before');
    for (const [collection, id] of deletes) await rawCollection(d, d.spaceCollection(space, collection)).deleteOne({ _id: id });
    for (const [i, r] of rows.entries()) {
      const target = rawCollection(d, d.spaceCollection(space, r.collection));
      if (r.doc !== undefined) await target.insertOne({ ...r.doc, ...patches[i] });
      else assert.equal((await target.updateOne({ _id: r.id }, { $set: { ...r.set, ...patches[i] } })).matchedCount, 1, `the row ${r.id} of ${r.collection} to update stands`);
    }
    await during('after');
  }, 'q961.s13h6'));
}

/**
 * Start {@link landHeldRows} and hold the write after its rows are committed: `rowsIn` resolves once they are (and rejects if the write
 * fails first), `open()` lets the write return, `write` is its promise (it resolves when the write answers, after its follower ran).
 */
export function startHeldRows(d, space, rows, opts = {}) {
  let open;
  const shut = new Promise((resolve) => { open = resolve; });
  let committed;
  const inRows = new Promise((resolve) => { committed = resolve; });
  const write = landHeldRows(d, space, rows, async (step) => { if (step === 'after') { committed(); await shut; } }, opts);
  const rowsIn = Promise.race([inRows, write.then(() => undefined)]);
  return { rowsIn, write, open };
}

/**
 * Run `run()` (a follower run) with `during()` awaited between the follower's read of the rows above `appliedPos` and its re-read of the
 * record `id` of `collection`: the first find by `_id` that names `id` (the tombstone path of `follow.ts` `currentForms`, and the journal
 * path's re-read of the records its rows name). The patch is process-wide (the doors run in this process) and restored whatever happens;
 * answers whether the re-read was met. What it prevents: a spec that writes between the follower's two reads by timing, which a fast
 * host never meets.
 */
export async function duringReread(d, space, collection, id, during, run) {
  const { Collection } = await import('mongodb');
  const original = Collection.prototype.find;
  const name = d.spaceCollection(space, collection);
  let met = false;
  Collection.prototype.find = function find(filter, options, ...rest) {
    const cursor = original.call(this, filter, options, ...rest);
    if (met || this.collectionName !== name || options?.sort !== undefined || !(filter?._id?.$in ?? []).includes(id)) return cursor;
    met = true;
    const toArray = cursor.toArray.bind(cursor);
    cursor.toArray = async () => { await during(); return toArray(); };
    return cursor;
  };
  try { await run(); } finally { Collection.prototype.find = original; }
  return met;
}

/**
 * Hold the reads of `space`'s index state row (`triple-index/store.ts` `readTripleIndexState`, a `findOne` of `_id: 'state'`) that start while holding:
 * the read a verdict of a space pinned to its index (`read.ts` `pinIndexReads`) takes before anything else, as {@link holdBarrier} holds the barrier of
 * one that is not. A held read has its answer and returns it at `release()`/`stop()`; `reached` resolves when the first is held. `stop()` restores the
 * driver (always in a `finally`). What it prevents: a spec that needs a query's time used up before its read reaches the overlay, and holds the
 * barrier, which a pinned read never takes.
 */
export async function holdStateRead(space) {
  const { Collection } = await import('mongodb');
  const original = Collection.prototype.findOne;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let holding = true;
  let reach;
  const reached = new Promise((resolve) => { reach = resolve; });
  Collection.prototype.findOne = async function findOne(filter, ...rest) {
    const row = await original.call(this, filter, ...rest);
    if (holding && this.collectionName === `${space}_rdf_state` && filter?._id === 'state') { reach(); await gate; }
    return row;
  };
  const stop = () => { Collection.prototype.findOne = original; holding = false; release(); };
  return { reached, stop };
}

/**
 * The three cases of a read whose commit event is late (S13i; rules in `the-star-path-answers-a-read-whose-commit-event-is-late-db.test.js`), as
 * data over `space` (`before`, `after`, and `cases` of `{ name, fn }`, which the test file declares), so a second file runs the same cases beside a
 * load it makes (`beside`: started in `before`, stopped in `after`, and asked `check()` at the end of each case). What it prevents: a copy of the cases
 * that drifts from the one the rules describe.
 */
export function lateEventCases({ suite, space, beside = null }) {
  let sp;
  let unpin = () => {};
  const ask = () => sp.d.sparqlPost(sp.readKey, space, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`);
  const labelled = (text) => `SELECT ?s WHERE { ?s <${RDFS_LABEL}> ${JSON.stringify(text)} }`;
  /** The counters the rules read, from the text `/metrics` sends. */
  async function counts() {
    const text = await metricsText();
    return {
      ahead: sampleOf(text, 'ythril_sparql_star_fallbacks_total', { reason: 'ahead' }) ?? 0,
      served: sampleOf(text, 'ythril_sparql_star_ahead_waits_total', { outcome: 'served' }),
      timeout: sampleOf(text, 'ythril_sparql_star_ahead_waits_total', { outcome: 'timeout' }),
      waitSum: sampleOf(text, 'ythril_sparql_star_ahead_wait_seconds_sum'),
      waitCount: sampleOf(text, 'ythril_sparql_star_ahead_wait_seconds_count'),
    };
  }
  const sentDelta = (now, was, key) => {
    assert.notEqual(now[key], null, `/metrics sends the ${key} series of the ahead wait`);
    return now[key] - (was[key] ?? 0);
  };
  /** The subject addresses a label query answered. */
  const subjectsOf = (r) => rowsOf(r).map(row => row[0].replace(/^uri:/, '')).sort();

  // The cases are handed back as data, and the test file declares them (`a-test-is-declared-where-it-runs.test.js`): `it` here only collects.
  const cases = [];
  const it = (name, fn) => { cases.push({ name, fn }); };
  {
    const setUp = async () => {
      sp = await openStarSpace(suite, space);
      setStarPath(sp.d, 'on');
      // Q-961 rule C (design-timing return: "C1 picked (specs not about the barrier pin index reads ...)"): the cases are about a late EVENT of a commit,
      // not about the barrier, so the space's reads are pinned to its index. The barrier waits for the commit stream, and the store answers the stream's
      // getMore only at the end of its oplog: beside another database's bulk inserts no getMore answered for up to 22 s (fix round 19), the reads fell back
      // as `lagging`, and the cases counted the barrier's pace as their own. A pinned verdict reads the state row's write counter, so a commit whose
      // event is late still puts the read past the overlay's head.
      const { pinIndexReads } = await import('../../server/dist/rdf/triple-index/read.js');
      unpin = pinIndexReads(space);
      await beside?.start();
    };
    const tearDown = async () => { unpin(); await beside?.stop(); await sp?.d.close(); };

    it('an event 60 ms late: the star path waits for it and answers with the write, no ahead fallback', async () => {
      await untilSnapshotCurrent(sp.d, space, ask);
      const was = await counts();
      // The event is held until the read waits for it, and sent 60 ms after the wait began: timed from the commit, it could be announced before the read
      // reached the overlay (on a loaded host the read takes longer than that to get there), the read never waited, and no wait was counted.
      const late = await commitWithLateEvent(sp, space, 0, { held: true });
      const asking = answered(sp.d, sp.readKey, space, labelled(late.text));
      asking.catch(() => undefined);
      await untilWaitingOnAhead(space);
      const [r] = await Promise.all([asking, elapse(60, 'simulated latency: the commit\'s event is announced this long after the read began to wait for it').then(() => late.announce())]);
      await late.announced;
      assert.equal(answeredByStar(r), true, 'an event 60 ms late: the star path answers');
      assert.deepEqual(subjectsOf(r), [...late.subjects].sort(), 'the answer holds the write');
      const now = await counts();
      assert.equal(now.ahead - was.ahead, 0, 'no ahead fallback');
      assert.equal(sentDelta(now, was, 'served'), 1, 'one wait, served');
      beside?.check();
    });

    it('an event 1 s late: the read falls back after the wait, still with the write; the star path answers after the event', async () => {
      await untilSnapshotCurrent(sp.d, space, ask);
      const was = await counts();
      // The event is held until the read answered, so it is past the wait however long the read took to reach the overlay (an event sent 1 s after the
      // commit could come before a read on a loaded host waited for it, and the wait was then served, not timed out).
      const late = await commitWithLateEvent(sp, space, 0, { held: true });
      const r = await answered(sp.d, sp.readKey, space, labelled(late.text));
      late.announce();
      const now = await counts();
      assert.equal(answeredByStar(r), false, 'the existing engine answers past the wait');
      assert.deepEqual(subjectsOf(r), [...late.subjects].sort(), 'the fallback\'s answer holds the write');
      assert.equal(now.ahead - was.ahead, 1, 'one ahead fallback');
      assert.equal(sentDelta(now, was, 'timeout'), 1, 'one wait, timed out');
      await late.announced;
      const after_ = await answered(sp.d, sp.readKey, space, labelled(late.text));
      assert.equal(answeredByStar(after_), true, 'after the event the star path answers');
      assert.deepEqual(subjectsOf(after_), [...late.subjects].sort());
      beside?.check();
    });

    it('the query\'s deadline bounds the wait when it comes first', async () => {
      await untilSnapshotCurrent(sp.d, space, ask);
      const was = await counts();
      // The least timeout the config takes; the verdict's read of the state row (the pinned read's first, `holdStateRead`) is held until about 150 ms of
      // it are left, so the deadline comes before the wait's 250 ms. The event is held until the read answered.
      setSparql(sp.d, { timeoutMs: 1_000 }); // literal-bound: the query's own deadline is the thing under test: the wait ends by it, and a factor would move the assertion's 150 ms
      const late = await commitWithLateEvent(sp, space, 0, { held: true });
      const held = await holdStateRead(space);
      let pending;
      try {
        pending = sp.d.sparqlPost(sp.readKey, space, labelled(late.text));
        await held.reached;
        await elapse(850, 'simulated latency: the verdict\'s read takes most of the query\'s time, as on a busy store');
      } finally { held.stop(); }
      try {
        await pending;
      } finally { setSparql(sp.d, { timeoutMs: undefined }); late.announce(); }
      const now = await counts();
      assert.equal(sentDelta(now, was, 'timeout'), 1, 'one wait, timed out');
      assert.equal(sentDelta(now, was, 'waitCount'), 1, 'one wait observed');
      const waited = sentDelta(now, was, 'waitSum');
      assert.ok(waited < 0.2, `the wait ended by the deadline, before its own 250 ms: ${waited} s`);
      await late.announced;
      beside?.check();
    });
    return { before: setUp, after: tearDown, cases };
  }
}
